use super::*;
#[test]
fn adopts_an_explicit_new_tab_while_its_http_navigation_is_pending() {
    let home = tempfile::tempdir().unwrap();
    let state = ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    );
    let op = state.ops.attach(1, "browser").unwrap();
    let result = finish(
        &state,
        "browser_click",
        &op.id,
        CommandClass::Write,
        &op,
        Ok(json!({"executed":true,"openedTabs":[
            {"tabId":2,"url":"","pendingUrl":"https://example.test/heavy","sourceTabId":1,"sourceFrameId":0},
            {"tabId":3,"url":"","pendingUrl":"chrome://settings","sourceTabId":1,"sourceFrameId":0}
        ]})),
        true,
    );
    assert_eq!(result.data["openedTabs"][0]["adopted"], true);
    assert_eq!(result.data["openedTabs"][1]["adopted"], false);
    assert_eq!(state.ops.current().unwrap().tabs, vec![1, 2]);
}

#[test]
fn validate_checks_nested_objects_arrays_and_max_length() {
    let screenshot = tools::find("browser_screenshot").unwrap();
    assert!(
        validate(&screenshot.schema, &json!({"scope":"region","region":{}})).is_err(),
        "empty region misses required fields"
    );
    assert!(
        validate(
            &screenshot.schema,
            &json!({"scope":"region","region":{"x":0,"y":0,"width":0,"height":10}})
        )
        .is_err(),
        "zero width violates exclusiveMinimum"
    );
    assert!(
        validate(
            &screenshot.schema,
            &json!({"scope":"region","region":{"x":0,"y":0,"width":10,"height":10}})
        )
        .is_ok()
    );

    let press = tools::find("browser_press").unwrap();
    assert!(
        validate(&press.schema, &json!({"key":"a","modifiers":"Control"})).is_err(),
        "modifiers must be an array"
    );
    assert!(
        validate(&press.schema, &json!({"key":"a","modifiers":["Bogus"]})).is_err(),
        "invalid modifier enum"
    );
    assert!(
        validate(
            &press.schema,
            &json!({"key":"Enter","modifiers":["Control","Shift","Alt","Meta","Control"]})
        )
        .is_err(),
        "too many modifiers"
    );
    assert!(
        validate(&press.schema, &json!({"key":"x".repeat(31)})).is_err(),
        "key exceeds maxLength"
    );
    // A key written with its modifiers (`Shift+Tab`) is read by the extension; the longest it names fits.
    for key in [
        "Shift+Enter",
        "Shift+ArrowDown",
        "Control+Shift+ArrowDown",
        "Control+Backspace",
    ] {
        assert!(
            validate(&press.schema, &json!({"key":key})).is_ok(),
            "{key}"
        );
    }

    let snapshot = tools::find("browser_snapshot").unwrap();
    assert!(
        validate(&snapshot.schema, &json!({"query":"x".repeat(81)})).is_err(),
        "query exceeds maxLength"
    );
}

#[tokio::test]
async fn batch_propagates_dialog_pending_without_follow_up_snapshot_and_keeps_data() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let task = {
        let state = state.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            call_tool(
                &state,
                "browser_batch",
                json!({
                    "operationId": id,
                    "steps": [
                        {"tool":"click","ref":"s1f0e1"},
                        {"tool":"click","ref":"s1f0e2"}
                    ]
                }),
            )
            .await
        })
    };
    let mut methods = Vec::new();
    let mut task = task;
    let outcome = loop {
        tokio::select! {
            res = &mut task => break res.unwrap(),
            msg = rx.recv() => {
                let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                methods.push(method.clone());
                let reply = json!({
                    "executed": true,
                    "verified": { "dialogPending": true, "urlChanged": false, "domChanged": false },
                    "dialog": { "dialogId": "dlg-1", "type": "confirm", "message": "Proceed?" }
                });
                state.registry.handle_response(conn, Envelope::ok(id, reply));
            }
        }
    };
    assert_eq!(
        methods,
        vec!["browser.click"],
        "must not fire follow-up snapshot into modal dialog"
    );
    assert_eq!(
        outcome.verified["dialogPending"], true,
        "verified: {}",
        outcome.verified
    );
    assert_eq!(
        outcome.verified["pageChanged"], false,
        "verified: {}",
        outcome.verified
    );
    assert_eq!(
        outcome.data["dialog"]["dialogId"], "dlg-1",
        "data: {}",
        outcome.data
    );
}

#[tokio::test]
async fn attach_releases_selection_lock_while_waiting_for_tabs_get() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let task = {
        let state = state.clone();
        tokio::spawn(
            async move { call_tool(&state, "browser_tabs", json!({"action":"attach"})).await },
        )
    };
    let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
    else {
        panic!()
    };
    assert_eq!(method, "browser.tabs.get");
    assert!(
        state.selection.try_read().is_ok(),
        "concurrent request.begin (try_read) must not be blocked during browser.tabs.get await"
    );
    assert!(
        state.selection.try_write().is_err(),
        "browser.use (try_write) must stay blocked during browser.tabs.get await"
    );
    state.registry.handle_response(
        conn,
        Envelope::ok(
            id,
            json!({"tabId": 10, "windowId": 1, "url": "https://example.test", "attachable": true}),
        ),
    );
    // Drain follow-up snapshot and openTabs
    let mut task = task;
    let outcome = loop {
        tokio::select! {
            res = &mut task => break res.unwrap(),
            msg = rx.recv() => {
                let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                let reply = if method == "browser.snapshot" { json!({"tabId":10,"elements":[],"text":""}) } else { json!({"tabs":[]}) };
                state.registry.handle_response(conn, Envelope::ok(id, reply));
            }
        }
    };
    assert!(outcome.ok);
}

