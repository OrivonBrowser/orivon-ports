//! Nym's short-lived tokens. The members are written in alphabetical order, with no spaces.

use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use serde::Serialize;

use crate::keys::{AccountKeys, DeviceKey};

/// Seconds after `iat` the token stays good: `exp` is this lifetime, not a time.
const LIFETIME: i64 = 30;

#[derive(Serialize)]
struct Header {
    alg: &'static str,
    typ: &'static str,
}

#[derive(Serialize)]
struct Claims<'a> {
    exp: i64,
    iat: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pubkey: Option<&'a str>,
    sub: &'a str,
}

fn part<T: Serialize>(value: &T) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(serde_json::to_vec(value).unwrap_or_default())
}

fn token(alg: &'static str, claims: &Claims, sign: impl FnOnce(&[u8]) -> [u8; 64]) -> String {
    let signed = format!("{}.{}", part(&Header { alg, typ: "JWT" }), part(claims));
    let signature = BASE64_URL_SAFE_NO_PAD.encode(sign(signed.as_bytes()));
    format!("{signed}.{signature}")
}

pub(crate) fn account_token(keys: &AccountKeys, iat: i64) -> String {
    let claims = Claims { exp: LIFETIME, iat, pubkey: Some(&keys.public_b58), sub: &keys.address };
    token("ES256K", &claims, |bytes| keys.sign(bytes))
}

pub(crate) fn device_token(device: &DeviceKey, iat: i64) -> String {
    let identity = device.identity();
    let claims = Claims { exp: LIFETIME, iat, pubkey: None, sub: &identity };
    token("ECDSA", &claims, |bytes| device.sign(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const IAT: i64 = 1722535718;

    #[test]
    fn the_account_token_vector() {
        let keys = AccountKeys::from_passphrase("kiwi ketchup mix canvas curve ribbon congress method feel frozen act annual aunt comfort side joy mesh palace tennis cannon orange name tortoise piece").unwrap();
        assert_eq!(account_token(&keys, IAT), "eyJhbGciOiJFUzI1NksiLCJ0eXAiOiJKV1QifQ.eyJleHAiOjMwLCJpYXQiOjE3MjI1MzU3MTgsInB1YmtleSI6IndneFpTM25CbWJBd2Nud0FpTnlDTjE5dWNTZHo5cVdkUXlidDJyYWtQVUhyIiwic3ViIjoibjE4Y2phemx4dTd0ODZzODV3YWwzbTdobms4ZXE3cGNmYWtoZHE1MyJ9.qxwY96D-vzMxHWZ840_l6YVDeuZeEkYqz2FaPS8ROztEqipXWCYUi8M1YTH1ZUuNyjgDAMS3NAM3hYvY09ODWQ");
    }

    #[test]
    fn the_device_token_vector() {
        let bytes = bs58::decode("9JqXnPvTrWkq1Yq66d8GbXrcz5eryAhPZvZ46cEsBPUY").into_vec().unwrap();
        let device = DeviceKey::from_bytes(&bytes).unwrap();
        assert_eq!(device.identity(), "4SPdxfBYsuARBw6REQQa5vFiKcvmYiet9sSWqb751i3Z");
        assert_eq!(device_token(&device, IAT), "eyJhbGciOiJFQ0RTQSIsInR5cCI6IkpXVCJ9.eyJleHAiOjMwLCJpYXQiOjE3MjI1MzU3MTgsInN1YiI6IjRTUGR4ZkJZc3VBUkJ3NlJFUVFhNXZGaUtjdm1ZaWV0OXNTV3FiNzUxaTNaIn0.wSd8y1QdqOVYLf2uTMlnymmiIPQwpxXWd2QvPZ-XqV8O1PNiurQO5JPU65SnaOfggJVA5pnAgZLbj9ciOJKIDg");
    }
}
