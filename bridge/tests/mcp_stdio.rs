mod common;
use serde_json::{Value, json};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

fn bin() -> std::path::PathBuf {
    // A cross-built Windows test runs with an explicit local copy of the same exe.
    std::env::var_os("AGENT_BROWSER_TEST_EXE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| env!("CARGO_BIN_EXE_browser-bridge").into())
}

struct McpChild {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    out: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

async fn spawn_mcp(home: &std::path::Path, port: u16) -> McpChild {
    spawn_mcp_with(home, port, &[]).await
}

async fn spawn_mcp_with(home: &std::path::Path, port: u16, env: &[(&str, &str)]) -> McpChild {
    let mut child = tokio::process::Command::new(bin())
        .arg("mcp")
        .env("AGENT_BROWSER_HOME", home)
        .env("AGENT_BROWSER_PORT", port.to_string())
        .env("AGENT_BROWSER_LOG", "debug")
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let stdin = child.stdin.take().unwrap();
    let out = BufReader::new(child.stdout.take().unwrap()).lines();
    McpChild { child, stdin, out }
}

impl McpChild {
    async fn send(&mut self, v: Value) {
        self.stdin
            .write_all(format!("{v}\n").as_bytes())
            .await
            .unwrap();
    }
    async fn recv(&mut self) -> Value {
        self.recv_within(15).await
    }
    async fn recv_within(&mut self, seconds: u64) -> Value {
        let line = tokio::time::timeout(
            std::time::Duration::from_secs(seconds),
            self.out.next_line(),
        )
        .await
        .unwrap()
        .unwrap()
        .unwrap();
        serde_json::from_str(&line)
            .unwrap_or_else(|e| panic!("stdout must be pure JSON-RPC, got {line:?}: {e}"))
    }
    async fn init(&mut self) {
        self.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}})).await;
        let r = self.recv().await;
        assert_eq!(r["result"]["serverInfo"]["name"], "agent-browser");
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
    }
}

#[tokio::test]
async fn initialize_and_list_tools_over_stdio() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .await;
    let r = m.recv().await;
    let names: Vec<&str> = r["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names.len(),
        13,
        "no browser has reported its settings, so the gated tools are left out"
    );
    assert!(names.contains(&"browser_upload"));
    assert!(!names.contains(&"browser_bookmarks"));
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
        assert!(
            r["result"]["capabilities"]["tools"].is_object(),
            "{version}: {r}"
        );
        m.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
            .await;
        assert_eq!(
            m.recv().await["result"]["tools"].as_array().unwrap().len(),
            13,
            "{version}"
        );
        m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
        assert!(
            m.recv().await["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("BROWSER_DISCONNECTED"),
            "{version}"
        );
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
    m.send(json!({"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":meta}}))
        .await;
    let r = m.recv().await;
    assert_eq!(
        r["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "agent-browser",
        "{r}"
    );
    assert!(
        r["result"]["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!("2026-07-28")),
        "{r}"
    );
    assert!(r["result"]["capabilities"]["tools"].is_object(), "{r}");
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"_meta":meta}}))
        .await;
    assert_eq!(
        m.recv().await["result"]["tools"].as_array().unwrap().len(),
        13
    );
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"},"_meta":meta}})).await;
    let r = m.recv().await;
    assert_eq!(r["result"]["isError"], true, "{r}");
    assert!(
        r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("BROWSER_DISCONNECTED"),
        "{r}"
    );
    // A request without the metadata is refused and the connection stays usable.
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/list"}))
        .await;
    assert!(m.recv().await["error"].is_object());
    m.send(json!({"jsonrpc":"2.0","id":5,"method":"tools/list","params":{"_meta":meta}}))
        .await;
    assert_eq!(
        m.recv().await["result"]["tools"].as_array().unwrap().len(),
        13
    );
}

