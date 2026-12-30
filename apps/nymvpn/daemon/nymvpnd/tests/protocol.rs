//! The door and the control line: every row of `PROTOCOL.md`'s tables.

mod common;

use common::*;
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

#[tokio::test]
async fn init_reads_the_state_and_sends_a_status() {
    let program = program().await;
    let mut control = Control::open(&program).await;
    let answer = control.ask("init", json!({ "state": null })).await;
    assert_eq!((answer["ok"].clone(), answer["signedIn"].clone()), (json!(true), json!(false)));
    let status = control.phase("signed-out").await;
    for member in ["account", "subscription", "usage", "tickets", "entry", "exit", "traffic", "problem"] {
        assert!(status.as_object().unwrap().contains_key(member) && status[member].is_null(), "{member}");
    }
}

#[tokio::test]
async fn a_state_of_another_version_or_no_json_is_signed_out() {
    for state in ["nonsense".to_owned(), json!({ "version": 2, "account": {} }).to_string()] {
        let program = program().await;
        let mut control = Control::open(&program).await;
        let answer = control.ask("init", json!({ "state": state })).await;
        assert_eq!(answer["signedIn"], false);
    }
}

#[tokio::test]
async fn a_question_before_init_fails() {
    let program = program().await;
    let mut control = Control::open(&program).await;
    let answer = control.ask("countries", json!({})).await;
    assert_eq!((answer["ok"].clone(), answer["code"].clone()), (json!(false), json!("failed")));
}

#[tokio::test]
async fn login_saves_the_state_and_no_line_holds_the_passphrase() {
    let program = program().await;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    let wrong = control.ask("login", json!({ "passphrase": format!("{PASSPHRASE} extra") })).await;
    assert_eq!(wrong["code"], "bad-passphrase");
    let answer = control.ask("login", json!({ "passphrase": PASSPHRASE })).await;
    assert_eq!(answer["ok"], true);
    let status = control.last_status().clone();
    assert_eq!(status["phase"], "idle");
    assert_eq!(status["account"]["id"], "n1abcdefghijklmnop");
    assert_eq!(status["subscription"], json!({ "active": true, "until": "2027-01-22T00:00:00Z", "kind": "freepass" }));
    assert_eq!(status["usage"], json!({ "usedGB": 1.5, "limitGB": 2000.0, "resetsOn": null }));
    assert_eq!(status["tickets"], json!({ "entry": 50, "exit": 50 }));
    assert!(control.phases().contains(&"checking"));
    let saved: Value = serde_json::from_str(control.saved.as_deref().unwrap()).unwrap();
    assert_eq!(saved, json!({ "version": 1, "account": { "who": "someone" }, "link": null }));
    for line in &control.lines {
        let text = line.to_string();
        assert!(PASSPHRASE.split(' ').all(|word| !text.contains(word)), "{text}");
        if line["event"] == "log" {
            assert!(!text.contains("n1abcdefg"), "more than 8 characters of the account: {text}");
        }
    }
}

#[tokio::test]
async fn login_says_an_account_was_made_only_when_it_is_told_so() {
    for (fields, made) in [(json!({ "passphrase": PASSPHRASE }), false), (json!({ "passphrase": PASSPHRASE, "made": true }), true)] {
        let program = program().await;
        let mut control = Control::open(&program).await;
        control.ask("init", json!({ "state": null })).await;
        assert_eq!(control.ask("login", fields).await["ok"], true);
        assert_eq!(control.last_status()["account"]["made"], made);
    }
}

#[tokio::test]
async fn login_passes_each_code_on() {
    for code in ["unknown-account", "inactive-account", "device-limit", "offline", "failed"] {
        let program = program().await;
        program.world.lock().unwrap().login_fails = Some(code);
        let mut control = Control::open(&program).await;
        control.ask("init", json!({ "state": null })).await;
        let answer = control.ask("login", json!({ "passphrase": PASSPHRASE })).await;
        assert_eq!((answer["ok"].clone(), answer["code"].as_str()), (json!(false), Some(code)));
    }
}

