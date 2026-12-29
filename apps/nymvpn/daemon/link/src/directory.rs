//! The gateways, from `GET https://validator.nymtech.net/api/v2/nym-nodes/described`.
//! A node that does not parse, or that cannot serve, is left out.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr};

use nym_crypto::asymmetric::{ed25519, x25519};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

use crate::Qualities;

/// Older nodes do not speak the registration protocol as this client does.
const OLDEST_NODE: (u64, u64) = (1, 27);

#[derive(Clone, Debug)]
pub struct Gateway {
    pub id: ed25519::PublicKey,
    pub country: Option<String>,
    pub ip: Ipv4Addr,
    pub lp_port: u16,
    pub lp_key: x25519::PublicKey,
    /// blake3 of the node's ML-KEM key.
    pub kem_digest: Vec<u8>,
    pub version: semver::Version,
    /// Where the gateway answers bandwidth questions, inside its own tunnel.
    pub metadata_port: u16,
    /// Lets traffic out to the internet.
    pub exit: bool,
    /// Set when the status service's list names this gateway.
    pub probe: Option<Probe>,
}

#[derive(Clone, Debug)]
pub struct Probe {
    pub asn: Option<String>,
    /// Bytes per second; 0 when the probe's download failed or is not known.
    pub speed: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Country {
    pub code: String,
    pub entry: usize,
    pub exit: usize,
}

#[derive(Debug, thiserror::Error)]
#[error("the gateway list is not readable: {0}")]
pub struct DirectoryError(pub(crate) String);

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoGateway {
    #[error("no entry gateway is available{}", place(.0))]
    Entry(Option<String>),
    #[error("no exit gateway is available{}", place(.0))]
    Exit(Option<String>),
}

fn place(country: &Option<String>) -> String {
    country.as_ref().map(|c| format!(" in {c}")).unwrap_or_default()
}

#[derive(Debug, Clone)]
pub struct Directory {
    pub gateways: Vec<Gateway>,
    /// The answer named more nodes than it carried.
    pub truncated: bool,
}

#[derive(Deserialize)]
struct Page {
    pagination: Option<Pagination>,
    data: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Pagination {
    total: usize,
}

#[derive(Deserialize)]
struct Node {
    description: Description,
}

#[derive(Deserialize)]
struct Description {
    host_information: Host,
    declared_role: Role,
    auxiliary_details: Option<Auxiliary>,
    build_information: Build,
    wireguard: Option<Wireguard>,
    lewes_protocol: Option<Lewes>,
}

#[derive(Deserialize)]
struct Host {
    ip_address: Vec<IpAddr>,
    keys: Keys,
}

#[derive(Deserialize)]
struct Keys {
    ed25519: String,
}

#[derive(Deserialize)]
struct Role {
    entry: bool,
    #[serde(default)]
    exit_nr: bool,
    #[serde(default)]
    exit_ipr: bool,
}

#[derive(Deserialize)]
struct Auxiliary {
    location: Option<String>,
}

#[derive(Deserialize)]
struct Build {
    build_version: String,
}

#[derive(Deserialize)]
struct Wireguard {
    metadata_port: u16,
}

#[derive(Deserialize)]
struct Lewes {
    content: LewesContent,
    signature: String,
}

/// What a node signs: the JSON of exactly these members in this order (`LewesProtocolDetailsDataV1` of
/// `nym-api-requests`, Apache-2.0, Copyright Nym Technologies SA).
#[derive(Deserialize, Serialize)]
struct LewesContent {
    enabled: bool,
    control_port: u16,
    data_port: u16,
    x25519: String,
    kem_keys: BTreeMap<Kem, BTreeMap<Hash, String>>,
}

// The order of the variants is the order they are signed in.
#[derive(Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Kem {
    MlKem768,
    McEliece,
}

#[derive(Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Hash {
    Blake3,
    Shake128,
    Shake256,
    Sha256,
}

