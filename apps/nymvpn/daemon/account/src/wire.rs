//! The JSON Nym's API answers with, as much of it as is read. Casing is mixed: follow each type.

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Health {
    pub timestamp_utc: String,
}

#[derive(Deserialize)]
pub(crate) struct AccountInfo {
    pub status: String,
}

#[derive(Deserialize)]
pub(crate) struct SubscriptionInfo {
    pub valid_until_utc: String,
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Subscriptions {
    #[serde(default)]
    pub active: Option<SubscriptionInfo>,
}

#[derive(Deserialize)]
pub(crate) struct Devices {
    pub remaining: u64,
}

#[derive(Deserialize)]
pub(crate) struct FairUsage {
    #[serde(rename = "usedGB", default)]
    pub used_gb: f64,
    #[serde(rename = "limitGB", default)]
    pub limit_gb: f64,
    #[serde(rename = "resetsOnUtc", default)]
    pub resets_on: Option<String>,
    #[serde(rename = "dataUnavailable", default)]
    pub data_unavailable: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pub account: AccountInfo,
    pub subscription: Subscriptions,
    pub devices: Devices,
    pub fair_usage: FairUsage,
    #[serde(default)]
    pub active_device: Option<serde_json::Value>,
}

#[derive(Deserialize)]
pub(crate) struct ErrorBody {
    #[serde(default)]
    pub message: String,
    #[serde(rename = "codeReferenceId", default)]
    pub code_reference: Option<String>,
    #[serde(default)]
    pub status: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Items {
    #[serde(default)]
    pub items: Vec<ZkNym>,
}

#[derive(Deserialize)]
pub(crate) struct ZkNym {
    pub id: String,
    pub ticketbook_type: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub blinded_shares: Option<serde_json::Value>,
    #[serde(default)]
    pub upgrade_mode: Option<UpgradeMode>,
}

#[derive(Deserialize)]
pub(crate) struct UpgradeMode {
    pub upgrade_mode_jwt: String,
}

#[derive(Deserialize)]
pub(crate) struct Shares {
    #[serde(rename = "epochId")]
    pub epoch_id: u64,
    pub shares: Vec<Share>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Share {
    pub node_index: u64,
    pub bs58_encoded_share: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PartialKeys {
    pub epoch_id: u64,
    pub keys: Vec<PartialKey>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PartialKey {
    pub node_index: u64,
    pub bs58_encoded_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MasterKey {
    pub epoch_id: u64,
    pub bs58_encoded_key: String,
}

#[derive(Deserialize)]
pub(crate) struct Signatures {
    pub signatures: serde_json::Value,
}
