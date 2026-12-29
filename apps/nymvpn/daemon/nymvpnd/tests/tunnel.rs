//! Connecting and the streams of a tunnel.

mod common;

use std::time::Duration;

use common::*;
use nymvpnd::{backend::Fail, engine::Timings};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn a_stream_while_idle_connects_and_carries_bytes() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    let (mut connection, reply) = stream(program.address, "echo").await;
    assert_eq!(reply, json!({ "ok": true }));
    echoes(&mut connection, b"hello").await;
    let status = control.status(|s| s["traffic"]["down"] == 2000).await;
    assert_eq!(status["phase"], "connected");
    assert_eq!(status["traffic"], json!({ "down": 2000, "up": 1000 }));
    assert_eq!(status["entry"]["country"], "CH");
    assert_eq!(status["exit"]["country"], "DE");
    assert!(status["entry"]["id"].is_string() && status["entry"]["address"].is_string());
    let phases = control.phases();
    assert!(phases.contains(&"registering") && phases.contains(&"connecting"), "{phases:?}");
    let saved: Value = serde_json::from_str(control.saved.as_deref().unwrap()).unwrap();
    assert_eq!(saved["link"], json!({ "entry": "CH", "exit": "DE" }));
    for line in control.lines.iter().filter(|l| l["event"] == "log") {
        assert!(!line.to_string().contains("echo"), "a host is logged: {line}");
    }
}

#[tokio::test]
async fn ten_streams_at_once_share_one_attempt() {
    let program = program().await;
    let _control = signed_in(&program).await;
    program.world.lock().unwrap().up_delay = Duration::from_millis(100);
    let address = program.address;
    let streams: Vec<_> = (0..10).map(|_| tokio::spawn(async move { stream(address, "echo").await })).collect();
    for task in streams {
        assert_eq!(task.await.unwrap().1["ok"], true);
    }
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.ups.len()), (1, 1));
}

#[tokio::test]
async fn each_refusal_of_the_far_end_has_its_code() {
    let program = program().await;
    let _control = signed_in(&program).await;
    for (host, code) in [("missing", "notFound"), ("refused", "reset"), ("silent", "timeout"), ("broken", "failed")] {
        let (mut connection, reply) = stream(program.address, host).await;
        assert_eq!((reply["ok"].clone(), reply["code"].as_str()), (json!(false), Some(code)));
        assert!(reply["words"].is_string());
        ends(&mut connection).await;
    }
}

#[tokio::test]
async fn a_stream_waits_so_long_and_no_longer() {
    let program = program().await;
    let _control = signed_in(&program).await;
    program.world.lock().unwrap().up_delay = Duration::from_secs(30);
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "timeout");
}

#[tokio::test]
async fn half_close_is_passed_on_both_ways() {
    let program = program().await;
    let _control = signed_in(&program).await;
    let (mut connection, _) = stream(program.address, "echo").await;
    connection.write_all(b"last words").await.unwrap();
    connection.shutdown().await.unwrap();
    let mut got = Vec::new();
    tokio::time::timeout(WAIT, connection.read_to_end(&mut got)).await.unwrap().unwrap();
    assert_eq!(got, b"last wordsbye");
}

#[tokio::test]
async fn bytes_sent_with_the_first_line_are_not_lost() {
    let program = program().await;
    let _control = signed_in(&program).await;
    let mut connection = tokio::net::TcpStream::connect(program.address).await.unwrap();
    connection.write_all(b"{\"kind\":\"stream\",\"host\":\"echo\",\"port\":1}\nearly").await.unwrap();
    connection.shutdown().await.unwrap();
    let mut got = String::new();
    tokio::time::timeout(WAIT, connection.read_to_string(&mut got)).await.unwrap().unwrap();
    assert_eq!(got, "{\"ok\":true}\nearlybye");
}

