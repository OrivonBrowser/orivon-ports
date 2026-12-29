//! With two real gateways, up to where each asks for a paid credential. No account is used.
//! `cargo test -p nymvpn-link --test real_gateways -- --ignored --nocapture`

use std::sync::Mutex;

use async_trait::async_trait;
use nym_credentials_interface::{BandwidthCredential, TicketType};
use nym_crypto::asymmetric::ed25519;
use nymvpn_link::register::{Bytes32, Hop};
use nymvpn_link::{register, Directory, Gateway, HopName, NoTicket, Problem, Tickets};

#[derive(Default)]
struct Asked(Mutex<Vec<(TicketType, ed25519::PublicKey)>>);

#[async_trait]
impl Tickets for Asked {
    async fn ticket(&self, kind: TicketType, gateway: ed25519::PublicKey) -> Result<BandwidthCredential, NoTicket> {
        self.0.lock().unwrap().push((kind, gateway));
        Err(NoTicket("this test has none".into()))
    }
}

/// Stands for an exit already registered, so that the entry is reached on its own.
fn done(exit: &Gateway) -> Hop {
    Hop {
        id: exit.id.to_base58_string(),
        country: None,
        private_key: Bytes32([1; 32]),
        gateway_key: Bytes32([2; 32]),
        psk: Bytes32([3; 32]),
        endpoint: "192.0.2.1:1".parse().unwrap(),
        ipv4: [10, 1, 0, 2].into(),
        ipv6: std::net::Ipv6Addr::UNSPECIFIED,
        metadata_port: 1,
    }
}

#[tokio::test]
#[ignore = "talks to real gateways"]
async fn both_hops_get_as_far_as_asking_for_a_credential() {
    let directory = Directory::parse(include_str!("data/described.json")).unwrap();
    let mut failures = Vec::new();
    for _ in 0..4 {
        let (entry, exit) = directory.pick(Some("CH"), Some("DE"), &[]).unwrap();
        let asked = Asked::default();
        let through = register(&entry, &exit, &asked, None).await.unwrap_err();
        let direct = register(&entry, &exit, &asked, Some(done(&exit))).await.unwrap_err();
        println!("entry {} exit {}: {through}; {direct}", entry.ip, exit.ip);
        if through.hop == HopName::Exit
            && matches!(through.problem, Problem::NoTicket(_))
            && direct.hop == HopName::Entry
            && matches!(direct.problem, Problem::NoTicket(_))
        {
            assert_eq!(
                *asked.0.lock().unwrap(),
                vec![(TicketType::V1WireguardExit, exit.id), (TicketType::V1WireguardEntry, entry.id)]
            );
            return;
        }
        failures.push(format!("{through}; {direct}"));
    }
    panic!("no pair got that far: {failures:?}");
}
