use super::*;
#[test]
fn serve_environment_drops_what_the_runtime_injected_and_nothing_else() {
    let vars = |pairs: &[(&str, &str)]| {
        pairs
            .iter()
            .map(|(key, value)| {
                (
                    std::ffi::OsString::from(key),
                    std::ffi::OsString::from(value),
                )
            })
            .collect::<Vec<_>>()
    };
    let names = |kept: Vec<(std::ffi::OsString, std::ffi::OsString)>| {
        kept.into_iter()
            .map(|(key, _)| key.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
    };
    let inherited = vars(&[
        ("PATH", "/bin"),
        ("OPENCODE_SERVER_PASSWORD", "private"),
        ("OPENCODE_SERVER_USERNAME", "opencode"),
        ("OPENCODE_CONFIG_CONTENT", "{}"),
        ("AGENT_BROWSER_RUNTIME_ID", "rid"),
        ("AGENT_BROWSER_CODEMODE", "1"),
        (
            PROFILE_ENV_KEYS,
            "AB_TOKEN,,AGENT_BROWSER_HOME,AGENT_BROWSER_PORT",
        ),
        ("AB_TOKEN", "profile-private"),
        ("ab_token", "other"),
        ("AGENT_BROWSER_HOME", "/home"),
        ("AGENT_BROWSER_PORT", "4317"),
        ("AGENT_BROWSER_LOG", "debug"),
    ]);
    assert_eq!(
        names(serve_environment(inherited.clone().into_iter(), false)),
        [
            "PATH",
            "ab_token",
            "AGENT_BROWSER_HOME",
            "AGENT_BROWSER_PORT",
            "AGENT_BROWSER_LOG"
        ]
    );
    assert_eq!(
        names(serve_environment(inherited.into_iter(), true)),
        [
            "PATH",
            "AGENT_BROWSER_HOME",
            "AGENT_BROWSER_PORT",
            "AGENT_BROWSER_LOG"
        ],
        "Windows names have no case"
    );
    let windows = vars(&[
        ("Path", "C:\\Windows"),
        ("opencode_server_password", "private"),
        ("agent_browser_profile_env_keys", "Ab_Token"),
        ("AB_TOKEN", "x"),
        ("=C:", "C:\\work"),
    ]);
    assert_eq!(
        names(serve_environment(windows.into_iter(), true)),
        ["Path", "=C:"]
    );
    let plain = vars(&[("PATH", "/bin"), ("HOME", "/home/fixture")]);
    assert_eq!(
        serve_environment(plain.clone().into_iter(), false),
        plain,
        "an ordinary environment passes unchanged"
    );
}

#[test]
fn hello_names_the_runtime_and_directory_only_when_known() {
    let named = super::hello_params("mcp-1", "00", Some("rid".into()), Some("/work".into()));
    assert_eq!(named["runtimeId"], "rid");
    assert_eq!(named["cwd"], "/work");
    assert_eq!(named["role"], "mcp");
    let plain = super::hello_params("mcp-1", "00", None, None);
    assert!(plain["runtimeId"].is_null() && plain["cwd"].is_null());
    let oversized = super::hello_params("mcp-1", "00", Some("x".repeat(65)), None);
    assert!(
        oversized["runtimeId"].is_null(),
        "an implausible runtime id is not sent"
    );
}

#[tokio::test]
async fn review_cancel_before_send_is_undelivered_and_reuses_connection() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        tokio_tungstenite::accept_async(stream).await.unwrap()
    });
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}"))
        .await
        .unwrap();
    let mut peer = server.await.unwrap();
    let client = ServeClient {
        port,
        exe: PathBuf::new(),
        home: PathBuf::new(),
        token: std::sync::Mutex::new("fixture".into()),
        conn: tokio::sync::Mutex::new(Some(ws)),
        spawn_lock: tokio::sync::Mutex::new(()),
        last_error: std::sync::Mutex::new(None),
        start_failed_at: std::sync::Mutex::new(None),
        lanes: Lanes::default(),
    };
    let mut polls = 0;
    // First poll: before the mutex. Second: before the cached connection.
    // Third: the send select, before its send future has ever been polled.
    let cancel = std::future::poll_fn(|_| {
        polls += 1;
        if polls == 3 {
            std::task::Poll::Ready(())
        } else {
            std::task::Poll::Pending
        }
    });
    let outcome = client
        .call_tool_cancellable(
            "browser_click",
            json!({"ref":"e1","operationId":"fixture"}),
            &CallMeta::default(),
            cancel,
        )
        .await
        .unwrap();
    assert_eq!(outcome["error"]["code"], "CANCELLED");
    assert_eq!(outcome["delivered"], false);
    assert_eq!(outcome["executed"], "no");
    assert!(
        tokio::time::timeout(Duration::from_millis(30), peer.next())
            .await
            .is_err(),
        "Neither tool.call nor tool.cancel should be sent"
    );
    let next = tokio::spawn(async move {
        let Message::Text(text) = peer.next().await.unwrap().unwrap() else {
            panic!("expected tool.call")
        };
        let Envelope::Req { id, method, .. } = parse_envelope(&text).unwrap() else {
            panic!("expected request")
        };
        assert_eq!(method, "tool.call");
        peer.send(Message::text(
            Envelope::ok(id, json!({"ok":true})).to_text(),
        ))
        .await
        .unwrap();
    });
    assert_eq!(
        client
            .call_tool("browser_tabs", json!({"action":"list"}))
            .await
            .unwrap()["ok"],
        true
    );
    next.await.unwrap();
}

