//! Names looked up through the tunnel. A lost datagram is repeated, to another resolver each time; what is found is kept as
//! long as its record says; and streams to one name that open together share one lookup.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use hickory_proto::op::{Message, MessageType, OpCode, Query, ResponseCode};
use hickory_proto::rr::{Name, RData, RecordType};
use nym_smol_core::Stack;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::{sleep_until, timeout, Instant};

const fn resolver(a: u8, b: u8, c: u8, d: u8) -> SocketAddr {
    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(a, b, c, d)), 53)
}

/// Cloudflare's two, and Quad9 for an exit that cannot reach them.
pub(crate) const PUBLIC: [SocketAddr; 3] = [resolver(1, 1, 1, 1), resolver(1, 0, 0, 1), resolver(9, 9, 9, 9)];

/// When the question is sent, after the start; to the next resolver each time.
const SENDS: [Duration; 7] = [
    Duration::ZERO,
    Duration::from_millis(500),
    Duration::from_millis(1200),
    Duration::from_millis(2200),
    Duration::from_millis(3500),
    Duration::from_millis(5500),
    Duration::from_millis(8000),
];
const GIVE_UP: Duration = Duration::from_secs(11);
/// How long an answer is kept, whatever its record says.
const KEPT: (Duration, Duration) = (Duration::from_secs(30), Duration::from_secs(600));
const MISSING_KEPT: Duration = Duration::from_secs(15);
const MOST_KEPT: usize = 1000;

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub(crate) enum LookupError {
    #[error("there is no such name")]
    NotFound,
    #[error("no resolver answered in time")]
    Timeout,
    #[error("the name could not be looked up")]
    Failed,
}

/// What a name led to, and until when that stands.
type Kept = Option<(Instant, Result<Vec<Ipv4Addr>, LookupError>)>;

pub(crate) struct Names {
    resolvers: Vec<SocketAddr>,
    kept: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Kept>>>>,
}

enum Reply {
    Found(Vec<Ipv4Addr>, Duration),
    NotFound,
    /// Too long for a datagram.
    Cut,
    Failed,
}

fn question(id: u16, name: &Name) -> Option<Vec<u8>> {
    let mut message = Message::new(id, MessageType::Query, OpCode::Query);
    message.metadata.recursion_desired = true;
    message.add_query(Query::query(name.clone(), RecordType::A));
    message.to_vec().ok()
}

/// The answer in `datagram` to the question `id` about `name`, or `None` when it is none.
fn reply(datagram: &[u8], id: u16, name: &Name) -> Option<Reply> {
    let message = Message::from_vec(datagram).ok()?;
    let ours = message.metadata.message_type == MessageType::Response
        && message.metadata.id == id
        && message.queries.first().is_none_or(|query| query.name() == name);
    if !ours {
        return None;
    }
    if message.metadata.truncation {
        return Some(Reply::Cut);
    }
    match message.metadata.response_code {
        ResponseCode::NoError => {}
        ResponseCode::NXDomain => return Some(Reply::NotFound),
        _ => return Some(Reply::Failed),
    }
    let mut found = Vec::new();
    let mut lasts = u32::MAX;
    for record in &message.answers {
        lasts = lasts.min(record.ttl);
        if let RData::A(address) = &record.data {
            found.push(address.0);
        }
    }
    Some(if found.is_empty() { Reply::NotFound } else { Reply::Found(found, Duration::from_secs(lasts.into())) })
}

impl Names {
    pub(crate) fn new(resolvers: Vec<SocketAddr>) -> Self {
        Names { resolvers, kept: Mutex::default() }
    }

    pub(crate) async fn find(&self, stack: &Stack, host: &str) -> Result<Vec<Ipv4Addr>, LookupError> {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        let cell = {
            let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
            if kept.len() >= MOST_KEPT {
                // One that is being looked up now is held by its askers and goes on without the table.
                kept.clear();
            }
            kept.entry(host.clone()).or_default().clone()
        };
        let mut cell = cell.lock().await;
        if let Some((until, found)) = cell.as_ref() {
            if Instant::now() < *until {
                return found.clone();
            }
        }
        let name = Name::from_ascii(format!("{host}.")).map_err(|_| LookupError::NotFound)?;
        let (found, lasts) = match self.look_up(stack, &name).await {
            Ok((found, lasts)) => (Ok(found), lasts.clamp(KEPT.0, KEPT.1)),
            Err(LookupError::NotFound) => (Err(LookupError::NotFound), MISSING_KEPT),
            // Tried anew by the next one who asks.
            Err(error) => return Err(error),
        };
        *cell = Some((Instant::now() + lasts, found.clone()));
        found
    }

    async fn look_up(&self, stack: &Stack, name: &Name) -> Result<(Vec<Ipv4Addr>, Duration), LookupError> {
        let socket = stack.udp_socket().await.map_err(|_| LookupError::Failed)?;
        let began = Instant::now();
        let mut asked: Vec<(u16, SocketAddr)> = Vec::new();
        let mut failed = 0;
        // Brought forward when a resolver says it cannot answer.
        let mut next = began;
        let mut datagram = [0; 1500];
        loop {
            tokio::select! {
                _ = sleep_until(next) => {
                    let Some(resolver) = self.resolvers.get(asked.len() % self.resolvers.len().max(1)) else {
                        return Err(LookupError::Failed);
                    };
                    if began.elapsed() >= GIVE_UP {
                        return Err(LookupError::Timeout);
                    }
                    let id = rand::random();
                    let bytes = question(id, name).ok_or(LookupError::NotFound)?;
                    // A full buffer is a lost datagram: the next one is on its way soon.
                    let _ = timeout(Duration::from_millis(200), socket.send_to(&bytes, *resolver)).await;
                    asked.push((id, *resolver));
                    next = SENDS.get(asked.len()).map_or(began + GIVE_UP, |after| (began + *after).max(Instant::now()));
                }
                got = socket.recv_from(&mut datagram) => {
                    let (length, from) = got.map_err(|_| LookupError::Failed)?;
                    let mut replies = asked.iter().filter(|(_, resolver)| *resolver == from);
                    let Some((found, resolver)) = replies.find_map(|(id, resolver)| Some((reply(&datagram[..length], *id, name)?, *resolver))) else {
                        continue;
                    };
                    let found = match found {
                        Reply::Cut => over_tcp(stack, resolver, name).await.unwrap_or(Reply::Failed),
                        found => found,
                    };
                    match found {
                        Reply::Found(addresses, lasts) => return Ok((addresses, lasts)),
                        Reply::NotFound => return Err(LookupError::NotFound),
                        Reply::Cut | Reply::Failed => {
                            failed += 1;
                            if failed >= self.resolvers.len().max(2) {
                                return Err(LookupError::Failed);
                            }
                            next = Instant::now();
                        }
                    }
                }
            }
        }
    }
}

async fn over_tcp(stack: &Stack, resolver: SocketAddr, name: &Name) -> Option<Reply> {
    let ask = async {
        let id = rand::random();
        let bytes = question(id, name)?;
        let mut stream = stack.tcp_connect(resolver).await.ok()?;
        let mut message = u16::try_from(bytes.len()).ok()?.to_be_bytes().to_vec();
        message.extend(bytes);
        stream.write_all(&message).await.ok()?;
        let mut length = [0; 2];
        stream.read_exact(&mut length).await.ok()?;
        let mut answer = vec![0; u16::from_be_bytes(length).into()];
        stream.read_exact(&mut answer).await.ok()?;
        reply(&answer, id, name)
    };
    timeout(Duration::from_secs(4), ask).await.ok()?
}
