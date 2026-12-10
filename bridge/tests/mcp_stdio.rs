mod common;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

fn bin() -> std::path::PathBuf {
    // A cross-built Windows test runs with an explicit local copy of the same exe.
    std::env::var_os("AGENT_BROWSER_TEST_EXE").map(std::path::PathBuf::from)
        .unwrap_or_else(|| env!("CARGO_BIN_EXE_browser-bridge").into())
}

struct McpChild { child: tokio::process::Child, stdin: tokio::process::ChildStdin, out: tokio::io::Lines<BufReader<tokio::process::ChildStdout>> }

async fn spawn_mcp(home: &std::path::Path, port: u16) -> McpChild {
    let mut child = tokio::process::Command::new(bin())
        .arg("mcp")
        .env("AGENT_BROWSER_HOME", home)
        .env("AGENT_BROWSER_PORT", port.to_string())
        .env("AGENT_BROWSER_LOG", "debug")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn().unwrap();
    let stdin = child.stdin.take().unwrap();
    let out = BufReader::new(child.stdout.take().unwrap()).lines();
    McpChild { child, stdin, out }
}

impl McpChild {
    async fn send(&mut self, v: Value) { self.stdin.write_all(format!("{v}\n").as_bytes()).await.unwrap(); }
    async fn recv(&mut self) -> Value { self.recv_within(15).await }
    async fn recv_within(&mut self, seconds: u64) -> Value {
        let line = tokio::time::timeout(std::time::Duration::from_secs(seconds), self.out.next_line()).await.unwrap().unwrap().unwrap();
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("stdout must be pure JSON-RPC, got {line:?}: {e}"))
    }
    async fn init(&mut self) {
        self.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}})).await;
        let r = self.recv().await;
        assert_eq!(r["result"]["serverInfo"]["name"], "agent-browser");
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await;
    }
}

#[tokio::test]
async fn initialize_and_list_tools_over_stdio() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await;
    let r = m.recv().await;
    let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), 17);
    assert!(names.contains(&"browser_upload"));
    assert!(names.contains(&"browser_bookmarks"));
    assert!(names.contains(&"browser_snapshot"));
}

/// OpenCode v1 and older clients negotiate with `initialize`; each revision they may name is served as asked.
#[tokio::test]
async fn every_initialize_revision_is_served_as_requested() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    for version in ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] {
        let mut m = spawn_mcp(home.path(), serve.port).await;
        m.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":version,"capabilities":{},"clientInfo":{"name":"test","version":"0"}}})).await;
        let r = m.recv().await;
        assert_eq!(r["result"]["protocolVersion"], version);
        assert!(r["result"]["capabilities"]["tools"].is_object(), "{version}: {r}");
        m.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await;
        m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await;
        assert_eq!(m.recv().await["result"]["tools"].as_array().unwrap().len(), 17, "{version}");
        m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
        assert!(m.recv().await["result"]["content"][0]["text"].as_str().unwrap().contains("BROWSER_DISCONNECTED"), "{version}");
    }
}

/// A client that names a revision without `initialize` in an `initialize` request gets the newest one that has it.
#[tokio::test]
async fn initialize_naming_the_2026_revision_falls_back_to_the_newest_handshake_revision() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2026-07-28","capabilities":{},"clientInfo":{"name":"test","version":"0"}}})).await;
    assert_eq!(m.recv().await["result"]["protocolVersion"], "2025-11-25");
}

/// MCP 2026-07-28 has no `initialize`: `server/discover` describes the server and every request carries its own metadata.
#[tokio::test]
async fn the_2026_revision_is_served_without_initialize() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    let meta = json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"test","version":"0"}});
    m.send(json!({"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":meta}})).await;
    let r = m.recv().await;
    assert_eq!(r["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "agent-browser", "{r}");
    assert!(r["result"]["supportedVersions"].as_array().unwrap().contains(&json!("2026-07-28")), "{r}");
    assert!(r["result"]["capabilities"]["tools"].is_object(), "{r}");
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"_meta":meta}})).await;
    assert_eq!(m.recv().await["result"]["tools"].as_array().unwrap().len(), 17);
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"},"_meta":meta}})).await;
    let r = m.recv().await;
    assert_eq!(r["result"]["isError"], true, "{r}");
    assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("BROWSER_DISCONNECTED"), "{r}");
    // A request without the metadata is refused and the connection stays usable.
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/list"})).await;
    assert!(m.recv().await["error"].is_object());
    m.send(json!({"jsonrpc":"2.0","id":5,"method":"tools/list","params":{"_meta":meta}})).await;
    assert_eq!(m.recv().await["result"]["tools"].as_array().unwrap().len(), 17);
}

