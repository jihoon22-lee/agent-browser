//! The `mcp` side of the bridge: a lazily connected, auto-starting client of `serve`.
use super::tools;
use crate::MutexExt;
use crate::rpc::{Envelope, ErrorCode, Retry, RpcError, parse_envelope};
use crate::server::registry::CommandClass;
use crate::{auth, config};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::net::TcpStream;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, tungstenite::Message};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

const START_WAIT: Duration = Duration::from_secs(10);
const RETRY_EVERY: Duration = Duration::from_millis(200);
const START_COOLDOWN: Duration = Duration::from_secs(30);
/// Must exceed the longest reply serve can take: handoff wait (45s) + longest tool wait (48s)
/// + follow-up snapshot/tab-list read (8s). Asserted in `server::router` tests.
pub(crate) const REPLY_WAIT: Duration = Duration::from_secs(105);

/// Returns true when an agent-browser serve answers on `port`.
///
/// The probe never sends the pairing token: whatever program owns the port could be
/// something else entirely. It only reads serverName from a challenge. This identifies
/// the service for diagnostics; it is not authentication and does not grant trust.
pub async fn probe(port: u16) -> bool {
    let Ok(Ok((mut ws, _))) = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/mcp-proxy")),
    )
    .await
    else {
        return false;
    };
    let hello = crate::rpc::Envelope::req(
        "auth.hello",
        serde_json::json!({"authVersion":auth::VERSION,"role":"mcp","clientNonce":auth::nonce(),"clientId":"probe","repair":false,"clientVersion":env!("CARGO_PKG_VERSION")}),
    );
    if ws
        .send(tokio_tungstenite::tungstenite::Message::text(
            hello.to_text(),
        ))
        .await
        .is_err()
    {
        return false;
    }
    matches!(
        tokio::time::timeout(std::time::Duration::from_secs(2), ws.next()).await,
        Ok(Some(Ok(tokio_tungstenite::tungstenite::Message::Text(t)))) if t.contains("\"serverName\":\"agent-browser\"")
    )
}

/// Authenticate an existing Bridge for diagnostics, without starting a process.
pub async fn probe_authenticated(home: &Path, port: u16) -> bool {
    let Ok(cfg) = config::load_or_init(home) else {
        return false;
    };
    ServeClient::ephemeral(home, port, cfg.token)
        .open()
        .await
        .is_ok()
}

/// One authenticated request to a running serve for local tools such as the installer. Never starts serve.
pub async fn admin_request(
    home: &Path,
    port: u16,
    method: &str,
    params: Value,
) -> anyhow::Result<Value> {
    let cfg = config::load_or_init(home)?;
    let client = ServeClient::ephemeral(home, port, cfg.token);
    let mut ws = client
        .open()
        .await
        .map_err(|error| anyhow::anyhow!("No authenticated Bridge at 127.0.0.1:{port}: {error}"))?;
    auth_exchange(&mut ws, &Envelope::req(method, params))
        .await
        .map_err(|error| anyhow::anyhow!(error))
}

async fn auth_exchange(ws: &mut Ws, request: &Envelope) -> Result<Value, String> {
    tokio::time::timeout(Duration::from_secs(5), async {
        ws.send(Message::text(request.to_text()))
            .await
            .map_err(|_| "authentication send failed".to_string())?;
        match ws.next().await {
            Some(Ok(Message::Text(text))) => match parse_envelope(&text) {
                Ok(Envelope::Res {
                    id,
                    ok: true,
                    result: Some(result),
                    ..
                }) if Some(id.as_str()) == request.id() => Ok(result),
                Ok(Envelope::Res {
                    error: Some(error), ..
                }) => Err(format!("{:?}: {}", error.code, error.message)),
                _ => Err("invalid authentication response".to_string()),
            },
            _ => Err("connection closed during authentication".to_string()),
        }
    })
    .await
    .map_err(|_| "authentication timed out".to_string())?
}

