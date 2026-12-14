use super::*;

#[test]
fn a_snapshot_reads_changes_since_an_earlier_snapshot_id_but_not_with_a_query() {
    let snapshot = &tools::find("browser_snapshot").unwrap().schema;
    assert!(validate(snapshot, &json!({"since": 301_234_567})).is_ok());
    assert!(
        validate(snapshot, &json!({"since": "s4h2kxf"})).is_err(),
        "since is the snapshotId number a result returned"
    );
    assert!(validate_action("browser_snapshot", &json!({"since": 7})).is_ok());
    assert!(
        validate_action("browser_snapshot", &json!({"since": 7, "query": "Total"})).is_err(),
        "a diff is of the whole page"
    );
}

#[test]
fn save_pdf_needs_no_download_id_and_has_time_to_print() {
    assert!(validate_action("browser_downloads", &json!({"action":"savePdf"})).is_ok());
    assert!(validate_action("browser_downloads", &json!({"action":"list"})).is_ok());
    for action in ["status", "wait"] {
        assert!(
            validate_action("browser_downloads", &json!({"action":action})).is_err(),
            "{action}"
        );
    }
    assert!(
        timeout_for("browser_downloads", &json!({"action":"savePdf"})) >= Duration::from_secs(30)
    );
    assert_eq!(
        timeout_for(
            "browser_downloads",
            &json!({"action":"wait","downloadId":1})
        ),
        Duration::from_secs(8)
    );
}

#[test]
fn a_page_tool_call_names_the_tool_and_may_take_its_time() {
    assert!(validate_action("browser_webmcp", &json!({"action":"list"})).is_ok());
    assert!(
        validate_action("browser_webmcp", &json!({"action":"call"})).is_err(),
        "call needs the page tool's name"
    );
    assert!(
        validate_action(
            "browser_webmcp",
            &json!({"action":"call","name":"add_note"})
        )
        .is_ok()
    );
    assert!(
        validate(
            &tools::find("browser_webmcp").unwrap().schema,
            &json!({"action":"call","name":"a","input":"text"})
        )
        .is_err(),
        "input is an object"
    );
    assert!(
        timeout_for("browser_webmcp", &json!({"action":"call","name":"a"}))
            >= Duration::from_secs(30)
    );
    assert!(
        OPERATION_TOOLS.contains(&"browser_webmcp"),
        "a bound panel request may omit operationId"
    );
}

/// Actions that the extension runs differently get their own method, as browser_tabs' do.
#[tokio::test]
async fn save_pdf_is_sent_as_its_own_method() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let next = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>| loop {
        let env = parse_envelope(&rx.try_recv().unwrap()).unwrap();
        if !matches!(&env, Envelope::Req { method, .. } if method == "browser.cancel") {
            return env;
        }
    };
    for (name, args, expected) in [
        (
            "browser_downloads",
            json!({"operationId":op.id,"action":"savePdf"}),
            "browser.downloads.savePdf",
        ),
        (
            "browser_downloads",
            json!({"operationId":op.id,"action":"list"}),
            "browser.downloads",
        ),
        (
            "browser_webmcp",
            json!({"operationId":op.id,"action":"list"}),
            "browser.webmcp.list",
        ),
        (
            "browser_webmcp",
            json!({"operationId":op.id,"action":"call","name":"add_note","input":{"text":"x"}}),
            "browser.webmcp.call",
        ),
    ] {
        let mut pending = Box::pin(call_tool(&state, name, args));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        let Envelope::Req { method, .. } = next(&mut rx) else {
            panic!()
        };
        assert_eq!(method, expected);
    }
}

#[test]
fn drag_needs_a_target_and_only_drag_takes_one() {
    assert!(validate_action("browser_click", &json!({"ref":"a","mode":"drag"})).is_err());
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"a","mode":"drag","toRef":"b"})
        )
        .is_ok()
    );
    assert!(validate_action("browser_click", &json!({"ref":"a","toRef":"b"})).is_err());
}

#[test]
fn null_optional_fields_are_omitted_but_required_ones_still_fail() {
    let click = &tools::find("browser_click").unwrap().schema;
    assert!(
        validate(
            click,
            &json!({"ref":"a","mode":null,"toRef":null,"newTab":null})
        )
        .is_ok()
    );
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"a","mode":null,"toRef":null})
        )
        .is_ok()
    );
    assert!(
        validate(click, &json!({"ref":null}))
            .and_then(|_| validate_action(
                "browser_click",
                &without_null_options("browser_click", json!({"ref":null}))
            ))
            .is_err()
    );
}

