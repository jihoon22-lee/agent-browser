use super::*;
use crate::rpc::{Envelope, parse_envelope};
use std::sync::{Arc, Mutex};

type Sent = Arc<Mutex<Vec<(String, Value)>>>;

fn fixture() -> (tempfile::TempDir, Arc<ServerState>) {
    let home = tempfile::tempdir().unwrap();
    let state = Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    (home, state)
}

/// A browser "A" that answers every command and records what it was sent.
fn browser(state: &Arc<ServerState>) -> Sent {
    let sent: Sent = Default::default();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let conn = state.registry.register("A", tx);
    let (state, log) = (state.clone(), sent.clone());
    tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            let Ok(Envelope::Req {
                id, method, params, ..
            }) = parse_envelope(&text)
            else {
                continue;
            };
            log.lock().unwrap().push((method.clone(), params.clone()));
            let tab = params["tabId"].as_i64().unwrap_or(1);
            let reply = match method.as_str() {
                "browser.tabs.get" => {
                    json!({"tabId":tab,"windowId":1,"url":format!("https://example.test/{tab}"),"attachable":true})
                }
                "browser.tabs.list" => json!({"tabs":[]}),
                "browser.tabs.close" => json!({"closed":true}),
                "browser.tabs.create" => json!({"tabId":8,"windowId":1,"url":params["url"]}),
                "browser.snapshot" => json!({"tabId":tab,"frames":[]}),
                _ => json!({"executed":true,"tabId":tab}),
            };
            state
                .registry
                .handle_response(conn, Envelope::ok(id, reply));
        }
    });
    sent
}

fn v1(connection: &str) -> Caller {
    Caller {
        connection_id: Some(connection.into()),
        ..Default::default()
    }
}
fn v2(connection: &str, session: &str) -> Caller {
    Caller {
        connection_id: Some(connection.into()),
        session: Some(session.into()),
        ..Default::default()
    }
}
fn code(outcome: &ToolOutcome) -> Option<ErrorCode> {
    outcome.error.as_ref().map(|e| e.code)
}

#[tokio::test]
async fn r1_a_name_given_at_attach_reaches_the_operation_for_its_caller_only() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let a = v2("conn-a", "ses_a");
    let attached = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"attach-search-tab"}),
    )
    .await;
    assert!(attached.ok, "{:?}", attached.error);
    let real = attached.operation_id.clone().unwrap();
    assert!(
        real.starts_with("op-"),
        "the result reports the real id: {real}"
    );
    let selected = call_tool_as(
        &state,
        &a,
        "browser_select",
        json!({"operationId":"attach-search-tab","ref":"s1f0e1","option":"x"}),
    )
    .await;
    assert!(selected.ok, "{:?}", selected.error);
    assert_eq!(selected.operation_id.as_deref(), Some(real.as_str()));
    assert!(sent.lock().unwrap().iter().any(
        |(method, params)| method == "browser.select" && params["operationId"] == real.as_str()
    ));
    let stranger = call_tool_as(
        &state,
        &v2("conn-b", "ses_b"),
        "browser_select",
        json!({"operationId":"attach-search-tab","ref":"s1f0e1","option":"x"}),
    )
    .await;
    assert_eq!(
        code(&stranger),
        Some(ErrorCode::OperationInvalid),
        "another session's name is unknown to this caller"
    );
    state.ops.release(&real).unwrap();
    let ended = call_tool_as(
        &state,
        &a,
        "browser_snapshot",
        json!({"operationId":"attach-search-tab"}),
    )
    .await;
    assert_eq!(
        code(&ended),
        Some(ErrorCode::OperationInvalid),
        "a name dies with its operation"
    );
    assert!(
        ended.error.unwrap().message.contains("released"),
        "and says how it ended"
    );
    let again = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"new","operationId":real,"url":"https://example.test/n"}),
    )
    .await;
    assert_eq!(
        code(&again),
        Some(ErrorCode::OperationInvalid),
        "an ended real id never starts a new operation"
    );
    let named = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"new","operationId":"attach-search-tab","url":"https://example.test/n"}),
    )
    .await;
    assert_eq!(
        code(&named),
        Some(ErrorCode::OperationInvalid),
        "nor does an ended operation's name"
    );
    assert!(state.ops.all().is_empty());
}

