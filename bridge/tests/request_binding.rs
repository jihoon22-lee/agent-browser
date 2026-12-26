//! Guarded binding of id-less browser tool calls to the open panel request (handoff §11).
mod common;
use agent_browser_bridge::rpc::Envelope;
use common::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const EXT: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const DIR: &str = "C:\\w";

/// Fake OpenCode answering `/api/session/active` with the shared value wrapped in `{"data": ...}`; returns its base URL.
/// Per fixture: tests run in parallel, so a shared counter would count other tests' requests.
async fn fake_opencode(statuses: Arc<Mutex<Value>>, requests: Arc<AtomicUsize>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 4096];
            let _ = stream.read(&mut buffer).await.unwrap();
            requests.fetch_add(1, Ordering::SeqCst);
            let body = json!({"data": *statuses.lock().unwrap()}).to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    base
}

/// Browser commands the fake extension received, with their parameters.
type Seen = Arc<Mutex<Vec<(String, Value)>>>;

/// A fake extension that answers browser commands and can send its own requests.
struct Ext {
    outbound:
        tokio::sync::mpsc::UnboundedSender<(Envelope, tokio::sync::oneshot::Sender<Envelope>)>,
    seen: Seen,
    link: tokio::task::JoinHandle<()>,
}

impl Ext {
    async fn connect(port: u16, token: &str, slow_first_snapshot: bool) -> Self {
        let mut ws = ws_connect(port, "/extension", Some(EXT)).await.unwrap();
        hello(&mut ws, "extension", token, "cli-1").await;
        let (outbound, mut requests) = tokio::sync::mpsc::unbounded_channel::<(
            Envelope,
            tokio::sync::oneshot::Sender<Envelope>,
        )>();
        let seen: Seen = Arc::default();
        let log = seen.clone();
        let snapshots = Arc::new(AtomicUsize::new(0));
        let link = tokio::spawn(async move {
            let mut waiting = std::collections::HashMap::new();
            loop {
                tokio::select! {
                    Some((request, reply)) = requests.recv() => {
                        waiting.insert(request.id().unwrap_or_default().to_string(), reply);
                        ws.send(tokio_tungstenite::tungstenite::Message::text(request.to_text())).await.unwrap();
                    }
                    Some(Ok(message)) = ws.next() => {
                        let Ok(text) = message.into_text() else { continue };
                        let Ok(envelope) = agent_browser_bridge::rpc::parse_envelope(&text) else { continue };
                        match envelope {
                            Envelope::Req { id, method, params, .. } => {
                                log.lock().unwrap().push((method.clone(), params.clone()));
                                let value = match method.as_str() {
                                    "browser.tabs.get" => json!({"tabId": params["tabId"].as_i64().unwrap_or(11), "url": "http://127.0.0.1/x", "title": "x", "active": true, "attachable": true}),
                                    "browser.snapshot" => {
                                        if slow_first_snapshot && snapshots.fetch_add(1, Ordering::SeqCst) == 0 { tokio::time::sleep(std::time::Duration::from_secs(3)).await; }
                                        json!({"snapshotId": 1, "url": "http://127.0.0.1/x", "frames": [], "tabs": [], "tabId": params["tabId"]})
                                    }
                                    "browser.tabs.list" => json!({"tabs": []}),
                                    "browser.tabs.create" => json!({"tabId": 77, "url": params["url"], "title": "new", "active": false, "attachable": true}),
                                    "browser.press" => json!({"executed": true, "verified": {"urlChanged": false, "domChanged": false}}),
                                    "browser.click" => json!({"executed": true, "verified": {"urlChanged": false, "domChanged": true}}),
                                    _ => json!({}),
                                };
                                ws.send(tokio_tungstenite::tungstenite::Message::text(Envelope::ok(id, value).to_text())).await.unwrap();
                            }
                            Envelope::Res { ref id, .. } => { if let Some(reply) = waiting.remove(id.as_str()) { let _ = reply.send(envelope); } }
                            _ => {}
                        }
                    }
                    else => break,
                }
            }
        });
        Self {
            outbound,
            seen,
            link,
        }
    }

    async fn request(&self, method: &str, params: Value) -> Envelope {
        let (reply, response) = tokio::sync::oneshot::channel();
        self.outbound
            .send((Envelope::req(method, params), reply))
            .unwrap();
        response.await.unwrap()
    }

    async fn begin(&self) {
        let begun = self.request("request.begin", json!({"requestId":"req","clientId":"cli-1","tabId":11,"profileId":"p","sessionId":"ses_panel","directory":DIR})).await;
        assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
    }

    /// Drops the WebSocket without a close frame, as a suspended or crashed extension worker does.
    fn hang_up(&self) {
        self.link.abort();
    }

    fn methods(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .map(|(method, _)| method.clone())
            .collect()
    }
}

struct Fixture {
    _home: tempfile::TempDir,
    _serve: agent_browser_bridge::server::ServeHandle,
    port: u16,
    token: String,
    statuses: Arc<Mutex<Value>>,
    status_requests: Arc<AtomicUsize>,
    ext: Ext,
}

