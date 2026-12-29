//! Nym, played by one object: it checks tokens and signatures, issues real threshold signatures and
//! can be told to fail the ways the real one does.

#![allow(dead_code)]

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use base64::prelude::{Engine, BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD};
use k256::ecdsa::signature::Verifier;
use nym_compact_ecash::scheme::keygen::{KeyPairAuth, SecretKeyAuth};
use nym_compact_ecash::scheme::withdrawal::WithdrawalRequest;
use nym_compact_ecash::tests::helpers::{generate_coin_indices_signatures, generate_expiration_date_signatures};
use nym_compact_ecash::{
    aggregate_verification_keys, ecash_parameters, issue, ttp_keygen, Base58, PublicKeyUser, VerificationKeyAuth,
};
use nym_crypto::asymmetric::ed25519;
use nym_ecash_time::EcashTime;
use nym_credentials_interface::TicketType;
use nymvpn_account::{Account, Error, Http, Offline, Request, Response, Store, Tended};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use time::format_description::well_known::{Rfc2822, Rfc3339};
use time::{Date, Month, OffsetDateTime};

pub const PASSPHRASE: &str = "range mystery picture decline olympic acoustic lesson quick rebuild panda royal fold start leader egg hammer width olympic worry length crawl couch link mobile";
pub const ADDRESS: &str = "n1sslaag27wfydyrvyua72hg5e0vteglxrs8nw3c";
pub const OTHER_PASSPHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const EPOCH: u64 = 7;
/// Codes the stand-in takes, once each.
pub const CODES: [&str; 2] = ["Free-Month-1", "Free-Month-2"];

/// Ends the test program when a test outlives it. A thread stuck on a lock never lets a timer of the
/// runtime fire, so this one is real time on a thread of its own.
pub struct Bound(std::sync::mpsc::Sender<()>);

pub fn bound() -> Bound {
    let name = std::thread::current().name().unwrap_or("a test").to_string();
    let (done, waiting) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if waiting.recv_timeout(std::time::Duration::from_secs(180)) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            eprintln!("{name} did not end in 180 s");
            std::process::abort();
        }
    });
    Bound(done)
}

pub struct Order {
    pub id: String,
    pub kind: String,
    request: WithdrawalRequest,
    user: PublicKeyUser,
    pub expiration: Date,
    pub deleted: bool,
}

/// What the next answers are.
#[derive(Default)]
pub struct Plan {
    pub offline: bool,
    /// Takes the next request for tickets, then loses the answer.
    pub lose_post_answer: bool,
    /// Polls answered `pending` before `active`.
    pub pending_polls: usize,
    /// The first so many requests are never issued.
    pub stuck: usize,
    pub post_status: Option<(u16, Option<String>, String)>,
    pub account_missing: bool,
    pub no_subscription: bool,
    /// Shares that cannot be opened.
    pub bad_shares: bool,
    /// The sign out is never answered.
    pub hang_patch: bool,
    /// The registration of the device is not answered.
    pub offline_register: bool,
    pub devices_remaining: u64,
    /// The server's clock, ahead of this one by so many seconds.
    pub ahead: i64,
    /// Accounts exist only once a code made them or a test put them in `accounts`.
    pub strict_accounts: bool,
    /// Takes the next code, then loses the answer.
    pub lose_code_answer: bool,
    /// The network goes right after a code is taken.
    pub offline_after_code: bool,
    /// What the next codes are answered with, and nothing is taken.
    pub code_status: Option<u16>,
}

pub struct Nym {
    signers: Vec<KeyPairAuth>,
    pub master: VerificationKeyAuth,
    pub plan: Mutex<Plan>,
    pub orders: Mutex<Vec<Order>>,
    pub log: Mutex<Vec<String>>,
    pub device: Mutex<Option<String>>,
    pub accounts: Mutex<HashSet<String>>,
    /// Codes that still work.
    pub codes: Mutex<HashSet<String>>,
    /// The address each spent code went to.
    pub spent: Mutex<Vec<(String, String)>>,
    /// Looked at when a code arrives, into `seen_at_code`.
    pub disk: Mutex<Option<Arc<Disk>>>,
    pub seen_at_code: Mutex<Option<Value>>,
    /// A clock that a paused runtime moves.
    began: (OffsetDateTime, tokio::time::Instant),
}