/// A managed runtime lists here, comma-separated, the environment keys its profile added on
/// top of the Bridge's own environment. OpenCode hands them to this proxy with everything
/// else, and a serve started from the proxy would keep them for its whole life and pass them
/// to every runtime it launches later, of any profile. The runtime sets this variable in the
/// MCP environment of its overlay; `serve_environment` reads it and drops the listed keys.
pub(crate) const PROFILE_ENV_KEYS: &str = "AGENT_BROWSER_PROFILE_ENV_KEYS";
/// What a managed runtime injects into its OpenCode process, and so into this proxy.
const RUNTIME_ENV: [&str; 6] = [
    "OPENCODE_SERVER_PASSWORD",
    "OPENCODE_SERVER_USERNAME",
    "OPENCODE_CONFIG_CONTENT",
    "AGENT_BROWSER_RUNTIME_ID",
    PROFILE_ENV_KEYS,
    super::CODE_MODE_ENV,
];
/// The overlay sets these for the proxy itself; they locate the Bridge and are never dropped.
const SERVE_ENV: [&str; 2] = ["AGENT_BROWSER_HOME", "AGENT_BROWSER_PORT"];

/// The environment for a serve started from this proxy: the proxy's own, without what the
/// launching runtime injected. Windows compares variable names without case.
pub(crate) fn serve_environment(
    vars: impl Iterator<Item = (std::ffi::OsString, std::ffi::OsString)>,
    ignore_case: bool,
) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    let vars: Vec<_> = vars.collect();
    let same = |a: &str, b: &str| {
        if ignore_case {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };
    let listed: Vec<String> = vars
        .iter()
        .find(|(key, _)| key.to_str().is_some_and(|key| same(key, PROFILE_ENV_KEYS)))
        .and_then(|(_, value)| value.to_str())
        .map(|value| {
            value
                .split(',')
                .filter(|key| !key.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    vars.into_iter()
        .filter(|(key, _)| {
            let Some(key) = key.to_str() else { return true };
            SERVE_ENV.iter().any(|kept| same(key, kept))
                || !(RUNTIME_ENV.iter().any(|dropped| same(key, dropped))
                    || listed.iter().any(|dropped| same(key, dropped)))
        })
        .collect()
}

/// Starts `exe serve --port <port>` so that it keeps running after this process exits.
/// It runs in the Bridge home, not in the caller's (project) directory, and without the
/// variables a managed runtime injected into the caller.
pub fn spawn_detached_serve(exe: &Path, port: u16, home: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        spawn_windows_without_handles(exe, port, home)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = std::process::Command::new(exe);
        cmd.arg("serve")
            .arg("--port")
            .arg(port.to_string())
            .env_clear()
            .envs(serve_environment(std::env::vars_os(), false))
            .current_dir(home)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .process_group(0);
        cmd.spawn().map(|child| {
            tracing::info!(
                serve_spawn = true,
                launch_method = "unix-process-group",
                pid = child.id(),
                "detached bridge started"
            )
        })
    }
}

/// Stable std::process::Command inherits every inheritable Windows handle, including WSL
/// interop channels unrelated to stdio (rust-lang/rust#161158). A detached serve needs none:
/// it logs to its own file and communicates over WebSocket. Explicitly inherit zero handles
/// so closing MCP stdin also lets the WSL parent observe process exit while serve survives.
#[cfg(windows)]
fn spawn_windows_without_handles(exe: &Path, port: u16, home: &Path) -> std::io::Result<()> {
    use std::{io, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
            CREATE_UNICODE_ENVIRONMENT, CreateProcessW, PROCESS_INFORMATION, STARTUPINFOW,
        },
    };

    let mut application: Vec<u16> = exe.as_os_str().encode_wide().collect();
    if !exe.is_absolute()
        || application
            .iter()
            .any(|unit| *unit == 0 || *unit == u16::from(b'"'))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "detached serve requires an absolute executable path without NUL or quotes",
        ));
    }
    // The executable is an explicit lpApplicationName, never searched or interpreted by a shell.
    // It ends in a filename, so wrapping argv[0] in quotes preserves spaces and Unicode exactly.
    let mut command_line = vec![u16::from(b'"')];
    command_line.extend_from_slice(&application);
    command_line.extend(format!("\" serve --port {port}").encode_utf16());
    command_line.push(0);
    application.push(0);
    let directory: Vec<u16> = home.as_os_str().encode_wide().chain([0]).collect();
    if directory.iter().filter(|unit| **unit == 0).count() != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "detached serve requires a Bridge home without NUL",
        ));
    }
    // A Unicode block of NAME=value entries, each NUL terminated, sorted by name without case.
    let mut sorted = std::collections::BTreeMap::new();
    for (key, value) in serve_environment(std::env::vars_os(), true) {
        sorted.insert(key.to_string_lossy().to_ascii_uppercase(), (key, value));
    }
    let mut environment = Vec::<u16>::new();
    for (key, value) in sorted.values() {
        environment.extend(key.encode_wide());
        environment.push(u16::from(b'='));
        environment.extend(value.encode_wide());
        environment.push(0);
    }
    if environment.is_empty() {
        environment.push(0);
    }
    environment.push(0);
    // Do not combine DETACHED_PROCESS with CREATE_NO_WINDOW: Windows ignores
    // the latter, allowing launcher descendants to create visible consoles.
    let base = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
    for (extra, method) in [
        (CREATE_BREAKAWAY_FROM_JOB, "windows-breakaway"),
        (0, "windows-detached-fallback"),
    ] {
        let mut command = command_line.clone();
        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut process = PROCESS_INFORMATION::default();
        // SAFETY: UTF-16 buffers are NUL terminated and live for the call; command is writable.
        // The environment block ends with an empty entry and CREATE_UNICODE_ENVIRONMENT is set.
        // Null security pointers select documented defaults. No stdio handles or
        // STARTF_USESTDHANDLES are supplied, and bInheritHandles is FALSE.
        let created = unsafe {
            CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                0,
                base | extra,
                environment.as_ptr().cast(),
                directory.as_ptr(),
                &startup,
                &mut process,
            )
        };
        if created != 0 {
            // SAFETY: successful CreateProcessW returned these owned kernel handles. Closing
            // our references does not stop the detached child; its PID is retained only for logs.
            unsafe {
                CloseHandle(process.hThread);
                CloseHandle(process.hProcess);
            }
            tracing::info!(
                serve_spawn = true,
                launch_method = method,
                pid = process.dwProcessId,
                "detached bridge started"
            );
            return Ok(());
        }
        if extra == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    unreachable!("the final spawn attempt always returns")
}

