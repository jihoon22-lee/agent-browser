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
/// Must exceed the longest reply serve can take: first-call attach (18s) + handoff wait (45s)
/// + longest tool wait (48s) + follow-up snapshot/tab-list read (8s). Asserted in `server::router` tests.
pub(crate) const REPLY_WAIT: Duration = Duration::from_secs(120);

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
    let Ok(cfg) = config::load_or_init_async(home).await else {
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
    let cfg = config::load_or_init_async(home).await?;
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

/// A serve just launched, watched only to learn when it has ended. Dropping this does not stop it.
pub struct LaunchedServe(
    #[cfg(windows)] std::os::windows::io::OwnedHandle,
    #[cfg(unix)] std::process::Child,
);

impl LaunchedServe {
    fn has_ended(&mut self) -> bool {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::{
                Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
            };
            // SAFETY: self owns this process handle for the whole call; a zero timeout only asks.
            unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == WAIT_OBJECT_0 }
        }
        #[cfg(unix)]
        {
            !matches!(self.0.try_wait(), Ok(None))
        }
    }
}

/// Starts `exe serve --port <port>` so that it keeps running after this process exits.
/// It runs in the Bridge home, not in the caller's (project) directory, and without the
/// variables a managed runtime injected into the caller.
pub fn spawn_detached_serve(exe: &Path, port: u16, home: &Path) -> std::io::Result<LaunchedServe> {
    #[cfg(windows)]
    {
        spawn_windows_without_handles(exe, port, home)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let mut env: Vec<(std::ffi::OsString, std::ffi::OsString)> =
            serve_environment(std::env::vars_os(), false);
        env.retain(|(k, _)| k != "AGENT_BROWSER_HOME");
        env.push((
            std::ffi::OsString::from("AGENT_BROWSER_HOME"),
            home.as_os_str().to_owned(),
        ));
        let mut cmd = std::process::Command::new(exe);
        cmd.arg("serve")
            .arg("--port")
            .arg(port.to_string())
            .env_clear()
            .envs(env)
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
            );
            LaunchedServe(child)
        })
    }
}