#[test]
fn an_action_names_its_target_by_ref_or_by_find_but_not_both() {
    for name in ["browser_click", "browser_fill", "browser_select"] {
        let text = if name == "browser_fill" {
            json!("x")
        } else {
            Value::Null
        };
        let with = |extra: Value| {
            let mut args = extra;
            if !text.is_null() {
                args["text"] = text.clone();
            }
            args
        };
        assert!(
            validate_action(name, &with(json!({"ref":"s1f0e1"}))).is_ok(),
            "{name}"
        );
        assert!(
            validate_action(name, &with(json!({"find":"저장"}))).is_ok(),
            "{name}"
        );
        let neither = validate_action(name, &with(json!({}))).unwrap_err();
        assert!(
            neither.message.contains("ref") && neither.message.contains("find"),
            "{name}: the message says what to pass: {}",
            neither.message
        );
        assert!(
            validate_action(name, &with(json!({"ref":"s1f0e1","find":"저장"}))).is_err(),
            "{name}"
        );
        for bad in ["", "   ", &"가".repeat(201)] {
            assert!(
                validate_action(name, &with(json!({"find":bad}))).is_err(),
                "{name} {bad:?}"
            );
        }
        assert!(
            tools::find(name).unwrap().schema["required"]
                .as_array()
                .is_none_or(|r| !r.contains(&json!("ref"))),
            "{name}"
        );
    }
    assert!(
        validate_action("browser_press", &json!({"key":"Enter"})).is_ok(),
        "press may use focus"
    );
    assert!(validate_action("browser_press", &json!({"key":"Enter","find":"검색어"})).is_ok());
    assert!(
        validate_action(
            "browser_press",
            &json!({"key":"Enter","find":"검색어","ref":"s1f0e1"})
        )
        .is_err()
    );
    assert!(
        validate_action(
            "browser_click",
            &json!({"find":"카드","mode":"drag","toRef":"s1f0e2"})
        )
        .is_ok(),
        "toRef stays a ref"
    );
    assert!(
        validate(
            &tools::find("browser_click").unwrap().schema,
            &json!({"find":7})
        )
        .is_err()
    );
}

#[tokio::test]
async fn null_optional_fields_are_not_forwarded() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let mut pending = Box::pin(call_tool(
        &state,
        "browser_click",
        json!({"operationId":op.id,"ref":"s1f0e1","mode":null,"toRef":null}),
    ));
    assert!(futures_util::poll!(pending.as_mut()).is_pending());
    let Envelope::Req { params, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!()
    };
    assert!(
        params.get("mode").is_none() && params.get("toRef").is_none(),
        "{params}"
    );
}

/// The extension answers a page that went silent (a dialog) only if it knows when the Bridge stops waiting.
#[tokio::test]
async fn each_page_command_carries_the_wait_the_bridge_gives_it() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    // A dropped pending call cancels its command; only the requests matter here.
    let next = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>| loop {
        let env = parse_envelope(&rx.try_recv().unwrap()).unwrap();
        if !matches!(&env, Envelope::Req { method, .. } if method == "browser.cancel") {
            return env;
        }
    };
    for (name, args) in [
        (
            "browser_wait",
            json!({"operationId":op.id,"text":"Ready","timeoutMs":5000}),
        ),
        (
            "browser_click",
            json!({"operationId":op.id,"ref":"s1f0e1","waitFor":{"text":"Ready","timeoutMs":2000}}),
        ),
        ("browser_snapshot", json!({"operationId":op.id})),
    ] {
        let mut pending = Box::pin(call_tool(&state, name, args.clone()));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        let Envelope::Req { params, .. } = next(&mut rx) else {
            panic!()
        };
        assert_eq!(
            params["replyWithinMs"].as_u64(),
            Some(timeout_for(name, &args).as_millis() as u64),
            "{name}: {params}"
        );
    }
    state.ops.release(&op.id).unwrap();
    let op = state.ops.attach(1, "A").unwrap();
    let mut clicked = Box::pin(call_tool(
        &state,
        "browser_click",
        json!({"operationId":op.id,"ref":"s1f0e1"}),
    ));
    assert!(futures_util::poll!(clicked.as_mut()).is_pending());
    let Envelope::Req { id, .. } = next(&mut rx) else {
        panic!()
    };
    state.registry.handle_response(
        conn,
        Envelope::ok(id, json!({"executed":true,"verified":{"domChanged":true}})),
    );
    assert!(futures_util::poll!(clicked.as_mut()).is_pending());
    let Envelope::Req { method, params, .. } = next(&mut rx) else {
        panic!()
    };
    assert_eq!(
        (method.as_str(), params["replyWithinMs"].as_u64()),
        (
            "browser.snapshot",
            Some(FOLLOW_UP_TIMEOUT.as_millis() as u64)
        )
    );
    state.ops.release(&op.id).unwrap();
    let op = state.ops.attach(1, "A").unwrap();
    let mut closing = Box::pin(call_tool(
        &state,
        "browser_tabs",
        json!({"action":"close","operationId":op.id}),
    ));
    assert!(futures_util::poll!(closing.as_mut()).is_pending());
    let Envelope::Req { method, params, .. } = next(&mut rx) else {
        panic!()
    };
    assert_eq!(
        (method.as_str(), params["replyWithinMs"].as_u64()),
        (
            "browser.tabs.close",
            Some(DEFAULT_TIMEOUT.as_millis() as u64)
        )
    );
}