async fn setup(slow_first_snapshot: bool) -> Fixture {
    setup_with_grace(slow_first_snapshot, None).await
}

/// `grace`: how long the Bridge waits for a disconnected browser before reclaiming its requests.
async fn setup_with_grace(
    slow_first_snapshot: bool,
    grace: Option<std::time::Duration>,
) -> Fixture {
    let (home, serve, cfg) = match grace {
        None => start_test_serve().await,
        Some(grace) => {
            let home = tempfile::tempdir().unwrap();
            let cfg = agent_browser_bridge::config::load_or_init(home.path()).unwrap();
            let options = agent_browser_bridge::server::ServeOptions {
                home: home.path().to_path_buf(),
                port: 0,
            };
            (
                home,
                agent_browser_bridge::server::start_with_disconnect_grace(options, grace)
                    .await
                    .unwrap(),
                cfg,
            )
        }
    };
    let statuses = Arc::new(Mutex::new(json!({"ses_panel":{"type":"busy"}})));
    let status_requests = Arc::new(AtomicUsize::new(0));
    let base = fake_opencode(statuses.clone(), status_requests.clone()).await;
    agent_browser_bridge::runtime::Manager::new(home.path().into(), serve.port)
        .record_runtime_for_tests(json!({"id":"p","name":"P","kind":"windows","directory":DIR,"executable":"C:\\o\\opencode.exe"}), "rid-now", &base).unwrap();
    let ext = Ext::connect(serve.port, &cfg.token, slow_first_snapshot).await;
    ext.begin().await;
    let port = serve.port;
    Fixture {
        _home: home,
        _serve: serve,
        port,
        token: cfg.token,
        statuses,
        status_requests,
        ext,
    }
}

async fn proxy(f: &Fixture, runtime: Option<&str>, cwd: &str) -> Ws {
    let mut ws = ws_connect(f.port, "/mcp-proxy", None).await.unwrap();
    let mut extra = json!({"cwd": cwd});
    if let Some(runtime) = runtime {
        extra["runtimeId"] = json!(runtime);
    }
    hello_with(&mut ws, "mcp", &f.token, "mcp-bound", extra).await;
    ws
}

async fn tool(ws: &mut Ws, name: &str, args: Value) -> Value {
    let res = call(ws, "tool.call", json!({"name": name, "arguments": args})).await;
    let Envelope::Res {
        ok: true,
        result: Some(r),
        ..
    } = res
    else {
        panic!("{res:?}")
    };
    r
}

fn message(outcome: &Value) -> String {
    outcome["error"]["message"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

#[tokio::test]
async fn first_page_tool_attaches_the_captured_tab_implicitly() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(read["ok"], true, "{read}");
    let operation = read["operationId"].as_str().unwrap().to_string();
    assert_eq!(
        f.ext
            .seen
            .lock()
            .unwrap()
            .iter()
            .find(|(m, _)| m == "browser.tabs.get")
            .unwrap()
            .1["tabId"],
        11,
        "the captured tab is attached"
    );
    let clicked = tool(&mut mcp, "browser_click", json!({"ref":"s1f0e1"})).await;
    assert_eq!(
        (clicked["ok"].clone(), clicked["operationId"].clone()),
        (json!(true), json!(operation))
    );
    let forwarded = f
        .ext
        .seen
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|(m, _)| m == "browser.click")
        .unwrap()
        .1
        .clone();
    assert_eq!(
        forwarded["operationId"],
        json!(operation),
        "the click runs in the bound operation, under its usual ref checks"
    );
}

#[tokio::test]
async fn busy_cli_session_blocks_implicit_binding() {
    let f = setup(false).await;
    *f.statuses.lock().unwrap() = json!({"ses_panel":{"type":"busy"},"ses_cli":{"type":"busy"}});
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let before = f.ext.methods().len();
    let attached = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
    assert_eq!(attached["ok"], false);
    assert!(
        message(&attached).contains("Missing requestId"),
        "{attached}"
    );
    assert_eq!(f.ext.methods().len(), before, "no browser command ran");
}

#[tokio::test]
async fn two_busy_sessions_fall_back_to_explicit_ids() {
    let f = setup(false).await;
    *f.statuses.lock().unwrap() = json!({"ses_panel":{"type":"busy"},"ses_other":{"type":"retry"}});
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let attached = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","requestId":"req"}),
    )
    .await;
    assert_eq!(
        attached["ok"], true,
        "the explicit path still works: {attached}"
    );
}

#[tokio::test]
async fn guard_is_reevaluated_on_every_call() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let first = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(first["ok"], true, "{first}");
    *f.statuses.lock().unwrap() = json!({"ses_panel":{"type":"busy"},"ses_cli":{"type":"busy"}});
    let unbound = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(unbound["error"]["code"], "OPERATION_REQUIRED", "{unbound}");
    let explicit = tool(
        &mut mcp,
        "browser_snapshot",
        json!({"operationId": first["operationId"]}),
    )
    .await;
    assert_eq!(explicit["ok"], true, "{explicit}");
}