impl Nym {
    pub fn new() -> Arc<Self> {
        let signers = ttp_keygen(2, 3).unwrap();
        let keys: Vec<_> = signers.iter().map(|signer| signer.verification_key()).collect();
        let master = aggregate_verification_keys(&keys, Some(&[1, 2, 3])).unwrap();
        Arc::new(Nym {
            signers,
            master,
            plan: Mutex::new(Plan { devices_remaining: 10, ..Plan::default() }),
            orders: Default::default(),
            log: Default::default(),
            device: Default::default(),
            accounts: Default::default(),
            codes: Mutex::new(CODES.iter().map(|code| code.to_string()).collect()),
            spent: Default::default(),
            disk: Default::default(),
            seen_at_code: Default::default(),
            began: (OffsetDateTime::now_utc(), tokio::time::Instant::now()),
        })
    }

    /// `POST public/v1/...` with the ids cut out, one per request.
    pub fn count(&self, start: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|line| line.starts_with(start)).count()
    }

    pub fn posts(&self) -> usize {
        self.log.lock().unwrap().iter().filter(|line| line.starts_with("POST") && line.ends_with("/zknym")).count()
    }

    fn wall(&self) -> OffsetDateTime {
        self.began.0 + self.began.1.elapsed()
    }

    fn now(&self) -> OffsetDateTime {
        self.wall() + time::Duration::seconds(self.plan.lock().unwrap().ahead)
    }

    fn check_token(&self, request: &Request) -> Result<(), Response> {
        let Some((_, value)) = request.headers.iter().find(|(name, _)| name.ends_with("authorization")) else {
            return Ok(());
        };
        let token = value.strip_prefix("Bearer ").expect("bearer");
        let claims: Value = serde_json::from_slice(&BASE64_URL_SAFE_NO_PAD.decode(token.split('.').nth(1).unwrap()).unwrap()).unwrap();
        if (claims["iat"].as_i64().unwrap() - self.now().unix_timestamp()).abs() > 20 {
            return Err(self.refuse(401, "access_denied", "jwt is expired", None));
        }
        Ok(())
    }

    fn answer(&self, status: u16, body: Value) -> Response {
        Response { status, date: Some(self.now().format(&Rfc2822).unwrap()), retry_after: None, body: body.to_string() }
    }

    fn refuse(&self, status: u16, class: &str, message: &str, code: Option<&str>) -> Response {
        self.answer(status, json!({ "message": message, "status": class, "codeReferenceId": code }))
    }

    fn take_code(&self, code: &str, address: &str) -> Result<Response, Offline> {
        *self.seen_at_code.lock().unwrap() = self.disk.lock().unwrap().as_ref().map(|disk| disk.last());
        // taken out first, as for the tickets: `refuse` locks the plan again
        let planned = self.plan.lock().unwrap().code_status;
        if let Some(status) = planned {
            return Ok(self.refuse(status, "error", &format!("no, not {code}"), None));
        }
        if !self.codes.lock().unwrap().remove(code) {
            return Ok(self.refuse(403, "error", &format!("{code} is not a code"), None));
        }
        self.spent.lock().unwrap().push((code.to_string(), address.to_string()));
        self.accounts.lock().unwrap().insert(address.to_string());
        let mut plan = self.plan.lock().unwrap();
        plan.no_subscription = false;
        plan.offline |= std::mem::take(&mut plan.offline_after_code);
        if std::mem::take(&mut plan.lose_code_answer) {
            return Err(Offline("the answer was lost".into()));
        }
        drop(plan);
        Ok(self.answer(200, json!({})))
    }

    fn summary(&self) -> Value {
        let until = (self.wall() + time::Duration::days(30)).format(&Rfc3339).unwrap();
        let plan = self.plan.lock().unwrap();
        let active = (!plan.no_subscription).then(|| json!({ "valid_until_utc": until, "kind": "freepass", "status": "active" }));
        json!({
            "account": { "status": "active", "account_addr": ADDRESS },
            "subscription": { "isActive": active.is_some(), "active": active, "pending": null },
            "devices": { "active": 0, "max": 10, "remaining": plan.devices_remaining },
            "fairUsage": { "usedGB": 1, "limitGB": 2000, "resetsOnUtc": null },
            "activeDevice": self.device.lock().unwrap().as_ref().map(|id| json!({ "device_identity_key": id })),
        })
    }

    fn zk_nym(&self, order: &Order, status: &str) -> Value {
        if status != "active" {
            return json!({ "id": order.id, "ticketbook_type": order.kind, "status": status, "blinded_shares": null });
        }
        let shares: Vec<Value> = self
            .signers
            .iter()
            .enumerate()
            .map(|(i, signer)| {
                let signed = issue(signer.secret_key(), order.user, &order.request, order.expiration.ecash_unix_timestamp(), kind_number(&order.kind)).unwrap();
                let share = if self.plan.lock().unwrap().bad_shares { "1111".to_string() } else { signed.to_bs58() };
                json!({ "nodeIndex": i + 1, "bs58EncodedShare": share })
            })
            .collect();
        json!({ "id": order.id, "ticketbook_type": order.kind, "status": status, "blinded_shares": { "epochId": EPOCH, "shares": shares } })
    }

    fn public_data(&self, name: &str, query: &str) -> Value {
        let secrets: Vec<&SecretKeyAuth> = self.signers.iter().map(|signer| signer.secret_key()).collect();
        let keys: Vec<_> = self.signers.iter().map(|signer| signer.verification_key()).collect();
        match name {
            "master-verification-key" => json!({ "epochId": EPOCH, "bs58EncodedKey": self.master.to_bs58() }),
            "partial-verification-keys" => json!({ "epochId": EPOCH, "keys": keys.iter().enumerate()
                .map(|(i, key)| json!({ "nodeIndex": i + 1, "bs58EncodedKey": key.to_bs58() })).collect::<Vec<_>>() }),
            "aggregated-coin-indices-signatures" => {
                let signatures = generate_coin_indices_signatures(ecash_parameters(), &secrets, &keys, &self.master, &[1, 2, 3]).unwrap();
                let signatures: Vec<_> = signatures.iter().enumerate().map(|(index, signature)| json!({ "signature": signature, "index": index })).collect();
                json!({ "signatures": { "epoch_id": EPOCH, "signatures": signatures } })
            }
            "aggregated-expiration-date-signatures" => {
                let text = query.split("expiration-date=").nth(1).unwrap();
                let parts: Vec<i64> = text.split('-').map(|part| part.parse().unwrap()).collect();
                let date = Date::from_calendar_date(parts[0] as i32, Month::try_from(parts[1] as u8).unwrap(), parts[2] as u8).unwrap();
                let expiry = date.ecash_unix_timestamp();
                let signatures = generate_expiration_date_signatures(expiry, &secrets, &keys, &self.master, &[1, 2, 3]).unwrap();
                let total = signatures.len() as u32;
                let signatures: Vec<_> = signatures.iter().enumerate().map(|(i, signature)| {
                    json!({ "signature": signature, "expiration_timestamp": expiry, "spending_timestamp": expiry - (total - i as u32 - 1) * 86400 })
                }).collect();
                json!({ "signatures": { "epoch_id": EPOCH, "expiration_date": text, "signatures": signatures } })
            }
            other => panic!("no such directory entry {other}"),
        }
    }

    fn route(&self, request: &Request) -> Result<Response, Offline> {
        let url = request.url.split("/api/public/v1/").nth(1).expect("a path");
        let (path, query) = url.split_once('?').unwrap_or((url, ""));
        let parts: Vec<&str> = path.split('/').collect();
        self.log.lock().unwrap().push(format!("{} {path}", request.method));
        if self.plan.lock().unwrap().offline {
            return Err(Offline("no network".into()));
        }
        if path == "health" {
            return Ok(self.answer(200, json!({ "status": "ok", "timestampUtc": self.now().format(&Rfc3339).unwrap() })));
        }
        if let ["directory", "zk-nyms", "ticketbook", name] = parts[..] {
            return Ok(self.answer(200, self.public_data(name, query)));
        }
        if let Err(refused) = self.check_token(request) {
            return Ok(refused);
        }
        let body: Value = request.body.as_deref().map(|text| serde_json::from_str(text).unwrap()).unwrap_or(Value::Null);
        if path == "freepass/redeem" {
            assert!(request.headers.iter().all(|(name, _)| !name.ends_with("authorization")), "no token");
            let address = owner(&body);
            return self.take_code(body["redemption_code"].as_str().unwrap(), &address);
        }
        let plan = self.plan.lock().unwrap();
        let unknown = plan.account_missing
            || (plan.strict_accounts && parts.len() > 1 && !self.accounts.lock().unwrap().contains(parts[1]));
        drop(plan);
        if unknown {
            return Ok(self.refuse(403, "access_denied", "Account not found", None));
        }
        if let ["account", address, "freepass"] = parts[..] {
            assert!(request.headers.iter().any(|(name, _)| *name == "authorization"), "the account token");
            return self.take_code(body["code"].as_str().unwrap(), address);
        }
        Ok(match (request.method, &parts[..]) {
            ("GET", ["account", _, "summary"]) | ("GET", ["account", _, "device", _, "summary"]) => self.answer(200, self.summary()),
            ("POST", ["account", _, "device"]) => {
                if self.plan.lock().unwrap().offline_register {
                    return Err(Offline("lost".into()));
                }
                let identity = body["deviceIdentityKey"].as_str().unwrap();
                let signature = BASE64_STANDARD.decode(body["signature"].as_str().unwrap()).unwrap();
                ed25519::PublicKey::from_base58_string(identity).unwrap()
                    .verify(Sha256::digest(identity.as_bytes()), &ed25519::Signature::from_bytes(&signature).unwrap())
                    .expect("registration signature");
                *self.device.lock().unwrap() = Some(identity.to_string());
                self.answer(200, json!({ "device_identity_key": identity, "status": "active" }))
            }
            ("PATCH", ["account", _, "device", _]) => {
                assert_eq!(body["status"], "delete_me");
                *self.device.lock().unwrap() = None;
                self.answer(200, json!({ "status": "delete_me" }))
            }
            ("GET", ["account", _, "device", _, "zknym"]) => {
                let orders = self.orders.lock().unwrap();
                let items: Vec<_> = orders.iter().filter(|order| !order.deleted)
                    .map(|order| json!({ "id": order.id, "ticketbook_type": order.kind, "status": "active" })).collect();
                self.answer(200, json!({ "totalItems": items.len(), "items": items }))
            }
            ("POST", ["account", _, "device", _, "zknym"]) => {
                // taken out first: an `if let` on the guard would hold it while `refuse` locks it again
                let planned = self.plan.lock().unwrap().post_status.clone();
                if let Some((status, retry_after, code)) = planned {
                    let mut response = self.refuse(status, "error", "no", Some(&code));
                    response.retry_after = retry_after;
                    return Ok(response);
                }
                let mut orders = self.orders.lock().unwrap();
                let day: Vec<u32> = body["expirationDate"].as_str().unwrap().split('-').map(|part| part.parse().unwrap()).collect();
                let order = Order {
                    id: format!("order-{}", orders.len() + 1),
                    kind: body["ticketbookType"].as_str().unwrap().to_string(),
                    request: WithdrawalRequest::try_from_bs58(body["withdrawalRequest"].as_str().unwrap()).unwrap(),
                    user: PublicKeyUser::from_base58_string(body["ecashPubkey"].as_str().unwrap()).unwrap(),
                    expiration: Date::from_calendar_date(day[0] as i32, Month::try_from(day[1] as u8).unwrap(), day[2] as u8).unwrap(),
                    deleted: false,
                };
                let answer = json!({ "id": order.id, "ticketbook_type": order.kind, "status": "pending", "blinded_shares": null });
                orders.push(order);
                if std::mem::take(&mut self.plan.lock().unwrap().lose_post_answer) {
                    return Err(Offline("the answer was lost".into()));
                }
                self.answer(200, answer)
            }
            ("GET", ["account", _, "device", _, "zknym", id]) => {
                let orders = self.orders.lock().unwrap();
                match orders.iter().position(|order| order.id == *id && !order.deleted) {
                    Some(at) => {
                        let order = &orders[at];
                        let mut plan = self.plan.lock().unwrap();
                        let status = if plan.pending_polls > 0 || at < plan.stuck { "pending" } else { "active" };
                        plan.pending_polls = plan.pending_polls.saturating_sub(1);
                        drop(plan);
                        self.answer(200, self.zk_nym(order, status))
                    }
                    None => self.refuse(404, "error", "not found", None),
                }
            }
            ("DELETE", ["account", _, "device", _, "zknym", id]) => {
                if let Some(order) = self.orders.lock().unwrap().iter_mut().find(|order| order.id == *id) {
                    order.deleted = true;
                }
                self.answer(200, json!({ "status": "ok" }))
            }
            other => panic!("unexpected request {other:?}"),
        })
    }
}

