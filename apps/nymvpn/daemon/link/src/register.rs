//! Registering with two gateways over the Lewes Protocol. The entry carries the whole exchange with the exit, so the
//! exit never sees this computer's address.
//!
//! The order of the steps, and the exchange through the entry, follow `nym-registration-client` of Nym's repository
//! (`src/clients/lp/dvpn.rs` and `mod.rs`), Apache-2.0, Copyright Nym Technologies SA.

use std::collections::BTreeMap;
use std::future::Future;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nym_authenticator_requests::models::BandwidthClaim;
use nym_credentials_interface::TicketType;
use nym_crypto::asymmetric::x25519;
use nym_kkt_ciphersuite::{Ciphersuite, HashFunction, KEM};
use nym_lp::peer::{DHKeyPair, LpRemotePeer};
use nym_lp::transport::traits::LpTransportChannel;
use nym_lp_gateway_client::{exchange_registration, LpGatewayClientConfig, LpGatewayControlClient, NestedLpSession};
use nym_registration_common::dvpn::LpDvpnRegistrationResponseMessageContent as Answer;
use nym_registration_common::{LpRegistrationRequest, LpRegistrationResponse, WireguardRegistrationData};
use nym_wireguard_types::PeerPublicKey;
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;

use crate::{Gateway, HopName, NoTicket, Tickets};

const STEP: Duration = Duration::from_secs(15);

/// 32 bytes that must not be printed. Written to the state as base64.
#[derive(Clone, PartialEq, Eq)]
pub struct Bytes32(pub [u8; 32]);

impl std::fmt::Debug for Bytes32 {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<hidden>")
    }
}

impl Serialize for Bytes32 {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use base64::Engine;
        serializer.serialize_str(&base64::engine::general_purpose::STANDARD.encode(self.0))
    }
}

impl<'de> Deserialize<'de> for Bytes32 {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use base64::Engine;
        let text = String::deserialize(deserializer)?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(text).map_err(serde::de::Error::custom)?;
        let bytes = bytes.try_into().map_err(|_| serde::de::Error::custom("not 32 bytes"))?;
        Ok(Bytes32(bytes))
    }
}

/// One gateway this device is registered with: what WireGuard needs, and where to ask about bandwidth.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Hop {
    /// The gateway's identity (base58).
    pub id: String,
    pub country: Option<String>,
    /// Our WireGuard private key for this hop.
    pub private_key: Bytes32,
    /// The gateway's WireGuard public key.
    pub gateway_key: Bytes32,
    pub psk: Bytes32,
    pub endpoint: SocketAddr,
    pub ipv4: Ipv4Addr,
    pub ipv6: Ipv6Addr,
    pub metadata_port: u16,
}