fn usable(node: serde_json::Value) -> Option<Gateway> {
    let description = serde_json::from_value::<Node>(node).ok()?.description;
    if !description.declared_role.entry {
        return None;
    }
    let wireguard = description.wireguard?;
    let lewes = description.lewes_protocol?;
    if !lewes.content.enabled {
        return None;
    }
    let ip = description.host_information.ip_address.iter().find_map(|ip| match ip {
        IpAddr::V4(v4) => Some(*v4),
        IpAddr::V6(_) => None,
    })?;
    let version = semver::Version::parse(&description.build_information.build_version).ok()?;
    if (version.major, version.minor) < OLDEST_NODE
        || nym_kkt_ciphersuite::Ciphersuite::from_node_version(version.clone()).is_none()
        || nym_lp_data::packet::version::from_node_version(version.clone()).is_none()
    {
        return None;
    }
    let kem_digest = hex::decode(lewes.content.kem_keys.get(&Kem::MlKem768)?.get(&Hash::Blake3)?).ok()?;
    let id = ed25519::PublicKey::from_base58_string(&description.host_information.keys.ed25519).ok()?;
    let signature = ed25519::Signature::from_base58_string(&lewes.signature).ok()?;
    let signed = serde_json::to_string(&lewes.content).ok()?;
    id.verify(signed, &signature).ok()?;
    let lp_key = x25519::PublicKey::from_base58_string(&lewes.content.x25519).ok()?;
    Some(Gateway {
        id,
        country: description
            .auxiliary_details
            .and_then(|a| a.location)
            .filter(|c| c.len() == 2 && c.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(|c| c.to_ascii_uppercase()),
        ip,
        lp_port: lewes.content.control_port,
        lp_key,
        kem_digest,
        version,
        metadata_port: wireguard.metadata_port,
        exit: description.declared_role.exit_nr || description.declared_role.exit_ipr,
        probe: None,
    })
}

fn wanted(gateway: &Gateway, country: Option<&str>, avoid: &[ed25519::PublicKey]) -> bool {
    country.is_none_or(|c| gateway.country.as_deref().is_some_and(|have| have.eq_ignore_ascii_case(c)))
        && !avoid.contains(&gateway.id)
}

/// Two hops share no identity, /16 or network operator.
fn apart(a: &Gateway, b: &Gateway) -> bool {
    let asn = |g: &Gateway| g.probe.as_ref().and_then(|p| p.asn.clone());
    a.id != b.id && a.ip.octets()[..2] != b.ip.octets()[..2] && asn(a).is_none_or(|have| asn(b) != Some(have))
}

/// The order in which to try them: the better half by probe speed (at least 3), then the other probed ones, then those
/// the status service does not list, each part shuffled so that the load spreads.
fn ranked<'a>(pool: impl Iterator<Item = &'a Gateway>) -> Vec<&'a Gateway> {
    let mut rng = rand::rng();
    let (mut listed, mut unlisted): (Vec<&Gateway>, Vec<&Gateway>) = pool.partition(|g| g.probe.is_some());
    listed.shuffle(&mut rng);
    listed.sort_by_key(|g| std::cmp::Reverse(g.probe.as_ref().map_or(0, |p| p.speed)));
    let better = listed.len().div_ceil(2).max(listed.len().min(3));
    let (top, rest) = listed.split_at_mut(better);
    top.shuffle(&mut rng);
    rest.shuffle(&mut rng);
    unlisted.shuffle(&mut rng);
    listed.append(&mut unlisted);
    listed
}

impl Directory {
    pub fn parse(json: &str) -> Result<Directory, DirectoryError> {
        let page: Page = serde_json::from_str(json).map_err(|e| DirectoryError(e.to_string()))?;
        let truncated = page.pagination.is_some_and(|p| p.total > page.data.len());
        Ok(Directory {
            gateways: page.data.into_iter().filter_map(usable).collect(),
            truncated,
        })
    }

