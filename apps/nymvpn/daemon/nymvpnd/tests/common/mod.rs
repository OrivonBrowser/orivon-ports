//! The program over real TCP with a fake account and a fake way out behind its engine, and a page that speaks to it.

#![allow(dead_code)]

use std::{
    collections::VecDeque,
    io,
    net::SocketAddr,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};

use async_trait::async_trait;
use nymvpnd::{
    backend::*,
    control::{HttpCall, Page},
    door,
    engine::{Engine, Timings},
    state::Keeper,
};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, DuplexStream, ReadBuf},
    net::{tcp::OwnedReadHalf, tcp::OwnedWriteHalf, TcpListener, TcpStream},
    sync::Notify,
    task::JoinHandle,
};

pub const WAIT: Duration = Duration::from_secs(5);
pub const PASSPHRASE: &str = "zebra yield xenon walnut violin umbrella tulip stone rocket quartz pepper orange";
pub const CODE: &str = "Free-Month-1";
/// The words of the account the fake makes from a code.
pub const WORDS: &str = "nutmeg mustard marble lobster lantern kitten jigsaw igloo harbour giraffe falcon emerald";

/// What the fakes do and what they were asked.
#[derive(Default)]
pub struct World {
    pub subscribed: bool,
    pub tickets: u64,
    pub restock_fails: bool,
    /// Nym took the request for tickets at this time and has not given them.
    pub owed: Option<i64>,
    pub login_fails: Option<&'static str>,
    pub refresh_fails: Option<&'static str>,
    /// The account was made from a code.
    pub made: bool,
    /// The code is taken, and reading the account after it fails.
    pub unread: bool,
    pub logout_delay: Duration,
    pub register_delay: Duration,
    /// A kept registration reads as made long ago.
    pub old: bool,
    /// The number of the gateways of the last registration.
    pub last: u32,
    /// How fast each new tunnel is found to be, the last one for ever; nothing is not known.
    pub speeds: VecDeque<u64>,
    pub direct: Option<u64>,
    /// A tunnel that dies does because a gateway let go of the device.
    pub lets_go: bool,
    /// The gateways the next registration was asked to go to again.
    pub back: Option<(String, String)>,
    pub measured: u32,
    /// Streams to `hold` whose far end is still there.
    pub held: u32,
    pub register_fails: VecDeque<Fail>,
    /// One entry for each `up`: `Some` fails it.
    pub up_fails: VecDeque<Option<Fail>>,
    /// What every `up` meets, after `up_fails`: a network or gateways that stay as they are.
    pub up_always: Option<Fail>,
    /// When each registration was made.
    pub registered_at: Vec<tokio::time::Instant>,
    pub up_delay: Duration,
    pub logouts: u32,
    pub restocks: u32,
    pub registers: u32,
    pub avoided: Vec<Vec<String>>,
    /// The entry country of each `up`, and whether the registration was kept.
    pub ups: Vec<(String, bool)>,
    pub downs: u32,
    pub tunnels: Vec<Arc<Notify>>,
    /// Notified, a tunnel's exit took a payment and gave nothing.
    pub unpaid: Vec<Arc<Notify>>,
    /// Notified, a tunnel's exit credits what it is paid to another device.
    pub stray: Vec<Arc<Notify>>,
}

pub type Shared = Arc<Mutex<World>>;

struct FakeAccount {
    world: Shared,
    keeper: Arc<Keeper>,
    signed_in: Mutex<bool>,
}

#[async_trait]
impl Account for FakeAccount {
    async fn login(&self, passphrase: &str, made: bool) -> Result<(), Fail> {
        if let Some(code) = self.world.lock().unwrap().login_fails {
            return Err(Fail::new(code, "no"));
        }
        if passphrase != PASSPHRASE {
            return Err(Fail::new("bad-passphrase", "These are not the words of an account."));
        }
        *self.signed_in.lock().unwrap() = true;
        self.world.lock().unwrap().made = made;
        self.keeper.save_account(json!({ "who": "someone" })).await.map_err(|e| Fail::new("failed", e.0))
    }

    async fn redeem(&self, code: &str) -> Result<bool, Fail> {
        if code != CODE {
            return Err(Fail::new("bad-code", "Nym did not take this code."));
        }
        let made = !std::mem::replace(&mut *self.signed_in.lock().unwrap(), true);
        {
            let mut world = self.world.lock().unwrap();
            world.made |= made;
            world.subscribed = true;
        }
        if made {
            self.keeper.save_account(json!({ "who": "someone new" })).await.map_err(|e| Fail::new("failed", e.0))?;
        }
        Ok(made)
    }