#[test]
fn timeline_names_the_pointer_mode_target_keys_and_file() {
    let line = summarize(
        "browser_click",
        &json!({"ref":"s1f0e1","mode":"drag","toRef":"s1f0e2"}),
    );
    assert!(
        line.contains("mode=drag") && line.contains("toRef=s1f0e2"),
        "{line}"
    );
    assert!(
        summarize(
            "browser_press",
            &json!({"key":"a","modifiers":["Control","Shift"]})
        )
        .contains("modifiers=Control+Shift")
    );
    assert!(
        summarize("browser_upload", &json!({"ref":"s1f0e1","file":"a.png"})).contains("file=a.png")
    );
}

#[test]
fn new_tab_is_only_a_plain_click() {
    for mode in ["hover", "double", "right"] {
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"a","mode":mode,"newTab":true})
            )
            .is_err(),
            "{mode}"
        );
    }
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"a","mode":"drag","toRef":"b","newTab":true})
        )
        .is_err()
    );
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"a","mode":"click","newTab":true})
        )
        .is_ok()
    );
    assert!(validate_action("browser_click", &json!({"ref":"a","newTab":true})).is_ok());
}

#[test]
fn a_held_operation_is_not_enqueued() {
    let gate = super::super::operation::OperationGate::default();
    let op = gate.attach(12, "browser").unwrap();
    assert!(ensure_not_held(&op).is_ok());
    let held = gate.pause(&op.id, "browser").unwrap();
    assert_eq!(ensure_not_held(&held).unwrap_err().details["handoff"], true);
}

#[tokio::test]
async fn an_unbound_caller_still_needs_an_operation_id() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let outcome = call_tool_as(
        &state,
        &Caller {
            runtime_id: Some("rid".into()),
            cwd: Some("/w".into()),
            ..Default::default()
        },
        "browser_snapshot",
        json!({}),
    )
    .await;
    assert_eq!(
        outcome.error.as_ref().map(|e| e.code),
        Some(ErrorCode::OperationRequired)
    );
    assert!(!outcome.created_operation);
}

#[tokio::test]
async fn a_null_operation_id_is_a_standalone_new_that_is_still_released_when_cancelled() {
    use crate::rpc::{Envelope, parse_envelope};
    use futures_util::{
        StreamExt,
        future::{AbortHandle, Abortable},
        stream::FuturesUnordered,
    };
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("fixture", tx);
    let (abort, registration) = AbortHandle::new_pair();
    let mut pending = FuturesUnordered::new();
    pending.push(Abortable::new(
        call_tool(
            &state,
            "browser_tabs",
            json!({"action":"new","operationId":null,"url":"https://example.test/"}),
        ),
        registration,
    ));
    assert!(futures_util::poll!(pending.next()).is_pending());
    let Envelope::Req { id, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!("expected tabs.create")
    };
    state.registry.handle_response(
        conn,
        Envelope::ok(id, json!({"tabId":42,"url":"https://example.test/"})),
    );
    assert!(
        futures_util::poll!(pending.next()).is_pending(),
        "new now waits for its snapshot"
    );
    assert!(state.ops.current().is_some());
    abort.abort();
    assert!(matches!(
        futures_util::poll!(pending.next()),
        std::task::Poll::Ready(Some(Err(_)))
    ));
    assert!(
        state.ops.current().is_none(),
        "a reservation made for a null operationId must not outlive its call"
    );
}