#[tokio::test]
async fn r1_a_name_used_again_after_its_operation_ended_names_the_new_one() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let a = v2("conn-a", "ses_a");
    let first = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"search"}),
    )
    .await
    .operation_id
    .unwrap();
    state.ops.release(&first).unwrap();
    let second = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"search"}),
    )
    .await;
    let second = second
        .operation_id
        .clone()
        .unwrap_or_else(|| panic!("{:?}", second.error));
    assert_ne!(first, second);
    let read = call_tool_as(
        &state,
        &a,
        "browser_snapshot",
        json!({"operationId":"search"}),
    )
    .await;
    assert_eq!(
        read.operation_id.as_deref(),
        Some(second.as_str()),
        "{:?}",
        read.error
    );
    // The ended operation's own id is never taken as a name, even attached again.
    state.ops.release(&second).unwrap();
    let third = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":second}),
    )
    .await
    .operation_id
    .unwrap();
    assert_eq!(
        code(
            &call_tool_as(
                &state,
                &a,
                "browser_snapshot",
                json!({"operationId":second})
            )
            .await
        ),
        Some(ErrorCode::OperationInvalid)
    );
    state.ops.release(&third).unwrap();
    let third = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"form"}),
    )
    .await
    .operation_id
    .unwrap();
    let ran = call_tool_as(
        &state,
        &a,
        "browser_batch",
        json!({"operationId":"form","steps":[{"tool":"click","ref":"s1f0e1"}]}),
    )
    .await;
    assert_eq!(
        ran.operation_id.as_deref(),
        Some(third.as_str()),
        "{:?}",
        ran.error
    );
    assert!(
        sent.lock()
            .unwrap()
            .iter()
            .any(|(method, params)| method == "browser.click"
                && params["operationId"] == third.as_str()),
        "batch steps reach the real operation"
    );
}

/// v1 conversations of one OpenCode server share one connection: outside a panel request a v1
/// name is not kept, so one conversation's name never reaches another's operation.
#[tokio::test]
async fn r1_a_v1_name_outside_a_panel_request_is_not_kept() {
    let (_home, state) = fixture();
    browser(&state);
    let (a, b) = (v1("shared"), v1("shared"));
    let attached = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"op1"}),
    )
    .await;
    let real = attached
        .operation_id
        .clone()
        .unwrap_or_else(|| panic!("attach still succeeds: {:?}", attached.error));
    assert_eq!(
        code(&call_tool_as(&state, &b, "browser_snapshot", json!({"operationId":"op1"})).await),
        Some(ErrorCode::OperationInvalid)
    );
    let joined = call_tool_as(
        &state,
        &b,
        "browser_tabs",
        json!({"action":"attach","operationId":"op1","tabId":2}),
    )
    .await;
    assert_ne!(
        joined.operation_id.as_deref(),
        Some(real.as_str()),
        "B never enters A's operation: {:?}",
        joined.error
    );
    assert_eq!(
        state.ops.check_active(&real).unwrap().current_tab,
        1,
        "A's tab is unchanged"
    );
    assert_eq!(
        code(&call_tool_as(&state, &a, "browser_snapshot", json!({"operationId":"op1"})).await),
        Some(ErrorCode::OperationInvalid),
        "the cost: A cannot use it either"
    );
    state.ops.release(&real).unwrap();
    let created = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"new","operationId":"tab-x","url":"https://example.test/n"}),
    )
    .await;
    assert!(
        created.ok,
        "new with a made-up id still runs: {:?}",
        created.error
    );
    assert_eq!(
        code(
            &call_tool_as(
                &state,
                &a,
                "browser_snapshot",
                json!({"operationId":"tab-x"})
            )
            .await
        ),
        Some(ErrorCode::OperationInvalid)
    );
}

const DIR: &str = "C:\\w";

