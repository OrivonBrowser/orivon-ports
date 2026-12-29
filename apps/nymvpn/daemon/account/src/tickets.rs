//! Keeping a stock of tickets and spending them. Nym allows each device 9 new books, then one every
//! 15 minutes, so a request is recorded before it is sent and finished rather than repeated. Nym gives most books
//! in seconds and some never: a request it has not answered stays wanted while others are made at growing pauses.

use std::time::Duration;

use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use nym_credentials_interface::{BandwidthCredential, Base58, TicketType, VerificationKeyAuth};
use nym_crypto::asymmetric::ed25519;
use time::Date;
use tokio::time::Instant;

use crate::account::{account_error, Account};
use crate::api::{ApiError, Auth};
use crate::book::{self, PER_BOOK};
use crate::error::{failed, Error};
use crate::keys::{AccountKeys, DeviceKey};
use crate::secret::Secret;
use crate::state::{Book, Epoch, ExpirySignatures, Pending, State, Upgrade};
use crate::wire::{Items, MasterKey, PartialKeys, Shares, Signatures, ZkNym};

/// A kind is restocked when this many tickets or fewer remain that are good for `KEPT_AHEAD` more days.
const LOW: u64 = 20;
/// Days that Nym may give no tickets without a device in use running out.
const KEPT_AHEAD: i64 = 3;
/// How often a request is looked at while the newest one is younger than so many seconds; `POLL_LATE` after that.
const POLLS: [(i64, u64); 3] = [(30, 2), (120, 5), (900, 15)];
const POLL_LATE: u64 = 60;
/// How often when there are enough tickets without what is still owed.
const POLL_SPARE: u64 = 900;
/// Seconds after the newest request before another is made, by how many wait already. The last stands for more.
const ASK_AGAIN: [i64; 4] = [180, 420, 900, 1800];
/// Requests of a kind that are kept waiting; the oldest makes room for a new one.
const MOST_WAITING: usize = 8;
/// The pause after a request that got no answer doubles from the first to the second, in seconds.
const RETRY: (u64, u64) = (5, 60);
/// A request whose shares do not open this many times is dropped.
const BAD_SHARES_TRIES: u8 = 2;
/// How often a dropped one is asked anew.
const ASK_ANEW: Duration = Duration::from_secs(3600);
/// How long the server's clock is waited for before a date is used.
const CLOCK_WAIT: Duration = Duration::from_secs(10);
/// How many of Nym's records are tried against a request whose answer was lost.
const CANDIDATES: usize = 5;
const FAIR_USAGE: &str = "e0b78604-bb9b-4524-add1-f50fe26144c6";
const UPSTREAM_BUSY: &str = "b4f0a4a9-7c31-4e7c-9b0e-52c1f8e2d6a7";

#[derive(Default)]
pub(crate) struct Restock {
    /// Nothing is sent before this: Nym asked for it.
    quiet: Option<Instant>,
    /// No new book is asked for before this, and why.
    refused: Option<(Instant, Error)>,
    /// The last pause after a request that got no answer.
    pause: u64,
    /// When a request was last dropped for shares that would not open.
    reasked: Option<Instant>,
}

/// What one look at a kind of ticket found.
#[derive(Clone, Debug, PartialEq)]
pub struct Tended {
    pub held: u64,
    /// A gateway can be paid: with a ticket, or with the token Nym gives while its network is being upgraded.
    pub ready: bool,
    /// When Nym was asked for the oldest book it still owes, in Unix seconds.
    pub asked: Option<i64>,
    /// When there is something to look for again. `None`: not before tickets have been used.
    pub again: Option<Duration>,
    /// What went wrong in this look, or why no book may be asked for now.
    pub trouble: Option<Error>,
}

fn slot(kind: TicketType) -> Result<usize, Error> {
    match kind {
        TicketType::V1WireguardEntry => Ok(0),
        TicketType::V1WireguardExit => Ok(1),
        _ => Err(failed("this kind of ticket is not used")),
    }
}

