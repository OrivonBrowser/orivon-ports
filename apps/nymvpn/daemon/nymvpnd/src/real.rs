//! The account and the link crates behind the engine's two traits, and the page behind theirs.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use async_trait::async_trait;
use nym_credentials_interface::{BandwidthCredential, TicketType};
use nym_crypto::asymmetric::ed25519;
use nymvpn_account as account;
use nymvpn_link as link;
use serde_json::Value;
use tokio::sync::watch;

use crate::{
    backend::*,
    cache::Cache,
    control::{lock, HttpCall, Page},
    engine::{plain, ENTRY_SILENT},
    state::Keeper,
};

const DIRECTORY: &str = "https://validator.nymtech.net/api/v2/nym-nodes/described";
/// What Nym's probe found for each gateway.
const QUALITIES: &str = "https://mainnet-node-status-api.nymtech.cc/dvpn/v1/directory/gateways";
const DIRECTORY_LASTS: Duration = Duration::from_secs(3600);
const DIRECTORY_WAIT: Duration = Duration::from_secs(60);
/// Shorter: without it the plain list is used.
const QUALITIES_WAIT: Duration = Duration::from_secs(20);
const HTTP_WAIT: Duration = Duration::from_secs(30);
/// Gateways that failed a registration and are passed over for a while.
const BAD_KEPT: usize = 8;

struct PageHttp(Arc<Page>);

#[async_trait]
impl account::Http for PageHttp {
    async fn send(&self, request: account::Request) -> Result<account::Response, account::Offline> {
        let call = HttpCall {
            method: request.method.to_owned(),
            url: request.url,
            headers: request.headers.into_iter().map(|(name, value)| (name.to_owned(), value)).collect(),
            body: request.body,
            timeout: HTTP_WAIT,
        };
        let reply = self.0.http(call).await.map_err(|e| account::Offline(e.0))?;
        Ok(account::Response { status: reply.status, date: reply.date, retry_after: reply.retry_after, body: reply.body })
    }
}

struct PageStore(Arc<Keeper>);

#[async_trait]
impl account::Store for PageStore {
    async fn save(&self, value: &Value) -> Result<(), account::Offline> {
        self.0.save_account(value.clone()).await.map_err(|e| account::Offline(e.0))
    }
}

pub struct Real {
    page: Arc<Page>,
    keeper: Arc<Keeper>,
}

/// The backend `door::run` takes.
pub fn backend(page: Arc<Page>, keeper: Arc<Keeper>) -> Arc<dyn Backend> {
    Arc::new(Real { page, keeper })
}

impl Backend for Real {
    fn open(&self, saved: Option<Value>) -> (Arc<dyn Account>, Arc<dyn Link>) {
        let open = |saved| {
            account::Account::open(saved, Arc::new(PageHttp(self.page.clone())), Arc::new(PageStore(self.keeper.clone())))
        };
        // A kept account that cannot be read is signed out. An empty one always opens.
        let account = open(saved).or_else(|e| {
            self.page.log("warn", format!("the kept account was not taken up: {}", e.code()));
            open(None)
        });
        let account = Arc::new(account.expect("an empty account opens"));
        let link = RealLink {
            page: self.page.clone(),
            tickets: Arc::new(AccountTickets(account.clone())),
            ledger: link::Ledger::default(),
            directory: Cache::new(DIRECTORY_LASTS),
            paid: Mutex::default(),
            bad: Mutex::default(),
            direct: Mutex::default(),
            back: Mutex::default(),
        };
        (Arc::new(RealAccount(account, self.page.clone())), Arc::new(link))
    }
}

fn account_fail(page: &Page, error: account::Error) -> Fail {
    if let Some(said) = error.said() {
        page.log("warn", format!("Nym said: {}", plain(said)));
    }
    let last = matches!(error, account::Error::FairUsage | account::Error::NoTickets);
    let fail = Fail::new(error.code(), error.to_string());
    if last {
        fail.last()
    } else {
        fail
    }
}

struct RealAccount(Arc<account::Account>, Arc<Page>);