#[tokio::test]
async fn tool_error_is_reported_as_is_error_with_code() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_click","arguments":{"ref":"s1f0e1"}}})).await;
    let r = m.recv().await;
    assert_eq!(r["result"]["isError"], true);
    assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("OPERATION_REQUIRED"));
}

#[tokio::test]
async fn starts_serve_when_missing_and_serve_outlives_mcp() {
    let home = tempfile::tempdir().unwrap();
    let port = free_port();
    let mut m = spawn_mcp(home.path(), port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    let r = m.recv().await;
    // No browser in this test: the call reaches a running serve and reports BROWSER_DISCONNECTED.
    assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("BROWSER_DISCONNECTED"));
    drop(m.stdin);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), m.child.wait()).await;
    assert!(agent_browser_bridge::mcp::client::probe(port).await, "serve must keep running after mcp exits");
    // The detached serve has no stderr, so it logs to a file; the pairing token must never be in it.
    let log = std::fs::read_to_string(home.path().join("logs").join("serve.log")).expect("serve.log");
    let cfg = agent_browser_bridge::config::load_or_init(home.path()).unwrap();
    assert!(log.contains("serve listening"), "{log}");
    assert!(!log.contains(&cfg.token), "token leaked into serve.log");
    let mut diagnostics = String::new();
    m.child.stderr.take().unwrap().read_to_string(&mut diagnostics).await.unwrap();
    // serve writes its PID to home/serve.pid; Linux-only cleanup.
    let pid: u32 = std::fs::read_to_string(home.path().join("serve.pid")).unwrap().trim().parse().unwrap();
    let _ = std::process::Command::new("kill").arg(pid.to_string()).status();
    assert!(diagnostics.contains("serve_spawn") && diagnostics.contains("unix-process-group"), "Missing detached launch diagnostic: {diagnostics}");
    assert!(!diagnostics.contains(&cfg.token), "token leaked into launch diagnostics");
}

/// A managed runtime launches the proxy in the project directory with its own credentials,
/// overlay, launch id and profile variables. The resident serve it starts outlives that
/// runtime and later launches others, so none of it may be inherited.
#[cfg(unix)]
#[tokio::test]
async fn serve_started_by_a_runtime_proxy_inherits_neither_its_environment_nor_its_directory() {
    let home = tempfile::tempdir().unwrap(); let project = tempfile::tempdir().unwrap();
    let port = free_port();
    let child = tokio::process::Command::new(bin()).arg("mcp").current_dir(project.path())
        .env("AGENT_BROWSER_HOME", home.path()).env("AGENT_BROWSER_PORT", port.to_string())
        .env("OPENCODE_SERVER_PASSWORD", "runtime-private").env("OPENCODE_SERVER_USERNAME", "opencode")
        .env("OPENCODE_CONFIG_CONTENT", "{\"mcp\":{}}").env("AGENT_BROWSER_RUNTIME_ID", "rid-fixture")
        .env("AGENT_BROWSER_PROFILE_ENV_KEYS", "AB_PROFILE_ONLY,AGENT_BROWSER_HOME").env("AB_PROFILE_ONLY", "profile-private").env("AB_UNLISTED", "kept")
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null())
        .kill_on_drop(true).spawn().unwrap();
    let mut child = child;
    let mut m = McpChild { stdin: child.stdin.take().unwrap(), out: BufReader::new(child.stdout.take().unwrap()).lines(), child };
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    assert!(m.recv().await["result"]["content"][0]["text"].as_str().unwrap().contains("BROWSER_DISCONNECTED"));
    let pid: u32 = std::fs::read_to_string(home.path().join("serve.pid")).unwrap().trim().parse().unwrap();
    let environment = std::fs::read(format!("/proc/{pid}/environ")).unwrap();
    let directory = std::fs::read_link(format!("/proc/{pid}/cwd")).unwrap();
    let _ = std::process::Command::new("kill").arg(pid.to_string()).status();
    let environment: Vec<String> = environment.split(|byte| *byte == 0).map(|entry| String::from_utf8_lossy(entry).into_owned()).collect();
    for name in ["OPENCODE_SERVER_PASSWORD","OPENCODE_SERVER_USERNAME","OPENCODE_CONFIG_CONTENT","AGENT_BROWSER_RUNTIME_ID","AGENT_BROWSER_PROFILE_ENV_KEYS","AB_PROFILE_ONLY"] {
        assert!(!environment.iter().any(|entry| entry.starts_with(&format!("{name}="))), "{name} leaked into the resident serve");
    }
    assert!(environment.contains(&"AB_UNLISTED=kept".to_string()), "variables the runtime did not add stay");
    assert!(environment.contains(&format!("AGENT_BROWSER_HOME={}", home.path().display())), "the Bridge home is never scrubbed");
    assert_eq!(directory, std::fs::canonicalize(home.path()).unwrap(), "serve must not hold the project directory");
}