#[tokio::test]
async fn cancelled_standalone_new_drops_its_reservation() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("fixture", tx);
    let mut pending = Box::pin(call_tool(&state, "browser_tabs", json!({"action":"new"})));
    assert!(futures_util::poll!(pending.as_mut()).is_pending());
    assert!(state.ops.current().unwrap().tabs.is_empty());
    drop(pending);
    assert!(state.ops.current().is_none());
    assert!(state.ops.attach(7, "fixture").is_ok());
}

#[tokio::test]
async fn cancelled_standalone_new_tells_browsers_the_reservation_is_gone() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("fixture", tx);
    let mut pending = Box::pin(call_tool(&state, "browser_tabs", json!({"action":"new"})));
    assert!(futures_util::poll!(pending.as_mut()).is_pending());
    while rx.try_recv().is_ok() {}
    drop(pending);
    let mut statuses = Vec::new();
    while let Ok(text) = rx.try_recv() {
        if let Envelope::Evt { event, data, .. } = parse_envelope(&text).unwrap() {
            assert_eq!(event, "status.changed");
            statuses.push(data);
        }
    }
    assert!(
        statuses
            .last()
            .is_some_and(|status| status["operation"].is_null()),
        "the panel must not keep showing the cancelled reservation: {statuses:?}"
    );
}

#[tokio::test]
async fn cancelling_attach_while_its_snapshot_is_pending_releases_the_new_operation() {
    use crate::rpc::{Envelope, parse_envelope};
    use futures_util::{
        StreamExt,
        future::{AbortHandle, Abortable},
        stream::FuturesUnordered,
    };
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("fixture", tx);
    let (abort, registration) = AbortHandle::new_pair();
    let mut pending = FuturesUnordered::new();
    pending.push(Abortable::new(
        call_tool(&state, "browser_tabs", json!({"action":"attach"})),
        registration,
    ));
    assert!(futures_util::poll!(pending.next()).is_pending());
    let Envelope::Req { id, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!("expected tabs.get")
    };
    state
        .registry
        .handle_response(conn, Envelope::ok(id, json!({"tabId":42})));
    assert!(
        futures_util::poll!(pending.next()).is_pending(),
        "attach now waits for its snapshot"
    );
    let Envelope::Req { method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!("expected snapshot")
    };
    assert_eq!(method, "browser.snapshot");
    assert!(state.ops.current().is_some());
    abort.abort();
    assert!(matches!(
        futures_util::poll!(pending.next()),
        std::task::Poll::Ready(Some(Err(_)))
    ));
    assert!(
        state.ops.current().is_none(),
        "the cancelled attach must not strand its operation"
    );
    assert!(state.ops.attach(43, "replacement").is_ok());
}

#[test]
fn follow_up_reads_fit_inside_the_mcp_reply_window() {
    // A new tab (NAVIGATE_TIMEOUT) plus its snapshot and tab list must answer before the MCP client gives up.
    assert!(NAVIGATE_TIMEOUT + FOLLOW_UP_TIMEOUT * 2 < crate::mcp::client::REPLY_WAIT);
}

#[test]
fn completion_conditions_are_validated_before_dispatch() {
    for conditions in [
        json!({}),
        json!({"text":""}),
        json!({"text":"Ready","timeoutMs":-1}),
        json!({"text":"Ready","match":"wrong"}),
        json!({"text":"Ready","selector":"body"}),
        json!(true),
    ] {
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"s1f0e1","waitFor":conditions})
            )
            .is_err(),
            "{conditions}"
        );
    }
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"s1f0e1","newTab":true,"waitFor":{"text":"Ready"}})
        )
        .is_ok(),
        "the wait runs in the new tab"
    );
    assert!(validate_action("browser_click",&json!({"ref":"s1f0e1","waitFor":{"text":"Ready","urlIncludes":"/next","timeoutMs":30000}})).is_ok());
}
#[test]
fn completion_wait_gets_its_own_time_budget_and_an_attached_snapshot() {
    let args = json!({"waitFor":{"text":"Ready","timeoutMs":30000}});
    assert!(timeout_for("browser_click", &args) > Duration::from_secs(30));
    assert!(
        timeout_for("browser_click", &args) + FOLLOW_UP_TIMEOUT < crate::mcp::client::REPLY_WAIT
    );
    let outcome = ToolOutcome::success(
        "browser_click",
        Some("op"),
        true,
        Executed::Yes,
        json!({"expectationMet":true}),
        json!({}),
    );
    assert!(wants_snapshot("browser_click", &args, &outcome));
}