    async fn words(&self) -> Option<String> {
        let made = self.world.lock().unwrap().made;
        (made && *self.signed_in.lock().unwrap()).then(|| WORDS.into())
    }

    async fn logout(&self) -> bool {
        let delay = {
            let mut world = self.world.lock().unwrap();
            world.logouts += 1;
            world.logout_delay
        };
        *self.signed_in.lock().unwrap() = false;
        tokio::time::sleep(delay).await;
        let _ = self.keeper.save_account(Value::Null).await;
        true
    }

    async fn refresh(&self) -> Result<(), Fail> {
        self.world.lock().unwrap().unread = false;
        let refresh_fails = self.world.lock().unwrap().refresh_fails;
        match refresh_fails {
            Some(code) => {
                if matches!(code, "unknown-account" | "inactive-account") {
                    *self.signed_in.lock().unwrap() = false;
                }
                Err(Fail::new(code, "no"))
            }
            None => Ok(()),
        }
    }

    async fn view(&self) -> AccountView {
        let signed_in = *self.signed_in.lock().unwrap();
        let world = self.world.lock().unwrap();
        AccountView {
            signed_in,
            id: signed_in.then(|| "n1abcdefghijklmnop".into()),
            made: signed_in && world.made,
            subscription: (!world.unread).then(|| Subscription { active: world.subscribed, until: Some("2027-01-22T00:00:00Z".into()), kind: Some("freepass".into()) }),
            usage: Some(Usage { used_gb: 1.5, limit_gb: 2000.0, resets_on: None }),
            tickets: Some(Tickets { entry: world.tickets, exit: world.tickets }),
        }
    }

    async fn tend(&self) -> Stock {
        let mut world = self.world.lock().unwrap();
        world.restocks += 1;
        let again = Some(Duration::from_millis(20));
        if world.tickets > 0 {
            return Stock { ready: true, ..Stock::default() };
        }
        if world.restock_fails {
            return Stock { again, trouble: Some(Fail::new("failed", "No tickets to be had.")), ..Stock::default() };
        }
        if world.owed.is_some() {
            return Stock { asked: world.owed, again, ..Stock::default() };
        }
        world.tickets = 50;
        Stock { ready: true, ..Stock::default() }
    }
}

struct FakeLink {
    world: Shared,
    page: Arc<Page>,
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

fn hop(country: &str, n: u32) -> Hop {
    Hop { country: country.into(), id: format!("gw{n}"), address: format!("192.0.2.{n}") }
}

#[async_trait]
impl Link for FakeLink {
    /// Asks the page, as the real directory does.
    async fn countries(&self) -> Result<Vec<Country>, Fail> {
        let call = HttpCall {
            method: "GET".into(),
            url: "https://example.invalid/directory".into(),
            headers: vec![("Accept".into(), "application/json".into())],
            body: None,
            timeout: Duration::from_millis(200),
        };
        let reply = self.page.http(call).await.map_err(|e| Fail::new("offline", e.0))?;
        assert_eq!(reply.status, 200);
        assert_eq!(reply.date.as_deref(), Some("today"));
        Ok(vec![Country { code: reply.body, entry: 2, exit: 1 }])
    }

    fn restore(&self, data: &Value) -> Option<Registration> {
        let country = |name: &str| data.get(name)?.as_str();
        let world = self.world.lock().unwrap();
        let (at, n) = (if world.old { 0 } else { now() }, world.last.max(1));
        let (entry, exit) = (hop(country("entry")?, n), hop(country("exit")?, n + 1));
        Some(Registration { data: data.clone(), entry, exit, at })
    }

    async fn register(&self, choice: &Choice, avoid: &[String]) -> Result<Registration, Fail> {
        let delay = self.world.lock().unwrap().register_delay;
        tokio::time::sleep(delay).await;
        let n = {
            let mut world = self.world.lock().unwrap();
            world.registers += 1;
            world.avoided.push(avoid.to_vec());
            if let Some(fail) = world.register_fails.pop_front() {
                return Err(fail);
            }
            world.tickets = world.tickets.saturating_sub(1);
            world.registered_at.push(tokio::time::Instant::now());
            if world.back.take().is_none() {
                world.last = world.registers * 10;
            }
            world.last
        };
        let entry = choice.entry.clone().unwrap_or_else(|| "CH".into());
        let exit = choice.exit.clone().unwrap_or_else(|| "DE".into());
        let data = json!({ "entry": entry, "exit": exit });
        let at = if self.world.lock().unwrap().old { 0 } else { now() };
        Ok(Registration { data, entry: hop(&entry, n), exit: hop(&exit, n + 1), at })
    }