#[tokio::test]
async fn stale_runtime_external_profile_and_ended_request_do_not_bind() {
    let f = setup(false).await;
    for (runtime, cwd) in [
        (Some("rid-old"), DIR),
        (None, DIR),
        (Some("rid-now"), "C:\\other"),
    ] {
        let mut mcp = proxy(&f, runtime, cwd).await;
        let attached = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
        assert!(
            message(&attached).contains("Missing requestId"),
            "{runtime:?} {cwd}: {attached}"
        );
    }
    let ended = f
        .ext
        .request("request.end", json!({"requestId":"req","clientId":"cli-1"}))
        .await;
    assert!(matches!(ended, Envelope::Res { ok: true, .. }));
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let late = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","requestId":"req"}),
    )
    .await;
    assert!(message(&late).contains("already ended"), "{late}");
}

#[tokio::test]
async fn stopped_client_block_still_applies() {
    let f = setup(false).await;
    let stopped = f
        .ext
        .request(
            "request.end",
            json!({"requestId":"req","clientId":"cli-1","abort":true}),
        )
        .await;
    assert!(matches!(stopped, Envelope::Res { ok: true, .. }));
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let attached = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
    assert_eq!(attached["error"]["code"], "CANCELLED", "{attached}");
    assert!(message(&attached).contains("Unscoped attach is blocked"));
}

#[tokio::test]
async fn cancelling_an_implicit_attach_releases_the_new_operation() {
    let f = setup(true).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    // The implicit attach in front of a read takes no snapshot of its own; the read is held back.
    let request = Envelope::req(
        "tool.call",
        json!({"name":"browser_snapshot","arguments":{}}),
    );
    send_raw(&mut mcp, &request.to_text()).await;
    for _ in 0..200 {
        if f.ext.methods().iter().any(|m| m == "browser.snapshot") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    call(&mut mcp, "tool.cancel", json!({"requestId": request.id()})).await;
    let next = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","requestId":"req"}),
    )
    .await;
    assert_eq!(
        next["ok"], true,
        "the cancelled call's operation must not hold the request: {next}"
    );
}

#[tokio::test]
async fn first_id_less_write_returns_the_attached_page_instead_of_running() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let held = tool(&mut mcp, "browser_press", json!({"key":"Enter"})).await;
    assert_eq!(
        (
            held["ok"].clone(),
            held["executed"].clone(),
            held["error"]["code"].clone()
        ),
        (json!(false), json!("no"), json!("STALE_ELEMENT")),
        "{held}"
    );
    assert!(
        held["operationId"].is_string() && !held["data"]["snapshot"].is_null(),
        "the model gets the page it has not seen: {held}"
    );
    assert!(
        !f.ext.methods().iter().any(|m| m == "browser.press"),
        "nothing was pressed on an unseen page"
    );
    let repeated = tool(&mut mcp, "browser_press", json!({"key":"Enter"})).await;
    assert_eq!(
        (repeated["ok"].clone(), repeated["operationId"].clone()),
        (json!(true), held["operationId"].clone()),
        "{repeated}"
    );
}

#[tokio::test]
async fn id_less_new_joins_the_bound_operation() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    let opened = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"new","url":"http://127.0.0.1/y"}),
    )
    .await;
    assert_eq!(
        (opened["ok"].clone(), opened["operationId"].clone()),
        (json!(true), read["operationId"].clone()),
        "{opened}"
    );
}

#[tokio::test]
async fn an_implicit_attach_before_a_read_reads_the_page_once() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(read["ok"], true, "{read}");
    assert_eq!(
        f.ext
            .methods()
            .iter()
            .filter(|m| *m == "browser.snapshot")
            .count(),
        1
    );
    assert!(
        !f.ext.methods().iter().any(|m| m == "browser.tabs.list"),
        "openTabs of a discarded attach result are not read"
    );
}

#[tokio::test]
async fn concurrent_id_less_first_calls_share_one_operation() {
    let f = setup(false).await;
    let (mut a, mut b) = (
        proxy(&f, Some("rid-now"), DIR).await,
        proxy(&f, Some("rid-now"), DIR).await,
    );
    let (x, y) = tokio::join!(
        tool(&mut a, "browser_snapshot", json!({})),
        tool(&mut b, "browser_snapshot", json!({}))
    );
    assert_eq!(
        (x["ok"].clone(), y["ok"].clone()),
        (json!(true), json!(true)),
        "{x} {y}"
    );
    assert_eq!(x["operationId"], y["operationId"]);
}

#[tokio::test]
async fn null_ids_count_as_omitted() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({"operationId": null})).await;
    assert_eq!(read["ok"], true, "{read}");
}

#[tokio::test]
async fn an_unreadable_status_reply_never_binds() {
    let f = setup(false).await;
    *f.statuses.lock().unwrap() = json!(["ses_cli"]);
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let attached = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
    assert!(
        message(&attached).contains("Missing requestId"),
        "{attached}"
    );
}