#[async_trait]
impl Account for RealAccount {
    async fn login(&self, passphrase: &str, made: bool) -> Result<(), Fail> {
        let result = if made { self.0.login_made(passphrase).await } else { self.0.login(passphrase).await };
        result.map(drop).map_err(|e| account_fail(&self.1, e))
    }

    async fn redeem(&self, code: &str) -> Result<bool, Fail> {
        self.0.redeem(code).await.map_err(|e| account_fail(&self.1, e))
    }

    async fn words(&self) -> Option<String> {
        self.0.words().await
    }

    async fn logout(&self) -> bool {
        self.0.logout().await.unwrap_or(false)
    }

    async fn refresh(&self) -> Result<(), Fail> {
        self.0.refresh().await.map(drop).map_err(|e| account_fail(&self.1, e))
    }

    async fn view(&self) -> AccountView {
        let signed_in = self.0.signed_in().await;
        let view = self.0.view().await;
        AccountView {
            signed_in,
            made: view.account.as_ref().is_some_and(|device| device.made),
            id: view.account.map(|device| device.id),
            subscription: view.subscription.map(|s| Subscription { active: s.active, until: s.until, kind: s.kind }),
            usage: view.usage.map(|u| Usage { used_gb: u.used_gb, limit_gb: u.limit_gb, resets_on: u.resets_on }),
            tickets: view.tickets.map(|t| Tickets { entry: t.entry, exit: t.exit }),
        }
    }

    async fn tend(&self) -> Stock {
        let (entry, exit) = tokio::join!(self.0.tend(TicketType::V1WireguardEntry), self.0.tend(TicketType::V1WireguardExit));
        // What is missing decides what is said; a kind there is enough of only says when to look again.
        let missing = |kind: &account::Tended| !kind.ready;
        let kinds = [entry, exit];
        Stock {
            ready: !kinds.iter().any(missing),
            asked: kinds.iter().filter(|kind| missing(kind)).filter_map(|kind| kind.asked).min(),
            again: kinds.iter().filter_map(|kind| kind.again).min(),
            trouble: {
                let mut troubles: Vec<_> = kinds.into_iter().filter(missing).filter_map(|kind| kind.trouble).collect();
                troubles.sort_by_key(|error| !matches!(error, account::Error::FairUsage));
                troubles.into_iter().next().map(|error| account_fail(&self.1, error))
            },
        }
    }
}

struct AccountTickets(Arc<account::Account>);

#[async_trait]
impl link::Tickets for AccountTickets {
    async fn ticket(&self, kind: TicketType, gateway: ed25519::PublicKey) -> Result<BandwidthCredential, link::NoTicket> {
        let spent = match self.0.spend(kind, gateway).await {
            Err(account::Error::NoTickets) => match self.0.tend(kind).await {
                account::Tended { ready: false, trouble: Some(error), .. } => Err(error),
                _ => self.0.spend(kind, gateway).await,
            },
            spent => spent,
        };
        spent.map_err(|e| link::NoTicket(e.to_string()))
    }
}

/// The gateways as the status service rates them, and the plain list for when its rating leaves nothing.
struct Lists {
    rated: link::Directory,
    plain: link::Directory,
}

impl Lists {
    /// Says too whether the plain list was needed. With nothing left once the avoided are passed over, they are
    /// tried again.
    fn pick(
        &self,
        entry: Option<&str>,
        exit: Option<&str>,
        avoid: &[ed25519::PublicKey],
    ) -> Result<(link::Gateway, link::Gateway, bool), link::NoGateway> {
        let among = |list: &link::Directory| list.pick(entry, exit, avoid).or_else(|_| list.pick(entry, exit, &[]));
        match among(&self.rated) {
            Ok((into, out)) => Ok((into, out, false)),
            Err(_) => among(&self.plain).map(|(into, out)| (into, out, true)),
        }
    }
}

