use super::*;

#[tokio::test]
async fn request_begin_cannot_cross_browser_selection_and_end_does_not_wait_for_attach() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        config::load_or_init(home.path()).unwrap(),
    );
    let (a, _rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("A", a);
    let params = json!({"requestId":"request-a","clientId":"A","tabId":42});
    let lock = state.selection.write().await;
    let reply = extension_request(&state, "busy".into(), "request.begin", &params, Some("A")).await;
    assert!(
        matches!(reply, Envelope::Res { ok: false, .. }),
        "{reply:?}"
    );
    drop(lock);
    let reply =
        extension_request(&state, "begin".into(), "request.begin", &params, Some("A")).await;
    assert!(matches!(reply, Envelope::Res { ok: true, .. }), "{reply:?}");
    let _lock = state.selection.write().await;
    let reply = extension_request(&state, "stop".into(), "request.end", &params, Some("A")).await;
    assert!(matches!(reply, Envelope::Res { ok: true, .. }), "{reply:?}");
    assert!(
        state
            .ops
            .request_target(Some("request-a"), "A", None)
            .is_err()
    );
}

#[tokio::test]
async fn browser_use_reports_a_selection_it_could_not_save() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = config::load_or_init(dir.path()).unwrap();
    let blocker = dir.path().join("blocker");
    std::fs::write(&blocker, "").unwrap();
    for (home, saved) in [
        (blocker.join("home"), false),
        (dir.path().to_path_buf(), true),
    ] {
        let state = ServerState::new(home, cfg.clone());
        let (a, _from_a) = tokio::sync::mpsc::unbounded_channel();
        let (b, _from_b) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("A", a);
        state.registry.register("B", b);
        let reply = extension_request(
            &state,
            "use".into(),
            "browser.use",
            &json!({"clientId":"B"}),
            Some("A"),
        )
        .await;
        let Envelope::Res {
            ok: true,
            result: Some(result),
            ..
        } = reply
        else {
            panic!("the selection itself must succeed: {reply:?}")
        };
        assert_eq!(result["selected"], "B");
        assert_eq!(result["persisted"], saved, "{result}");
        assert_eq!(
            result["persistError"]
                .as_str()
                .is_some_and(|reason| !reason.is_empty()),
            !saved,
            "{result}"
        );
        assert_eq!(state.registry.selected_client().as_deref(), Some("B"));
    }
    assert_eq!(
        config::load_or_init(dir.path())
            .unwrap()
            .selected_client_id
            .as_deref(),
        Some("B")
    );
}

#[tokio::test]
async fn abort_notifies_the_operation_owner_after_selection_has_changed() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        config::load_or_init(home.path()).unwrap(),
    );
    let (a, mut from_a) = tokio::sync::mpsc::unbounded_channel();
    let (b, mut from_b) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("A", a);
    state.registry.register("B", b);
    let op = state.ops.attach(1, "A").unwrap();
    state.registry.use_browser("B");
    let reply = extension_request(
        &state,
        "stop".into(),
        "operation.abort",
        &json!({"operationId":op.id}),
        Some("B"),
    )
    .await;
    assert!(matches!(reply, Envelope::Res { ok: true, .. }));
    let cancel = parse_envelope(&from_a.recv().await.unwrap()).unwrap();
    assert!(
        matches!(cancel, Envelope::Req { ref method, ref params, .. } if method == "browser.cancel" && params["operationId"] == op.id)
    );
    while let Ok(text) = from_b.try_recv() {
        assert!(
            matches!(parse_envelope(&text).unwrap(), Envelope::Evt { .. }),
            "B may receive status, but never A's cancellation"
        );
    }
}

#[tokio::test]
async fn pending_begins_does_not_abort_live_task_before_finish() {
    let pending = PendingBegins::new();
    pending.reserve("req-1".into(), "rpc-1".into());
    assert!(pending.is_current("req-1", "rpc-1"));
    let task = tokio::spawn(async { tokio::time::sleep(Duration::from_secs(5)).await });
    pending.attach_handle("req-1", "rpc-1", task.abort_handle());
    assert!(!task.is_finished());
    pending.finish("req-1", "rpc-1");
    assert!(!pending.is_current("req-1", "rpc-1"));
    task.abort();
}

#[test]
fn harness_control_is_extension_only() {
    for name in [
        "catalog", "sessions", "create", "rename", "remove", "select", "messages", "send",
        "cancel", "events", "state", "reply",
    ] {
        let method = format!("agent.{name}");
        assert!(Role::Extension.allows(&method), "{method}");
        assert!(!Role::Mcp.allows(&method), "{method}");
    }
    assert!(!Role::Extension.allows("agent.exec"));
}

#[test]
fn automation_methods_are_extension_only_and_denied_for_mcp() {
    for method in [
        "playbook.list",
        "playbook.save",
        "playbook.run",
        "sitenote.save",
        "schedule.save",
        "watch.save",
        "inbox.list",
        "audit.list",
        "handoff.report",
        "handoff.resume",
        "batch.parseFile",
        "batch.exportWorkdir",
        "batch.readUploadFile",
    ] {
        assert!(Role::Extension.allows(method), "{method}");
        assert!(!Role::Mcp.allows(method), "{method}");
    }
    assert!(!Role::Extension.allows("batch.execShell"));
}

#[tokio::test]
async fn expired_agent_cannot_reuse_a_panel_request_or_start_an_unrelated_operation() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        config::load_or_init(home.path()).unwrap(),
    );
    let caller = router::Caller {
        runtime_id: Some("ab-agent-expired".into()),
        session: Some("ses_1".into()),
        ..Default::default()
    };
    let result =
        router::call_tool_as(&state, &caller, "browser_tabs", json!({"action":"new"})).await;
    assert_eq!(result.error.unwrap().code, ErrorCode::OperationInvalid);
}

#[test]
fn native_tools_with_no_verified_vision_never_include_pointer() {
    for initial in [
        vec![],
        vec!["browser_dialog".into()],
        vec!["browser_pointer".into()],
    ] {
        let caller = router::Caller {
            runtime_id: Some("ab-agent-launch".into()),
            ..Default::default()
        };
        let hidden = hidden_for(&caller, &initial);
        assert_eq!(
            hidden.iter().filter(|s| **s == "browser_pointer").count(),
            1
        );
        assert_eq!(hidden_for(&router::Caller::default(), &initial), initial);
    }
}