    fn come_back(&self, entry: &str, exit: &str) {
        self.world.lock().unwrap().back = Some((entry.into(), exit.into()));
    }

    fn direct_speed(&self) -> Option<u64> {
        self.world.lock().unwrap().direct
    }

    async fn up(&self, registration: &Registration, kept: bool) -> Result<Arc<dyn Tunnel>, Fail> {
        let delay = self.world.lock().unwrap().up_delay;
        tokio::time::sleep(delay).await;
        let mut world = self.world.lock().unwrap();
        world.ups.push((registration.entry.country.clone(), kept));
        if let Some(Some(fail)) = world.up_fails.pop_front() {
            return Err(fail);
        }
        if let Some(fail) = &world.up_always {
            return Err(fail.clone());
        }
        let dead = Arc::new(Notify::new());
        world.tunnels.push(dead.clone());
        let unpaid = Arc::new(Notify::new());
        world.unpaid.push(unpaid.clone());
        let stray = Arc::new(Notify::new());
        world.stray.push(stray.clone());
        Ok(Arc::new(FakeTunnel { world: self.world.clone(), dead, unpaid, stray, gateway: registration.exit.id.clone() }))
    }
}

struct FakeTunnel {
    world: Shared,
    dead: Arc<Notify>,
    unpaid: Arc<Notify>,
    stray: Arc<Notify>,
    gateway: String,
}

#[async_trait]
impl Tunnel for FakeTunnel {
    /// `echo` sends back what it gets and says `bye` at the end of it; other names are refused in their own ways.
    async fn open(&self, host: &str, _port: u16) -> Result<Box<dyn Bytes>, Fail> {
        match host {
            "missing" => Err(Fail::new("notFound", "No such name.")),
            "never" => std::future::pending().await,
            "refused" => Err(Fail::new("reset", "Refused.")),
            "silent" => Err(Fail::new("timeout", "No answer.")),
            "broken" => Err(Fail::new("failed", "Something else.")),
            // Never says anything and never ends: the far end goes only when the program lets go of it.
            "hold" => {
                let (near, far) = tokio::io::duplex(1 << 10);
                self.world.lock().unwrap().held += 1;
                Ok(Box::new(Held { near, _far: far, world: self.world.clone() }))
            }
            _ => {
                let (near, mut far) = tokio::io::duplex(1 << 16);
                tokio::spawn(async move {
                    let mut buffer = vec![0; 1 << 16];
                    loop {
                        match far.read(&mut buffer).await {
                            Ok(0) => break,
                            Ok(n) => {
                                if far.write_all(&buffer[..n]).await.is_err() {
                                    return;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    let _ = far.write_all(b"bye").await;
                    let _ = far.shutdown().await;
                });
                Ok(Box::new(near))
            }
        }
    }

    async fn speed(&self) -> Option<u64> {
        let mut world = self.world.lock().unwrap();
        world.measured += 1;
        if world.speeds.len() > 1 { world.speeds.pop_front() } else { world.speeds.front().copied() }
    }

    fn traffic(&self) -> (u64, u64) {
        (2000, 1000)
    }

    async fn dead(&self) -> Death {
        tokio::select! {
            _ = self.dead.notified() => if self.world.lock().unwrap().lets_go { Death::LetGo } else { Death::Silent },
            _ = self.unpaid.notified() => Death::Unpaid(self.gateway.clone()),
        }
    }

    async fn stray(&self) -> String {
        self.stray.notified().await;
        self.gateway.clone()
    }

    async fn down(&self) {
        self.world.lock().unwrap().downs += 1;
    }
}

/// A far end that stays as long as the program holds the near one.
struct Held {
    near: DuplexStream,
    _far: DuplexStream,
    world: Shared,
}

impl Drop for Held {
    fn drop(&mut self) {
        self.world.lock().unwrap().held -= 1;
    }
}

impl AsyncRead for Held {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.near).poll_read(cx, buf)
    }
}

impl AsyncWrite for Held {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.near).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.near).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.near).poll_shutdown(cx)
    }
}

struct FakeBackend {
    world: Shared,
    page: Arc<Page>,
    keeper: Arc<Keeper>,
    link: Option<Arc<dyn Link>>,
}

impl Backend for FakeBackend {
    fn open(&self, account: Option<Value>) -> (Arc<dyn Account>, Arc<dyn Link>) {
        (
            Arc::new(FakeAccount { world: self.world.clone(), keeper: self.keeper.clone(), signed_in: Mutex::new(account.is_some()) }),
            self.link.clone().unwrap_or_else(|| Arc::new(FakeLink { world: self.world.clone(), page: self.page.clone() })),
        )
    }
}