#[tokio::test]
async fn another_directory_does_not_query_status() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), "C:\\other").await;
    let before = f.status_requests.load(Ordering::SeqCst);
    let attached = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
    assert!(
        message(&attached).contains("Missing requestId"),
        "{attached}"
    );
    assert_eq!(
        f.status_requests.load(Ordering::SeqCst),
        before,
        "a proxy for another folder is rejected before any HTTP call"
    );
}

#[tokio::test]
async fn a_concurrent_write_joining_the_new_operation_is_held_like_a_first_write() {
    let f = setup(false).await;
    let (mut a, mut b) = (
        proxy(&f, Some("rid-now"), DIR).await,
        proxy(&f, Some("rid-now"), DIR).await,
    );
    let (read, write) = tokio::join!(
        tool(&mut a, "browser_snapshot", json!({})),
        tool(
            &mut b,
            "browser_navigate",
            json!({"url":"http://127.0.0.1/elsewhere"})
        )
    );
    assert_eq!(read["ok"], true, "{read}");
    assert_eq!(
        (
            write["ok"].clone(),
            write["executed"].clone(),
            write["error"]["code"].clone()
        ),
        (json!(false), json!("no"), json!("STALE_ELEMENT")),
        "{write}"
    );
    assert!(
        !f.ext.methods().iter().any(|m| m == "browser.navigate"),
        "nothing navigated an unseen page"
    );
}

#[tokio::test]
async fn invalid_arguments_are_rejected_before_an_implicit_attach() {
    let f = setup(false).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let before = f.ext.methods().len();
    for (name, args) in [
        ("browser_snapshot", json!({"maxChars": 5})),
        ("browser_navigate", json!({"url":"javascript:alert(1)"})),
        ("browser_click", json!({"ref":"s1f0e1","mode":"drag"})),
        ("browser_fill", json!({"ref":"s1f0e1"})),
    ] {
        let rejected = tool(&mut mcp, name, args).await;
        assert!(
            matches!(
                rejected["error"]["code"].as_str(),
                Some("INVALID_PARAMS" | "UNSUPPORTED_PAGE")
            ),
            "{name}: {rejected}"
        );
        assert_eq!(
            (
                rejected["delivered"].clone(),
                rejected["operationId"].clone()
            ),
            (json!(false), Value::Null),
            "{name}: {rejected}"
        );
    }
    assert_eq!(
        f.ext.methods().len(),
        before,
        "a call that cannot run must not attach the tab: {:?}",
        f.ext.methods()
    );
    let unbound = tool(
        &mut proxy(&f, Some("rid-old"), DIR).await,
        "browser_fill",
        json!({"ref":"s1f0e1"}),
    )
    .await;
    assert_eq!(
        unbound["error"]["code"], "OPERATION_REQUIRED",
        "an unbound caller is still told to attach first: {unbound}"
    );
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(
        read["ok"], true,
        "the request is still free for a valid first call: {read}"
    );
}

/// The extension's link drops while a panel request is open, and it reconnects after `away_ms`.
async fn reconnect_after(grace_ms: u64, away_ms: u64) -> (Fixture, Ext, Ws, Value) {
    let f = setup_with_grace(false, Some(std::time::Duration::from_millis(grace_ms))).await;
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(read["ok"], true, "{read}");
    f.ext.hang_up();
    tokio::time::sleep(std::time::Duration::from_millis(away_ms)).await;
    let ext = Ext::connect(f.port, &f.token, false).await;
    (f, ext, mcp, read)
}

#[tokio::test]
async fn a_request_reclaimed_after_a_long_link_drop_is_lost_until_begun_again() {
    let (_f, ext, mut mcp, read) = reconnect_after(150, 600).await;
    let explicit = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","requestId":"req"}),
    )
    .await;
    assert_eq!(explicit["error"]["code"], "OPERATION_INVALID", "{explicit}");
    assert!(message(&explicit).contains("already ended"), "{explicit}");
    let operation = tool(
        &mut mcp,
        "browser_snapshot",
        json!({"operationId": read["operationId"]}),
    )
    .await;
    assert_eq!(
        operation["error"]["code"], "CANCELLED",
        "the reclaimed request's operation is aborted: {operation}"
    );
    let implicit = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(
        implicit["error"]["code"], "OPERATION_REQUIRED",
        "nothing is left to bind to: {implicit}"
    );
    // A reclaimed id was never ended by the extension: beginning it again restores the request.
    ext.begin().await;
    let attached = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","requestId":"req"}),
    )
    .await;
    assert_eq!(
        (
            attached["ok"].clone(),
            attached["data"]["tab"]["tabId"].clone()
        ),
        (json!(true), json!(11)),
        "{attached}"
    );
}

#[tokio::test]
async fn a_request_survives_a_link_drop_inside_the_grace() {
    let (_f, ext, mut mcp, read) = reconnect_after(5_000, 100).await;
    let again = tool(
        &mut mcp,
        "browser_snapshot",
        json!({"operationId": read["operationId"]}),
    )
    .await;
    assert_eq!(again["ok"], true, "{again}");
    // Beginning a live request again changes nothing, so the extension may always re-send it.
    ext.begin().await;
    let implicit = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(
        (implicit["ok"].clone(), implicit["operationId"].clone()),
        (json!(true), read["operationId"].clone()),
        "{implicit}"
    );
}

