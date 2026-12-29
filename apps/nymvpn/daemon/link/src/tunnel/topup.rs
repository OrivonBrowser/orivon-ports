//! A ticket buys 500 MB on one hop. A gateway tallies every 5 s, from figures that may be 5 s old, and at a tally that finds more
//! used than is left it strikes the device off without a word: every stream ends, and only a new registration helps. So each is
//! asked through its own hop what is left, and paid again while there is still enough for the speed of the moment. What was
//! paid for ends with the day, at midnight UTC, whatever is left: it is paid again a second later, before the next tally.
//! Some gateways give a figure that is minutes old, or the same one whatever is used, so what was carried is counted here too,
//! and the lower of the two counts.
//! A gateway is not paid again before 200 MB more were carried, whatever it says: one could answer 0 for ever.
//! Some registrations are spoken of by a figure that never goes down: a gateway finds the account by the address inside the
//! tunnel, which an idle device may hold too. What is paid goes to that account, and ours ends with its first ticket, so such
//! a registration is found out early and paid nothing more.

use std::collections::{HashMap, VecDeque};
use std::net::Ipv4Addr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nym_credentials_interface::TicketType;
use nym_crypto::asymmetric::ed25519;
use nym_smoldvpn::{TunnelConnector, TunnelMetadataClient};
use tokio::sync::watch;
use tokio::time::Instant;

use super::Traffic;
use crate::{HopName, Tickets};

/// Every gateway serves its metadata on this address inside its own tunnel.
pub(super) const GATEWAY: Ipv4Addr = Ipv4Addr::new(10, 1, 0, 1);
/// Left at least, on top of what the last `AHEAD` seconds carried.
const LOW: i64 = 100 * 1024 * 1024;
/// A question that hangs, two tallies of a gateway, and the time a payment takes on a full line, twice over. A payment too early
/// costs nothing but its place in the day; one too late costs the tunnel.
const AHEAD: usize = 30;
const DAY: u64 = 24 * 3600;
/// What a ticket is worth.
const TICKET: i64 = 500_000_000;
/// What the streams carry after a payment before the same gateway may be paid again. A gateway counts every packet, with its
/// headers, both ways and the ones that open connections or are sent twice: many small packets use a ticket up long before
/// the streams have carried 500 MB.
const BEFORE_NEXT: u64 = 200 * 1024 * 1024;
/// What the streams have to have carried for a gateway's figure to have gone down, `SETTLED` ticks before it is asked: a gateway
/// counts every 5 s, and one that reads the figure from its files writes it there every 5 MB.
const PROOF: u64 = 20 * 1024 * 1024;
const SETTLED: usize = 15;
/// Traffic that makes a reading stale whatever the time.
const STALE_AFTER: u64 = 16 * 1024 * 1024;
/// How long a gateway may take to say what is left. Nothing is paid meanwhile, and a full line carries 15 MB a second.
const ASK: Duration = Duration::from_secs(5);
const PAY: Duration = Duration::from_secs(30);
const RETRY: Duration = Duration::from_secs(5);

/// Bytes each gateway said are left.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Bandwidth {
    pub entry: Option<i64>,
    pub exit: Option<i64>,
    /// The same by the program's own count: entry, exit.
    pub counted: [i64; 2],
    /// Why the last reading or payment of a hop failed, until one succeeds there.
    pub problem: Option<(HopName, String)>,
    /// The last thing that happened between a gateway and this device, in words for a log.
    pub note: Option<String>,
}

/// The bytes carried since each gateway was last paid, and the day of that. A gateway that was never paid has none.
#[derive(Clone, Debug, Default)]
pub struct Ledger(Arc<Mutex<HashMap<[u8; 32], (u64, u64)>>>);

impl Ledger {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<[u8; 32], (u64, u64)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn carried(&self, gateway: [u8; 32], bytes: u64) {
        if let Some((since, _)) = self.lock().get_mut(&gateway) {
            *since = since.saturating_add(bytes);
        }
    }

    fn paid(&self, gateway: [u8; 32]) {
        self.lock().insert(gateway, (0, today()));
    }

    /// Whether it was paid for and little has been carried since.
    fn fresh(&self, gateway: [u8; 32]) -> bool {
        self.lock().get(&gateway).is_some_and(|(since, _)| *since < BEFORE_NEXT)
    }

    fn day(&self, gateway: [u8; 32]) -> Option<u64> {
        self.lock().get(&gateway).map(|(_, day)| *day)
    }
}

fn seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// The day in UTC, as the gateways count it.
fn today() -> u64 {
    seconds() / DAY
}

/// Whether a gateway may just have struck off every device that used what it paid for the day before.
pub(super) fn just_after_midnight() -> bool {
    seconds() % DAY < 120
}

