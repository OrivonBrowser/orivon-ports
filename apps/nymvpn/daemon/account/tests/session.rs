mod fake;

use std::sync::Arc;

use fake::*;
use nym_credentials_interface::TicketType;
use nymvpn_account::{Account, Error};

#[tokio::test(start_paused = true)]
async fn logout_removes_the_device_and_forgets_everything() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    assert!(account.logout().await.unwrap());
    assert!(nym.device.lock().unwrap().is_none());
    assert!(!account.signed_in().await);
    assert!(disk.last()["account"].is_null());
    assert_eq!(look(&account, TicketType::V1WireguardEntry).await, Err(Error::SignedOut));
}

#[tokio::test(start_paused = true)]
async fn logout_with_no_network_still_forgets() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().offline = true;
    assert!(!account.logout().await.unwrap());
    assert!(disk.last()["account"].is_null());
    // a write goes to one address only
    assert_eq!(nym.count("PATCH"), 1);
}

#[tokio::test(start_paused = true)]
async fn an_unreachable_nym_gives_what_was_kept() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().offline = true;
    let view = account.refresh().await.unwrap();
    assert!(view.stale && view.subscription.unwrap().active);
    let reopened = open(&nym, &disk, Some(disk.last()));
    assert!(reopened.signed_in().await && reopened.view().await.stale);
    assert!(matches!(
        open(&nym, &Arc::new(Disk::default()), None).login(PASSPHRASE).await,
        Err(Error::Offline(_))
    ));
}

#[tokio::test(start_paused = true)]
async fn a_bad_passphrase_touches_nothing() {
    let _bound = bound();
    let nym = Nym::new();
    let disk = Arc::new(Disk::default());
    let account = open(&nym, &disk, None);
    let error = account.login("abandon abandon").await.unwrap_err();
    assert_eq!(error.code(), "bad-passphrase");
    assert!(nym.log.lock().unwrap().is_empty() && disk.saved.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_account_nym_does_not_know_is_not_kept() {
    let _bound = bound();
    let nym = Nym::new();
    nym.plan.lock().unwrap().account_missing = true;
    let disk = Arc::new(Disk::default());
    let account = open(&nym, &disk, None);
    assert_eq!(account.login(PASSPHRASE).await, Err(Error::UnknownAccount));
    assert!(disk.last()["account"].is_null());
}

#[tokio::test(start_paused = true)]
async fn no_room_for_a_device_is_said() {
    let _bound = bound();
    let nym = Nym::new();
    nym.plan.lock().unwrap().devices_remaining = 0;
    let account = open(&nym, &Arc::new(Disk::default()), None);
    assert_eq!(account.login(PASSPHRASE).await, Err(Error::DeviceLimit));
    assert!(!account.signed_in().await);
    assert_eq!(nym.count("POST"), 0);
}

#[tokio::test(start_paused = true)]
async fn an_account_without_subscription_signs_in_and_asks_for_nothing() {
    let _bound = bound();
    let nym = Nym::new();
    nym.plan.lock().unwrap().no_subscription = true;
    let account = open(&nym, &Arc::new(Disk::default()), None);
    let view = account.login(PASSPHRASE).await.unwrap();
    assert!(!view.subscription.unwrap().active);
    assert_eq!(look(&account, TicketType::V1WireguardEntry).await, Err(Error::NoSubscription));
    assert_eq!(nym.count("POST"), 0);
}

#[tokio::test(start_paused = true)]
async fn another_account_starts_from_nothing_with_a_new_device_key() {
    let _bound = bound();
    let (_nym, disk, account) = signed_in().await;
    look(&account, TicketType::V1WireguardEntry).await.unwrap();
    let first = disk.last()["account"]["device_key"].clone();
    account.login(PASSPHRASE).await.unwrap();
    assert_eq!(disk.last()["account"]["device_key"], first);
    account.login(OTHER_PASSPHRASE).await.unwrap();
    assert_ne!(disk.last()["account"]["device_key"], first);
    assert_eq!(disk.last()["books"], serde_json::json!([]));
}

#[tokio::test(start_paused = true)]
async fn a_server_clock_an_hour_ahead_is_followed() {
    let _bound = bound();
    let nym = Nym::new();
    nym.plan.lock().unwrap().ahead = 3600;
    let account = open(&nym, &Arc::new(Disk::default()), None);
    account.login(PASSPHRASE).await.expect("tokens dated by the server's clock");
    assert!(nym.count("GET health") >= 1);
}

#[tokio::test(start_paused = true)]
async fn a_refused_token_is_made_again_once_from_the_date_header() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    nym.plan.lock().unwrap().ahead = 3600;
    account.refresh().await.expect("the second token is in time");
}

#[test]
fn a_kept_state_from_another_version_is_refused_without_quoting_it() {
    let _bound = bound();
    let nym = Nym::new();
    let opened = Account::open(Some(serde_json::json!({ "version": 2 })), Arc::new(Wire(nym)), Arc::new(Disk::default()));
    assert!(matches!(opened, Err(Error::Failed(_))));
}

#[tokio::test(start_paused = true)]
async fn logout_does_not_wait_for_a_silent_nym_past_ten_seconds() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().hang_patch = true;
    let began = tokio::time::Instant::now();
    assert!(!account.logout().await.unwrap());
    assert!(began.elapsed() <= std::time::Duration::from_secs(11));
    assert!(disk.last()["account"].is_null());
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_that_fails_keeps_no_key_unless_it_was_signed_in() {
    let _bound = bound();
    let nym = Nym::new();
    let disk = Arc::new(Disk::default());
    let account = open(&nym, &disk, None);
    nym.plan.lock().unwrap().offline_register = true;
    assert!(matches!(account.login(PASSPHRASE).await, Err(Error::Offline(_))));
    assert!(disk.last()["account"].is_null());
    nym.plan.lock().unwrap().offline_register = false;
    account.login(PASSPHRASE).await.unwrap();
    nym.plan.lock().unwrap().offline = true;
    assert!(account.login(PASSPHRASE).await.is_err());
    assert!(account.signed_in().await);
    assert!(!disk.last()["account"].is_null());
}

#[tokio::test(start_paused = true)]
async fn a_refresh_told_the_account_is_unknown_signs_out() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().account_missing = true;
    assert_eq!(account.refresh().await, Err(Error::UnknownAccount));
    assert!(!account.signed_in().await && disk.last()["account"].is_null());
}
