//! Signing in and out, and what the account is.

use std::sync::Arc;
use std::time::Duration;

use nym_credentials_interface::TicketType;
use serde::Serialize;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::sync::{Mutex, MutexGuard};

use crate::api::{Api, ApiError, Auth};
use crate::error::{failed, Error};
use crate::keys::{self, AccountKeys, DeviceKey};
use crate::state::{Cached, Credentials, State, VERSION};
use crate::tickets::{self, Restock};
use crate::wire::Summary;
use crate::{Http, Store};

const DEVICE_GONE: &str = "235ba475-8c64-4c46-8147-d1d523df972c";
/// How long a sign out waits for Nym before it goes on alone.
const LOGOUT_WAIT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Device {
    pub id: String,
    /// The account was made for the person, from a code or while they paid, so its words may still have to be saved.
    pub made: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Subscription {
    pub active: bool,
    pub until: Option<String>,
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Usage {
    #[serde(rename = "usedGB")]
    pub used_gb: f64,
    #[serde(rename = "limitGB")]
    pub limit_gb: f64,
    #[serde(rename = "resetsOn")]
    pub resets_on: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct TicketsLeft {
    pub entry: u64,
    pub exit: u64,
}

/// The account as the page shows it (`PROTOCOL.md`, `status`).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct View {
    pub account: Option<Device>,
    pub subscription: Option<Subscription>,
    pub usage: Option<Usage>,
    pub tickets: Option<TicketsLeft>,
    /// Whether this is what was kept, because Nym has not answered this time.
    pub stale: bool,
}

pub(crate) struct Inner {
    pub state: State,
    /// Grows at every change of account, so work begun for the old one writes nothing.
    pub generation: u64,
    pub fresh: bool,
}

pub struct Account {
    pub(crate) api: Api,
    pub(crate) store: Arc<dyn Store>,
    pub(crate) inner: Mutex<Inner>,
    /// One request for a kind of ticket at a time, and when the next one is allowed.
    pub(crate) restock: [Mutex<Restock>; 2],
    /// One sign in, refresh or sign out at a time.
    session: Mutex<()>,
}

pub(crate) fn parse_time(text: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(text, &Rfc3339).ok().or_else(|| {
        let format = time::macros::format_description!("[year]-[month]-[day]");
        let date = time::Date::parse(text.get(..10)?, &format).ok()?;
        Some(date.midnight().assume_utc())
    })
}

impl Cached {
    fn from(summary: &Summary) -> Self {
        let active = summary.subscription.active.as_ref();
        Cached {
            status: summary.account.status.clone(),
            until: active.map(|sub| sub.valid_until_utc.clone()),
            kind: active.and_then(|sub| sub.kind.clone()),
            used_gb: summary.fair_usage.used_gb,
            limit_gb: summary.fair_usage.limit_gb,
            resets_on: summary.fair_usage.resets_on.clone(),
            usage_unknown: summary.fair_usage.data_unavailable,
        }
    }

    pub(crate) fn subscribed(&self, now: OffsetDateTime) -> bool {
        self.status == "active" && self.until.as_deref().and_then(parse_time).is_some_and(|until| until > now)
    }

    fn usage_left(&self) -> bool {
        self.usage_unknown || (self.limit_gb > 0.0 && self.used_gb < self.limit_gb)
    }
}

impl Account {
    /// Takes up what [`Store`] kept. Nothing reaches the network here.
    pub fn open(saved: Option<serde_json::Value>, http: Arc<dyn Http>, store: Arc<dyn Store>) -> Result<Self, Error> {
        let state = match saved {
            None => State::default(),
            Some(value) => {
                // serde's message could quote the value, so it is left out
                let state: State = serde_json::from_value(value).map_err(|_| failed("the kept account cannot be read"))?;
                if state.version != VERSION {
                    return Err(failed("the kept account is from another version"));
                }
                state
            }
        };
        Ok(Account {
            api: Api::new(http),
            store,
            inner: Mutex::new(Inner { state, generation: 0, fresh: false }),
            restock: Default::default(),
            session: Mutex::new(()),
        })
    }

    pub async fn signed_in(&self) -> bool {
        self.inner.lock().await.state.signed_in
    }

    pub(crate) async fn save(&self, inner: &MutexGuard<'_, Inner>) -> Result<(), Error> {
        let value = serde_json::to_value(&inner.state).map_err(|_| failed("the account could not be kept"))?;
        self.store.save(&value).await.map_err(|_| failed("the account could not be kept"))
    }

    /// Changes and keeps the state, unless the account changed since `generation`.
    pub(crate) async fn commit<T>(&self, generation: u64, change: impl FnOnce(&mut State) -> T) -> Result<T, Error> {
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return Err(Error::SignedOut);
        }
        let out = change(&mut inner.state);
        self.save(&inner).await?;
        Ok(out)
    }

    /// The keys of the account in use, and the generation they belong to.
    pub(crate) async fn keys(&self) -> Result<(AccountKeys, DeviceKey, u64), Error> {
        let inner = self.inner.lock().await;
        let credentials = inner.state.account.as_ref().ok_or(Error::SignedOut)?;
        Ok((
            AccountKeys::from_secret(&credentials.key)?,
            DeviceKey::from_secret(&credentials.device_key)?,
            inner.generation,
        ))
    }

    /// Signs in with words the person gave, and registers this device when there is a subscription to use it with.
    pub async fn login(&self, passphrase: &str) -> Result<View, Error> {
        self.sign_in(passphrase, true).await
    }

    /// Signs in to an account that was just made for the person outside this program, on nym.com's payment page.
    pub async fn login_made(&self, passphrase: &str) -> Result<View, Error> {
        self.sign_in(passphrase, false).await
    }

    async fn sign_in(&self, passphrase: &str, typed: bool) -> Result<View, Error> {
        let keys = AccountKeys::from_passphrase(passphrase)?;
        let words = keys::tidy(passphrase);
        let _session = self.session.lock().await;
        let known;
        // an account made for a code Nym may have taken: it comes back when this sign in does not happen
        let mut unsettled = None;
        {
            let mut inner = self.inner.lock().await;
            let secret = keys.to_secret();
            known = inner.state.signed_in && inner.state.account.as_ref().map(|kept| &kept.key) == Some(&secret);
            if inner.state.account.as_ref().map(|kept| &kept.key) != Some(&secret) {
                inner.generation += 1;
                inner.fresh = false;
                let before = std::mem::take(&mut inner.state);
                if !before.signed_in && before.account.as_ref().is_some_and(Credentials::made) {
                    unsettled = Some(before);
                }
                inner.state.account = Some(Credentials { key: secret, device_key: DeviceKey::generate().to_secret(), words: Some(words), typed });
                self.save(&inner).await?;
            } else if let Some(kept) = inner.state.account.as_mut().filter(|kept| kept.words.is_none()) {
                // kept before the words were
                kept.words = Some(words);
                kept.typed = typed;
                self.save(&inner).await?;
            }
        }
        let (keys, device, generation) = self.keys().await?;
        match self.sync(&keys, &device, generation).await {
            Ok(()) => Ok(self.view().await),
            Err(error) => {
                // a sign in that did not happen leaves no key behind, unless it was already signed in
                if !known || matches!(error, Error::UnknownAccount | Error::InactiveAccount) {
                    let _ = self.replace(unsettled.unwrap_or_default()).await;
                }
                Err(error)
            }
        }
    }

    /// The words of the account, while it is signed in. None for one signed in to before they were kept.
    pub async fn words(&self) -> Option<String> {
        let inner = self.inner.lock().await;
        if !inner.state.signed_in {
            return None;
        }
        inner.state.account.as_ref()?.words.as_ref().map(|words| words.expose().to_string())
    }

    /// Turns a code for free time into a plan: on the account in use, or else on a new one, which is signed in to.
    /// Says whether it was the second.
    pub async fn redeem(&self, code: &str) -> Result<bool, Error> {
        let code = code.trim();
        if !(4..=128).contains(&code.len()) || !code.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(Error::BadCode);
        }
        let _session = self.session.lock().await;
        let (signed_in, kept) = {
            let inner = self.inner.lock().await;
            (inner.state.signed_in, inner.state.account.as_ref().is_some_and(Credentials::made))
        };
        if signed_in {
            let (keys, device, generation) = self.keys().await?;
            let before = self.until().await;
            let applied = self.apply(&keys, code).await;
            // a code that is taken stays taken whatever becomes of the reading, which is made again later
            let read = self.sync(&keys, &device, generation).await;
            // An answer that was lost, or a code refused because it was taken the time before: the plan says which.
            return match applied {
                Err(Error::BadCode | Error::Offline(_)) if read.is_ok() && self.until().await > before => Ok(false),
                applied => applied.map(|()| false),
            };
        }
        if kept {
            self.resume(code).await?;
        } else {
            self.make().await?;
            self.claim(code).await?;
        }
        Ok(true)
    }

    /// A new account, kept before anything of it is sent, so that no code goes to words that are lost.
    async fn make(&self) -> Result<(), Error> {
        let words = keys::new_words()?;
        let key = AccountKeys::from_passphrase(words.expose())?.to_secret();
        let mut inner = self.inner.lock().await;
        inner.generation += 1;
        inner.fresh = false;
        inner.state = State::default();
        inner.state.account = Some(Credentials { key, device_key: DeviceKey::generate().to_secret(), words: Some(words), typed: false });
        let saved = self.save(&inner).await;
        if saved.is_err() {
            inner.state = State::default();
        }
        saved
    }

    /// Takes a code for the new account in use, which Nym makes with it.
    async fn claim(&self, code: &str) -> Result<(), Error> {
        let (keys, device, generation) = self.keys().await?;
        let body = serde_json::json!({
            "account_addr": keys.address,
            "signature_base64": keys.ownership_signature(),
            "pub_key": keys.public_b58,
            "redemption_code": code,
        })
        .to_string();
        // Refused or not, the account stays kept: it costs nothing, and the next code finds out whether Nym has it.
        self.api.call("POST", "public/v1/freepass/redeem", Auth::None, Some(body)).await.map_err(code_error)?;
        self.take_up(generation, None).await?;
        let _ = self.sync(&keys, &device, generation).await;
        Ok(())
    }

    /// Goes on with an account made for a code whose answer never came: Nym may have it, or not.
    async fn resume(&self, code: &str) -> Result<(), Error> {
        let (keys, device, generation) = self.keys().await?;
        self.api.sync_clock().await;
        let summary = match self.summary(&keys, &device).await {
            Ok(summary) => summary,
            Err(Error::UnknownAccount) => return self.claim(code).await,
            Err(error) => return Err(error),
        };
        if summary.account.status != "active" {
            self.forget().await?;
            return Err(Error::InactiveAccount);
        }
        let cached = Cached::from(&summary);
        let has_plan = cached.subscribed(self.api.now());
        self.take_up(generation, Some(cached)).await?;
        if !has_plan {
            self.apply(&keys, code).await?;
        }
        let _ = self.sync(&keys, &device, generation).await;
        Ok(())
    }

    /// When the plan in use ends, as last read.
    async fn until(&self) -> Option<OffsetDateTime> {
        self.inner.lock().await.state.summary.as_ref().and_then(|summary| summary.until.as_deref()).and_then(parse_time)
    }

    /// Takes a code for an account Nym has.
    async fn apply(&self, keys: &AccountKeys, code: &str) -> Result<(), Error> {
        self.api.sync_clock().await;
        let path = format!("public/v1/account/{}/freepass", keys.address);
        let body = serde_json::json!({ "code": code }).to_string();
        self.api.call("POST", &path, Auth::Account(keys), Some(body)).await.map(drop).map_err(code_error)
    }

    /// Signs in to the account in use, which Nym has.
    async fn take_up(&self, generation: u64, summary: Option<Cached>) -> Result<(), Error> {
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return Err(Error::SignedOut);
        }
        inner.state.signed_in = true;
        inner.state.summary = summary;
        // a save that fails leaves the words kept from before, and the next code finds the account by them
        let _ = self.save(&inner).await;
        Ok(())
    }

    /// Reads the account again. When Nym cannot be reached, gives what was kept.
    pub async fn refresh(&self) -> Result<View, Error> {
        let _session = self.session.lock().await;
        if !self.signed_in().await {
            return Err(Error::SignedOut);
        }
        let (keys, device, generation) = self.keys().await?;
        match self.sync(&keys, &device, generation).await {
            Ok(()) => Ok(self.view().await),
            Err(error @ Error::Offline(_)) => {
                let mut inner = self.inner.lock().await;
                inner.fresh = false;
                if inner.state.summary.is_none() {
                    return Err(error);
                }
                drop(inner);
                Ok(self.view().await)
            }
            // Nym no longer knows or serves the account: nothing of it is kept
            Err(error @ (Error::UnknownAccount | Error::InactiveAccount)) => {
                self.forget().await?;
                Err(error)
            }
            Err(error) => Err(error),
        }
    }

    pub async fn view(&self) -> View {
        let inner = self.inner.lock().await;
        let state = &inner.state;
        let now = self.api.now();
        if !state.signed_in {
            return View { account: None, subscription: None, usage: None, tickets: None, stale: false };
        }
        let id = state.account.as_ref().and_then(|kept| {
            let keys = AccountKeys::from_secret(&kept.key).ok()?;
            Some(Device { id: keys.address, made: kept.made() })
        });
        View {
            account: id,
            subscription: state.summary.as_ref().map(|summary| Subscription {
                active: summary.subscribed(now),
                until: summary.until.clone(),
                kind: summary.kind.clone(),
            }),
            usage: state.summary.as_ref().filter(|summary| !summary.usage_unknown).map(|summary| Usage {
                used_gb: summary.used_gb,
                limit_gb: summary.limit_gb,
                resets_on: summary.resets_on.clone(),
            }),
            tickets: Some(TicketsLeft {
                entry: tickets::left(state, TicketType::V1WireguardEntry, now.date()),
                exit: tickets::left(state, TicketType::V1WireguardExit, now.date()),
            }),
            stale: !inner.fresh,
        }
    }

    /// Removes this device from the account and forgets everything, whether or not Nym hears of it. Says whether
    /// the device is off the account; when it is not, the person can remove it on Nym's site.
    pub async fn logout(&self) -> Result<bool, Error> {
        let _session = self.session.lock().await;
        let mut removed = true;
        if let Ok((keys, device, _)) = self.keys().await {
            let remove = async {
                self.api.sync_clock().await;
                let path = format!("public/v1/account/{}/device/{}", keys.address, device.identity());
                let body = serde_json::json!({ "status": "delete_me" }).to_string();
                match self.api.call("PATCH", &path, Auth::Device(&device), Some(body)).await {
                    Ok(_) => true,
                    Err(ApiError::Refused { reference: Some(code), .. }) => code == DEVICE_GONE,
                    Err(_) => false,
                }
            };
            removed = tokio::time::timeout(LOGOUT_WAIT, remove).await.unwrap_or(false);
        }
        self.forget().await?;
        Ok(removed)
    }

    async fn forget(&self) -> Result<(), Error> {
        self.replace(State::default()).await
    }

    async fn replace(&self, state: State) -> Result<(), Error> {
        let mut inner = self.inner.lock().await;
        inner.generation += 1;
        inner.fresh = false;
        inner.state = state;
        self.save(&inner).await
    }

    async fn summary(&self, keys: &AccountKeys, device: &DeviceKey) -> Result<Summary, Error> {
        let account = format!("public/v1/account/{}", keys.address);
        let with_device = format!("{account}/device/{}/summary", device.identity());
        match self.api.get::<Summary>(&with_device, Auth::Device(device)).await {
            Ok(summary) => Ok(summary),
            // Nym refuses a device it does not know yet ("Device not found"): the account's own summary says the rest
            Err(ApiError::Refused { message, .. }) if !ACCOUNT_REFUSALS.contains(&message.as_str()) => self
                .api
                .get::<Summary>(&format!("{account}/summary"), Auth::Account(keys))
                .await
                .map_err(account_error),
            Err(error) => Err(account_error(error)),
        }
    }

    /// Reads the summary, registers the device if it is missing, and keeps both facts.
    async fn sync(&self, keys: &AccountKeys, device: &DeviceKey, generation: u64) -> Result<(), Error> {
        self.api.sync_clock().await;
        let summary = self.summary(keys, device).await?;
        if summary.account.status != "active" {
            return Err(Error::InactiveAccount);
        }
        let cached = Cached::from(&summary);
        let wanted = summary.active_device.is_none() && cached.subscribed(self.api.now()) && cached.usage_left();
        self.commit(generation, |state| state.summary = Some(cached)).await?;
        if wanted {
            if summary.devices.remaining == 0 {
                return Err(Error::DeviceLimit);
            }
            let body = serde_json::json!({
                "deviceIdentityKey": device.identity(),
                "signature": device.registration_signature(),
            })
            .to_string();
            let path = format!("public/v1/account/{}/device", keys.address);
            self.api.call("POST", &path, Auth::Account(keys), Some(body)).await.map_err(account_error)?;
        }
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return Err(Error::SignedOut);
        }
        inner.state.signed_in = true;
        inner.fresh = true;
        self.save(&inner).await
    }
}

/// What Nym says of an account it does not have, and of one that is closed.
const ACCOUNT_REFUSALS: [&str; 2] = ["Account not found", "Account is not active"];

/// A refusal of a code. Nym's own words are dropped: they may repeat the code.
fn code_error(error: ApiError) -> Error {
    match account_error(error) {
        Error::Refused { status: 400 | 403 | 404 | 409, .. } => Error::BadCode,
        Error::Refused { status, .. } => failed(format!("Nym refused the request ({status})")),
        other => other,
    }
}

pub(crate) fn account_error(error: ApiError) -> Error {
    match error {
        ApiError::Offline(words) => Error::Offline(words),
        ApiError::Limited(seconds) => Error::Wait(seconds.unwrap_or(60)),
        ApiError::Refused { denied: true, message, .. } if message == ACCOUNT_REFUSALS[0] => Error::UnknownAccount,
        ApiError::Refused { denied: true, message, .. } if message == ACCOUNT_REFUSALS[1] => Error::InactiveAccount,
        ApiError::Refused { status, message, .. } => Error::Refused { status, said: message },
    }
}
