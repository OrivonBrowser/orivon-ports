//! Getting a tunnel: one attempt at a time, which every waiting stream shares.

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio::{sync::watch, task::AbortHandle, time::Instant};

use super::{
    brief,
    budget::{blocked, spent_up, Round, ENTRY_SILENT, SILENT_ENTRIES},
    live::Live,
    loggable,
    stock::waiting_for_nym,
    Engine, Inner, Parts, Step,
};
use crate::{
    backend::{Bytes, Choice, Fail, Registration, Tunnel},
    control::lock,
};

/// How long an inactive subscription is believed before a stream makes the program read the account again.
const BELIEVE_ACCOUNT: Duration = Duration::from_secs(60);

/// An attempt given up for another one: who waited for it waits for the other.
const SUPERSEDED: &str = "superseded";

type Outcome = Option<Result<(), Fail>>;

pub(super) struct Attempt {
    number: u64,
    pub(super) step: Step,
    done: watch::Sender<Outcome>,
    task: Option<AbortHandle>,
    /// A person pressed Connect and waits for it.
    by_person: bool,
}

struct Made {
    tunnel: Arc<dyn Tunnel>,
    registration: Registration,
}

/// New gateways that carry less than this many bytes a second are left for others, unless this computer's own line is why.
const POOR: u64 = 150_000;

fn poor(speed: u64, direct: Option<u64>) -> bool {
    speed < direct.map_or(POOR, |direct| POOR.min(direct / 4))
}

/// The best of the pairs that were too slow, still up.
type Best = Option<(u64, Made)>;

async fn outcome(mut done: watch::Receiver<Outcome>) -> Result<(), Fail> {
    match done.wait_for(Option::is_some).await {
        Ok(result) => result.clone().unwrap_or(Ok(())),
        Err(_) => Err(Fail::new("failed", "The connection attempt was stopped.")),
    }
}

/// A stream's refusal has no code for a blocked network or a closed account: the words say it.
fn as_refusal(mut fail: Fail) -> Fail {
    match fail.code {
        "blocked" => fail.code = "failed",
        "unknown-account" | "inactive-account" => fail.code = "signed-out",
        _ => {}
    }
    fail
}

fn no_subscription() -> Fail {
    Fail::new("no-subscription", "This account has no active NymVPN subscription.")
}

impl Engine {
    pub(super) fn end_attempt(inner: &mut Inner, why: Fail) {
        if let Some(attempt) = inner.attempt.take() {
            attempt.done.send_replace(Some(Err(why)));
            if let Some(task) = attempt.task {
                task.abort();
            }
        }
    }

    /// The attempt that runs, started if there is none.
    pub(super) fn attempt(self: &Arc<Self>, inner: &mut Inner) -> watch::Receiver<Outcome> {
        if let Some(attempt) = &inner.attempt {
            return attempt.done.subscribe();
        }
        inner.last_number += 1;
        let number = inner.last_number;
        let (done, receiver) = watch::channel(None);
        inner.attempt = Some(Attempt { number, step: Step::Connecting, done, task: None, by_person: false });
        inner.failed = None;
        let engine = self.clone();
        let choice = inner.choice.clone();
        let task = tokio::spawn(async move {
            let made = engine.clone().make(number, choice).await;
            engine.finish(number, made).await;
        });
        if let Some(attempt) = &mut inner.attempt {
            attempt.task = Some(task.abort_handle());
        }
        receiver
    }

    pub(super) fn step(&self, number: u64, step: Step) {
        if let Some(attempt) = lock(&self.inner).attempt.as_mut().filter(|a| a.number == number) {
            attempt.step = step;
        }
        self.publish();
    }

    async fn subscribed(&self, parts: &Parts) -> Result<(), Fail> {
        let active = |engine: &Self| {
            let inner = lock(&engine.inner);
            (inner.view.signed_in, inner.view.subscription.as_ref().is_some_and(|s| s.active), inner.refreshed)
        };
        let (signed_in, subscribed, refreshed) = active(self);
        if !signed_in {
            return Err(Fail::new("signed-out", "You are signed out."));
        }
        if subscribed {
            return Ok(());
        }
        if refreshed.is_none_or(|at| at.elapsed() >= BELIEVE_ACCOUNT) {
            let result = parts.account.refresh().await;
            if !self.read_view(parts).await {
                let _ = self.keeper.save_link(serde_json::Value::Null).await;
            }
            lock(&self.inner).refreshed = Some(Instant::now());
            if !active(self).1 {
                return Err(result.err().unwrap_or_else(no_subscription));
            }
            return Ok(());
        }
        Err(no_subscription())
    }