#[tokio::test]
async fn operation_dispatch_uses_its_owner_even_if_registry_selection_changed() {
    use crate::rpc::{Envelope, parse_envelope};
    use std::sync::Arc;
    let home = tempfile::tempdir().unwrap();
    let state = Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    for client in ["A", "B"] {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let conn = state.registry.register(client, tx);
        let state = state.clone();
        tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                if let Ok(Envelope::Req {
                    id, method, params, ..
                }) = parse_envelope(&text)
                {
                    let value = match method.as_str() {
                        "browser.tabs.create" => json!({"tabId": 2, "owner": client}),
                        "browser.tabs.get" => {
                            json!({"tabId": params["tabId"], "owner": client, "attachable":true})
                        }
                        _ => json!({"owner": client, "tabId": params["tabId"]}),
                    };
                    state
                        .registry
                        .handle_response(conn, Envelope::ok(id, value));
                }
            }
        });
    }
    let op = state.ops.attach(1, "A").unwrap();
    // A captured operation must never inherit a later profile selection.
    state.registry.use_browser("B");
    let filled = call_tool(
        &state,
        "browser_fill",
        json!({"operationId": op.id, "ref":"s1f0e1", "text":"x"}),
    )
    .await;
    assert_eq!(filled.data["owner"], "A");
    let created = call_tool(
        &state,
        "browser_tabs",
        json!({"action":"new", "operationId":op.id, "url":"http://127.0.0.1/"}),
    )
    .await;
    assert_eq!(created.data["tab"]["owner"], "A");
    let switched = call_tool(
        &state,
        "browser_tabs",
        json!({"action":"switch", "operationId":op.id, "tabId":1}),
    )
    .await;
    assert_eq!(switched.data["tab"]["owner"], "A");
}

#[test]
fn prepared_command_is_not_enqueued_after_abort_or_release() {
    for abort in [true, false] {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (a, mut from_a) = tokio::sync::mpsc::unbounded_channel();
        let (b, mut from_b) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("A", a);
        state.registry.register("B", b);
        let old = state.ops.attach(1, "A").unwrap();
        // Preparation may have observed A before another connection stops it and attaches B.
        let captured = state.ops.check(&old.id).unwrap();
        let params = json!({"text":"prepared", "ref":"s1f0e1", "tabId":captured.current_tab})
            .as_object()
            .unwrap()
            .clone();
        if abort {
            state.ops.abort(Some(&old.id));
        } else {
            state.ops.release(&old.id).unwrap();
        }
        state.registry.use_browser("B");
        let new = state.ops.attach(1, "B").unwrap();
        let error = queue_operation_tool(
            &state,
            &old.id,
            "browser.fill",
            params,
            CommandClass::Write,
            DEFAULT_TIMEOUT,
        )
        .err()
        .expect("stale work must be rejected before enqueue");
        assert_eq!(
            error.code,
            if abort {
                ErrorCode::Cancelled
            } else {
                ErrorCode::OperationInvalid
            }
        );
        assert!(
            from_a.try_recv().is_err(),
            "binding to old owner is insufficient: no stale command may be sent"
        );
        assert!(
            from_b.try_recv().is_err(),
            "the replacement profile must not receive old work"
        );
        assert_eq!(state.ops.current().unwrap().id, new.id);
    }
}