/// Whether what was paid for on `day` is worth nothing at `now`. Not in the first second of a day: a clock that is a little
/// ahead would have the payment count for the day that ends.
fn expired(day: u64, now: u64) -> bool {
    now / DAY > day && now % DAY >= 1
}

/// What the streams carried does not count the headers, the acknowledgements and what was sent twice; a gateway does. A quarter
/// more was measured on a fast download.
fn on_the_wire(carried: u64) -> i64 {
    i64::try_from(carried / 3 * 4).unwrap_or(i64::MAX)
}

/// What a gateway has left for this device, by its own word and by what was carried since.
#[derive(Debug)]
struct Left {
    said: Option<i64>,
    counted: i64,
}

impl Default for Left {
    /// Until it says: the ticket the registration was made with.
    fn default() -> Left {
        Left { said: None, counted: TICKET }
    }
}

impl Left {
    fn carried(&mut self, bytes: u64) {
        self.counted = self.counted.saturating_sub(on_the_wire(bytes));
    }

    /// Takes in what the gateway says. It never raises the count: the figure may be older than what was carried since.
    fn heard(&mut self, said: i64) {
        self.counted = if self.said.is_some() { self.counted.min(said) } else { said };
        self.said = Some(said);
    }

    fn paid(&mut self, said: i64) {
        self.counted = said.min(self.counted.max(0) + TICKET);
        self.said = Some(said);
    }
}

impl std::fmt::Display for Bandwidth {
    /// What was left, in words for a log.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let one = |said: Option<i64>, counted: i64| {
            said.map_or_else(|| "never said".to_string(), |said| format!("{} MB by its word, {} by count", said / 1_000_000, counted / 1_000_000))
        };
        write!(f, "left at the entry: {}; at the exit: {}", one(self.entry, self.counted[0]), one(self.exit, self.counted[1]))
    }
}

/// What was found out about a gateway that leaves only one thing to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Finding {
    /// It took a payment and says it has nothing for us.
    Unpaid(HopName),
    /// It speaks of an account that is not this device's.
    Stray(HopName),
}

/// Whether the account a gateway speaks of is this device's: then its figure goes down with what is used.
#[derive(Debug, Default)]
struct Account {
    /// What it would say if nothing had been used since the first figure, and the traffic at that time.
    unused: i64,
    from: Option<u64>,
    moved: bool,
}

impl Account {
    /// Takes in a figure, the answer to a payment or not. `traffic` is what the streams have carried, `settled` what they
    /// had `SETTLED` ticks ago. Says whether the account is another's.
    fn heard(&mut self, said: i64, paid: bool, traffic: u64, settled: u64) -> bool {
        if self.from.is_none() {
            (self.unused, self.from) = (said, Some(traffic));
            return false;
        }
        if paid {
            self.unused += TICKET;
        }
        self.moved |= said < self.unused - 1_000_000;
        self.in_doubt(settled)
    }

    fn in_doubt(&self, settled: u64) -> bool {
        !self.moved && self.from.is_some_and(|from| settled.saturating_sub(from) >= PROOF)
    }
}

#[derive(Clone, Default)]
pub(super) struct Shared(Arc<Mutex<Bandwidth>>);

impl Shared {
    pub(super) fn get(&self) -> Bandwidth {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn change(&self, change: impl FnOnce(&mut Bandwidth)) {
        change(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner));
    }
}

pub(super) struct Hop {
    client: TunnelMetadataClient,
    kind: TicketType,
    gateway: ed25519::PublicKey,
    left: Left,
    next: Instant,
    traffic_then: u64,
    /// The day it was last paid for.
    day: u64,
    payments: u32,
    /// Looks that failed, one after the other.
    failures: u32,
    /// Payments without an answer, one after the other.
    lost: u32,
    /// What all streams had carried at each of the last ticks, a second apart.
    before: VecDeque<u64>,
    account: Account,
    stray: bool,
}

impl Hop {
    /// `made`: when the registration was, which paid for the first ticket, in seconds since 1970.
    pub(super) fn new(connector: TunnelConnector, port: u16, kind: TicketType, gateway: ed25519::PublicKey, made: u64) -> Hop {
        let client = TunnelMetadataClient::new(connector, format!("http://{GATEWAY}:{port}"));
        Hop { client, kind, gateway, left: Left::default(), next: Instant::now(), traffic_then: 0, day: made / DAY, payments: 0, failures: 0, lost: 0, before: VecDeque::new(), account: Account::default(), stray: false }
    }

    /// What was carried in the last `AHEAD` seconds.
    fn lately(&self, traffic: u64) -> u64 {
        traffic - self.before.front().copied().unwrap_or(traffic)
    }