/// A managed v1 runtime for `DIR` whose sessions are all idle, so its proxy binds to the panel request.
async fn v1_runtime(state: &ServerState) -> Caller {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut buffer = vec![0; 4096];
            let _ = stream.read(&mut buffer).await;
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"data\":{}}").await;
        }
    });
    state.runtime.record_runtime_for_tests(json!({"id":"p","name":"P","kind":"windows","directory":DIR,"executable":"C:\\o\\opencode.exe"}), "rid-now", &base).unwrap();
    Caller {
        runtime_id: Some("rid-now".into()),
        cwd: Some(DIR.into()),
        connection_id: Some("proxy".into()),
        ..Default::default()
    }
}

fn begin(state: &ServerState, request: &str) {
    let scope = super::super::operation::RequestScope {
        profile: "p".into(),
        session: "ses_panel".into(),
        directory: DIR.into(),
    };
    state
        .ops
        .begin_scoped_request(request, "A", Some(1), Some(scope))
        .unwrap();
}

#[tokio::test]
async fn r1_a_v1_name_lives_in_its_panel_request_only() {
    let (_home, state) = fixture();
    browser(&state);
    let caller = v1_runtime(&state).await;
    begin(&state, "req-1");
    let attached = call_tool_as(
        &state,
        &caller,
        "browser_tabs",
        json!({"action":"attach","requestId":"req-1","operationId":"op1"}),
    )
    .await;
    let first = attached
        .operation_id
        .clone()
        .unwrap_or_else(|| panic!("{:?}", attached.error));
    let read = call_tool_as(
        &state,
        &caller,
        "browser_snapshot",
        json!({"operationId":"op1"}),
    )
    .await;
    assert_eq!(
        read.operation_id.as_deref(),
        Some(first.as_str()),
        "bound to the request whose operation it named: {:?}",
        read.error
    );
    let back = call_tool_as(
        &state,
        &caller,
        "browser_tabs",
        json!({"action":"attach","operationId":"op1","tabId":2}),
    )
    .await;
    assert_eq!(
        (
            back.operation_id.as_deref(),
            back.data["tab"]["tabId"].as_i64()
        ),
        (Some(first.as_str()), Some(2)),
        "{:?}",
        back.error
    );
    state.ops.end_request("req-1", "A").unwrap();
    begin(&state, "req-2");
    let second = call_tool_as(
        &state,
        &caller,
        "browser_tabs",
        json!({"action":"attach","requestId":"req-2"}),
    )
    .await
    .operation_id
    .unwrap();
    assert_ne!(first, second);
    let stale = call_tool_as(
        &state,
        &caller,
        "browser_snapshot",
        json!({"operationId":"op1"}),
    )
    .await;
    assert_eq!(
        code(&stale),
        Some(ErrorCode::OperationInvalid),
        "another request's name does not resolve: {:?}",
        stale.operation_id
    );
}

#[tokio::test]
async fn r1_a_session_s_name_works_on_any_of_its_connections_and_for_no_other_session() {
    let (_home, state) = fixture();
    browser(&state);
    let attached = call_tool_as(
        &state,
        &v2("lane-1", "ses_1"),
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"mine"}),
    )
    .await;
    let real = attached.operation_id.clone().unwrap();
    let read = call_tool_as(
        &state,
        &v2("lane-2", "ses_1"),
        "browser_snapshot",
        json!({"operationId":"mine"}),
    )
    .await;
    assert_eq!(
        (read.ok, read.operation_id.as_deref()),
        (true, Some(real.as_str())),
        "{:?}",
        read.error
    );
    let other = call_tool_as(
        &state,
        &v2("lane-1", "ses_2"),
        "browser_snapshot",
        json!({"operationId":"mine"}),
    )
    .await;
    assert_eq!(
        code(&other),
        Some(ErrorCode::OperationInvalid),
        "a shared connection does not make another session the caller"
    );
}

