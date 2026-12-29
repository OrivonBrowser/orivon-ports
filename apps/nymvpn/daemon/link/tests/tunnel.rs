mod support;

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use nym_credentials_interface::{BandwidthCredential, TicketType};
use nym_crypto::asymmetric::ed25519;
use nymvpn_link::{Death, HopName, NoTicket, OpenError, Options, Tickets, Tunnel, UpError};
use support::{gateways, identity, Gateways, Line, Wallet, GATEWAY};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A kept registration must come up without paying anybody.
struct NoWallet;

#[async_trait]
impl Tickets for NoWallet {
    async fn ticket(&self, kind: TicketType, _: ed25519::PublicKey) -> Result<BandwidthCredential, NoTicket> {
        panic!("asked for a {kind} ticket")
    }
}

fn options() -> Options {
    Options {
        dns: Some((GATEWAY, 53).into()),
        stall: Duration::from_secs(2),
        ask: Duration::from_secs(1),
        private: true,
        ledger: Default::default(),
        bandwidth_poll: Duration::from_millis(500),
    }
}

async fn up(gateways: &Gateways, tickets: Arc<dyn Tickets>) -> Tunnel {
    Tunnel::up_with(&gateways.registration(), tickets, options()).await.unwrap()
}

#[tokio::test]
async fn a_kept_registration_carries_a_stream_by_name() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    let sent = vec![42u8; 300_000];
    let mut got = vec![0; sent.len()];
    {
        let (mut read, mut write) = tokio::io::split(&mut stream);
        let (written, received) = tokio::join!(write.write_all(&sent), read.read_exact(&mut got));
        written.unwrap();
        received.unwrap();
    }
    assert_eq!(got, sent);
    // Half close: the other end still answers.
    stream.shutdown().await.unwrap();
    let mut rest = Vec::new();
    stream.read_to_end(&mut rest).await.unwrap();
    assert_eq!(rest, b"bye");
    assert_eq!(tunnel.traffic(), (300_003, 300_000));
    tunnel.down().await;
}

#[tokio::test]
async fn an_address_needs_no_name_lookup() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    let mut stream = tunnel.open(&GATEWAY.to_string(), 7).await.unwrap();
    stream.write_all(b"hi").await.unwrap();
    let mut got = [0; 2];
    stream.read_exact(&mut got).await.unwrap();
    assert_eq!(&got, b"hi");
    tunnel.down().await;
}

#[tokio::test]
async fn a_stream_that_cannot_open_says_why() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    assert!(matches!(tunnel.open("missing.test", 7).await, Err(OpenError::NotFound)));
    assert!(matches!(tunnel.open("empty.test", 7).await, Err(OpenError::NotFound)));
    assert!(matches!(tunnel.open("echo.test", 8).await, Err(OpenError::Refused)));
    assert!(matches!(tunnel.open("::1", 7).await, Err(OpenError::Failed(_))));
    tunnel.down().await;
}

#[tokio::test]
async fn a_tunnel_that_stops_answering_is_noticed() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    stream.write_all(b"one").await.unwrap();
    stream.read_exact(&mut [0; 3]).await.unwrap();
    // Idle, with nothing owed, is not dead.
    assert!(tokio::time::timeout(Duration::from_secs(4), tunnel.dead()).await.is_err());
    gateways.state.silent.store(true, Ordering::SeqCst);
    let started = Instant::now();
    stream.write_all(b"two").await.unwrap();
    let death = tokio::time::timeout(Duration::from_secs(10), tunnel.dead()).await.expect("noticed");
    assert_eq!(death, Death::Silent);
    assert!(started.elapsed() >= Duration::from_millis(1500));
    tunnel.down().await;
}