/// Extra connections to serve, so one panel request's slow call does not hold up another's.
/// A request keeps one lane for all its calls: the Bridge pins visual input to the connection
/// that created the operation, and calls of one operation stay in the order they were sent.
pub(crate) struct Lanes {
    extra: Vec<tokio::sync::Mutex<Option<Ws>>>,
    routes: std::sync::Mutex<Routes>,
}
#[derive(Default)]
struct Routes {
    next: usize,
    requests: Vec<(String, usize)>,
    operations: Vec<(String, usize)>,
    sessions: Vec<(String, usize)>,
    inflight: [usize; LANES],
}
const LANES: usize = 4;
const REMEMBERED: usize = 64;

impl Default for Lanes {
    fn default() -> Self {
        Self {
            extra: (0..LANES).map(|_| tokio::sync::Mutex::new(None)).collect(),
            routes: Default::default(),
        }
    }
}

impl Lanes {
    /// 0 is the shared connection: calls outside a panel request, and operations this proxy did not create.
    /// A client that names its session gets one lane per conversation, so conversations do not wait
    /// behind one another and a conversation's id-less calls stay on the lane of its operation.
    fn lane_for(&self, args: &Value, session: Option<&str>) -> usize {
        let mut routes = self.routes.lock_or_recover();
        let lane = Self::pick(&mut routes, args, session);
        if lane > 0
            && let Some(session) = session
        {
            Self::remember(&mut routes.sessions, session, lane);
        }
        lane
    }
    fn pick(routes: &mut Routes, args: &Value, session: Option<&str>) -> usize {
        if let Some(op) = args.get("operationId").and_then(Value::as_str) {
            return routes
                .operations
                .iter()
                .find(|(id, _)| id == op)
                .map_or(0, |(_, lane)| *lane);
        }
        if let Some(request) = args.get("requestId").and_then(Value::as_str) {
            if let Some((_, lane)) = routes.requests.iter().find(|(id, _)| id == request) {
                return *lane;
            }
            let lane = Self::free_lane(routes);
            Self::remember(&mut routes.requests, request, lane);
            return lane;
        }
        if let Some(session) = session {
            if let Some((_, lane)) = routes.sessions.iter().find(|(id, _)| id == session) {
                return *lane;
            }
            return Self::free_lane(routes);
        }
        // When calls are not concurrently in flight on multiple lanes, an id-less call (such as
        // auto-bound browser_pointer after an explicit requestId attach or implicit screenshot attach)
        // stays on the most recently bound operation's lane so input_connection matches even if
        // earlier panel turns ended via request.end without an explicit MCP release.
        let active_lanes = routes.inflight.iter().filter(|&&count| count > 0).count();
        if active_lanes <= 1
            && let Some((_, lane)) = routes.operations.last()
        {
            return *lane;
        }
        0
    }
    /// The lane with the fewest calls waiting, so a new request or conversation does not queue behind a slow one.
    fn free_lane(routes: &mut Routes) -> usize {
        let start = routes.next % LANES;
        routes.next += 1;
        1 + (0..LANES)
            .map(|step| (start + step) % LANES)
            .min_by_key(|index| routes.inflight[*index])
            .unwrap_or(start)
    }
    /// Counts a call on its lane until the returned guard drops.
    fn enter(&self, lane: usize) -> Flight<'_> {
        if lane > 0 {
            self.routes.lock_or_recover().inflight[lane - 1] += 1;
        }
        Flight { lanes: self, lane }
    }
    /// An id-less call came back naming `operation`. If the operation already has a lane it keeps it,
    /// and the calling session's later calls go there too; otherwise it takes the lane of this call.
    fn settle(&self, operation: &str, lane: usize, session: Option<&str>) {
        let mut routes = self.routes.lock_or_recover();
        match routes
            .operations
            .iter()
            .find(|(id, _)| id == operation)
            .map(|(_, owner)| *owner)
        {
            Some(owner) => {
                if let Some(session) = session {
                    Self::remember(&mut routes.sessions, session, owner);
                }
            }
            None if lane > 0 => Self::remember(&mut routes.operations, operation, lane),
            None => {}
        }
    }
    /// A call that named `given` came back as `operation`: the Bridge read the caller's name for it.
    /// The name and the calling conversation follow the operation's lane, so visual input reaches
    /// the link the operation is pinned to. A lane-0 operation gets no route (see `pick`).
    fn named(&self, given: &str, operation: &str, lane: usize, session: Option<&str>) {
        let mut routes = self.routes.lock_or_recover();
        let owner = match routes
            .operations
            .iter()
            .find(|(id, _)| id == operation)
            .map(|(_, owner)| *owner)
        {
            Some(owner) => owner,
            None => {
                if lane > 0 {
                    Self::remember(&mut routes.operations, operation, lane);
                }
                lane
            }
        };
        if owner > 0 {
            Self::remember(&mut routes.operations, given, owner);
        }
        if let Some(session) = session {
            Self::remember(&mut routes.sessions, session, owner);
        }
    }
    fn unbind_operation(&self, operation: &str) {
        self.routes
            .lock_or_recover()
            .operations
            .retain(|(id, _)| id != operation);
    }
    fn remember(list: &mut Vec<(String, usize)>, id: &str, lane: usize) {
        list.retain(|(known, _)| known != id);
        list.push((id.to_string(), lane));
        if list.len() > REMEMBERED {
            list.remove(0);
        }
    }
}