pub(crate) fn left(state: &State, kind: TicketType, today: Date) -> u64 {
    let kind = kind.to_string();
    state
        .books
        .iter()
        .filter(|book| book.kind == kind && book.expiration >= today)
        .map(|book| PER_BOOK.saturating_sub(book.spent))
        .sum()
}

/// Of those, the ones that are still good `KEPT_AHEAD` days from now.
fn left_ahead(state: &State, kind: TicketType, today: Date) -> u64 {
    left(state, kind, today + time::Duration::days(KEPT_AHEAD))
}

fn has_epoch(state: &State, epoch: u64) -> bool {
    state.epochs.iter().any(|kept| kept.id == epoch)
}

fn has_dates(state: &State, epoch: u64, expiration: Date) -> bool {
    state.expiry_signatures.iter().any(|kept| kept.epoch == epoch && kept.expiration == expiration)
}

fn has_public_data(state: &State, epoch: u64, expiration: Date) -> bool {
    has_epoch(state, epoch) && has_dates(state, epoch, expiration)
}

fn drop_expired(state: &mut State, today: Date, now: i64) {
    state.books.retain(|book| book.expiration >= today && book.spent < PER_BOOK);
    state.pending.retain(|pending| pending.expiration >= today);
    let books = &state.books;
    state.expiry_signatures.retain(|kept| books.iter().any(|book| book.epoch == kept.epoch && book.expiration == kept.expiration));
    state.epochs.retain(|epoch| books.iter().any(|book| book.epoch == epoch.id));
    if state.upgrade.as_ref().is_some_and(|upgrade| upgrade.expires <= now) {
        state.upgrade = None;
    }
}

/// What a failed request for a book means: what to say, and how long to leave Nym alone.
struct Failure {
    error: Error,
    pause: Option<u64>,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        let pause = match error {
            Error::Offline(_) => None,
            Error::SignedOut => Some(0),
            _ => Some(60),
        };
        Failure { error, pause }
    }
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        match error {
            ApiError::Offline(words) => Failure { error: Error::Offline(words), pause: None },
            // the server's bucket gains one book every 15 minutes
            ApiError::Limited(seconds) => {
                let seconds = seconds.unwrap_or(900);
                Failure { error: Error::Wait(seconds), pause: Some(seconds) }
            }
            ApiError::Refused { reference: Some(code), .. } if code == FAIR_USAGE => {
                Failure { error: Error::FairUsage, pause: Some(3600) }
            }
            ApiError::Refused { reference: Some(code), .. } if code == UPSTREAM_BUSY => {
                Failure { error: Error::Wait(300), pause: Some(300) }
            }
            refused => account_error(refused).into(),
        }
    }
}

impl Failure {
    fn bad_shares(&self) -> bool {
        matches!(&self.error, Error::Failed(words) if words == book::BAD_SHARES)
    }
}

struct Who {
    keys: AccountKeys,
    device: DeviceKey,
    generation: u64,
    /// The path of this device's ticket records.
    path: String,
}

enum Looked {
    Stored,
    /// Nym has it and has not issued it.
    Waiting,
    /// Nym does not have it, or it is not ours.
    Gone,
}

/// How often a request made `age` seconds ago is looked at.
fn poll_after(age: i64) -> Duration {
    let every = POLLS.iter().find(|(limit, _)| age < *limit).map_or(POLL_LATE, |(_, every)| *every);
    Duration::from_secs(every)
}

/// How many seconds ago the newest of `waiting` was made. One dated later than now, by a clock that was set back since, is passed over.
fn newest_age(waiting: &[&Pending], now: i64) -> Option<i64> {
    waiting.iter().map(|pending| now - pending.asked_at).filter(|age| *age >= 0).min()
}

/// Whether another book may be asked for beside those.
fn due(waiting: &[&Pending], now: i64) -> bool {
    let Some(last) = waiting.len().checked_sub(1) else { return true };
    newest_age(waiting, now).is_none_or(|age| age >= ASK_AGAIN[last.min(ASK_AGAIN.len() - 1)])
}

