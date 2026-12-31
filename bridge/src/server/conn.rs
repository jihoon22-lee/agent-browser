use super::{
    now_ms,
    operation::OperationGate,
    registry::{ConnId, Registry},
    router,
    timeline::Timeline,
};
use crate::MutexExt;
use crate::auth;
use crate::config::{self, Config};
use crate::rpc::{Envelope, ErrorCode, PROTOCOL_VERSION, Retry, RpcError, parse_envelope};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
        http::StatusCode,
        protocol::WebSocketConfig,
    },
};

const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const EXTENSION_PATH: &str = "/extension";
const MCP_PATH: &str = "/mcp-proxy";
pub const SERVER_NAME: &str = "agent-browser";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Extension,
    Mcp,
}

impl Role {
    fn name(self) -> &'static str {
        match self {
            Role::Extension => "extension",
            Role::Mcp => "mcp",
        }
    }

    /// Methods a connection of this role may call on serve. Anything else is FORBIDDEN_METHOD.
    fn allows(self, method: &str) -> bool {
        match self {
            Role::Extension => {
                matches!(
                    method,
                    "heartbeat"
                        | "status.get"
                        | "confirmation.pending"
                        | "operation.abort"
                        | "operation.pause"
                        | "operation.resume"
                        | "request.begin"
                        | "request.end"
                        | "browser.use"
                        | "profile.list"
                        | "profile.discover"
                        | "profile.save"
                        | "profile.updateMetadata"
                        | "profile.delete"
                        | "runtime.ensure"
                        | "runtime.status"
                        | "runtime.stop"
                        | "doctor.run"
                        | "settings.get"
                        | "settings.set"
                        | "agent.catalog"
                        | "agent.sessions"
                        | "agent.create"
                        | "agent.rename"
                        | "agent.remove"
                        | "agent.select"
                        | "agent.messages"
                        | "agent.send"
                        | "agent.cancel"
                        | "agent.events"
                        | "agent.state"
                        | "agent.reply"
                ) || crate::automation::is_extension_automation_method(method)
            }
            Role::Mcp => matches!(
                method,
                "tool.call" | "tool.cancel" | "status.get" | "pairing.open" | "tools.watch"
            ),
        }
    }
}

/// A short window the installer opens so the extension can receive the existing token. The user
/// types the code the installer shows: Origin can be forged by any local account, the code cannot.
pub struct PairingWindow {
    pub extension_id: String,
    pub until: std::time::Instant,
    pub code: String,
    pub failures: u32,
}
const PAIRING_MAX_FAILURES: u32 = 5;

pub struct ServerState {
    pub runtime: crate::runtime::Manager,
    pub automation: crate::automation::AutomationManager,
    /// Shared with `runtime`, which holds a start until the launched proxy appears here.
    pub mcp_links: std::sync::Arc<crate::runtime::Links>,
    /// Parents of runtime sessions, for tying a sub-session's calls to its conversation's request.
    pub session_parents: super::binding::SessionParents,
    /// Refusals offered to the user for confirmation, by handle.
    pub confirmations: super::confirm::Confirmations,
    pub home: std::path::PathBuf,
    pub cfg: tokio::sync::Mutex<Config>,
    pub registry: Registry,
    pub ops: OperationGate,
    pub timeline: Timeline,
    // Protect selection across attach's asynchronous tab lookup and gate registration.
    // Readers (attach, new, request.begin) may overlap; writers (browser.use) require exclusivity.
    pub selection: tokio::sync::RwLock<()>,
    pub pairing: StdMutex<Option<PairingWindow>>,
    /// The extension that last asked for pairing, so the installer can show it was loaded.
    pub pair_seen: StdMutex<Option<(String, std::time::Instant)>>,
    /// How long a disconnected browser may stay away before its operations and requests are reclaimed.
    pub disconnect_grace: Duration,
    /// Each browser's last report of the tools it would run now, by client id.
    tool_reports: StdMutex<std::collections::HashMap<String, serde_json::Map<String, Value>>>,
    /// The tools MCP clients should not be offered, from the selected browser's report. It keeps the
    /// last known value while that browser is away.
    pub hidden_tools: tokio::sync::watch::Sender<Vec<String>>,
    /// Recently observed external/local MCP client names (`clientInfo.name`).
    pub mcp_clients: StdMutex<Vec<String>>,
}

pub(super) const DISCONNECT_GRACE: Duration = Duration::from_secs(45);

impl ServerState {
    pub fn new(home: std::path::PathBuf, cfg: Config) -> Self {
        let port = cfg.port;
        Self::new_with_port(home, cfg, port)
    }
    pub fn new_with_port(home: std::path::PathBuf, cfg: Config, port: u16) -> Self {
        let registry = Registry::new(cfg.selected_client_id.clone());
        let mcp_links = std::sync::Arc::new(crate::runtime::Links::default());
        Self {
            runtime: crate::runtime::Manager::new(home.clone(), port).with_links(mcp_links.clone()),
            automation: crate::automation::AutomationManager::new(home.clone()),
            mcp_links,
            session_parents: Default::default(),
            confirmations: Default::default(),
            home,
            cfg: tokio::sync::Mutex::new(cfg),
            registry,
            // Panel requests that allow it run side by side; everything else runs alone.
            ops: OperationGate::with_limit(4),
            timeline: Timeline::default(),
            selection: tokio::sync::RwLock::new(()),
            pairing: StdMutex::new(None),
            pair_seen: StdMutex::new(None),
            disconnect_grace: DISCONNECT_GRACE,
            tool_reports: StdMutex::default(),
            hidden_tools: tokio::sync::watch::Sender::new(crate::mcp::tools::default_hidden()),
            mcp_clients: StdMutex::default(),
        }
    }

    pub fn note_mcp_client(&self, raw: &str) {
        let name: String = raw
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(64)
            .collect();
        if name.is_empty() {
            return;
        }
        let mut list = self.mcp_clients.lock_or_recover();
        if let Some(pos) = list.iter().position(|n| n == &name) {
            list.remove(pos);
        }
        list.insert(0, name);
        list.truncate(8);
    }

    /// Keeps a browser's report of the tools it would run now (`{tool: bool}`, known tools only).
    pub fn report_tools(&self, client_id: &str, report: &Value) {
        let Some(report) = report.as_object() else {
            return;
        };
        let known = report
            .iter()
            .filter(|(name, runs)| crate::mcp::tools::find(name).is_some() && runs.is_boolean())
            .map(|(name, runs)| (name.clone(), runs.clone()))
            .collect();
        self.tool_reports
            .lock_or_recover()
            .insert(client_id.to_string(), known);
        self.publish_tools();
    }