#[tokio::test]
async fn connect_moves_the_tunnel_and_ends_its_streams() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    assert_eq!(control.ask("connect", json!({ "entry": "CH", "exit": null })).await["ok"], true);
    control.phase("connected").await;
    let (mut old, _) = stream(program.address, "echo").await;
    assert_eq!(control.ask("connect", json!({ "entry": "CH" })).await["ok"], true);
    echoes(&mut old, b"still here").await;
    assert_eq!(control.ask("connect", json!({ "entry": "SE", "exit": "NO" })).await["ok"], true);
    ends(&mut old).await;
    let status = control.status(|s| s["phase"] == "connected").await;
    assert_eq!((status["entry"]["country"].as_str(), status["exit"]["country"].as_str()), (Some("SE"), Some("NO")));
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.downs), (2, 1));
}

#[tokio::test]
async fn disconnect_ends_streams_and_the_next_one_uses_the_kept_registration() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    let (mut old, _) = stream(program.address, "echo").await;
    assert_eq!(control.ask("disconnect", json!({})).await["ok"], true);
    ends(&mut old).await;
    assert_eq!(control.last_status()["phase"], "idle");
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["ok"], true);
    let world = program.world.lock().unwrap();
    assert_eq!(world.registers, 1);
    assert_eq!(world.ups, [("CH".to_owned(), false), ("CH".to_owned(), true)]);
}

#[tokio::test]
async fn disconnect_while_connecting_fails_who_waits() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    program.world.lock().unwrap().up_delay = Duration::from_millis(500);
    let asked = control.start("connect", json!({})).await;
    control.phase("connecting").await;
    control.start("disconnect", json!({})).await;
    assert_eq!(control.answer(asked).await["code"], "failed");
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(program.world.lock().unwrap().ups.is_empty());
}

#[tokio::test]
async fn a_dead_kept_registration_is_followed_by_fresh_ones_and_then_it_fails() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    control.ask("disconnect", json!({})).await;
    {
        let mut world = program.world.lock().unwrap();
        world.up_fails = (0..4).map(|_| Some(Fail::new("failed", "The entry gateway did not answer."))).collect();
    }
    let answer = control.ask("connect", json!({})).await;
    assert_eq!((answer["code"].as_str(), answer["words"].as_str()), (Some("failed"), Some("The entry gateway did not answer.")));
    let status = control.last_status().clone();
    assert_eq!(status["phase"], "failed");
    assert_eq!(status["problem"], json!({ "code": "failed", "words": "The entry gateway did not answer." }));
    {
        let world = program.world.lock().unwrap();
        // The kept one is tried twice before anything new is paid for.
        assert_eq!(world.ups.iter().map(|(_, kept)| *kept).collect::<Vec<_>>(), [false, true, true, false, false]);
        assert_eq!(world.avoided[1], ["gw10", "gw11"], "the gateways that failed are not picked again");
    }
    // Too soon: the stream is told of the failure and nothing is tried.
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "failed");
    assert_eq!(program.world.lock().unwrap().ups.len(), 5);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["ok"], true);
}

#[tokio::test]
async fn a_dead_tunnel_is_connected_again() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    let (mut old, _) = stream(program.address, "echo").await;
    control.phase("connected").await;
    program.world.lock().unwrap().tunnels[0].notify_one();
    control.phase("connecting").await;
    control.phase("connected").await;
    ends(&mut old).await;
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.ups.last().unwrap().1), (1, true));
}

#[tokio::test]
async fn gateways_that_let_go_of_the_device_are_registered_with_again() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    let before = control.status(|s| s["phase"] == "connected").await;
    let measured = {
        let mut world = program.world.lock().unwrap();
        world.lets_go = true;
        world.tunnels[0].notify_one();
        world.measured
    };
    control.status(|s| s["phase"] != "connected").await;
    let after = control.status(|s| s["phase"] == "connected").await;
    assert_eq!((&after["entry"], &after["exit"]), (&before["entry"], &before["exit"]), "sites see the same address");
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.ups.len()), (2, 2), "the kept registration, forgotten there, is not tried");
    assert_eq!(world.measured, measured);
}