#[tokio::test]
async fn r1_a_standalone_new_takes_the_name_it_was_given() {
    let (_home, state) = fixture();
    browser(&state);
    let a = v2("conn-a", "ses_a");
    let created = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"new","operationId":"tab-x","url":"https://example.test/n"}),
    )
    .await;
    assert!(
        created.ok && created.created_operation,
        "{:?}",
        created.error
    );
    let real = created.operation_id.clone().unwrap();
    let read = call_tool_as(
        &state,
        &a,
        "browser_snapshot",
        json!({"operationId":"tab-x"}),
    )
    .await;
    assert_eq!(
        read.operation_id.as_deref(),
        Some(real.as_str()),
        "{:?}",
        read.error
    );
    let more = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"new","operationId":"tab-x","url":"https://example.test/m"}),
    )
    .await;
    assert_eq!(
        (more.ok, more.operation_id.as_deref()),
        (true, Some(real.as_str())),
        "a later new adds a tab to the named operation"
    );
    assert_eq!(state.ops.all().len(), 1);
}

#[tokio::test]
async fn r1_names_are_short_few_and_never_hide_a_real_id() {
    let (_home, state) = fixture();
    browser(&state);
    let s = v2("lane-1", "ses_1");
    let long = "n".repeat(65);
    let first = call_tool_as(
        &state,
        &s,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":long}),
    )
    .await;
    let real = first.operation_id.clone().unwrap();
    assert_eq!(
        code(&call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":long})).await),
        Some(ErrorCode::OperationInvalid),
        "a name over 64 characters is not kept"
    );
    for name in ["a1", "a2", "a3", "a4", "a5"] {
        let again = call_tool_as(
            &state,
            &s,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":name}),
        )
        .await;
        assert_eq!(
            again.operation_id.as_deref(),
            Some(real.as_str()),
            "{name}: {:?}",
            again.error
        );
    }
    for name in ["a1", "a4"] {
        assert!(
            call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":name}))
                .await
                .ok,
            "{name}"
        );
    }
    assert_eq!(
        code(&call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":"a5"})).await),
        Some(ErrorCode::OperationInvalid),
        "at most four names"
    );
    assert!(
        !state
            .ops
            .add_alias(&real, &real, Some("ses_1"), Some("lane-1")),
        "a real id is never a name"
    );
}

#[tokio::test]
async fn r2_attach_by_the_operation_s_own_caller_switches_within_it() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let a = v2("conn-a", "ses_a");
    let real = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","tabId":1,"operationId":"work"}),
    )
    .await
    .operation_id
    .unwrap();
    let back = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","operationId":"work","tabId":2}),
    )
    .await;
    assert!(back.ok, "{:?}", back.error);
    assert_eq!(back.operation_id.as_deref(), Some(real.as_str()));
    assert_eq!(back.data["tab"]["tabId"], 2);
    assert_eq!(
        back.data["snapshot"]["tabId"], 2,
        "the switched-to tab's snapshot: {}",
        back.data
    );
    assert!(
        back.data["openTabs"].is_array(),
        "attach's tab list: {}",
        back.data
    );
    assert!(!back.created_operation);
    assert_eq!(
        (
            state.ops.all().len(),
            state.ops.check_active(&real).unwrap().current_tab
        ),
        (1, 2)
    );
    let current = call_tool_as(
        &state,
        &a,
        "browser_tabs",
        json!({"action":"attach","operationId":real}),
    )
    .await;
    assert_eq!(
        (current.ok, current.data["tab"]["tabId"].as_i64()),
        (true, Some(2)),
        "without tabId, the current tab: {:?}",
        current.error
    );
    assert!(
        !sent
            .lock()
            .unwrap()
            .iter()
            .any(|(method, _)| method == "browser.tabs.create")
    );
    let by_id = call_tool_as(
        &state,
        &v1("conn-a"),
        "browser_tabs",
        json!({"action":"attach","operationId":real,"tabId":1}),
    )
    .await;
    assert_eq!(
        (by_id.ok, by_id.data["tab"]["tabId"].as_i64()),
        (true, Some(1)),
        "v1 naming the real running id still switches: {:?}",
        by_id.error
    );
    let busy = call_tool_as(
        &state,
        &v1("conn-a"),
        "browser_tabs",
        json!({"action":"attach","tabId":3}),
    )
    .await;
    assert_eq!(
        code(&busy),
        Some(ErrorCode::BrowserBusy),
        "v1 without an id is not recognised by its connection"
    );
}