    pub(super) fn is_old(&self, at: u64) -> bool {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        now.saturating_sub(at) >= self.timings.renew_after.as_secs()
    }

    pub(super) fn may_renew(&self, inner: &Inner) -> bool {
        inner.renewal.is_none_or(|at| at.elapsed() >= self.timings.renew_again)
    }

    async fn make(self: Arc<Self>, number: u64, choice: Choice) -> Result<Made, Fail> {
        let mut best = None;
        let made = self.clone().tries(number, choice, &mut best).await;
        let Some((speed, slow)) = best else { return made };
        if made.is_ok() {
            slow.tunnel.down().await;
            return made;
        }
        // Slow gateways are better than none, and the last ones registered with are not always the best.
        self.page.log("info", format!("no faster gateways were found: staying with {} kB/s", speed / 1000));
        let _ = self.keeper.save_link(slow.registration.data.clone()).await;
        Ok(slow)
    }

    /// The kept registration first, then fresh ones with other gateways, `attempts` tries in all and no more fresh
    /// ones than the budget has room for. A kept one that is old comes after a fresh one instead. Fresh gateways that
    /// are slow are kept in `best` while others are tried.
    async fn tries(self: Arc<Self>, number: u64, choice: Choice, best: &mut Best) -> Result<Made, Fail> {
        let parts = self.parts()?;
        self.publish();
        self.subscribed(&parts).await?;
        // A registration still being made for an attempt that was given up is waited for: it is paid for.
        drop(self.register_turn.lock().await);
        let shunned = lock(&self.inner).shunned.clone();
        let mut kept = self.keeper.link().and_then(|data| parts.link.restore(&data));
        if kept.as_ref().is_some_and(|r| shunned.contains(&r.entry.id) || shunned.contains(&r.exit.id)) {
            kept = None;
            let _ = self.keeper.save_link(serde_json::Value::Null).await;
        }
        kept = kept.filter(|r| choice.allows(&r.entry, &r.exit));
        // What a gateway has forgotten it does not answer: the same two are registered with again, unmeasured, so that sites
        // go on seeing the same address.
        let known = lock(&self.inner).let_go.take().filter(|(entry, exit)| choice.allows(entry, exit));
        if let Some((entry, exit)) = &known {
            kept = None;
            parts.link.come_back(&entry.id, &exit.id);
        }
        let known = |r: &Registration| known.as_ref().is_some_and(|(entry, exit)| r.entry.id == entry.id && r.exit.id == exit.id);
        let mut avoid = shunned;
        let mut old = None;
        if kept.as_ref().is_some_and(|r| self.is_old(r.at)) {
            let mut inner = lock(&self.inner);
            if self.may_renew(&inner) {
                inner.renewal = Some(Instant::now());
                old = kept.take();
                avoid.extend(old.as_ref().map(|r| r.exit.id.clone()));
            }
        }
        let mut fail = Fail::new("failed", "No connection could be made.");
        let mut round = Round::default();
        // The entries that did not answer, one after the other.
        let mut silent: Vec<String> = Vec::new();
        // The old registration took the place of a fresh one that failed, and is saved again if it works.
        let mut back = false;
        for attempt in 1..=self.timings.attempts {
            if attempt > 1 {
                tokio::time::sleep(self.timings.between_attempts).await;
            }
            let began = Instant::now();
            let (registration, was_kept) = match kept.take() {
                Some(registration) => (registration, true),
                None => {
                    let blocks = lock(&self.inner).blocked;
                    let slot = if blocks { None } else { self.take_slot(number, &mut round) };
                    let Some(slot) = slot else {
                        match old.take() {
                            Some(registration) => {
                                (kept, back) = (Some(registration), true);
                                continue;
                            }
                            None if blocks => return Err(blocked()),
                            None => break,
                        }
                    };
                    match self.clone().register(number, &parts, &choice, &avoid, slot, &mut round).await {
                        Ok(registration) => (registration, false),
                        Err(error) => {
                            let (ms, why) = (began.elapsed().as_millis(), loggable(&error.words));
                            self.page.log("warn", format!("attempt {attempt}: no registration after {ms} ms, {}: {why}", error.code));
                            (kept, back) = (old.take(), true);
                            if error.last && kept.is_none() {
                                return Err(error);
                            }
                            fail = error;
                            continue;
                        }
                    }
                }
            };
            self.step(number, Step::Connecting);
            let began = Instant::now();
            let which = if was_kept { "the kept registration" } else { "a new registration" };
            let (entry, exit) = (&registration.entry, &registration.exit);
            let route = format!("{} {} to {} {}", entry.country, brief(&entry.id), exit.country, brief(&exit.id));
            let mut up = parts.link.up(&registration, was_kept).await;
            if was_kept && up.as_ref().is_err_and(|error| !error.last) {
                tokio::time::sleep(self.timings.kept_again).await;
                up = parts.link.up(&registration, was_kept).await;
            }
            match up {
                Ok(tunnel) => {
                    self.page.log("info", format!("connected, {route}, {which}, in {} ms", began.elapsed().as_millis()));
                    if was_kept && back && self.keeper.save_link(registration.data.clone()).await.is_err() {
                        self.page.log("warn", "the registration was not saved");
                    }
                    let made = Made { tunnel, registration };
                    if was_kept || known(&made.registration) {
                        return Ok(made);
                    }
                    self.step(number, Step::Measuring);
                    let speed = made.tunnel.speed().await;
                    let kilobytes = |speed: Option<u64>| speed.map_or("unknown".into(), |speed| format!("{} kB/s", speed / 1000));
                    let direct = parts.link.direct_speed();
                    self.page.log("info", format!("new gateways measured: {}, this line without them: {}", kilobytes(speed), kilobytes(direct)));
                    let Some(speed) = speed.filter(|speed| poor(*speed, direct)) else {
                        return Ok(made);
                    };
                    self.page.log("warn", "these gateways are slow: trying others");
                    avoid.extend([made.registration.entry.id.clone(), made.registration.exit.id.clone()]);
                    let worse = match best.take() {
                        Some((other, held)) if other >= speed => {
                            *best = Some((other, held));
                            Some(made)
                        }
                        held => {
                            *best = Some((speed, made));
                            held.map(|(_, held)| held)
                        }
                    };
                    if let Some(worse) = worse {
                        worse.tunnel.down().await;
                    }
                }
                Err(error) => {
                    let (ms, why) = (began.elapsed().as_millis(), loggable(&error.words));
                    self.page.log("warn", format!("tunnel {route} with {which} did not come up in {ms} ms, {}: {why}", error.code));
                    avoid.extend([registration.entry.id.clone(), registration.exit.id.clone()]);
                    if !was_kept {
                        (kept, back) = (old.take(), true);
                    }
                    if error.last && kept.is_none() {
                        return Err(error);
                    }
                    if self.network_blocks(&error, &registration.entry.id, &mut silent) && kept.is_none() {
                        return Err(blocked());
                    }
                    fail = error;
                }
            }
        }
        if lock(&self.inner).budget.used_up(&self.timings) {
            return Err(spent_up());
        }
        if fail.code == ENTRY_SILENT {
            fail.code = "failed";
        }
        Err(fail)
    }

