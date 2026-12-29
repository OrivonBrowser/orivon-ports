//! The two-hop WireGuard tunnel: streams by host name, bytes counted, a dead tunnel noticed, gateways paid again
//! before their bandwidth ends.

use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, SystemTime};

use nym_credentials_interface::TicketType;
use nym_crypto::asymmetric::{ed25519, x25519};
use nym_smol_core::{SmolCoreError, Stack, TcpStream};
use nym_smoldvpn::{PeerConfig, TunnelBuilder, TunnelConfig};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::names::{LookupError, Names, PUBLIC};
use crate::register::{Hop, Registration};
use crate::{HopName, Tickets};

mod topup;
use topup::Finding;
pub use topup::{Bandwidth, Ledger};

/// A destination that has not answered by now is not there; most peers of a peer-to-peer network that are gone are like that.
const OPEN: Duration = Duration::from_secs(12);
/// How long an address has before the next one of the name is tried beside it, and how many are tried.
const NEXT_ADDRESS: Duration = Duration::from_millis(2500);
const MOST_ADDRESSES: usize = 3;
/// A new pair of gateways is measured with a plain download from Cloudflare's public speed test, asked for from the exit.
const MEASURED: (&str, u16, usize) = ("speed.cloudflare.com", 80, 600_000);
/// The start of a download says more of the distance than of the speed: so many bytes are not counted.
const START: usize = 100_000;
const MEASURE_FOR: Duration = Duration::from_secs(5);
/// WireGuard sends its handshake a second time after 5 s; a gateway that answers neither is not answering.
const ESTABLISH: Duration = Duration::from_secs(6);
/// TCP buffers of a stream: what each starts with, and how far it grows for a stream that is fast enough. The receive buffer is
/// the window, so it bounds the speed; a browser holds hundreds of sockets, so few may be large. A send buffer past 128 kB makes
/// uploads slower: the stack then sends more at once than a home line queues, and loses most of it.
const RECEIVE_BUFFER: (usize, usize) = (64 * 1024, 4 * 1024 * 1024);
const SEND_BUFFER: (usize, usize) = (64 * 1024, 128 * 1024);

#[derive(Clone, Debug)]
pub struct Options {
    /// Resolver asked through the tunnel; the default are public ones.
    pub dns: Option<SocketAddr>,
    /// How long with no byte back, while an answer is owed, before the exit gateway is asked.
    pub stall: Duration,
    /// How long the exit gateway has for each of the two questions.
    pub ask: Duration,
    /// Lets streams go to addresses that are not on the public internet; for gateways a test runs.
    pub private: bool,
    /// What each gateway was paid for and has carried since; share it between tunnels.
    pub ledger: Ledger,
    /// How often bandwidth is read when there is little traffic.
    pub bandwidth_poll: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            dns: None,
            stall: Duration::from_secs(12),
            ask: Duration::from_secs(4),
            private: false,
            ledger: Ledger::default(),
            bandwidth_poll: Duration::from_secs(60),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum UpError {
    #[error("the saved registration is not usable: {0}")]
    Registration(String),
    #[error("the {0} gateway did not answer the WireGuard handshake")]
    NotEstablished(HopName),
    #[error("the tunnel did not start: {0}")]
    Failed(String),
}

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("there is no such name")]
    NotFound,
    #[error("the destination refused the connection")]
    Refused,
    #[error("the destination did not answer in time")]
    Timeout,
    #[error("{0}")]
    Failed(String),
}

#[derive(Default)]
struct Traffic {
    down: AtomicU64,
    up: AtomicU64,
}

pub struct Tunnel {
    inner: nym_smoldvpn::Tunnel,
    names: Names,
    traffic: Arc<Traffic>,
    stall: Duration,
    ask: Duration,
    private: bool,
    exit_metadata: u16,
    bandwidth: topup::Shared,
    found: watch::Receiver<Option<Finding>>,
    entry_metadata: u16,
    topups: Vec<JoinHandle<()>>,
}

/// Why a tunnel is no use any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Death {
    /// Nothing answers.
    Silent,
    /// One gateway answers and the other does not know this device any more, or is gone: only a new registration helps.
    LetGo,
}