    /// Offers MCP clients the tools of the selected browser's last report. Without one, the list stays as it was.
    pub fn publish_tools(&self) {
        let Some(selected) = self.registry.selected_client() else {
            return;
        };
        let Some(hidden) = self
            .tool_reports
            .lock_or_recover()
            .get(&selected)
            .map(crate::mcp::tools::hidden_by)
        else {
            return;
        };
        self.hidden_tools.send_if_modified(|current| {
            if *current == hidden {
                false
            } else {
                *current = hidden;
                true
            }
        });
    }

    /// Payload shared by `status.get` and the `status.changed` event.
    pub fn status(&self) -> Value {
        let bridge_exe = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned());
        let mcp_clients = self.mcp_clients.lock_or_recover().clone();
        json!({
            "operation": self.ops.current(),
            // Every running operation; `operation` stays the oldest for older extensions.
            "operations": self.ops.all(),
            "browsers": self.registry.snapshot(),
            "timeline": self.timeline.entries(),
            "bridgeExecutable": bridge_exe,
            "mcpClients": mcp_clients,
        })
    }

    pub(crate) fn abort_browser(
        &self,
        operation_id: Option<&str>,
    ) -> (Vec<super::operation::AbortedOperation>, bool) {
        let (aborted, cleared_requests) = self.ops.abort_user_with_requests(operation_id);
        self.runtime.agents.cancel_ended(&self.ops);
        // The closed operation's owner receives cancellation, never a later selection.
        for op in &aborted {
            self.registry.notify_for(
                &op.client_id,
                "browser.cancel",
                json!({ "operationId": op.id, "generation": op.generation }),
            );
        }
        (aborted, cleared_requests)
    }

    pub fn broadcast_status(&self) {
        self.registry
            .broadcast(&Envelope::evt("status.changed", self.status()).to_text());
        // A connect, disconnect or new selection may change which browser decides the tool list.
        self.publish_tools();
    }

    /// Writes the registry's current selection to config.json when it changed. On failure the
    /// selection still holds for this run; the reason is returned for the caller to report.
    async fn persist_selection(&self) -> Result<(), String> {
        let mut cfg = self.cfg.lock().await;
        let selected = self.registry.selected_client();
        if cfg.selected_client_id == selected {
            return Ok(());
        }
        let mut updated = cfg.clone();
        updated.selected_client_id = selected;
        match config::save(&self.home, &updated) {
            Ok(()) => {
                *cfg = updated;
                Ok(())
            }
            Err(e) => {
                tracing::error!("cannot save selected browser: {e:#}");
                Err(format!("{e:#}"))
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hello {
    role: String,
    auth_version: u64,
    client_nonce: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    repair: bool,
    #[serde(default)]
    runtime_id: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    browser_name: Option<String>,
}

fn sanitize_browser_name(raw: Option<&str>) -> Option<String> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "chrome" => Some("chrome".into()),
        "edge" => Some("edge".into()),
        "chromium" => Some("chromium".into()),
        _ => None,
    }
}

type Ws = WebSocketStream<TcpStream>;

fn reject(status: StatusCode, reason: &str) -> ErrorResponse {
    let mut resp = ErrorResponse::new(Some(reason.to_string()));
    *resp.status_mut() = status;
    resp
}

fn is_valid_extension_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

/// `chrome-extension://<32 chars a-p>` → the 32-char extension id.
fn extension_id_from_origin(origin: &str) -> Option<String> {
    let id = origin.strip_prefix("chrome-extension://")?;
    is_valid_extension_id(id).then(|| id.to_string())
}

fn raw_id(text: &str) -> String {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default()
}

const WS_SEND_TIMEOUT: Duration = Duration::from_secs(10);

async fn send(ws: &mut Ws, env: &Envelope) -> bool {
    matches!(
        tokio::time::timeout(WS_SEND_TIMEOUT, ws.send(Message::text(env.to_text()))).await,
        Ok(Ok(()))
    )
}

async fn send_err_and_close(ws: &mut Ws, id: &str, code: ErrorCode, message: &str) {
    let _ = send(
        ws,
        &Envelope::err(id, RpcError::new(code, Retry::Never, message)),
    )
    .await;
    let _ = ws.close(None).await;
}

type AcceptedSlot = Arc<StdMutex<Option<(Role, Option<String>)>>>;

pub async fn handle(stream: TcpStream, state: Arc<ServerState>) {
    let slot: AcceptedSlot = Arc::new(StdMutex::new(None));
    let callback = {
        let slot = slot.clone();
        #[allow(clippy::result_large_err)]
        move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
            let origin = req.headers().get("origin").and_then(|v| v.to_str().ok());
            let accepted = match req.uri().path() {
                EXTENSION_PATH => match origin.and_then(extension_id_from_origin) {
                    Some(id) => (Role::Extension, Some(id)),
                    None => return Err(reject(StatusCode::FORBIDDEN, "extension origin required")),
                },
                MCP_PATH => {
                    if origin.is_some() {
                        return Err(reject(
                            StatusCode::FORBIDDEN,
                            "browser origins are not allowed",
                        ));
                    }
                    (Role::Mcp, None)
                }
                _ => return Err(reject(StatusCode::NOT_FOUND, "unknown path")),
            };
            *slot.lock_or_recover() = Some(accepted);
            Ok(resp)
        }
    };
    // A socket that connects and never finishes the upgrade must not hold its task forever.
    // Tighten the WebSocket buffer cap from tungstenite's 64 MiB default while leaving room for
    // authenticated screenshots and 10 MiB base64 uploads; authenticate() enforces 16 KiB pre-auth.
    let ws_cfg = WebSocketConfig::default()
        .max_message_size(Some(24 * 1024 * 1024))
        .max_frame_size(Some(16 * 1024 * 1024));
    let mut ws = match tokio::time::timeout(
        HELLO_TIMEOUT,
        accept_hdr_async_with_config(stream, callback, Some(ws_cfg)),
    )
    .await
    {
        Ok(Ok(ws)) => ws,
        Ok(Err(e)) => {
            tracing::debug!("handshake refused: {e}");
            return;
        }
        Err(_) => {
            tracing::debug!("WebSocket upgrade did not complete in time");
            return;
        }
    };
    let Some((role, extension_id)) = slot.lock_or_recover().take() else {
        return;
    };
    let connection_id = format!("conn-{}", uuid::Uuid::new_v4());
    let Some((hello_id, hello)) = authenticate(&mut ws, role, extension_id, &state).await else {
        return;
    };
    tracing::debug!(role = role.name(), %connection_id, "connection authenticated");
    match role {
        Role::Extension => {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            let browser_name = sanitize_browser_name(hello.browser_name.as_deref());
            let conn = state
                .registry
                .register_with_info(&hello.client_id, tx, browser_name);
            // An unsaved automatic selection is already logged; the browser stays selected for this run.
            let _ = state.persist_selection().await;
            let selected =
                state.registry.selected_client().as_deref() == Some(hello.client_id.as_str());
            if send_hello_ok(
                &mut ws,
                hello_id,
                &connection_id,
                selected,
                &hello.client_id,
            )
            .await
            {
                state.broadcast_status();
                serve_extension(&mut ws, rx, &state, conn).await;
            }
            state.registry.unregister(conn);
            state.broadcast_status();
            // If this browser profile does not reconnect within the grace period, reap any orphaned
            // operations/requests so another profile or restarted worker is not permanently blocked.
            let orphan_state = state.clone();
            let orphan_client = hello.client_id.clone();
            let grace = state.disconnect_grace;
            tokio::spawn(async move {
                tokio::time::sleep(grace).await;
                // A browser that reconnected and dropped again is judged by the timer of that later disconnect.
                if orphan_state
                    .registry
                    .stayed_away_since(&orphan_client, conn)
                {
                    let (aborted, cleared) = orphan_state.ops.abort_client(&orphan_client);
                    orphan_state.runtime.agents.cancel_ended(&orphan_state.ops);
                    if !aborted.is_empty() || cleared {
                        tracing::info!(client_id = %orphan_client, ops = aborted.len(), cleared_requests = cleared, "reaped orphaned browser state after disconnect");
                        orphan_state.broadcast_status();
                    }
                }
            });
        }
        Role::Mcp => {
            let caller = router::Caller {
                runtime_id: hello.runtime_id.clone(),
                cwd: hello.cwd.clone(),
                connection_id: Some(connection_id.clone()),
                ..Default::default()
            };
            if send_hello_ok(&mut ws, hello_id, &connection_id, false, &hello.client_id).await {
                let _linked = hello
                    .runtime_id
                    .as_deref()
                    .map(|instance| state.mcp_links.enter(instance));
                serve_mcp(&mut ws, &state, &caller).await;
                super::abandoned::link_closed(&state, &connection_id);
            }
        }
    }
}