struct RealLink {
    page: Arc<Page>,
    tickets: Arc<dyn link::Tickets>,
    ledger: link::Ledger,
    directory: Cache<Lists>,
    paid: Mutex<Paid>,
    bad: Mutex<Vec<String>>,
    direct: Mutex<Option<u64>>,
    /// The entry and the exit the next registration is to go to again.
    back: Mutex<Option<(String, String)>>,
}

/// An exit that was paid for and has not carried traffic yet.
#[derive(Default)]
struct Paid {
    exit: Option<link::register::Hop>,
    /// Its tunnel did not answer: it is used once more although it is among those to pass over.
    again: bool,
    /// The last exit given that second try.
    tried: Option<String>,
}

impl Paid {
    /// The exit to register through without paying, when it fits the choice.
    fn fits(&self, avoid: &[String], country: Option<&str>) -> Option<link::register::Hop> {
        self.exit.clone().filter(|hop| {
            (self.again || !avoid.contains(&hop.id))
                && country.is_none_or(|c| hop.country.as_deref().is_some_and(|h| h.eq_ignore_ascii_case(c)))
        })
    }

    /// The registration failed at the entry after the exit was paid.
    fn keep(&mut self, exit: link::register::Hop) {
        self.exit = Some(exit);
        self.again = false;
    }

    fn registered(&mut self) {
        self.exit = None;
        self.again = false;
    }

    /// A fresh registration's exit did not answer the handshake: through another entry it costs no exit ticket.
    fn silent(&mut self, exit: link::register::Hop) {
        if self.tried.as_ref() != Some(&exit.id) {
            self.tried = Some(exit.id.clone());
            self.exit = Some(exit);
            self.again = true;
        }
    }
}

impl RealLink {
    async fn fetch(&self, url: &str, timeout: Duration) -> Result<String, Fail> {
        let call = HttpCall {
            method: "GET".into(),
            url: url.into(),
            headers: vec![("Accept".into(), "application/json".into())],
            body: None,
            timeout,
        };
        let began = tokio::time::Instant::now();
        let reply = self.page.http(call).await.map_err(|e| Fail::new("offline", e.0))?;
        // The lists are megabytes long: what they took says how fast this computer's own line is.
        let speed = (reply.body.len() as f64 / began.elapsed().as_secs_f64().max(0.001)) as u64;
        if reply.body.len() > 500_000 {
            let mut direct = lock(&self.direct);
            *direct = Some(direct.unwrap_or(0).max(speed));
        }
        if reply.status != 200 {
            return Err(Fail::new("offline", format!("The gateway list was refused with {}.", reply.status)));
        }
        Ok(reply.body)
    }

    async fn qualities(&self) -> Result<link::Qualities, String> {
        let body = self.fetch(QUALITIES, QUALITIES_WAIT).await.map_err(|fail| fail.words)?;
        link::Qualities::parse(&body).map_err(|e| e.to_string())
    }

    async fn directory(&self) -> Result<Arc<Lists>, Fail> {
        self.directory
            .get(async {
                let (list, qualities) = tokio::join!(self.fetch(DIRECTORY, DIRECTORY_WAIT), self.qualities());
                let directory = link::Directory::parse(&list?).map_err(|e| {
                    self.page.log("warn", format!("the gateway list was not read: {}", plain(&e.to_string())));
                    Fail::new("failed", "The gateway list could not be read.")
                })?;
                let rated = match qualities {
                    Ok(qualities) => directory.clone().with_quality(&qualities),
                    Err(why) => {
                        let why = plain(&why);
                        self.page.log("warn", format!("the gateway quality list was not read, going without: {why}"));
                        directory.clone()
                    }
                };
                let (usable, all) = (rated.gateways.len(), directory.gateways.len());
                self.page.log("info", format!("gateway list read, {usable} usable of {all}"));
                Ok(Lists { rated, plain: directory })
            })
            .await
    }