#[tokio::test]
async fn an_upload_names_the_panel_request_that_owns_its_operation_and_nothing_else() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    state.registry.register("A", tx);
    async fn sent(
        state: &ServerState,
        op: String,
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
    ) -> Value {
        let mut pending = Box::pin(call_tool(
            state,
            "browser_upload",
            json!({"operationId":op,"ref":"s1f0e1","file":"a.png","panelRequestId":"forged"}),
        ));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        // Skip notifications such as browser.cancel from the previous operation's release.
        loop {
            if let Envelope::Req { method, params, .. } =
                parse_envelope(&rx.try_recv().unwrap()).unwrap()
                && method == "browser.upload"
            {
                return params;
            }
        }
    }
    let unscoped = state.ops.attach(1, "A").unwrap();
    assert!(
        sent(&state, unscoped.id.clone(), &mut rx)
            .await
            .get("panelRequestId")
            .is_none(),
        "an operation outside a panel request has no attachments, and a caller cannot name one"
    );
    state.ops.release(&unscoped.id).unwrap();
    state.ops.begin_request("turn-a", "A", Some(1)).unwrap();
    let bound = state.ops.attach_request(1, "A", Some("turn-a")).unwrap();
    assert_eq!(
        state.ops.panel_request_of(&bound.id).as_deref(),
        Some("turn-a")
    );
    assert_eq!(
        sent(&state, bound.id, &mut rx).await["panelRequestId"],
        "turn-a"
    );
}

#[tokio::test]
async fn concurrent_pending_commands_keep_the_tab_captured_at_each_enqueue() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    state.ops.add_tab(&op.id, 2).unwrap();
    let first = queue_operation_tool(
        &state,
        &op.id,
        "browser.scroll",
        serde_json::Map::new(),
        CommandClass::Write,
        DEFAULT_TIMEOUT,
    )
    .unwrap();
    state.ops.switch_tab(&op.id, 2).unwrap();
    let second = queue_operation_tool(
        &state,
        &op.id,
        "browser.scroll",
        serde_json::Map::new(),
        CommandClass::Write,
        DEFAULT_TIMEOUT,
    )
    .unwrap();
    let Envelope::Req {
        id: first_id,
        params: first_params,
        ..
    } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
    else {
        panic!()
    };
    let Envelope::Req {
        id: second_id,
        params: second_params,
        ..
    } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
    else {
        panic!()
    };
    assert_eq!(first_params["tabId"], 1);
    assert_eq!(second_params["tabId"], 2);
    state
        .registry
        .handle_response(conn, Envelope::ok(second_id, json!({"tabId":2})));
    state
        .registry
        .handle_response(conn, Envelope::ok(first_id, json!({"tabId":1})));
    assert_eq!(first.wait().await.unwrap()["tabId"], 1);
    assert_eq!(second.wait().await.unwrap()["tabId"], 2);
}

#[tokio::test]
async fn late_missing_tab_reply_cannot_remove_a_replacement_operations_tab() {
    use crate::rpc::{Envelope, parse_envelope};
    use std::sync::Arc;
    let home = tempfile::tempdir().unwrap();
    let state = Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let old = state.ops.attach(1, "A").unwrap();
    state.ops.add_tab(&old.id, 2).unwrap();
    let task = {
        let state = state.clone();
        let id = old.id.clone();
        tokio::spawn(async move {
            call_tool(
                &state,
                "browser_tabs",
                json!({"action":"switch", "operationId":id, "tabId":2}),
            )
            .await
        })
    };
    let Envelope::Req { id, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap() else {
        panic!()
    };
    state.ops.release(&old.id).unwrap();
    let replacement = state.ops.attach(2, "B").unwrap();
    state.registry.handle_response(
        conn,
        Envelope::err(
            id,
            RpcError::new(ErrorCode::TabNotFound, Retry::Never, "closed"),
        ),
    );
    assert_eq!(
        task.await.unwrap().error.unwrap().code,
        ErrorCode::TabNotFound
    );
    assert_eq!(state.ops.check(&replacement.id).unwrap().tabs, vec![2]);
}

#[test]
fn an_unreadable_page_answer_counts_as_the_observation_but_other_failures_do_not() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let op = state.ops.attach(1, "A").unwrap();
    state.ops.pause(&op.id, "A").unwrap();
    let held = state.ops.resume(&op.id, "A").unwrap();
    let failed = |code| {
        finish(
            &state,
            "browser_snapshot",
            &op.id,
            CommandClass::Read,
            &held,
            Err(RpcError::new(code, Retry::Never, "x")),
            true,
        )
    };
    failed(ErrorCode::FrameUnavailable);
    assert!(state.ops.check(&op.id).unwrap().needs_observation);
    failed(ErrorCode::UnsupportedPage);
    assert!(
        !state.ops.check(&op.id).unwrap().needs_observation,
        "a blank tab must stay navigable after a hand-back"
    );
}