/// Checks the ownership signature of a code sent with no account, and gives the address it names.
fn owner(body: &Value) -> String {
    let public = bs58::decode(body["pub_key"].as_str().unwrap()).into_vec().unwrap();
    let address = body["account_addr"].as_str().unwrap();
    let hash = ripemd::Ripemd160::digest(Sha256::digest(&public));
    assert_eq!(address, bech32::encode::<bech32::Bech32>(bech32::Hrp::parse("n").unwrap(), &hash).unwrap());
    let signature = BASE64_URL_SAFE_NO_PAD.decode(body["signature_base64"].as_str().unwrap()).expect("base64url, no padding");
    let signature = k256::ecdsa::Signature::from_slice(&signature).unwrap();
    k256::ecdsa::VerifyingKey::from_sec1_bytes(&public).unwrap().verify(address.as_bytes(), &signature).expect("ownership signature");
    address.to_string()
}

fn kind_number(kind: &str) -> u8 {
    match kind {
        "v1-wireguard-entry" => 2,
        "v1-wireguard-exit" => 3,
        other => panic!("unexpected kind {other}"),
    }
}

pub struct Wire(pub Arc<Nym>);

#[async_trait]
impl Http for Wire {
    fn now(&self) -> OffsetDateTime {
        self.0.wall()
    }