async fn handle_pair_request(
    ws: &mut Ws,
    role: Role,
    extension_id: Option<&str>,
    id: &str,
    params: &Value,
    state: &ServerState,
) {
    let Some(extension_id) = extension_id.filter(|_| role == Role::Extension) else {
        send_err_and_close(
            ws,
            id,
            ErrorCode::AuthRequired,
            "pair.request is only for the extension",
        )
        .await;
        return;
    };
    *state.pair_seen.lock_or_recover() =
        Some((extension_id.to_string(), std::time::Instant::now()));
    // A request without a code only announces that the extension is loaded; it never receives the token.
    let Some(code) = params["code"].as_str() else {
        send_err_and_close(
            ws,
            id,
            ErrorCode::AuthRequired,
            "Enter the pairing code shown by AgentBrowser setup.",
        )
        .await;
        return;
    };
    let granted = {
        let mut guard = state.pairing.lock_or_recover();
        match guard.as_mut() {
            Some(window)
                if window.until > std::time::Instant::now()
                    && window.extension_id == extension_id =>
            {
                if crate::config::tokens_equal(&window.code, code) {
                    *guard = None;
                    Some(true)
                } else {
                    window.failures += 1;
                    if window.failures >= PAIRING_MAX_FAILURES {
                        *guard = None;
                    }
                    Some(false)
                }
            }
            _ => None,
        }
    };
    match granted {
        Some(true) => {}
        Some(false) => {
            send_err_and_close(
                ws,
                id,
                ErrorCode::AuthFailed,
                "The pairing code is incorrect. Check the code shown by AgentBrowser setup.",
            )
            .await;
            return;
        }
        None => {
            send_err_and_close(ws, id, ErrorCode::AuthRequired, "No pairing window is open. Open the [Chrome 연결] step in AgentBrowser setup again, or press [코드 다시 받기] there.").await;
            return;
        }
    }
    let token = state.cfg.lock().await.token.clone();
    let _ = send(ws, &Envelope::ok(id, json!({ "token": token }))).await;
    let _ = ws.close(None).await;
}

fn open_pairing(state: &ServerState, params: &Value) -> Result<Value, RpcError> {
    let extension_id = params["extensionId"]
        .as_str()
        .filter(|id| is_valid_extension_id(id))
        .ok_or_else(|| {
            RpcError::new(
                ErrorCode::InvalidParams,
                Retry::Never,
                "extensionId must be a 32-character Chrome extension id",
            )
        })?;
    let seconds = params["seconds"].as_u64().unwrap_or(120);
    if !(10..=300).contains(&seconds) {
        return Err(RpcError::new(
            ErrorCode::InvalidParams,
            Retry::Never,
            "seconds must be 10-300",
        ));
    }
    // Six digits from the OS CSPRNG; at most PAIRING_MAX_FAILURES guesses per window.
    let [b0, b1, b2, b3, ..] = *uuid::Uuid::new_v4().as_bytes();
    let random = u32::from_le_bytes([b0, b1, b2, b3]);
    let code = format!("{:06}", random % 1_000_000);
    *state.pairing.lock_or_recover() = Some(PairingWindow {
        extension_id: extension_id.into(),
        until: std::time::Instant::now() + Duration::from_secs(seconds),
        code: code.clone(),
        failures: 0,
    });
    Ok(json!({ "open": true, "seconds": seconds, "code": code }))
}

/// Upper bound for pre-authentication WebSocket text frames (`auth.hello`, `auth.prove`, `pair.request`).
const PRE_AUTH_MAX_BYTES: usize = 16 * 1024;

