//! The way out: which gateways exist, registering with two of them, and the two-hop tunnel that carries streams.
//! It learns nothing of the account but the tickets [`Tickets`] hands it.

use async_trait::async_trait;
use nym_credentials_interface::{BandwidthCredential, TicketType};
use nym_crypto::asymmetric::ed25519;

pub mod directory;
mod names;
pub mod quality;
pub mod register;
pub mod tunnel;

pub use directory::{Country, Directory, DirectoryError, Gateway, NoGateway, Probe};
pub use quality::{Qualities, Quality};
pub use register::{register, Problem, RegisterError, Registration};
pub use tunnel::{Bandwidth, Death, Ledger, OpenError, Options, Stream, Tunnel, UpError};

/// Pays gateways. One call spends one ticket of the kind, made out to the gateway.
#[async_trait]
pub trait Tickets: Send + Sync {
    async fn ticket(&self, kind: TicketType, gateway: ed25519::PublicKey) -> Result<BandwidthCredential, NoTicket>;
}

#[derive(Clone, Debug, thiserror::Error)]
#[error("no ticket: {0}")]
pub struct NoTicket(pub String);

/// Which of the two gateways.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HopName {
    Entry,
    Exit,
}

impl std::fmt::Display for HopName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            HopName::Entry => "entry",
            HopName::Exit => "exit",
        })
    }
}

// The program may run these on any task of its runtime: a change that makes one not `Send` fails to build here.
#[allow(dead_code)]
fn futures_are_send(entry: &Gateway, tickets: std::sync::Arc<dyn Tickets>, registration: &Registration, tunnel: Tunnel) {
    fn send<T: Send>(_: T) {}
    send(register(entry, entry, tickets.as_ref(), None));
    send(Tunnel::up(registration, tickets.clone()));
    send(tunnel.open("", 0));
    send(tunnel.dead());
    send(tunnel.speed());
    send(tunnel.unpaid());
    send(tunnel.down());
}