    /// Two gateways for the choice, with the exit already paid for when it still fits.
    fn pick(
        &self,
        directory: &Lists,
        choice: &Choice,
        avoid: &[String],
    ) -> Result<(link::Gateway, link::Gateway, Option<link::register::Hop>), Fail> {
        let parsed = |ids: &[String]| -> Vec<ed25519::PublicKey> {
            ids.iter().filter_map(|id| ed25519::PublicKey::from_base58_string(id).ok()).collect()
        };
        let mut avoid = avoid.to_vec();
        avoid.extend(lock(&self.bad).iter().cloned());
        let avoid_keys = parsed(&avoid);
        let (entry, exit) = (choice.entry.as_deref(), choice.exit.as_deref());

        if let Some((into, out)) = lock(&self.back).take() {
            let find = |id: &String| directory.plain.gateways.iter().find(|g| !avoid.contains(id) && g.id.to_base58_string() == *id);
            if let (Some(into), Some(out)) = (find(&into), find(&out)) {
                return Ok((into.clone(), out.clone(), None));
            }
        }
        let done = lock(&self.paid).fits(&avoid, exit);
        if let Some(done) = done {
            for list in [&directory.rated, &directory.plain] {
                let paid = list.gateways.iter().find(|g| g.id.to_base58_string() == done.id);
                if let Some((paid, into)) = paid.and_then(|paid| Some((paid, list.entry_for(entry, paid, &avoid_keys)?))) {
                    return Ok((into, paid.clone(), Some(done)));
                }
            }
        }
        let picked = directory.pick(entry, exit, &avoid_keys);
        let (into, out, unrated) = picked.map_err(|e| Fail::new("failed", e.to_string()).last())?;
        if unrated {
            self.page.log("warn", "the status service leaves no gateway to use: taking the plain list");
        }
        Ok((into, out, None))
    }
}

fn hop(hop: &link::register::Hop) -> Hop {
    Hop { country: hop.country.clone().unwrap_or_default(), id: hop.id.clone(), address: hop.endpoint.ip().to_string() }
}

fn registration(data: Value, made: &link::Registration) -> Registration {
    Registration { data, entry: hop(&made.entry), exit: hop(&made.exit), at: made.at }
}

#[async_trait]
impl Link for RealLink {
    async fn countries(&self) -> Result<Vec<Country>, Fail> {
        let lists = self.directory().await?;
        let rated = lists.rated.countries();
        let countries = if rated.is_empty() { lists.plain.countries() } else { rated };
        Ok(countries.into_iter().map(|c| Country { code: c.code, entry: c.entry, exit: c.exit }).collect())
    }

    fn restore(&self, data: &Value) -> Option<Registration> {
        let made: link::Registration = serde_json::from_value(data.clone()).ok()?;
        Some(registration(data.clone(), &made))
    }

    async fn register(&self, choice: &Choice, avoid: &[String]) -> Result<Registration, Fail> {
        let directory = self.directory().await?;
        let (entry, exit, done) = self.pick(&directory, choice, avoid)?;
        match link::register(&entry, &exit, self.tickets.as_ref(), done).await {
            Ok(made) => {
                lock(&self.paid).registered();
                lock(&self.bad).clear();
                let data = serde_json::to_value(&made).map_err(|_| Fail::new("failed", "The registration cannot be kept."))?;
                Ok(registration(data, &made))
            }
            Err(error) => {
                let failed = match error.hop {
                    link::HopName::Entry => &entry,
                    link::HopName::Exit => &exit,
                };
                let country = failed.country.as_deref().unwrap_or("??");
                let id: String = failed.id.to_base58_string().chars().take(8).collect();
                self.page.log("warn", format!("the {} gateway {country} {id} {}", error.hop, plain(&error.problem.to_string())));
                if let Some(said) = error.problem.said() {
                    self.page.log("warn", format!("it said: {}", plain(said)));
                }
                let unpaid = matches!(error.problem, link::Problem::NoTicket(_));
                if !unpaid {
                    let mut bad = lock(&self.bad);
                    bad.push(failed.id.to_base58_string());
                    let over = bad.len().saturating_sub(BAD_KEPT);
                    bad.drain(..over);
                }
                let fail = Fail::new("failed", format!("The {} gateway {}.", error.hop, error.problem));
                if let Some(exit) = error.exit {
                    lock(&self.paid).keep(*exit);
                }
                Err(if unpaid { fail.last() } else { fail })
            }
        }
    }