#[tokio::test]
async fn tool_error_is_reported_as_is_error_with_code() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_click","arguments":{"ref":"s1f0e1"}}})).await;
    let r = m.recv().await;
    assert_eq!(r["result"]["isError"], true);
    assert!(
        r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("OPERATION_REQUIRED")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn starts_serve_when_missing_and_serve_outlives_mcp() {
    let home = tempfile::tempdir().unwrap();
    let port = free_port();
    let mut m = spawn_mcp(home.path(), port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    let r = m.recv().await;
    // No browser in this test: the call reaches a running serve and reports BROWSER_DISCONNECTED.
    assert!(
        r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("BROWSER_DISCONNECTED")
    );
    drop(m.stdin);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), m.child.wait()).await;
    assert!(
        agent_browser_bridge::mcp::client::probe(port).await,
        "serve must keep running after mcp exits"
    );
    // The detached serve has no stderr, so it logs to a file; the pairing token must never be in it.
    let log =
        std::fs::read_to_string(home.path().join("logs").join("serve.log")).expect("serve.log");
    let cfg = agent_browser_bridge::config::load_or_init(home.path()).unwrap();
    assert!(log.contains("serve listening"), "{log}");
    assert!(!log.contains(&cfg.token), "token leaked into serve.log");
    let mut diagnostics = String::new();
    m.child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut diagnostics)
        .await
        .unwrap();
    // serve writes its PID to home/serve.pid; Linux-only cleanup.
    let pid: u32 = std::fs::read_to_string(home.path().join("serve.pid"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let _ = std::process::Command::new("kill")
        .arg(pid.to_string())
        .status();
    assert!(
        diagnostics.contains("serve_spawn") && diagnostics.contains("unix-process-group"),
        "Missing detached launch diagnostic: {diagnostics}"
    );
    assert!(
        !diagnostics.contains(&cfg.token),
        "token leaked into launch diagnostics"
    );
}

/// A managed runtime launches the proxy in the project directory with its own credentials,
/// overlay, launch id and profile variables. The resident serve it starts outlives that
/// runtime and later launches others, so none of it may be inherited.
#[cfg(unix)]
#[tokio::test]
async fn serve_started_by_a_runtime_proxy_inherits_neither_its_environment_nor_its_directory() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let port = free_port();
    let child = tokio::process::Command::new(bin())
        .arg("mcp")
        .current_dir(project.path())
        .env("AGENT_BROWSER_HOME", home.path())
        .env("AGENT_BROWSER_PORT", port.to_string())
        .env("OPENCODE_SERVER_PASSWORD", "runtime-private")
        .env("OPENCODE_SERVER_USERNAME", "opencode")
        .env("OPENCODE_CONFIG_CONTENT", "{\"mcp\":{}}")
        .env("AGENT_BROWSER_RUNTIME_ID", "rid-fixture")
        .env("AGENT_BROWSER_CODEMODE", "1")
        .env(
            "AGENT_BROWSER_PROFILE_ENV_KEYS",
            "AB_PROFILE_ONLY,AGENT_BROWSER_HOME",
        )
        .env("AB_PROFILE_ONLY", "profile-private")
        .env("AB_UNLISTED", "kept")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut child = child;
    let mut m = McpChild {
        stdin: child.stdin.take().unwrap(),
        out: BufReader::new(child.stdout.take().unwrap()).lines(),
        child,
    };
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    assert!(
        m.recv().await["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("BROWSER_DISCONNECTED")
    );
    let pid: u32 = std::fs::read_to_string(home.path().join("serve.pid"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let environment = std::fs::read(format!("/proc/{pid}/environ")).unwrap();
    let directory = std::fs::read_link(format!("/proc/{pid}/cwd")).unwrap();
    let _ = std::process::Command::new("kill")
        .arg(pid.to_string())
        .status();
    let environment: Vec<String> = environment
        .split(|byte| *byte == 0)
        .map(|entry| String::from_utf8_lossy(entry).into_owned())
        .collect();
    for name in [
        "OPENCODE_SERVER_PASSWORD",
        "OPENCODE_SERVER_USERNAME",
        "OPENCODE_CONFIG_CONTENT",
        "AGENT_BROWSER_RUNTIME_ID",
        "AGENT_BROWSER_CODEMODE",
        "AGENT_BROWSER_PROFILE_ENV_KEYS",
        "AB_PROFILE_ONLY",
    ] {
        assert!(
            !environment
                .iter()
                .any(|entry| entry.starts_with(&format!("{name}="))),
            "{name} leaked into the resident serve"
        );
    }
    assert!(
        environment.contains(&"AB_UNLISTED=kept".to_string()),
        "variables the runtime did not add stay"
    );
    assert!(
        environment.contains(&format!("AGENT_BROWSER_HOME={}", home.path().display())),
        "the Bridge home is never scrubbed"
    );
    assert_eq!(
        directory,
        std::fs::canonicalize(home.path()).unwrap(),
        "serve must not hold the project directory"
    );
}

#[tokio::test]
async fn mcp_exits_cleanly_when_stdin_closes() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    drop(m.stdin);
    let status = tokio::time::timeout(std::time::Duration::from_secs(5), m.child.wait())
        .await
        .unwrap()
        .unwrap();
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
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .await;
    assert_eq!(
        m.recv().await["result"]["tools"].as_array().unwrap().len(),
        13
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "initialize and tools/list waited for the Bridge: {:?}",
        started.elapsed()
    );
    // The call waits for the start attempt that began with the process, then reports its failure.
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"list"}}})).await;
    let r = m.recv_within(25).await;
    assert_eq!(r["result"]["isError"], true);
    let text = r["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("BROWSER_DISCONNECTED"), "{text}");
    assert!(text.contains("could not be started"), "{text}");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(20),
        "the call waited longer than one start attempt: {:?}",
        started.elapsed()
    );
}

