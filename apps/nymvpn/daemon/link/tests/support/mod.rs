//! Both gateways in one process. Entry: a UDP socket and a WireGuard peer that unwraps the inner IPv4/UDP frame.
//! Exit: a second WireGuard peer behind it. Each hop has a userspace network stack on 10.1.0.1, as real gateways do,
//! with the metadata endpoint; the exit's also echoes (port 7) and answers DNS.
#![allow(dead_code)]

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use boringtun::noise::{Tunn, TunnResult};
use boringtun::x25519::{PublicKey, StaticSecret};
use futures::channel::mpsc;
use futures::StreamExt;
use hickory_proto::op::{Message, MessageType, OpCode, ResponseCode};
use hickory_proto::rr::{rdata::A, RData, Record};
use nym_credentials_interface::{BandwidthCredential, TicketType};
use nym_crypto::asymmetric::{ed25519, x25519};
use nym_smol_core::{ChannelDevice, Stack, StackConfig};
use nym_wireguard_private_metadata_shared::interface::{RequestData, ResponseData};
use nym_wireguard_private_metadata_shared::{Construct, Extract, Request, Response};
use nymvpn_link::register::{Bytes32, Hop, Registration};
use nymvpn_link::{NoTicket, Tickets};
use smoltcp::phy::ChecksumCapabilities;
use smoltcp::wire::{IpProtocol, Ipv4Packet, Ipv4Repr, UdpPacket, UdpRepr};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const GATEWAY: Ipv4Addr = Ipv4Addr::new(10, 1, 0, 1);
const METADATA_PORT: u16 = 51830;
const EXIT: &str = "192.0.2.9:51822";

/// What the test sets and reads.
pub struct State {
    /// Set, the gateways receive nothing more.
    pub silent: AtomicBool,
    /// Set, only the exit receives and sends nothing more.
    pub exit_silent: AtomicBool,
    /// Set, a payment is taken and nothing is added.
    pub keeps_nothing: AtomicBool,
    /// Asked what is left, the exit says nothing and leaves the question open. It still takes payments.
    pub accounts_mute: AtomicBool,
    /// The exit hangs up on every payment.
    pub loses_payments: AtomicBool,
    /// Bytes each hop says are left.
    pub entry_left: AtomicI64,
    pub exit_left: AtomicI64,
    pub entry_paid: AtomicUsize,
    pub exit_paid: AtomicUsize,
    /// Every packet through the exit, its headers included, comes off this; at nothing left the exit forgets the device.
    pub allowance: AtomicI64,
    /// Whether `allowance` is what `exit_left` says and what a payment adds to, or they are of another device's account.
    pub own_account: AtomicBool,
    /// What the client sends goes over a line like this; `None` is a perfect one.
    pub line: Mutex<Option<Line>>,
    /// Bytes the client put on the wire, lost ones included.
    pub sent: AtomicUsize,
    /// So many questions to the resolver are lost first.
    pub lose_questions: AtomicUsize,
    pub questions: AtomicUsize,
}

impl State {
    fn used(&self, bytes: usize) {
        let bytes = i64::try_from(bytes).unwrap();
        if self.allowance.fetch_sub(bytes, Ordering::SeqCst) <= bytes {
            self.exit_silent.store(true, Ordering::SeqCst);
        }
        if self.own_account.load(Ordering::SeqCst) {
            self.exit_left.fetch_sub(bytes, Ordering::SeqCst);
        }
    }
}

/// A home's way out: so many bytes a second, a queue that drops what does not fit, and loss on top.
#[derive(Clone, Copy)]
pub struct Line {
    pub rate: usize,
    pub queue: usize,
    /// One datagram of so many is lost.
    pub lose_one_in: usize,
    pub delay: std::time::Duration,
}

type Arrived = (Vec<u8>, SocketAddr);

/// What the socket receives, as it comes off the line.
async fn over_the_line(socket: Arc<tokio::net::UdpSocket>, state: Arc<State>, out: mpsc::UnboundedSender<Arrived>) {
    let (queue, mut queued) = mpsc::unbounded::<(tokio::time::Instant, Arrived)>();
    tokio::spawn(async move {
        while let Some((at, arrived)) = queued.next().await {
            tokio::time::sleep_until(at).await;
            let _ = out.unbounded_send(arrived);
        }
    });
    let mut buf = vec![0u8; 65535];
    let mut free_at = tokio::time::Instant::now();
    // A fixed sequence, so that a run repeats.
    let mut dice: u64 = 0x9e37_79b9_7f4a_7c15;
    while let Ok((n, from)) = socket.recv_from(&mut buf).await {
        state.sent.fetch_add(n, Ordering::SeqCst);
        let now = tokio::time::Instant::now();
        let line = *state.line.lock().unwrap();
        let mut at = now;
        if let Some(line) = line {
            free_at = free_at.max(now);
            let waiting = (free_at - now).as_secs_f64() * line.rate as f64;
            dice ^= dice << 13;
            dice ^= dice >> 7;
            dice ^= dice << 17;
            if waiting + n as f64 > line.queue as f64 || dice % line.lose_one_in as u64 == 0 {
                continue;
            }
            free_at += std::time::Duration::from_secs_f64(n as f64 / line.rate as f64);
            at = free_at + line.delay;
        }
        let _ = queue.unbounded_send((at, (buf[..n].to_vec(), from)));
    }
}

