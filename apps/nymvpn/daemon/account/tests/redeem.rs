//! A code for free time, on the account in use or on a new one the program makes.

mod fake;

use std::sync::Arc;

use fake::*;
use nymvpn_account::{Account, Error};
use serde_json::{json, Value};

const CODE: &str = CODES[0];

/// A stand-in Nym that knows only the accounts a code made, and a signed out program.
fn fresh() -> (Arc<Nym>, Arc<Disk>, Account) {
    let nym = Nym::new();
    nym.plan.lock().unwrap().strict_accounts = true;
    let disk = Arc::new(Disk::default());
    *nym.disk.lock().unwrap() = Some(disk.clone());
    let account = open(&nym, &disk, None);
    (nym, disk, account)
}

fn codes_sent(nym: &Nym) -> usize {
    nym.log.lock().unwrap().iter().filter(|line| line.starts_with("POST") && line.ends_with("freepass") || *line == "POST freepass/redeem").count()
}

fn spent(nym: &Nym) -> Vec<(String, String)> {
    nym.spent.lock().unwrap().clone()
}

#[tokio::test(start_paused = true)]
async fn a_code_makes_an_account_with_a_plan_and_this_device() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    assert_eq!(account.redeem(&format!("  {CODE} \n")).await, Ok(true));
    let view = account.view().await;
    let made = view.account.expect("signed in");
    assert!(made.made);
    assert!(view.subscription.expect("a plan").active);
    assert!(nym.device.lock().unwrap().is_some());
    assert_eq!(spent(&nym), [(CODE.to_string(), made.id.clone())]);
    assert_eq!(disk.last()["signed_in"], true);
    assert_eq!(account.words().await.expect("words").split(' ').count(), 24);
}

#[tokio::test(start_paused = true)]
async fn the_words_given_back_sign_in_to_the_same_account() {
    let _bound = bound();
    let (nym, _disk, account) = fresh();
    account.redeem(CODE).await.unwrap();
    let id = account.view().await.account.unwrap().id;
    let words = account.words().await.unwrap();
    let other = open(&nym, &Arc::new(Disk::default()), None);
    let view = other.login(&words).await.unwrap();
    let device = view.account.unwrap();
    assert_eq!((device.id, device.made), (id, false));
    assert_eq!(other.words().await, Some(words));
}

#[tokio::test(start_paused = true)]
async fn the_words_are_kept_before_the_code_is_sent() {
    let _bound = bound();
    let (nym, _disk, account) = fresh();
    account.redeem(CODE).await.unwrap();
    let seen = nym.seen_at_code.lock().unwrap().clone().expect("something was saved");
    assert_eq!(seen["signed_in"], false);
    assert_eq!(seen["account"]["words"].as_str(), account.words().await.as_deref());
    assert!(seen["account"]["key"].is_string() && seen["account"]["device_key"].is_string());
}

#[tokio::test(start_paused = true)]
async fn a_lost_answer_costs_no_second_code_and_makes_no_second_account() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.plan.lock().unwrap().lose_code_answer = true;
    assert!(matches!(account.redeem(CODE).await, Err(Error::Offline(_))));
    assert!(!account.signed_in().await);
    assert_eq!(account.words().await, None);
    assert!(disk.last()["account"]["words"].is_string());
    let again = open(&nym, &disk, Some(disk.last()));
    assert_eq!(again.redeem(CODE).await, Ok(true));
    assert_eq!(codes_sent(&nym), 1);
    assert_eq!(spent(&nym).len(), 1);
    assert_eq!(again.view().await.account.unwrap().id, spent(&nym)[0].1);
    assert!(nym.device.lock().unwrap().is_some());
}