#[tokio::test]
async fn a_request_the_extension_or_the_user_ended_cannot_be_begun_again() {
    let f = setup(false).await;
    let begin = |id: &str| {
        f.ext.request("request.begin", json!({"requestId":id,"clientId":"cli-1","tabId":11,"profileId":"p","sessionId":"ses_panel","directory":DIR}))
    };
    let ended = f
        .ext
        .request("request.end", json!({"requestId":"req","clientId":"cli-1"}))
        .await;
    assert!(matches!(ended, Envelope::Res { ok: true, .. }));
    let again = begin("req").await;
    assert_eq!(
        err_code(&again),
        Some(agent_browser_bridge::rpc::ErrorCode::OperationInvalid),
        "{again:?}"
    );
    // The user's Stop of a request's operation ends that request as well.
    let other = begin("req-2").await;
    assert!(matches!(other, Envelope::Res { ok: true, .. }), "{other:?}");
    let mut mcp = proxy(&f, Some("rid-now"), DIR).await;
    let read = tool(&mut mcp, "browser_snapshot", json!({})).await;
    let stopped = f
        .ext
        .request(
            "operation.abort",
            json!({"operationId": read["operationId"]}),
        )
        .await;
    assert!(
        matches!(stopped, Envelope::Res { ok: true, .. }),
        "{stopped:?}"
    );
    let resumed = begin("req-2").await;
    assert_eq!(
        err_code(&resumed),
        Some(agent_browser_bridge::rpc::ErrorCode::OperationInvalid),
        "{resumed:?}"
    );
}

// ---- OpenCode v2: the MCP client names the calling session on every tool call ----

/// Fake OpenCode v2: `/api/session/active` and `/api/session/{id}` from the shared value
/// `{"active":{id:{"type":…}},"parents":{child:parent}}`. Returns its base URL and the paths asked.
async fn fake_opencode_v2(world: Arc<Mutex<Value>>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let asked: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = asked.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0; 4096];
            let read = stream.read(&mut buffer).await.unwrap();
            let head = String::from_utf8_lossy(&buffer[..read]).to_string();
            let path = head
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_string();
            log.lock().unwrap().push(path.clone());
            let world = world.lock().unwrap().clone();
            if let Some(delay) = world["delayMs"].as_u64() {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            }
            let (status, body) = match path.strip_prefix("/api/session/") {
                Some("active") => ("200 OK", json!({"data": world["active"]}).to_string()),
                Some(id)
                    if world["missing"]
                        .as_array()
                        .is_some_and(|missing| missing.contains(&json!(id))) =>
                {
                    (
                        "404 Not Found",
                        json!({"name":"SessionNotFoundError"}).to_string(),
                    )
                }
                Some(id) => {
                    let mut info = json!({"id": id, "time": {"created": 1, "updated": 1}});
                    if let Some(parent) = world["parents"][id].as_str() {
                        info["parentID"] = json!(parent);
                    }
                    ("200 OK", json!({"data": info}).to_string())
                }
                None => ("404 Not Found", "{}".to_string()),
            };
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    (base, asked)
}

struct V2 {
    _home: tempfile::TempDir,
    _serve: agent_browser_bridge::server::ServeHandle,
    port: u16,
    token: String,
    world: Arc<Mutex<Value>>,
    asked: Arc<Mutex<Vec<String>>>,
    ext: Ext,
}

/// A Bridge with one v2 runtime launch `rid-v2` of profile `p`; no panel request is open yet.
/// `grace` also bounds how long a closed MCP link may stay away.
async fn setup_v2(grace: std::time::Duration) -> V2 {
    let home = tempfile::tempdir().unwrap();
    let cfg = agent_browser_bridge::config::load_or_init(home.path()).unwrap();
    let options = agent_browser_bridge::server::ServeOptions {
        home: home.path().to_path_buf(),
        port: 0,
    };
    let serve = agent_browser_bridge::server::start_with_disconnect_grace(options, grace)
        .await
        .unwrap();
    let world = Arc::new(Mutex::new(json!({"active": {}, "parents": {}})));
    let (base, asked) = fake_opencode_v2(world.clone()).await;
    agent_browser_bridge::runtime::Manager::new(home.path().into(), serve.port)
        .record_v2_runtime_for_tests(json!({"id":"p","name":"P","kind":"windows","directory":DIR,"executable":"C:\\o\\opencode.exe"}), "rid-v2", &base).unwrap();
    let ext = Ext::connect(serve.port, &cfg.token, false).await;
    let port = serve.port;
    V2 {
        _home: home,
        _serve: serve,
        port,
        token: cfg.token,
        world,
        asked,
        ext,
    }
}