/// The engine with the real timings and no socket, so that a test can run on a paused clock.
pub struct Sim {
    pub engine: Arc<Engine>,
    pub world: Shared,
    /// What the program wrote to its page.
    pub lines: Arc<Mutex<Vec<Value>>>,
    next: u64,
}

impl Sim {
    pub async fn signed_in() -> Sim {
        let timings = Timings::default();
        let world: Shared = Arc::new(Mutex::new(World { subscribed: true, tickets: 50, ..World::default() }));
        let page = Arc::new(Page::new(timings.page_grace, timings.save_wait));
        let keeper = Arc::new(Keeper::new(page.clone()));
        let backend = Arc::new(FakeBackend { world: world.clone(), page: page.clone(), keeper: keeper.clone(), link: None });
        let (out, mut written) = tokio::sync::mpsc::unbounded_channel::<String>();
        page.attach(out);
        let lines: Arc<Mutex<Vec<Value>>> = Arc::default();
        let (kept, answering) = (lines.clone(), page.clone());
        tokio::spawn(async move {
            while let Some(line) = written.recv().await {
                let value: Value = serde_json::from_str(&line).unwrap();
                if value["ask"] == "save" {
                    answering.answered(json!({ "id": value["id"], "ok": true }));
                }
                kept.lock().unwrap().push(value);
            }
        });
        let engine = Engine::new(backend, page, keeper, timings);
        let mut sim = Sim { engine, world, lines, next: 0 };
        let state = json!({ "version": 1, "account": { "who": "someone" } }).to_string();
        sim.ask("init", json!({ "state": state })).await;
        sim
    }

