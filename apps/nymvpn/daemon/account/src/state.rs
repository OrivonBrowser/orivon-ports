//! What is kept between runs. It holds secrets: the page seals it.

use serde::{Deserialize, Serialize};
use time::Date;

use crate::secret::Secret;

pub(crate) const VERSION: u32 = 1;

time::serde::format_description!(day, Date, "[year]-[month]-[day]");

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct State {
    pub version: u32,
    #[serde(default)]
    pub account: Option<Credentials>,
    #[serde(default)]
    pub signed_in: bool,
    #[serde(default)]
    pub summary: Option<Cached>,
    #[serde(default)]
    pub pending: Vec<Pending>,
    #[serde(default)]
    pub books: Vec<Book>,
    #[serde(default)]
    pub epochs: Vec<Epoch>,
    #[serde(default)]
    pub expiry_signatures: Vec<ExpirySignatures>,
    #[serde(default)]
    pub upgrade: Option<Upgrade>,
}

impl Default for State {
    fn default() -> Self {
        State {
            version: VERSION,
            account: None,
            signed_in: false,
            summary: None,
            pending: Vec::new(),
            books: Vec::new(),
            epochs: Vec::new(),
            expiry_signatures: Vec::new(),
            upgrade: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Credentials {
    pub key: Secret,
    pub device_key: Secret,
    /// The words, which open the account's page on nym.com. None in a state kept before they were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Secret>,
    /// The person gave the words, so they have them. Without it the account was made for them, and they may have seen its words nowhere.
    #[serde(default, skip_serializing_if = "is_false")]
    pub typed: bool,
}

impl Credentials {
    pub fn made(&self) -> bool {
        self.words.is_some() && !self.typed
    }
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// The last summary Nym gave.
#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Cached {
    pub status: String,
    pub until: Option<String>,
    pub kind: Option<String>,
    pub used_gb: f64,
    pub limit_gb: f64,
    pub resets_on: Option<String>,
    pub usage_unknown: bool,
}

/// A request for tickets Nym has not answered with a book yet.
#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Pending {
    /// Absent when the answer to the request was lost.
    pub id: Option<String>,
    pub kind: String,
    #[serde(with = "day")]
    pub expiration: Date,
    pub request_info: Secret,
    /// How often its shares did not open.
    #[serde(default)]
    pub bad_shares: u8,
    /// Unix seconds by Nym's clock.
    #[serde(default)]
    pub asked_at: i64,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Book {
    pub kind: String,
    pub epoch: u64,
    #[serde(with = "day")]
    pub expiration: Date,
    pub spent: u64,
    pub wallet: Secret,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Epoch {
    pub id: u64,
    pub master_key: String,
    pub coin_signatures: serde_json::Value,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct ExpirySignatures {
    pub epoch: u64,
    #[serde(with = "day")]
    pub expiration: Date,
    pub signatures: serde_json::Value,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(crate) struct Upgrade {
    pub token: Secret,
    /// Unix seconds.
    pub expires: i64,
}