#[tokio::test]
async fn mcp_exits_cleanly_when_stdin_closes() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    drop(m.stdin);
    let status = tokio::time::timeout(std::time::Duration::from_secs(5), m.child.wait()).await.unwrap().unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn tools_list_works_without_any_serve_and_calls_report_disconnected() {
    // A port nothing listens on and an exe that cannot become a serve is covered by the
    // unit tests; here serve cannot be started because the port is held by another program.
    let squatter = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = squatter.local_addr().unwrap().port();
    let home = tempfile::tempdir().unwrap();
    let mut m = spawn_mcp(home.path(), port).await;
    // OpenCode gives an MCP server a few seconds to answer; reaching the Bridge can take longer than that.
    let started = std::time::Instant::now();
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await;
    assert_eq!(m.recv().await["result"]["tools"].as_array().unwrap().len(), 17);
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "initialize and tools/list waited for the Bridge: {:?}", started.elapsed());
    // The call waits for the start attempt that began with the process, then reports its failure.
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    let r = m.recv_within(25).await;
    assert_eq!(r["result"]["isError"], true);
    let text = r["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("BROWSER_DISCONNECTED"), "{text}");
    assert!(text.contains("could not be started"), "{text}");
    assert!(started.elapsed() < std::time::Duration::from_secs(20), "the call waited longer than one start attempt: {:?}", started.elapsed());
}

/// OpenCode v2 names the calling session in `_meta` on every `tools/call` (measured on 2.4.5 and
/// 2.5.1, with and without `initialize`). The proxy passes it on, so an id-less call is tied to
/// that session's panel request; without it the same call is told to supply ids.
#[tokio::test]
async fn the_session_a_client_names_reaches_the_bridge_in_both_protocol_generations() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let begin = |generation: &str| json!({"requestId":format!("req-{generation}"),"clientId":"cancel-fixture","tabId":if generation == "initialize" { 42 } else { 43 },"profileId":"p","sessionId":format!("ses_{generation}"),"directory":"C:\\w","concurrent":true});
    let (_browser, _seen) = browser_with_requests(serve.port, &cfg.token, false, vec![begin("initialize"), begin("discover")]).await;
    let outcome = |reply: &Value| serde_json::from_str::<Value>(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let modern = json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"test","version":"0"}});
    for generation in ["initialize", "discover"] {
        let mut m = spawn_mcp(home.path(), serve.port).await;
        let mut meta = json!({});
        if generation == "initialize" { m.init().await; } else { meta = modern.clone(); }
        let attach = |id: u32, meta: Value| json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"attach"},"_meta":meta}});
        m.send(attach(10, meta.clone())).await;
        let nameless = outcome(&m.recv_within(25).await);
        assert!(nameless["error"]["message"].as_str().unwrap().contains("Missing requestId"), "{generation}: {nameless}");
        meta["ai.opencode/sessionID"] = json!(format!("ses_{generation}"));
        m.send(attach(11, meta)).await;
        let named = outcome(&m.recv().await);
        assert_eq!(named["ok"], true, "{generation}: {named}");
        assert!(named["operationId"].is_string(), "{generation}: {named}");
    }
}

fn free_port() -> u16 { std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port() }

