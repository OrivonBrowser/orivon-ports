mod fake;

use std::sync::Arc;

use fake::*;
use nym_credentials_interface::{BandwidthCredential, NymPayInfo, TicketType};
use nym_crypto::asymmetric::ed25519;
use nymvpn_account::{Error, TicketsLeft};

const ENTRY: TicketType = TicketType::V1WireguardEntry;
const EXIT: TicketType = TicketType::V1WireguardExit;

fn gateway() -> ed25519::PublicKey {
    *ed25519::KeyPair::new(&mut rand::rng()).public_key()
}

#[tokio::test(start_paused = true)]
async fn signs_in_registers_gets_both_books_and_spends_a_ticket_that_verifies() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    let view = account.view().await;
    assert_eq!(view.account.as_ref().map(|device| device.id.as_str()), Some(ADDRESS));
    assert!(view.subscription.as_ref().unwrap().active);
    assert_eq!(view.usage.as_ref().unwrap().limit_gb, 2000.0);
    assert!(nym.device.lock().unwrap().is_some());

    assert_eq!(look(&account, ENTRY).await, Ok(50));
    assert_eq!(look(&account, EXIT).await, Ok(50));
    assert_eq!(nym.posts(), 2);
    assert!(nym.orders.lock().unwrap().iter().all(|order| order.deleted));
    // one key and one set of signatures for both books of one epoch and day
    assert_eq!(nym.count("GET directory/zk-nyms/ticketbook/aggregated"), 2);

    let gate = gateway();
    let BandwidthCredential::ZkNym(spent) = account.spend(ENTRY, gate).await.unwrap() else {
        panic!("a ticket");
    };
    spent.verify(&nym.master).expect("the ticket verifies");
    assert_eq!(NymPayInfo::from(spent.pay_info).pk(), gate.to_bytes());
    assert_eq!(disk.last()["books"][0]["spent"], 1);
    let BandwidthCredential::ZkNym(second) = account.spend(ENTRY, gate).await.unwrap() else {
        panic!("a ticket");
    };
    assert_ne!(second.encoded_serial_number(), spent.encoded_serial_number());
    assert_eq!(account.view().await.tickets, Some(TicketsLeft { entry: 48, exit: 50 }));
}

#[tokio::test(start_paused = true)]
async fn a_ticket_is_not_given_out_unless_its_count_is_kept() {
    let _bound = bound();
    let (_nym, disk, account) = signed_in().await;
    look(&account, ENTRY).await.unwrap();
    *disk.broken.lock().unwrap() = true;
    assert!(matches!(account.spend(ENTRY, gateway()).await, Err(Error::Failed(_))));
}

#[tokio::test(start_paused = true)]
async fn twenty_tickets_restock_and_twenty_one_do_not() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    look(&account, ENTRY).await.unwrap();
    for (spent, posts) in [(29, 1), (30, 2)] {
        let mut saved = disk.last();
        saved["books"][0]["spent"] = spent.into();
        let reopened = open(&nym, &disk, Some(saved));
        look(&reopened, ENTRY).await.unwrap();
        assert_eq!(nym.posts(), posts, "with {} left", 50 - spent);
    }
}

#[tokio::test(start_paused = true)]
async fn a_request_still_pending_is_looked_at_again_after_a_restart_and_not_repeated() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().pending_polls = 1000;
    let waiting = account.tend(ENTRY).await;
    assert_eq!((waiting.held, waiting.ready, waiting.trouble), (0, false, None));
    assert!(waiting.asked.is_some() && waiting.again == Some(std::time::Duration::from_secs(2)));
    assert_eq!(disk.last()["pending"][0]["id"], "order-1");

    nym.plan.lock().unwrap().pending_polls = 0;
    let reopened = open(&nym, &disk, Some(disk.last()));
    assert_eq!(look(&reopened, ENTRY).await, Ok(50));
    assert_eq!(nym.posts(), 1);
    assert_eq!(disk.last()["pending"], serde_json::json!([]));
}

#[tokio::test(start_paused = true)]
async fn an_answer_lost_after_the_request_is_found_in_the_list() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().lose_post_answer = true;
    let lost = account.tend(ENTRY).await;
    assert!(matches!(lost.trouble, Some(Error::Offline(_))) && lost.again.is_some());
    assert_eq!(lost.asked, None, "Nym is not known to have it");
    assert_eq!(disk.last()["pending"][0]["id"], serde_json::Value::Null);

    let reopened = open(&nym, &disk, Some(disk.last()));
    assert_eq!(look(&reopened, ENTRY).await, Ok(50));
    assert_eq!(nym.posts(), 1);
}