fn jwt_expiry(token: &str) -> Option<i64> {
    let claims = BASE64_URL_SAFE_NO_PAD.decode(token.split('.').nth(1)?).ok()?;
    serde_json::from_slice::<serde_json::Value>(&claims).ok()?.get("exp")?.as_i64()
}

impl Account {
    /// One look at the tickets of `kind`: takes what Nym has issued since, and asks for a book when few are left. It never
    /// waits for Nym to issue one; `again` says when to look next.
    pub async fn tend(&self, kind: TicketType) -> Tended {
        let mut restock = match slot(kind) {
            Ok(slot) => self.restock[slot].lock().await,
            Err(error) => return Tended { held: 0, ready: false, asked: None, again: None, trouble: Some(error) },
        };
        let looked = match restock.quiet.filter(|until| Instant::now() < *until) {
            Some(until) => Err(Error::Wait(seconds_to(until)).into()),
            None => self.look(kind, &mut restock).await,
        };
        let inner = self.inner.lock().await;
        let now = self.api.now();
        let held = left(&inner.state, kind, now.date());
        let name = kind.to_string();
        let unix = now.unix_timestamp();
        let waiting: Vec<&Pending> = inner.state.pending.iter().filter(|pending| pending.kind == name).collect();
        let every = match left_ahead(&inner.state, kind, now.date()) > LOW {
            true => Duration::from_secs(POLL_SPARE),
            false => poll_after(newest_age(&waiting, unix).unwrap_or(0)),
        };
        // Only what Nym is known to have; an earlier version kept no time, which counts as now.
        let asked = waiting.iter().filter(|pending| pending.id.is_some());
        let asked = asked.map(|pending| if pending.asked_at == 0 { unix } else { pending.asked_at.min(unix) }).min();
        let mut tended = Tended {
            held,
            ready: held > 0 || inner.state.upgrade.is_some(),
            asked,
            again: (!waiting.is_empty()).then_some(every),
            trouble: None,
        };
        let waits = !waiting.is_empty();
        match looked {
            Ok(()) => {
                restock.pause = 0;
                // Refused earlier, and nothing is on its way: that is still why none comes.
                if let Some((until, error)) = restock.refused.clone().filter(|(until, _)| !waits && Instant::now() < *until) {
                    tended.again = Some(until - Instant::now());
                    tended.trouble = Some(error);
                }
            }
            Err(Failure { error, pause }) => {
                let pause = pause.unwrap_or_else(|| {
                    restock.pause = (restock.pause * 2).clamp(RETRY.0, RETRY.1);
                    restock.pause
                });
                // What is on its way is looked at no later than it would have been, but not sooner than Nym was asked to be left alone.
                let quiet = restock.quiet.map_or(0, seconds_to);
                tended.again = Some(Duration::from_secs(if waits { pause.min(POLL_LATE).max(quiet) } else { pause.max(1) }));
                tended.trouble = Some(error);
            }
        }
        if matches!(tended.trouble, Some(Error::SignedOut | Error::NoSubscription)) {
            tended.again = None;
        }
        tended
    }

