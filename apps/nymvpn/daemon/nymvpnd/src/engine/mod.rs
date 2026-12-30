//! The state machine. It drives an [`Account`] and a [`Link`] and says what it is doing through status events.

mod account;
mod budget;
mod connect;
mod live;
mod status;
mod stock;

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde_json::{json, Value};
use tokio::{
    sync::{watch, Notify},
    task::AbortHandle,
    time::Instant,
};

use crate::{
    backend::{Account, AccountView, Backend, Choice, Fail, Hop, Link},
    control::{lock, Page},
    state::Keeper,
};

use budget::Budget;
pub use budget::ENTRY_SILENT;
use connect::Attempt;
use live::Live;
use stock::Seen;
pub use status::Step;

/// A failure's words as far as they are logged: whatever is long enough to be a key or an id is left out.
fn loggable(words: &str) -> String {
    let long = |word: &&str| word.chars().filter(char::is_ascii_alphanumeric).count() >= 30;
    let words: Vec<&str> = words.split_whitespace().map(|w| if long(&w) { "..." } else { w }).collect();
    words.join(" ").chars().take(200).collect()
}

/// A gateway's or Nym's own words as far as they go into the log: letters, digits, spaces and full stops, 80 at most.
pub fn plain(words: &str) -> String {
    let kept = loggable(words);
    kept.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.')).take(80).collect()
}

/// A gateway as the log names it: the first 8 characters of its id.
fn brief(id: &str) -> String {
    id.chars().take(8).collect()
}

#[derive(Clone, Debug)]
pub struct Timings {
    pub first_line: Duration,
    pub page_grace: Duration,
    pub save_wait: Duration,
    /// How long a stream waits for a connection.
    pub stream_wait: Duration,
    /// Registrations and tunnels tried in one connection attempt.
    pub attempts: u32,
    pub between_attempts: Duration,
    /// Registrations that may be made in any `budget_window` in which no tunnel came up.
    pub per_window: usize,
    pub budget_window: Duration,
    /// Registrations a person's Connect may still make once those are used.
    pub connect_extra: u32,
    /// After a failed attempt, how long before a stream starts the next one; it doubles up to `failed_max`.
    pub failed_wait: Duration,
    pub failed_max: Duration,
    /// The same when no network was there: it neither doubles nor costs anything.
    pub offline_wait: Duration,
    /// A tunnel that dies sooner than this counts against the next.
    pub short_life: Duration,
    pub tick: Duration,
    /// Between two looks at the tickets when none are on their way.
    pub restock_every: Duration,
    /// How long a connection without tickets waits for an answer from Nym when it has taken no request.
    pub stock_patience: Duration,
    pub refresh_every: Duration,
    /// How long a stream whose client has ended waits for the next byte of the server.
    pub stream_linger: Duration,
    /// Streams open at the same time.
    pub max_streams: usize,
    /// Before a kept registration that did not answer is tried the second time.
    pub kept_again: Duration,
    /// A registration older than this is replaced, at the next connection or when no stream has been open for
    /// `renew_idle`; a replacement is tried at most once every `renew_again`.
    pub renew_after: Duration,
    pub renew_idle: Duration,
    pub renew_again: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        let secs = Duration::from_secs;
        Self {
            first_line: secs(10),
            page_grace: secs(5),
            save_wait: secs(30),
            stream_wait: secs(60),
            attempts: 3,
            between_attempts: secs(1),
            per_window: 6,
            budget_window: secs(3600),
            connect_extra: 2,
            failed_wait: secs(30),
            failed_max: secs(600),
            offline_wait: secs(5),
            short_life: secs(60),
            tick: secs(1),
            restock_every: secs(300),
            stock_patience: secs(60),
            refresh_every: secs(3600),
            stream_linger: secs(60),
            max_streams: 1024,
            kept_again: secs(3),
            renew_after: secs(24 * 3600),
            renew_idle: secs(300),
            renew_again: secs(3600),
        }
    }
}

#[derive(Clone)]
struct Parts {
    account: Arc<dyn Account>,
    link: Arc<dyn Link>,
}

#[derive(Default)]
struct Inner {
    parts: Option<Parts>,
    view: AccountView,
    choice: Choice,
    /// Signing in, or reading the account again.
    checking: bool,
    signing_out: bool,
    attempt: Option<Attempt>,
    live: Option<Live>,
    failed: Option<(Fail, Instant)>,
    failures: u32,
    short_lives: u32,
    budget: Budget,
    /// The network was found to block the tunnel: only what is paid for is tried until something answers.
    blocked: bool,
    last_number: u64,
    last_status: String,
    /// Looking after tickets and registering: what a sign in or out stops.
    spending: Vec<AbortHandle>,
    refreshed: Option<Instant>,
    /// Gateways that took a payment and gave nothing.
    shunned: Vec<String>,
    /// When each of them was left.
    left: VecDeque<Instant>,
    /// The entry and the exit that let go of this device while the network was there: the next registration goes to them again.
    let_go: Option<(Hop, Hop)>,
    /// When a replacement of an old registration was last begun.
    renewal: Option<Instant>,
    /// Gateways that credited a payment to another device, and when.
    strays: Vec<(String, Instant)>,
}