    /// Gateways per country, in the order of the codes. A gateway without a country is in none.
    pub fn countries(&self) -> Vec<Country> {
        let mut by_code = BTreeMap::<&str, (usize, usize)>::new();
        for gateway in &self.gateways {
            if let Some(code) = &gateway.country {
                let count = by_code.entry(code).or_default();
                count.0 += 1;
                count.1 += usize::from(gateway.exit);
            }
        }
        by_code
            .into_iter()
            .map(|(code, (entry, exit))| Country { code: code.to_string(), entry, exit })
            .collect()
    }

    /// Leaves out the gateways the probe saw fail, and takes the probe's country over the node's own.
    pub fn with_quality(mut self, qualities: &Qualities) -> Directory {
        self.gateways.retain_mut(|gateway| {
            let Some(quality) = qualities.get(&gateway.id.to_base58_string()) else { return true };
            if let Some(country) = &quality.country {
                gateway.country = Some(country.clone());
            }
            gateway.probe = Some(Probe { asn: quality.asn.clone(), speed: quality.speed });
            !quality.bad
        });
        self
    }

    /// An entry and an exit for the countries asked, among the better ones.
    pub fn pick(
        &self,
        entry: Option<&str>,
        exit: Option<&str>,
        avoid: &[ed25519::PublicKey],
    ) -> Result<(Gateway, Gateway), NoGateway> {
        let entries = ranked(self.gateways.iter().filter(|g| wanted(g, entry, avoid)));
        if entries.is_empty() {
            return Err(NoGateway::Entry(entry.map(str::to_string)));
        }
        for out in ranked(self.gateways.iter().filter(|g| g.exit && wanted(g, exit, avoid))) {
            if let Some(into) = entries.iter().find(|into| apart(into, out)) {
                return Ok(((*into).clone(), out.clone()));
            }
        }
        Err(NoGateway::Exit(exit.map(str::to_string)))
    }