    fn take_slot(&self, number: u64, round: &mut Round) -> Option<u64> {
        let mut inner = lock(&self.inner);
        let by_person = inner.attempt.as_ref().is_some_and(|a| a.number == number && a.by_person);
        inner.budget.take(&self.timings, round, by_person)
    }

    /// Takes in one tunnel that did not come up, and says whether it is the network that stops it.
    fn network_blocks(&self, error: &Fail, entry: &str, silent: &mut Vec<String>) -> bool {
        let mut inner = lock(&self.inner);
        if error.code != ENTRY_SILENT {
            silent.clear();
            inner.blocked = false;
            return false;
        }
        if !silent.iter().any(|id| id == entry) {
            silent.push(entry.to_owned());
        }
        inner.blocked |= silent.len() >= SILENT_ENTRIES;
        inner.blocked
    }

    /// Tickets of both kinds as last read.
    fn held(&self) -> Option<u64> {
        lock(&self.inner).view.tickets.map(|t| t.entry + t.exit)
    }

    async fn register(
        self: Arc<Self>,
        number: u64,
        parts: &Parts,
        choice: &Choice,
        avoid: &[String],
        slot: u64,
        round: &mut Round,
    ) -> Result<Registration, Fail> {
        let out_of_tickets = lock(&self.inner).view.tickets.is_none_or(|t| t.entry == 0 || t.exit == 0);
        if out_of_tickets {
            if let Err(fail) = self.stocked(number).await {
                lock(&self.inner).budget.give_back(slot, round);
                return Err(fail);
            }
        }
        self.step(number, Step::Registering);
        let before = self.held();
        // In a task of its own: giving the attempt up does not throw away what is being paid for.
        let turn = self.register_turn.clone().lock_owned().await;
        let (engine, parts, choice, avoid) = (self.clone(), parts.clone(), choice.clone(), avoid.to_vec());
        let task = tokio::spawn(async move {
            let _turn = turn;
            let registration = parts.link.register(&choice, &avoid).await;
            engine.read_view(&parts).await;
            // Kept even if its tunnel does not come up: the next attempt tries it again and spends nothing.
            if let Ok(made) = &registration {
                if engine.keeper.save_link(made.data.clone()).await.is_err() {
                    engine.page.log("warn", "the registration was not saved");
                }
            }
            registration
        });
        self.spends(task.abort_handle());
        let registration = task.await.unwrap_or_else(|_| Err(Fail::new("failed", "Registering was stopped.")));
        // A failure before anything was paid costs nothing, and is not counted.
        if before.is_some() && self.held() == before {
            lock(&self.inner).budget.give_back(slot, round);
        }
        registration
    }