async fn socket_pair() -> (Ws, WebSocketStream<TcpStream>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        tokio_tungstenite::accept_async(stream).await.unwrap()
    });
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}"))
        .await
        .unwrap();
    (ws, server.await.unwrap())
}

async fn answer(peer: &mut WebSocketStream<TcpStream>, result: Value) -> Value {
    let Message::Text(text) = peer.next().await.unwrap().unwrap() else {
        panic!("expected tool.call")
    };
    let Envelope::Req { id, params, .. } = parse_envelope(&text).unwrap() else {
        panic!("expected request")
    };
    peer.send(Message::text(Envelope::ok(id, result).to_text()))
        .await
        .unwrap();
    params
}

#[test]
fn a_request_keeps_its_lane_and_calls_outside_requests_share_the_first() {
    let lanes = Lanes::default();
    assert_eq!(lanes.lane_for(&json!({"action":"list"}), None), 0);
    let (a, b) = (
        lanes.lane_for(&json!({"requestId":"a"}), None),
        lanes.lane_for(&json!({"requestId":"b"}), None),
    );
    assert!(a > 0 && b > 0 && a != b);
    assert_eq!(
        lanes.lane_for(&json!({"requestId":"a","action":"new"}), None),
        a
    );
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"op-a"}), None),
        0,
        "an operation this proxy did not create uses the shared connection"
    );
    lanes.settle("op-a", a, None);
    let busy = lanes.enter(b);
    let (c, d) = (
        lanes.lane_for(&json!({"requestId":"c"}), None),
        lanes.lane_for(&json!({"requestId":"d"}), None),
    );
    assert!(
        c != b && d != b,
        "a new request avoids a lane with a call waiting"
    );
    drop(busy);
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"op-a","requestId":"b"}), None),
        a,
        "the operation decides, not a stray requestId"
    );
    // Single active bound operation: an id-less visual input call must stay on that operation's lane.
    assert_eq!(
        lanes.lane_for(&json!({"captureId":"c1","x":10,"y":20}), None),
        a,
        "id-less call after explicit requestId attach keeps the same lane"
    );
    // A second turn's operation (after the first ended via request.end without MCP release) becomes
    // the latest bound operation; id-less calls must follow it rather than dropping back to lane 0.
    lanes.settle("op-b", b, None);
    assert_eq!(
        lanes.lane_for(&json!({"captureId":"c2","x":10,"y":20}), None),
        b,
        "id-less call follows the latest bound operation across turns"
    );
    // Implicit attach on the same lane also preserves that lane for subsequent id-less calls.
    lanes.settle("op-b2", b, None);
    assert_eq!(
        lanes.lane_for(&json!({"captureId":"c3","x":10,"y":20}), None),
        b
    );
    // A client that names its session: each conversation keeps a lane of its own.
    let lanes = Lanes::default();
    let (one, two) = (
        lanes.lane_for(&json!({}), Some("ses_1")),
        lanes.lane_for(&json!({}), Some("ses_2")),
    );
    assert!(
        one > 0 && two > 0 && one != two,
        "two conversations do not share a lane: {one} {two}"
    );
    assert_eq!(
        lanes.lane_for(&json!({"x":1,"y":2}), Some("ses_1")),
        one,
        "a conversation's id-less calls stay on its lane"
    );
    let request = lanes.lane_for(&json!({"requestId":"r","action":"attach"}), Some("ses_1"));
    lanes.settle("op-r", request, None);
    assert_eq!(
        lanes.lane_for(&json!({"x":1,"y":2}), Some("ses_1")),
        request,
        "after an explicit attach its id-less calls follow that operation's lane"
    );
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"op-r"}), Some("ses_2")),
        request,
        "the operation decides the lane, whoever calls"
    );
    // A sub-session joins its conversation's operation: the operation stays on the lane that created it.
    let lanes = Lanes::default();
    let parent = lanes.lane_for(&json!({}), Some("ses_parent"));
    lanes.settle("op-x", parent, Some("ses_parent"));
    let child = lanes.lane_for(&json!({}), Some("ses_child"));
    assert_ne!(
        child, parent,
        "a new conversation first gets a lane of its own"
    );
    lanes.settle("op-x", child, Some("ses_child"));
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"op-x"}), Some("ses_parent")),
        parent,
        "explicit calls stay on the creating lane"
    );
    assert_eq!(
        lanes.lane_for(&json!({"x":1}), Some("ses_child")),
        parent,
        "the sub-session's next id-less call follows the operation"
    );
    assert_eq!(lanes.lane_for(&json!({"x":1}), Some("ses_parent")), parent);
}

