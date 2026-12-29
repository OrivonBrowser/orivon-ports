//! The listener: reads the first line of each connection and hands it on, to the control line or to a stream.

use std::{net::SocketAddr, sync::Arc, time::Duration};

use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{mpsc, watch, Semaphore},
    task::AbortHandle,
};

use crate::{
    backend::Backend,
    control::{lock, Page, MAX_LINE},
    engine::{Engine, Timings},
    state::Keeper,
    stream,
};

const MAX_FIRST_LINE: usize = 4096;
/// Accepts that failed one after the other before the program gives up.
const MAX_ACCEPT_ERRORS: u32 = 100;

type Connection = BufReader<TcpStream>;

/// `127.0.0.1:1`, which in Orivon is an object in the page's memory. A native build takes `NYMVPND_LISTEN`.
pub fn address() -> Option<SocketAddr> {
    #[cfg(not(target_os = "wasi"))]
    if let Ok(address) = std::env::var("NYMVPND_LISTEN") {
        return address.parse().ok();
    }
    Some(SocketAddr::from(([127, 0, 0, 1], 1)))
}

struct Door {
    engine: Arc<Engine>,
    page: Arc<Page>,
    first_line_wait: Duration,
    /// One permit for each stream that is open or being opened.
    streams: Semaphore,
    linger: Duration,
    /// The number of the control connection that counts, and how to end it.
    control: std::sync::Mutex<(u64, Option<AbortHandle>)>,
    over: watch::Sender<bool>,
}

/// Serves the listener until the control line ends.
pub async fn run<F>(listener: TcpListener, timings: Timings, backend: F)
where
    F: FnOnce(Arc<Page>, Arc<Keeper>) -> Arc<dyn Backend>,
{
    let page = Arc::new(Page::new(timings.page_grace, timings.save_wait));
    let keeper = Arc::new(Keeper::new(page.clone()));
    let backend = backend(page.clone(), keeper.clone());
    let first_line_wait = timings.first_line;
    let (streams, linger) = (Semaphore::new(timings.max_streams), timings.stream_linger);
    let engine = Engine::new(backend, page.clone(), keeper, timings);
    let (over, mut ended) = watch::channel(false);
    let door = Arc::new(Door { engine: engine.clone(), page, first_line_wait, streams, linger, control: Default::default(), over });
    let mut errors = 0;
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((socket, _)) => {
                    errors = 0;
                    let door = door.clone();
                    tokio::spawn(async move { door.enter(socket).await });
                }
                Err(_) => {
                    errors += 1;
                    if errors >= MAX_ACCEPT_ERRORS {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            },
            _ = ended.changed() => break,
        }
    }
    engine.stop().await;
}

/// The next line with its end, `None` at the end of the connection or past `max` bytes.
async fn read_line(connection: &mut Connection, max: usize) -> Option<Vec<u8>> {
    let mut line = Vec::new();
    (&mut *connection).take(max as u64).read_until(b'\n', &mut line).await.ok()?;
    (line.pop() == Some(b'\n')).then_some(line)
}

impl Door {
    async fn enter(self: Arc<Self>, socket: TcpStream) {
        let _ = socket.set_nodelay(true);
        let mut connection = BufReader::with_capacity(MAX_FIRST_LINE, socket);
        let first = tokio::time::timeout(self.first_line_wait, read_line(&mut connection, MAX_FIRST_LINE)).await;
        let Ok(Some(line)) = first else { return };
        let Ok(first) = serde_json::from_slice::<Value>(&line) else { return };
        match first.get("kind").and_then(Value::as_str) {
            Some("control") => self.control(connection),
            Some("stream") => self.stream(connection, &first).await,
            _ => {}
        }
    }

    fn control(self: Arc<Self>, connection: Connection) {
        let mut current = lock(&self.control);
        if let Some(before) = current.1.take() {
            before.abort();
        }
        current.0 += 1;
        let number = current.0;
        let door = self.clone();
        current.1 = Some(tokio::spawn(async move { door.serve_control(connection, number).await }).abort_handle());
    }

    async fn serve_control(self: Arc<Self>, connection: Connection, number: u64) {
        // The BufReader keeps what it read past the first line.
        let (mut read, mut write) = tokio::io::split(connection);
        let (out, mut lines) = mpsc::unbounded_channel::<String>();
        self.page.attach(out);
        tokio::spawn(async move {
            while let Some(mut line) = lines.recv().await {
                line.push('\n');
                if write.write_all(line.as_bytes()).await.is_err() || write.flush().await.is_err() {
                    break;
                }
            }
            let _ = write.shutdown().await;
        });
        let mut read = BufReader::new(&mut read);
        let mut line = Vec::new();
        loop {
            line.clear();
            let got = (&mut read).take(MAX_LINE as u64).read_until(b'\n', &mut line).await;
            if got.is_err() || line.pop() != Some(b'\n') {
                break;
            }
            let Ok(message) = serde_json::from_slice::<Value>(&line) else { continue };
            if message.get("ask").is_some() {
                self.engine.clone().asked(message).await;
            } else {
                self.page.answered(message);
            }
        }
        if lock(&self.control).0 == number {
            self.page.detach();
            let _ = self.over.send(true);
        }
    }

    async fn stream(&self, mut connection: Connection, first: &Value) {
        let host = first.get("host").and_then(Value::as_str).filter(|host| !host.is_empty());
        let port = first.get("port").and_then(Value::as_u64).and_then(|port| u16::try_from(port).ok()).filter(|p| *p != 0);
        let (Some(host), Some(port)) = (host, port) else {
            refuse(&mut connection, "failed", "The request names no destination.").await;
            return;
        };
        let Ok(_open) = self.streams.try_acquire() else {
            refuse(&mut connection, "failed", "Too many connections are open.").await;
            return;
        };
        let opened = tokio::select! {
            opened = self.engine.clone().open(host, port) => opened,
            // Nobody waits for it any more: a dial that is not answered would keep its place for seconds.
            () = left(&mut connection) => return,
        };
        match opened {
            Ok((far, gone)) => {
                if connection.write_all(b"{\"ok\":true}\n").await.is_ok() {
                    stream::carry(connection, far, gone, self.linger).await;
                }
            }
            Err(fail) => refuse(&mut connection, fail.code, &fail.words).await,
        }
    }
}

/// Resolves once the client has gone. What it sends before the answer stays in the connection for the stream.
async fn left(connection: &mut Connection) {
    match connection.fill_buf().await {
        Ok(sent) if !sent.is_empty() => std::future::pending().await,
        _ => {}
    }
}

async fn refuse(connection: &mut Connection, code: &str, words: &str) {
    let mut line = json!({ "ok": false, "code": code, "words": words }).to_string();
    line.push('\n');
    let _ = connection.write_all(line.as_bytes()).await;
    let _ = connection.shutdown().await;
}