/// OpenCode v2 names the calling session in `_meta` on every `tools/call` (measured on 2.4.5 and
/// 2.5.1, with and without `initialize`). The proxy passes it on, so an id-less call is tied to
/// that session's panel request; without it the same call is told to supply ids.
#[tokio::test]
async fn the_session_a_client_names_reaches_the_bridge_in_both_protocol_generations() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let begin = |generation: &str| json!({"requestId":format!("req-{generation}"),"clientId":"cancel-fixture","tabId":if generation == "initialize" { 42 } else { 43 },"profileId":"p","sessionId":format!("ses_{generation}"),"directory":"C:\\w","concurrent":true});
    let (_browser, _seen) = browser_with_requests(
        serve.port,
        &cfg.token,
        false,
        vec![begin("initialize"), begin("discover")],
    )
    .await;
    let outcome = |reply: &Value| {
        serde_json::from_str::<Value>(reply["result"]["content"][0]["text"].as_str().unwrap())
            .unwrap()
    };
    let modern = json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"test","version":"0"}});
    for generation in ["initialize", "discover"] {
        let mut m = spawn_mcp(home.path(), serve.port).await;
        let mut meta = json!({});
        if generation == "initialize" {
            m.init().await;
        } else {
            meta = modern.clone();
        }
        let attach = |id: u32, meta: Value| json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"attach"},"_meta":meta}});
        m.send(attach(10, meta.clone())).await;
        let nameless = outcome(&m.recv_within(25).await);
        assert!(
            nameless["error"]["message"]
                .as_str()
                .unwrap()
                .contains("Missing requestId"),
            "{generation}: {nameless}"
        );
        meta["ai.opencode/sessionID"] = json!(format!("ses_{generation}"));
        m.send(attach(11, meta)).await;
        let named = outcome(&m.recv().await);
        assert_eq!(named["ok"], true, "{generation}: {named}");
        assert!(named["operationId"].is_string(), "{generation}: {named}");
    }
}