impl V2 {
    async fn begin(&self, request: &str, session: &str, tab: i64, concurrent: bool) -> Envelope {
        self.ext.request("request.begin", json!({"requestId":request,"clientId":"cli-1","tabId":tab,"profileId":"p","sessionId":session,"directory":DIR,"concurrent":concurrent})).await
    }
    /// A proxy of the v2 launch; its folder is not the request's, as when OpenCode runs one proxy for every folder.
    async fn proxy(&self) -> Ws {
        let mut ws = ws_connect(self.port, "/mcp-proxy", None).await.unwrap();
        hello_with(
            &mut ws,
            "mcp",
            &self.token,
            "mcp-v2",
            json!({"cwd": "C:\\elsewhere", "runtimeId": "rid-v2"}),
        )
        .await;
        ws
    }
    fn parent_lookups(&self) -> usize {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .filter(|path| *path != "/api/session/active")
            .count()
    }
}

async fn tool_as(ws: &mut Ws, session: &str, name: &str, args: Value) -> Value {
    let res = call(
        ws,
        "tool.call",
        json!({"name": name, "arguments": args, "sessionId": session}),
    )
    .await;
    let Envelope::Res {
        ok: true,
        result: Some(r),
        ..
    } = res
    else {
        panic!("{res:?}")
    };
    r
}

const LONG: std::time::Duration = std::time::Duration::from_secs(30);

#[tokio::test]
async fn a_call_naming_the_request_session_is_bound_without_asking_the_runtime() {
    let f = setup_v2(LONG).await;
    assert!(matches!(
        f.begin("req", "ses_panel", 11, false).await,
        Envelope::Res { ok: true, .. }
    ));
    // Another conversation is working in the same runtime: without a session this would not bind.
    *f.world.lock().unwrap() =
        json!({"active": {"ses_panel":{"type":"busy"},"ses_cli":{"type":"busy"}}, "parents": {}});
    let mut mcp = f.proxy().await;
    let read = tool_as(&mut mcp, "ses_panel", "browser_snapshot", json!({})).await;
    assert_eq!(read["ok"], true, "{read}");
    assert_eq!(
        f.ext
            .seen
            .lock()
            .unwrap()
            .iter()
            .find(|(m, _)| m == "browser.tabs.get")
            .unwrap()
            .1["tabId"],
        11,
        "the request's tab is attached"
    );
    assert!(
        f.asked.lock().unwrap().is_empty(),
        "the session itself decides: {:?}",
        f.asked.lock().unwrap()
    );
}

#[tokio::test]
async fn a_session_that_owns_no_request_is_never_bound_by_elimination() {
    let f = setup_v2(LONG).await;
    assert!(matches!(
        f.begin("req", "ses_panel", 11, false).await,
        Envelope::Res { ok: true, .. }
    ));
    let mut mcp = f.proxy().await;
    let before = f.ext.methods().len();
    // The only open request is not this session's, and this session has no parent.
    let read = tool_as(&mut mcp, "ses_cli", "browser_snapshot", json!({})).await;
    assert_eq!(read["error"]["code"], "OPERATION_REQUIRED", "{read}");
    let attached = tool_as(
        &mut mcp,
        "ses_cli",
        "browser_tabs",
        json!({"action":"attach"}),
    )
    .await;
    assert_eq!(attached["error"]["code"], "BROWSER_BUSY", "{attached}");
    assert!(
        message(&attached).contains("another conversation")
            && !message(&attached).contains("requestId"),
        "{attached}"
    );
    assert_eq!(f.ext.methods().len(), before, "no browser command ran");
    // A session the runtime does not have is as foreign.
    *f.world.lock().unwrap() = json!({"active": {}, "parents": {}, "missing": ["ses_gone"]});
    let gone = tool_as(
        &mut mcp,
        "ses_gone",
        "browser_tabs",
        json!({"action":"attach"}),
    )
    .await;
    assert_eq!(gone["error"]["code"], "BROWSER_BUSY", "{gone}");
    // A caller that names no session keeps the old advice.
    let nameless = tool(&mut mcp, "browser_tabs", json!({"action":"attach"})).await;
    assert!(
        message(&nameless).contains("Missing requestId"),
        "{nameless}"
    );
}

#[tokio::test]
async fn a_sub_session_is_bound_to_the_request_of_the_conversation_that_started_it() {
    let f = setup_v2(LONG).await;
    assert!(matches!(
        f.begin("req", "ses_panel", 11, false).await,
        Envelope::Res { ok: true, .. }
    ));
    *f.world.lock().unwrap() =
        json!({"active": {}, "parents": {"ses_grandchild":"ses_child","ses_child":"ses_panel"}});
    let mut mcp = f.proxy().await;
    let read = tool_as(&mut mcp, "ses_grandchild", "browser_snapshot", json!({})).await;
    assert_eq!(read["ok"], true, "{read}");
    let lookups = f.parent_lookups();
    assert!(
        lookups >= 2,
        "the parents were read from the runtime: {:?}",
        f.asked.lock().unwrap()
    );
    let again = tool_as(&mut mcp, "ses_grandchild", "browser_snapshot", json!({})).await;
    assert_eq!(
        (again["ok"].clone(), again["operationId"].clone()),
        (json!(true), read["operationId"].clone()),
        "{again}"
    );
    assert_eq!(
        f.parent_lookups(),
        lookups,
        "a session's parent never changes: it is read once"
    );
}