/// Both hops. Secret: it is saved sealed, and tried again before spending another ticket.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Registration {
    pub entry: Hop,
    pub exit: Hop,
    /// Seconds since 1970.
    pub at: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum Problem {
    #[error("could not be reached")]
    Unreachable(String),
    #[error("did not answer in time")]
    Timeout,
    #[error("refused the registration")]
    Rejected(String),
    #[error("could not be paid: {0}")]
    NoTicket(#[from] NoTicket),
    #[error("answered unexpectedly")]
    Protocol(String),
}

impl Problem {
    /// What the gateway or the library said, for the log only: it is not ours to show.
    pub fn said(&self) -> Option<&str> {
        match self {
            Problem::Unreachable(said) | Problem::Rejected(said) | Problem::Protocol(said) => Some(said),
            Problem::Timeout | Problem::NoTicket(_) => None,
        }
    }
}

#[derive(Debug, thiserror::Error)]
#[error("the {hop} gateway {problem}")]
pub struct RegisterError {
    pub hop: HopName,
    pub problem: Problem,
    /// Set when the exit was registered before the failure: hand it back to the next call to spend no second ticket.
    pub exit: Option<Box<Hop>>,
}

async fn step<T, E: std::fmt::Display>(work: impl Future<Output = Result<T, E>>) -> Result<T, Problem> {
    match tokio::time::timeout(STEP, work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(Problem::Unreachable(e.to_string())),
        Err(_) => Err(Problem::Timeout),
    }
}

/// What it takes to open an LP channel to a gateway.
struct Lp {
    address: SocketAddr,
    peer: LpRemotePeer,
    suite: Ciphersuite,
    protocol: u8,
    keys: Arc<DHKeyPair>,
}

impl Lp {
    fn new(gateway: &Gateway) -> Result<Lp, Problem> {
        let cannot = || Problem::Protocol("speaks no registration protocol this client knows".into());
        let digests = BTreeMap::from([(KEM::MlKem768, BTreeMap::from([(HashFunction::Blake3, gateway.kem_digest.clone())]))]);
        let mut rng = rand::rng();
        Ok(Lp {
            address: SocketAddr::new(gateway.ip.into(), gateway.lp_port),
            peer: LpRemotePeer::new(gateway.lp_key.into()).with_key_digests(digests),
            suite: Ciphersuite::from_node_version(gateway.version.clone()).ok_or_else(cannot)?,
            protocol: nym_lp_data::packet::version::from_node_version(gateway.version.clone()).ok_or_else(cannot)?,
            keys: Arc::new(DHKeyPair::new(&mut rng).map_err(|_| Problem::Protocol("no random numbers".into()))?),
        })
    }
}

/// The channel to the entry, or the session with the exit that the entry forwards.
enum Path<'a> {
    Direct(&'a mut LpGatewayControlClient<TcpStream>),
    Through(&'a mut NestedLpSession, &'a mut LpGatewayControlClient<TcpStream>),
}

impl Path<'_> {
    async fn exchange(&mut self, request: LpRegistrationRequest) -> Result<LpRegistrationResponse, Problem> {
        match self {
            Path::Direct(client) => step(exchange_registration(client, request, STEP)).await,
            Path::Through(session, carrier) => {
                let frame = request.to_lp_frame().map_err(|e| Problem::Protocol(e.to_string()))?;
                let packet = session.prepare_transport_packet(frame).map_err(|e| Problem::Protocol(e.to_string()))?;
                let exit = session.exit_address();
                let response = step(async {
                    let mut connection = carrier.as_nested_connection(exit);
                    connection.send_length_prefixed_transport_packet(&packet).await?;
                    connection.receive_length_prefixed_transport_packet().await
                })
                .await?;
                let data = session.extract_forwarded_response(response).map_err(|e| Problem::Protocol(e.to_string()))?;
                LpRegistrationResponse::from_lp_frame(data).map_err(|e| Problem::Protocol(e.to_string()))
            }
        }
    }
}

fn answer(response: LpRegistrationResponse) -> Result<Option<WireguardRegistrationData>, Problem> {
    let response = response.into_dvpn_response().ok_or_else(|| Problem::Protocol("not a WireGuard answer".into()))?;
    match response.content {
        Answer::CompletedRegistration(done) => Ok(Some(done.config)),
        Answer::RequiresCredential(_) => Ok(None),
        Answer::RegistrationFailure(failure) => Err(Problem::Rejected(failure.error)),
    }
}