/// A synthetic browser that only reports which setting-gated tools it would run now.
async fn reporting_browser(port: u16, token: &str) -> common::Ws {
    let mut ws = common::ws_connect(
        port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    common::hello(&mut ws, "extension", token, "settings-fixture").await;
    ws
}
async fn report_tools(ws: &mut common::Ws, tools: Value) {
    use futures_util::SinkExt;
    let event =
        agent_browser_bridge::rpc::Envelope::evt("browser.tools", json!({ "tools": tools }));
    ws.send(tokio_tungstenite::tungstenite::Message::text(
        event.to_text(),
    ))
    .await
    .unwrap();
}
impl McpChild {
    /// Reads messages until one matches, failing after `seconds`.
    async fn recv_until(&mut self, seconds: u64, matches: impl Fn(&Value) -> bool) -> Value {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(seconds);
        loop {
            let left = deadline
                .saturating_duration_since(tokio::time::Instant::now())
                .as_secs()
                .max(1);
            let message = self.recv_within(left).await;
            if matches(&message) {
                return message;
            }
        }
    }
    async fn tool_names(&mut self, id: u32, meta: &Value) -> Vec<String> {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/list","params":{"_meta":meta}}))
            .await;
        let reply = self.recv_until(15, |m| m["id"] == json!(id)).await;
        reply["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect()
    }
}
const GATED: [&str; 4] = [
    "browser_bookmarks",
    "browser_pointer",
    "browser_dialog",
    "browser_downloads",
];

/// Tools a browser would refuse for a settings reason are left out until the selected browser says it
/// would run them, and the client hears of each change: through the peer after `initialize`, through
/// its `subscriptions/listen` stream in the 2026-07-28 generation (as OpenCode v2 subscribes).
#[tokio::test]
async fn the_tool_list_follows_the_selected_browsers_settings_in_both_generations() {
    let modern = json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"test","version":"0"}});
    for generation in ["initialize", "discover"] {
        let (home, serve, cfg) = common::start_test_serve().await;
        let mut m = spawn_mcp(home.path(), serve.port).await;
        let meta = if generation == "initialize" {
            m.init().await;
            json!({})
        } else {
            m.send(json!({"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":modern}})).await;
            assert_eq!(
                m.recv().await["result"]["capabilities"]["tools"]["listChanged"],
                true,
                "{generation}"
            );
            m.send(json!({"jsonrpc":"2.0","id":"listen:0","method":"subscriptions/listen","params":{"_meta":modern,"notifications":{"toolsListChanged":true}}})).await;
            let acknowledged = m
                .recv_until(15, |msg| {
                    msg["method"] == "notifications/subscriptions/acknowledged"
                })
                .await;
            assert_eq!(
                acknowledged["params"]["notifications"]["toolsListChanged"], true,
                "{acknowledged}"
            );
            modern.clone()
        };
        let before = m.tool_names(2, &meta).await;
        assert_eq!(
            before.len(),
            13,
            "{generation}: settings are unknown, so the gated tools are left out: {before:?}"
        );
        assert!(
            GATED
                .iter()
                .all(|name| !before.iter().any(|listed| listed == name)),
            "{generation}: {before:?}"
        );

        let mut browser = reporting_browser(serve.port, &cfg.token).await;
        report_tools(&mut browser, json!({"browser_bookmarks":true,"browser_dialog":true,"browser_downloads":true,"browser_pointer":false})).await;
        let changed = m
            .recv_until(15, |msg| {
                msg["method"] == "notifications/tools/list_changed"
            })
            .await;
        if generation == "discover" {
            assert_eq!(
                changed["params"]["_meta"]["io.modelcontextprotocol/subscriptionId"], "listen:0",
                "{changed}"
            );
        }
        let after = m.tool_names(3, &meta).await;
        assert_eq!(after.len(), 16, "{generation}: {after:?}");
        assert!(
            !after.iter().any(|name| name == "browser_pointer")
                && after.iter().any(|name| name == "browser_bookmarks"),
            "{generation}: {after:?}"
        );

        // A tool left out of the list still reaches the Bridge when called, and is refused there as before.
        let call = |id: u32| json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"browser_pointer","arguments":{"captureId":"c","x":1,"y":1},"_meta":meta}});
        m.send(call(4)).await;
        let refused = m.recv_until(25, |msg| msg["id"] == json!(4)).await;
        let text = refused["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            text.contains("OPERATION_REQUIRED"),
            "{generation}: routed like any tool, not unknown: {text}"
        );

        // The browser goes away: the list it decided stays.
        drop(browser);
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(m.tool_names(5, &meta).await, after, "{generation}");
    }
}

#[tokio::test]
async fn listed_tools_carry_a_title_and_reads_say_they_only_read() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .await;
    let tools = m.recv().await["result"]["tools"]
        .as_array()
        .unwrap()
        .clone();
    let find = |name: &str| tools.iter().find(|t| t["name"] == name).unwrap().clone();
    assert_eq!(find("browser_snapshot")["title"], "Page snapshot");
    assert_eq!(
        find("browser_snapshot")["annotations"]["readOnlyHint"],
        true
    );
    assert!(
        find("browser_click")["annotations"].is_null(),
        "a write has no hint, so clients assume it changes the page"
    );
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