    /// What has to be left for the gateway not to run out before the next payment is in.
    fn need(&self, traffic: u64) -> i64 {
        LOW + on_the_wire(self.lately(traffic))
    }

    fn due(&self, traffic: u64) -> bool {
        let used = traffic - self.traffic_then >= STALE_AFTER && self.left.counted < self.need(traffic);
        Instant::now() >= self.next || (self.failures == 0 && (used || self.account.in_doubt(self.settled())))
    }

    /// What had been carried `SETTLED` ticks ago.
    fn settled(&self) -> u64 {
        self.before.iter().rev().nth(SETTLED).copied().unwrap_or(0)
    }

    fn judge(&mut self, said: i64, paid: bool, traffic: u64) {
        self.stray |= self.account.heard(said, paid, traffic, self.settled());
    }

    /// Whether it is to be paid now, by the program's own count.
    fn low(&self, ledger: &Ledger, traffic: u64) -> bool {
        self.left.counted < self.need(traffic) && !ledger.fresh(self.gateway.to_bytes())
    }

    /// Reads what is left and pays when that is too little. What is too little already is paid without a question: the answer
    /// could only lower the count, and it can fail to come. The result is what the gateway says is left now.
    async fn look(&mut self, tickets: &dyn Tickets, ledger: &Ledger, traffic: u64) -> Result<i64, String> {
        if !self.low(ledger, traffic) {
            let said = match tokio::time::timeout(ASK, self.client.available_bandwidth()).await {
                Ok(said) => said.map_err(|e| e.to_string()),
                Err(_) => Err("the gateway did not say what is left".to_string()),
            };
            if let Ok(left) = said {
                self.left.heard(left);
                self.judge(left, false, traffic);
            }
            if self.stray || !self.low(ledger, traffic) {
                return said;
            }
        }
        self.pay(tickets, ledger, traffic).await
    }

    async fn pay(&mut self, tickets: &dyn Tickets, ledger: &Ledger, traffic: u64) -> Result<i64, String> {
        let credential = tickets.ticket(self.kind, self.gateway).await.map_err(|e| e.to_string())?;
        let answer = match tokio::time::timeout(PAY, self.client.topup(credential)).await {
            Ok(answer) => answer.map_err(|e| e.to_string()),
            Err(_) => Err("the gateway did not answer the payment".to_string()),
        };
        self.lost = if answer.is_ok() { 0 } else { self.lost + 1 };
        if answer.is_ok() || self.lost > 1 {
            // One that answers no payment is given no third ticket before the next 200 MB.
            ledger.paid(self.gateway.to_bytes());
        }
        let left = answer?;
        self.day = today();
        self.payments += 1;
        self.left.paid(left);
        self.judge(left, true, traffic);
        Ok(left)
    }

    fn count(&self, shared: &Shared) {
        shared.change(|b| b.counted[usize::from(self.name() == HopName::Exit)] = self.left.counted);
    }

    fn name(&self) -> HopName {
        match self.kind {
            TicketType::V1WireguardEntry => HopName::Entry,
            _ => HopName::Exit,
        }
    }
}

