//! What a network or gateways that stay bad may cost in tickets, over hours of a paused clock.

mod common;

use std::time::Duration;

use common::*;
use nymvpnd::{backend::Fail, engine::ENTRY_SILENT};
use serde_json::json;

const HOUR: Duration = Duration::from_secs(3600);

fn entry_silent() -> Fail {
    Fail::new(ENTRY_SILENT, "the entry gateway did not answer the WireGuard handshake")
}

fn exit_silent() -> Fail {
    Fail::new("failed", "the exit gateway did not answer the WireGuard handshake")
}

fn assert_six_an_hour(sim: &Sim) {
    let at = sim.world.lock().unwrap().registered_at.clone();
    for seven in at.windows(7) {
        assert!(seven[6] - seven[0] >= HOUR, "seven registrations within {:?}", seven[6] - seven[0]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_network_that_blocks_udp_costs_two_registrations() {
    let sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(entry_silent());
    let refused = sim.browse(2 * HOUR).await.unwrap();
    assert_eq!(sim.registers(), 2);
    assert_eq!(refused.code, "failed");
    assert!(refused.words.contains("block"), "{}", refused.words);
    assert_eq!(sim.problem()["code"], "blocked");
    // What is paid for is still tried: on the doubling wait, ten minutes at most.
    assert!(sim.world.lock().unwrap().ups.iter().filter(|(_, kept)| *kept).count() >= 12);
}

#[tokio::test(start_paused = true)]
async fn connect_on_a_blocked_network_cannot_spend_past_the_budget() {
    let mut sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(entry_silent());
    assert_eq!(sim.ask("connect", json!({})).await["code"], "blocked");
    for _ in 0..30 {
        assert_eq!(sim.ask("connect", json!({})).await["ok"], false);
    }
    // 2 to find it out, 1 for each Connect while there is room, then the one extra round.
    assert!(sim.registers() <= 8, "{}", sim.registers());
}

#[tokio::test(start_paused = true)]
async fn silent_exits_are_passed_over_six_times_an_hour() {
    let sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(exit_silent());
    sim.browse(2 * HOUR).await;
    assert_six_an_hour(&sim);
    assert!((7..=12).contains(&sim.registers()), "{}", sim.registers());
    assert_eq!(sim.problem()["code"], "failed");
    assert!(sim.problem()["words"].as_str().unwrap().contains("Try another network"));
}

#[tokio::test(start_paused = true)]
async fn connect_with_the_budget_used_gets_one_round_of_two() {
    let mut sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(exit_silent());
    sim.browse(Duration::from_secs(600)).await;
    assert_eq!(sim.registers(), 6);
    sim.ask("connect", json!({})).await;
    assert_eq!(sim.registers(), 8);
    sim.ask("connect", json!({})).await;
    sim.browse(Duration::from_secs(600)).await;
    assert_eq!(sim.registers(), 8);
}

#[tokio::test(start_paused = true)]
async fn the_kept_registration_succeeds_once_the_network_lets_it_and_the_budget_is_whole_again() {
    let mut sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(exit_silent());
    sim.browse(Duration::from_secs(600)).await;
    sim.world.lock().unwrap().up_always = None;
    assert!(sim.browse(Duration::from_secs(620)).await.is_none());
    assert_eq!(sim.registers(), 6, "nothing new was paid for");
    assert!(sim.world.lock().unwrap().ups.last().unwrap().1, "the kept one");
    assert!(sim.problem().is_null());

    sim.world.lock().unwrap().up_always = Some(exit_silent());
    sim.ask("disconnect", json!({})).await;
    sim.browse(Duration::from_secs(600)).await;
    assert_eq!(sim.registers(), 12);
}

#[tokio::test(start_paused = true)]
async fn a_blocked_network_left_behind_connects_on_what_was_paid_for() {
    let mut sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_always = Some(entry_silent());
    sim.browse(Duration::from_secs(120)).await;
    sim.world.lock().unwrap().up_always = None;
    assert_eq!(sim.ask("connect", json!({})).await["ok"], true);
    assert_eq!(sim.registers(), 2);
}

#[tokio::test(start_paused = true)]
async fn one_silent_entry_is_a_bad_gateway() {
    let mut sim = Sim::signed_in().await;
    sim.world.lock().unwrap().up_fails = [Some(entry_silent()), None].into();
    assert_eq!(sim.ask("connect", json!({})).await["ok"], true);
    assert_eq!(sim.registers(), 2);
}