// Synthetic extension only: no browser or model is involved.
async fn cancellation_browser(
    port: u16,
    token: &str,
    delay_attach: bool,
) -> (
    tokio::task::JoinHandle<()>,
    tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
) {
    browser_with_requests(port, token, delay_attach, vec![]).await
}
/// The same synthetic extension, after it has begun these panel requests.
async fn browser_with_requests(
    port: u16,
    token: &str,
    delay_attach: bool,
    requests: Vec<Value>,
) -> (
    tokio::task::JoinHandle<()>,
    tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
) {
    use agent_browser_bridge::rpc::{Envelope, parse_envelope};
    use futures_util::{SinkExt, StreamExt};
    let mut ws = common::ws_connect(
        port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    common::hello(&mut ws, "extension", token, "cancel-fixture").await;
    for request in requests {
        let begun = common::call(&mut ws, "request.begin", request).await;
        assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
    }
    let (seen, rx) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        let (mut write, mut read) = ws.split();
        let (replies, mut reply_rx) = tokio::sync::mpsc::unbounded_channel::<Envelope>();
        loop {
            tokio::select! {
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
            }
        }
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
    send_tool(m, 2, "browser_tabs", json!({"action":"attach"})).await;
    let reply = m.recv().await;
    serde_json::from_str::<Value>(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
        ["operationId"]
        .as_str()
        .unwrap()
        .to_string()
}
#[tokio::test]
async fn r01_cancelled_mutex_waiter_never_reaches_browser_and_connection_survives() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (browser, mut seen) = cancellation_browser(serve.port, &cfg.token, false).await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    let op = attach_fixture(&mut m).await;
    for expected in ["browser.tabs.get", "browser.snapshot", "browser.tabs.list"] {
        assert_eq!(seen.recv().await.unwrap().0, expected);
    }
    send_tool(
        &mut m,
        3,
        "browser_wait",
        json!({"operationId":op,"text":"ready"}),
    )
    .await;
    assert_eq!(seen.recv().await.unwrap().0, "browser.wait");
    send_tool(
        &mut m,
        4,
        "browser_click",
        json!({"operationId":op,"ref":"s1f0e1"}),
    )
    .await;
    cancel_tool(&mut m, 4).await;
    send_tool(&mut m, 5, "browser_snapshot", json!({"operationId":op})).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    let mut methods = Vec::new();
    while let Ok((method, _)) = seen.try_recv() {
        methods.push(method);
    }
    browser.abort();
    assert!(
        !methods.iter().any(|m| m == "browser.click"),
        "cancelled queued write executed: {methods:?}"
    );
    assert!(
        methods.iter().any(|m| m == "browser.snapshot"),
        "unrelated request must survive: {methods:?}"
    );
}
#[tokio::test]
async fn r01_cancel_running_request_reaches_downstream_without_aborting_operation() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (browser, mut seen) = cancellation_browser(serve.port, &cfg.token, false).await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    let op = attach_fixture(&mut m).await;
    for expected in ["browser.tabs.get", "browser.snapshot", "browser.tabs.list"] {
        assert_eq!(seen.recv().await.unwrap().0, expected);
    }
    send_tool(
        &mut m,
        3,
        "browser_wait",
        json!({"operationId":op,"text":"ready"}),
    )
    .await;
    seen.recv().await.unwrap();
    cancel_tool(&mut m, 3).await;
    send_tool(&mut m, 4, "browser_snapshot", json!({"operationId":op})).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    let mut methods = Vec::new();
    while let Ok((method, _)) = seen.try_recv() {
        methods.push(method);
    }
    browser.abort();
    assert!(
        methods.iter().any(|m| m == "browser.cancel"),
        "downstream never cancelled: {methods:?}"
    );
    assert!(
        methods.iter().any(|m| m == "browser.snapshot"),
        "same operation must remain usable: {methods:?}"
    );
}
#[tokio::test]
async fn r01_cancel_attach_does_not_leave_a_late_operation() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (browser, mut seen) = cancellation_browser(serve.port, &cfg.token, true).await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    m.init().await;
    send_tool(&mut m, 3, "browser_tabs", json!({"action":"attach"})).await;
    seen.recv().await.unwrap();
    cancel_tool(&mut m, 3).await;
    tokio::time::sleep(std::time::Duration::from_millis(650)).await;
    send_tool(&mut m, 4, "browser_tabs", json!({"action":"attach"})).await;
    loop {
        let reply = m.recv().await;
        if reply["id"] != 4 {
            continue;
        }
        browser.abort();
        assert_ne!(
            reply["result"]["isError"], true,
            "cancelled attach kept the gate: {reply}"
        );
        break;
    }
}