    async fn finish(self: Arc<Self>, number: u64, made: Result<Made, Fail>) {
        let unused = {
            let mut inner = lock(&self.inner);
            if inner.attempt.as_ref().is_none_or(|a| a.number != number) {
                made.ok().map(|m| m.tunnel)
            } else {
                let Some(attempt) = inner.attempt.take() else { return };
                let result = match made {
                    Ok(made) => {
                        inner.failures = 0;
                        inner.blocked = false;
                        inner.budget.reset();
                        if let Some(before) = inner.live.replace(Live::start(&self, number, made.tunnel, made.registration)) {
                            before.retire(self.leave.subscribe(), self.timings.tick);
                        }
                        Ok(())
                    }
                    // The tunnel it was to take the place of goes on.
                    Err(fail) if inner.live.is_some() => Err(fail),
                    Err(fail) => {
                        // Who may not connect is told each time, at no cost: there is nothing to wait out.
                        if !matches!(fail.code, "signed-out" | "no-subscription") {
                            inner.failures += 1;
                            inner.failed = Some((fail.clone(), Instant::now()));
                        }
                        Err(fail)
                    }
                };
                attempt.done.send_replace(Some(result));
                None
            }
        };
        if let Some(tunnel) = unused {
            tunnel.down().await;
        }
        self.publish();
    }

    /// How long after a failure a stream is told of it instead of starting over.
    fn wait_after(&self, failures: u32, fail: &Fail) -> Duration {
        // Nothing answered and nothing was paid: the network may be back at any moment, and finding out is free.
        if matches!(fail.code, "offline" | "blocked") {
            return self.timings.offline_wait;
        }
        let doubled = self.timings.failed_wait.saturating_mul(1 << failures.saturating_sub(1).min(16));
        doubled.min(self.timings.failed_max)
    }