pub struct Gateways {
    pub state: Arc<State>,
    pub address: SocketAddr,
}

/// Hands out a credential for every request and remembers who asked.
#[derive(Default)]
pub struct Wallet {
    pub spent: Mutex<Vec<(TicketType, ed25519::PublicKey)>>,
}

#[async_trait]
impl Tickets for Wallet {
    async fn ticket(&self, kind: TicketType, gateway: ed25519::PublicKey) -> Result<BandwidthCredential, NoTicket> {
        self.spent.lock().unwrap().push((kind, gateway));
        Ok(BandwidthCredential::UpgradeModeJWT { token: "test".into() })
    }
}

pub fn identity(seed: u8) -> ed25519::PublicKey {
    ed25519::PublicKey::from(&ed25519::PrivateKey::from_bytes(&[seed; 32]).unwrap())
}

fn wg_public(seed: u8) -> Bytes32 {
    Bytes32(x25519::PublicKey::from(&x25519::PrivateKey::from_bytes(&[seed; 32]).unwrap()).to_bytes())
}

impl Gateways {
    /// The registration a client would have kept from registering with these gateways.
    pub fn registration(&self) -> Registration {
        let hop = |id: u8, client: u8, gateway: u8, endpoint: SocketAddr, ip: [u8; 4]| Hop {
            id: identity(id).to_base58_string(),
            country: None,
            private_key: Bytes32([client; 32]),
            gateway_key: wg_public(gateway),
            psk: Bytes32([7; 32]),
            endpoint,
            ipv4: ip.into(),
            ipv6: std::net::Ipv6Addr::UNSPECIFIED,
            metadata_port: METADATA_PORT,
        };
        Registration {
            entry: hop(11, 1, 2, self.address, [10, 1, 0, 3]),
            exit: hop(12, 3, 4, EXIT.parse().unwrap(), [10, 1, 0, 2]),
            at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs(),
        }
    }
}

fn tunn(own: u8, peer: u8, index: u32) -> Tunn {
    Tunn::new(StaticSecret::from([own; 32]), PublicKey::from(&StaticSecret::from([peer; 32])), Some([7; 32]), None, index, None)
}

/// The inner packets of a datagram, and what goes back on the wire.
fn open(t: &mut Tunn, b: &mut [u8], d: &[u8]) -> (Vec<Vec<u8>>, Vec<Vec<u8>>) {
    let (mut inner, mut net) = (vec![], vec![]);
    let mut more = match t.decapsulate(None, d, b) {
        TunnResult::WriteToTunnelV4(p, _) => {
            inner.push(p.to_vec());
            false
        }
        TunnResult::WriteToNetwork(p) => {
            net.push(p.to_vec());
            true
        }
        _ => false,
    };
    while more {
        more = match t.decapsulate(None, &[], b) {
            TunnResult::WriteToNetwork(p) => {
                net.push(p.to_vec());
                true
            }
            _ => false,
        };
    }
    (inner, net)
}

fn seal(t: &mut Tunn, b: &mut [u8], p: &[u8]) -> Option<Vec<u8>> {
    match t.encapsulate(p, b) {
        TunnResult::WriteToNetwork(p) => Some(p.to_vec()),
        _ => None,
    }
}

fn frame(src: SocketAddrV4, dst: SocketAddrV4, payload: &[u8]) -> Vec<u8> {
    let udp = UdpRepr { src_port: src.port(), dst_port: dst.port() };
    let ip = Ipv4Repr {
        src_addr: *src.ip(),
        dst_addr: *dst.ip(),
        next_header: IpProtocol::Udp,
        payload_len: 8 + payload.len(),
        hop_limit: 64,
    };
    let mut buf = vec![0; ip.buffer_len() + ip.payload_len];
    let mut packet = Ipv4Packet::new_unchecked(&mut buf);
    ip.emit(&mut packet, &ChecksumCapabilities::default());
    udp.emit(
        &mut UdpPacket::new_unchecked(packet.payload_mut()),
        &(*src.ip()).into(),
        &(*dst.ip()).into(),
        payload.len(),
        |b| b.copy_from_slice(payload),
        &ChecksumCapabilities::default(),
    );
    buf
}