    async fn look(&self, kind: TicketType, restock: &mut Restock) -> Result<(), Failure> {
        if self.signed_in().await {
            self.sync_date().await;
        }
        let name = kind.to_string();
        let (records, idle, bare) = {
            let mut inner = self.inner.lock().await;
            if !inner.state.signed_in {
                return Err(Error::SignedOut.into());
            }
            let now = self.api.now();
            drop_expired(&mut inner.state, now.date(), now.unix_timestamp());
            let state = &inner.state;
            let records: Vec<Pending> = state.pending.iter().filter(|pending| pending.kind == name).cloned().collect();
            let enough = state.upgrade.is_some() || left_ahead(state, kind, now.date()) > LOW;
            let bare = state.books.iter().find(|book| book.kind == name && !has_public_data(state, book.epoch, book.expiration));
            let bare = bare.map(|book| (book.epoch, book.expiration));
            (records, enough && bare.is_none() && state.pending.iter().all(|pending| pending.kind != name), bare)
        };
        if idle {
            return Ok(());
        }
        let (keys, device, generation) = self.keys().await?;
        let path = format!("public/v1/account/{}/device/{}/zknym", keys.address, device.identity());
        let who = Who { keys, device, generation, path };
        if let Some((epoch, expiration)) = bare {
            // Not needed until a ticket is spent, and better had before Nym cannot be reached.
            let _ = self.ensure_public_data(generation, epoch, expiration).await;
        }
        for record in records {
            let looked = match &record.id {
                Some(id) => self.collect(&who, &record, id).await,
                None => self.find(&who, &record).await,
            };
            let looked = match looked {
                Err(failure) if failure.bad_shares() => match self.shares_failed(&who, &record, restock).await? {
                    true => Looked::Gone,
                    false => return Err(failure),
                },
                Err(failure) => return Err(self.told_to_wait(failure, restock)),
                Ok(looked) => looked,
            };
            if matches!(looked, Looked::Gone) {
                self.discard(&who, &record).await?;
            }
        }
        self.ask_if_low(&who, kind, restock).await
    }

    /// A 429 to a look at what is on its way stops every request for as long as it says.
    fn told_to_wait(&self, failure: Failure, restock: &mut Restock) -> Failure {
        if let Error::Wait(seconds) = failure.error {
            restock.quiet = Some(Instant::now() + Duration::from_secs(seconds));
        }
        failure
    }

    async fn ask_if_low(&self, who: &Who, kind: TicketType, restock: &mut Restock) -> Result<(), Failure> {
        let name = kind.to_string();
        let oldest = {
            let inner = self.inner.lock().await;
            let (state, now) = (&inner.state, self.api.now());
            if state.upgrade.is_some() || left_ahead(state, kind, now.date()) > LOW {
                return Ok(());
            }
            let waiting: Vec<&Pending> = state.pending.iter().filter(|pending| pending.kind == name).collect();
            if !due(&waiting, now.unix_timestamp()) {
                return Ok(());
            }
            if !state.summary.as_ref().is_some_and(|summary| summary.subscribed(now)) {
                return Err(Error::NoSubscription.into());
            }
            if restock.refused.as_ref().is_some_and(|(until, _)| Instant::now() < *until) {
                return Ok(());
            }
            waiting.iter().min_by_key(|pending| pending.asked_at).filter(|_| waiting.len() >= MOST_WAITING).map(|pending| (*pending).clone())
        };
        if let Some(oldest) = oldest {
            self.discard(who, &oldest).await?;
        }
        let asked = self.request_book(who, kind, restock).await;
        if let Err(Failure { error, pause: Some(pause) }) = &asked {
            restock.refused = Some((Instant::now() + Duration::from_secs(*pause), error.clone()));
        }
        asked
    }

    /// Reads the server's clock, without waiting long for it: a ticket is dated by it.
    async fn sync_date(&self) {
        let _ = tokio::time::timeout(CLOCK_WAIT, self.api.sync_clock()).await;
    }

    /// Counts a failure to open a request's shares. Says whether it was dropped and a new one may be asked for
    /// now; an error waits for the next hour.
    async fn shares_failed(&self, who: &Who, record: &Pending, restock: &mut Restock) -> Result<bool, Failure> {
        let tries = self
            .commit(who.generation, |state| {
                let pending = state.pending.iter_mut().find(|pending| pending.request_info == record.request_info);
                pending.map_or(BAD_SHARES_TRIES, |pending| {
                    pending.bad_shares = pending.bad_shares.saturating_add(1);
                    pending.bad_shares
                })
            })
            .await?;
        if tries < BAD_SHARES_TRIES {
            return Ok(false);
        }
        self.discard(who, record).await?;
        if restock.reasked.is_some_and(|at| at.elapsed() < ASK_ANEW) {
            restock.refused = Some((Instant::now() + ASK_ANEW, failed(book::BAD_SHARES)));
            return Err(Failure { error: failed(book::BAD_SHARES), pause: Some(ASK_ANEW.as_secs()) });
        }
        restock.reasked = Some(Instant::now());
        Ok(true)
    }

