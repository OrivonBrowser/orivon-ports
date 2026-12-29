//! A NymVPN account: the passphrase, this device, the subscription, and the tickets that pay gateways.
//! It reaches Nym's API only through [`Http`] and keeps what it must not lose only through [`Store`].

mod account;
mod api;
mod book;
mod error;
mod jwt;
mod keys;
mod secret;
mod state;
mod tickets;
mod wire;

use async_trait::async_trait;

pub use account::{Account, Subscription, TicketsLeft, Usage, View};
pub use error::Error;
pub use tickets::Tended;

/// One HTTPS request, made by the page (`PROTOCOL.md`, `http`).
#[derive(Clone, Debug)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Response {
    pub status: u16,
    /// The HTTP `Date` header, when the server sent one.
    pub date: Option<String>,
    pub retry_after: Option<String>,
    pub body: String,
}

/// No answer came: the network, a timeout.
#[derive(Clone, Debug, thiserror::Error)]
#[error("Nym could not be reached: {0}")]
pub struct Offline(pub String);

#[async_trait]
pub trait Http: Send + Sync {
    async fn send(&self, request: Request) -> Result<Response, Offline>;

    /// This computer's clock.
    fn now(&self) -> time::OffsetDateTime {
        time::OffsetDateTime::now_utc()
    }
}

/// Keeps the account's state. Resolves once it is kept, so a caller that must not lose something waits for it.
#[async_trait]
pub trait Store: Send + Sync {
    async fn save(&self, account: &serde_json::Value) -> Result<(), Offline>;
}