pub struct Engine {
    backend: Arc<dyn Backend>,
    page: Arc<Page>,
    keeper: Arc<Keeper>,
    timings: Timings,
    inner: Mutex<Inner>,
    /// Login, logout and refresh one at a time.
    account_turn: tokio::sync::Mutex<()>,
    stock: watch::Sender<Seen>,
    /// Asks for a look at the tickets now.
    hurry: Arc<Notify>,
    register_turn: Arc<tokio::sync::Mutex<()>>,
    /// Told when the tunnels that another took the place of are to end too.
    leave: watch::Sender<()>,
}

impl Engine {
    pub fn new(backend: Arc<dyn Backend>, page: Arc<Page>, keeper: Arc<Keeper>, timings: Timings) -> Arc<Self> {
        Arc::new(Self {
            backend,
            page,
            keeper,
            timings,
            inner: Mutex::default(),
            account_turn: tokio::sync::Mutex::default(),
            stock: watch::Sender::default(),
            hurry: Arc::default(),
            register_turn: Arc::default(),
            leave: watch::channel(()).0,
        })
    }

    fn parts(&self) -> Result<Parts, Fail> {
        lock(&self.inner).parts.clone().ok_or_else(|| Fail::new("signed-out", "You are signed out."))
    }

    /// One question of the page. `init` is done before the next line is read; the others run beside each other.
    pub async fn asked(self: Arc<Self>, message: Value) {
        let Some(id) = message.get("id").cloned() else { return };
        if message.get("ask").and_then(Value::as_str) == Some("init") {
            let signed_in = self.init(message.get("state").and_then(Value::as_str)).await;
            self.page.write(&json!({ "id": id, "ok": true, "signedIn": signed_in }));
            lock(&self.inner).last_status.clear();
            self.publish();
            return;
        }
        tokio::spawn(async move {
            let answer = match self.clone().answer(&message).await {
                Ok(mut fields) => {
                    fields["id"] = id;
                    fields["ok"] = true.into();
                    fields
                }
                Err(fail) => json!({ "id": id, "ok": false, "code": fail.code, "words": fail.words }),
            };
            self.page.write(&answer);
        });
    }

    async fn answer(self: Arc<Self>, message: &Value) -> Result<Value, Fail> {
        if lock(&self.inner).parts.is_none() {
            return Err(Fail::new("failed", "The program has not been started yet."));
        }
        let country = |name: &str| message.get(name).and_then(Value::as_str).filter(|c| !c.is_empty()).map(str::to_owned);
        match message.get("ask").and_then(Value::as_str).unwrap_or_default() {
            "login" => {
                let passphrase = message.get("passphrase").and_then(Value::as_str);
                let passphrase = passphrase.ok_or_else(|| Fail::new("bad-passphrase", "No passphrase was given."))?;
                let made = message.get("made").and_then(Value::as_bool).unwrap_or(false);
                self.login(passphrase, made).await?;
            }
            "redeem" => {
                let code = message.get("code").and_then(Value::as_str);
                let code = code.ok_or_else(|| Fail::new("bad-code", "No code was given."))?;
                return Ok(json!({ "made": self.redeem(code).await? }));
            }
            "words" => return Ok(json!({ "words": self.words().await? })),
            "logout" => return Ok(json!({ "removed": self.logout().await })),
            "refresh" => self.refresh().await?,
            "countries" => {
                let countries = self.parts()?.link.countries().await?;
                return Ok(json!({ "countries": countries }));
            }
            "connect" => {
                let fresh = message.get("fresh").and_then(Value::as_bool).unwrap_or(false);
                self.connect(Choice { entry: country("entry"), exit: country("exit") }, fresh).await?;
            }
            "disconnect" => self.disconnect(),
            _ => return Err(Fail::new("failed", "The program does not know this question.")),
        }
        Ok(json!({}))
    }

    /// Ends what runs, when the program is about to exit.
    pub async fn stop(&self) {
        self.leave.send_replace(());
        let tunnel = {
            let mut inner = lock(&self.inner);
            Self::end_attempt(&mut inner, Fail::new("failed", "The program is ending."));
            inner.spending.drain(..).for_each(|task| task.abort());
            inner.live.take().map(Live::end)
        };
        if let Some(tunnel) = tunnel {
            tunnel.down().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::plain;

    #[test]
    fn what_a_gateway_said_reaches_the_log_as_short_plain_text() {
        assert_eq!(plain("no <b>room</b>\n\u{1b}[31m: try later."), "no broomb 31m try later.");
        assert_eq!(plain(&"word ".repeat(40)).len(), 80);
        assert_eq!(plain(&format!("key {}", "A1".repeat(30))), "key ...");
    }
}