    async fn request_book(&self, who: &Who, kind: TicketType, restock: &mut Restock) -> Result<(), Failure> {
        let asked = book::ask(&who.keys, kind, self.api.now())?;
        let mut record = Pending {
            id: None,
            kind: kind.to_string(),
            expiration: asked.expiration,
            request_info: asked.request_info,
            bad_shares: 0,
            asked_at: self.api.now().unix_timestamp(),
        };
        let kept = record.clone();
        self.commit(who.generation, |state| state.pending.push(kept)).await?;
        let body = serde_json::json!({
            "withdrawalRequest": asked.withdrawal,
            "ecashPubkey": asked.ecash_public_key,
            "expirationDate": format_day(asked.expiration),
            "ticketbookType": record.kind,
            "epochAware": true,
        })
        .to_string();
        let answer: ZkNym = match self.api.send("POST", &who.path, Auth::Device(&who.device), Some(body)).await {
            Ok(answer) => answer,
            // Nym may have taken it: the record stays, to be looked for
            Err(ApiError::Offline(words)) => return Err(ApiError::Offline(words).into()),
            Err(refused) => {
                // an answer of success or of a server fault may follow a request Nym did take
                if !matches!(refused, ApiError::Refused { status: 200..=299 | 500.., .. }) {
                    self.discard(who, &record).await?;
                }
                return Err(refused.into());
            }
        };
        if answer.ticketbook_type != record.kind {
            self.discard(who, &record).await?;
            return Err(failed("Nym answered with another kind of ticket").into());
        }
        record.id = Some(answer.id.clone());
        let info = record.request_info.clone();
        self.commit(who.generation, |state| {
            if let Some(pending) = state.pending.iter_mut().find(|pending| pending.request_info == info) {
                pending.id = Some(answer.id.clone());
            }
        })
        .await?;
        let looked = self.collect(who, &record, record.id.as_deref().unwrap_or_default()).await;
        if looked.as_ref().is_err_and(Failure::bad_shares) {
            let _ = self.shares_failed(who, &record, restock).await;
        }
        match looked {
            Ok(Looked::Stored | Looked::Waiting) => Ok(()),
            Ok(Looked::Gone) => {
                self.discard(who, &record).await?;
                Err(failed("Nym lost the ticket request").into())
            }
            // It is asked for, and looked at again soon: a lost look is no refusal.
            Err(Failure { error: Error::Offline(_) | Error::Wait(_), .. }) => Ok(()),
            Err(failure) => Err(failure),
        }
    }

    async fn discard(&self, who: &Who, record: &Pending) -> Result<(), Error> {
        self.commit(who.generation, |state| state.pending.retain(|pending| pending.request_info != record.request_info))
            .await
    }

    /// Looks among Nym's records for the request whose answer was lost. The shares of another request do
    /// not open with this one, which is how ours is told apart. One Nym has not issued yet is taken for ours until then.
    async fn find(&self, who: &Who, record: &Pending) -> Result<Looked, Failure> {
        let listed: Items = self.api.get(&who.path, Auth::Device(&who.device)).await?;
        let known: Vec<String> = self.inner.lock().await.state.pending.iter().filter_map(|pending| pending.id.clone()).collect();
        let candidates = listed
            .items
            .into_iter()
            .filter(|item| item.ticketbook_type == record.kind && matches!(item.status.as_str(), "pending" | "active" | "upgrade_mode"))
            .filter(|item| !known.contains(&item.id))
            .rev()
            .take(CANDIDATES);
        let mut waiting = None;
        for item in candidates {
            match self.collect(who, record, &item.id).await {
                Ok(Looked::Stored) => return Ok(Looked::Stored),
                Ok(Looked::Waiting) => waiting = waiting.or(Some(item.id)),
                Ok(Looked::Gone) => {}
                Err(failure) if matches!(failure.error, Error::Failed(_) | Error::Refused { .. }) => {}
                Err(failure) => return Err(failure),
            }
        }
        let Some(id) = waiting else { return Ok(Looked::Gone) };
        self.commit(who.generation, |state| {
            if let Some(pending) = state.pending.iter_mut().find(|pending| pending.request_info == record.request_info) {
                pending.id = Some(id);
            }
        })
        .await?;
        Ok(Looked::Waiting)
    }