    fn come_back(&self, entry: &str, exit: &str) {
        *lock(&self.back) = Some((entry.into(), exit.into()));
    }

    fn direct_speed(&self) -> Option<u64> {
        *lock(&self.direct)
    }

    async fn up(&self, registration: &Registration, kept: bool) -> Result<Arc<dyn Tunnel>, Fail> {
        let made: link::Registration = serde_json::from_value(registration.data.clone())
            .map_err(|_| Fail::new("failed", "The registration cannot be read."))?;
        let options = link::Options { ledger: self.ledger.clone(), ..link::Options::default() };
        let tunnel = link::Tunnel::up_with(&made, self.tickets.clone(), options).await.map_err(|e| {
            if !kept && matches!(e, link::UpError::NotEstablished(link::HopName::Exit)) {
                lock(&self.paid).silent(made.exit.clone());
            }
            if let link::UpError::Failed(said) | link::UpError::Registration(said) = &e {
                self.page.log("warn", format!("the tunnel did not start: {}", plain(said)));
            }
            tunnel_fail(e)
        })?;
        Ok(engine_tunnel(tunnel, made.entry.id, made.exit.id))
    }
}

/// A tunnel between two gateways as the engine uses it.
pub fn engine_tunnel(tunnel: link::Tunnel, entry: String, exit: String) -> Arc<dyn Tunnel> {
    Arc::new(RealTunnel { tunnel: Mutex::new(Some(Arc::new(tunnel))), closing: watch::channel(false).0, entry, exit })
}

/// A silent entry has its own code: two of them say that the network blocks WireGuard.
fn tunnel_fail(error: link::UpError) -> Fail {
    match error {
        link::UpError::NotEstablished(hop) => {
            let code = if hop == link::HopName::Entry { ENTRY_SILENT } else { "failed" };
            Fail::new(code, error.to_string())
        }
        _ => Fail::new("failed", "The tunnel did not start."),
    }
}

/// `down` takes the tunnel by value, so whoever uses it lets go of it first.
struct RealTunnel {
    tunnel: Mutex<Option<Arc<link::Tunnel>>>,
    closing: watch::Sender<bool>,
    entry: String,
    exit: String,
}

impl RealTunnel {
    fn held(&self) -> Option<Arc<link::Tunnel>> {
        lock(&self.tunnel).clone()
    }

    fn id(&self, hop: link::HopName) -> String {
        if hop == link::HopName::Entry { self.entry.clone() } else { self.exit.clone() }
    }
}

fn open_fail(error: link::OpenError) -> Fail {
    let code = match error {
        link::OpenError::NotFound => "notFound",
        link::OpenError::Refused => "reset",
        link::OpenError::Timeout => "timeout",
        link::OpenError::Failed(_) => "failed",
    };
    Fail::new(code, error.to_string())
}

#[async_trait]
impl Tunnel for RealTunnel {
    async fn open(&self, host: &str, port: u16) -> Result<Box<dyn Bytes>, Fail> {
        let gone = || Fail::new("failed", "The connection was closed.");
        let tunnel = self.held().ok_or_else(gone)?;
        let mut closing = self.closing.subscribe();
        tokio::select! {
            stream = tunnel.open(host, port) => match stream {
                Ok(stream) => Ok(Box::new(stream) as Box<dyn Bytes>),
                Err(error) => Err(open_fail(error)),
            },
            _ = closing.wait_for(|closing| *closing) => Err(gone()),
        }
    }

    async fn speed(&self) -> Option<u64> {
        let tunnel = self.held()?;
        let mut closing = self.closing.subscribe();
        tokio::select! {
            speed = tunnel.speed() => speed,
            _ = closing.wait_for(|closing| *closing) => None,
        }
    }

    fn traffic(&self) -> (u64, u64) {
        self.held().map_or((0, 0), |tunnel| tunnel.traffic())
    }

    fn note(&self) -> Option<String> {
        self.held()?.bandwidth().note
    }