    /// The person asked: whatever failed before, try now.
    /// `fresh`: with other gateways than those in use.
    pub(super) async fn connect(self: Arc<Self>, choice: Choice, fresh: bool) -> Result<(), Fail> {
        let parts = self.parts()?;
        let (done, before) = {
            let mut inner = lock(&self.inner);
            if !inner.view.signed_in {
                return Err(Fail::new("signed-out", "You are signed out."));
            }
            let changed = inner.choice != choice;
            inner.choice = choice.clone();
            inner.failures = 0;
            inner.short_lives = 0;
            if fresh {
                let kept = self.keeper.link().and_then(|data| parts.link.restore(&data));
                let used = inner.live.as_ref().map(|live| (live.entry.id.clone(), live.exit.id.clone()));
                if let Some((entry, exit)) = used.or_else(|| kept.map(|kept| (kept.entry.id, kept.exit.id))) {
                    inner.shunned.extend([entry, exit]);
                    let over = inner.shunned.len().saturating_sub(8);
                    inner.shunned.drain(..over);
                }
            }
            let stays = !fresh && inner.live.as_ref().is_some_and(|live| {
                // an old registration is replaced now, unless something runs through it
                let renew = self.is_old(live.at) && live.streams() == 0 && self.may_renew(&inner);
                choice.allows(&live.entry, &live.exit) && !renew
            });
            if stays {
                return Ok(());
            }
            let before = inner.live.take().map(Live::end);
            self.leave.send_replace(());
            if changed || fresh {
                Self::end_attempt(&mut inner, Fail::new(SUPERSEDED, "Another connection was asked for."));
            }
            // The person may be on another network by now: it is found out again.
            inner.blocked = false;
            let done = self.attempt(&mut inner);
            if let Some(attempt) = &mut inner.attempt {
                attempt.by_person = true;
            }
            (done, before)
        };
        if let Some(tunnel) = before {
            tokio::spawn(async move { tunnel.down().await });
        }
        self.publish();
        outcome(done).await.map_err(|fail| match fail.code {
            SUPERSEDED => Fail::new("failed", fail.words),
            _ => fail,
        })
    }

    pub(super) fn disconnect(&self) {
        self.leave.send_replace(());
        let before = {
            let mut inner = lock(&self.inner);
            Self::end_attempt(&mut inner, Fail::new("failed", "The connection was closed."));
            inner.failed = None;
            inner.failures = 0;
            inner.short_lives = 0;
            inner.live.take().map(Live::end)
        };
        if let Some(tunnel) = before {
            tokio::spawn(async move { tunnel.down().await });
        }
        self.publish();
    }

    /// The tunnel that is up, or the attempt to wait for.
    fn tunnel(self: &Arc<Self>) -> Result<Result<(Arc<dyn Tunnel>, watch::Receiver<()>), watch::Receiver<Outcome>>, Fail> {
        let mut inner = lock(&self.inner);
        if !inner.view.signed_in {
            return Err(Fail::new("signed-out", "You are signed out."));
        }
        if let Some(live) = &inner.live {
            return Ok(Ok(live.share()));
        }
        if self.nym_is_slow(&inner) {
            return Err(waiting_for_nym());
        }
        if inner.attempt.is_none() {
            if let Some((fail, at)) = &inner.failed {
                if at.elapsed() < self.wait_after(inner.failures, fail) {
                    return Err(as_refusal(fail.clone()));
                }
            }
        }
        Ok(Err(self.attempt(&mut inner)))
    }

    /// A stream to `host`, connecting first when there is no tunnel. The receiver ends with the tunnel.
    pub async fn open(self: Arc<Self>, host: &str, port: u16) -> Result<(Box<dyn Bytes>, watch::Receiver<()>), Fail> {
        let wait = self.timings.stream_wait;
        let engine = self.clone();
        let tunnel = tokio::time::timeout(wait, async move {
            loop {
                match engine.tunnel()? {
                    Ok(live) => return Ok(live),
                    Err(done) => {
                        engine.publish();
                        match outcome(done).await {
                            Err(fail) if fail.code != SUPERSEDED => return Err(as_refusal(fail)),
                            _ => {}
                        }
                    }
                }
            }
        });
        let (tunnel, gone) = tunnel.await.map_err(|_| match lock(&self.inner).attempt.as_ref().map(|attempt| attempt.step) {
            Some(Step::GettingTickets) => waiting_for_nym(),
            _ => Fail::new("timeout", "The connection took too long."),
        })??;
        Ok((tunnel.open(host, port).await?, gone))
    }
}