/// A synthetic browser whose tab has edited input: it marks the close refusal confirmable only when
/// serve says it may, and closes once serve says the user confirmed.
async fn unsaved_input_browser(
    port: u16,
    token: &str,
    session: &str,
) -> (
    tokio::task::JoinHandle<()>,
    std::sync::Arc<std::sync::Mutex<Vec<(String, Value)>>>,
) {
    use agent_browser_bridge::rpc::{Envelope, ErrorCode, Retry, RpcError, parse_envelope};
    use futures_util::{SinkExt, StreamExt};
    let mut ws = common::ws_connect(
        port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    common::hello(&mut ws, "extension", token, "confirm-fixture").await;
    let begun = common::call(&mut ws, "request.begin", json!({"requestId":"req-confirm","clientId":"confirm-fixture","tabId":11,"profileId":"p","sessionId":session,"directory":"C:\\w"})).await;
    assert!(matches!(begun, Envelope::Res { ok: true, .. }), "{begun:?}");
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    let task = tokio::spawn(async move {
        while let Some(Ok(frame)) = ws.next().await {
            let Ok(text) = frame.into_text() else {
                continue;
            };
            let Ok(Envelope::Req {
                id, method, params, ..
            }) = parse_envelope(&text)
            else {
                continue;
            };
            log.lock().unwrap().push((method.clone(), params.clone()));
            let reply = match method.as_str() {
                "browser.tabs.get" => Envelope::ok(
                    id,
                    json!({"tabId": 11, "url": "https://shop.example/cart", "title": "cart", "active": true, "attachable": true}),
                ),
                "browser.snapshot" => Envelope::ok(
                    id,
                    json!({"snapshotId": 1, "url": "https://shop.example/cart", "frames": [], "tabs": [], "tabId": params["tabId"]}),
                ),
                "browser.tabs.close" if params["userConfirmed"]["kind"] == "closeUnsaved" => {
                    Envelope::ok(id, json!({"closed": true}))
                }
                "browser.tabs.close" => {
                    let refusal = RpcError::new(
                        ErrorCode::ElementNotInteractable,
                        Retry::Never,
                        "A frame has edited controls or cannot be checked; preserve the tab.",
                    );
                    Envelope::err(
                        id,
                        if params["mayConfirm"] == true {
                            refusal.with_details(json!({"confirm":{"kind":"closeUnsaved","url":"https://shop.example/cart","documents":["doc-1"]}}))
                        } else {
                            refusal
                        },
                    )
                }
                _ => Envelope::ok(id, json!({"tabs": []})),
            };
            if ws
                .send(tokio_tungstenite::tungstenite::Message::text(
                    reply.to_text(),
                ))
                .await
                .is_err()
            {
                break;
            }
        }
    });
    (task, seen)
}

fn modern_meta(session: &str, capabilities: Value) -> Value {
    json!({"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":capabilities,
        "io.modelcontextprotocol/clientInfo":{"name":"test","version":"0"},"ai.opencode/sessionID":session})
}

/// OpenCode v2 (2026-07-28, form elicitation) is asked to confirm closing a tab with unsaved input, and
/// its retry with the user's acceptance closes it (shapes measured on OpenCode 2.4.5 and 2.5.1).
#[tokio::test]
async fn a_client_that_can_ask_gets_an_input_required_close_and_its_accepted_retry_closes() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (_browser, seen) = unsaved_input_browser(serve.port, &cfg.token, "ses_confirm").await;
    let mut m = spawn_mcp(home.path(), serve.port).await;
    let meta = modern_meta("ses_confirm", json!({"elicitation":{"form":{},"url":{}}}));
    let call = |id: u32, args: Value, extra: Value| {
        let mut params = json!({"name":"browser_tabs","arguments":args,"_meta":meta.clone()});
        for (key, value) in extra.as_object().unwrap() {
            params[key] = value.clone();
        }
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":params})
    };
    m.send(call(2, json!({"action":"attach"}), json!({}))).await;
    let attached = m.recv_until(25, |msg| msg["id"] == json!(2)).await;
    assert_ne!(attached["result"]["isError"], true, "{attached}");

    m.send(call(3, json!({"action":"close"}), json!({}))).await;
    let asked = m.recv_until(25, |msg| msg["id"] == json!(3)).await;
    let result = &asked["result"];
    assert_eq!(result["resultType"], "input_required", "{asked}");
    let state = result["requestState"].as_str().unwrap().to_string();
    let request = &result["inputRequests"]["confirm"];
    assert_eq!(request["method"], "elicitation/create", "{request}");
    let params = &request["params"];
    assert!(
        params["message"].as_str().unwrap().contains("shop.example"),
        "{params}"
    );
    assert_eq!(
        params["requestedSchema"]["required"],
        json!(["confirm"]),
        "{params}"
    );
    assert_eq!(
        params["requestedSchema"]["properties"]["confirm"]["type"], "boolean",
        "{params}"
    );
    assert!(
        result.get("content").is_none(),
        "nothing is said to the model before the user answers: {asked}"
    );

    let accept = json!({"confirm":{"action":"accept","content":{"confirm":true}}});
    m.send(call(
        4,
        json!({"action":"close"}),
        json!({"inputResponses":accept,"requestState":state}),
    ))
    .await;
    let closed = m.recv_until(25, |msg| msg["id"] == json!(4)).await;
    let text = closed["result"]["content"][0]["text"].as_str().unwrap();
    let outcome: Value = serde_json::from_str(text).unwrap();
    assert_eq!(outcome["ok"], true, "{text}");
    assert!(
        !text.contains(&state) && !text.contains("confirmation"),
        "the handle never reaches the model: {text}"
    );
    let closes: Vec<Value> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(method, _)| method == "browser.tabs.close")
        .map(|(_, p)| p.clone())
        .collect();
    assert_eq!(closes.len(), 2, "{closes:?}");
    assert_eq!(closes[1]["userConfirmed"]["kind"], "closeUnsaved");
}