#[tokio::test]
async fn unknown_parents_leave_the_call_unbound() {
    let f = setup_v2(LONG).await;
    assert!(matches!(
        f.begin("req", "ses_panel", 11, false).await,
        Envelope::Res { ok: true, .. }
    ));
    let mut mcp = f.proxy().await;
    // A profile whose OpenCode is not running cannot say whose sub-session this is.
    let other = f
        .ext
        .request("request.end", json!({"requestId":"req","clientId":"cli-1"}))
        .await;
    assert!(matches!(other, Envelope::Res { ok: true, .. }));
    let begun = f.ext.request("request.begin", json!({"requestId":"req-x","clientId":"cli-1","tabId":11,"profileId":"p-stopped","sessionId":"ses_panel","directory":DIR})).await;
    assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
    let mut nameless_runtime = ws_connect(f.port, "/mcp-proxy", None).await.unwrap();
    hello_with(
        &mut nameless_runtime,
        "mcp",
        &f.token,
        "mcp-ext",
        json!({"cwd": DIR}),
    )
    .await;
    let attached = tool_as(
        &mut nameless_runtime,
        "ses_child",
        "browser_tabs",
        json!({"action":"attach"}),
    )
    .await;
    assert!(
        message(&attached).contains("Missing requestId"),
        "not certain, so the old advice stands: {attached}"
    );
    // The launch's own proxy belongs to another profile than this request: never bound to it.
    let wrong_profile = tool_as(
        &mut mcp,
        "ses_panel",
        "browser_tabs",
        json!({"action":"attach"}),
    )
    .await;
    assert_eq!(
        wrong_profile["error"]["code"], "BROWSER_BUSY",
        "{wrong_profile}"
    );
    // A proxy outside any launch that names the request's own session is that conversation.
    let direct = tool_as(
        &mut nameless_runtime,
        "ses_panel",
        "browser_snapshot",
        json!({}),
    )
    .await;
    assert_eq!(direct["ok"], true, "{direct}");
}

#[tokio::test]
async fn requests_running_beside_each_other_bind_each_session_to_its_own() {
    let f = setup_v2(LONG).await;
    assert!(matches!(
        f.begin("req-a", "ses_a", 11, true).await,
        Envelope::Res { ok: true, .. }
    ));
    assert!(matches!(
        f.begin("req-b", "ses_b", 12, true).await,
        Envelope::Res { ok: true, .. }
    ));
    let mut mcp = f.proxy().await;
    let (a, b) = (
        tool_as(&mut mcp, "ses_a", "browser_snapshot", json!({})).await,
        tool_as(&mut mcp, "ses_b", "browser_snapshot", json!({})).await,
    );
    assert_eq!(
        (a["ok"].clone(), b["ok"].clone()),
        (json!(true), json!(true)),
        "{a} {b}"
    );
    assert_ne!(a["operationId"], b["operationId"]);
    let tabs: Vec<Value> = f
        .ext
        .seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == "browser.tabs.get")
        .map(|(_, p)| p["tabId"].clone())
        .collect();
    assert_eq!(
        tabs,
        vec![json!(11), json!(12)],
        "each conversation got its own request's tab"
    );
    let again = tool_as(&mut mcp, "ses_a", "browser_snapshot", json!({})).await;
    assert_eq!(again["operationId"], a["operationId"], "{again}");
    // Without a session nothing is guessed between them, as before.
    let nameless = tool(&mut mcp, "browser_snapshot", json!({})).await;
    assert_eq!(
        nameless["error"]["code"], "OPERATION_REQUIRED",
        "{nameless}"
    );
}

// ---- Operations started outside a panel request ----

#[tokio::test]
async fn an_operation_outside_the_panel_ends_when_its_link_closes() {
    let f = setup_v2(std::time::Duration::from_millis(200)).await;
    let mut mcp = f.proxy().await;
    let attached = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    let blocked = f.begin("req", "ses_panel", 11, false).await;
    assert_eq!(
        err_code(&blocked),
        Some(agent_browser_bridge::rpc::ErrorCode::BrowserBusy),
        "it holds the browser while its client is there: {blocked:?}"
    );
    drop(mcp);
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    let begun = f.begin("req", "ses_panel", 11, false).await;
    assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
}