#[tokio::test(start_paused = true)]
async fn too_many_requests_stops_until_the_named_time() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    nym.plan.lock().unwrap().post_status = Some((429, Some("120".into()), "".into()));
    assert_eq!(look(&account, ENTRY).await, Err(Error::Wait(120)));
    assert!(matches!(look(&account, ENTRY).await, Err(Error::Wait(_))));
    assert_eq!(nym.posts(), 1);
    tokio::time::advance(std::time::Duration::from_secs(121)).await;
    nym.plan.lock().unwrap().post_status = None;
    assert_eq!(look(&account, ENTRY).await, Ok(50));
    assert_eq!(nym.posts(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_used_up_allowance_is_named_and_not_asked_again() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().post_status = Some((403, None, "e0b78604-bb9b-4524-add1-f50fe26144c6".into()));
    assert_eq!(look(&account, ENTRY).await, Err(Error::FairUsage));
    assert_eq!(disk.last()["pending"], serde_json::json!([]));
    assert!(look(&account, ENTRY).await.is_err());
    assert_eq!(nym.posts(), 1);
}

#[tokio::test(start_paused = true)]
async fn two_callers_make_one_request() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    let account = Arc::new(account);
    let (one, two) = tokio::join!(look(&account, ENTRY), look(&account, ENTRY));
    assert_eq!((one, two), (Ok(50), Ok(50)));
    assert_eq!(nym.posts(), 1);
}

#[tokio::test(start_paused = true)]
async fn shares_that_do_not_open_are_asked_anew_after_two_tries_and_then_once_an_hour() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().bad_shares = true;
    let wait = std::time::Duration::from_secs(61);
    assert!(look(&account, ENTRY).await.is_err());
    assert_eq!((nym.posts(), disk.last()["pending"][0]["bad_shares"].clone()), (1, 1.into()));
    tokio::time::advance(wait).await;
    // the second try drops it and asks anew at once
    assert!(look(&account, ENTRY).await.is_err());
    assert_eq!(nym.posts(), 2);
    tokio::time::advance(wait).await;
    assert!(look(&account, ENTRY).await.is_err());
    assert_eq!((nym.posts(), disk.last()["pending"].clone()), (2, serde_json::json!([])));
    tokio::time::advance(wait).await;
    assert!(look(&account, ENTRY).await.is_err());
    assert_eq!(nym.posts(), 2, "not before the hour is over");
    tokio::time::advance(std::time::Duration::from_secs(3600)).await;
    nym.plan.lock().unwrap().bad_shares = false;
    assert_eq!(look(&account, ENTRY).await, Ok(50));
}

#[tokio::test(start_paused = true)]
async fn the_two_kinds_are_asked_for_at_once_and_each_once() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    let (entry, exit) = tokio::join!(look(&account, ENTRY), look(&account, EXIT));
    assert_eq!((entry, exit), (Ok(50), Ok(50)));
    assert_eq!(nym.posts(), 2);
}

const MINUTE: std::time::Duration = std::time::Duration::from_secs(60);

#[tokio::test(start_paused = true)]
async fn tickets_nym_gives_after_an_hour_are_taken_without_anyone_asking_again() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = usize::MAX;
    let waiting = keep_looking(&account, ENTRY, 60 * MINUTE).await;
    assert!(!waiting.ready && waiting.asked.is_some() && waiting.trouble.is_none(), "{waiting:?}");
    // at 0, 3, 10, 25 and 55 minutes: far fewer than Nym allows
    assert_eq!(nym.posts(), 5);
    nym.plan.lock().unwrap().stuck = 0;
    let given = keep_looking(&account, ENTRY, MINUTE).await;
    assert_eq!((given.held, given.asked), (250, None), "every book it owed");
    assert_eq!(nym.posts(), 5);
}

#[tokio::test(start_paused = true)]
async fn a_request_nym_never_answers_is_made_again_and_the_second_is_enough() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = 1;
    let given = keep_looking(&account, ENTRY, 4 * MINUTE).await;
    assert!(given.ready && nym.posts() == 2, "{given:?}");
    assert_eq!(disk.last()["pending"].as_array().unwrap().len(), 1, "the first may still come");
    // once there are tickets, the lost request brings no third one
    keep_looking(&account, ENTRY, 120 * MINUTE).await;
    assert_eq!(nym.posts(), 2);
}