    /// An entry that goes with an exit already chosen.
    pub fn entry_for(&self, country: Option<&str>, exit: &Gateway, avoid: &[ed25519::PublicKey]) -> Option<Gateway> {
        let entries = ranked(self.gateways.iter().filter(|g| wanted(g, country, avoid)));
        entries.into_iter().find(|into| apart(into, exit)).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("../tests/data/described.json");

    fn sample() -> serde_json::Value {
        serde_json::from_str(SAMPLE).unwrap()
    }

    /// The first node of the sample that is usable as it is.
    fn good() -> serde_json::Value {
        sample()["data"].as_array().unwrap().iter().find(|n| usable((*n).clone()).is_some()).unwrap().clone()
    }

    fn with(change: impl FnOnce(&mut serde_json::Value)) -> Option<Gateway> {
        let mut node = good();
        change(&mut node["description"]);
        usable(node)
    }

    #[test]
    fn the_sample_has_gateways_and_leaves_the_others_out() {
        let directory = Directory::parse(SAMPLE).unwrap();
        // 26 nodes, of which 6 are not entry, have no WireGuard, or have no LP.
        assert_eq!(directory.gateways.len(), 22);
        assert!(!directory.truncated);
        assert!(directory.gateways.iter().any(|g| !g.exit));
        assert!(directory.gateways.iter().any(|g| g.country.is_none()));
    }

    #[test]
    fn countries_count_entries_and_exits() {
        let countries = Directory::parse(SAMPLE).unwrap().countries();
        let codes: Vec<&str> = countries.iter().map(|c| c.code.as_str()).collect();
        assert!(codes.windows(2).all(|w| w[0] < w[1]));
        let ch = countries.iter().find(|c| c.code == "CH").unwrap();
        assert!(ch.entry >= 6 && ch.exit >= 1 && ch.exit <= ch.entry);
    }

    #[test]
    fn a_node_needs_every_rule() {
        assert!(with(|_| {}).is_some());
        assert!(with(|d| d["declared_role"]["entry"] = false.into()).is_none());
        assert!(with(|d| d["wireguard"] = serde_json::Value::Null).is_none());
        assert!(with(|d| d["lewes_protocol"] = serde_json::Value::Null).is_none());
        assert!(with(|d| d["host_information"]["ip_address"] = serde_json::json!(["2a06::1"])).is_none());
        assert!(with(|d| d["build_information"]["build_version"] = "1.26.9".into()).is_none());
        assert!(with(|d| d["build_information"]["build_version"] = "soon".into()).is_none());
        assert!(with(|d| {
            d["lewes_protocol"]["content"]["kem_keys"].as_object_mut().unwrap().remove("mlkem768");
        })
        .is_none());
    }

    #[test]
    fn a_changed_lp_block_fails_its_signature() {
        assert!(with(|d| d["lewes_protocol"]["content"]["control_port"] = 41265.into()).is_none());
        assert!(with(|d| d["lewes_protocol"]["content"]["x25519"] = "9sruHyfPsfAGdbSiQwQgkw3ZqvNMFzWi6s8CLDokYKpc".into()).is_none());
    }

    #[test]
    fn a_node_that_does_not_parse_is_skipped() {
        let mut page = sample();
        page["data"].as_array_mut().unwrap().insert(0, serde_json::json!({"description": 3}));
        assert_eq!(Directory::parse(&page.to_string()).unwrap().gateways.len(), 22);
        assert!(Directory::parse("not json").is_err());
    }

    #[test]
    fn a_short_page_says_so() {
        let mut page = sample();
        page["pagination"]["total"] = 900.into();
        assert!(Directory::parse(&page.to_string()).unwrap().truncated);
    }

    fn gateway(seed: u8, country: &str, ip: [u8; 4], exit: bool) -> Gateway {
        let template = usable(good()).unwrap();
        let key = ed25519::PrivateKey::from_bytes(&[seed; 32]).unwrap();
        Gateway { id: ed25519::PublicKey::from(&key), country: Some(country.into()), ip: ip.into(), exit, ..template }
    }

    fn probed(seed: u8, speed: u64, asn: &str) -> Gateway {
        let asn = (!asn.is_empty()).then(|| asn.to_string());
        Gateway { probe: Some(Probe { asn, speed }), ..gateway(seed, "CH", [10, seed, 0, 1], true) }
    }

    fn picked(directory: &Directory) -> std::collections::BTreeSet<u8> {
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..300 {
            let (entry, exit) = directory.pick(None, None, &[]).unwrap();
            seen.extend([entry.ip.octets()[1], exit.ip.octets()[1]]);
        }
        seen
    }

    #[test]
    fn pick_takes_from_the_better_half_but_never_fewer_than_three() {
        let speeds = |n: u8| directory((1..=n).map(|i| probed(i, u64::from(i) * 100, "")).collect());
        assert_eq!(picked(&speeds(8)).into_iter().collect::<Vec<_>>(), [5, 6, 7, 8]);
        assert_eq!(picked(&speeds(4)).into_iter().collect::<Vec<_>>(), [2, 3, 4]);
        assert_eq!(picked(&speeds(2)).into_iter().collect::<Vec<_>>(), [1, 2]);
    }

    #[test]
    fn a_gateway_the_status_service_does_not_list_comes_last() {
        let mut gateways: Vec<Gateway> = (1..=3).map(|i| probed(i, 0, "")).collect();
        gateways.extend((4..=6).map(|i| gateway(i, "CH", [10, i, 0, 1], true)));
        assert_eq!(picked(&directory(gateways)).into_iter().collect::<Vec<_>>(), [1, 2, 3]);
        // With one listed, the other hop is an unlisted one.
        let two = directory(vec![probed(1, 5, ""), gateway(2, "CH", [10, 2, 0, 1], true)]);
        assert_eq!(picked(&two).len(), 2);
    }

    #[test]
    fn two_hops_never_share_an_operator() {
        let d = directory(vec![probed(1, 9, "AS1"), probed(2, 8, "AS1"), probed(3, 1, "AS2")]);
        for _ in 0..50 {
            let (entry, exit) = d.pick(None, None, &[]).unwrap();
            assert!(entry.ip.octets()[1] == 3 || exit.ip.octets()[1] == 3);
        }
        assert!(directory(vec![probed(1, 9, "AS1"), probed(2, 8, "AS1")]).pick(None, None, &[]).is_err());
    }

    #[test]
    fn an_entry_for_a_chosen_exit_is_apart_from_it() {
        let d = directory(vec![probed(1, 9, "AS1"), probed(2, 8, "AS1"), probed(3, 1, "AS2")]);
        let exit = d.gateways[0].clone();
        assert_eq!(d.entry_for(None, &exit, &[]).unwrap().id, d.gateways[2].id);
        assert!(d.entry_for(None, &exit, &[d.gateways[2].id]).is_none());
        assert!(d.entry_for(Some("DE"), &exit, &[]).is_none());
    }

    #[test]
    fn quality_drops_the_bad_keeps_the_unlisted_and_moves_countries() {
        let plain = Directory::parse(SAMPLE).unwrap();
        let qualities = Qualities::parse(include_str!("../tests/data/dvpn.json")).unwrap();
        let judged = Directory::parse(SAMPLE).unwrap().with_quality(&qualities);
        let find = |d: &Directory, id: &str| d.gateways.iter().find(|g| g.id.to_base58_string() == id).cloned();
        for gateway in &plain.gateways {
            let id = gateway.id.to_base58_string();
            let (quality, kept) = (qualities.get(&id), find(&judged, &id));
            assert_eq!(kept.is_none(), quality.is_some_and(|q| q.bad), "{id}");
            if let Some(kept) = kept {
                assert_eq!(kept.probe.is_some(), quality.is_some());
                assert_eq!(kept.country, quality.and_then(|q| q.country.clone()).or(gateway.country.clone()));
            }
        }
        // A node that names no country of its own, and one that cannot resolve names.
        assert_eq!(find(&plain, "9fpfyKV3twCxP5SkRDwnp16SRFpx1qs1JndUd55RHBk9").unwrap().country, None);
        let moved = find(&judged, "9fpfyKV3twCxP5SkRDwnp16SRFpx1qs1JndUd55RHBk9").unwrap();
        assert_eq!(moved.country.as_deref(), Some("FR"));
        assert!(judged.gateways.len() < plain.gateways.len());
        assert!(judged.gateways.iter().any(|g| g.probe.is_none()));
    }

    fn directory(gateways: Vec<Gateway>) -> Directory {
        Directory { gateways, truncated: false }
    }

    #[test]
    fn pick_keeps_countries_and_networks_apart() {
        let d = directory(vec![
            gateway(1, "CH", [10, 1, 0, 1], true),
            gateway(2, "CH", [10, 1, 9, 9], true),
            gateway(3, "DE", [10, 2, 0, 1], false),
            gateway(4, "DE", [10, 3, 0, 1], true),
        ]);
        for _ in 0..50 {
            let (entry, exit) = d.pick(None, None, &[]).unwrap();
            assert!(exit.exit);
            assert_ne!(entry.ip.octets()[..2], exit.ip.octets()[..2]);
            let (entry, exit) = d.pick(Some("de"), Some("CH"), &[]).unwrap();
            assert_eq!((entry.country.as_deref(), exit.country.as_deref()), (Some("DE"), Some("CH")));
        }
        // Both CH nodes share a /16.
        assert_eq!(d.pick(Some("CH"), Some("CH"), &[]).unwrap_err(), NoGateway::Exit(Some("CH".into())));
        assert_eq!(d.pick(Some("FR"), None, &[]).unwrap_err(), NoGateway::Entry(Some("FR".into())));
        let avoid = [d.gateways[0].id, d.gateways[1].id];
        assert_eq!(d.pick(None, Some("CH"), &avoid).unwrap_err(), NoGateway::Exit(Some("CH".into())));
    }

    #[test]
    fn pick_needs_two_nodes() {
        let one = directory(vec![gateway(1, "CH", [10, 1, 0, 1], true)]);
        assert!(one.pick(None, None, &[]).is_err());
    }
}