/// Stable std::process::Command inherits every inheritable Windows handle, including WSL
/// interop channels unrelated to stdio (rust-lang/rust#161158). A detached serve needs none:
/// it logs to its own file and communicates over WebSocket. Explicitly inherit zero handles
/// so closing MCP stdin also lets the WSL parent observe process exit while serve survives.
#[cfg(windows)]
fn spawn_windows_without_handles(
    exe: &Path,
    port: u16,
    home: &Path,
) -> std::io::Result<LaunchedServe> {
    use std::{
        io,
        os::windows::{
            ffi::OsStrExt,
            io::{FromRawHandle, OwnedHandle},
        },
        ptr,
    };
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
    sorted.insert(
        "AGENT_BROWSER_HOME".to_string(),
        (
            std::ffi::OsString::from("AGENT_BROWSER_HOME"),
            home.as_os_str().to_owned(),
        ),
    );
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
            // SAFETY: successful CreateProcessW returned these owned kernel handles, and each is
            // closed once. Closing them does not stop the detached child.
            let serve = unsafe {
                CloseHandle(process.hThread);
                LaunchedServe(OwnedHandle::from_raw_handle(process.hProcess))
            };
            tracing::info!(
                serve_spawn = true,
                launch_method = method,
                pid = process.dwProcessId,
                "detached bridge started"
            );
            return Ok(serve);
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
    /// Display name reported by the MCP client in `initialize.clientInfo.name`.
    pub client_name: Option<String>,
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
    /// Why serve could not be reached or started the last time.
    pub fn last_error(&self) -> String {
        self.last_error
            .lock_or_recover()
            .clone()
            .unwrap_or_else(|| "connection lost".to_string())
    }
    /// Reads the pairing token only; the link to serve opens on the first call or in `warm_up`.
    pub fn new(home: &Path, port: u16, exe: &Path) -> anyhow::Result<ServeClient> {
        let cfg = config::load_or_init(home)?;
        Ok(Self::from_token(home, port, exe, cfg.token))
    }
    pub(crate) fn from_token(home: &Path, port: u16, exe: &Path, token: String) -> Self {
        ServeClient {
            exe: exe.to_path_buf(),
            ..Self::ephemeral(home, port, token)
        }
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
        let cfg = config::load_or_init_async(home).await?;
        let client = Self::from_token(home, port, exe, cfg.token);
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
                    && let Ok(Some(cfg)) = config::existing(&self.home).await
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

    /// Drops an idle socket that already received EOF/Close/error while waiting between calls,
    /// and drains any unread frames (such as `tool.cancel` replies) so a fresh write never hits
    /// a dead connection and gets misreported as `ExecutionUnknown`.
    fn prune_idle_ws(slot: &mut Option<Ws>) {
        let Some(ws) = slot.as_mut() else { return };
        loop {
            match futures_util::FutureExt::now_or_never(ws.next()) {
                None => break,
                Some(Some(Ok(Message::Close(_))) | Some(Err(_)) | None) => {
                    *slot = None;
                    break;
                }
                Some(Some(Ok(_))) => continue,
            }
        }
    }

    /// Connects, starting a detached serve when nothing answers, and retries for up to 10 seconds.
    async fn ensure_connected(&self, slot: &mut Option<Ws>) {
        Self::prune_idle_ws(slot);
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
            Err(e) if e.contains("timed out") => {
                crate::runtime::wsl::record_wsl_vsock_transient();
                tokio::time::sleep(Duration::from_millis(200)).await;
                match self.open().await {
                    Ok(ws) => {
                        *slot = Some(ws);
                        *self.last_error.lock_or_recover() = None;
                        *self.start_failed_at.lock_or_recover() = None;
                        return;
                    }
                    Err(e2) => e2,
                }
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
            // Only the connection was retried: why serve did not start is still the answer.
            return;
        }
        let refused = crate::server::port_refusal(self.port);
        if let Some(refused) = &refused {
            cause = refused.to_string();
        }
        let mut serve = match spawn_detached_serve(&self.exe, self.port, &self.home) {
            Ok(serve) => serve,
            Err(e) => {
                *self.last_error.lock_or_recover() =
                    Some(format!("cannot launch {}: {e}", self.exe.display()));
                return;
            }
        };
        let deadline = tokio::time::Instant::now() + START_WAIT;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(RETRY_EVERY).await;
            // On a refused port serve only writes the reason to its log, the one trace a hidden start
            // leaves, and ends. The caller may be an installer that removes the executable next.
            if refused.is_some() {
                if serve.has_ended() {
                    break;
                }
                continue;
            }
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
        if let Some(client_name) = meta.client_name.as_deref() {
            params["clientName"] = json!(client_name);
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
                    if queued && let Some(req_id) = req.id() { Self::cancel_request(&mut conn, req_id).await; }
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
            let cause = self.last_error();
            let error = RpcError::new(
                ErrorCode::BrowserDisconnected,
                Retry::Safe,
                format!("Bridge serve could not be started: {cause}"),
            );
            return Ok(self.failure(name, &args, false, "no", error));
        }

        let Some(ws) = conn.as_mut() else {
            return Ok(self.failure(
                name,
                &args,
                false,
                "unknown",
                RpcError::new(
                    ErrorCode::BrowserDisconnected,
                    Retry::Unsafe,
                    "Bridge connection disappeared after send",
                ),
            ));
        };
        let reply = tokio::select! {
            biased;
            _ = &mut cancel => {
                if let Some(req_id) = req.id() {
                    Self::cancel_request(&mut conn, req_id).await;
                }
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
#[path = "client_auth_tests.rs"]
mod auth_tests;