// Synthetic extension only: no browser or model is involved.
async fn cancellation_browser(port: u16, token: &str, delay_attach: bool) -> (tokio::task::JoinHandle<()>, tokio::sync::mpsc::UnboundedReceiver<(String, Value)>) {
    browser_with_requests(port, token, delay_attach, vec![]).await
}
/// The same synthetic extension, after it has begun these panel requests.
async fn browser_with_requests(port: u16, token: &str, delay_attach: bool, requests: Vec<Value>) -> (tokio::task::JoinHandle<()>, tokio::sync::mpsc::UnboundedReceiver<(String, Value)>) {
    use futures_util::{SinkExt, StreamExt};
    use agent_browser_bridge::rpc::{Envelope, parse_envelope};
    let mut ws = common::ws_connect(port, "/extension", Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop")).await.unwrap();
    common::hello(&mut ws, "extension", token, "cancel-fixture").await;
    for request in requests {
        let begun = common::call(&mut ws, "request.begin", request).await;
        assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
    }
    let (seen, rx) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        let (mut write, mut read) = ws.split();
        let (replies, mut reply_rx) = tokio::sync::mpsc::unbounded_channel::<Envelope>();
        loop { tokio::select! {
            Some(reply) = reply_rx.recv() => { if write.send(tokio_tungstenite::tungstenite::Message::text(reply.to_text())).await.is_err() { break; } }
            frame = read.next() => {
                let Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text))) = frame else { break; };
                if let Ok(Envelope::Req {id, method, params, ..}) = parse_envelope(&text) {
                    let _ = seen.send((method.clone(), params.clone()));
                    let delay = method == "browser.wait" || (delay_attach && method == "browser.tabs.get");
                    let value = if method == "browser.tabs.get" { json!({"tabId": params["tabId"].as_i64().unwrap_or(42)}) } else { json!({"executed":false}) };
                    let replies = replies.clone();
                    tokio::spawn(async move { if delay { tokio::time::sleep(std::time::Duration::from_millis(400)).await; } let _ = replies.send(Envelope::ok(id,value)); });
                }
            }
        }}
    });
    (task, rx)
}
async fn send_tool(m: &mut McpChild, id: u32, name: &str, args: Value) {
    m.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})).await;
}
async fn cancel_tool(m: &mut McpChild, id: u32) {
    m.send(json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":id,"reason":"fixture cancellation"}})).await;
}
async fn attach_fixture(m: &mut McpChild) -> String {
    send_tool(m,2,"browser_tabs",json!({"action":"attach"})).await;
    let reply = m.recv().await;
    serde_json::from_str::<Value>(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap()["operationId"].as_str().unwrap().to_string()
}
#[tokio::test]
async fn r01_cancelled_mutex_waiter_never_reaches_browser_and_connection_survives() {
    let (home,serve,cfg) = common::start_test_serve().await;
    let (browser,mut seen) = cancellation_browser(serve.port,&cfg.token,false).await;
    let mut m = spawn_mcp(home.path(),serve.port).await; m.init().await;
    let op = attach_fixture(&mut m).await; for expected in ["browser.tabs.get","browser.snapshot","browser.tabs.list"] { assert_eq!(seen.recv().await.unwrap().0, expected); }
    send_tool(&mut m,3,"browser_wait",json!({"operationId":op,"text":"ready"})).await;
    assert_eq!(seen.recv().await.unwrap().0,"browser.wait");
    send_tool(&mut m,4,"browser_click",json!({"operationId":op,"ref":"s1f0e1"})).await;
    cancel_tool(&mut m,4).await;
    send_tool(&mut m,5,"browser_snapshot",json!({"operationId":op})).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    let mut methods = Vec::new(); while let Ok((method,_)) = seen.try_recv() { methods.push(method); }
    browser.abort();
    assert!(!methods.iter().any(|m| m == "browser.click"),"cancelled queued write executed: {methods:?}");
    assert!(methods.iter().any(|m| m == "browser.snapshot"),"unrelated request must survive: {methods:?}");
}
#[tokio::test]
async fn r01_cancel_running_request_reaches_downstream_without_aborting_operation() {
    let (home,serve,cfg) = common::start_test_serve().await;
    let (browser,mut seen) = cancellation_browser(serve.port,&cfg.token,false).await;
    let mut m = spawn_mcp(home.path(),serve.port).await; m.init().await;
    let op = attach_fixture(&mut m).await; for expected in ["browser.tabs.get","browser.snapshot","browser.tabs.list"] { assert_eq!(seen.recv().await.unwrap().0, expected); }
    send_tool(&mut m,3,"browser_wait",json!({"operationId":op,"text":"ready"})).await;
    seen.recv().await.unwrap(); cancel_tool(&mut m,3).await;
    send_tool(&mut m,4,"browser_snapshot",json!({"operationId":op})).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    let mut methods = Vec::new(); while let Ok((method,_)) = seen.try_recv() { methods.push(method); }
    browser.abort();
    assert!(methods.iter().any(|m| m == "browser.cancel"),"downstream never cancelled: {methods:?}");
    assert!(methods.iter().any(|m| m == "browser.snapshot"),"same operation must remain usable: {methods:?}");
}
#[tokio::test]
async fn r01_cancel_attach_does_not_leave_a_late_operation() {
    let (home,serve,cfg) = common::start_test_serve().await;
    let (browser,mut seen) = cancellation_browser(serve.port,&cfg.token,true).await;
    let mut m = spawn_mcp(home.path(),serve.port).await; m.init().await;
    send_tool(&mut m,3,"browser_tabs",json!({"action":"attach"})).await;
    seen.recv().await.unwrap(); cancel_tool(&mut m,3).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    send_tool(&mut m,4,"browser_tabs",json!({"action":"attach"})).await;
    loop {
        let reply = m.recv().await;
        if reply["id"] != 4 { continue; }
        browser.abort();
        assert_ne!(reply["result"]["isError"],true,"cancelled attach kept the gate: {reply}"); break;
    }
}