#[tokio::test]
async fn an_operation_taken_up_by_another_link_survives_the_first_one_closing() {
    let f = setup_v2(std::time::Duration::from_millis(300)).await;
    let mut first = f.proxy().await;
    let attached = tool(
        &mut first,
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    drop(first);
    let mut second = f.proxy().await;
    let read = tool(
        &mut second,
        "browser_snapshot",
        json!({"operationId": attached["operationId"]}),
    )
    .await;
    assert_eq!(read["ok"], true, "{read}");
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let still = tool(
        &mut second,
        "browser_snapshot",
        json!({"operationId": attached["operationId"]}),
    )
    .await;
    assert_eq!(
        still["ok"], true,
        "the client came back on a new link: {still}"
    );
}

#[tokio::test]
async fn a_finished_conversation_outside_the_panel_no_longer_holds_the_browser() {
    let f = setup_v2(LONG).await;
    *f.world.lock().unwrap() = json!({"active": {"ses_cli":{"type":"busy"}}, "parents": {}});
    let mut mcp = f.proxy().await;
    let attached = tool_as(
        &mut mcp,
        "ses_cli",
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    let blocked = f.begin("req", "ses_panel", 11, false).await;
    assert_eq!(
        err_code(&blocked),
        Some(agent_browser_bridge::rpc::ErrorCode::BrowserBusy),
        "its conversation is still working: {blocked:?}"
    );
    let other = tool_as(
        &mut mcp,
        "ses_other",
        "browser_tabs",
        json!({"action":"attach","tabId":12}),
    )
    .await;
    assert_eq!(other["error"]["code"], "BROWSER_BUSY", "{other}");
    assert!(
        message(&other).contains("Another browser operation is running"),
        "{other}"
    );
    // Its own conversation attaching again moves inside the operation it holds.
    let own = tool_as(
        &mut mcp,
        "ses_cli",
        "browser_tabs",
        json!({"action":"attach","tabId":12}),
    )
    .await;
    assert_eq!(
        (
            own["ok"].clone(),
            own["operationId"].clone(),
            own["data"]["tab"]["tabId"].clone()
        ),
        (json!(true), attached["operationId"].clone(), json!(12)),
        "{own}"
    );
    // The conversation finished without releasing the browser.
    *f.world.lock().unwrap() = json!({"active": {}, "parents": {}});
    let other = tool_as(
        &mut mcp,
        "ses_other",
        "browser_tabs",
        json!({"action":"attach","tabId":12}),
    )
    .await;
    assert_eq!(other["ok"], true, "another conversation may start: {other}");
    let late = tool_as(
        &mut mcp,
        "ses_cli",
        "browser_snapshot",
        json!({"operationId": attached["operationId"]}),
    )
    .await;
    assert_eq!(late["error"]["code"], "CANCELLED", "{late}");
    // The second conversation idles too: the panel gets the browser.
    let begun = f.begin("req", "ses_panel", 11, false).await;
    assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
}

#[tokio::test]
async fn a_finished_sub_session_under_a_working_conversation_keeps_its_operation() {
    let f = setup_v2(LONG).await;
    *f.world.lock().unwrap() =
        json!({"active": {"ses_root":{"type":"busy"}}, "parents": {"ses_sub":"ses_root"}});
    let mut mcp = f.proxy().await;
    let attached = tool_as(
        &mut mcp,
        "ses_sub",
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    let blocked = f.begin("req", "ses_panel", 11, false).await;
    assert_eq!(
        err_code(&blocked),
        Some(agent_browser_bridge::rpc::ErrorCode::BrowserBusy),
        "{blocked:?}"
    );
    let still = tool_as(
        &mut mcp,
        "ses_sub",
        "browser_snapshot",
        json!({"operationId": attached["operationId"]}),
    )
    .await;
    assert_eq!(still["ok"], true, "{still}");
    // A caller that names no session is only ended by its link.
    let f = setup_v2(LONG).await;
    let mut mcp = f.proxy().await;
    let attached = tool(
        &mut mcp,
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    let blocked = f.begin("req", "ses_panel", 11, false).await;
    assert_eq!(
        err_code(&blocked),
        Some(agent_browser_bridge::rpc::ErrorCode::BrowserBusy),
        "{blocked:?}"
    );
    assert!(
        f.asked.lock().unwrap().is_empty(),
        "nothing to ask the runtime about"
    );
}

#[tokio::test]
async fn request_begin_idle_check_does_not_block_extension_socket() {
    let f = setup_v2(LONG).await;
    *f.world.lock().unwrap() = json!({"active": {}, "parents": {}, "delayMs": 1200});
    let mut mcp = f.proxy().await;
    let attached = tool_as(
        &mut mcp,
        "ses_cli",
        "browser_tabs",
        json!({"action":"attach","tabId":11}),
    )
    .await;
    assert_eq!(attached["ok"], true, "{attached}");
    let begin_fut = f.begin("req-slow", "ses_panel", 11, false);
    let hb_fut = async {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let started = std::time::Instant::now();
        let reply = f.ext.request("heartbeat", json!({})).await;
        (reply, started.elapsed())
    };
    let (begun, (hb, hb_elapsed)) = tokio::join!(begin_fut, hb_fut);
    assert!(matches!(hb, Envelope::Res { ok: true, .. }), "{hb:?}");
    assert!(
        hb_elapsed < std::time::Duration::from_millis(500),
        "heartbeat was stalled by request.begin idle check: {hb_elapsed:?}"
    );
    assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
}
