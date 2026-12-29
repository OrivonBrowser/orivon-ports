//! Requests to Nym's account API: tokens, the server's clock, the base addresses and the refusals.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::de::DeserializeOwned;
use time::format_description::well_known::{Rfc2822, Rfc3339};
use time::OffsetDateTime;
use tokio::time::{sleep, Instant};

use crate::jwt;
use crate::keys::{AccountKeys, DeviceKey};
use crate::wire::{ErrorBody, Health};
use crate::{Http, Request, Response};

const BASES: [&str; 3] = [
    "https://nymvpn.com/api/",
    "https://edge1.streaming-gateway.com/api/",
    "https://nymvpn-frontdoor.global.ssl.fastly.net/api/",
];
const USER_AGENT: &str = concat!("orivon-nymvpn/", env!("CARGO_PKG_VERSION"), "/wasip2/0000000");
/// A difference under this is left to the local clock.
const SKEW_TOLERANCE: i64 = 60;
const SKEW_KEPT: Duration = Duration::from_secs(4 * 3600);

#[derive(Clone, Copy)]
pub(crate) enum Auth<'a> {
    None,
    Account(&'a AccountKeys),
    Device(&'a DeviceKey),
}

#[derive(Debug, Clone)]
pub(crate) enum ApiError {
    Offline(String),
    /// Nym asks for fewer requests, with the seconds it names.
    Limited(Option<u64>),
    Refused { status: u16, reference: Option<String>, denied: bool, message: String },
}

struct Skew {
    /// Local time minus the server's, in seconds.
    offset: i64,
    read: Option<(Instant, SystemTime)>,
}

pub(crate) struct Api {
    http: Arc<dyn Http>,
    /// The base that answered last, which writes go to.
    preferred: AtomicUsize,
    skew: Mutex<Skew>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Api {
    pub fn new(http: Arc<dyn Http>) -> Self {
        Api { http, preferred: AtomicUsize::new(0), skew: Mutex::new(Skew { offset: 0, read: None }) }
    }

    fn unix_now(&self) -> i64 {
        self.http.now().unix_timestamp()
    }

    /// The time tokens and tickets are dated with.
    pub fn now(&self) -> OffsetDateTime {
        let offset = lock(&self.skew).offset;
        let used = if offset.abs() >= SKEW_TOLERANCE { offset } else { 0 };
        OffsetDateTime::from_unix_timestamp(self.unix_now() - used).unwrap_or_else(|_| self.http.now())
    }

    /// Reads the server's clock unless it was read lately and the wall clock has not moved on its own since. A
    /// failure leaves the last reading in use.
    pub async fn sync_clock(&self) {
        let fresh = lock(&self.skew).read.is_some_and(|(at, wall)| still_good(at.elapsed(), wall, SystemTime::now()));
        if fresh {
            return;
        }
        for _ in 0..3 {
            let sent = Instant::now();
            // not through `call`, which comes here itself
            let health = self.transport("GET", "public/v1/health", Auth::None, None).await;
            let Some(health) = health.ok().and_then(|response| parse::<Health>(&response).ok()) else {
                return;
            };
            let trip = sent.elapsed();
            if trip > Duration::from_secs(30) {
                sleep(Duration::from_secs(1)).await;
                continue;
            }
            if let Ok(server) = OffsetDateTime::parse(&health.timestamp_utc, &Rfc3339) {
                let server = server.unix_timestamp() + (trip.as_secs() / 2) as i64;
                *lock(&self.skew) = Skew { offset: self.unix_now() - server, read: Some((Instant::now(), SystemTime::now())) };
            }
            return;
        }
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str, auth: Auth<'_>) -> Result<T, ApiError> {
        parse(&self.call("GET", path, auth, None).await?)
    }

    pub async fn send<T: DeserializeOwned>(&self, method: &'static str, path: &str, auth: Auth<'_>, body: Option<String>) -> Result<T, ApiError> {
        parse(&self.call(method, path, auth, body).await?)
    }

    /// One request, made again once if Nym did not like the token's time.
    pub async fn call(&self, method: &'static str, path: &str, auth: Auth<'_>, body: Option<String>) -> Result<Response, ApiError> {
        let response = self.transport(method, path, auth, body.clone()).await?;
        let Some(first) = refusal(&response) else {
            return Ok(response);
        };
        if matches!(auth, Auth::None) || !response.body.to_ascii_lowercase().contains("jwt") {
            return Err(first);
        }
        match response.date.as_deref().and_then(|date| OffsetDateTime::parse(date, &Rfc2822).ok()) {
            Some(server) => lock(&self.skew).offset = self.unix_now() - server.unix_timestamp(),
            None => {
                lock(&self.skew).read = None;
                self.sync_clock().await;
            }
        }
        match self.transport(method, path, auth, body).await {
            Ok(again) if refusal(&again).is_none() => Ok(again),
            _ => Err(first),
        }
    }

    /// Reads walk the base addresses when one does not answer. A write is sent once.
    async fn transport(&self, method: &'static str, path: &str, auth: Auth<'_>, body: Option<String>) -> Result<Response, ApiError> {
        let start = self.preferred.load(Ordering::Relaxed);
        let tries = if method == "GET" { BASES.len() } else { 1 };
        let mut last = String::new();
        for step in 0..tries {
            let index = (start + step) % BASES.len();
            let base = BASES.get(index).copied().unwrap_or(BASES[0]);
            let mut headers = vec![
                ("accept", "application/json".to_string()),
                ("content-type", "application/json".to_string()),
                ("user-agent", USER_AGENT.to_string()),
            ];
            let iat = self.now().unix_timestamp();
            match auth {
                Auth::None => {}
                Auth::Account(keys) => headers.push(("authorization", format!("Bearer {}", jwt::account_token(keys, iat)))),
                Auth::Device(device) => headers.push(("x-device-authorization", format!("Bearer {}", jwt::device_token(device, iat)))),
            }
            let request = Request { method, url: format!("{base}{path}"), headers, body: body.clone() };
            match self.http.send(request).await {
                Ok(response) => {
                    self.preferred.store(index, Ordering::Relaxed);
                    return Ok(response);
                }
                Err(offline) => last = offline.0,
            }
        }
        // the next write goes elsewhere
        self.preferred.store((start + 1) % BASES.len(), Ordering::Relaxed);
        Err(ApiError::Offline(last))
    }
}

fn parse<T: DeserializeOwned>(response: &Response) -> Result<T, ApiError> {
    serde_json::from_str(&response.body).map_err(|_| ApiError::Refused {
        status: response.status,
        reference: None,
        denied: false,
        // the body may hold a token, so it is not repeated
        message: "Nym's answer could not be read".into(),
    })
}

/// Whether a reading taken `passed` ago (monotonic) at wall time `then` still holds: the monotonic clock stops
/// while the computer sleeps and the wall clock can be set, either way.
fn still_good(passed: Duration, then: SystemTime, now: SystemTime) -> bool {
    let moved = match now.duration_since(then) {
        Ok(forward) => forward.abs_diff(passed),
        Err(back) => back.duration().saturating_add(passed),
    };
    passed < SKEW_KEPT && moved <= Duration::from_secs(5)
}

fn retry_after(response: &Response) -> Option<u64> {
    let value = response.retry_after.as_deref()?.trim();
    value.parse().ok().or_else(|| {
        let at = OffsetDateTime::parse(value, &Rfc2822).ok()?;
        u64::try_from((at - OffsetDateTime::now_utc()).whole_seconds()).ok()
    })
}

fn refusal(response: &Response) -> Option<ApiError> {
    let status = response.status;
    if (200..300).contains(&status) {
        return None;
    }
    let challenged = status == 403 && response.body.contains("Vercel");
    if status == 429 || challenged || (status == 503 && response.retry_after.is_some()) {
        return Some(ApiError::Limited(retry_after(response)));
    }
    let body: Option<ErrorBody> = serde_json::from_str(&response.body).ok();
    Some(match body {
        Some(body) => ApiError::Refused {
            status,
            denied: body.status.as_ref().and_then(|value| value.as_str()) == Some("access_denied"),
            reference: body.code_reference,
            message: body.message,
        },
        None => ApiError::Refused { status, reference: None, denied: false, message: format!("Nym answered {status}") },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wall_clock_that_moved_on_its_own_makes_the_reading_old() {
        let then = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let secs = Duration::from_secs;
        assert!(still_good(secs(100), then, then + secs(103)));
        // slept: the wall ran on, the monotonic clock did not
        assert!(!still_good(secs(2), then, then + secs(3600)));
        // set back an hour, a moment after the reading
        assert!(!still_good(secs(2), then, then - secs(3600)));
        assert!(!still_good(SKEW_KEPT, then, then + SKEW_KEPT));
    }
}