#[test]
fn a_click_whose_opened_tabs_are_not_adopted_does_not_claim_a_tab_change() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let op = state.ops.attach(1, "A").unwrap();
    let result = finish(
        &state,
        "browser_click",
        &op.id,
        CommandClass::Write,
        &op,
        Ok(
            json!({"executed":true,"verified":{"urlChanged":false,"domChanged":false},
        "openedTabs":[{"tabId":3,"url":"chrome://settings","sourceTabId":1,"sourceFrameId":0}]}),
        ),
        true,
    );
    assert_eq!(result.data["openedTabs"][0]["adopted"], false);
    assert!(
        result.data.get("currentTab").is_none()
            && result.data.get("nextStep").is_none()
            && result.data.get("operationTabs").is_none(),
        "{}",
        result.data
    );
    assert!(
        !wants_snapshot("browser_click", &json!({}), &result),
        "nothing changed, so the old refs stay valid"
    );
}

#[tokio::test]
async fn delivered_is_false_only_when_no_browser_received_the_command() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let unreachable = call_tool(&state, "browser_bookmarks", json!({"action":"list"})).await;
    assert_eq!(
        (
            unreachable.error.as_ref().map(|e| e.code),
            unreachable.delivered
        ),
        (Some(ErrorCode::BrowserDisconnected), false)
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let mut pending = Box::pin(call_tool(
        &state,
        "browser_tabs",
        json!({"action":"switch","operationId":op.id,"tabId":5}),
    ));
    let refused = loop {
        if let std::task::Poll::Ready(outcome) = futures_util::poll!(pending.as_mut()) {
            break outcome;
        }
        let Envelope::Req { id, method, .. } =
            parse_envelope(&rx.try_recv().expect("a command is waiting")).unwrap()
        else {
            continue;
        };
        let reply = if method == "browser.tabs.get" {
            json!({"tabId":5,"url":"chrome://settings","attachable":false})
        } else {
            json!({"tabs":[]})
        };
        state
            .registry
            .handle_response(conn, Envelope::ok(id, reply));
    };
    assert_eq!(
        (refused.error.as_ref().map(|e| e.code), refused.delivered),
        (Some(ErrorCode::UnsupportedPage), true),
        "the browser answered this call"
    );
}

#[test]
fn navigation_budget_includes_extension_load_and_response_time() {
    assert_eq!(
        timeout_for("browser_navigate", &json!({})),
        Duration::from_secs(35)
    );
    assert_eq!(
        timeout_for("browser_tabs", &json!({"action":"new"})),
        Duration::from_secs(35)
    );
    assert_eq!(
        timeout_for("browser_tabs", &json!({"action":"list"})),
        Duration::from_secs(15)
    );
}

#[test]
fn field_and_result_conditions_have_an_explicit_contract() {
    for (name, args) in [
        (
            "browser_click",
            json!({"ref":"s1f0e1","waitFor":{"newText":"Saved","elementGone":"Processing"}}),
        ),
        (
            "browser_press",
            json!({"key":"Enter","waitFor":{"element":"Next"}}),
        ),
        ("browser_wait", json!({"ref":"s1f0e1","value":""})),
        ("browser_wait", json!({"ref":"s1f0e1","option":"Small"})),
        ("browser_wait", json!({"ref":"s1f0e1","checked":false})),
        (
            "browser_wait",
            json!({"element":"Next","elementGone":"Back","match":"all"}),
        ),
    ] {
        assert_eq!(without_null_options(name, args.clone()), args);
        validate(&tools::find(name).unwrap().schema, &args).unwrap();
        validate_action(name, &args).unwrap();
    }
    for args in [
        json!({"value":"a"}),
        json!({"ref":"s1f0e1"}),
        json!({"ref":"s1f0e1","checked":true,"value":"yes"}),
        json!({"ref":"s1f0e1","value":"a","refGone":"s1f0e2"}),
        json!({"element":" "}),
    ] {
        assert!(validate_action("browser_wait", &args).is_err(), "{args}");
    }
    let unknown = without_null_options(
        "browser_click",
        json!({"ref":"s1f0e1","waitFor":{"typo":"x"}}),
    );
    assert!(
        validate_action("browser_click", &unknown).is_err(),
        "must not silently discard invalid expectations"
    );
}
