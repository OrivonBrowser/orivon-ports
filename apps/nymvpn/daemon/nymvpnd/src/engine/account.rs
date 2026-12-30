//! Signing in and out, and reading the account again.

use std::sync::Arc;

use tokio::{task::AbortHandle, time::Instant};

use super::{loggable, Engine, Parts};
use crate::{backend::Fail, control::lock};

/// An account id as far as it is logged.
fn short(id: Option<&str>) -> String {
    id.unwrap_or("").chars().take(8).collect()
}

impl Engine {
    pub(super) async fn init(self: &Arc<Self>, state: Option<&str>) -> bool {
        // A second page asks again: what runs stays.
        if let Ok(parts) = self.parts() {
            return self.read_view(&parts).await;
        }
        let (account, _) = self.keeper.load(state);
        let (account, link) = self.backend.open(account);
        let parts = Parts { account, link };
        lock(&self.inner).parts = Some(parts.clone());
        let signed_in = self.read_view(&parts).await;
        self.page.log("info", if signed_in { "started, signed in" } else { "started, signed out" });
        if signed_in {
            self.keep_stock();
        }
        let engine = Arc::downgrade(self);
        let every = self.timings.refresh_every;
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                let Some(engine) = engine.upgrade() else { break };
                if lock(&engine.inner).view.signed_in {
                    let _ = engine.refresh().await;
                }
            }
        });
        signed_in
    }

    /// Reads what the account knows, with no network, and says whether it is signed in.
    pub(super) async fn read_view(&self, parts: &Parts) -> bool {
        let view = parts.account.view().await;
        let signed_in = view.signed_in;
        lock(&self.inner).view = view;
        signed_in
    }

    fn set_checking(&self, checking: bool) {
        lock(&self.inner).checking = checking;
        self.publish();
    }

    pub(super) async fn login(self: &Arc<Self>, passphrase: &str, made: bool) -> Result<(), Fail> {
        let parts = self.parts()?;
        let _turn = self.account_turn.lock().await;
        // What runs belongs to whoever was signed in before.
        self.disconnect();
        self.stop_spending();
        lock(&self.inner).blocked = false;
        self.set_checking(true);
        let began = Instant::now();
        let result = parts.account.login(passphrase, made).await;
        let signed_in = self.read_view(&parts).await;
        // A registration belongs to the sign in it was made under.
        if result.is_ok() || !signed_in {
            let _ = self.keeper.save_link(serde_json::Value::Null).await;
        }
        let id = short(lock(&self.inner).view.id.as_deref());
        match &result {
            Ok(()) => self.page.log("info", format!("signed in as {id} in {} ms", began.elapsed().as_millis())),
            Err(fail) => self.page.log("warn", format!("sign-in failed: {}: {}", fail.code, loggable(&fail.words))),
        }
        lock(&self.inner).refreshed = Some(Instant::now());
        self.set_checking(false);
        if signed_in {
            // Ahead of the first Connect, which waits for them if it comes sooner.
            self.keep_stock();
        }
        result
    }

    /// A code for free time. On the account in use it leaves a running tunnel and its registration alone.
    pub(super) async fn redeem(self: &Arc<Self>, code: &str) -> Result<bool, Fail> {
        let parts = self.parts()?;
        let _turn = self.account_turn.lock().await;
        let was_signed_in = lock(&self.inner).view.signed_in;
        if !was_signed_in {
            self.disconnect();
            self.stop_spending();
            lock(&self.inner).blocked = false;
        }
        self.set_checking(true);
        let result = parts.account.redeem(code).await;
        let signed_in = self.read_view(&parts).await;
        if !was_signed_in {
            let _ = self.keeper.save_link(serde_json::Value::Null).await;
        }
        match &result {
            Ok(made) => {
                let id = short(lock(&self.inner).view.id.as_deref());
                let new = if *made { "a new account " } else { "" };
                self.page.log("info", format!("a code was taken for {new}{id}"));
                lock(&self.inner).failed = None;
            }
            Err(fail) => self.page.log("warn", format!("the code was not taken: {}: {}", fail.code, loggable(&fail.words))),
        }
        {
            let mut inner = lock(&self.inner);
            // without a plan in what was read, the next connection reads the account again first
            let planned = inner.view.subscription.as_ref().is_some_and(|s| s.active);
            inner.refreshed = planned.then(Instant::now);
        }
        self.set_checking(false);
        if signed_in {
            if was_signed_in {
                self.hurry.notify_one();
            } else {
                self.keep_stock();
            }
        }
        result
    }

    /// The words of the account in use: for the person to write down, and to open its page on nym.com.
    pub(super) async fn words(&self) -> Result<Option<String>, Fail> {
        let parts = self.parts()?;
        if !lock(&self.inner).view.signed_in {
            return Ok(None);
        }
        Ok(parts.account.words().await)
    }

    pub(super) async fn logout(&self) -> bool {
        let Ok(parts) = self.parts() else { return false };
        let _turn = self.account_turn.lock().await;
        self.disconnect();
        self.stop_spending();
        // Signed out from here on: nothing new starts for the account being forgotten.
        {
            let mut inner = lock(&self.inner);
            inner.view = Default::default();
            inner.signing_out = true;
        }
        self.publish();
        let removed = parts.account.logout().await;
        if self.keeper.clear().await.is_err() {
            self.page.log("warn", "the empty state was not saved");
        }
        self.read_view(&parts).await;
        {
            let mut inner = lock(&self.inner);
            inner.choice = Default::default();
            inner.blocked = false;
            inner.signing_out = false;
            inner.shunned.clear();
            inner.left.clear();
        }
        self.page.log("info", if removed { "signed out" } else { "signed out, the device stays on the account" });
        self.publish();
        removed
    }

    pub(super) async fn refresh(&self) -> Result<(), Fail> {
        let parts = self.parts()?;
        let _turn = self.account_turn.lock().await;
        if !lock(&self.inner).view.signed_in {
            return Err(Fail::new("signed-out", "You are signed out."));
        }
        self.set_checking(true);
        let result = parts.account.refresh().await;
        self.read_view(&parts).await;
        if let Err(fail) = &result {
            self.page.log("warn", format!("reading the account failed: {}: {}", fail.code, loggable(&fail.words)));
            if matches!(fail.code, "unknown-account" | "inactive-account") {
                self.disconnect();
                self.stop_spending();
                let _ = self.keeper.save_link(serde_json::Value::Null).await;
                lock(&self.inner).failed = Some((fail.clone(), Instant::now()));
            }
        }
        lock(&self.inner).refreshed = Some(Instant::now());
        self.set_checking(false);
        // A plan bought since is worth tickets now.
        self.hurry.notify_one();
        result
    }

    pub(super) fn spends(&self, task: AbortHandle) {
        let mut inner = lock(&self.inner);
        inner.spending.retain(|task| !task.is_finished());
        inner.spending.push(task);
    }

    fn stop_spending(&self) {
        lock(&self.inner).spending.drain(..).for_each(|task| task.abort());
        self.forget_stock();
    }
}