#[tokio::test]
async fn r2_a_v2_session_attaching_again_switches_and_another_session_is_still_busy() {
    let (_home, state) = fixture();
    browser(&state);
    let real = call_tool_as(
        &state,
        &v2("lane-1", "ses_1"),
        "browser_tabs",
        json!({"action":"attach","tabId":1}),
    )
    .await
    .operation_id
    .unwrap();
    let again = call_tool_as(
        &state,
        &v2("lane-2", "ses_1"),
        "browser_tabs",
        json!({"action":"attach","tabId":3}),
    )
    .await;
    assert_eq!(
        (
            again.ok,
            again.operation_id.as_deref(),
            again.data["tab"]["tabId"].as_i64()
        ),
        (true, Some(real.as_str()), Some(3)),
        "{:?}",
        again.error
    );
    assert_eq!(state.ops.check_active(&real).unwrap().current_tab, 3);
    let other = call_tool_as(
        &state,
        &v2("lane-1", "ses_2"),
        "browser_tabs",
        json!({"action":"attach","tabId":4}),
    )
    .await;
    assert_eq!(code(&other), Some(ErrorCode::BrowserBusy));
    let named = call_tool_as(
        &state,
        &v2("lane-1", "ses_2"),
        "browser_tabs",
        json!({"action":"attach","tabId":4,"operationId":real}),
    )
    .await;
    assert_eq!(
        code(&named),
        Some(ErrorCode::BrowserBusy),
        "another session naming the id is still another conversation"
    );
    assert_eq!(state.ops.check_active(&real).unwrap().current_tab, 3);
}

#[tokio::test]
async fn r2_a_cancelled_attach_as_switch_leaves_the_operation_running() {
    use futures_util::{
        StreamExt,
        future::{AbortHandle, Abortable},
        stream::FuturesUnordered,
    };
    let (_home, state) = fixture();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap();
    let (abort, registration) = AbortHandle::new_pair();
    let caller = v1("conn-a");
    let mut pending = FuturesUnordered::new();
    pending.push(Abortable::new(
        call_tool_as(
            &state,
            &caller,
            "browser_tabs",
            json!({"action":"attach","operationId":op.id,"tabId":2}),
        ),
        registration,
    ));
    assert!(futures_util::poll!(pending.next()).is_pending());
    let Envelope::Req { id, method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!()
    };
    assert_eq!(method, "browser.tabs.get");
    state.registry.handle_response(
        conn,
        Envelope::ok(
            id,
            json!({"tabId":2,"url":"https://example.test/2","attachable":true}),
        ),
    );
    assert!(futures_util::poll!(pending.next()).is_pending());
    let Envelope::Req { method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
        panic!()
    };
    assert_eq!(method, "browser.snapshot");
    abort.abort();
    assert!(matches!(
        futures_util::poll!(pending.next()),
        std::task::Poll::Ready(Some(Err(_)))
    ));
    assert!(
        state.ops.check_active(&op.id).is_ok(),
        "the caller's operation is not one this call created"
    );
}