    async fn collect(&self, who: &Who, record: &Pending, id: &str) -> Result<Looked, Failure> {
        let answer = match self.api.get::<ZkNym>(&format!("{}/{id}", who.path), Auth::Device(&who.device)).await {
            Ok(answer) => answer,
            Err(ApiError::Refused { status: 404, .. }) => return Ok(Looked::Gone),
            Err(error) => return Err(error.into()),
        };
        match answer.status.as_str() {
            "pending" => Ok(Looked::Waiting),
            "active" => self.store_book(who, record, answer).await,
            "upgrade_mode" => self.store_upgrade(who, record, answer).await,
            _ => Ok(Looked::Gone),
        }
    }

    async fn store_upgrade(&self, who: &Who, record: &Pending, answer: ZkNym) -> Result<Looked, Failure> {
        let token = answer.upgrade_mode.ok_or_else(|| failed("Nym sent no upgrade token"))?.upgrade_mode_jwt;
        let expires = jwt_expiry(&token).ok_or_else(|| failed("Nym's upgrade token cannot be read"))?;
        let upgrade = Upgrade { token: Secret::new(token), expires };
        self.commit(who.generation, |state| {
            state.upgrade = Some(upgrade);
            state.pending.retain(|pending| pending.request_info != record.request_info);
        })
        .await?;
        Ok(Looked::Stored)
    }

    async fn master_key(&self, epoch: u64) -> Result<MasterKey, Failure> {
        let path = format!("public/v1/directory/zk-nyms/ticketbook/master-verification-key?epoch-id={epoch}");
        let master: MasterKey = self.api.get(&path, Auth::None).await?;
        if master.epoch_id != epoch {
            return Err(failed("Nym sent the key of another epoch").into());
        }
        Ok(master)
    }

    /// Opens the shares, keeps the book, and only then tells Nym it has arrived.
    async fn store_book(&self, who: &Who, record: &Pending, answer: ZkNym) -> Result<Looked, Failure> {
        let shares: Shares = answer
            .blinded_shares
            .and_then(|value| serde_json::from_value(value).ok())
            .ok_or_else(|| failed("Nym sent no ticket shares"))?;
        let epoch = shares.epoch_id;
        let master = self.master_key(epoch).await?;
        let path = format!("public/v1/directory/zk-nyms/ticketbook/partial-verification-keys?epoch-id={epoch}");
        let partial: PartialKeys = self.api.get(&path, Auth::None).await?;
        if partial.epoch_id != epoch {
            // the shares can never be opened with another epoch's keys
            self.discard(who, record).await?;
            return Err(failed("Nym's keys are of another epoch").into());
        }
        let key = VerificationKeyAuth::try_from_bs58(&master.bs58_encoded_key).map_err(|_| failed("Nym's key cannot be read"))?;
        let wallet = book::open(&who.keys, &record.request_info, &shares, &partial, &key)?;
        let stored = Book { kind: record.kind.clone(), epoch, expiration: record.expiration, spent: 0, wallet };
        self.commit(who.generation, |state| {
            state.books.push(stored);
            state.pending.retain(|pending| pending.request_info != record.request_info);
        })
        .await?;
        // what is missing is asked for again when a ticket is spent
        let _ = self.ensure_public_data(who.generation, epoch, record.expiration).await;
        let path = format!("{}/{}", who.path, answer.id);
        let _ = self.api.call("DELETE", &path, Auth::Device(&who.device), None).await;
        Ok(Looked::Stored)
    }