/// Mutual HMAC handshake: server proof first, then client proof. Pair only after both.
async fn authenticate(
    ws: &mut Ws,
    role: Role,
    extension_id: Option<String>,
    state: &ServerState,
) -> Option<(String, Hello)> {
    let first = match tokio::time::timeout(HELLO_TIMEOUT, ws.next()).await {
        Ok(Some(Ok(Message::Text(t)))) => t,
        _ => {
            send_err_and_close(
                ws,
                "",
                ErrorCode::AuthRequired,
                "auth.hello must be the first message",
            )
            .await;
            return None;
        }
    };
    if first.len() > PRE_AUTH_MAX_BYTES {
        send_err_and_close(
            ws,
            "",
            ErrorCode::InvalidParams,
            "pre-authentication message exceeds 16 KiB limit",
        )
        .await;
        return None;
    }
    let (id, params) = match parse_envelope(&first) {
        Ok(Envelope::Req {
            id, method, params, ..
        }) if method == "auth.hello" => (id, params),
        Ok(Envelope::Req {
            id, method, params, ..
        }) if method == "pair.request" => {
            handle_pair_request(ws, role, extension_id.as_deref(), &id, &params, state).await;
            return None;
        }
        Ok(other) => {
            let id = other.id().unwrap_or_default().to_string();
            send_err_and_close(
                ws,
                &id,
                ErrorCode::AuthRequired,
                "auth.hello must be the first message",
            )
            .await;
            return None;
        }
        Err(e) => {
            let _ = send(ws, &Envelope::err(raw_id(&first), e)).await;
            let _ = ws.close(None).await;
            return None;
        }
    };
    if params.get("authVersion").and_then(Value::as_u64) != Some(auth::VERSION)
        || params.get("token").is_some()
    {
        let error = RpcError::new(ErrorCode::AuthFailed, Retry::Never,
            "Mutual authentication v1 is required. Update both the Bridge and extension, then reconnect.")
            .with_details(json!({ "serverName": SERVER_NAME, "authVersion": auth::VERSION }));
        let _ = send(ws, &Envelope::err(&id, error)).await;
        let _ = ws.close(None).await;
        return None;
    }
    let hello: Hello = match serde_json::from_value(params) {
        Ok(h) => h,
        Err(e) => {
            send_err_and_close(
                ws,
                &id,
                ErrorCode::InvalidParams,
                &format!("invalid auth.hello params: {e}"),
            )
            .await;
            return None;
        }
    };
    if hello.auth_version != auth::VERSION
        || hello.role != role.name()
        || !auth::valid_hex(&hello.client_nonce)
        || hello.client_id.is_empty()
        || hello.client_id.len() > 256
    {
        send_err_and_close(
            ws,
            &id,
            ErrorCode::AuthFailed,
            "Invalid authentication role, clientId or nonce",
        )
        .await;
        return None;
    }
    let expected_token = state.cfg.lock().await.token.clone();
    let server_nonce = auth::nonce();
    let server_proof = auth::proof(
        &expected_token,
        &auth::transcript(
            "server",
            &hello.role,
            &hello.client_id,
            &hello.client_nonce,
            &server_nonce,
            hello.repair,
        ),
    );
    if !send(
        ws,
        &Envelope::ok(
            &id,
            json!({
                "authVersion": auth::VERSION, "serverName": SERVER_NAME,
                "serverNonce": server_nonce, "serverProof": server_proof
            }),
        ),
    )
    .await
    {
        return None;
    }
    let text = match tokio::time::timeout(HELLO_TIMEOUT, ws.next()).await {
        Ok(Some(Ok(Message::Text(text)))) => text,
        _ => {
            send_err_and_close(
                ws,
                "",
                ErrorCode::AuthRequired,
                "auth.prove must complete within five seconds",
            )
            .await;
            return None;
        }
    };
    if text.len() > PRE_AUTH_MAX_BYTES {
        send_err_and_close(
            ws,
            "",
            ErrorCode::InvalidParams,
            "pre-authentication message exceeds 16 KiB limit",
        )
        .await;
        return None;
    }
    let (id, params) = match parse_envelope(&text) {
        Ok(Envelope::Req {
            id, method, params, ..
        }) if method == "auth.prove" => (id, params),
        _ => {
            send_err_and_close(
                ws,
                &raw_id(&text),
                ErrorCode::AuthRequired,
                "auth.prove must follow auth.hello",
            )
            .await;
            return None;
        }
    };
    if params.get("authVersion").and_then(Value::as_u64) != Some(auth::VERSION)
        || !auth::verify(
            &expected_token,
            &auth::transcript(
                "client",
                &hello.role,
                &hello.client_id,
                &hello.client_nonce,
                &server_nonce,
                hello.repair,
            ),
            params
                .get("proof")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        )
    {
        send_err_and_close(
            ws,
            &id,
            ErrorCode::AuthFailed,
            "Client authentication proof is invalid; check pairing credentials",
        )
        .await;
        return None;
    }
    if let Some(ext_id) = extension_id {
        let mut cfg = state.cfg.lock().await;
        let allowed = match cfg.paired_extension_id.as_deref() {
            None => true,
            Some(current) => current == ext_id || hello.repair,
        };
        if !allowed {
            drop(cfg);
            send_err_and_close(
                ws,
                &id,
                ErrorCode::NotPaired,
                "This bridge is paired with another extension ID. Re-pair from the extension options page.",
            )
            .await;
            return None;
        }
        if cfg.paired_extension_id.as_deref() != Some(ext_id.as_str()) {
            let mut updated = cfg.clone();
            updated.paired_extension_id = Some(ext_id);
            if let Err(e) = config::save(&state.home, &updated) {
                drop(cfg);
                tracing::error!("cannot save pairing: {e:#}");
                send_err_and_close(ws, &id, ErrorCode::Internal, "cannot save pairing").await;
                return None;
            }
            *cfg = updated;
        }
    }
    Some((id, hello))
}

async fn send_hello_ok(
    ws: &mut Ws,
    id: String,
    connection_id: &str,
    selected: bool,
    client_id: &str,
) -> bool {
    let result = json!({
        "serverName": SERVER_NAME,
        "authVersion": auth::VERSION,
        "serverVersion": env!("CARGO_PKG_VERSION"),
        "bridgeVersion": env!("CARGO_PKG_VERSION"),
        "protocolVersion": PROTOCOL_VERSION,
        "connectionId": connection_id,
        "selected": selected,
        "clientId": client_id,
    });
    send(ws, &Envelope::ok(id, result)).await
}