fn peer(hop: &Hop) -> Result<PeerConfig, UpError> {
    let bad = |e: &dyn std::fmt::Display| UpError::Registration(e.to_string());
    Ok(PeerConfig {
        gateway_public_key: x25519::PublicKey::from_bytes(&hop.gateway_key.0).map_err(|e| bad(&e))?,
        client_private_key: x25519::PrivateKey::from_bytes(&hop.private_key.0).map_err(|e| bad(&e))?,
        preshared_key: Some(hop.psk.0),
        endpoint: hop.endpoint,
        assigned_ipv4: hop.ipv4,
        assigned_ipv6: None,
    })
}

impl Tunnel {
    /// Both hops up, or the hop that did not answer. `tickets` is asked only when a gateway runs low.
    pub async fn up(registration: &Registration, tickets: Arc<dyn Tickets>) -> Result<Tunnel, UpError> {
        Self::up_with(registration, tickets, Options::default()).await
    }

    pub async fn up_with(
        registration: &Registration,
        tickets: Arc<dyn Tickets>,
        options: Options,
    ) -> Result<Tunnel, UpError> {
        let id = |hop: &Hop| {
            ed25519::PublicKey::from_base58_string(&hop.id).map_err(|e| UpError::Registration(e.to_string()))
        };
        let (entry_id, exit_id) = (id(&registration.entry)?, id(&registration.exit)?);
        let config = TunnelConfig {
            tcp_buffers: (RECEIVE_BUFFER, SEND_BUFFER),
            asked_at: Some(SocketAddrV4::new(topup::GATEWAY, registration.exit.metadata_port)),
            ..TunnelConfig::default()
        };
        let inner = TunnelBuilder::two_hop(peer(&registration.entry)?, peer(&registration.exit)?)
            .config(config)
            .connect()
            .await
            .map_err(|e| UpError::Failed(e.to_string()))?;
        if let Err(state) = inner.await_established(ESTABLISH).await {
            inner.shutdown().await;
            return Err(UpError::NotEstablished(if state.entry { HopName::Exit } else { HopName::Entry }));
        }
        let traffic = Arc::new(Traffic::default());
        let bandwidth = topup::Shared::default();
        let (find, found) = watch::channel(None);
        let (made, ports) = (registration.at, (registration.entry.metadata_port, registration.exit.metadata_port));
        let hops = [
            inner.entry_connector().map(|connector| {
                topup::Hop::new(connector, ports.0, TicketType::V1WireguardEntry, entry_id, made)
            }),
            Some(topup::Hop::new(inner.connector(), ports.1, TicketType::V1WireguardExit, exit_id, made)),
        ];
        // Each on its own: one gateway that is slow to answer does not keep the other from being paid.
        let topups = hops
            .into_iter()
            .flatten()
            .map(|hop| {
                let (tickets, traffic, every) = (tickets.clone(), traffic.clone(), options.bandwidth_poll);
                let (shared, ledger, found) = (bandwidth.clone(), options.ledger.clone(), find.clone());
                tokio::spawn(topup::watch(hop, tickets, traffic, every, shared, ledger, found))
            })
            .collect();
        Ok(Tunnel {
            inner,
            names: Names::new(options.dns.map_or(PUBLIC.to_vec(), |resolver| vec![resolver])),
            traffic,
            stall: options.stall,
            ask: options.ask,
            private: options.private,
            exit_metadata: registration.exit.metadata_port,
            bandwidth,
            found,
            entry_metadata: ports.0,
            topups,
        })
    }

    /// A TCP stream to `host`, resolved through the tunnel, IPv4 only.
    pub async fn open(&self, host: &str, port: u16) -> Result<Stream, OpenError> {
        match tokio::time::timeout(OPEN, self.connect(host, port)).await {
            Ok(stream) => Ok(Stream { inner: stream?, traffic: self.traffic.clone() }),
            Err(_) => Err(OpenError::Timeout),
        }
    }

    async fn connect(&self, host: &str, port: u16) -> Result<TcpStream, OpenError> {
        let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
        let mut found = match host.parse::<IpAddr>() {
            Ok(IpAddr::V4(address)) => vec![address],
            Ok(IpAddr::V6(_)) => return Err(OpenError::Failed("the tunnel carries IPv4 only".into())),
            Err(_) => self.names.find(&self.inner.stack(), host).await.map_err(|error| match error {
                LookupError::NotFound => OpenError::NotFound,
                LookupError::Timeout => OpenError::Timeout,
                LookupError::Failed => OpenError::Failed(error.to_string()),
            })?,
        };
        found.retain(|address| self.private || is_public(*address));
        found.truncate(MOST_ADDRESSES);
        let mut left = found.into_iter().map(|address| SocketAddr::new(address.into(), port));
        let first = left.next().ok_or_else(|| OpenError::Failed("this address is not on the public internet".into()))?;
        self.first_to_answer(first, left).await
    }