/// Any answer but an explicit `confirm: true` gets the refusal the model would always have seen, and a
/// client that cannot ask (no form elicitation, or the `initialize` generation) is never asked.
#[tokio::test]
async fn other_answers_and_clients_that_cannot_ask_get_the_plain_refusal() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (_browser, seen) = unsaved_input_browser(serve.port, &cfg.token, "ses_confirm").await;
    let refusal_text = |reply: &Value| {
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        let text = reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            text.contains("ELEMENT_NOT_INTERACTABLE")
                && !text.contains("cfm_")
                && !text.contains("confirmation")
                && !text.contains("closeUnsaved"),
            "{text}"
        );
        text
    };
    let mut m = spawn_mcp(home.path(), serve.port).await;
    let tool = |id: u32, meta: &Value, extra: Value| {
        let mut params = json!({"name":"browser_tabs","arguments":{"action":"close"},"_meta":meta});
        for (key, value) in extra.as_object().unwrap() {
            params[key] = value.clone();
        }
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":params})
    };
    let asking = modern_meta("ses_confirm", json!({"elicitation":{"form":{}}}));
    m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"browser_tabs","arguments":{"action":"attach"},"_meta":asking}})).await;
    m.recv_until(25, |msg| msg["id"] == json!(2)).await;
    let mut plain = None;
    for (n, answer) in [
        json!({"confirm":{"action":"accept","content":{"confirm":false}}}),
        json!({"confirm":{"action":"cancel"}}),
        json!({"confirm":{"action":"decline"}}),
        Value::Null,
    ]
    .into_iter()
    .enumerate()
    {
        let id = 10 + 2 * n as u32;
        m.send(tool(id, &asking, json!({}))).await;
        let state = m.recv_until(25, |msg| msg["id"] == json!(id)).await["result"]["requestState"]
            .as_str()
            .unwrap()
            .to_string();
        let retry = if answer.is_null() {
            json!({"requestState": state})
        } else {
            json!({"inputResponses": answer, "requestState": state})
        };
        m.send(tool(id + 1, &asking, retry)).await;
        let text = refusal_text(&m.recv_until(25, |msg| msg["id"] == json!(id + 1)).await);
        assert_eq!(
            plain.get_or_insert(text.clone()),
            &text,
            "every answer but acceptance gets the same refusal"
        );
    }
    let without_forms = modern_meta("ses_confirm", json!({"elicitation":{"url":{}}}));
    m.send(tool(30, &without_forms, json!({}))).await;
    assert_eq!(
        &refusal_text(&m.recv_until(25, |msg| msg["id"] == json!(30)).await),
        plain.as_ref().unwrap()
    );
    let mut legacy = spawn_mcp(home.path(), serve.port).await;
    legacy.init().await;
    legacy
        .send(tool(
            31,
            &json!({"ai.opencode/sessionID":"ses_confirm"}),
            json!({}),
        ))
        .await;
    assert_eq!(
        &refusal_text(&legacy.recv_until(25, |msg| msg["id"] == json!(31)).await),
        plain.as_ref().unwrap()
    );
    let closes = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(method, p)| method == "browser.tabs.close" && p.get("userConfirmed").is_some())
        .count();
    assert_eq!(closes, 0, "nothing was closed without an acceptance");
}

const CODE_MODE: [(&str, &str); 1] = [("AGENT_BROWSER_CODEMODE", "1")];

