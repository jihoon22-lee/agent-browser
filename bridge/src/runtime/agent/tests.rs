use super::*;

#[test]
fn pi_models_are_sanitized_and_omp_groups_are_flattened() {
    let pi = catalog::pi(
        &json!({"models":[{"provider":"fixture","id":"demo","name":"Local","apiKey":"not-for-panel","baseUrl":"private","input":["text","image"],"reasoning":true}]}),
    );
    assert_eq!(pi[0]["providerID"], "fixture");
    assert_eq!(pi[0]["image"], true);
    assert!(!pi.to_string().contains("private"));
    assert!(!pi.to_string().contains("not-for-panel"));
    let omp = catalog::omp(
        &json!({"configOptions":[{"id":"model","options":[{"group":"f","options":[{"value":"fixture/a/model","name":"M"}]}]},{"id":"thinking","options":[{"value":"low"},{"value":"high"}]}]}),
    );
    assert_eq!(omp["models"][0]["modelID"], "a/model");
    assert_eq!(omp["models"][0]["variants"], json!(["low", "high"]));
}

#[test]
fn pi_and_omp_replay_keep_browser_tool_calls_and_drop_system_messages() {
    let mut t = transcript::Transcript::new("agent_s");
    t.pi_history(&json!([{"role":"system","content":"ignored"},{"role":"user","content":"go"},
        {"role":"assistant","content":[{"type":"toolCall","id":"call","name":"mcp__agentbrowser__browser_tabs","arguments":{"action":"list"}}]},
        {"role":"toolResult","toolCallId":"call","content":[{"type":"text","text":"result"}]},
        {"role":"assistant","content":[{"type":"text","text":"done"}]}]));
    let rows = t.messages();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1]["parts"][0]["tool"], "browser_tabs");
    assert_eq!(rows[1]["parts"][0]["state"]["output"], "result");
    assert!(!rows.to_string().contains("ignored"));
    let mut o = transcript::Transcript::new("agent_s");
    o.omp_update(
        &json!({"sessionUpdate":"user_message_chunk","content":{"text":"go"}}),
        true,
    );
    o.omp_update(&json!({"sessionUpdate":"tool_call","toolCallId":"call","name":"mcp__agentbrowser_browser_tabs","rawInput":{"action":"list"}}),true);
    o.omp_update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"call","status":"completed","rawOutput":{"content":[{"type":"text","text":"result"}]}}),true);
    o.omp_update(
        &json!({"sessionUpdate":"agent_message_chunk","content":{"text":"done"}}),
        true,
    );
    assert_eq!(o.messages()[1]["parts"][0]["tool"], "browser_tabs");
    assert_eq!(o.messages()[1]["parts"][0]["state"]["output"], "result");
}

#[test]
fn access_keys_bind_the_physical_storage_and_never_expose_values() {
    let p: Profile=serde_json::from_value(json!({"id":"pi","kind":"wsl","harness":"pi","directory":"/a","distribution":"Ubuntu","name":"name","executable":"/bin/pi"})).unwrap();
    let mut moved = p.clone();
    moved.env = Some(BTreeMap::from([(
        "PI_CODING_AGENT_DIR".into(),
        "/private".into(),
    )]));
    assert_ne!(store_key(&p), store_key(&moved));
    assert!(!store_key(&moved).contains("private"));
    moved = p.clone();
    moved.directory = "/b".into();
    assert_ne!(store_key(&p), store_key(&moved));
}

#[tokio::test]
async fn another_bridge_cannot_change_a_live_harness_profile() {
    let tmp = tempfile::tempdir().unwrap();
    let manager = Manager::new(tmp.path().into(), 4317);
    let p:Profile=serde_json::from_value(json!({"id":"shared","kind":"wsl","harness":"pi","directory":"/work","distribution":"Ubuntu","name":"test","executable":"/usr/bin/pi"})).unwrap();
    manager.save(p.clone(), true).unwrap();
    let second = Manager::new(tmp.path().into(), 4317);
    let guard = manager.agent_lock(&p.id).unwrap();
    assert!(second.agent_lock(&p.id).is_err());
    assert!(second.save(p.clone(), false).is_err());
    assert!(second.stop(&p.id).await.is_err());
    assert!(second.delete(&p.id).await.is_err());
    drop(guard);
    second.save(p.clone(), false).unwrap();
    second.delete(&p.id).await.unwrap();
}