#[tokio::test]
async fn r3_a_v2_session_with_one_operation_may_omit_its_id() {
    let (_home, state) = fixture();
    browser(&state);
    let real = call_tool_as(
        &state,
        &v2("lane-1", "ses_1"),
        "browser_tabs",
        json!({"action":"attach","tabId":1}),
    )
    .await
    .operation_id
    .unwrap();
    let read = call_tool_as(
        &state,
        &v2("lane-2", "ses_1"),
        "browser_snapshot",
        json!({}),
    )
    .await;
    assert_eq!(
        (read.ok, read.operation_id.as_deref()),
        (true, Some(real.as_str())),
        "{:?}",
        read.error
    );
    let switched = call_tool_as(
        &state,
        &v2("lane-2", "ses_1"),
        "browser_tabs",
        json!({"action":"switch","tabId":2}),
    )
    .await;
    assert_eq!(
        (switched.ok, switched.operation_id.as_deref()),
        (true, Some(real.as_str())),
        "{:?}",
        switched.error
    );
    let wrong = call_tool_as(&state, &v2("lane-1", "ses_1"), "browser_click", json!({})).await;
    assert_eq!(
        (code(&wrong), wrong.operation_id.as_deref()),
        (Some(ErrorCode::InvalidParams), Some(real.as_str())),
        "a malformed call is told what is wrong, not to attach"
    );
    for caller in [v2("lane-1", "ses_2"), v1("lane-1")] {
        assert_eq!(
            code(&call_tool_as(&state, &caller, "browser_snapshot", json!({})).await),
            Some(ErrorCode::OperationRequired),
            "{caller:?}"
        );
    }
}

/// R6: a v2 session that has made no operation yet does not need to attach first. A read or a
/// navigation attaches the active tab and runs; the result names the tab and the operation.
#[tokio::test]
async fn r6_a_sessions_first_call_attaches_the_active_tab_itself() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let s = v2("lane-1", "ses_first");
    let read = call_tool_as(&state, &s, "browser_snapshot", json!({})).await;
    assert!(read.ok, "{:?}", read.error);
    let op = read
        .operation_id
        .clone()
        .expect("the read reports the operation it made");
    assert!(op.starts_with("op-"), "{op}");
    assert_eq!(
        read.data["attached"]["tab"]["tabId"], 1,
        "the result says which tab was attached: {}",
        read.data
    );
    assert!(
        read.data["attached"]["note"]
            .as_str()
            .is_some_and(|note| note.contains(&op)),
        "{}",
        read.data
    );
    assert!(read.created_operation);
    // The next call without an id is the same operation, and attaches nothing.
    let gets = |sent: &Sent| {
        sent.lock()
            .unwrap()
            .iter()
            .filter(|(method, _)| method == "browser.tabs.get")
            .count()
    };
    let before = gets(&sent);
    let again = call_tool_as(&state, &s, "browser_snapshot", json!({})).await;
    assert_eq!(
        (again.ok, again.operation_id.as_deref(), gets(&sent)),
        (true, Some(op.as_str()), before)
    );
    assert!(again.data.get("attached").is_none());
    // A navigation as the first call runs too: it does not depend on what the tab shows.
    let other = v2("lane-2", "ses_nav");
    state.ops.release(&op).unwrap();
    let went = call_tool_as(
        &state,
        &other,
        "browser_navigate",
        json!({"url":"https://example.test/x"}),
    )
    .await;
    assert!(went.ok, "{:?}", went.error);
    assert_eq!(went.data["attached"]["tab"]["tabId"], 1);
    assert!(
        sent.lock()
            .unwrap()
            .iter()
            .any(|(method, params)| method == "browser.navigate"
                && params["operationId"] == went.operation_id.as_deref().unwrap())
    );
}

/// R6: an id the session made up for an operation it does not have yet is that operation's name.
#[tokio::test]
async fn r6_a_made_up_id_on_the_first_call_names_the_operation() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let s = v2("lane-1", "ses_named");
    let read = call_tool_as(
        &state,
        &s,
        "browser_snapshot",
        json!({"operationId":"op_01"}),
    )
    .await;
    assert!(read.ok, "{:?}", read.error);
    let op = read.operation_id.clone().unwrap();
    assert_ne!(op, "op_01");
    let clicked = call_tool_as(
        &state,
        &s,
        "browser_click",
        json!({"operationId":"op_01","ref":"s1f0e1"}),
    )
    .await;
    assert_eq!(
        (clicked.ok, clicked.operation_id.as_deref()),
        (true, Some(op.as_str())),
        "{:?}",
        clicked.error
    );
    assert!(
        sent.lock()
            .unwrap()
            .iter()
            .any(|(method, params)| method == "browser.click"
                && params["operationId"] == op.as_str())
    );
}