    /// Fetches an epoch's key and signatures once, and keeps them.
    async fn ensure_public_data(&self, generation: u64, epoch: u64, expiration: Date) -> Result<(), Failure> {
        let (has_epoch, has_dates) = {
            let inner = self.inner.lock().await;
            (has_epoch(&inner.state, epoch), has_dates(&inner.state, epoch, expiration))
        };
        let base = "public/v1/directory/zk-nyms/ticketbook";
        if !has_epoch {
            let master = self.master_key(epoch).await?;
            let path = format!("{base}/aggregated-coin-indices-signatures?epoch-id={epoch}");
            let coins: Signatures = self.api.get(&path, Auth::None).await?;
            let kept = Epoch { id: epoch, master_key: master.bs58_encoded_key, coin_signatures: coins.signatures };
            self.commit(generation, |state| {
                if !state.epochs.iter().any(|other| other.id == epoch) {
                    state.epochs.push(kept);
                }
            })
            .await?;
        }
        if !has_dates {
            let path = format!("{base}/aggregated-expiration-date-signatures?epoch-id={epoch}&expiration-date={}", format_day(expiration));
            let dates: Signatures = self.api.get(&path, Auth::None).await?;
            let kept = ExpirySignatures { epoch, expiration, signatures: dates.signatures };
            self.commit(generation, |state| {
                if !state.expiry_signatures.iter().any(|other| other.epoch == epoch && other.expiration == expiration) {
                    state.expiry_signatures.push(kept);
                }
            })
            .await?;
        }
        Ok(())
    }

    /// Spends one ticket of `kind` on `gateway`. The new count is kept before the credential is given out.
    pub async fn spend(&self, kind: TicketType, gateway: ed25519::PublicKey) -> Result<BandwidthCredential, Error> {
        slot(kind)?;
        let name = kind.to_string();
        if self.signed_in().await {
            self.sync_date().await;
        }
        let (keys, _, generation) = self.keys().await?;
        let (epoch, expiration) = {
            let mut inner = self.inner.lock().await;
            if !inner.state.signed_in {
                return Err(Error::SignedOut);
            }
            let now = self.api.now();
            drop_expired(&mut inner.state, now.date(), now.unix_timestamp());
            if let Some(upgrade) = &inner.state.upgrade {
                return Ok(BandwidthCredential::UpgradeModeJWT { token: upgrade.token.expose().to_string() });
            }
            let next = inner.state.books.iter().filter(|book| book.kind == name).min_by_key(|book| book.expiration);
            next.map(|book| (book.epoch, book.expiration)).ok_or(Error::NoTickets)?
        };
        self.ensure_public_data(generation, epoch, expiration).await.map_err(|failure| failure.error)?;

        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return Err(Error::SignedOut);
        }
        let now = self.api.now();
        let state = &mut inner.state;
        // the lock is held from reading the count to keeping it, so no ticket number is used twice
        let index = state
            .books
            .iter()
            .position(|book| book.kind == name && book.epoch == epoch && book.expiration == expiration && book.spent < PER_BOOK)
            .ok_or(Error::NoTickets)?;
        let public = state.epochs.iter().find(|kept| kept.id == epoch);
        let dates = state.expiry_signatures.iter().find(|kept| kept.epoch == epoch && kept.expiration == expiration);
        let (Some(public), Some(dates), Some(stored)) = (public, dates, state.books.get(index)) else {
            return Err(failed("the ticket book is incomplete"));
        };
        let ticket = book::Spend {
            wallet: &stored.wallet,
            epoch,
            spent: stored.spent,
            master_key: &public.master_key,
            coin_signatures: &public.coin_signatures,
            date_signatures: &dates.signatures,
            gateway: gateway.to_bytes(),
        };
        let credential = book::spend(&keys, ticket, now)?;
        if let Some(stored) = state.books.get_mut(index) {
            stored.spent += 1;
        }
        self.save(&inner).await?;
        Ok(credential)
    }
}

fn seconds_to(until: Instant) -> u64 {
    until.saturating_duration_since(Instant::now()).as_secs() + 1
}

fn format_day(date: Date) -> String {
    format!("{:04}-{:02}-{:02}", date.year(), u8::from(date.month()), date.day())
}