#[test]
fn several_prompts_block_an_update_until_the_last_one_finishes() {
    let tmp = tempfile::tempdir().unwrap();
    let first = active_run(tmp.path()).unwrap();
    let second = active_run(tmp.path()).unwrap();
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(tmp.path().join("agents/active.lock"))
        .unwrap();
    assert!(file.try_lock().is_err());
    drop(first);
    assert!(file.try_lock().is_err());
    drop(second);
    file.try_lock().unwrap();
    assert!(active_run(tmp.path()).is_err());
    file.unlock().unwrap();
    active_run(tmp.path()).unwrap();
}

#[test]
fn interrupted_turns_survive_replay_without_storing_a_second_transcript() {
    let mut entry = Entry::default();
    entry.submitted("msg_lost").unwrap();
    assert!(entry.submitted("msg_lost").is_err());
    entry.submitted("msg_ok").unwrap();
    entry.completed("msg_ok");
    let payload = serde_json::to_string(&entry).unwrap();
    assert!(!payload.contains("private prompt"));
    let entry: Entry = serde_json::from_str(&payload).unwrap();
    let mut history = Transcript::new("fixture");
    history.start("msg_lost", "private prompt", &Value::Null, "");
    history.start("msg_ok", "new request", &Value::Null, "");
    history.finish(None);
    history.restore_receipts(&entry);
    assert!(history.messages()[1]["info"]["error"].is_object());
    assert!(history.messages()[3]["info"]["error"].is_null());
    assert_eq!(history.messages().as_array().unwrap().len(), 4);

    let mut entry = Entry::default();
    entry.submitted("msg_unwritten").unwrap();
    let mut history = Transcript::new("fixture");
    history.restore_receipts(&entry);
    assert!(history.messages()[1]["info"]["error"].is_object());
    assert_eq!(history.messages()[1]["info"]["parentID"], "msg_unwritten");
}

#[test]
fn a_selection_is_checked_before_creating_or_switching_a_session() {
    let catalog = json!({"models":[{"providerID":"test","modelID":"m","variants":["low","high"]}],"modes":["default","plan"]});
    let model = json!({"providerID":"test","modelID":"m","variant":"high"});
    catalog::validate(&catalog, &json!({"model":model,"agent":"plan"})).unwrap();
    for selection in [
        json!({"model":{"providerID":"test","modelID":"missing"}}),
        json!({"model":{"providerID":"test","modelID":"m","variant":"unsupported"}}),
        json!({"agent":"stale-mode"}),
        json!({"agent":42}),
        json!({"model":true}),
    ] {
        assert!(catalog::validate(&catalog, &selection).is_err());
    }
}

#[test]
fn pi_pointer_needs_the_actual_model_call_and_matching_in_flight_arguments() {
    let args = json!({"captureId":"cap","x":4,"y":9});
    let msg = json!({"role":"assistant","stopReason":"toolUse","provider":"provider","model":"model","content":[
        {"type":"toolCall","name":"mcp__agentbrowser__browser_pointer","id":"call","arguments":args}
    ]});
    let start =
        json!({"toolCallId":"call","toolName":"mcp__agentbrowser__browser_pointer","args":args});
    for (image, provider, model) in [
        (false, "provider", "model"),
        (true, "wrong", "model"),
        (true, "provider", "wrong"),
    ] {
        let mut proof = PointerProof::default();
        proof.observe_message(&msg, provider, model, image);
        proof.start(&start);
        assert!(!proof.matches(&args));
    }
    let mut proof = PointerProof::default();
    proof.observe_message(&msg, "provider", "model", true);
    assert!(!proof.matches(&args));
    proof.start(&json!({"toolCallId":"different","toolName":"mcp__agentbrowser__browser_pointer","args":args}));
    assert!(!proof.matches(&args));
    proof.start(&start);
    assert!(!proof.matches(&json!({"captureId":"cap","x":4,"y":10})));
    assert!(proof.matches(&args));
    proof.end("call");
    assert!(!proof.matches(&args));
    let mut duplicate = msg.clone();
    duplicate["content"]
        .as_array_mut()
        .unwrap()
        .push(msg["content"][0].clone());
    proof.observe_message(&duplicate, "provider", "model", true);
    proof.start(&start);
    assert!(!proof.matches(&args));
}

#[test]
fn native_receipt_polling_does_not_need_a_live_worker_or_transcript() {
    let mut state = State::default();
    assert_eq!(state.delivery("s", "m"), "gone");
    let mut entry = Entry::default();
    state.entries.insert("s".into(), entry.clone());
    assert_eq!(state.delivery("s", "m"), "unseen");
    entry.submitted("m").unwrap();
    state.entries.insert("s".into(), entry.clone());
    assert_eq!(state.delivery("s", "m"), "interrupted");
    entry.completed("m");
    state.entries.insert("s".into(), entry);
    assert_eq!(state.delivery("s", "m"), "completed");
    assert_eq!(state.delivery("s", "another"), "unseen");
}

