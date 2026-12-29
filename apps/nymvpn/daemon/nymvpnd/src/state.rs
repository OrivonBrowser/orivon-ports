//! The state text the page keeps: `{ "version": 1, "account": ..., "link": ... }`. The account part is the account
//! crate's, the link part a registration.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::control::{lock, Offline, Page};

const VERSION: u64 = 1;

#[derive(Default)]
struct Parts {
    account: Value,
    link: Value,
}

pub struct Keeper {
    page: Arc<Page>,
    parts: Mutex<Parts>,
    /// One save at a time, so that the last one the page gets is the newest.
    saving: tokio::sync::Mutex<()>,
}

impl Keeper {
    pub fn new(page: Arc<Page>) -> Self {
        Self { page, parts: Mutex::default(), saving: tokio::sync::Mutex::default() }
    }

    /// Reads a saved text. One that does not parse, or of another version, is nothing at all.
    pub fn load(&self, text: Option<&str>) -> (Option<Value>, Option<Value>) {
        let mut state = text
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .filter(|state| state.get("version").and_then(Value::as_u64) == Some(VERSION))
            .unwrap_or_default();
        let mut take = |name: &str| state.get_mut(name).map(Value::take).unwrap_or_default();
        let (account, link) = (take("account"), take("link"));
        *lock(&self.parts) = Parts { account: account.clone(), link: link.clone() };
        let some = |value: Value| (!value.is_null()).then_some(value);
        (some(account), some(link))
    }

    pub fn link(&self) -> Option<Value> {
        Some(lock(&self.parts).link.clone()).filter(|link| !link.is_null())
    }

    pub async fn save_account(&self, account: Value) -> Result<(), Offline> {
        self.save(|parts| parts.account = account).await
    }

    pub async fn save_link(&self, link: Value) -> Result<(), Offline> {
        self.save(|parts| parts.link = link).await
    }

    pub async fn clear(&self) -> Result<(), Offline> {
        self.save(|parts| *parts = Parts::default()).await
    }

    async fn save(&self, change: impl FnOnce(&mut Parts)) -> Result<(), Offline> {
        let _one = self.saving.lock().await;
        let text = {
            let mut parts = lock(&self.parts);
            change(&mut parts);
            json!({ "version": VERSION, "account": parts.account, "link": parts.link }).to_string()
        };
        self.page.save(text).await
    }
}