struct Flight<'a> {
    lanes: &'a Lanes,
    lane: usize,
}
impl Drop for Flight<'_> {
    fn drop(&mut self) {
        if self.lane > 0 {
            let mut routes = self.lanes.routes.lock_or_recover();
            routes.inflight[self.lane - 1] = routes.inflight[self.lane - 1].saturating_sub(1);
        }
    }
}

/// What the MCP client said about a call besides its arguments.
#[derive(Debug, Default, Clone)]
pub struct CallMeta {
    /// The OpenCode session that made the call, if the client named one.
    pub session: Option<String>,
    /// The client can ask its user to confirm a refused action.
    pub elicit: bool,
    /// The user's answer to an earlier offer: `{handle, accepted}`.
    pub confirmation: Option<Value>,
}

pub struct ServeClient {
    port: u16,
    exe: PathBuf,
    home: PathBuf,
    token: std::sync::Mutex<String>,
    conn: tokio::sync::Mutex<Option<Ws>>,
    spawn_lock: tokio::sync::Mutex<()>,
    last_error: std::sync::Mutex<Option<String>>,
    /// When the last full start attempt gave up; calls inside `START_COOLDOWN` only try to connect once.
    start_failed_at: std::sync::Mutex<Option<tokio::time::Instant>>,
    lanes: Lanes,
}