/// Parses one inbound text frame. `Err(true)` means the connection must be closed.
async fn parse_or_reject(ws: &mut Ws, text: &str) -> Result<Envelope, bool> {
    match parse_envelope(text) {
        Ok(env) => Ok(env),
        Err(e) => {
            let fatal = e.code == ErrorCode::ProtocolVersionUnsupported;
            let _ = send(ws, &Envelope::err(raw_id(text), e)).await;
            if fatal {
                let _ = ws.close(None).await;
            }
            Err(fatal)
        }
    }
}

fn forbidden(id: String, method: &str) -> Envelope {
    Envelope::err(
        id,
        RpcError::new(
            ErrorCode::ForbiddenMethod,
            Retry::Never,
            format!("{method} is not allowed for this connection"),
        ),
    )
}

/// Ends an operation whose creating call was cancelled or could not be answered. Like every
/// other abort, the browser that owns it is told so it stops that operation's work.
pub(super) fn abort_created_operation(state: &ServerState, operation_id: &str) {
    if let Some(op) = state.ops.abort(Some(operation_id)) {
        state.registry.notify_for(
            &op.client_id,
            "browser.cancel",
            json!({ "operationId": op.id, "generation": op.generation }),
        );
    }
    state.broadcast_status();
}

// A selected model's name alone does not establish the model that made a
// coordinate call. Only Pi reports the assistant model and the active call ID.
fn hidden_for(caller: &router::Caller, hidden: &[String]) -> Vec<String> {
    let mut names = hidden.to_vec();
    if caller.runtime_id.as_deref().is_some_and(|id| {
        crate::runtime::agent::managed(id) && !crate::runtime::agent::pi_proxy(id)
    }) && !names.iter().any(|s| s == "browser_pointer")
    {
        names.push("browser_pointer".into());
    }
    names
}

async fn serve_mcp(ws: &mut Ws, state: &ServerState, caller: &router::Caller) {
    use futures_util::{
        future::{AbortHandle, Abortable},
        stream::FuturesUnordered,
    };
    let mut pending = FuturesUnordered::new();
    let mut running = std::collections::HashMap::<String, AbortHandle>::new();
    // A cancellation may cross an attach reply in flight. Track recent created operations per
    // socket so concurrent attaches do not overwrite one another.
    let mut attached: Vec<(String, String)> = Vec::new();
    // The proxy's watching link asks once with `tools.watch` and then hears of every change.
    let mut hidden = state.hidden_tools.subscribe();
    let mut watching = false;
    loop {
        tokio::select! {
            biased;
            frame = ws.next() => {
                let text = match frame {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => continue,
                };
                let env = match parse_or_reject(ws, &text).await {
                    Ok(env) => env, Err(true) => break, Err(false) => continue,
                };
                let Envelope::Req { id, method, params, .. } = env else { continue };
                if method == "tool.cancel" {
                    if let Some(request) = params["requestId"].as_str() {
                        if let Some(handle) = running.get(request) { handle.abort(); }
                        if let Some(pos) = attached.iter().position(|(req_id, _)| req_id == request) {
                            let (_, op) = attached.remove(pos);
                            abort_created_operation(state, &op);
                        }
                    }
                    if !send(ws, &Envelope::ok(id, json!({"cancelled":true}))).await { break; }
                    continue;
                }
                if method == "tools.watch" {
                    watching = true;
                    let reply = Envelope::ok(id, json!({"hidden": hidden_for(caller,&hidden.borrow_and_update())}));
                    if !send(ws, &reply).await { break; }
                    continue;
                }
                if method == "status.get" {
                    let paired = state.cfg.lock().await.paired_extension_id.clone();
                    let seen = state.pair_seen.lock_or_recover().as_ref()
                        .filter(|(_, at)| at.elapsed() < Duration::from_secs(15)).map(|(id, _)| id.clone());
                    let reply = Envelope::ok(id, json!({"pairedExtensionId": paired, "extensionSeen": seen,
                        "browsers": state.registry.snapshot(), "serverVersion": env!("CARGO_PKG_VERSION")}));
                    if !send(ws, &reply).await { break; }
                    continue;
                }
                if method == "pairing.open" {
                    let reply = match open_pairing(state, &params) { Ok(value) => Envelope::ok(id, value), Err(error) => Envelope::err(id, error) };
                    if !send(ws, &reply).await { break; }
                    continue;
                }
                if !Role::Mcp.allows(&method) {
                    if !send(ws, &forbidden(id, &method)).await { break; }
                    continue;
                }
                if running.len() >= 32 || running.contains_key(&id) {
                    if !send(ws, &Envelope::err(id, RpcError::new(ErrorCode::BrowserBusy, Retry::Never, "Too many or duplicate pending requests"))).await { break; }
                    continue;
                }
                let name = params["name"].as_str().unwrap_or_default().to_string();
                let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
                let (abort, registration) = AbortHandle::new_pair();
                running.insert(id.clone(), abort);
                // OpenCode v2 names the calling session on every tool call; other clients send none.
                let session = params["sessionId"].as_str().filter(|id| super::binding::session_id(id)).map(String::from);
                // The proxy says whether its client can ask the user, and carries the user's answer back.
                let elicit = params["elicit"] == true;
                let answer = params["confirmation"]["handle"].as_str().filter(|handle| handle.len() <= 64)
                    .map(|handle| super::confirm::Answer { handle: handle.to_string(), accepted: params["confirmation"]["accepted"] == true });
                if let Some(client_name) = params["clientName"].as_str() {
                    state.note_mcp_client(client_name);
                }
                let caller = router::Caller { session, elicit, answer, ask_panel: true, ..caller.clone() };
                pending.push(async move {
                    let result = Abortable::new(router::call_tool_as(state, &caller, &name, arguments), registration).await;
                    (id, result)
                });
            }
            changed = hidden.changed(), if watching => {
                if changed.is_err() { watching = false; continue; }
                let event = Envelope::evt("tools.changed", json!({"hidden": hidden_for(caller,&hidden.borrow_and_update())}));
                if !send(ws, &event).await { break; }
            }
            Some((id, result)) = pending.next(), if !pending.is_empty() => {
                running.remove(&id);
                let Ok(outcome) = result else { continue }; // Dropping the router sends request-scoped browser.cancel.
                let created = outcome.created_operation;
                let created_op = if created { outcome.operation_id.clone() } else { None };
                if let Some(op) = created_op.as_ref() {
                    attached.push((id.clone(), op.clone()));
                    if attached.len() > 64 { attached.remove(0); }
                }
                let delivered = match serde_json::to_value(outcome) {
                    Ok(value) => send(ws, &Envelope::ok(id.clone(), value)).await,
                    Err(_) => false,
                };
                if !delivered {
                    if let Some(op) = created_op {
                        attached.retain(|(req_id, _)| req_id != &id);
                        abort_created_operation(state, &op);
                    }
                    break;
                }
            }
        }
    }
    // Dropping pending cancels only commands belonging to this socket.
}