#[test]
fn large_tool_results_keep_the_latest_prompt_answer_and_failure_visible_as_a_pair() {
    let mut t = Transcript::new("fixture");
    t.start("msg_old", "old", &Value::Null, "");
    t.start("msg_large", "한글 질문", &Value::Null, "");
    // Escaping in the actual JSON frame matters as well as the raw byte count.
    let output = json!([{"text":"\u{0001}한글".repeat(14500)}]);
    for i in 0..120 {
        t.omp_update(
            &json!({"sessionUpdate":"tool_call","toolCallId":i.to_string(),"name":"test"}),
            false,
        );
        t.omp_update(&json!({"sessionUpdate":"tool_call_update","toolCallId":i.to_string(),"status":"completed","content":output}),false);
    }
    t.omp_update(
        &json!({"sessionUpdate":"agent_message_chunk","content":{"text":"최종 응답"}}),
        false,
    );
    t.finish(Some("interrupted"));
    let rows = t.messages();
    let rows = rows.as_array().unwrap();
    assert!(rows.len() >= 2 && rows.len().is_multiple_of(2));
    let latest = rows.last().unwrap();
    assert_eq!(rows[rows.len() - 2]["parts"][0]["text"], "한글 질문");
    assert_eq!(latest["info"]["parentID"], "msg_large");
    assert_eq!(latest["info"]["error"]["data"]["message"], "interrupted");
    let parts = latest["parts"].as_array().unwrap();
    assert!(parts[0]["text"].as_str().unwrap().contains("생략"));
    assert_eq!(parts.last().unwrap()["text"], "최종 응답");
    assert_eq!(parts[parts.len() - 2]["callID"], "119");
    assert!(serde_json::to_vec(&rows).unwrap().len() < 16 * 1024 * 1024);
}

#[test]
fn many_history_turns_drop_oldest_whole_turns_while_retaining_the_latest() {
    let mut t = Transcript::new("fixture");
    for i in 0..124 {
        t.start(&format!("msg_{i}"), "question", &Value::Null, "");
        t.omp_update(
            &json!({"sessionUpdate":"agent_message_chunk","content":{"text":"답".repeat(60000)}}),
            false,
        );
        t.finish(None);
    }
    let rows = t.messages();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.first().unwrap()["info"]["role"], "user");
    assert_eq!(rows.last().unwrap()["info"]["parentID"], "msg_123");
    assert!(rows.len() < 200 && rows.len().is_multiple_of(2));
    assert!(serde_json::to_vec(&rows).unwrap().len() < 16 * 1024 * 1024);
}

#[cfg(unix)]
#[tokio::test]
async fn continuous_pi_and_omp_versions_pass_version_check_and_doctor_verdicts() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let make_exe = |name: &str, out: &str| {
        let p = tmp.path().join(name);
        std::fs::write(&p, format!("#!/bin/sh\necho '{out}'\n")).unwrap();
        let mut perms = std::fs::metadata(&p).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&p, perms).unwrap();
        p.to_string_lossy().into_owned()
    };
    let manager = Manager::new(tmp.path().join("home"), 54378);
    let cases = [
        (
            "pi-old",
            "pi",
            make_exe("pi-17", "1.7.0"),
            "legacy",
            "warning",
        ),
        (
            "pi-base",
            "pi",
            make_exe("pi-18", "1.8.0"),
            "verified",
            "ok",
        ),
        (
            "pi-next",
            "pi",
            make_exe("pi-20", "2.0.0"),
            "compatible",
            "ok",
        ),
        (
            "omp-old",
            "omp",
            make_exe("omp-197", "omp/19.7.1"),
            "legacy",
            "warning",
        ),
        (
            "omp-cur",
            "omp",
            make_exe("omp-198", "omp/19.8.14"),
            "verified",
            "ok",
        ),
        (
            "omp-next",
            "omp",
            make_exe("omp-200", "omp/20.0.0"),
            "compatible",
            "ok",
        ),
    ];
    for (id, harness, exe, expected_verdict, expected_status) in cases {
        let profile: Profile = serde_json::from_value(json!({
            "id": id,
            "name": id,
            "kind": "windows",
            "harness": harness,
            "executable": exe,
            "directory": tmp.path().to_string_lossy()
        }))
        .unwrap();
        manager.save(profile, false).unwrap();
        let report = manager.doctor(Some(id)).await.unwrap();
        let compat = report["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "compatibility" && c["profileId"] == id)
            .unwrap_or_else(|| panic!("missing compatibility check for {id}: {report}"));
        assert_eq!(compat["verdict"], expected_verdict, "{id}");
        assert_eq!(compat["status"], expected_status, "{id}");
    }
}
