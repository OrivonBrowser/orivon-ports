//! The engine over real tunnels to stand-in gateways that count what goes through them as Nym's do.

mod common;
#[path = "../../link/tests/support/mod.rs"]
mod support;

use std::{
    net::SocketAddr,
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant},
};

use async_trait::async_trait;
use common::*;
use nymvpn_link as link;
use nymvpnd::{backend::*, engine::Timings, real};
use serde_json::{json, Value};
use support::{gateways, Gateways, Wallet};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

const TICKET: i64 = 500_000_000;

/// Registers with a new pair of gateways each time.
struct StandIns {
    /// Whether each account in turn is this device's own; the last holds for all after it.
    own: Vec<bool>,
    wallet: Arc<Wallet>,
    ledger: link::Ledger,
    made: Mutex<Vec<Gateways>>,
    back: Mutex<Option<String>>,
}

fn hop(id: String) -> Hop {
    Hop { country: "CH".into(), id, address: String::new() }
}

#[async_trait]
impl Link for StandIns {
    async fn countries(&self) -> Result<Vec<Country>, Fail> {
        Ok(Vec::new())
    }

    fn restore(&self, _data: &Value) -> Option<Registration> {
        None
    }

    async fn register(&self, _choice: &Choice, avoid: &[String]) -> Result<Registration, Fail> {
        let made = gateways().await;
        let n = lock(&self.made).len();
        made.state.exit_left.store(TICKET, Ordering::SeqCst);
        made.state.allowance.store(TICKET, Ordering::SeqCst);
        made.state.own_account.store(*self.own.get(n).or(self.own.last()).unwrap(), Ordering::SeqCst);
        lock(&self.made).push(made);
        // The same exit when it was asked for, another one otherwise.
        let exit = lock(&self.back).take().unwrap_or_else(|| format!("exit{n}"));
        assert!(!avoid.contains(&exit));
        Ok(Registration { data: json!({ "n": n }), entry: hop("entry".into()), exit: hop(exit), at: now() })
    }

    fn come_back(&self, _entry: &str, exit: &str) {
        *lock(&self.back) = Some(exit.into());
    }

    fn direct_speed(&self) -> Option<u64> {
        None
    }

    async fn up(&self, registration: &Registration, _kept: bool) -> Result<Arc<dyn Tunnel>, Fail> {
        let n = registration.data["n"].as_u64().unwrap() as usize;
        let mut made = lock(&self.made)[n].registration();
        made.at = registration.at;
        let options = link::Options { dns: Some((support::GATEWAY, 53).into()), private: true, ledger: self.ledger.clone(), ..link::Options::default() };
        let tunnel = link::Tunnel::up_with(&made, self.wallet.clone(), options).await.map_err(|e| Fail::new("failed", e.to_string()))?;
        Ok(real::engine_tunnel(tunnel, registration.entry.id.clone(), registration.exit.id.clone()))
    }
}

/// Each way.
fn megabytes() -> usize {
    std::env::var("ALLOWANCE_MB").ok().and_then(|words| words.parse().ok()).unwrap_or(600)
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap()
}

/// A stream to the exit's own echo, which takes one connection at a time and refuses another at the same instant.
async fn echo(address: SocketAddr) -> BufReader<TcpStream> {
    for _ in 0..20 {
        let mut connection = BufReader::new(TcpStream::connect(address).await.unwrap());
        connection.write_all(b"{\"kind\":\"stream\",\"host\":\"10.1.0.1\",\"port\":7,\"isolation\":\"a\"}\n").await.unwrap();
        let mut answer = String::new();
        connection.read_line(&mut answer).await.unwrap();
        let answer: Value = serde_json::from_str(&answer).unwrap();
        if answer["ok"] == true {
            return connection;
        }
        assert_eq!(answer["code"], "reset", "{answer}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("no stream was opened");
}

/// Sends pieces of 8 MB to the exit and back, two at a time, until so many bytes went each way. The gateways that were
/// registered with, and how many pieces did not come back whole.
async fn carry(own: &[bool], megabytes: usize) -> (Arc<StandIns>, usize) {
    const PIECE: usize = 8_000_000;
    let link = Arc::new(StandIns {
        own: own.to_vec(),
        wallet: Arc::default(),
        ledger: link::Ledger::default(),
        made: Mutex::default(),
        back: Mutex::default(),
    });
    let program = program_over(Timings { max_streams: 64, ..Timings::default() }, Some(link.clone())).await;
    let mut control = signed_in(&program).await;
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
    // The page goes on answering while the program saves.
    let page = tokio::spawn(control.serve());
    let (address, began) = (program.address, Instant::now());
    let lanes = (0..2).map(|_| {
        tokio::spawn(async move {
            let mut broken = 0;
            for _ in 0..megabytes * 1_000_000 / PIECE / 2 {
                let (mut read, mut write) = tokio::io::split(echo(address).await);
                let sent = Instant::now();
                let up = tokio::spawn(async move {
                    let block = vec![7; 100_000];
                    for _ in 0..PIECE / block.len() {
                        if write.write_all(&block).await.is_err() {
                            return;
                        }
                    }
                    let _ = write.shutdown().await;
                });
                let mut back = Vec::with_capacity(PIECE + 3);
                let _ = tokio::time::timeout(Duration::from_secs(120), read.read_to_end(&mut back)).await;
                broken += usize::from(back.len() != PIECE + 3);
                if sent.elapsed() > Duration::from_secs(10) {
                    let (took, at) = (sent.elapsed().as_secs_f64(), began.elapsed().as_secs_f64());
                    println!("a piece took {took:.0} s, {at:.0} s after the start, {} of {PIECE} came back, all sent: {}", back.len(), up.is_finished());
                }
                up.abort();
            }
            broken
        })
    });
    let mut broken = 0;
    for lane in lanes.collect::<Vec<_>>() {
        broken += lane.await.unwrap();
    }
    println!("{megabytes} MB each way in {:.0} s, {broken} pieces broken", began.elapsed().as_secs_f64());
    page.abort();
    (link, broken)
}

/// 1.2 GB through gateways of which the first credits every payment to another device, twice over: nothing is cut. Minutes
/// long: `cargo test -- --ignored` runs it.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn payments_that_go_to_another_device_cut_nothing() {
    let (link, broken) = carry(&[false, false, true], megabytes()).await;
    assert_eq!(broken, 0);
    let made = lock(&link.made);
    assert_eq!(made.len(), 3, "the same pair once more, then another");
    assert!(made.iter().all(|gateways| !gateways.state.exit_silent.load(Ordering::SeqCst)), "none was used up");
}

/// The same with gateways that count right: one registration does for all of it.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn a_gateway_that_counts_right_is_kept() {
    let (link, broken) = carry(&[true], megabytes()).await;
    assert_eq!(broken, 0);
    let made = lock(&link.made);
    assert_eq!(made.len(), 1);
    assert!(made[0].state.exit_paid.load(Ordering::SeqCst) >= 2);
}
