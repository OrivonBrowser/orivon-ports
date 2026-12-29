//! The status event, sent only when something in it changed.

use serde_json::{json, Value};

use super::{Engine, Inner};
use crate::control::lock;

/// Where a connection attempt is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    GettingTickets,
    Registering,
    Connecting,
    /// How fast new gateways are.
    Measuring,
}

impl Step {
    fn phase(self) -> &'static str {
        match self {
            Step::GettingTickets => "getting-tickets",
            Step::Registering => "registering",
            Step::Connecting => "connecting",
            Step::Measuring => "measuring",
        }
    }
}

fn phase(inner: &Inner) -> &'static str {
    let subscribed = inner.view.subscription.as_ref().is_some_and(|s| s.active);
    match (&inner.attempt, &inner.live) {
        // Reading the account again does not hide a tunnel that is up, nor does making the one that takes its place.
        (_, Some(_)) => "connected",
        (Some(attempt), None) => attempt.step.phase(),
        _ if inner.signing_out => "signing-out",
        _ if inner.checking => "checking",
        _ if !inner.view.signed_in => "signed-out",
        _ if !subscribed => "no-subscription",
        _ if inner.failed.is_some() => "failed",
        _ => "idle",
    }
}

fn status(inner: &Inner, asked: Option<i64>) -> Value {
    let view = &inner.view;
    let signed_in = view.signed_in;
    let live = inner.live.as_ref();
    let phase = phase(inner);
    json!({
        "event": "status",
        "phase": phase,
        "waitingSince": asked.filter(|_| phase == Step::GettingTickets.phase()),
        "account": view.id.as_ref().filter(|_| signed_in).map(|id| json!({ "id": id, "made": view.made })),
        "subscription": view.subscription.as_ref().filter(|_| signed_in),
        "usage": view.usage.as_ref().filter(|_| signed_in),
        "tickets": view.tickets.as_ref().filter(|_| signed_in),
        "entry": live.map(|l| &l.entry),
        "exit": live.map(|l| &l.exit),
        "traffic": live.map(|l| json!({ "down": l.traffic.0, "up": l.traffic.1 })),
        "problem": inner.failed.as_ref().map(|(fail, _)| json!({ "code": fail.code, "words": fail.words })),
    })
}

impl Engine {
    pub(super) fn publish(&self) {
        let mut inner = lock(&self.inner);
        if inner.parts.is_none() {
            return;
        }
        let status = status(&inner, self.stock.borrow().stock.asked);
        let text = status.to_string();
        if text != inner.last_status {
            inner.last_status = text;
            self.page.write(&status);
        }
    }
}
