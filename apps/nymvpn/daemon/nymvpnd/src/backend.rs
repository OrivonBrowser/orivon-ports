//! What the engine drives: the account and the way out. `real.rs` puts the real crates behind these, tests put fakes.

use std::{sync::Arc, time::Duration};

use async_trait::async_trait;
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};

/// Why something did not happen: a code of `PROTOCOL.md` and words for the person.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fail {
    pub code: &'static str,
    pub words: String,
    /// Trying again with other gateways cannot help.
    pub last: bool,
}

impl Fail {
    pub fn new(code: &'static str, words: impl Into<String>) -> Self {
        let last = matches!(code, "signed-out" | "no-subscription");
        Self { code, words: words.into(), last }
    }

    pub fn last(mut self) -> Self {
        self.last = true;
        self
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Subscription {
    pub active: bool,
    pub until: Option<String>,
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Usage {
    #[serde(rename = "usedGB")]
    pub used_gb: f64,
    #[serde(rename = "limitGB")]
    pub limit_gb: f64,
    #[serde(rename = "resetsOn")]
    pub resets_on: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Tickets {
    pub entry: u64,
    pub exit: u64,
}

/// What a look at the tickets found, of both kinds together.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stock {
    /// Both gateways can be paid.
    pub ready: bool,
    /// Since when Nym owes tickets that are missing, in Unix seconds.
    pub asked: Option<i64>,
    /// When to look again. `None` when nothing is on its way.
    pub again: Option<Duration>,
    /// Why there may be none for now.
    pub trouble: Option<Fail>,
}

#[derive(Clone, Debug, Default)]
pub struct AccountView {
    pub signed_in: bool,
    pub id: Option<String>,
    /// The account was made for the person, from a code or while they paid, so its words may still have to be saved.
    pub made: bool,
    pub subscription: Option<Subscription>,
    pub usage: Option<Usage>,
    pub tickets: Option<Tickets>,
}

#[async_trait]
pub trait Account: Send + Sync {
    /// `made`: the account was just made for the person, on nym.com's payment page.
    async fn login(&self, passphrase: &str, made: bool) -> Result<(), Fail>;
    /// Takes a code for free time. Says whether that made a new account, which is then signed in to.
    async fn redeem(&self, code: &str) -> Result<bool, Fail>;
    /// The words of the account, while it is signed in.
    async fn words(&self) -> Option<String>;
    /// Forgets everything, also when Nym cannot be reached. Says whether this device is off the account.
    async fn logout(&self) -> bool;
    async fn refresh(&self) -> Result<(), Fail>;
    /// What is known now, with no network.
    async fn view(&self) -> AccountView;
    /// One look at the tickets: takes what Nym has issued and asks for more of the kinds that run low. It never waits for
    /// Nym to issue them.
    async fn tend(&self) -> Stock;
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Country {
    pub code: String,
    pub entry: usize,
    pub exit: usize,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Hop {
    pub country: String,
    pub id: String,
    pub address: String,
}

/// A registration with two gateways. `data` is secret: it is saved and never logged.
#[derive(Clone)]
pub struct Registration {
    pub data: Value,
    pub entry: Hop,
    pub exit: Hop,
    /// When it was made, in seconds since 1970.
    pub at: u64,
}

/// The countries the person wants; `None` is any.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Choice {
    pub entry: Option<String>,
    pub exit: Option<String>,
}

impl Choice {
    pub fn allows(&self, entry: &Hop, exit: &Hop) -> bool {
        let fits = |wanted: &Option<String>, hop: &Hop| wanted.as_deref().is_none_or(|c| c.eq_ignore_ascii_case(&hop.country));
        fits(&self.entry, entry) && fits(&self.exit, exit)
    }
}

#[async_trait]
pub trait Link: Send + Sync {
    async fn countries(&self) -> Result<Vec<Country>, Fail>;
    /// A saved registration read back, `None` when it cannot be used.
    fn restore(&self, data: &Value) -> Option<Registration>;
    /// Registers with two gateways, none of `avoid`. Spends tickets.
    async fn register(&self, choice: &Choice, avoid: &[String]) -> Result<Registration, Fail>;
    /// The next registration goes to these two again if it can (their ids), so that sites see the same address.
    fn come_back(&self, _entry: &str, _exit: &str) {}
    /// Bytes a second this computer's own line gave lately, without the tunnel.
    fn direct_speed(&self) -> Option<u64>;
    /// Resolves when both hops answered. `kept` says the registration was used before.
    async fn up(&self, registration: &Registration, kept: bool) -> Result<Arc<dyn Tunnel>, Fail>;
}

pub trait Bytes: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Bytes for T {}

/// Why a tunnel is no use any more.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Death {
    /// Nothing answers.
    Silent,
    /// A gateway does not know this device any more, or is gone, and the network is there: only a new registration helps.
    LetGo,
    /// This gateway took a payment and gave nothing.
    Unpaid(String),
}

#[async_trait]
pub trait Tunnel: Send + Sync {
    /// The code of an error is `notFound`, `reset`, `timeout` or `failed`.
    async fn open(&self, host: &str, port: u16) -> Result<Box<dyn Bytes>, Fail>;
    /// Bytes a second it carries down now, measured. `None` when that could not be found out.
    async fn speed(&self) -> Option<u64>;
    /// Bytes down and up since it came up.
    fn traffic(&self) -> (u64, u64);
    /// The last payment to a gateway, or why it failed, in words for the log.
    fn note(&self) -> Option<String> {
        None
    }
    /// What each gateway has left for this device, in words for the log.
    fn left(&self) -> Option<String> {
        None
    }
    /// Resolves with the id of a gateway that credits what it is paid to another device: the tunnel ends once its first ticket
    /// is used up, and another registration is to take its place before.
    async fn stray(&self) -> String {
        std::future::pending().await
    }
    /// Resolves once the tunnel is dead.
    async fn dead(&self) -> Death;
    async fn down(&self);
}

/// Makes the two once the saved account is known. No network.
pub trait Backend: Send + Sync {
    fn open(&self, account: Option<Value>) -> (Arc<dyn Account>, Arc<dyn Link>);
}