const EXTENSION_IDLE_TIMEOUT: Duration = Duration::from_secs(75);

type PendingBeginMap =
    std::collections::HashMap<String, (String, Option<tokio::task::AbortHandle>)>;
struct PendingBegins(Arc<StdMutex<PendingBeginMap>>);
impl PendingBegins {
    fn new() -> Self {
        Self(Arc::new(StdMutex::new(std::collections::HashMap::new())))
    }
    fn reserve(&self, request_id: String, rpc_id: String) {
        if let Some((_, Some(prev))) = self.0.lock_or_recover().insert(request_id, (rpc_id, None)) {
            prev.abort();
        }
    }
    fn attach_handle(&self, request_id: &str, rpc_id: &str, handle: tokio::task::AbortHandle) {
        let mut map = self.0.lock_or_recover();
        if let Some((stored, slot)) = map.get_mut(request_id)
            && stored == rpc_id
        {
            *slot = Some(handle);
        } else {
            handle.abort();
        }
    }
    fn is_current(&self, request_id: &str, rpc_id: &str) -> bool {
        self.0
            .lock_or_recover()
            .get(request_id)
            .is_some_and(|(stored, _)| stored == rpc_id)
    }
    fn finish(&self, request_id: &str, rpc_id: &str) {
        let mut map = self.0.lock_or_recover();
        if map
            .get(request_id)
            .is_some_and(|(stored, _)| stored == rpc_id)
        {
            map.remove(request_id);
        }
    }
    fn cancel_one(&self, request_id: &str) -> Option<String> {
        self.0
            .lock_or_recover()
            .remove(request_id)
            .map(|(rpc_id, handle)| {
                if let Some(handle) = handle {
                    handle.abort();
                }
                rpc_id
            })
    }
    fn cancel_all(&self) -> Vec<String> {
        self.0
            .lock_or_recover()
            .drain()
            .map(|(_, (rpc_id, handle))| {
                if let Some(handle) = handle {
                    handle.abort();
                }
                rpc_id
            })
            .collect()
    }
}
impl Drop for PendingBegins {
    fn drop(&mut self) {
        let _ = self.cancel_all();
    }
}

async fn serve_extension(
    ws: &mut Ws,
    mut outbound: tokio::sync::mpsc::UnboundedReceiver<String>,
    state: &Arc<ServerState>,
    conn: ConnId,
) {
    let (replies, mut pending) = tokio::sync::mpsc::unbounded_channel::<Envelope>();
    let pending_begins = PendingBegins::new();
    let mgmt_slots = Arc::new(tokio::sync::Semaphore::new(16));
    let idle = tokio::time::sleep(EXTENSION_IDLE_TIMEOUT);
    tokio::pin!(idle);
    loop {
        tokio::select! {
            () = &mut idle => {
                tracing::warn!(conn, "closing idle extension connection after missing heartbeats");
                let _ = ws.close(None).await;
                break;
            }
            Some(reply) = pending.recv() => { if !send(ws,&reply).await { break; } }
            out = outbound.recv() => {
                let Some(text) = out else { break };
                if !matches!(tokio::time::timeout(WS_SEND_TIMEOUT, ws.send(Message::text(text))).await, Ok(Ok(()))) { break; }
            }
            frame = ws.next() => {
                idle.as_mut().reset(tokio::time::Instant::now() + EXTENSION_IDLE_TIMEOUT);
                let text = match frame {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => continue,
                };
                let env = match parse_envelope(&text) {
                    Ok(env) => env,
                    Err(error) => {
                        // A reply that cannot be read still names its command: fail it now, not at its timeout.
                        if let Some(id) = crate::rpc::response_id_of_unreadable(&text) {
                            state.registry.fail_unreadable_response(conn, &id, &error.message);
                        }
                        let fatal = error.code == ErrorCode::ProtocolVersionUnsupported;
                        let _ = send(ws, &Envelope::err(raw_id(&text), error)).await;
                        if fatal {
                            let _ = ws.close(None).await;
                            break;
                        }
                        continue;
                    }
                };
                match env {
                    Envelope::Res { .. } => state.registry.handle_response(conn, env),
                    Envelope::Req { id, method, params, .. } => {
                        let auth_client = state.registry.client_id_of(conn);
                        if Role::Extension.allows(&method)
                            && (method.starts_with("agent.")
                                || method.starts_with("profile.")
                                || method.starts_with("runtime.")
                                || method.starts_with("settings.")
                                || method == "doctor.run"
                                || crate::automation::is_extension_automation_method(&method))
                        {
                            let Ok(permit) = mgmt_slots.clone().try_acquire_owned() else {
                                let reply = Envelope::err(id, RpcError::new(ErrorCode::BrowserBusy, Retry::Safe, "Too many concurrent management requests."));
                                if !send(ws, &reply).await { break; }
                                continue;
                            };
                            let state = state.clone(); let replies = replies.clone();
                            tokio::spawn(async move { let _permit = permit; let reply = extension_request(&state,id,&method,&params,auth_client.as_deref()).await; let _ = replies.send(reply); });
                            continue;
                        }
                        if method == "request.begin" && super::abandoned::has_idle_candidates(state, None) {
                            let Ok(permit) = mgmt_slots.clone().try_acquire_owned() else {
                                let reply = Envelope::err(id, RpcError::new(ErrorCode::BrowserBusy, Retry::Safe, "Too many concurrent panel requests."));
                                if !send(ws, &reply).await { break; }
                                continue;
                            };
                            let state = state.clone();
                            let replies = replies.clone();
                            let begins = PendingBegins(pending_begins.0.clone());
                            let req_key = params["requestId"].as_str().map(str::to_string);
                            let rpc_id = id.clone();
                            if let Some(ref key) = req_key {
                                pending_begins.reserve(key.clone(), rpc_id.clone());
                            }
                            let task_key = req_key.clone();
                            let task_rpc = rpc_id.clone();
                            let handle = tokio::spawn(async move {
                                let _permit = permit;
                                super::abandoned::release_idle(&state, None).await;
                                if let Some(ref key) = task_key
                                    && !begins.is_current(key, &task_rpc)
                                {
                                    return;
                                }
                                if state.registry.client_id_of(conn).is_none() {
                                    if let Some(ref key) = task_key {
                                        begins.finish(key, &task_rpc);
                                    }
                                    return;
                                }
                                let reply = extension_request(&state, id, &method, &params, auth_client.as_deref()).await;
                                let _ = replies.send(reply);
                                if let Some(ref key) = task_key {
                                    begins.finish(key, &task_rpc);
                                }
                            });
                            if let Some(ref key) = req_key {
                                pending_begins.attach_handle(key, &rpc_id, handle.abort_handle());
                            }
                            continue;
                        }
                        if method == "request.end"
                            && let Some(req_id) = params["requestId"].as_str()
                            && let Some(begin_rpc_id) = pending_begins.cancel_one(req_id)
                        {
                            let _ = replies.send(Envelope::err(begin_rpc_id, RpcError::new(ErrorCode::Cancelled, Retry::Never, "This panel request ended before it started.")));
                        }
                        if method == "operation.abort" {
                            for begin_rpc_id in pending_begins.cancel_all() {
                                let _ = replies.send(Envelope::err(begin_rpc_id, RpcError::new(ErrorCode::Cancelled, Retry::Never, "This panel request was stopped before it started.")));
                            }
                        }
                        let reply = if Role::Extension.allows(&method) {
                            extension_request(state, id, &method, &params, auth_client.as_deref()).await
                        } else {
                            forbidden(id, &method)
                        };
                        if !send(ws, &reply).await { break; }
                    }
                    Envelope::Evt { event, data, .. } => {
                        if event == "tab.closed"
                            && let (Some(client), Some(tab_id)) = (
                                state.registry.selected_connection_client(conn),
                                data.get("tabId").and_then(Value::as_i64),
                            )
                            && state.ops.remove_tab_for_client(&client, tab_id)
                        {
                            state.broadcast_status();
                        }
                        // Which setting-gated tools this browser would run now; the selected one decides the MCP list.
                        if event == "browser.tools" && let Some(client) = state.registry.client_id_of(conn) {
                            state.report_tools(&client, &data["tools"]);
                        }
                        // Chrome swapped the tab for a new id, as when it unloads a tab to save memory.
                        if event == "tab.replaced"
                            && let (Some(client), Some(removed), Some(added)) = (
                                state.registry.selected_connection_client(conn),
                                data.get("removedTabId").and_then(Value::as_i64),
                                data.get("addedTabId").and_then(Value::as_i64),
                            )
                            && state.ops.replace_tab_for_client(&client, removed, added)
                        {
                            state.broadcast_status();
                        }
                    }
                }
            }
        }
    }
}

