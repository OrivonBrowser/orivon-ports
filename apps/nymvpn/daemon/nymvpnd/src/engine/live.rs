//! The tunnel that is up: its traffic and its death.

use std::{sync::Arc, time::Duration};

use tokio::{sync::watch, task::AbortHandle, time::Instant};

use super::{brief, loggable, Engine};
use crate::{
    backend::{Death, Fail, Hop, Registration, Tunnel},
    control::lock,
};

/// Tunnels that may die young one after the other before the program stops reconnecting by itself.
const MAX_SHORT_LIVES: u32 = 3;
/// Gateways left for giving nothing, within the budget's window, before the program stops reconnecting by itself.
const MAX_LEFT: usize = 3;
/// Registrations made anew because payments went to another device, within the budget's window. After these a tunnel is
/// simply lost when its ticket is used up, and connected again.
const MAX_STRAYS: usize = 3;

pub(super) struct Live {
    number: u64,
    tunnel: Arc<dyn Tunnel>,
    pub(super) entry: Hop,
    pub(super) exit: Hop,
    /// When the registration was made.
    pub(super) at: u64,
    pub(super) traffic: (u64, u64),
    /// Streams hold the receivers; dropping this ends them.
    gone: watch::Sender<()>,
    since: Instant,
    watcher: AbortHandle,
}

impl Live {
    pub(super) fn start(engine: &Arc<Engine>, number: u64, tunnel: Arc<dyn Tunnel>, registration: Registration) -> Self {
        let watcher = tokio::spawn(watch(engine.clone(), number, tunnel.clone())).abort_handle();
        let Registration { entry, exit, at, .. } = registration;
        Self { number, tunnel, entry, exit, at, traffic: (0, 0), gone: watch::channel(()).0, since: Instant::now(), watcher }
    }

    /// Streams that run through it or are being opened.
    pub(super) fn streams(&self) -> usize {
        self.gone.receiver_count()
    }

    pub(super) fn share(&self) -> (Arc<dyn Tunnel>, watch::Receiver<()>) {
        (self.tunnel.clone(), self.gone.subscribe())
    }

    /// Another tunnel has taken its place: it goes on for the streams that run through it and ends with the last of them.
    pub(super) fn retire(self, mut leave: watch::Receiver<()>, tick: Duration) {
        self.watcher.abort();
        tokio::spawn(async move {
            let unused = async {
                while self.streams() > 0 {
                    tokio::time::sleep(tick).await;
                }
            };
            tokio::select! {
                () = unused => {}
                _ = self.tunnel.dead() => {}
                _ = leave.changed() => {}
            }
            self.end().down().await;
        });
    }

    /// Ends its streams and hands back the tunnel, to be taken down.
    pub(super) fn end(self) -> Arc<dyn Tunnel> {
        self.watcher.abort();
        self.tunnel
    }
}

async fn watch(engine: Arc<Engine>, number: u64, tunnel: Arc<dyn Tunnel>) {
    let mut tick = tokio::time::interval(engine.timings.tick);
    let (dead, stray) = (tunnel.dead(), tunnel.stray());
    tokio::pin!(dead, stray);
    let mut told = false;
    let mut quiet: Option<Instant> = None;
    let mut noted = None;
    let death = loop {
        tokio::select! {
            death = &mut dead => break death,
            gateway = &mut stray, if !told => {
                told = true;
                engine.replace(number, gateway);
            }
            _ = tick.tick() => {
                if let Some(live) = lock(&engine.inner).live.as_mut().filter(|l| l.number == number) {
                    live.traffic = tunnel.traffic();
                    quiet = (live.streams() == 0).then(|| quiet.unwrap_or_else(Instant::now));
                }
                if quiet.is_some_and(|since| since.elapsed() >= engine.timings.renew_idle) {
                    engine.renew(number);
                }
                let note = tunnel.note();
                if note != noted {
                    engine.page.log("info", loggable(note.as_deref().unwrap_or_default()));
                    noted = note;
                }
                engine.publish();
            }
        }
    };
    engine.died(number, death);
}

