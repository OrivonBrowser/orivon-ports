//! The control line: JSON lines both ways. Here are the questions the program asks the page and the lines it writes;
//! `door.rs` reads them.

use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use serde_json::{json, Map, Value};
use tokio::sync::{mpsc, oneshot};

/// The longest line, either way.
pub const MAX_LINE: usize = 16 * 1024 * 1024;

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// No answer came.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offline(pub String);

#[derive(Clone, Debug)]
pub struct HttpCall {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub timeout: Duration,
}

#[derive(Clone, Debug)]
pub struct HttpReply {
    pub status: u16,
    pub date: Option<String>,
    pub retry_after: Option<String>,
    pub content_type: Option<String>,
    pub body: String,
}

#[derive(Default)]
struct Line {
    out: Option<mpsc::UnboundedSender<String>>,
    waiting: HashMap<u64, oneshot::Sender<Value>>,
    last_id: u64,
}

/// The page at the other end of the control line, whichever connection that is now.
pub struct Page {
    line: Mutex<Line>,
    /// How much longer than its own `timeoutMs` a question waits.
    grace: Duration,
    save_wait: Duration,
}

impl Page {
    pub fn new(grace: Duration, save_wait: Duration) -> Self {
        Self { line: Mutex::default(), grace, save_wait }
    }

    /// Takes a new connection's writer. The one before ends, and what it was asked is lost.
    pub fn attach(&self, out: mpsc::UnboundedSender<String>) {
        let mut line = lock(&self.line);
        line.out = Some(out);
        line.waiting.clear();
    }

    pub fn detach(&self) {
        let mut line = lock(&self.line);
        line.out = None;
        line.waiting.clear();
    }

    pub fn write(&self, value: &Value) {
        if let Some(out) = &lock(&self.line).out {
            let _ = out.send(value.to_string());
        }
    }

    pub fn log(&self, level: &str, text: impl AsRef<str>) {
        self.write(&json!({ "event": "log", "level": level, "text": text.as_ref() }));
    }

    /// A line of the page that answers one of the program's questions.
    pub fn answered(&self, answer: Value) {
        let Some(id) = answer.get("id").and_then(Value::as_u64) else { return };
        let waiting = lock(&self.line).waiting.remove(&id);
        if let Some(waiting) = waiting {
            let _ = waiting.send(answer);
        }
    }

    async fn ask(&self, mut question: Map<String, Value>, wait: Duration) -> Result<Value, Offline> {
        let (answer, asked) = oneshot::channel();
        let id = {
            let mut line = lock(&self.line);
            let Some(out) = line.out.clone() else { return Err(Offline("there is no page".into())) };
            line.last_id += 1;
            let id = line.last_id;
            line.waiting.insert(id, answer);
            question.insert("id".into(), id.into());
            let _ = out.send(Value::Object(question).to_string());
            id
        };
        // Removes the question when the caller gives up, too.
        let _forget = Forget { page: self, id };
        let answer = match tokio::time::timeout(wait, asked).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => return Err(Offline("the page went away".into())),
            Err(_) => return Err(Offline("the page did not answer".into())),
        };
        if answer.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(answer)
        } else {
            Err(Offline(answer.get("words").and_then(Value::as_str).unwrap_or("no answer").to_owned()))
        }
    }

    pub async fn http(&self, call: HttpCall) -> Result<HttpReply, Offline> {
        let headers: Map<String, Value> = call.headers.into_iter().map(|(name, value)| (name, value.into())).collect();
        let question = json!({
            "ask": "http", "method": call.method, "url": call.url, "headers": headers, "body": call.body,
            "timeoutMs": call.timeout.as_millis() as u64,
        });
        let Value::Object(question) = question else { return Err(Offline("not a question".into())) };
        let answer = self.ask(question, call.timeout + self.grace).await?;
        let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
        let header = |name: &str| text(answer.get("headers").and_then(|h| h.get(name)));
        let Some(status) = answer.get("status").and_then(Value::as_u64).and_then(|s| u16::try_from(s).ok()) else {
            return Err(Offline("the answer has no status".into()));
        };
        Ok(HttpReply {
            status,
            date: header("date"),
            retry_after: header("retry-after"),
            content_type: header("content-type"),
            body: text(answer.get("body")).unwrap_or_default(),
        })
    }

    pub async fn save(&self, state: String) -> Result<(), Offline> {
        let mut question = Map::new();
        question.insert("ask".into(), "save".into());
        question.insert("state".into(), state.into());
        self.ask(question, self.save_wait).await.map(drop)
    }
}

struct Forget<'a> {
    page: &'a Page,
    id: u64,
}

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        lock(&self.page.line).waiting.remove(&self.id);
    }
}