/// Looks after one hop.
pub(super) async fn watch(
    mut hop: Hop,
    tickets: Arc<dyn Tickets>,
    traffic: Arc<Traffic>,
    every: Duration,
    shared: Shared,
    ledger: Ledger,
    found: watch::Sender<Option<Finding>>,
) {
    let gateway = hop.gateway.to_bytes();
    hop.day = hop.day.max(ledger.day(gateway).unwrap_or(0));
    let mut tick = tokio::time::interval(every.min(Duration::from_secs(1)));
    let mut counted = 0;
    loop {
        tick.tick().await;
        let now = traffic.down.load(Ordering::Relaxed) + traffic.up.load(Ordering::Relaxed);
        ledger.carried(gateway, now - counted);
        hop.left.carried(now - counted);
        hop.count(&shared);
        counted = now;
        hop.before.push_back(now);
        if hop.before.len() > AHEAD {
            hop.before.pop_front();
        }
        let expired = expired(hop.day, seconds()) && (hop.lost < 2 || !ledger.fresh(gateway));
        // A look that is further away than `RETRY` is the next ordinary one: a new day does not wait for it.
        if !hop.due(now) && !(expired && hop.next > Instant::now() + RETRY) {
            continue;
        }
        hop.traffic_then = now;
        let payments = hop.payments;
        let result = if expired {
            // Every account begins the day with nothing.
            hop.account = Account::default();
            hop.pay(tickets.as_ref(), &ledger, now).await
        } else {
            hop.look(tickets.as_ref(), &ledger, now).await
        };
        if result.as_ref().is_ok_and(|left| *left <= 0) && ledger.fresh(gateway) {
            // Nothing more is paid to it; whoever holds the tunnel leaves it.
            found.send_replace(Some(Finding::Unpaid(hop.name())));
            return;
        }
        if hop.stray {
            found.send_replace(Some(Finding::Stray(hop.name())));
            return;
        }
        hop.count(&shared);
        hop.next = Instant::now() + if result.is_ok() { every } else { RETRY.min(every) };
        hop.failures = if result.is_ok() { 0 } else { hop.failures + 1 };
        let (left, name) = (hop.left.said, hop.name());
        shared.change(|b| {
            match &result {
                // Said again now and then: how long it goes on tells a slow gateway from one that has stopped answering.
                Err(why) if hop.failures == 1 || hop.failures % 10 == 0 => {
                    b.note = Some(format!("the {name} gateway was not asked or paid, {} times in a row: {why}", hop.failures));
                }
                Err(_) => {}
                Ok(left) if hop.payments > payments => {
                    b.note = Some(format!("the {name} gateway was paid ticket {} of this tunnel: {} MB left", hop.payments, left / 1_000_000));
                }
                Ok(_) => {}
            }
            match name {
                HopName::Entry => b.entry = left,
                HopName::Exit => b.exit = left,
            }
            match result {
                Err(why) => b.problem = Some((name, why)),
                Ok(_) if b.problem.as_ref().is_some_and(|(at, _)| *at == name) => b.problem = None,
                Ok(_) => {}
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gateway_that_goes_on_saying_the_same_is_counted_for() {
        let mb = |n: i64| n * 1_000_000;
        let mut left = Left::default();
        left.heard(mb(475));
        for _ in 0..3 {
            left.carried(90_000_000);
            left.heard(mb(475));
        }
        assert_eq!(left.counted, mb(475 - 360));
        left.paid(mb(975));
        assert_eq!(left.counted, mb(115 + 500), "never more than what was counted and a ticket");
        // An old figure does not raise it, a lower one is believed.
        left.heard(mb(700));
        assert_eq!(left.counted, mb(615));
        left.heard(mb(300));
        assert_eq!(left.counted, mb(300));
    }

    #[test]
    fn a_figure_that_never_goes_down_is_another_device_s() {
        const MB: u64 = 1 << 20;
        // Ours: 40 MB used shows, whatever is paid in between.
        let mut ours = Account::default();
        assert!(!ours.heard(500_000_000, false, 0, 0));
        assert!(!ours.heard(958_000_000, true, 40 * MB, 30 * MB));
        assert!(!ours.heard(958_000_000, false, 400 * MB, 400 * MB), "proven once is enough");
        // Another's: not said before enough was carried long enough ago.
        let mut other = Account::default();
        assert!(!other.heard(500_000_000, false, 5 * MB, 0));
        assert!(!other.heard(500_000_000, false, 60 * MB, 24 * MB));
        assert!(!other.in_doubt(24 * MB) && other.in_doubt(25 * MB));
        assert!(other.heard(1_000_000_000, true, 60 * MB, 25 * MB));
    }

    #[test]
    fn a_gateway_that_never_says_anything_is_counted_from_its_first_ticket() {
        let mut left = Left::default();
        left.carried(300_000_000);
        assert_eq!(left.counted, 100_000_000);
        // A kept registration may have less: its gateway is believed.
        let mut left = Left::default();
        left.heard(40_000_000);
        assert_eq!(left.counted, 40_000_000);
    }

    #[test]
    fn what_was_paid_for_ends_with_the_day() {
        let midnight = 20_000 * DAY;
        assert!(!expired(19_999, midnight - 1));
        assert!(!expired(19_999, midnight), "a clock a little ahead");
        assert!(expired(19_999, midnight + 1));
        assert!(expired(19_999, midnight + DAY / 2));
        assert!(!expired(20_000, midnight + DAY / 2));
        assert!(!expired(20_001, midnight + DAY / 2), "a clock that was ahead when it was paid");
    }

    #[test]
    fn a_paid_gateway_is_not_paid_again_before_it_carried_200_mb() {
        let ledger = Ledger::default();
        let gateway = [1; 32];
        assert!(!ledger.fresh(gateway));
        ledger.carried(gateway, BEFORE_NEXT);
        assert!(!ledger.fresh(gateway));
        ledger.paid(gateway);
        ledger.carried(gateway, BEFORE_NEXT - 1);
        assert!(ledger.fresh(gateway));
        ledger.carried(gateway, 1);
        assert!(!ledger.fresh(gateway));
    }
}