#[tokio::test(start_paused = true)]
async fn requests_that_wait_survive_a_restart_and_a_day_without_an_answer() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = usize::MAX;
    keep_looking(&account, ENTRY, 24 * 60 * MINUTE).await;
    let waiting = disk.last()["pending"].as_array().unwrap().len();
    assert_eq!(waiting, 8, "no more than are worth keeping");
    assert!(nym.posts() <= 52, "{} in a day, and Nym allows a device 105 of both kinds", nym.posts());
    let reopened = open(&nym, &disk, Some(disk.last()));
    nym.plan.lock().unwrap().stuck = 0;
    assert_eq!(look(&reopened, ENTRY).await, Ok(400));
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_is_tried_again_at_growing_pauses_and_loses_no_request() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = usize::MAX;
    account.tend(ENTRY).await;
    nym.plan.lock().unwrap().offline = true;
    let mut pauses = Vec::new();
    for _ in 0..6 {
        let lost = account.tend(ENTRY).await;
        assert!(lost.asked.is_some() && matches!(lost.trouble, Some(Error::Offline(_))));
        pauses.push(lost.again.unwrap().as_secs());
    }
    assert_eq!(pauses, [5, 10, 20, 40, 60, 60]);
    let mut plan = nym.plan.lock().unwrap();
    (plan.offline, plan.stuck) = (false, 0);
    drop(plan);
    assert_eq!(look(&account, ENTRY).await, Ok(50));
    assert_eq!(nym.posts(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_book_is_replaced_three_days_before_it_ends() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    look(&account, ENTRY).await.unwrap();
    let today = time::OffsetDateTime::now_utc().date();
    for (days, posts) in [(3, 1), (2, 2)] {
        let mut saved = disk.last();
        let end = today + time::Duration::days(days);
        let end = format!("{:04}-{:02}-{:02}", end.year(), u8::from(end.month()), end.day());
        saved["books"][0]["expiration"] = end.clone().into();
        saved["expiry_signatures"][0]["expiration"] = end.into();
        let reopened = open(&nym, &disk, Some(saved));
        assert!(look(&reopened, ENTRY).await.unwrap() >= 50, "the old one stays in use");
        assert_eq!(nym.posts(), posts, "{days} days before its end");
    }
}

#[tokio::test(start_paused = true)]
async fn a_request_an_earlier_version_left_without_a_time_is_kept_and_a_new_one_made() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = 1;
    account.tend(ENTRY).await;
    let mut saved = disk.last();
    saved["pending"][0].as_object_mut().unwrap().remove("asked_at");
    let reopened = open(&nym, &disk, Some(saved));
    let tended = reopened.tend(ENTRY).await;
    assert!(tended.ready && nym.posts() == 2, "{tended:?}");
}

#[tokio::test(start_paused = true)]
async fn a_lost_answer_to_a_request_nym_is_slow_with_is_waited_for_and_not_asked_twice() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    {
        let mut plan = nym.plan.lock().unwrap();
        (plan.lose_post_answer, plan.stuck) = (true, usize::MAX);
    }
    account.tend(ENTRY).await;
    let found = account.tend(ENTRY).await;
    assert!(found.asked.is_some() && found.trouble.is_none(), "{found:?}");
    assert_eq!(disk.last()["pending"][0]["id"], "order-1");
    nym.plan.lock().unwrap().stuck = 0;
    assert_eq!(look(&account, ENTRY).await, Ok(50));
    assert_eq!(nym.posts(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_clock_set_back_an_hour_does_not_make_it_ask_at_every_look() {
    let _bound = bound();
    let (nym, disk, account) = signed_in().await;
    nym.plan.lock().unwrap().stuck = usize::MAX;
    account.tend(ENTRY).await;
    let mut saved = disk.last();
    let later = saved["pending"][0]["asked_at"].as_i64().unwrap() + 3600;
    saved["pending"][0]["asked_at"] = later.into();
    let reopened = open(&nym, &disk, Some(saved));
    keep_looking(&reopened, ENTRY, 2 * MINUTE).await;
    assert_eq!(nym.posts(), 2, "one more, and not one a look");
}

#[tokio::test(start_paused = true)]
async fn a_device_nym_told_to_wait_leaves_it_alone_that_long() {
    let _bound = bound();
    let (nym, _disk, account) = signed_in().await;
    nym.plan.lock().unwrap().post_status = Some((429, None, "".into()));
    let refused = account.tend(ENTRY).await;
    assert_eq!((refused.trouble, refused.again.map(|again| again.as_secs())), (Some(Error::Wait(900)), Some(900)));
    for _ in 0..5 {
        account.tend(ENTRY).await;
    }
    assert_eq!(nym.posts(), 1);
}