#[tokio::test(start_paused = true)]
async fn a_code_that_never_arrived_is_sent_again_for_the_same_account() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.plan.lock().unwrap().offline = true;
    assert!(matches!(account.redeem(CODE).await, Err(Error::Offline(_))));
    let kept = disk.last()["account"].clone();
    // still offline: everything stays
    assert!(matches!(account.redeem(CODE).await, Err(Error::Offline(_))));
    assert_eq!(disk.last()["account"], kept);
    nym.plan.lock().unwrap().offline = false;
    assert_eq!(account.redeem(CODE).await, Ok(true));
    assert_eq!(disk.last()["account"], kept);
    assert_eq!(spent(&nym).len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_kept_account_without_a_plan_takes_the_code_as_its_own() {
    let _bound = bound();
    let (nym, _disk, account) = fresh();
    nym.plan.lock().unwrap().lose_code_answer = true;
    let _ = account.redeem(CODE).await;
    nym.plan.lock().unwrap().no_subscription = true;
    assert_eq!(account.redeem(CODES[1]).await, Ok(true));
    let spent = spent(&nym);
    assert_eq!((spent.len(), &spent[0].1), (2, &spent[1].1));
    assert!(account.view().await.subscription.unwrap().active);
}

#[tokio::test(start_paused = true)]
async fn a_refused_code_signs_in_to_nothing_and_the_next_one_takes_the_same_account() {
    let _bound = bound();
    for status in [400, 403, 404, 409] {
        let (nym, disk, account) = fresh();
        nym.plan.lock().unwrap().code_status = Some(status);
        let error = account.redeem(CODE).await.unwrap_err();
        assert_eq!((error.code(), error.said()), ("bad-code", None), "{status}");
        assert!(!error.to_string().contains(CODE));
        assert!(!account.signed_in().await && account.view().await.account.is_none() && spent(&nym).is_empty());
        let kept = disk.last()["account"].clone();
        nym.plan.lock().unwrap().code_status = None;
        assert_eq!(account.redeem(CODES[1]).await, Ok(true));
        assert_eq!((spent(&nym).len(), &disk.last()["account"]), (1, &kept));
    }
}

#[tokio::test(start_paused = true)]
async fn an_unsure_outcome_keeps_the_account() {
    let _bound = bound();
    for status in [500, 502, 429] {
        let (nym, disk, account) = fresh();
        nym.plan.lock().unwrap().code_status = Some(status);
        let error = account.redeem(CODE).await.unwrap_err();
        assert_eq!(matches!(error, Error::Wait(_)), status == 429, "{status}");
        assert!(error.code() == "failed" && !error.to_string().contains(CODE) && error.said().is_none());
        assert!(disk.last()["account"]["words"].is_string(), "{status}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_refused_code_while_signed_in_changes_nothing() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    let (before, view) = (disk.last(), account.view().await);
    assert_eq!(account.redeem("no-such-code").await, Err(Error::BadCode));
    assert_eq!(disk.last(), before);
    assert_eq!(account.view().await, view);
    assert!(spent(&nym).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_code_while_signed_in_adds_to_that_account() {
    let _bound = bound();
    let nym = Nym::new();
    nym.plan.lock().unwrap().no_subscription = true;
    let account = open(&nym, &Arc::new(Disk::default()), None);
    account.login(PASSPHRASE).await.unwrap();
    assert_eq!(account.redeem(CODE).await, Ok(false));
    assert_eq!(spent(&nym), [(CODE.to_string(), ADDRESS.to_string())]);
    let view = account.view().await;
    assert!(view.subscription.unwrap().active && !view.account.unwrap().made);
    assert!(nym.device.lock().unwrap().is_some());
    assert_eq!(nym.count("POST freepass/redeem"), 0);
}

#[tokio::test(start_paused = true)]
async fn a_save_that_fails_sends_nothing() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    *disk.broken.lock().unwrap() = true;
    assert!(matches!(account.redeem(CODE).await, Err(Error::Failed(_))));
    assert_eq!(codes_sent(&nym), 0);
    *disk.broken.lock().unwrap() = false;
    assert_eq!(account.redeem(CODE).await, Ok(true));
    assert_eq!(codes_sent(&nym), 1);
}

#[tokio::test(start_paused = true)]
async fn an_outage_right_after_the_code_is_taken_loses_nothing() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.plan.lock().unwrap().offline_after_code = true;
    assert_eq!(account.redeem(CODE).await, Ok(true));
    assert!(account.signed_in().await && disk.last()["signed_in"] == true);
    let view = account.view().await;
    assert!(view.account.unwrap().made && view.subscription.is_none());
    assert!(account.words().await.is_some());
    nym.plan.lock().unwrap().offline = false;
    assert!(account.refresh().await.unwrap().subscription.unwrap().active);
    assert!(nym.device.lock().unwrap().is_some());
}

#[tokio::test(start_paused = true)]
async fn what_cannot_be_a_code_is_not_sent() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    let long = "a".repeat(129);
    for code in ["", "abc", "two words", "caf\u{e9}-code", "line\u{7}bell", long.as_str()] {
        assert_eq!(account.redeem(code).await, Err(Error::BadCode), "{code:?}");
    }
    assert!(nym.log.lock().unwrap().is_empty() && disk.saved.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn other_words_replace_a_kept_account() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.plan.lock().unwrap().offline = true;
    let _ = account.redeem(CODE).await;
    nym.plan.lock().unwrap().offline = false;
    nym.accounts.lock().unwrap().insert(ADDRESS.to_string());
    let view = account.login(PASSPHRASE).await.unwrap();
    assert!(!view.account.unwrap().made);
    assert_eq!(disk.last()["account"]["words"], PASSPHRASE);
    assert!(account.logout().await.unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_that_fails_brings_the_kept_account_back() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.plan.lock().unwrap().lose_code_answer = true;
    let _ = account.redeem(CODE).await;
    let kept = disk.last()["account"].clone();
    assert_eq!(account.login(PASSPHRASE).await.unwrap_err(), Error::UnknownAccount);
    assert_eq!(disk.last()["account"], kept);
    assert_eq!(account.redeem(CODE).await, Ok(true));
    assert_eq!((codes_sent(&nym), spent(&nym).len()), (1, 1));
}

#[tokio::test(start_paused = true)]
async fn an_answer_lost_while_signed_in_is_told_from_a_refusal_by_the_plan() {
    let _bound = bound();
    for outage in [false, true] {
        let nym = Nym::new();
        nym.plan.lock().unwrap().no_subscription = true;
        let account = open(&nym, &Arc::new(Disk::default()), None);
        account.login(PASSPHRASE).await.unwrap();
        {
            let mut plan = nym.plan.lock().unwrap();
            plan.lose_code_answer = true;
            plan.offline_after_code = outage;
        }
        if outage {
            assert!(matches!(account.redeem(CODE).await, Err(Error::Offline(_))));
            nym.plan.lock().unwrap().offline = false;
        }
        // the second time Nym refuses the code, since the first time took it
        assert_eq!(account.redeem(CODE).await, Ok(false), "outage: {outage}");
        assert_eq!(spent(&nym).len(), 1);
        assert!(account.view().await.subscription.unwrap().active);
    }
}

#[tokio::test(start_paused = true)]
async fn a_state_kept_without_words_still_loads() {
    let _bound = bound();
    let (nym, disk, _account) = signed_in().await;
    let mut kept: Value = disk.last();
    let credentials = kept["account"].as_object_mut().unwrap();
    credentials.remove("words");
    credentials.remove("typed");
    assert_eq!(kept["version"], json!(1));
    let account = open(&nym, &disk, Some(kept));
    assert!(account.signed_in().await);
    assert!(!account.view().await.account.unwrap().made);
    assert_eq!(account.words().await, None);
    // giving them again keeps them, on the same device
    let device = disk.last()["account"]["device_key"].clone();
    account.login(PASSPHRASE).await.unwrap();
    assert_eq!(account.words().await.as_deref(), Some(PASSPHRASE));
    assert_eq!(disk.last()["account"]["device_key"], device);
    assert!(!account.view().await.account.unwrap().made);
}

#[tokio::test(start_paused = true)]
async fn an_account_made_outside_is_signed_in_to_with_its_words_still_to_save() {
    let _bound = bound();
    let (nym, disk, account) = fresh();
    nym.accounts.lock().unwrap().insert(ADDRESS.to_string());
    let view = account.login_made(&format!("  {}\n", PASSPHRASE.to_uppercase())).await.unwrap();
    assert!(view.account.unwrap().made);
    assert_eq!(account.words().await.as_deref(), Some(PASSPHRASE));
    // and stays so over a restart
    let again = open(&nym, &disk, Some(disk.last()));
    assert!(again.view().await.account.unwrap().made);
}