async fn extension_request(
    state: &ServerState,
    id: String,
    method: &str,
    params: &Value,
    authenticated_client: Option<&str>,
) -> Envelope {
    if method.starts_with("agent.") && Role::Extension.allows(method) {
        let Some(agent) = params["profileId"]
            .as_str()
            .and_then(|p| state.runtime.agents.get(p))
        else {
            return Envelope::err(
                id,
                crate::runtime::profile::invalid("The harness profile is offline"),
            );
        };
        let Some(client) = authenticated_client else {
            return forbidden(id, method);
        };
        return match agent.request(method, params, client, &state.ops).await {
            Ok(v) => Envelope::ok(id, v),
            Err(e) => Envelope::err(id, e),
        };
    }
    if crate::automation::is_extension_automation_method(method) && Role::Extension.allows(method) {
        return match crate::automation::handle_rpc(state, method, params, authenticated_client)
            .await
        {
            Ok(v) => Envelope::ok(id, v),
            Err(e) => Envelope::err(id, e),
        };
    }
    if method.starts_with("profile.")
        || method.starts_with("runtime.")
        || method.starts_with("settings.")
        || method == "doctor.run"
    {
        let result = management_request(state, method, params).await;
        return match result {
            Ok(value) => Envelope::ok(id, value),
            Err(error) => Envelope::err(id, error),
        };
    }
    match method {
        "heartbeat" => Envelope::ok(id, json!({ "at": now_ms() })),
        "status.get" => Envelope::ok(id, state.status()),
        "confirmation.pending" => match authenticated_client {
            Some(client) => Envelope::ok(id, state.confirmations.pending_for(&state.ops, client)),
            None => forbidden(id, method),
        },
        "request.begin" | "request.end" => {
            // Selection validation and reservation must be atomic with browser.use.
            // Never wait on this socket: attach may need its tabs.get response.
            // End remains independent so Stop can invalidate an in-flight attach.
            // Idle outside-panel operations are released off the socket loop before calling here.
            let _selection = if method == "request.begin" {
                match state.selection.try_read() {
                    Ok(lock) => Some(lock),
                    Err(_) => {
                        return Envelope::err(
                            id,
                            RpcError::new(
                                ErrorCode::BrowserBusy,
                                Retry::Never,
                                "Browser selection is in progress.",
                            ),
                        );
                    }
                }
            } else {
                None
            };
            let Some(request) = params["requestId"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 128)
            else {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::InvalidParams,
                        Retry::Never,
                        "requestId is required",
                    ),
                );
            };
            let Some(auth_client) = authenticated_client.filter(|s| !s.is_empty()) else {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::ForbiddenMethod,
                        Retry::Never,
                        "Authenticated browser clientId is missing.",
                    ),
                );
            };
            if let Some(claimed) = params
                .get("clientId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                && claimed != auth_client
            {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::ForbiddenMethod,
                        Retry::Never,
                        "clientId does not match the authenticated browser connection.",
                    ),
                );
            }
            if method != "request.end"
                && Some(auth_client) != state.registry.selected_client().as_deref()
            {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::BrowserBusy,
                        Retry::Never,
                        "This request's browser is not selected.",
                    ),
                );
            }
            let client = auth_client;
            let scope = match (
                params["profileId"].as_str(),
                params["sessionId"].as_str(),
                params["directory"].as_str(),
            ) {
                (Some(p), Some(s), Some(d))
                    if !p.is_empty()
                        && p.len() <= 128
                        && !s.is_empty()
                        && s.len() <= 128
                        && !d.is_empty()
                        && d.len() <= 4096 =>
                {
                    Some(super::operation::RequestScope {
                        profile: p.into(),
                        session: s.into(),
                        directory: d.into(),
                    })
                }
                _ => None,
            };
            let result = if method == "request.begin" {
                state
                    .ops
                    .begin_request_with(
                        request,
                        client,
                        params["tabId"].as_i64().filter(|n| *n > 0),
                        scope,
                        params["concurrent"] == true,
                    )
                    .map(|_| None)
            } else if params["abort"] == true {
                state.ops.cancel_request(request, client)
            } else {
                state.ops.end_request(request, client)
            };
            match result {
                Ok(operation) => {
                    if method == "request.end" && params["abort"] == true {
                        state.runtime.agents.cancel_ended(&state.ops);
                    }
                    if let Some(op) = operation {
                        state.registry.notify_for(
                            &op.client_id,
                            "browser.cancel",
                            json!({"operationId":op.id,"generation":op.generation}),
                        );
                    }
                    state.broadcast_status();
                    Envelope::ok(id, json!({"requestId":request}))
                }
                Err(error) => Envelope::err(id, error),
            }
        }
        "operation.pause" | "operation.resume" => {
            let Some(operation_id) = params["operationId"].as_str() else {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::InvalidParams,
                        Retry::Never,
                        "operationId and clientId are required",
                    ),
                );
            };
            let Some(auth_client) = authenticated_client.filter(|s| !s.is_empty()) else {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::ForbiddenMethod,
                        Retry::Never,
                        "Authenticated browser clientId is missing.",
                    ),
                );
            };
            let Some(claimed) = params
                .get("clientId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::InvalidParams,
                        Retry::Never,
                        "operationId and clientId are required",
                    ),
                );
            };
            if claimed != auth_client {
                return Envelope::err(
                    id,
                    RpcError::new(
                        ErrorCode::ForbiddenMethod,
                        Retry::Never,
                        "clientId does not match the authenticated browser connection.",
                    ),
                );
            }
            let result = if method == "operation.pause" {
                state.ops.pause(operation_id, auth_client)
            } else {
                state.ops.resume(operation_id, auth_client)
            };
            match result {
                Ok(op) => {
                    state.broadcast_status();
                    Envelope::ok(id, json!(op))
                }
                Err(error) => Envelope::err(id, error),
            }
        }
        "operation.abort" => {
            let operation_id = params.get("operationId").and_then(Value::as_str);
            let (aborted, cleared_requests) = state.abort_browser(operation_id);
            match aborted.first() {
                Some(op) => {
                    state.broadcast_status();
                    Envelope::ok(id, json!({ "aborted": true, "operationId": op.id }))
                }
                None if cleared_requests => {
                    state.broadcast_status();
                    Envelope::ok(id, json!({ "aborted": true, "operationId": Value::Null }))
                }
                None => Envelope::ok(id, json!({ "aborted": false, "operationId": Value::Null })),
            }
        }
        "browser.use" => match params
            .get("clientId")
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty())
        {
            Some(client_id) => {
                // Waiting here could block this socket from delivering attach's tabs.get response.
                let Ok(_selection) = state.selection.try_write() else {
                    return Envelope::err(
                        id,
                        RpcError::new(
                            ErrorCode::BrowserBusy,
                            Retry::Never,
                            "A browser operation is being attached. Wait for it to finish before selecting a browser.",
                        ),
                    );
                };
                if let Err(error) = state
                    .ops
                    .select_browser(client_id, || state.registry.use_browser(client_id))
                {
                    return Envelope::err(id, error);
                }
                let persisted = state.persist_selection().await;
                state.broadcast_status();
                // The selection holds for this run either way; an unsaved one is lost at the next start.
                Envelope::ok(
                    id,
                    match persisted {
                        Ok(()) => json!({ "selected": client_id, "persisted": true }),
                        Err(reason) => {
                            json!({ "selected": client_id, "persisted": false, "persistError": reason })
                        }
                    },
                )
            }
            None => Envelope::err(
                id,
                RpcError::new(
                    ErrorCode::InvalidParams,
                    Retry::Never,
                    "clientId is required",
                ),
            ),
        },
        _ => forbidden(id, method),
    }
}