    fn left(&self) -> Option<String> {
        Some(self.held()?.bandwidth().to_string())
    }

    async fn stray(&self) -> String {
        let mut closing = self.closing.subscribe();
        if let Some(tunnel) = self.held() {
            tokio::select! {
                hop = tunnel.stray() => return self.id(hop),
                _ = closing.wait_for(|closing| *closing) => {}
            }
        }
        std::future::pending().await
    }

    async fn dead(&self) -> Death {
        let mut closing = self.closing.subscribe();
        if let Some(tunnel) = self.held() {
            tokio::select! {
                death = tunnel.dead() => return match death {
                    link::Death::Silent => Death::Silent,
                    link::Death::LetGo => Death::LetGo,
                },
                hop = tunnel.unpaid() => return Death::Unpaid(self.id(hop)),
                _ = closing.wait_for(|closing| *closing) => {}
            }
        }
        // Taken down is not dead.
        std::future::pending().await
    }

    async fn down(&self) {
        self.closing.send_replace(true);
        let Some(mut tunnel) = lock(&self.tunnel).take() else { return };
        // Those who held it were just told to let go.
        for _ in 0..100 {
            match Arc::try_unwrap(tunnel) {
                Ok(tunnel) => return tunnel.down().await,
                Err(held) => tunnel = held,
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use link::register::{Bytes32, Hop};

    fn exit(id: &str) -> Hop {
        Hop {
            id: id.into(),
            country: Some("CH".into()),
            private_key: Bytes32([1; 32]),
            gateway_key: Bytes32([2; 32]),
            psk: Bytes32([3; 32]),
            endpoint: "192.0.2.1:1".parse().unwrap(),
            ipv4: [10, 1, 0, 2].into(),
            ipv6: std::net::Ipv6Addr::UNSPECIFIED,
            metadata_port: 1,
        }
    }

    fn id(hop: Option<Hop>) -> Option<String> {
        hop.map(|h| h.id)
    }

    #[test]
    fn only_a_silent_entry_is_told_apart() {
        let silent = |hop| tunnel_fail(link::UpError::NotEstablished(hop));
        assert_eq!(silent(link::HopName::Entry).code, ENTRY_SILENT);
        assert_eq!(silent(link::HopName::Exit).code, "failed");
        assert_eq!(silent(link::HopName::Entry).words, "the entry gateway did not answer the WireGuard handshake");
        assert_eq!(tunnel_fail(link::UpError::Failed("x".into())).code, "failed");
    }

    #[test]
    fn a_rating_that_leaves_nothing_gives_the_plain_list() {
        let plain = link::Directory::parse(include_str!("../../link/tests/data/described.json")).unwrap();
        let none = link::Directory { gateways: Vec::new(), truncated: false };
        let lists = Lists { rated: none, plain: plain.clone() };
        assert!(lists.pick(None, None, &[]).unwrap().2);
        assert!(!Lists { rated: plain.clone(), plain: plain.clone() }.pick(None, None, &[]).unwrap().2);
        assert!(lists.pick(Some("ZZ"), None, &[]).is_err());
    }

    #[test]
    fn a_silent_exit_is_tried_once_more_and_no_further() {
        let (mut paid, avoid) = (Paid::default(), vec!["a".to_string()]);
        paid.silent(exit("a"));
        assert_eq!(id(paid.fits(&avoid, None)).as_deref(), Some("a"));
        assert!(paid.fits(&avoid, Some("DE")).is_none());
        paid.registered();
        paid.silent(exit("a"));
        assert!(paid.fits(&[], None).is_none());
        paid.silent(exit("b"));
        assert!(paid.fits(&[], Some("ch")).is_some());
    }

    #[test]
    fn an_exit_kept_after_the_entry_failed_is_not_used_while_passed_over() {
        let mut paid = Paid::default();
        paid.keep(exit("a"));
        assert!(paid.fits(&["a".to_string()], None).is_none());
        assert!(paid.fits(&[], None).is_some());
        paid.registered();
        assert!(paid.fits(&[], None).is_none());
    }
}