#[tokio::test]
async fn tunnels_that_keep_dying_young_are_given_up() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    for n in 0..3 {
        control.status(|s| s["phase"] == "connected" && !s["traffic"].is_null()).await;
        program.world.lock().unwrap().tunnels[n].notify_one();
        control.status(|s| s["phase"] != "connected").await;
    }
    if control.last_status()["phase"] != "failed" {
        control.phase("failed").await;
    }
    assert_eq!(program.world.lock().unwrap().tunnels.len(), 3);
}

async fn without_tickets(owed: Option<i64>, fails: bool) -> Program {
    let program = program().await;
    {
        let mut world = program.world.lock().unwrap();
        (world.tickets, world.owed, world.restock_fails) = (0, owed.map(|ago| now() as i64 - ago), fails);
    }
    program
}

#[tokio::test]
async fn a_connection_waits_for_the_tickets_nym_owes_and_goes_on_by_itself() {
    let program = without_tickets(Some(5), false).await;
    let mut control = signed_in(&program).await;
    control.start("connect", json!({})).await;
    let waiting = control.status(|s| s["phase"] == "getting-tickets" && !s["waitingSince"].is_null()).await;
    let since = waiting["waitingSince"].as_i64().expect("since when");
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert_eq!(control.last_status()["phase"], "getting-tickets", "longer than any patience");
    assert_eq!(control.last_status()["waitingSince"], since);
    assert_eq!(program.world.lock().unwrap().registers, 0);
    program.world.lock().unwrap().owed = None;
    let connected = control.phase("connected").await;
    assert!(connected["waitingSince"].is_null());
}

#[tokio::test]
async fn a_wait_for_tickets_ends_when_the_person_stops_it() {
    let program = without_tickets(Some(5), false).await;
    let mut control = signed_in(&program).await;
    control.start("connect", json!({})).await;
    control.phase("getting-tickets").await;
    control.ask("disconnect", json!({})).await;
    assert_eq!(control.last_status()["phase"], "idle");
    program.world.lock().unwrap().owed = None;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(program.world.lock().unwrap().registers, 0, "nothing connects by itself after that");
}

#[tokio::test]
async fn a_stream_is_told_at_once_that_nym_is_slow() {
    let program = without_tickets(Some(600), false).await;
    let mut control = signed_in(&program).await;
    control.start("connect", json!({})).await;
    control.status(|s| s["phase"] == "getting-tickets" && !s["waitingSince"].is_null()).await;
    let began = std::time::Instant::now();
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "failed");
    assert!(reply["words"].as_str().unwrap().contains("connects as soon as they arrive"), "{reply}");
    assert!(began.elapsed() < Duration::from_millis(500));
}

#[tokio::test]
async fn no_tickets_to_be_had_fails_without_registering() {
    let program = without_tickets(None, true).await;
    let mut control = signed_in(&program).await;
    assert_eq!(control.ask("connect", json!({})).await["code"], "failed");
    assert_eq!(program.world.lock().unwrap().registers, 0);
    // The task goes on looking, so the next Connect needs no luck.
    program.world.lock().unwrap().restock_fails = false;
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
}

#[tokio::test]
async fn an_account_signed_in_before_gets_its_tickets_at_the_start() {
    let program = without_tickets(None, false).await;
    let _control = signed_in(&program).await;
    until("restocked", || program.world.lock().unwrap().tickets == 50).await;
}