    async fn send(&self, request: Request) -> Result<Response, Offline> {
        if request.method == "PATCH" && self.0.plan.lock().unwrap().hang_patch {
            std::future::pending::<()>().await;
        }
        self.0.route(&request)
    }
}

#[derive(Default)]
pub struct Disk {
    pub saved: Mutex<Vec<Value>>,
    pub broken: Mutex<bool>,
}

impl Disk {
    pub fn last(&self) -> Value {
        self.saved.lock().unwrap().last().cloned().expect("something saved")
    }
}

#[async_trait]
impl Store for Disk {
    async fn save(&self, account: &Value) -> Result<(), Offline> {
        if *self.broken.lock().unwrap() {
            return Err(Offline("disk full".into()));
        }
        self.saved.lock().unwrap().push(account.clone());
        Ok(())
    }
}

pub fn open(nym: &Arc<Nym>, disk: &Arc<Disk>, saved: Option<Value>) -> Account {
    Account::open(saved, Arc::new(Wire(nym.clone())), disk.clone()).expect("open")
}

/// One look at a kind: how many tickets are held, or why there are none.
pub async fn look(account: &Account, kind: TicketType) -> Result<u64, Error> {
    match account.tend(kind).await {
        Tended { ready: false, trouble: Some(error), .. } => Err(error),
        tended => Ok(tended.held),
    }
}

/// Looks for `how_long`, each time when the last look said to.
pub async fn keep_looking(account: &Account, kind: TicketType, how_long: std::time::Duration) -> Tended {
    let until = tokio::time::Instant::now() + how_long;
    loop {
        let tended = account.tend(kind).await;
        match tended.again {
            Some(again) if tokio::time::Instant::now() + again < until => tokio::time::sleep(again).await,
            _ => return tended,
        }
    }
}

pub async fn signed_in() -> (Arc<Nym>, Arc<Disk>, Account) {
    let nym = Nym::new();
    let disk = Arc::new(Disk::default());
    let account = open(&nym, &disk, None);
    account.login(PASSPHRASE).await.expect("login");
    (nym, disk, account)
}