#[test]
fn a_named_operation_and_its_conversation_follow_the_lane_it_was_made_on() {
    // A name given at attach: the operation is made and pinned on lane 0.
    let lanes = Lanes::default();
    let made = lanes.lane_for(
        &json!({"action":"attach","operationId":"mine"}),
        Some("ses_1"),
    );
    assert_eq!(made, 0);
    lanes.named("mine", "op-m", made, Some("ses_1"));
    assert_eq!(
        lanes.lane_for(&json!({"x":1,"y":2}), Some("ses_1")),
        0,
        "the conversation's id-less calls stay with the operation"
    );
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"mine"}), Some("ses_1")),
        0
    );
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"op-m"}), Some("ses_1")),
        0
    );
    assert!(
        lanes.routes.lock_or_recover().operations.is_empty(),
        "no lane-0 routes: the v1 id-less rule reads the last one"
    );
    // An operation made id-less on a session lane, later named by attach on lane 0.
    let lanes = Lanes::default();
    let session_lane = lanes.lane_for(&json!({"action":"attach"}), Some("ses_2"));
    assert!(session_lane > 0);
    lanes.settle("op-w", session_lane, Some("ses_2"));
    let naming = lanes.lane_for(
        &json!({"action":"attach","operationId":"work"}),
        Some("ses_2"),
    );
    assert_eq!(naming, 0, "an unknown name goes to the shared connection");
    lanes.named("work", "op-w", naming, Some("ses_2"));
    for args in [
        json!({"operationId":"work"}),
        json!({"operationId":"op-w"}),
        json!({"x":1}),
    ] {
        assert_eq!(lanes.lane_for(&args, Some("ses_2")), session_lane, "{args}");
    }
    lanes.unbind_operation("work");
    assert_eq!(
        lanes.lane_for(&json!({"operationId":"work"}), Some("ses_2")),
        0,
        "an ended name loses its route"
    );
}