#[tokio::test]
async fn gateways_that_run_low_are_paid_through_their_own_hop() {
    let gateways = gateways().await;
    gateways.state.entry_left.store(50 << 20, Ordering::SeqCst);
    gateways.state.exit_left.store(10 << 20, Ordering::SeqCst);
    let wallet = Arc::new(Wallet::default());
    let tunnel = up(&gateways, wallet.clone()).await;
    let paid = async {
        while tunnel.bandwidth().entry < Some(500 << 20) || tunnel.bandwidth().exit < Some(500 << 20) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(20), paid).await.expect("both paid");
    // Later readings find enough and pay nothing more.
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(gateways.state.entry_paid.load(Ordering::SeqCst), 1);
    assert_eq!(gateways.state.exit_paid.load(Ordering::SeqCst), 1);
    let mut spent = wallet.spent.lock().unwrap().clone();
    spent.sort_by_key(|(_, id)| *id != identity(11));
    assert_eq!(
        spent,
        vec![(TicketType::V1WireguardEntry, identity(11)), (TicketType::V1WireguardExit, identity(12))]
    );
    assert_eq!(tunnel.bandwidth().problem, None);
    tunnel.down().await;
}

#[tokio::test]
async fn one_destination_that_never_answers_does_not_make_the_tunnel_dead() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    // The gateways answer for their own address only: a SYN to this one is never answered.
    let open = tokio::time::timeout(Duration::from_secs(6), tunnel.open("9.9.9.9", 80));
    let (open, dead) = tokio::join!(open, tokio::time::timeout(Duration::from_secs(6), tunnel.dead()));
    assert!(open.is_err() && dead.is_err());
    tunnel.down().await;
}

#[tokio::test]
async fn what_the_entry_says_is_no_sign_of_life_of_the_exit() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    stream.write_all(b"one").await.unwrap();
    stream.read_exact(&mut [0; 3]).await.unwrap();
    gateways.state.exit_silent.store(true, Ordering::SeqCst);
    stream.write_all(b"two").await.unwrap();
    // The entry goes on answering its own bandwidth questions, twice a second.
    let death = tokio::time::timeout(Duration::from_secs(10), tunnel.dead()).await.expect("noticed");
    assert_eq!(death, Death::LetGo);
    tunnel.down().await;
}

#[tokio::test]
async fn an_address_that_is_not_public_is_refused() {
    let gateways = gateways().await;
    let options = Options { private: false, ..options() };
    let tunnel = Tunnel::up_with(&gateways.registration(), Arc::new(NoWallet), options).await.unwrap();
    for host in ["10.1.0.1", "127.0.0.1", "192.168.0.1", "echo.test"] {
        let refused = tunnel.open(host, 7).await;
        assert!(matches!(&refused, Err(OpenError::Failed(why)) if why.contains("public")), "{host}");
    }
    tunnel.down().await;
}

#[tokio::test]
async fn a_gateway_that_takes_a_payment_and_keeps_saying_0_is_paid_once() {
    let gateways = gateways().await;
    gateways.state.exit_left.store(0, Ordering::SeqCst);
    gateways.state.keeps_nothing.store(true, Ordering::SeqCst);
    let tunnel = up(&gateways, Arc::new(Wallet::default())).await;
    let hop = tokio::time::timeout(Duration::from_secs(10), tunnel.unpaid()).await.expect("said");
    assert_eq!(hop, HopName::Exit);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(gateways.state.exit_paid.load(Ordering::SeqCst), 1);
    tunnel.down().await;
}

#[tokio::test]
async fn a_gateway_that_stops_saying_what_is_left_is_paid_by_the_program_s_own_count() {
    let gateways = gateways().await;
    // Just enough at the first look.
    gateways.state.exit_left.store(106_000_000, Ordering::SeqCst);
    let tunnel = up(&gateways, Arc::new(Wallet::default())).await;
    let looked = async {
        while tunnel.bandwidth().exit.is_none() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), looked).await.expect("looked");
    gateways.state.accounts_mute.store(true, Ordering::SeqCst);
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    let mut back = vec![0; 16 * 1024];
    for _ in 0..80 {
        stream.write_all(&back.clone()).await.unwrap();
        stream.read_exact(&mut back).await.unwrap();
    }
    let paid = async {
        while gateways.state.exit_paid.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(8), paid).await.expect("paid without an answer");
    tunnel.down().await;
}