/// R6: a first call that would act on the page does not run on a page the model has not seen.
/// The tab is attached and its page comes back, so the next call is the action, not an attach.
#[tokio::test]
async fn r6_a_first_write_attaches_and_returns_the_page_without_acting() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    for (session, tool, args) in [
        ("ses_click", "browser_click", json!({"find":"Search"})),
        (
            "ses_fill",
            "browser_fill",
            json!({"operationId":"made-up","find":"Search","text":"x"}),
        ),
        (
            "ses_steps",
            "browser_batch",
            json!({"operationId":"made-up","steps":[{"tool":"click","find":"Search"}]}),
        ),
    ] {
        let held = call_tool_as(&state, &v2("lane-1", session), tool, args).await;
        assert_eq!(
            code(&held),
            Some(ErrorCode::StaleElement),
            "{tool}: {:?}",
            held.error
        );
        let op = held.operation_id.clone().expect("the operation exists");
        assert!(state.ops.check_active(&op).is_ok(), "{tool}");
        assert!(
            held.error.as_ref().unwrap().message.contains(&op),
            "{tool}: the refusal names the operation to use"
        );
        assert_eq!(held.data["tab"]["tabId"], 1, "{tool}: {}", held.data);
        assert!(
            held.data["snapshot"].is_object(),
            "{tool}: the attached page comes back: {}",
            held.data
        );
        assert!(
            !sent
                .lock()
                .unwrap()
                .iter()
                .any(|(method, _)| matches!(method.as_str(), "browser.click" | "browser.fill")),
            "{tool}: nothing ran"
        );
        state.ops.release(&op).unwrap();
    }
    // A batch that starts by going somewhere runs: it attaches, navigates and goes on.
    let b = v2("lane-3", "ses_batch");
    let ran = call_tool_as(&state, &b, "browser_batch", json!({"operationId":"task-1","steps":[{"tool":"browser_tabs","action":"attach"},{"tool":"navigate","url":"https://example.test/y"},{"tool":"snapshot"}]})).await;
    assert!(ran.ok, "{:?} {}", ran.error, ran.data);
    assert_eq!(ran.data["attached"]["tab"]["tabId"], 1);
    assert!(
        sent.lock()
            .unwrap()
            .iter()
            .any(|(method, _)| method == "browser.navigate")
    );
    // So does a batch that only reads.
    let r = v2("lane-4", "ses_reads");
    state
        .ops
        .release(ran.operation_id.as_deref().unwrap())
        .unwrap();
    let read = call_tool_as(&state, &r, "browser_batch", json!({"operationId":"look","steps":[{"tool":"browser_snapshot"},{"tool":"browser_extract","kind":"text"}]})).await;
    assert!(read.ok, "{:?} {}", read.error, read.data);
    assert_eq!(read.data["attached"]["tab"]["tabId"], 1);
    // And a batch that is nothing but the attach: there is no action to hold back.
    let only = v2("lane-5", "ses_only_attach");
    state
        .ops
        .release(read.operation_id.as_deref().unwrap())
        .unwrap();
    let attached = call_tool_as(
        &state,
        &only,
        "browser_batch",
        json!({"operationId":"start","steps":[{"tool":"browser_tabs","action":"attach"}]}),
    )
    .await;
    assert!(attached.ok, "{:?} {}", attached.error, attached.data);
    assert_eq!(attached.data["attached"]["tab"]["tabId"], 1);
}