type Packets = mpsc::UnboundedSender<Vec<u8>>;

/// A stack on the gateway address, fed with the first end and emitting on the second.
fn stack() -> (Stack, Packets, mpsc::UnboundedReceiver<Vec<u8>>) {
    let (in_tx, in_rx) = mpsc::unbounded();
    let (out_tx, out_rx) = mpsc::unbounded();
    let stack = Stack::new(ChannelDevice::new(in_rx, out_tx, Some(1340)), StackConfig::new(GATEWAY));
    (stack, in_tx, out_rx)
}

async fn serve_metadata(stack: &Stack, state: Arc<State>, exit: bool) {
    let mut listener = stack.net().tcp_bind((GATEWAY, METADATA_PORT).into()).await.unwrap();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer_metadata(stream, state.clone(), exit));
        }
    });
}

async fn answer_metadata(mut stream: nym_smol_core::TcpStream, state: Arc<State>, exit: bool) {
    let mut got = Vec::new();
    let mut chunk = [0; 4096];
    let body = loop {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        got.extend_from_slice(&chunk[..n]);
        let Some(head) = got.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
        let length: usize = String::from_utf8_lossy(&got[..head])
            .lines()
            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
            .unwrap_or(0);
        if got.len() >= head + 4 + length {
            break got[head + 4..head + 4 + length].to_vec();
        }
    };
    let request: Request = serde_json::from_slice(&body).unwrap();
    let (data, version) = request.extract().unwrap();
    let (left, paid) = if exit { (&state.exit_left, &state.exit_paid) } else { (&state.entry_left, &state.entry_paid) };
    let data = match data {
        RequestData::AvailableBandwidth if exit && state.accounts_mute.load(Ordering::SeqCst) => {
            return std::future::pending().await;
        }
        RequestData::AvailableBandwidth => {
            ResponseData::AvailableBandwidth { amount: left.load(Ordering::SeqCst), upgrade_mode: false }
        }
        RequestData::TopUpBandwidth { .. } if exit && state.loses_payments.load(Ordering::SeqCst) => return,
        RequestData::TopUpBandwidth { .. } => {
            paid.fetch_add(1, Ordering::SeqCst);
            let added = if state.keeps_nothing.load(Ordering::SeqCst) { 0 } else { 500 << 20 };
            let now = left.fetch_add(added, Ordering::SeqCst) + added;
            if exit && state.own_account.load(Ordering::SeqCst) {
                state.allowance.fetch_add(added, Ordering::SeqCst);
            }
            ResponseData::TopUpBandwidth { available_bandwidth: now, upgrade_mode: false }
        }
        _ => return,
    };
    let answer = serde_json::to_vec(&Response::construct(data, version).unwrap()).unwrap();
    let head = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n", answer.len());
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(&answer).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

/// `echo.test` is the gateway itself; `empty.test` has no address; every other name does not exist.
async fn serve_dns(stack: &Stack, state: Arc<State>) {
    let socket = stack.udp_socket_on(53).await.unwrap();
    tokio::spawn(async move {
        let mut buf = [0; 1500];
        while let Ok((n, from)) = socket.recv_from(&mut buf).await {
            state.questions.fetch_add(1, Ordering::SeqCst);
            if state.lose_questions.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| left.checked_sub(1)).is_ok() {
                continue;
            }
            let Ok(query) = Message::from_vec(&buf[..n]) else { continue };
            let Some(question) = query.queries.first().cloned() else { continue };
            let mut reply = Message::new(query.metadata.id, MessageType::Response, OpCode::Query);
            reply.add_query(question.clone());
            match question.name().to_utf8().trim_end_matches('.') {
                "echo.test" => {
                    reply.add_answer(Record::from_rdata(question.name().clone(), 60, RData::A(A(GATEWAY))));
                }
                "empty.test" => {}
                _ => reply.metadata.response_code = ResponseCode::NXDomain,
            }
            let _ = socket.send_to(&reply.to_vec().unwrap(), from).await;
        }
    });
}