#[tokio::test]
async fn two_requests_wait_for_their_replies_side_by_side() {
    let (lane_a, mut peer_a) = socket_pair().await;
    let (lane_b, mut peer_b) = socket_pair().await;
    let lanes = Lanes::default();
    *lanes.extra[0].lock().await = Some(lane_a);
    *lanes.extra[1].lock().await = Some(lane_b);
    let client = std::sync::Arc::new(ServeClient {
        port: 0,
        exe: PathBuf::new(),
        home: PathBuf::new(),
        token: std::sync::Mutex::new("fixture".into()),
        conn: tokio::sync::Mutex::new(None),
        spawn_lock: tokio::sync::Mutex::new(()),
        last_error: std::sync::Mutex::new(None),
        start_failed_at: std::sync::Mutex::new(None),
        lanes,
    });
    let slow = {
        let client = client.clone();
        tokio::spawn(async move {
            client
                .call_tool(
                    "browser_tabs",
                    json!({"action":"attach","requestId":"a","tabId":1}),
                )
                .await
                .unwrap()
        })
    };
    let quick = {
        let client = client.clone();
        tokio::spawn(async move {
            client
                .call_tool(
                    "browser_tabs",
                    json!({"action":"attach","requestId":"b","tabId":2}),
                )
                .await
                .unwrap()
        })
    };
    assert_eq!(
        answer(&mut peer_b, json!({"ok":true,"operationId":"op-b"})).await["arguments"]["requestId"],
        "b"
    );
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), quick)
            .await
            .unwrap()
            .unwrap()["operationId"],
        "op-b",
        "b finished while a still waits"
    );
    assert!(!slow.is_finished());
    answer(&mut peer_a, json!({"ok":true,"operationId":"op-a"})).await;
    assert_eq!(slow.await.unwrap()["operationId"], "op-a");
    let next = {
        let client = client.clone();
        tokio::spawn(async move {
            client
                .call_tool("browser_snapshot", json!({"operationId":"op-a"}))
                .await
                .unwrap()
        })
    };
    assert_eq!(
        answer(&mut peer_a, json!({"ok":true})).await["arguments"]["operationId"],
        "op-a",
        "the operation's later calls use the lane that created it"
    );
    next.await.unwrap();
}

#[tokio::test]
async fn r01_cancellation_interrupts_connection_authentication() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (started, cancel) = tokio::sync::oneshot::channel();
    let fake = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        ws.next().await.unwrap().unwrap();
        let _ = started.send(());
        // The client must drop auth instead of waiting for its five-second timeout.
        assert!(
            tokio::time::timeout(Duration::from_secs(1), ws.next())
                .await
                .is_ok()
        );
    });
    let client = ServeClient {
        port,
        exe: PathBuf::new(),
        home: PathBuf::new(),
        token: std::sync::Mutex::new("fixture".into()),
        conn: tokio::sync::Mutex::new(None),
        spawn_lock: tokio::sync::Mutex::new(()),
        last_error: std::sync::Mutex::new(None),
        start_failed_at: std::sync::Mutex::new(None),
        lanes: Lanes::default(),
    };
    let outcome = tokio::time::timeout(
        Duration::from_secs(1),
        client.call_tool_cancellable(
            "browser_tabs",
            json!({"action":"list"}),
            &CallMeta::default(),
            async {
                let _ = cancel.await;
            },
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(outcome["error"]["code"], "CANCELLED");
    assert_eq!(outcome["delivered"], false);
    fake.await.unwrap();
}
#[tokio::test]
async fn fake_server_cannot_obtain_token_or_client_proof() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let fake = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let Message::Text(text) = ws.next().await.unwrap().unwrap() else {
            panic!("expected hello")
        };
        assert!(!text.contains("secret-test-token"));
        let Envelope::Req { id, params, .. } = parse_envelope(&text).unwrap() else {
            panic!("expected request")
        };
        assert!(params.get("token").is_none());
        ws.send(Message::text(Envelope::ok(id, json!({"authVersion":1,"serverNonce":"11".repeat(32),"serverProof":"00".repeat(32)})).to_text())).await.unwrap();
        assert!(!matches!(ws.next().await, Some(Ok(Message::Text(_)))));
    });
    let client = ServeClient {
        port,
        exe: PathBuf::new(),
        home: PathBuf::new(),
        token: std::sync::Mutex::new("secret-test-token".into()),
        conn: tokio::sync::Mutex::new(None),
        spawn_lock: tokio::sync::Mutex::new(()),
        last_error: std::sync::Mutex::new(None),
        start_failed_at: std::sync::Mutex::new(None),
        lanes: Lanes::default(),
    };
    assert!(
        client
            .open()
            .await
            .unwrap_err()
            .contains("server proof is invalid")
    );
    fake.await.unwrap();
}