async fn management_request(
    state: &ServerState,
    method: &str,
    params: &Value,
) -> Result<Value, RpcError> {
    let profile_id = || {
        params
            .get("profileId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| crate::runtime::profile::invalid("profileId is required"))
    };
    match method {
        // Settings of the runtimes this Bridge starts (Code Mode); they apply from the next start.
        "settings.get" => state.runtime.settings(),
        "settings.set" => state.runtime.save_settings(params),
        "profile.list" => state.runtime.list(),
        "profile.updateMetadata" => state.runtime.update_metadata(params),
        "profile.discover" => crate::runtime::discovery::discover(params).await,
        "profile.save" => {
            let profile =
                serde_json::from_value(params.get("profile").cloned().unwrap_or(Value::Null))
                    .map_err(|_| crate::runtime::profile::invalid("Invalid profile object"))?;
            state.runtime.save(
                profile,
                params
                    .get("makeDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            )
        }
        "profile.delete" => state.runtime.delete(profile_id()?).await,
        "runtime.ensure" => {
            let extension = state
                .cfg
                .lock()
                .await
                .paired_extension_id
                .clone()
                .ok_or_else(|| {
                    crate::runtime::profile::invalid(
                        "Pair a Chrome extension before starting OpenCode",
                    )
                })?;
            state
                .runtime
                .ensure(profile_id()?, &format!("chrome-extension://{extension}"))
                .await
        }
        "runtime.status" => {
            if params["includeConnection"] == true {
                state.runtime.connection_status(profile_id()?).await
            } else {
                state.runtime.status(profile_id()?).await
            }
        }
        "runtime.stop" => state.runtime.stop(profile_id()?).await,
        "doctor.run" => {
            let mut report = state
                .runtime
                .doctor(params.get("profileId").and_then(Value::as_str))
                .await?;
            let browsers = state.registry.snapshot();
            let selected = browsers
                .iter()
                .any(|browser| browser.selected && browser.connected);
            if let Some(check) = report["checks"]
                .as_array_mut()
                .and_then(|checks| checks.iter_mut().find(|check| check["id"] == "extension"))
            {
                *check = json!({"id":"extension","status":if selected {"ok"} else {"warning"},"message":if selected {"Selected Chrome profile is authenticated and connected"} else {"Select an authenticated, connected Chrome profile"},"browsers":browsers});
            }
            Ok(report)
        }
        _ => Err(crate::runtime::profile::invalid(
            "Unknown management method",
        )),
    }
}

#[cfg(test)]
#[path = "conn_tests.rs"]
mod tests;