    /// Tries the addresses one after the other, each beside those that have not answered yet.
    async fn first_to_answer(&self, first: SocketAddr, mut left: impl Iterator<Item = SocketAddr>) -> Result<TcpStream, OpenError> {
        let stack = self.inner.stack();
        let dial = |address| Box::pin(stack.tcp_connect(address));
        let mut tried = vec![dial(first)];
        let mut last = OpenError::Timeout;
        loop {
            let next = tokio::time::sleep(NEXT_ADDRESS);
            tokio::pin!(next);
            let answered = std::future::poll_fn(|cx| {
                for at in 0..tried.len() {
                    if let Poll::Ready(answer) = tried[at].as_mut().poll(cx) {
                        drop(tried.swap_remove(at));
                        return Poll::Ready(Some(answer));
                    }
                }
                next.as_mut().poll(cx).map(|()| None)
            });
            match answered.await {
                Some(Ok(stream)) => return Ok(stream),
                Some(Err(e)) => last = if refused(&e) { OpenError::Refused } else { OpenError::Failed("the connection could not be opened".into()) },
                None => {}
            }
            match left.next() {
                Some(address) => tried.push(dial(address)),
                None if tried.is_empty() => return Err(last),
                None => {}
            }
        }
    }

    /// Bytes of all streams so far, down and up.
    pub fn traffic(&self) -> (u64, u64) {
        (self.traffic.down.load(Ordering::Relaxed), self.traffic.up.load(Ordering::Relaxed))
    }

    /// What each gateway said is left, and the last failure to read or buy more.
    pub fn bandwidth(&self) -> Bandwidth {
        self.bandwidth.get()
    }