/// Registers a new WireGuard key, paying with one ticket if the gateway asks.
async fn register_hop(
    mut path: Path<'_>,
    gateway: &Gateway,
    kind: TicketType,
    tickets: &dyn Tickets,
) -> Result<Hop, Problem> {
    let (keys, psk) = {
        let mut rng = rand::rng();
        let mut psk = [0u8; 32];
        rand::Rng::fill_bytes(&mut rng, &mut psk);
        (x25519::KeyPair::new(&mut rng), psk)
    };
    let request = LpRegistrationRequest::new_initial_dvpn(PeerPublicKey::from(*keys.public_key()), psk);
    let data = match answer(path.exchange(request).await?)? {
        Some(data) => data,
        None => {
            // No timeout: giving up here could lose a ticket that is being spent.
            let credential = tickets.ticket(kind, gateway.id).await?;
            let request = LpRegistrationRequest::new_finalise_dvpn(BandwidthClaim { credential, kind });
            answer(path.exchange(request).await?)?
                .ok_or_else(|| Problem::Protocol("asked to be paid twice".into()))?
        }
    };
    Ok(Hop {
        id: gateway.id.to_base58_string(),
        country: gateway.country.clone(),
        private_key: Bytes32(keys.private_key().to_bytes()),
        gateway_key: Bytes32(data.public_key.to_bytes()),
        psk: Bytes32(psk),
        endpoint: SocketAddr::new(gateway.ip.into(), data.port),
        ipv4: data.private_ipv4,
        ipv6: data.private_ipv6,
        metadata_port: gateway.metadata_port,
    })
}

/// Opens the channel to the entry, registers the exit through it, then the entry. `exit_done` is the exit hop of an
/// earlier attempt that failed at the entry; it is used when it is the same gateway.
pub async fn register(
    entry: &Gateway,
    exit: &Gateway,
    tickets: &dyn Tickets,
    exit_done: Option<Hop>,
) -> Result<Registration, RegisterError> {
    let at_entry = |problem| RegisterError { hop: HopName::Entry, problem, exit: None };
    let at_exit = |problem| RegisterError { hop: HopName::Exit, problem, exit: None };

    let lp = Lp::new(entry).map_err(at_entry)?;
    let config = LpGatewayClientConfig {
        connect_timeout: STEP,
        handshake_timeout: STEP,
        registration_timeout: STEP,
        forward_timeout: STEP,
        ..LpGatewayClientConfig::default()
    };
    let mut carrier = LpGatewayControlClient::<TcpStream>::new(lp.keys, lp.peer, lp.address, lp.suite, lp.protocol, config);
    step(carrier.perform_handshake()).await.map_err(at_entry)?;

    let done = exit_done.filter(|hop| hop.id == exit.id.to_base58_string());
    let exit_hop = match done {
        Some(hop) => hop,
        None => {
            let lp = Lp::new(exit).map_err(at_exit)?;
            let mut session = NestedLpSession::new(lp.address, lp.keys, lp.peer, lp.suite, lp.protocol);
            step(session.perform_handshake(&mut carrier)).await.map_err(at_exit)?;
            register_hop(Path::Through(&mut session, &mut carrier), exit, TicketType::V1WireguardExit, tickets)
                .await
                .map_err(at_exit)?
        }
    };

    let entry_hop = register_hop(Path::Direct(&mut carrier), entry, TicketType::V1WireguardEntry, tickets)
        .await
        .map_err(|problem| RegisterError { hop: HopName::Entry, problem, exit: Some(Box::new(exit_hop.clone())) })?;

    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    Ok(Registration { entry: entry_hop, exit: exit_hop, at })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_registration_reads_back_and_does_not_print_its_keys() {
        let hop = Hop {
            id: "x".into(),
            country: Some("CH".into()),
            private_key: Bytes32([1; 32]),
            gateway_key: Bytes32([2; 32]),
            psk: Bytes32([3; 32]),
            endpoint: "192.0.2.1:51822".parse().unwrap(),
            ipv4: [10, 1, 0, 2].into(),
            ipv6: Ipv6Addr::LOCALHOST,
            metadata_port: 51830,
        };
        let saved = serde_json::to_string(&Registration { entry: hop.clone(), exit: hop, at: 7 }).unwrap();
        let back: Registration = serde_json::from_str(&saved).unwrap();
        assert_eq!(back.entry.psk, Bytes32([3; 32]));
        let printed = format!("{back:?}");
        assert!(printed.contains("<hidden>") && !printed.contains("[1, 1"));
        assert!(serde_json::from_str::<Bytes32>("\"AAAA\"").is_err());
    }
}