/// So many bytes to the exit and back.
async fn echo_much(tunnel: &Tunnel, bytes: usize) {
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    let block = vec![5; 64 * 1024];
    let mut back = vec![0; block.len()];
    for _ in 0..bytes / block.len() {
        stream.write_all(&block).await.unwrap();
        stream.read_exact(&mut back).await.unwrap();
    }
}

#[tokio::test]
async fn an_account_is_another_device_s_only_when_its_figure_stands_still() {
    let within = |seconds| Duration::from_secs(seconds);
    // It stands still: 24 MB went through and it still says the same.
    let stands = gateways().await;
    let tunnel = up(&stands, Arc::new(Wallet::default())).await;
    echo_much(&tunnel, 12_000_000).await;
    assert_eq!(tokio::time::timeout(within(20), tunnel.stray()).await.expect("found out"), HopName::Exit);
    tunnel.down().await;
    // It counts, or it is only slow to answer: neither is one.
    for mute in [false, true] {
        let gateways = gateways().await;
        gateways.state.own_account.store(true, Ordering::SeqCst);
        let tunnel = up(&gateways, Arc::new(Wallet::default())).await;
        let looked = async {
            while tunnel.bandwidth().exit.is_none() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(within(10), looked).await.expect("looked");
        gateways.state.accounts_mute.store(mute, Ordering::SeqCst);
        echo_much(&tunnel, 12_000_000).await;
        assert!(tokio::time::timeout(within(14), tunnel.stray()).await.is_err(), "mute {mute}");
        tunnel.down().await;
    }
}

#[tokio::test]
async fn a_gateway_that_answers_no_payment_gets_two_tickets_and_no_more() {
    let gateways = gateways().await;
    gateways.state.exit_left.store(10 << 20, Ordering::SeqCst);
    gateways.state.loses_payments.store(true, Ordering::SeqCst);
    let wallet = Arc::new(Wallet::default());
    let tunnel = up(&gateways, wallet.clone()).await;
    let spent = || wallet.spent.lock().unwrap().iter().filter(|(kind, _)| *kind == TicketType::V1WireguardExit).count();
    let twice = async {
        while spent() < 2 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), twice).await.expect("tried once more");
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(spent(), 2);
    tunnel.down().await;
}

#[tokio::test]
async fn a_gateway_low_again_soon_after_a_payment_is_not_paid_again() {
    let gateways = gateways().await;
    gateways.state.exit_left.store(10 << 20, Ordering::SeqCst);
    let wallet = Arc::new(Wallet::default());
    let tunnel = up(&gateways, wallet).await;
    let paid = async {
        while gateways.state.exit_paid.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), paid).await.expect("paid");
    gateways.state.exit_left.store(10 << 20, Ordering::SeqCst);
    assert!(tokio::time::timeout(Duration::from_secs(3), tunnel.unpaid()).await.is_err());
    assert_eq!(gateways.state.exit_paid.load(Ordering::SeqCst), 1);
    tunnel.down().await;
}

/// Two minutes long: `cargo test -- --ignored` runs it.
#[tokio::test]
#[ignore]
async fn a_stream_to_a_peer_that_went_away_ends_by_itself() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    let mut stream = tunnel.open("echo.test", 7).await.unwrap();
    gateways.state.silent.store(true, Ordering::SeqCst);
    let read = tokio::time::timeout(Duration::from_secs(170), stream.read(&mut [0; 1])).await;
    assert!(matches!(read, Ok(Ok(0) | Err(_))));
    tunnel.down().await;
}

#[tokio::test]
async fn the_hop_that_does_not_answer_is_named() {
    let gateways = gateways().await;
    let mut registration = gateways.registration();
    registration.exit.psk.0 = [9; 32];
    let result = Tunnel::up_with(&registration, Arc::new(NoWallet), options()).await;
    assert!(matches!(result, Err(UpError::NotEstablished(HopName::Exit))));
}