    /// Bytes a second that come down now. `None` when nothing could be asked for.
    pub async fn speed(&self) -> Option<u64> {
        let (host, port, bytes) = MEASURED;
        let mut stream = tokio::time::timeout(MEASURE_FOR, self.connect(host, port)).await.ok()?.ok()?;
        let ask = format!("GET /__down?bytes={bytes} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
        stream.write_all(ask.as_bytes()).await.ok()?;
        let began = Instant::now();
        let mut counted: Option<(Instant, usize)> = None;
        let mut got = 0;
        let mut buffer = vec![0; 32 * 1024];
        while began.elapsed() < MEASURE_FOR && got < bytes {
            match tokio::time::timeout(MEASURE_FOR.saturating_sub(began.elapsed()), stream.read(&mut buffer)).await {
                Ok(Ok(read @ 1..)) => got += read,
                _ => break,
            }
            if counted.is_none() && got >= START {
                counted = Some((Instant::now(), got));
            }
        }
        let (since, before) = counted.filter(|(_, before)| got > before + START).unwrap_or((began, 0));
        Some(((got - before) as f64 / since.elapsed().as_secs_f64().max(0.001)) as u64)
    }

    /// Ends when nothing has come for a while after something was sent, or the computer has slept, and the exit gateway, asked
    /// twice, says nothing either: one silent destination is not a dead tunnel. While the entry gateway goes on answering
    /// the network is not at fault, and there is nothing to wait for.
    pub async fn dead(&self) -> Death {
        let mut looked = SystemTime::now();
        loop {
            // The timer below is a fraction of a second: only a computer that slept comes back to it this late.
            let slept = looked.elapsed().is_ok_and(|passed| passed > Duration::from_secs(10));
            looked = SystemTime::now();
            let owed = self.inner.owed_since();
            let waited = owed.map_or(Duration::ZERO, |since| since.elapsed());
            if slept || waited >= self.stall / 3 {
                let still = |then| slept || self.inner.owed_since() == then;
                if !self.exit_answers().await {
                    let (exit, entry) = tokio::join!(self.exit_answers(), self.entry_answers());
                    if !exit && still(owed) {
                        // At midnight both may have let go of the device at once.
                        if entry || (waited >= self.stall && topup::just_after_midnight()) {
                            return Death::LetGo;
                        }
                        if slept || waited >= self.stall {
                            return Death::Silent;
                        }
                    }
                }
                looked = SystemTime::now();
            }
            tokio::time::sleep(self.stall.min(Duration::from_secs(1)) / 4).await;
        }
    }

    /// A connection to the exit gateway's metadata port through the tunnel: accepted or refused, it is alive.
    async fn exit_answers(&self) -> bool {
        self.answers(&self.inner.stack(), self.exit_metadata).await
    }

    /// The same of the entry gateway, through its own hop.
    async fn entry_answers(&self) -> bool {
        match self.inner.entry_stack() {
            Some(stack) => self.answers(&stack, self.entry_metadata).await,
            None => false,
        }
    }

    async fn answers(&self, stack: &Stack, port: u16) -> bool {
        let address = SocketAddr::new(topup::GATEWAY.into(), port);
        match tokio::time::timeout(self.ask, stack.tcp_connect(address)).await {
            Ok(Ok(_)) => true,
            Ok(Err(e)) => refused(&e),
            Err(_) => false,
        }
    }

    /// Ends when a gateway took a payment and still says it has nothing for us.
    pub async fn unpaid(&self) -> HopName {
        self.finds(|finding| match finding {
            Finding::Unpaid(hop) => Some(hop),
            Finding::Stray(_) => None,
        })
        .await
    }

    /// Ends when a gateway is found to speak of an account that is not this device's. What is paid does not reach us: the
    /// tunnel goes on until its first ticket is used up, and a new registration is to take its place before that.
    pub async fn stray(&self) -> HopName {
        self.finds(|finding| match finding {
            Finding::Stray(hop) => Some(hop),
            Finding::Unpaid(_) => None,
        })
        .await
    }

    async fn finds(&self, wanted: impl Fn(Finding) -> Option<HopName>) -> HopName {
        let mut found = self.found.clone();
        let hop = found.wait_for(|finding| finding.and_then(&wanted).is_some()).await.ok().and_then(|finding| finding.and_then(&wanted));
        match hop {
            Some(hop) => hop,
            None => std::future::pending().await,
        }
    }

    pub async fn down(mut self) {
        for topup in self.topups.drain(..) {
            topup.abort();
        }
        self.inner.shutdown().await;
    }
}

/// The stack reports a reset during the handshake as an aborted connection.
fn refused(error: &SmolCoreError) -> bool {
    matches!(error, SmolCoreError::Io(e)
        if matches!(e.kind(), io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionRefused))
}

/// Whether an exit may be asked to reach it: public unicast, so nothing of the gateway's own networks.
pub fn is_public(address: Ipv4Addr) -> bool {
    let [a, b, c, _] = address.octets();
    let reserved = matches!(
        (a, b, c),
        (0 | 10 | 127, _, _)
            | (100, 64..=127, _)
            | (169, 254, _)
            | (172, 16..=31, _)
            | (192, 0, 0 | 2)
            | (192, 88, 99)
            | (192, 168, _)
            | (198, 18 | 19, _)
            | (198, 51, 100)
            | (203, 0, 113)
    );
    !reserved && a < 224
}

#[cfg(test)]
mod tests {
    use super::is_public;

    #[test]
    fn only_addresses_of_the_public_internet_pass() {
        for public in ["1.1.1.1", "8.8.8.8", "100.63.0.1", "100.128.0.1", "172.32.0.1", "192.0.3.1", "223.255.255.1"] {
            assert!(is_public(public.parse().unwrap()), "{public}");
        }
        for other in [
            "0.0.0.0", "10.1.0.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "172.16.0.1", "172.31.255.255",
            "192.168.1.1", "192.0.0.8", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.9", "224.0.0.1",
            "240.0.0.1", "255.255.255.255",
        ] {
            assert!(!is_public(other.parse().unwrap()), "{other}");
        }
    }
}

/// One stream through the tunnel. Shutting down the writing half sends FIN and leaves the reading half open.
pub struct Stream {
    inner: TcpStream,
    traffic: Arc<Traffic>,
}

impl AsyncRead for Stream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let result = Pin::new(&mut self.inner).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = result {
            self.traffic.down.fetch_add((buf.filled().len() - before) as u64, Ordering::Relaxed);
        }
        result
    }
}

impl AsyncWrite for Stream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.inner).poll_write(cx, data);
        if let Poll::Ready(Ok(n)) = result {
            self.traffic.up.fetch_add(n as u64, Ordering::Relaxed);
        }
        result
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        // The stack's own shutdown returns once the whole connection is closed, and what arrived by then is gone.
        // Here the sent bytes are waited for, the FIN is queued, and reading goes on.
        std::task::ready!(Pin::new(&mut self.inner).poll_flush(cx))?;
        let _ = Pin::new(&mut self.inner).poll_shutdown(cx);
        Poll::Ready(Ok(()))
    }
}