impl ServeClient {
    fn ephemeral(home: &Path, port: u16, token: String) -> Self {
        Self {
            port,
            exe: PathBuf::new(),
            home: home.to_path_buf(),
            token: std::sync::Mutex::new(token),
            conn: tokio::sync::Mutex::new(None),
            spawn_lock: tokio::sync::Mutex::new(()),
            last_error: std::sync::Mutex::new(None),
            start_failed_at: std::sync::Mutex::new(None),
            lanes: Lanes::default(),
        }
    }
    fn lane(&self, index: usize) -> &tokio::sync::Mutex<Option<Ws>> {
        if index == 0 {
            &self.conn
        } else {
            &self.lanes.extra[index - 1]
        }
    }
    pub async fn connected(&self) -> bool {
        self.conn.lock().await.is_some()
    }
    /// Reads the pairing token only; the link to serve opens on the first call or in `warm_up`.
    pub fn new(home: &Path, port: u16, exe: &Path) -> anyhow::Result<ServeClient> {
        let cfg = config::load_or_init(home)?;
        Ok(ServeClient {
            exe: exe.to_path_buf(),
            ..Self::ephemeral(home, port, cfg.token)
        })
    }
    /// Opens the shared link ahead of the first tool call, starting serve when nothing answers.
    /// A failure is kept for the next call to report.
    pub async fn warm_up(&self) {
        let mut conn = self.conn.lock().await;
        self.ensure_connected(&mut conn).await;
    }
    /// Never fails because serve is unreachable: `tools/list` must work without it, and a failed
    /// start is reported by each tool call instead.
    pub async fn connect_or_start(
        home: &Path,
        port: u16,
        exe: &Path,
    ) -> anyhow::Result<ServeClient> {
        let client = Self::new(home, port, exe)?;
        client.warm_up().await;
        Ok(client)
    }

