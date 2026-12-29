//! A code for free time, and the words of the account it made.

mod common;

use common::*;
use serde_json::{json, Value};

/// No line holds the code, or a word of the account outside the one answer that is asked for them.
fn tells_nothing(lines: &[Value], words_answer: Option<u64>) {
    for line in lines {
        let text = line.to_string();
        assert!(!text.contains(CODE), "{text}");
        if words_answer.is_none_or(|id| line.get("ask").is_some() || line["id"] != id) {
            assert!(WORDS.split(' ').all(|word| !text.contains(word)), "{text}");
        }
    }
}

#[tokio::test]
async fn a_code_while_signed_out_makes_an_account_and_gives_its_words_only_when_asked() {
    let program = program().await;
    program.world.lock().unwrap().subscribed = false;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    assert_eq!(control.ask("words", json!({})).await["words"], Value::Null);
    let answer = control.ask("redeem", json!({ "code": CODE })).await;
    assert_eq!((answer["ok"].clone(), answer["made"].clone()), (json!(true), json!(true)));
    let status = control.last_status().clone();
    assert_eq!(status["phase"], "idle");
    assert_eq!(status["account"], json!({ "id": "n1abcdefghijklmnop", "made": true }));
    assert!(control.phases().contains(&"checking"));
    let saved: Value = serde_json::from_str(control.saved.as_deref().unwrap()).unwrap();
    assert_eq!(saved, json!({ "version": 1, "account": { "who": "someone new" }, "link": null }));
    let asked = control.start("words", json!({})).await;
    assert_eq!(control.answer(asked).await["words"], WORDS);
    tells_nothing(&control.lines, Some(asked));
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
}

#[tokio::test]
async fn a_code_while_connected_leaves_the_tunnel_up_and_asks_for_tickets_at_once() {
    let program = program().await;
    let mut control = signed_in(&program).await;
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
    let (mut open, reply) = stream(program.address, "echo").await;
    assert_eq!(reply["ok"], true);
    let looked = program.world.lock().unwrap().restocks;
    let kept = control.saved.clone();
    let answer = control.ask("redeem", json!({ "code": CODE })).await;
    assert_eq!((answer["ok"].clone(), answer["made"].clone()), (json!(true), json!(false)));
    echoes(&mut open, b"still here").await;
    assert_eq!(control.last_status()["phase"], "connected");
    assert_eq!(control.last_status()["account"]["made"], false);
    assert_eq!(control.saved, kept, "the registration stays");
    for _ in 0..100 {
        if program.world.lock().unwrap().restocks > looked {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let world = program.world.lock().unwrap();
    assert!(world.restocks > looked);
    assert_eq!((world.downs, world.registers), (0, 1));
    tells_nothing(&control.lines, None);
}

#[tokio::test]
async fn a_refused_code_is_said() {
    let program = program().await;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    for fields in [json!({ "code": "Not-A-Code" }), json!({})] {
        let answer = control.ask("redeem", fields).await;
        assert_eq!((answer["ok"].clone(), answer["code"].clone()), (json!(false), json!("bad-code")));
    }
    assert_eq!(control.last_status()["phase"], "signed-out");
    assert!(control.lines.iter().all(|line| !line.to_string().contains("Not-A-Code")));
}

#[tokio::test]
async fn an_account_not_read_after_its_code_is_read_before_a_connection() {
    let program = program().await;
    program.world.lock().unwrap().unread = true;
    let mut control = Control::open(&program).await;
    control.ask("init", json!({ "state": null })).await;
    assert_eq!(control.ask("redeem", json!({ "code": CODE })).await["ok"], true);
    assert_eq!(control.last_status()["phase"], "no-subscription");
    assert_eq!(control.ask("connect", json!({})).await["ok"], true);
}