#[tokio::test]
async fn standalone_new_tab_failure_does_not_return_released_operation_id() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let task = {
        let state = state.clone();
        tokio::spawn(async move {
            call_tool(
                &state,
                "browser_tabs",
                json!({"action":"new","url":"https://example.test"}),
            )
            .await
        })
    };
    let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
    else {
        panic!()
    };
    assert_eq!(method, "browser.tabs.create");
    state.registry.handle_response(
        conn,
        Envelope::err(id, RpcError::new(ErrorCode::Internal, Retry::Never, "boom")),
    );
    let outcome = task.await.unwrap();
    assert!(!outcome.ok);
    assert_eq!(
        outcome.operation_id, None,
        "released temporary reservation must not be leaked in failed outcome"
    );
}

#[tokio::test]
async fn batch_step2_stale_element_attaches_follow_up_snapshot_and_summarizes_steps() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let task = {
        let state = state.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            call_tool(
                &state,
                "browser_batch",
                json!({
                    "operationId": id,
                    "steps": [
                        {"tool":"fill","ref":"s1f0e1","text":"abc"},
                        {"tool":"click","ref":"s1f0e2"}
                    ]
                }),
            )
            .await
        })
    };
    let mut methods = Vec::new();
    let mut task = task;
    let outcome = loop {
        tokio::select! {
            res = &mut task => break res.unwrap(),
            msg = rx.recv() => {
                let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                methods.push(method.clone());
                let reply = match method.as_str() {
                    "browser.fill" => Envelope::ok(id, json!({"executed": true, "verified": {"value": "abc"}})),
                    "browser.click" => Envelope::err(id, RpcError::new(ErrorCode::StaleElement, Retry::Safe, "stale")),
                    "browser.snapshot" => Envelope::ok(id, json!({"tabId": 1, "elements": [], "text": "fresh"})),
                    other => panic!("unexpected method {other}"),
                };
                state.registry.handle_response(conn, reply);
            }
        }
    };
    assert!(!outcome.ok);
    assert_eq!(outcome.executed, Executed::Yes);
    assert_eq!(
        methods,
        vec!["browser.fill", "browser.click", "browser.snapshot"]
    );
    assert_eq!(outcome.data["snapshot"]["text"], "fresh");
    let last = state.timeline.entries().into_iter().last().unwrap();
    assert!(
        last.summary.contains("steps=2 (fill,click)"),
        "summary: {}",
        last.summary
    );
}

/// A ref counted on past a cut list was never printed. The snapshot that comes back with the
/// failure reads the part of the list that holds it, not the same first part again. Where the
/// extension names no part (the list was not cut, or was filtered), it is the ordinary snapshot.
#[tokio::test]
async fn a_ref_past_the_listed_elements_gets_the_next_part_of_the_list() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    for (tool, args, part) in [
        ("browser_fill", json!({"operationId": op.id, "ref": "s1f0e41", "text": "abc"})),
        ("browser_batch", json!({"operationId": op.id, "steps": [{"tool": "fill", "ref": "s1f0e41", "text": "abc"}]})),
    ].into_iter().flat_map(|(tool, args)| [Some(40), None].map(|part| (tool, args.clone(), part))) {
        let details = match part { Some(offset) => json!({"ref": "s1f0e41", "unlisted": true, "elementOffset": offset}), None => json!({"ref": "s1f0e41", "unlisted": true}) };
        let mut task = { let state = state.clone(); tokio::spawn(async move { call_tool(&state, tool, args).await }) };
        let mut asked = Vec::new();
        let outcome = loop {
            tokio::select! {
                res = &mut task => break res.unwrap(),
                msg = rx.recv() => {
                    let Envelope::Req { id, method, params, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                    let reply = match method.as_str() {
                        "browser.fill" => Envelope::err(id, RpcError::new(ErrorCode::StaleElement, Retry::Never, "never listed")
                            .with_details(details.clone())),
                        "browser.snapshot" => { asked.push(params["elementOffset"].clone()); Envelope::ok(id, json!({"tabId": 1, "elements": [], "text": "next part"})) }
                        other => panic!("unexpected method {other}"),
                    };
                    state.registry.handle_response(conn, reply);
                }
            }
        };
        assert_eq!(outcome.error.as_ref().map(|error| error.code), Some(ErrorCode::StaleElement), "{tool}");
        assert_eq!(asked, vec![part.map_or(Value::Null, |offset| json!(offset))], "{tool} {part:?}");
        assert_eq!(outcome.data["snapshot"]["text"], "next part", "{tool}");
    }
}

#[tokio::test]
async fn tab_not_found_on_page_tool_reconciles_operation_gate() {
    use crate::rpc::{Envelope, parse_envelope};
    let home = tempfile::tempdir().unwrap();
    let state = std::sync::Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(10, "A").unwrap();
    state.ops.add_and_switch_tab(&op.id, 20).unwrap();
    let task = {
        let state = state.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            call_tool(&state, "browser_snapshot", json!({"operationId": id})).await
        })
    };
    let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
    else {
        panic!()
    };
    assert_eq!(method, "browser.snapshot");
    state.registry.handle_response(
        conn,
        Envelope::err(
            id,
            RpcError::new(ErrorCode::TabNotFound, Retry::Never, "gone"),
        ),
    );
    let outcome = task.await.unwrap();
    assert!(!outcome.ok);
    let active = state.ops.check_active(&op.id).unwrap();
    assert_eq!(
        active.current_tab, 10,
        "gate must fall back to prior tab when current tab vanishes"
    );
    assert!(active.needs_observation);
}