impl Engine {
    /// Replaces an old registration while nothing runs through its tunnel.
    fn renew(self: &Arc<Self>, number: u64) {
        let tunnel = {
            let mut inner = lock(&self.inner);
            let old = inner.live.as_ref().is_some_and(|l| l.number == number && l.streams() == 0 && self.is_old(l.at));
            if !old || inner.attempt.is_some() || !self.may_renew(&inner) {
                return;
            }
            let Some(live) = inner.live.take() else { return };
            drop(self.attempt(&mut inner));
            live.end()
        };
        tokio::spawn(async move { tunnel.down().await });
        self.publish();
    }

    /// Registers again beside a tunnel that a payment does not prolong. With the same two gateways, so that sites see the same
    /// address, unless this one has done it before.
    fn replace(self: &Arc<Self>, number: u64, gateway: String) {
        {
            let mut inner = lock(&self.inner);
            let Some(both) = inner.live.as_ref().filter(|l| l.number == number).map(|l| (l.entry.clone(), l.exit.clone())) else {
                return;
            };
            inner.strays.retain(|(_, at)| at.elapsed() < self.timings.budget_window);
            if inner.attempt.is_some() || inner.strays.len() >= MAX_STRAYS {
                return;
            }
            if inner.strays.iter().any(|(id, _)| *id == gateway) {
                inner.shunned.push(gateway.clone());
                let over = inner.shunned.len().saturating_sub(8);
                inner.shunned.drain(..over);
            } else {
                inner.let_go = Some(both);
            }
            inner.strays.push((gateway.clone(), Instant::now()));
            drop(self.attempt(&mut inner));
        }
        self.page.log("warn", format!("gateway {} counts what it is paid for another device: registering again beside this tunnel", brief(&gateway)));
        self.publish();
    }

    fn died(self: &Arc<Self>, number: u64, death: Death) {
        let tunnel = {
            let mut inner = lock(&self.inner);
            if inner.live.as_ref().is_none_or(|l| l.number != number) {
                return;
            }
            let Some(live) = inner.live.take() else { return };
            let lived = live.since.elapsed().as_secs();
            let young = live.since.elapsed() < self.timings.short_life;
            let mut give_up = None;
            if let Death::Unpaid(gateway) = death {
                self.page.log("warn", format!("gateway {} took a payment and gave nothing: leaving it", brief(&gateway)));
                inner.shunned.push(gateway);
                let over = inner.shunned.len().saturating_sub(8);
                inner.shunned.drain(..over);
                inner.left.push_back(Instant::now());
                while inner.left.front().is_some_and(|at| at.elapsed() >= self.timings.budget_window) {
                    inner.left.pop_front();
                }
                if inner.left.len() >= MAX_LEFT {
                    // the longest wait there is, so that tickets are not fed to gateways that give nothing
                    inner.failures = 100;
                    give_up = Some("Several NymVPN gateways took tickets and gave nothing. Try again later.");
                }
            } else {
                inner.short_lives = if young { inner.short_lives + 1 } else { 0 };
                let megabytes = (live.traffic.0 + live.traffic.1) / 1_000_000;
                let how = if death == Death::LetGo {
                    inner.let_go = Some((live.entry.clone(), live.exit.clone()));
                    "one gateway let go of this device"
                } else {
                    "the tunnel stopped answering"
                };
                let left = live.tunnel.left().map(|left| format!("; {left}")).unwrap_or_default();
                self.page.log("warn", format!("{how} after {lived} s and {megabytes} MB{left}"));
                if inner.short_lives >= MAX_SHORT_LIVES {
                    inner.short_lives = 0;
                    inner.failures += 1;
                    give_up = Some("The connection keeps dropping.");
                }
            }
            match give_up {
                Some(words) => inner.failed = Some((Fail::new("failed", words), Instant::now())),
                None => drop(self.attempt(&mut inner)),
            }
            live.end()
        };
        tokio::spawn(async move { tunnel.down().await });
        self.publish();
    }
}