pub async fn gateways() -> Gateways {
    let state = Arc::new(State {
        silent: AtomicBool::new(false),
        exit_silent: AtomicBool::new(false),
        keeps_nothing: AtomicBool::new(false),
        accounts_mute: AtomicBool::new(false),
        loses_payments: AtomicBool::new(false),
        entry_left: AtomicI64::new(10 << 30),
        exit_left: AtomicI64::new(10 << 30),
        entry_paid: AtomicUsize::new(0),
        exit_paid: AtomicUsize::new(0),
        allowance: AtomicI64::new(i64::MAX),
        own_account: AtomicBool::new(false),
        line: Mutex::new(None),
        sent: AtomicUsize::new(0),
        lose_questions: AtomicUsize::new(0),
        questions: AtomicUsize::new(0),
    });
    let socket = Arc::new(tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let address = socket.local_addr().unwrap();
    let (arrived_in, mut arrived) = mpsc::unbounded();
    tokio::spawn(over_the_line(socket.clone(), state.clone(), arrived_in));

    let (entry_stack, entry_in, mut entry_out) = stack();
    let (exit_stack, exit_in, mut exit_out) = stack();
    serve_metadata(&entry_stack, state.clone(), false).await;
    serve_metadata(&exit_stack, state.clone(), true).await;
    serve_dns(&exit_stack, state.clone()).await;
    let mut sink = exit_stack.net().tcp_bind((GATEWAY, 9).into()).await.unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = sink.accept().await {
            // Says how much it got once the client has ended.
            tokio::spawn(async move {
                let mut b = [0; 16384];
                let mut got = 0u64;
                while let Ok(n @ 1..) = stream.read(&mut b).await {
                    got += n as u64;
                }
                let _ = stream.write_all(&got.to_be_bytes()).await;
                let _ = stream.shutdown().await;
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            });
        }
    });
    let mut echo = exit_stack.net().tcp_bind((GATEWAY, 7).into()).await.unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = echo.accept().await {
            tokio::spawn(async move {
                let mut b = [0; 4096];
                while let Ok(n @ 1..) = stream.read(&mut b).await {
                    if stream.write_all(&b[..n]).await.is_err() {
                        return;
                    }
                }
                // Says goodbye after the client has: a test of half-close reads this.
                let _ = stream.write_all(b"bye").await;
                let _ = stream.shutdown().await;
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            });
        }
    });

    let shared = state.clone();
    tokio::spawn(async move {
        // Kept alive as long as the gateways are.
        let _stacks = (&entry_stack, &exit_stack);
        let (mut entry, mut exit) = (tunn(2, 1, 5), tunn(4, 3, 6));
        let mut b = vec![0u8; 65535];
        let exit_address: SocketAddrV4 = EXIT.parse().unwrap();
        let mut client: Option<SocketAddrV4> = None;
        let mut from: Option<SocketAddr> = None;
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
        loop {
            let (mut wire, mut exit_wire) = (vec![], vec![]);
            tokio::select! {
                Some((datagram, a)) = arrived.next() => {
                    if shared.silent.load(Ordering::SeqCst) {
                        continue;
                    }
                    if from != Some(a) {
                        from = Some(a);
                        entry = tunn(2, 1, 5);
                        exit = tunn(4, 3, 6);
                    }
                    // The entry counts what it is sent and what it sends, and never strikes the device off.
                    shared.entry_left.fetch_sub(datagram.len() as i64, Ordering::SeqCst);
                    let (frames, net) = open(&mut entry, &mut b, &datagram);
                    wire.extend(net);
                    for f in frames {
                        let Ok(ip) = Ipv4Packet::new_checked(&f[..]) else { continue };
                        let to_exit = ip.next_header() == IpProtocol::Udp && ip.dst_addr() == *exit_address.ip();
                        if !to_exit {
                            let _ = entry_in.unbounded_send(f);
                            continue;
                        }
                        let Ok(udp) = UdpPacket::new_checked(ip.payload()) else { continue };
                        client = Some(SocketAddrV4::new(ip.src_addr(), udp.src_port()));
                        if shared.exit_silent.load(Ordering::SeqCst) {
                            continue;
                        }
                        let (app, net) = open(&mut exit, &mut b, udp.payload());
                        exit_wire.extend(net);
                        for p in app {
                            shared.used(p.len());
                            let _ = exit_in.unbounded_send(p);
                        }
                    }
                }
                Some(p) = entry_out.next() => wire.extend(seal(&mut entry, &mut b, &p)),
                Some(p) = exit_out.next() => {
                    shared.used(p.len());
                    exit_wire.extend(seal(&mut exit, &mut b, &p));
                }
                _ = tick.tick() => {
                    if let TunnResult::WriteToNetwork(p) = entry.update_timers(&mut b) { wire.push(p.to_vec()) }
                    if let TunnResult::WriteToNetwork(p) = exit.update_timers(&mut b) { exit_wire.push(p.to_vec()) }
                }
            }
            if let Some(client) = client.filter(|_| !shared.exit_silent.load(Ordering::SeqCst)) {
                for p in exit_wire {
                    wire.extend(seal(&mut entry, &mut b, &frame(exit_address, client, &p)));
                }
            }
            if let Some(a) = from {
                if !shared.silent.load(Ordering::SeqCst) {
                    for p in wire {
                        shared.entry_left.fetch_sub(p.len() as i64, Ordering::SeqCst);
                        let _ = socket.send_to(&p, a).await;
                    }
                }
            }
        }
    });
    Gateways { state, address }
}
