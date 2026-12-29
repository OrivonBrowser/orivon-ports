//! What Nym's status service found when its probe tried each gateway, from
//! `GET https://mainnet-node-status-api.nymtech.cc/dvpn/v1/directory/gateways`.
//! A member that is missing or null is not known: it neither drops a gateway nor ranks it.

use std::collections::HashMap;

use serde_json::Value;

use crate::DirectoryError;

/// Below this share of answered pings a gateway loses too much.
const LOWEST_PING: f64 = 0.75;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Quality {
    /// The probe saw it fail at something the tunnel needs.
    pub bad: bool,
    pub country: Option<String>,
    pub asn: Option<String>,
    /// The probe's download in bytes per second; 0 when it failed or is not known.
    pub speed: u64,
}

/// The qualities by gateway identity (base58).
#[derive(Debug, Default)]
pub struct Qualities(HashMap<String, Quality>);

fn quality(gateway: &Value) -> Quality {
    let text = |path| gateway.pointer(path).and_then(Value::as_str);
    let wg = |name: &str| gateway.pointer("/last_probe/outcome/wg").and_then(|wg| wg.get(name));
    let failed = |value: Option<&Value>| value.and_then(Value::as_bool) == Some(false);
    let bad = ["can_register", "can_handshake_v4", "can_resolve_dns_v4"].iter().any(|name| failed(wg(name)))
        || failed(gateway.pointer("/last_probe/outcome/lp/can_register"))
        || wg("ping_ips_performance_v4").and_then(Value::as_f64).is_some_and(|share| share < LOWEST_PING);
    let number = |name| wg(name).and_then(Value::as_u64);
    let speed = match (number("downloaded_file_size_bytes_v4"), number("download_duration_milliseconds_v4")) {
        (Some(bytes), Some(ms)) => bytes.saturating_mul(1000).checked_div(ms).unwrap_or(0),
        _ => 0,
    };
    Quality {
        bad,
        country: text("/location/two_letter_iso_country_code")
            .filter(|c| c.len() == 2 && c.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(str::to_ascii_uppercase),
        asn: text("/location/asn/asn").filter(|asn| !asn.is_empty()).map(str::to_string),
        speed,
    }
}

impl Qualities {
    pub fn parse(json: &str) -> Result<Qualities, DirectoryError> {
        let gateways: Vec<Value> = serde_json::from_str(json).map_err(|e| DirectoryError(e.to_string()))?;
        let by_id = gateways.iter().filter_map(|gateway| {
            let id = gateway.get("identity_key")?.as_str()?;
            Some((id.to_string(), quality(gateway)))
        });
        Ok(Qualities(by_id.collect()))
    }

    pub fn get(&self, id: &str) -> Option<&Quality> {
        self.0.get(id)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("../tests/data/dvpn.json");

    fn ids() -> Vec<String> {
        let sample: Vec<Value> = serde_json::from_str(SAMPLE).unwrap();
        sample.iter().map(|g| g["identity_key"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn the_sample_says_who_is_bad_how_fast_and_where() {
        let (all, ids) = (Qualities::parse(SAMPLE).unwrap(), ids());
        assert_eq!(all.len(), 20);
        let at = |n: usize| all.get(&ids[n]).unwrap();
        // 11 to 13 and 15 cannot resolve, 14 cannot register, 16 fails LP registration, 17 loses its pings.
        let bad: Vec<usize> = (0..20).filter(|n| at(*n).bad).collect();
        assert_eq!(bad, [11, 12, 13, 14, 15, 16, 17]);
        assert_eq!((at(0).country.as_deref(), at(0).asn.as_deref(), at(0).speed), (Some("CH"), Some("AS16276"), 18_016_769));
        // A download that brought nothing, and a gateway with no WireGuard result at all.
        assert_eq!((at(8).speed, at(18).speed, at(19).speed), (0, 0, 0));
        assert!(!at(8).bad && !at(18).bad && !at(19).bad);
    }

    #[test]
    fn what_is_missing_or_null_is_not_known() {
        let all = Qualities::parse(
            r#"[{"identity_key":"a"},
                {"identity_key":"b","location":null,"last_probe":{"outcome":{"wg":null,"lp":null}}},
                {"identity_key":"c","location":{"two_letter_iso_country_code":"","asn":null},
                 "last_probe":{"outcome":{"wg":{"can_register":null,"ping_ips_performance_v4":null}}}},
                {"identity_key":"d","last_probe":{"outcome":{"wg":{"ping_ips_performance_v4":0.75,
                 "downloaded_file_size_bytes_v4":1000,"download_duration_milliseconds_v4":0}}}},
                {}, 3]"#,
        )
        .unwrap();
        assert_eq!(all.len(), 4);
        for id in ["a", "b", "c", "d"] {
            assert_eq!(all.get(id), Some(&Quality::default()), "{id}");
        }
        assert!(Qualities::parse("{}").is_err());
        assert!(Qualities::parse("not json").is_err());
    }
}