/// OpenCode v2 Code Mode: the guide replaces the instructions, the tool list stays the same, and only
/// the exact value `1` turns it on.
#[tokio::test]
async fn code_mode_sends_the_guide_and_the_same_tool_list() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let initialize = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"0"}}});
    let mut lists = Vec::new();
    let other: [(&str, &str); 1] = [("AGENT_BROWSER_CODEMODE", "true")];
    for env in [&CODE_MODE[..], &[], &other[..]] {
        let code_mode = env == &CODE_MODE[..];
        let mut m = spawn_mcp_with(home.path(), serve.port, env).await;
        m.send(initialize.clone()).await;
        let instructions = m.recv().await["result"]["instructions"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(
            instructions.contains("await tools.agentbrowser.browser_tabs("),
            code_mode,
            "{env:?}: {instructions}"
        );
        assert_eq!(
            instructions.contains("ONE browser_batch call"),
            !code_mode,
            "{env:?}"
        );
        if code_mode {
            assert!(
                !instructions.contains("- browser_bookmarks("),
                "gated tools stay out until a browser reports them"
            );
        }
        m.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        m.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
            .await;
        lists.push(m.recv().await["result"]["tools"].clone());
    }
    assert_eq!(lists[0], lists[1]);
}

/// A refusal is a value the script can read, not an `isError` that OpenCode throws inside the script.
#[tokio::test]
async fn in_code_mode_a_refusal_is_a_value_not_an_error() {
    let (home, serve, _cfg) = common::start_test_serve().await;
    let mut m = spawn_mcp_with(home.path(), serve.port, &CODE_MODE).await;
    m.init().await;
    m.send(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_click","arguments":{"ref":"s1f0e1"}}})).await;
    let r = m.recv().await;
    assert!(
        r["result"].get("isError").is_none_or(|flag| flag == false),
        "{r}"
    );
    let text = r["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        text.starts_with('{'),
        "OpenCode parses a text that starts with {{ into an object: {text}"
    );
    let outcome: Value = serde_json::from_str(text).unwrap();
    assert_eq!(
        (outcome["ok"].clone(), outcome["error"]["code"].clone()),
        (json!(false), json!("OPERATION_REQUIRED"))
    );
}

/// Code Mode keeps the user's confirmation: OpenCode serves the form for a nested call the same way
/// (2.4.5, 2.5.1), and every answer but acceptance comes back at once as a plain `ok: false` value.
#[tokio::test]
async fn in_code_mode_a_confirmable_close_is_still_asked_and_a_decline_is_a_value() {
    let (home, serve, cfg) = common::start_test_serve().await;
    let (_browser, seen) = unsaved_input_browser(serve.port, &cfg.token, "ses_confirm").await;
    let mut m = spawn_mcp_with(home.path(), serve.port, &CODE_MODE).await;
    let meta = modern_meta("ses_confirm", json!({"elicitation":{"form":{}}}));
    let call = |id: u32, args: Value, extra: Value| {
        let mut params = json!({"name":"browser_tabs","arguments":args,"_meta":meta.clone()});
        for (key, value) in extra.as_object().unwrap() {
            params[key] = value.clone();
        }
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":params})
    };
    m.send(call(2, json!({"action":"attach"}), json!({}))).await;
    let attached = m.recv_until(25, |msg| msg["id"] == json!(2)).await;
    let outcome: Value =
        serde_json::from_str(attached["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(outcome["ok"], true, "{outcome}");
    assert_eq!(
        outcome["page"]["url"], "https://shop.example/cart",
        "attach shows its page as page: {outcome}"
    );
    assert!(
        outcome["data"].get("snapshot").is_none(),
        "not twice: {outcome}"
    );
    m.send(call(3, json!({"action":"close"}), json!({}))).await;
    let asked = m.recv_until(25, |msg| msg["id"] == json!(3)).await;
    assert_eq!(asked["result"]["resultType"], "input_required", "{asked}");
    let state = asked["result"]["requestState"]
        .as_str()
        .unwrap()
        .to_string();
    m.send(call(
        4,
        json!({"action":"close"}),
        json!({"inputResponses":{"confirm":{"action":"cancel"}},"requestState":state}),
    ))
    .await;
    let refused = m.recv_until(25, |msg| msg["id"] == json!(4)).await;
    assert!(
        refused["result"]
            .get("isError")
            .is_none_or(|flag| flag == false),
        "{refused}"
    );
    let outcome: Value =
        serde_json::from_str(refused["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        (outcome["ok"].clone(), outcome["error"]["code"].clone()),
        (json!(false), json!("ELEMENT_NOT_INTERACTABLE")),
        "{outcome}"
    );
    let closed = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(method, p)| method == "browser.tabs.close" && p.get("userConfirmed").is_some())
        .count();
    assert_eq!(closed, 0);
}