/// Sends `bytes` to the sink and says how long it took and how much went over the wire.
async fn upload(gateways: &Gateways, tunnel: &Tunnel, bytes: usize) -> (Duration, usize) {
    let mut stream = tunnel.open(&GATEWAY.to_string(), 9).await.unwrap();
    let (began, before) = (Instant::now(), gateways.state.sent.load(Ordering::SeqCst));
    let sent = async {
        stream.write_all(&vec![7; bytes]).await.unwrap();
        stream.shutdown().await.unwrap();
        let mut got = [0; 8];
        stream.read_exact(&mut got).await.unwrap();
        assert_eq!(u64::from_be_bytes(got), bytes as u64);
    };
    tokio::time::timeout(Duration::from_secs(60), sent).await.expect("the upload ends");
    (began.elapsed(), gateways.state.sent.load(Ordering::SeqCst) - before)
}

#[tokio::test]
async fn an_upload_over_a_home_line_uses_it_and_does_not_send_everything_many_times() {
    for (name, share, line) in [
        ("short queue", 0.25, Line { rate: 1_250_000, queue: 48 * 1024, lose_one_in: usize::MAX, delay: Duration::from_millis(20) }),
        ("one in 100 lost", 0.08, Line { rate: 1_250_000, queue: 128 * 1024, lose_one_in: 100, delay: Duration::from_millis(20) }),
        // Chance decides when one in 1,000 is lost, and an early loss costs most: 200 to 760 kB/s in fourteen runs.
        ("far away", 0.05, Line { rate: 2_500_000, queue: 256 * 1024, lose_one_in: 1000, delay: Duration::from_millis(60) }),
    ] {
        let gateways = gateways().await;
        let tunnel = up(&gateways, Arc::new(NoWallet)).await;
        *gateways.state.line.lock().unwrap() = Some(line);
        const BYTES: usize = 4_000_000;
        let (took, wire) = upload(&gateways, &tunnel, BYTES).await;
        let rate = BYTES as f64 / took.as_secs_f64();
        let times = wire as f64 / BYTES as f64;
        println!("{name}: {:.0} kB/s of {:.0}, {times:.2} times its size", rate / 1e3, line.rate as f64 / 1e3);
        assert!(times < 1.6, "{name}: {times:.2} times its size went out");
        assert!(rate > line.rate as f64 * share, "{name}: {:.0} kB/s", rate / 1e3);
        tunnel.down().await;
    }
}

#[tokio::test]
async fn a_lost_question_to_the_resolver_costs_a_moment_and_not_the_stream() {
    let gateways = gateways().await;
    let tunnel = up(&gateways, Arc::new(NoWallet)).await;
    gateways.state.lose_questions.store(2, Ordering::SeqCst);
    let began = Instant::now();
    tunnel.open("echo.test", 7).await.unwrap();
    assert!(began.elapsed() < Duration::from_millis(2500), "{:?}", began.elapsed());
    assert_eq!(gateways.state.questions.load(Ordering::SeqCst), 3);
    tunnel.down().await;
}

#[tokio::test]
async fn a_hundred_streams_to_one_name_ask_once_and_a_missing_name_is_remembered() {
    let gateways = gateways().await;
    let tunnel = Arc::new(up(&gateways, Arc::new(NoWallet)).await);
    let mut opening = tokio::task::JoinSet::new();
    for _ in 0..100 {
        let tunnel = tunnel.clone();
        opening.spawn(async move { tunnel.open("Echo.test", 7).await.map(drop) });
    }
    while let Some(opened) = opening.join_next().await {
        // The stand-in takes one connection at a time and refuses the others.
        assert!(matches!(opened.unwrap(), Ok(()) | Err(OpenError::Refused)));
    }
    assert_eq!(gateways.state.questions.load(Ordering::SeqCst), 1);
    for _ in 0..3 {
        assert!(matches!(tunnel.open("missing.test", 7).await, Err(OpenError::NotFound)));
    }
    assert_eq!(gateways.state.questions.load(Ordering::SeqCst), 2);
}