#[tokio::test]
async fn an_account_with_no_subscription_signs_in_and_says_so() {
    let program = program().await;
    program.world.lock().unwrap().subscribed = false;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    assert_eq!(control.ask("login", json!({ "passphrase": PASSPHRASE })).await["ok"], true);
    assert_eq!(control.last_status()["phase"], "no-subscription");
    assert_eq!(control.ask("connect", json!({})).await["code"], "no-subscription");
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "no-subscription");
    assert_eq!(program.world.lock().unwrap().registers, 0);
}

#[tokio::test]
async fn logout_saves_an_empty_state() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.ask("connect", json!({})).await;
    assert_eq!(control.ask("logout", json!({})).await["ok"], true);
    let saved: Value = serde_json::from_str(control.saved.as_deref().unwrap()).unwrap();
    assert_eq!(saved, json!({ "version": 1, "account": null, "link": null }));
    assert_eq!(control.last_status()["phase"], "signed-out");
    assert_eq!(program.world.lock().unwrap().logouts, 1);
    let (_, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["code"], "signed-out");
}

#[tokio::test]
async fn refresh_reads_the_account_again() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    program.world.lock().unwrap().subscribed = false;
    assert_eq!(control.ask("refresh", json!({})).await["ok"], true);
    assert_eq!(control.last_status()["phase"], "no-subscription");
    program.world.lock().unwrap().refresh_fails = Some("offline");
    assert_eq!(control.ask("refresh", json!({})).await["code"], "offline");
}

#[tokio::test]
async fn countries_ask_the_page_for_http() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    let answer = control.ask("countries", json!({})).await;
    assert_eq!(answer["countries"], json!([{ "code": "CH", "entry": 2, "exit": 1 }]));
    let asked = control.lines.iter().find(|l| l["ask"] == "http").unwrap();
    assert_eq!(asked["method"], "GET");
    assert_eq!(asked["headers"], json!({ "Accept": "application/json" }));
    assert_eq!((asked["body"].clone(), asked["timeoutMs"].clone()), (Value::Null, json!(200)));
}

#[tokio::test]
async fn a_page_that_never_answers_http_ends_the_question() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.answers_http = false;
    let answer = control.ask("countries", json!({})).await;
    assert_eq!((answer["ok"].clone(), answer["code"].clone()), (json!(false), json!("offline")));
}

#[tokio::test]
async fn questions_run_beside_each_other() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    control.answers_http = false;
    let slow = control.start("countries", json!({})).await;
    let quick = control.ask("disconnect", json!({})).await;
    assert_eq!(quick["ok"], true);
    assert_eq!(control.answer(slow).await["ok"], false);
}

#[tokio::test]
async fn a_garbled_or_missing_first_line_closes() {
    let program = program().await;
    let long = format!("{{\"kind\":\"control\",\"pad\":\"{}\"}}\n", "x".repeat(5000));
    for first in [&b"hello\n"[..], b"{\"kind\":\"other\"}\n", b"{\"kind\":", long.as_bytes()] {
        let mut connection = TcpStream::connect(program.address).await.unwrap();
        let _ = connection.write_all(first).await;
        let mut got = Vec::new();
        let _ = tokio::time::timeout(WAIT, connection.read_to_end(&mut got)).await.expect("closed");
        assert!(got.is_empty());
    }
    assert!(!program.task.is_finished());
}

#[tokio::test]
async fn a_stream_without_a_destination_is_refused() {
    let program = program().await;
    let mut connection = TcpStream::connect(program.address).await.unwrap();
    connection.write_all(b"{\"kind\":\"stream\",\"port\":443}\n").await.unwrap();
    let mut got = String::new();
    connection.read_to_string(&mut got).await.unwrap();
    assert!(got.contains("\"failed\""));
}

#[tokio::test]
async fn the_control_line_ending_ends_the_program() {
    let program = program().await;
    let control = signed_in(&program).await;
    drop(control);
    tokio::time::timeout(WAIT, program.task).await.expect("the program ends").unwrap();
}

#[tokio::test]
async fn a_second_control_line_ends_the_first_and_the_program_goes_on() {
    let program = program().await;
    let mut first = signed_in(&program).await;
    let mut second = Control::open(&program).await;
    assert_eq!(second.ask("init", json!({ "state": null })).await["signedIn"], true);
    while first.line().await.is_some() {}
    assert!(!program.task.is_finished());
    second.phase("idle").await;
}