async fn until(what: &str, done: impl Fn() -> bool) {
    let waited = async {
        while !done() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(WAIT, waited).await.unwrap_or_else(|_| panic!("{what}"));
}

#[tokio::test]
async fn six_hundred_abandoned_streams_are_all_let_go() {
    let program = program().await;
    let _control = signed_in(&program).await;
    for _ in 0..600 {
        let (mut connection, reply) = stream(program.address, "hold").await;
        assert_eq!(reply["ok"], true);
        connection.shutdown().await.unwrap();
    }
    until("every far end is dropped", || program.world.lock().unwrap().held == 0).await;
}

#[tokio::test]
async fn a_client_that_ended_waits_so_long_for_a_silent_server_and_no_longer() {
    let program = program().await;
    let _control = signed_in(&program).await;
    let (mut connection, _) = stream(program.address, "hold").await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(program.world.lock().unwrap().held, 1, "a client that has not ended may wait for ever");
    connection.shutdown().await.unwrap();
    ends(&mut connection).await;
    until("the far end is dropped", || program.world.lock().unwrap().held == 0).await;
}

#[tokio::test]
async fn only_so_many_streams_are_open_at_once() {
    let program = program_with(Timings { max_streams: 3, ..timings() }).await;
    let _control = signed_in(&program).await;
    let mut open = Vec::new();
    for _ in 0..3 {
        let (connection, reply) = stream(program.address, "echo").await;
        assert_eq!(reply["ok"], true);
        open.push(connection);
    }
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "failed");
    let mut gone = open.pop().unwrap();
    gone.shutdown().await.unwrap();
    ends(&mut gone).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(stream(program.address, "echo").await.1["ok"], true);
    assert_eq!(Timings::default().max_streams, 1024);
}

#[tokio::test]
async fn a_dial_nobody_waits_for_gives_its_place_back() {
    let program = program_with(Timings { max_streams: 1, ..timings() }).await;
    let _control = signed_in(&program).await;
    let mut dial = tokio::net::TcpStream::connect(program.address).await.unwrap();
    dial.write_all(b"{\"kind\":\"stream\",\"host\":\"never\",\"port\":443}\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(stream(program.address, "echo").await.1["code"], "failed", "the place is taken");
    drop(dial);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(stream(program.address, "echo").await.1["ok"], true);
}

#[tokio::test]
async fn a_cancelled_registration_is_finished_and_used_by_the_next_connect() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    program.world.lock().unwrap().register_delay = Duration::from_millis(400);
    let asked = control.start("connect", json!({})).await;
    control.phase("registering").await;
    control.start("disconnect", json!({})).await;
    assert_eq!(control.answer(asked).await["code"], "failed");
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
    assert_eq!(program.world.lock().unwrap().registers, 1);
}

#[tokio::test]
async fn an_old_registration_is_replaced_at_the_next_connection_and_used_if_that_fails() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    control.ask("disconnect", json!({})).await;
    {
        let mut world = program.world.lock().unwrap();
        world.old = true;
        world.up_fails = [Some(Fail::new("failed", "The exit gateway did not answer.")), None].into();
    }
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
    let world = program.world.lock().unwrap();
    assert_eq!(world.registers, 2);
    assert_eq!(world.avoided[1], ["gw11"], "not the same exit again");
    assert_eq!(world.ups.iter().map(|(_, kept)| *kept).collect::<Vec<_>>(), [false, false, true]);
}

#[tokio::test]
async fn an_old_tunnel_is_replaced_once_nothing_runs_through_it() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    program.world.lock().unwrap().old = true;
    let (mut connection, _) = stream(program.address, "echo").await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(program.world.lock().unwrap().registers, 1, "never under an open stream");
    echoes(&mut connection, b"still here").await;
    drop(connection);
    control.status(|s| s["phase"] == "registering").await;
    control.phase("connected").await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(program.world.lock().unwrap().registers, 2);
}

#[tokio::test]
async fn a_gateway_that_gave_nothing_for_its_payment_is_left_and_three_are_enough() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    for n in 0..3 {
        control.status(|s| s["phase"] == "connected" && !s["traffic"].is_null()).await;
        program.world.lock().unwrap().unpaid[n].notify_one();
        control.status(|s| s["phase"] != "connected").await;
    }
    if control.last_status()["phase"] != "failed" {
        control.phase("failed").await;
    }
    {
        let world = program.world.lock().unwrap();
        assert_eq!((world.registers, world.tunnels.len()), (3, 3), "a new registration each time, and then none");
        assert!(world.ups.iter().all(|(_, kept)| !kept));
        assert!(world.avoided[1].contains(&"gw11".to_owned()) && world.avoided[2].contains(&"gw21".to_owned()));
    }
    let logged = |words: &str| control.lines.iter().any(|l| l["text"].as_str().is_some_and(|t| t.contains(words)));
    assert!(logged("gateway gw11 took a payment"));
    assert!(logged("connected, CH gw10 to DE gw11"));
}

