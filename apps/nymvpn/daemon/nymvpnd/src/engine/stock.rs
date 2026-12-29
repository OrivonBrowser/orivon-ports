//! The tickets that pay gateways: one task looks after them for as long as an account is signed in, and a connection that
//! has none waits for it. Nym gives them in seconds on a good day and in hours on a bad one.

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio::time::Instant;

use super::{loggable, Engine, Inner, Step};
use crate::backend::{Fail, Stock};

/// A stock as last looked at. `looks` tells an old one from one made after somebody asked.
#[derive(Clone, Debug, Default)]
pub(super) struct Seen {
    looks: u64,
    pub(super) stock: Stock,
}

/// Waiting for Nym does not mend these.
fn hopeless(fail: &Fail) -> bool {
    fail.last || matches!(fail.code, "unknown-account" | "inactive-account")
}

pub(super) fn waiting_for_nym() -> Fail {
    let words = "Nym is taking long to give out tickets. NymVPN keeps asking and connects as soon as they arrive.";
    Fail::new("failed", words)
}

impl Engine {
    /// Starts the task. It ends with the sign in it was started for (`stop_spending`).
    pub(super) fn keep_stock(self: &Arc<Self>) {
        let (engine, hurry) = (Arc::downgrade(self), self.hurry.clone());
        let task = tokio::spawn(async move {
            loop {
                let wait = {
                    let Some(engine) = engine.upgrade() else { return };
                    let Ok(parts) = engine.parts() else { return };
                    let stock = parts.account.tend().await;
                    engine.read_view(&parts).await;
                    engine.saw(stock)
                };
                tokio::select! {
                    _ = tokio::time::sleep(wait) => {}
                    _ = hurry.notified() => {}
                }
            }
        });
        self.spends(task.abort_handle());
    }

    pub(super) fn forget_stock(&self) {
        self.stock.send_modify(|seen| seen.stock = Stock::default());
    }

    /// Takes in what a look found, and says how long until the next.
    fn saw(&self, stock: Stock) -> Duration {
        let before = self.stock.borrow().stock.clone();
        let wait = stock.again.unwrap_or(self.timings.restock_every);
        match (&stock.trouble, stock.asked) {
            (Some(fail), _) if before.trouble.as_ref() != Some(fail) => {
                self.page.log("warn", format!("no tickets for now: {}: {}", fail.code, loggable(&fail.words)));
            }
            (None, Some(_)) if before.asked.is_none() => self.page.log("info", "asked Nym for tickets, waiting for them"),
            _ if stock.ready && before.asked.is_some() => self.page.log("info", "Nym gave the tickets"),
            _ => {}
        }
        self.stock.send_modify(|seen| {
            seen.looks += 1;
            seen.stock = stock;
        });
        self.publish();
        wait
    }

    /// Resolves once both gateways can be paid. A request Nym has taken is waited for however long it takes; without one,
    /// what stands in the way is said after `stock_patience`.
    pub(super) async fn stocked(&self, number: u64) -> Result<(), Fail> {
        let mut seen = self.stock.subscribe();
        let before = seen.borrow_and_update().looks;
        self.step(number, Step::GettingTickets);
        self.hurry.notify_one();
        let began = Instant::now();
        loop {
            {
                let now = seen.borrow_and_update();
                if now.looks > before {
                    if now.stock.ready {
                        return Ok(());
                    }
                    if let Some(fail) = &now.stock.trouble {
                        let patient = now.stock.asked.is_some() || began.elapsed() < self.timings.stock_patience;
                        if hopeless(fail) || !patient {
                            return Err(fail.clone().last());
                        }
                    }
                }
            }
            if seen.changed().await.is_err() {
                return Err(Fail::new("failed", "Getting tickets was stopped."));
            }
        }
    }

    /// Whether a connection has waited for Nym longer than a stream waits: who asks for one now is told at once.
    pub(super) fn nym_is_slow(&self, inner: &Inner) -> bool {
        let waits = inner.attempt.as_ref().is_some_and(|attempt| attempt.step == Step::GettingTickets);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
        let asked = self.stock.borrow().stock.asked;
        waits && asked.is_some_and(|at| now - at >= self.timings.stream_wait.as_secs() as i64)
    }
}