    pub async fn ask(&mut self, question: &str, mut fields: Value) -> Value {
        self.next += 1;
        fields["ask"] = question.into();
        fields["id"] = self.next.into();
        self.engine.clone().asked(fields).await;
        loop {
            let found = self.lines.lock().unwrap().iter().find(|l| l.get("ask").is_none() && l["id"] == self.next).cloned();
            if let Some(answer) = found {
                return answer;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// A browser that goes on asking for a stream, one every ten seconds. The last one's refusal.
    pub async fn browse(&self, how_long: Duration) -> Option<Fail> {
        let began = tokio::time::Instant::now();
        let mut refused = None;
        while began.elapsed() < how_long {
            refused = self.engine.clone().open("echo", 443).await.err();
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
        refused
    }

    pub fn problem(&self) -> Value {
        let lines = self.lines.lock().unwrap();
        lines.iter().rev().find(|l| l["event"] == "status").map(|s| s["problem"].clone()).unwrap_or_default()
    }

    pub fn registers(&self) -> u32 {
        self.world.lock().unwrap().registers
    }
}

pub fn timings() -> Timings {
    let ms = Duration::from_millis;
    Timings {
        first_line: ms(300),
        page_grace: ms(100),
        save_wait: ms(500),
        stream_wait: ms(1500),
        attempts: 3,
        between_attempts: ms(10),
        per_window: 6,
        budget_window: Duration::from_secs(60),
        connect_extra: 2,
        failed_wait: ms(400),
        failed_max: ms(1600),
        offline_wait: ms(100),
        short_life: ms(200),
        tick: ms(50),
        restock_every: Duration::from_secs(60),
        stock_patience: ms(200),
        refresh_every: Duration::from_secs(60),
        stream_linger: ms(300),
        max_streams: 512,
        kept_again: ms(10),
        renew_after: Duration::from_secs(24 * 3600),
        renew_idle: ms(300),
        renew_again: Duration::from_secs(60),
    }
}

pub struct Program {
    pub address: SocketAddr,
    pub world: Shared,
    pub task: JoinHandle<()>,
}

pub async fn program_with(timings: Timings) -> Program {
    program_over(timings, None).await
}

/// With another way out than the fake one.
pub async fn program_over(timings: Timings, link: Option<Arc<dyn Link>>) -> Program {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let world: Shared = Arc::new(Mutex::new(World { subscribed: true, tickets: 50, ..World::default() }));
    let shared = world.clone();
    let task = tokio::spawn(door::run(listener, timings, move |page, keeper| {
        Arc::new(FakeBackend { world: shared, page, keeper, link })
    }));
    Program { address, world, task }
}

pub async fn program() -> Program {
    program_with(timings()).await
}

/// The page: it answers `http` and `save` and keeps every line it got.
pub struct Control {
    read: BufReader<OwnedReadHalf>,
    write: OwnedWriteHalf,
    next: u64,
    pub lines: Vec<Value>,
    pub saved: Option<String>,
    pub answers_http: bool,
}

impl Control {
    pub async fn open(program: &Program) -> Self {
        let (read, mut write) = TcpStream::connect(program.address).await.unwrap().into_split();
        write.write_all(b"{\"kind\":\"control\"}\n").await.unwrap();
        Self { read: BufReader::new(read), write, next: 0, lines: Vec::new(), saved: None, answers_http: true }
    }

    pub async fn send(&mut self, value: Value) {
        self.write.write_all(format!("{value}\n").as_bytes()).await.unwrap();
    }

    /// The next line, `None` at the end. Questions of the program are answered on the way.
    pub async fn line(&mut self) -> Option<Value> {
        tokio::time::timeout(WAIT, self.next_line()).await.expect("a line in time")
    }

    /// Answers the program until it ends.
    pub async fn serve(mut self) {
        while self.next_line().await.is_some() {
            self.lines.clear();
        }
    }

    async fn next_line(&mut self) -> Option<Value> {
        let mut text = String::new();
        if self.read.read_line(&mut text).await.unwrap_or(0) == 0 {
            return None;
        }
        let value: Value = serde_json::from_str(&text).unwrap();
        self.lines.push(value.clone());
        match value["ask"].as_str() {
            Some("save") => {
                self.saved = value["state"].as_str().map(str::to_owned);
                self.send(json!({ "id": value["id"], "ok": true })).await;
            }
            Some("http") if self.answers_http => {
                let headers = json!({ "date": "today" });
                self.send(json!({ "id": value["id"], "ok": true, "status": 200, "headers": headers, "body": "CH" })).await;
            }
            _ => {}
        }
        Some(value)
    }

    pub async fn start(&mut self, question: &str, mut fields: Value) -> u64 {
        self.next += 1;
        fields["ask"] = question.into();
        fields["id"] = self.next.into();
        self.send(fields).await;
        self.next
    }

    pub async fn answer(&mut self, id: u64) -> Value {
        loop {
            let line = self.line().await.expect("the program answers");
            if line.get("ask").is_none() && line["id"] == id {
                return line;
            }
        }
    }

    pub async fn ask(&mut self, question: &str, fields: Value) -> Value {
        let id = self.start(question, fields).await;
        self.answer(id).await
    }

    /// Reads until a status event passes `test`.
    pub async fn status(&mut self, test: impl Fn(&Value) -> bool) -> Value {
        loop {
            let line = self.line().await.expect("the program goes on");
            if line["event"] == "status" && test(&line) {
                return line;
            }
        }
    }

    pub async fn phase(&mut self, phase: &str) -> Value {
        self.status(|s| s["phase"] == phase).await
    }

    /// The last status event read so far.
    pub fn last_status(&self) -> &Value {
        self.lines.iter().rev().find(|l| l["event"] == "status").expect("a status")
    }

    pub fn phases(&self) -> Vec<&str> {
        self.lines.iter().filter(|l| l["event"] == "status").filter_map(|l| l["phase"].as_str()).collect()
    }
}

/// A page on a program that is signed in and idle.
pub async fn signed_in(program: &Program) -> Control {
    let mut control = Control::open(program).await;
    let state = json!({ "version": 1, "account": { "who": "someone" }, "link": null }).to_string();
    let answer = control.ask("init", json!({ "state": state })).await;
    assert_eq!(answer["signedIn"], true);
    control.phase("idle").await;
    control
}

/// Asks for a stream and reads the program's one line.
pub async fn stream(address: SocketAddr, host: &str) -> (BufReader<TcpStream>, Value) {
    let mut connection = BufReader::new(TcpStream::connect(address).await.unwrap());
    let first = json!({ "kind": "stream", "host": host, "port": 443, "isolation": "a" });
    connection.write_all(format!("{first}\n").as_bytes()).await.unwrap();
    let mut text = String::new();
    tokio::time::timeout(WAIT, connection.read_line(&mut text)).await.expect("an answer in time").unwrap();
    (connection, serde_json::from_str(&text).unwrap())
}

pub async fn echoes(connection: &mut BufReader<TcpStream>, bytes: &[u8]) {
    connection.write_all(bytes).await.unwrap();
    let mut back = vec![0; bytes.len()];
    tokio::time::timeout(WAIT, connection.read_exact(&mut back)).await.expect("an echo in time").unwrap();
    assert_eq!(back, bytes);
}

/// The connection ends, after whatever was still on the way.
pub async fn ends(connection: &mut BufReader<TcpStream>) {
    let mut rest = Vec::new();
    let _ = tokio::time::timeout(WAIT, connection.read_to_end(&mut rest)).await.expect("the end in time");
}