    /// Follows which tools the selected browser would run now, on a link of its own: the call links
    /// read only their own replies. It never starts serve (calls do); it retries until the process ends.
    pub async fn watch_tools(&self, hidden: tokio::sync::watch::Sender<Vec<String>>) {
        let mut pause = Duration::from_secs(1);
        loop {
            if let Ok(mut ws) = self.open().await {
                pause = Duration::from_secs(1);
                let watch = Envelope::req("tools.watch", json!({}));
                let sent = ws.send(Message::text(watch.to_text())).await.is_ok();
                while let Some(Ok(frame)) = if sent { ws.next().await } else { None } {
                    let Message::Text(text) = frame else { continue };
                    let list = match parse_envelope(&text) {
                        Ok(Envelope::Res {
                            id,
                            ok: true,
                            result: Some(result),
                            ..
                        }) if Some(id.as_str()) == watch.id() => result,
                        // A serve from before this method: keep the list for settings left off.
                        Ok(Envelope::Res { id, ok: false, .. })
                            if Some(id.as_str()) == watch.id() =>
                        {
                            return;
                        }
                        Ok(Envelope::Evt { event, data, .. }) if event == "tools.changed" => data,
                        _ => continue,
                    };
                    let Some(names) = list["hidden"].as_array() else {
                        continue;
                    };
                    let names: Vec<String> = names
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|name| tools::find(name).is_some())
                        .map(String::from)
                        .collect();
                    hidden.send_if_modified(|current| {
                        if *current == names {
                            false
                        } else {
                            *current = names;
                            true
                        }
                    });
                }
            }
            tokio::time::sleep(pause).await;
            pause = (pause * 2).min(Duration::from_secs(10));
        }
    }

    async fn open(&self) -> Result<Ws, String> {
        let current = self.token.lock_or_recover().clone();
        match self.open_with_token(&current).await {
            Ok(ws) => Ok(ws),
            Err(err) if err.starts_with("AUTH_FAILED:") => {
                // Re-read an existing config.json in case Bridge was re-paired while this MCP proxy stayed running.
                if !self.home.as_os_str().is_empty()
                    && self.home.join("config.json").is_file()
                    && let Ok(cfg) = config::load_or_init(&self.home)
                    && cfg.token != current
                {
                    *self.token.lock_or_recover() = cfg.token.clone();
                    return self.open_with_token(&cfg.token).await;
                }
                Err(err)
            }
            Err(err) => Err(err),
        }
    }

    async fn open_with_token(&self, token: &str) -> Result<Ws, String> {
        let (mut ws, _) = tokio::time::timeout(
            Duration::from_secs(2),
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/mcp-proxy", self.port)),
        )
        .await
        .map_err(|_| "connection attempt timed out".to_string())?
        .map_err(|e| e.to_string())?;
        let client_id = format!("mcp-{}", std::process::id());
        let client_nonce = auth::nonce();
        let hello = Envelope::req(
            "auth.hello",
            hello_params(
                &client_id,
                &client_nonce,
                std::env::var("AGENT_BROWSER_RUNTIME_ID").ok(),
                std::env::current_dir()
                    .ok()
                    .map(|dir| dir.to_string_lossy().into_owned()),
            ),
        );
        let challenge = auth_exchange(&mut ws, &hello).await?;
        let server_nonce = challenge["serverNonce"].as_str().unwrap_or_default();
        if challenge["authVersion"].as_u64() != Some(auth::VERSION)
            || !auth::valid_hex(server_nonce)
            || !auth::verify(
                token,
                &auth::transcript(
                    "server",
                    "mcp",
                    &client_id,
                    &client_nonce,
                    server_nonce,
                    false,
                ),
                challenge["serverProof"].as_str().unwrap_or_default(),
            )
        {
            return Err("AUTH_FAILED: Bridge server proof is invalid. Update both components and check pairing credentials.".to_string());
        }
        let proof = auth::proof(
            token,
            &auth::transcript(
                "client",
                "mcp",
                &client_id,
                &client_nonce,
                server_nonce,
                false,
            ),
        );
        let prove = Envelope::req(
            "auth.prove",
            json!({"authVersion":auth::VERSION,"proof":proof}),
        );
        let ack = auth_exchange(&mut ws, &prove).await?;
        if ack["authVersion"].as_u64() != Some(auth::VERSION) {
            return Err(
                "AUTH_FAILED: Bridge did not acknowledge mutual authentication v1".to_string(),
            );
        }
        Ok(ws)
    }

    /// Connects, starting a detached serve when nothing answers, and retries for up to 10 seconds.
    async fn ensure_connected(&self, slot: &mut Option<Ws>) {
        if slot.is_some() {
            return;
        }
        let mut cause = match self.open().await {
            Ok(ws) => {
                *slot = Some(ws);
                *self.last_error.lock_or_recover() = None;
                *self.start_failed_at.lock_or_recover() = None;
                return;
            }
            Err(e) => e,
        };
        // A running Bridge rejected our credentials: never spawn a duplicate serve or enter cooldown.
        if cause.starts_with("AUTH_FAILED:") {
            *self.last_error.lock_or_recover() = Some(cause);
            return;
        }
        // Serialize detached serve spawning across lanes so simultaneous disconnects do not double-spawn.
        let (waited, _spawn_guard) = match self.spawn_lock.try_lock() {
            Ok(guard) => (false, guard),
            Err(_) => (true, self.spawn_lock.lock().await),
        };
        if waited {
            match self.open().await {
                Ok(ws) => {
                    *slot = Some(ws);
                    *self.last_error.lock_or_recover() = None;
                    *self.start_failed_at.lock_or_recover() = None;
                    return;
                }
                Err(e) => cause = e,
            }
        }
        let cooling_down = self
            .start_failed_at
            .lock_or_recover()
            .is_some_and(|at| at.elapsed() < START_COOLDOWN);
        if cooling_down {
            *self.last_error.lock_or_recover() = Some(cause);
            return;
        }
        if let Err(e) = spawn_detached_serve(&self.exe, self.port, &self.home) {
            *self.last_error.lock_or_recover() =
                Some(format!("cannot launch {}: {e}", self.exe.display()));
            return;
        }
        let deadline = tokio::time::Instant::now() + START_WAIT;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(RETRY_EVERY).await;
            match self.open().await {
                Ok(ws) => {
                    *slot = Some(ws);
                    *self.last_error.lock_or_recover() = None;
                    *self.start_failed_at.lock_or_recover() = None;
                    return;
                }
                Err(e) => cause = e,
            }
        }
        *self.start_failed_at.lock_or_recover() = Some(tokio::time::Instant::now());
        *self.last_error.lock_or_recover() = Some(cause);
    }

    fn failure(
        &self,
        name: &str,
        args: &Value,
        delivered: bool,
        executed: &str,
        error: RpcError,
    ) -> Value {
        json!({
            "ok": false,
            "tool": name,
            "operationId": args.get("operationId").cloned().unwrap_or(Value::Null),
            "delivered": delivered,
            "executed": executed,
            "verified": Value::Null,
            "data": Value::Null,
            "error": error,
        })
    }

    fn cancelled(&self, name: &str, args: &Value, delivered: bool) -> Value {
        let uncertain = delivered && tools::class_of(name, args) == CommandClass::Write;
        self.failure(name, args, delivered, if uncertain { "unknown" } else { "no" }, RpcError::new(
            if uncertain { ErrorCode::ExecutionUnknown } else { ErrorCode::Cancelled },
            if uncertain { Retry::Unsafe } else { Retry::Never },
            "The request was cancelled. A delivered action may already have happened; inspect before retrying.",
        ))
    }

    async fn cancel_request(conn: &mut Option<Ws>, id: &str) {
        // send() flushes any partially queued request before its cancellation. Keep this
        // socket alive so unrelated requests on the persistent MCP connection can proceed.
        if let Some(ws) = conn.as_mut() {
            let cancel = Envelope::req("tool.cancel", json!({"requestId": id}));
            if !matches!(
                tokio::time::timeout(
                    Duration::from_secs(2),
                    ws.send(Message::text(cancel.to_text()))
                )
                .await,
                Ok(Ok(()))
            ) {
                *conn = None; // Transport failure: serve drops its outstanding request futures.
            }
        }
    }

    /// Returns the `ToolOutcome` JSON produced by serve, or one built locally when serve cannot be reached.
    pub async fn call_tool(&self, name: &str, args: Value) -> anyhow::Result<Value> {
        self.call_tool_cancellable(name, args, &CallMeta::default(), std::future::pending())
            .await
    }

    pub async fn call_tool_cancellable(
        &self,
        name: &str,
        args: Value,
        meta: &CallMeta,
        cancel: impl std::future::Future<Output = ()> + Send,
    ) -> anyhow::Result<Value> {
        tokio::pin!(cancel);
        let class = tools::class_of(name, &args);
        let session = meta.session.as_deref();
        let lane = self.lanes.lane_for(&args, session);
        let _flight = self.lanes.enter(lane);
        let mut conn = tokio::select! {
            biased;
            _ = &mut cancel => return Ok(self.cancelled(name, &args, false)),
            conn = self.lane(lane).lock() => conn,
        };
        let mut params = json!({ "name": name, "arguments": args });
        if let Some(session) = session {
            params["sessionId"] = json!(session);
        }
        if meta.elicit {
            params["elicit"] = json!(true);
        }
        if let Some(confirmation) = meta.confirmation.as_ref() {
            params["confirmation"] = confirmation.clone();
        }
        let req = Envelope::req("tool.call", params);
        let req_text = req.to_text();

        // Before sending, a dead connection is simply replaced: nothing can have been executed yet.
        let mut sent = false;
        for _ in 0..2 {
            tokio::select! {
                biased;
                _ = &mut cancel => return Ok(self.cancelled(name, &args, false)),
                _ = self.ensure_connected(&mut conn) => {},
            }
            let Some(ws) = conn.as_mut() else { break };
            let mut queued = false;
            let send = tokio::select! {
                biased;
                _ = &mut cancel => {
                    if queued { Self::cancel_request(&mut conn, req.id().unwrap()).await; }
                    return Ok(self.cancelled(name, &args, queued));
                },
                sent = async {
                    // feed completes immediately after the sink accepts the message.
                    // Cancellation before acceptance cannot have delivered this call.
                    ws.feed(Message::text(req_text.clone())).await?;
                    queued = true;
                    ws.flush().await
                } => sent,
            };
            match send {
                Ok(()) => {
                    sent = true;
                    break;
                }
                Err(_) => *conn = None,
            }
        }
        if !sent {
            let cause = self
                .last_error
                .lock_or_recover()
                .clone()
                .unwrap_or_else(|| "connection lost".to_string());
            let error = RpcError::new(
                ErrorCode::BrowserDisconnected,
                Retry::Safe,
                format!("Bridge serve could not be started: {cause}"),
            );
            return Ok(self.failure(name, &args, false, "no", error));
        }

        let ws = conn
            .as_mut()
            .expect("connection exists after a successful send");
        let reply = tokio::select! {
            biased;
            _ = &mut cancel => {
                Self::cancel_request(&mut conn, req.id().unwrap()).await;
                return Ok(self.cancelled(name, &args, true));
            },
            reply = tokio::time::timeout(REPLY_WAIT, async {
            loop {
                match ws.next().await {
                    Some(Ok(Message::Text(t))) => match parse_envelope(&t) {
                        Ok(Envelope::Res { id, ok, result, error, .. }) if Some(id.as_str()) == req.id() => {
                            return Ok(if ok { result.unwrap_or(Value::Null) } else { json!({ "rpcError": error }) });
                        }
                        _ => continue,
                    },
                    Some(Ok(_)) => continue,
                    Some(Err(e)) => return Err(e.to_string()),
                    None => return Err("connection closed".to_string()),
                }
            }
            }) => reply,
        };
        let cause = match reply {
            Ok(Ok(outcome)) if outcome.get("rpcError").is_none() => {
                let op_out = outcome.get("operationId").and_then(Value::as_str);
                let is_release =
                    name == "browser_tabs" && args["action"] == "release" && outcome["ok"] == true;
                let ended = matches!(
                    outcome["error"]["code"].as_str(),
                    Some("OPERATION_INVALID" | "CANCELLED")
                );
                let given = args.get("operationId").and_then(Value::as_str);
                if is_release || ended {
                    // The operation and the name the call used for it both lose their route.
                    for op in [op_out, given].into_iter().flatten() {
                        self.lanes.unbind_operation(op);
                    }
                } else if let (None, Some(op)) = (given, op_out) {
                    // A new operation keeps the lane that created it; a known one stays where it is, and
                    // the calling conversation follows it there (the Bridge pins visual input to that link).
                    self.lanes.settle(op, lane, session);
                } else if let (Some(given), Some(op)) = (given, op_out)
                    && given != op
                {
                    self.lanes.named(given, op, lane, session);
                }
                return Ok(outcome);
            }
            Ok(Ok(rpc_failure)) => {
                let err = serde_json::from_value::<RpcError>(rpc_failure["rpcError"].clone())
                    .unwrap_or_else(|_| {
                        let message = rpc_failure["rpcError"]["message"]
                            .as_str()
                            .unwrap_or("serve rejected the request")
                            .to_string();
                        RpcError::new(ErrorCode::Internal, Retry::Never, message)
                    });
                return Ok(self.failure(name, &args, false, "no", err));
            }
            Ok(Err(cause)) => cause,
            Err(_) => "no reply from serve".to_string(),
        };
        *conn = None;
        // The request left this process; whether serve forwarded it is unknown.
        let (code, retry, executed, message) = match class {
            CommandClass::Write => (
                ErrorCode::ExecutionUnknown,
                Retry::Unsafe,
                "unknown",
                format!(
                    "Lost the connection to the bridge ({cause}); the action may or may not have happened. Take a snapshot to check before retrying."
                ),
            ),
            CommandClass::Read => (
                ErrorCode::BrowserDisconnected,
                Retry::Safe,
                "no",
                format!("Lost the connection to the bridge ({cause})."),
            ),
        };
        Ok(self.failure(
            name,
            &args,
            true,
            executed,
            RpcError::new(code, retry, message),
        ))
    }
}

/// A managed runtime starts one proxy per OpenCode directory with that directory as cwd
/// and passes its per-launch id; the server uses both only to bind a guarded panel request.
pub(crate) fn hello_params(
    client_id: &str,
    client_nonce: &str,
    runtime_id: Option<String>,
    cwd: Option<String>,
) -> Value {
    json!({
        "authVersion":auth::VERSION,"role":"mcp","clientId":client_id,"clientNonce":client_nonce,
        "clientVersion":env!("CARGO_PKG_VERSION"),"repair":false,
        "runtimeId":runtime_id.filter(|id| !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')),
        "cwd":cwd.filter(|dir| dir.len() <= 4096),
    })
}

#[cfg(test)]
mod auth_tests {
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
}