/// R6 changes only "no operation yet". After the session's operation ended (released, or stopped
/// by the user), a call without a usable id is refused as before: a Stop is not undone by the
/// next call. Callers without a session, and ids of ended operations, are refused as before too.
#[tokio::test]
async fn r6_only_a_session_that_never_had_an_operation_is_attached_for() {
    let (_home, state) = fixture();
    browser(&state);
    let s = v2("lane-1", "ses_stopped");
    let op = call_tool_as(&state, &s, "browser_snapshot", json!({}))
        .await
        .operation_id
        .unwrap();
    assert_eq!(state.ops.abort_user(Some(&op)).len(), 1);
    assert_eq!(
        code(&call_tool_as(&state, &s, "browser_snapshot", json!({})).await),
        Some(ErrorCode::OperationRequired)
    );
    assert_eq!(
        code(
            &call_tool_as(
                &state,
                &s,
                "browser_snapshot",
                json!({"operationId":"anything"})
            )
            .await
        ),
        Some(ErrorCode::OperationInvalid)
    );
    assert_eq!(
        code(
            &call_tool_as(
                &state,
                &s,
                "browser_navigate",
                json!({"url":"https://example.test/"})
            )
            .await
        ),
        Some(ErrorCode::OperationRequired)
    );
    assert!(
        state.ops.all().is_empty(),
        "nothing was attached after the Stop"
    );
    // A caller without a session is not a conversation the Bridge can tell apart.
    assert_eq!(
        code(&call_tool_as(&state, &v1("lane-9"), "browser_snapshot", json!({})).await),
        Some(ErrorCode::OperationRequired)
    );
    assert_eq!(
        code(
            &call_tool_as(
                &state,
                &v1("lane-9"),
                "browser_snapshot",
                json!({"operationId":"op_01"})
            )
            .await
        ),
        Some(ErrorCode::OperationInvalid)
    );
    // The id of an ended operation never starts another, whoever sends it.
    let fresh = v2("lane-2", "ses_fresh");
    let ended = call_tool_as(
        &state,
        &fresh,
        "browser_snapshot",
        json!({"operationId":op}),
    )
    .await;
    assert!(
        matches!(
            code(&ended),
            Some(ErrorCode::OperationInvalid | ErrorCode::Cancelled)
        ),
        "{:?}",
        ended.error
    );
    assert!(state.ops.all().is_empty());
}

#[test]
fn r4_a_new_tab_click_may_wait_for_its_page() {
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"s1f0e1","newTab":true,"waitFor":{"text":"이름"}})
        )
        .is_ok()
    );
    assert!(
        validate_action(
            "browser_click",
            &json!({"ref":"s1f0e1","newTab":true,"waitFor":{}})
        )
        .is_err(),
        "the conditions are still checked"
    );
    assert!(validate_action("browser_wait", &json!({"waitFor":{"text":"x"}})).is_err());
}

#[tokio::test]
async fn r5_close_names_another_tab_of_the_operation() {
    let (_home, state) = fixture();
    let sent = browser(&state);
    let op = state.ops.attach(1, "A").unwrap();
    state.ops.add_tab(&op.id, 2).unwrap();
    let closed = call_tool(
        &state,
        "browser_tabs",
        json!({"action":"close","operationId":op.id,"tabId":2}),
    )
    .await;
    assert!(closed.ok, "{:?}", closed.error);
    assert!(
        sent.lock()
            .unwrap()
            .iter()
            .any(|(method, params)| method == "browser.tabs.close" && params["tabId"] == 2)
    );
    let now = state.ops.check_active(&op.id).unwrap();
    assert_eq!(
        (now.current_tab, now.tabs.clone()),
        (1, vec![1]),
        "the current tab is unchanged"
    );
    assert_eq!(
        (
            closed.data["tabId"].as_i64(),
            closed.data["currentTab"].as_i64()
        ),
        (Some(2), Some(1))
    );
    let foreign = call_tool(
        &state,
        "browser_tabs",
        json!({"action":"close","operationId":op.id,"tabId":7}),
    )
    .await;
    assert_eq!(code(&foreign), Some(ErrorCode::InvalidParams));
    assert!(
        foreign
            .error
            .unwrap()
            .message
            .contains("does not belong to this operation")
    );
    assert!(
        !sent
            .lock()
            .unwrap()
            .iter()
            .any(|(method, params)| method == "browser.tabs.close" && params["tabId"] == 7)
    );
    assert!(
        call_tool(
            &state,
            "browser_tabs",
            json!({"action":"close","operationId":op.id,"tabId":1})
        )
        .await
        .ok,
        "naming the current tab closes it as before"
    );
}