#[tokio::test]
async fn a_tunnel_that_a_payment_does_not_prolong_is_replaced_beside_its_streams() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    let before = control.status(|s| s["phase"] == "connected").await;
    let (mut running, _) = stream(program.address, "echo").await;
    program.world.lock().unwrap().stray[0].notify_one();
    until("another tunnel is up", || program.world.lock().unwrap().tunnels.len() == 2).await;
    echoes(&mut running, b"ping").await;
    let (mut second, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["ok"], true);
    assert_eq!(control.last_status()["phase"], "connected");
    assert_eq!(control.last_status()["exit"], before["exit"], "sites see the same address");
    assert_eq!(program.world.lock().unwrap().downs, 0, "the first one carries its stream");
    running.shutdown().await.unwrap();
    ends(&mut running).await;
    until("the first tunnel ends with its last stream", || program.world.lock().unwrap().downs == 1).await;
    echoes(&mut second, b"ping").await;

    // The same gateway a second time: another is taken.
    program.world.lock().unwrap().stray[1].notify_one();
    until("a third tunnel is up", || program.world.lock().unwrap().tunnels.len() == 3).await;
    echoes(&mut second, b"ping").await;
    let exit = before["exit"]["id"].as_str().unwrap().to_owned();
    assert!(program.world.lock().unwrap().avoided[2].contains(&exit));

    // Disconnecting ends the one that is only finishing its streams too.
    control.ask("disconnect", json!({})).await;
    ends(&mut second).await;
    until("all are taken down", || program.world.lock().unwrap().downs == 3).await;
}

#[tokio::test]
async fn registrations_that_take_the_place_of_a_tunnel_are_three_an_hour() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    let tunnels = |n: usize| program.world.lock().unwrap().tunnels.len() == n;
    let tickets = program.world.lock().unwrap().tickets;
    for n in 0..3 {
        program.world.lock().unwrap().stray[n].notify_one();
        until("another takes its place", || tunnels(n + 2)).await;
    }
    program.world.lock().unwrap().stray[3].notify_one();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(tunnels(4), "the fourth goes on as it is");
    assert_eq!(program.world.lock().unwrap().tickets, tickets - 3);
    assert_eq!(stream(program.address, "echo").await.1["ok"], true);
}

#[tokio::test]
async fn a_tunnel_goes_on_when_none_could_take_its_place() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    control.status(|s| s["phase"] == "connected").await;
    let (mut running, _) = stream(program.address, "echo").await;
    program.world.lock().unwrap().register_fails = vec![Fail::new("failed", "No room."); 3].into();
    program.world.lock().unwrap().stray[0].notify_one();
    until("it was tried", || program.world.lock().unwrap().registers == 4).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    echoes(&mut running, b"ping").await;
    assert_eq!(stream(program.address, "echo").await.1["ok"], true);
    assert_eq!((&control.last_status()["phase"], &control.last_status()["problem"]), (&json!("connected"), &json!(null)));
}

#[tokio::test]
async fn tickets_are_asked_for_as_soon_as_a_person_signs_in() {
    let program = program().await;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    control.ask("login", json!({ "passphrase": PASSPHRASE })).await;
    until("restocked", || program.world.lock().unwrap().restocks >= 1).await;
}

