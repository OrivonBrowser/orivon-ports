//! The ticket arithmetic: asking for a book, opening Nym's answer, spending a ticket.

use nym_credentials_interface::{
    aggregate_wallets, ecash_parameters, issue_verify, withdrawal_request, AnnotatedCoinIndexSignature,
    AnnotatedExpirationDateSignature, Base58, BandwidthCredential, BlindedSignature, CredentialSpendingData,
    NymPayInfo, PayInfo, RequestInfo, TicketType, VerificationKeyAuth, WalletSignatures,
};
use nym_ecash_time::EcashTime;
use serde::Deserialize;
use time::{Date, OffsetDateTime};

use crate::error::{failed, Error};
use crate::keys::AccountKeys;
use crate::secret::Secret;
use crate::wire::{PartialKeys, Shares};

pub(crate) const PER_BOOK: u64 = 50;
pub(crate) const BAD_SHARES: &str = "Nym's ticket shares do not check out";
/// A book is asked for to end this many days after today.
const VALIDITY_AFTER_TODAY: i64 = 6;

pub(crate) struct Asked {
    pub withdrawal: String,
    pub ecash_public_key: String,
    pub expiration: Date,
    pub request_info: Secret,
}

pub(crate) fn ask(keys: &AccountKeys, kind: TicketType, now: OffsetDateTime) -> Result<Asked, Error> {
    let expiration = now.date() + time::Duration::days(VALIDITY_AFTER_TODAY);
    let pair = keys.ecash();
    let (request, info) = withdrawal_request(pair.secret_key(), expiration.ecash_unix_timestamp(), kind.encode())
        .map_err(|_| failed("the ticket request could not be made"))?;
    Ok(Asked {
        withdrawal: request.to_bs58(),
        ecash_public_key: pair.public_key().to_base58_string(),
        expiration,
        request_info: Secret::new(info.to_bs58()),
    })
}

/// Checks and unblinds every share, and joins them into the book's wallet. Fails when the shares
/// answer another request than `request_info`.
pub(crate) fn open(
    keys: &AccountKeys,
    request_info: &Secret,
    shares: &Shares,
    partial: &PartialKeys,
    master: &VerificationKeyAuth,
) -> Result<Secret, Error> {
    let bad = || failed(BAD_SHARES);
    let info = RequestInfo::try_from_bs58(request_info.expose()).map_err(|_| bad())?;
    let pair = keys.ecash();
    let mut wallets = Vec::with_capacity(shares.shares.len());
    for share in &shares.shares {
        let key = partial.keys.iter().find(|key| key.node_index == share.node_index).ok_or_else(bad)?;
        let key = VerificationKeyAuth::try_from_bs58(&key.bs58_encoded_key).map_err(|_| bad())?;
        let blinded = BlindedSignature::try_from_bs58(&share.bs58_encoded_share).map_err(|_| bad())?;
        let wallet = issue_verify(&key, pair.secret_key(), &blinded, &info, share.node_index).map_err(|_| bad())?;
        wallets.push(wallet);
    }
    let wallet = aggregate_wallets(master, pair.secret_key(), &wallets, &info).map_err(|_| bad())?;
    Ok(Secret::new(wallet.into_wallet_signatures().to_bs58()))
}

#[derive(Deserialize)]
struct CoinSignatures {
    signatures: Vec<AnnotatedCoinIndexSignature>,
}

#[derive(Deserialize)]
struct DateSignatures {
    signatures: Vec<AnnotatedExpirationDateSignature>,
}

pub(crate) struct Spend<'a> {
    pub wallet: &'a Secret,
    pub epoch: u64,
    pub spent: u64,
    pub master_key: &'a str,
    pub coin_signatures: &'a serde_json::Value,
    pub date_signatures: &'a serde_json::Value,
    pub gateway: [u8; 32],
}

/// The ticket number `spent`, made out to the gateway.
pub(crate) fn spend(keys: &AccountKeys, ticket: Spend, now: OffsetDateTime) -> Result<BandwidthCredential, Error> {
    let bad = || failed("the stored ticket book cannot be spent");
    let wallet = WalletSignatures::try_from_bs58(ticket.wallet.expose()).map_err(|_| bad())?;
    let master = VerificationKeyAuth::try_from_bs58(ticket.master_key).map_err(|_| bad())?;
    let coins = CoinSignatures::deserialize(ticket.coin_signatures).map_err(|_| bad())?;
    let dates = DateSignatures::deserialize(ticket.date_signatures).map_err(|_| bad())?;
    let pay_info: PayInfo = NymPayInfo::generate(ticket.gateway, now).into();
    let spend_date = now.date();
    let payment = wallet
        .spend(
            ecash_parameters(),
            &master,
            keys.ecash().secret_key(),
            &pay_info,
            ticket.spent,
            1,
            &dates.signatures,
            &coins.signatures,
            spend_date.ecash_unix_timestamp(),
        )
        .map_err(|_| bad())?;
    Ok(CredentialSpendingData { payment, pay_info, spend_date, epoch_id: ticket.epoch }.into())
}