#[tokio::test]
async fn signing_out_is_said_while_it_lasts_and_what_became_of_the_device_after() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    program.world.lock().unwrap().logout_delay = Duration::from_millis(200);
    let answer = control.ask("logout", json!({})).await;
    assert_eq!((answer["ok"].clone(), answer["removed"].clone()), (json!(true), json!(true)));
    let phases = control.phases();
    assert!(phases.contains(&"signing-out") && phases.last() == Some(&"signed-out"), "{phases:?}");
}

#[tokio::test]
async fn a_refresh_told_the_account_is_gone_signs_out_and_says_why() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    program.world.lock().unwrap().refresh_fails = Some("inactive-account");
    assert_eq!(control.ask("refresh", json!({})).await["code"], "inactive-account");
    let status = control.last_status();
    assert_eq!((status["phase"].as_str(), status["problem"]["code"].as_str()), (Some("signed-out"), Some("inactive-account")));
    let saved: Value = serde_json::from_str(control.saved.as_deref().unwrap()).unwrap();
    assert!(saved["link"].is_null());
    assert_eq!(stream(program.address, "echo").await.1["code"], "signed-out");
}

async fn with_speeds(speeds: &[u64], direct: Option<u64>) -> (Program, Control) {
    let program = program().await;
    {
        let mut world = program.world.lock().unwrap();
        world.speeds = speeds.iter().copied().collect();
        world.direct = direct;
    }
    let control = signed_in(&program).await;
    (program, control)
}

#[tokio::test]
async fn slow_new_gateways_are_left_for_others_before_anything_runs_through_them() {
    let (program, mut control) = with_speeds(&[40_000, 2_000_000], Some(4_000_000)).await;
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
    assert!(control.phases().contains(&"measuring"));
    assert_eq!(control.last_status()["entry"]["id"], "gw20");
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.measured, world.downs), (2, 2, 1));
    assert_eq!(world.avoided[1], ["gw10", "gw11"]);
}

#[tokio::test]
async fn when_all_are_slow_the_fastest_is_kept_and_used_again() {
    let (program, mut control) = with_speeds(&[40_000, 90_000, 60_000], None).await;
    assert_eq!(control.ask("connect", json!({ "entry": "CH" })).await["ok"], true);
    assert_eq!(control.last_status()["entry"]["id"], "gw20", "the second of three");
    {
        let world = program.world.lock().unwrap();
        assert_eq!((world.registers, world.downs), (3, 2));
    }
    control.ask("disconnect", json!({})).await;
    control.ask("connect", json!({ "entry": "CH" })).await;
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.measured), (3, 3), "a kept registration is not measured or replaced");
}

#[tokio::test]
async fn gateways_are_not_blamed_for_a_slow_line_or_for_a_speed_nobody_knows() {
    for (speeds, direct) in [(vec![40_000], Some(120_000)), (vec![], Some(4_000_000))] {
        let (program, mut control) = with_speeds(&speeds, direct).await;
        control.ask("connect", json!({})).await;
        assert_eq!(program.world.lock().unwrap().registers, 1);
    }
}

#[tokio::test]
async fn a_person_can_ask_for_other_gateways() {
    let (program, mut control) = with_speeds(&[], None).await;
    control.ask("connect", json!({})).await;
    assert_eq!(control.ask("connect", json!({ "fresh": true })).await["ok"], true);
    assert_eq!(control.last_status()["entry"]["id"], "gw20");
    let world = program.world.lock().unwrap();
    assert_eq!((world.registers, world.avoided[1].clone()), (2, vec!["gw10".to_owned(), "gw11".to_owned()]));
}

#[tokio::test]
async fn a_network_that_comes_back_is_used_within_moments_however_long_it_was_gone() {
    let program = program().await;
    let _control = signed_in(&program).await;
    let gone = Fail::new("offline", "no answer came");
    program.world.lock().unwrap().register_fails = (0..60).map(|_| gone.clone()).collect();
    for _ in 0..12 {
        assert_eq!(stream(program.address, "echo").await.1["ok"], false);
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    program.world.lock().unwrap().register_fails.clear();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(stream(program.address, "echo").await.1["ok"], true, "not after the pause that doubles");
}
