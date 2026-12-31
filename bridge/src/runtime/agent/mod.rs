use super::profile::{Harness, Profile, invalid};
use super::storage::failure;
use crate::rpc::RpcError;
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
mod catalog;
#[cfg(test)]
mod tests;
mod transcript;
use sha2::{Digest, Sha256};

fn store_key(p: &Profile) -> String {
    let root = |k: &str| {
        p.env
            .as_ref()
            .and_then(|env| env.get(k))
            .cloned()
            .or_else(|| {
                if p.kind == super::profile::Kind::Windows {
                    std::env::var(k).ok()
                } else {
                    None
                }
            })
    };
    let scope = json!([
        p.harness,
        p.kind,
        p.id,
        p.directory,
        p.distribution,
        p.user,
        root("PI_CODING_AGENT_DIR"),
        root("HOME"),
        root("USERPROFILE"),
        root("XDG_DATA_HOME"),
        root("XDG_STATE_HOME"),
        root("PI_CONFIG_DIR")
    ]);
    Sha256::digest(scope.to_string().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
mod events;
mod overlay;
mod pointer;
use pointer::PointerProof;
mod run;
mod wire;
use super::{
    Links, Manager, process,
    profile::Kind,
    storage::{FileLock, os_failure, write_private_json},
};
use crate::{
    MutexExt,
    server::{now_ms, operation::BoundRequest},
};
use events::Ask;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{oneshot, watch};
use transcript::Transcript;
use uuid::Uuid;
use wire::Wire;

const IDLE: Duration = Duration::from_secs(15 * 60);
const PREFIX: &str = "ab-agent-";
const PI_PREFIX: &str = "ab-agent-pi-";
type Result<T> = std::result::Result<T, RpcError>;

#[derive(Default)]
pub(crate) struct Pool(Mutex<BTreeMap<String, Arc<Agent>>>);

pub(crate) fn managed(id: &str) -> bool {
    id.starts_with(PREFIX)
}

pub(crate) fn pi_proxy(launch: &str) -> bool {
    launch.starts_with(PI_PREFIX)
}

pub(crate) struct Owner {
    pub profile: String,
    pub session: String,
    pub request: String,
    pub directory: String,
    pub client: String,
}

impl Owner {
    pub fn owns(&self, bound: &BoundRequest) -> bool {
        self.profile == bound.scope.profile
            && self.session == bound.scope.session
            && self.request == bound.id
            && self.directory == bound.scope.directory
            && self.client == bound.client
    }
}

impl Pool {
    pub fn get(&self, id: &str) -> Option<Arc<Agent>> {
        self.0.lock_or_recover().get(id).cloned()
    }
    pub fn owner(&self, launch: &str) -> Option<Owner> {
        for agent in self.0.lock_or_recover().values() {
            if let Some(owner) = agent.owner(launch) {
                return Some(owner);
            }
        }
        None
    }
    /// A closed browser gate must cancel waiting CLI work even when the
    /// originating panel has gone away. Never cancel a newer run of that session.
    pub(crate) fn cancel_ended(&self, ops: &crate::server::operation::OperationGate) {
        let agents: Vec<_> = self.0.lock_or_recover().values().cloned().collect();
        for agent in agents {
            let ended: Vec<_> = agent
                .state
                .lock_or_recover()
                .live
                .iter()
                .filter_map(|(id, s)| {
                    let r = s.run.as_ref()?;
                    (!r.cancelling && ops.request_binding(&r.request).is_none())
                        .then(|| (id.clone(), r.client.clone(), r.request.clone()))
                })
                .collect();
            for (id, client, request) in ended {
                let _ = agent.cancel(&id, &client, Some(&request));
            }
        }
    }

    pub fn ids(&self) -> Vec<String> {
        self.0.lock_or_recover().keys().cloned().collect()
    }
    pub async fn ensure(&self, manager: &Manager, p: &Profile) -> Result<Value> {
        if let Some(agent) = self.get(&p.id) {
            if agent.healthy() {
                return Ok(agent.info());
            }
            self.stop(&p.id).await?;
        }
        let agent = Agent::open(manager, p).await?;
        let mut info = agent.info();
        if manager.links.is_none() {
            // A one-shot installer CLI has no persistent stdin to hand to a worker.
            agent.close().await;
            info["probeOnly"] = json!(true);
            info["owned"] = json!(false);
        } else {
            self.0.lock_or_recover().insert(p.id.clone(), agent.clone());
            Agent::reap(&agent);
        }
        Ok(info)
    }
    pub async fn stop(&self, id: &str) -> Result<Value> {
        let agent = self.0.lock_or_recover().remove(id);
        let stopped = agent.is_some();
        if let Some(agent) = agent {
            agent.close().await;
        }
        Ok(json!({"stopped":stopped}))
    }
}

// Native transcripts do not always record that a process crashed or was
// cancelled. Store only a bounded set of panel message IDs and completion
// acknowledgements, never a second copy of prompts, replies, or tool data.
#[derive(Clone, Serialize, Deserialize)]
struct Receipt {
    message: String,
    completed: bool,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Entry {
    native: String,
    title: String,
    created: u64,
    updated: u64,
    model: Value,
    mode: String,
    #[serde(default)]
    started: bool,
    #[serde(default, skip_serializing_if = "VecDeque::is_empty")]
    receipts: VecDeque<Receipt>,
}
impl Entry {
    fn submitted(&mut self, message: &str) -> Result<()> {
        if self.receipts.iter().any(|r| r.message == message) {
            return Err(invalid("This panel message has already been submitted"));
        }
        self.receipts.push_back(Receipt {
            message: message.to_owned(),
            completed: false,
        });
        while self.receipts.len() > 100 {
            self.receipts.pop_front();
        }
        Ok(())
    }

    fn completed(&mut self, message: &str) {
        if let Some(r) = self.receipts.back_mut().filter(|r| r.message == message) {
            r.completed = true;
        }
    }

    fn summary(&self, id: &str, directory: &str) -> Value {
        json!({"id":id,"title":self.title,"directory":directory,"model":self.model,"agent":self.mode,"time":{"created":self.created,"updated":self.updated}})
    }
}

// Setup holds the installation lock while checking this file for open handles.
// Acquire in the reverse order without waiting so a late prompt cannot slip in
// between the installer's check and process shutdown. OS locks die with the PID.
fn active_run(home: &Path) -> Result<FileLock> {
    let dir = home.join("agents");
    std::fs::create_dir_all(&dir).map_err(os_failure("Cannot create harness data directory"))?;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("active.lock"))
        .map_err(os_failure("Cannot record harness activity"))?;
    file.try_lock_shared()
        .map_err(|_| invalid("Finish the AgentBrowser installation before sending a request"))?;
    #[cfg(windows)]
    if let Some(root) = home.parent()
        && home.join(".agent-browser-data-owner.json").is_file()
        && let Err(error) = std::fs::File::open(root.join(".agent-browser-install.lock"))
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(invalid(
            "Finish the AgentBrowser installation before sending a request",
        ));
    }
    Ok(FileLock(file))
}

struct Run {
    provider: String,
    model: String,
    image: bool,
    pointer: PointerProof,
    _activity: FileLock,
    // Dropping the run releases a pending ACP prompt, including an ignored cancel.
    _pending: oneshot::Sender<()>,
    request: String,
    client: String,
    message: String,
    cancelling: bool,
}
struct Session {
    launch: String,
    wire: Arc<Wire>,
    native: String,
    history: Transcript,
    run: Option<Run>,
    loading: bool,
    failed: bool,
    retire: bool,
    revision: u64,
    last: Instant,
    asks: BTreeMap<String, Ask>,
}
impl Session {
    fn new(wire: Arc<Wire>, id: &str, launch: String, native: String) -> Self {
        Self {
            wire,
            launch,
            native,
            history: Transcript::new(id),
            run: None,
            loading: true,
            failed: false,
            retire: false,
            revision: 0,
            last: Instant::now(),
            asks: BTreeMap::new(),
        }
    }
    fn done(&mut self, reason: Option<&str>) {
        if let Some(run) = self.run.take() {
            self.history.finish(if run.cancelling {
                Some("The request was cancelled")
            } else {
                reason
            });
            self.asks.clear();
            self.revision += 1;
            self.last = Instant::now();
        }
    }
}

#[derive(Default)]
struct State {
    catalog: Value,
    capabilities: Option<Value>,
    entries: BTreeMap<String, Entry>,
    index_revision: u64,
    live: BTreeMap<String, Session>,
    omp: Option<Arc<Wire>>,
    spare: Option<String>,
}
impl State {
    fn session(&self, id: &str) -> Result<&Entry> {
        self.entries
            .get(id)
            .ok_or_else(|| invalid("No such AgentBrowser session in this profile"))
    }
    fn ready(&mut self, id: &str) -> Result<&mut Session> {
        self.live
            .get_mut(id)
            .filter(|s| !s.loading && s.wire.alive())
            .ok_or_else(|| failure("The harness session is offline"))
    }
    // The service worker can reconcile a lease without loading a session,
    // fetching a transcript, or reviving a worker that was idle or stopped.
    fn delivery(&self, session: &str, message: &str) -> &'static str {
        let Some(entry) = self.entries.get(session) else {
            return "gone";
        };
        if self
            .live
            .get(session)
            .and_then(|s| s.run.as_ref())
            .is_some_and(|r| r.message == message)
        {
            return "busy";
        }
        match entry.receipts.iter().rev().find(|r| r.message == message) {
            Some(r) if r.completed => "completed",
            Some(_) => "interrupted",
            None => "unseen",
        }
    }
    fn state(&self, seq: u64) -> Value {
        let mut sessions = serde_json::Map::new();
        let mut questions = vec![];
        let mut permissions = vec![];
        for (id, session) in &self.live {
            if !self.entries.contains_key(id) {
                continue;
            }
            let run = session.run.as_ref();
            sessions.insert(
                id.clone(),
                json!({"type":if run.is_some(){"busy"}else{"idle"},"revision":session.revision}),
            );
            for ask in session.asks.values() {
                if ask.permission() {
                    permissions.push(&ask.view);
                } else {
                    questions.push(&ask.view);
                }
            }
        }
        json!({"seq":seq,"sessions":sessions,"questions":questions,"permissions":permissions})
    }
}

pub(crate) struct Agent {
    instance: String,
    version: String,
    profile: Profile,
    home: PathBuf,
    root: PathBuf,
    config: overlay::Overlay,
    port: u16,
    links: Option<Arc<Links>>,
    state: Mutex<State>,
    serial: tokio::sync::Mutex<()>,
    change: watch::Sender<u64>,
    stopped: AtomicBool,
    lease: Mutex<Option<FileLock>>,
}

fn key() -> String {
    format!("ag_{}", Uuid::new_v4().simple())
}
fn string<'a>(args: &'a Value, name: &str) -> Result<&'a str> {
    args[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid(format!("Missing {name}")))
}
pub(super) async fn version(p: &Profile) -> Result<String> {
    let raw = super::cli_version_output(p).await.ok_or_else(|| {
        failure("Harness version check failed. Check the executable and working directory.")
    })?;
    let value = raw.trim();
    let candidate = match p.harness {
        Harness::Pi => value,
        Harness::Omp => value.strip_prefix("omp/").ok_or_else(|| {
            invalid("Unrecognized OMP executable version output. Expected omp/<semver>.")
        })?,
        _ => return Err(invalid("Expected a stdio harness")),
    };
    let parsed = super::compat::parse_semver(candidate).ok_or_else(|| {
        invalid("Unrecognized harness version format. Check the selected executable.")
    })?;
    Ok(parsed.raw)
}
fn local_path(p: &Profile, path: &Path) -> Result<String> {
    let path = path
        .to_str()
        .ok_or_else(|| invalid("Harness path is not Unicode"))?;
    if p.kind == Kind::Wsl {
        process::windows_to_wsl(path)
            .ok_or_else(|| invalid("The harness data directory must be on a Windows drive"))
    } else {
        Ok(path.into())
    }
}

impl Agent {
    fn touch(&self) {
        self.change.send_modify(|v| *v += 1);
    }
    fn pi(&self) -> bool {
        self.profile.harness == Harness::Pi
    }
    fn owner(&self, launch: &str) -> Option<Owner> {
        if self.stopped.load(Ordering::Acquire) {
            return None;
        }
        let state = self.state.lock_or_recover();
        let (id, s) = state
            .live
            .iter()
            .find(|(_, s)| s.launch == launch && s.wire.alive())?;
        let run = s.run.as_ref().filter(|run| !run.cancelling)?;
        Some(Owner {
            profile: self.profile.id.clone(),
            session: id.clone(),
            request: run.request.clone(),
            directory: self.profile.directory.clone(),
            client: run.client.clone(),
        })
    }
    /// Whether this conversation is still on the list; the user may have deleted it.
    pub(crate) fn has_session(&self, id: &str) -> bool {
        self.state.lock_or_recover().session(id).is_ok()
    }
    pub(crate) fn verifies_pointer(&self, launch: &str, args: &Value) -> bool {
        self.pi()
            && self
                .state
                .lock_or_recover()
                .live
                .values()
                .find(|s| s.launch == launch && s.wire.alive())
                .and_then(|s| s.run.as_ref())
                .is_some_and(|run| !run.cancelling && run.pointer.matches(args))
    }
    fn healthy(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
            && (self.pi()
                || self
                    .state
                    .lock_or_recover()
                    .omp
                    .as_ref()
                    .is_some_and(|w| w.alive()))
    }
    pub fn capabilities(&self) -> Value {
        if let Some(probed) = self.state.lock_or_recover().capabilities.clone() {
            return probed;
        }
        if self.pi() {
            json!({
                "registerMcpServer": true,
                "pointerEvidence": true,
                "models": true,
                "thinkingLevels": true,
                "forms": true,
                "permissions": true,
                "modes": false
            })
        } else {
            json!({
                "acpV1": true,
                "loadSession": true,
                "pointerEvidence": false,
                "models": true,
                "modes": true,
                "thinkingLevels": true,
                "forms": true,
                "permissions": true
            })
        }
    }
    pub fn compatibility(&self) -> super::compat::CompatibilityReport {
        let caps = self.capabilities();
        super::compat::evaluate(self.profile.harness, &self.version, Some(&caps), &[])
    }
    pub fn info(&self) -> Value {
        let caps = self.capabilities();
        let compat = super::compat::evaluate(self.profile.harness, &self.version, Some(&caps), &[]);
        let mut v = json!({"profileId":self.profile.id,"harness":self.profile.harness,"instance":self.instance,
            "directory":self.profile.directory,"version":self.version,"owned":true,
            "capabilities":caps,
            "compatibility":compat,
            "state":if self.healthy(){"ready"}else{"error"}});
        if !self.healthy() {
            v["error"] = json!("Harness exited. Reconnect to restore the session.");
        }
        v
    }
    fn persist(&self, entries: &BTreeMap<String, Entry>) -> Result<()> {
        crate::blocking_io(|| write_private_json(&self.root.join("sessions.json"), entries))
    }
    fn update(&self, state: &mut State, id: &str, entry: Option<Entry>) -> Result<()> {
        let mut entries = state.entries.clone();
        match entry {
            Some(e) => {
                entries.insert(id.into(), e);
            }
            None => {
                entries.remove(id);
            }
        }
        self.persist(&entries)?;
        // A terminal receipt or streaming update does not change the list.
        let changed = match (state.entries.get(id), entries.get(id)) {
            (Some(before), Some(after)) => {
                before.updated != after.updated
                    || before.title != after.title
                    || before.mode != after.mode
                    || before.model != after.model
            }
            _ => true,
        };
        if changed {
            state.index_revision += 1;
        }
        state.entries = entries;
        self.touch();
        Ok(())
    }
    // A crash or cancellation leaves a negative receipt. Only an acknowledged
    // successful terminal event can turn it positive, before releasing activity.
    fn settle(&self, state: &mut State, id: &str, mut error: Option<&str>) {
        if error.is_none()
            && let Some(run) = state.live.get(id).and_then(|s| s.run.as_ref())
            && !run.cancelling
            && let Some(mut entry) = state.entries.get(id).cloned()
        {
            entry.completed(&run.message);
            if self.update(state, id, Some(entry)).is_err() {
                error = Some(
                    "The completion status could not be saved. Check the page before retrying.",
                );
            }
        }
        if let Some(s) = state.live.get_mut(id) {
            s.done(error);
        }
        self.touch();
    }
    async fn open(m: &Manager, p: &Profile) -> Result<Arc<Self>> {
        p.validate()?;
        let lease = m.agent_lock(&p.id)?;
        let version = version(p).await?;
        let root = m.home.join("agents").join(store_key(p));
        let pi = p.harness == Harness::Pi;
        let mut state = State::default();
        match std::fs::read(root.join("sessions.json")) {
            Ok(bytes) => {
                state.entries = serde_json::from_slice(&bytes).map_err(|_| {
                    invalid("Cannot read the harness session index. The file was preserved.")
                })?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(os_failure("Cannot load the session index")(e)),
        }
        if state.entries.iter().any(|(id, e)| {
            !crate::server::binding::session_id(id)
                || !crate::server::binding::session_id(&e.native)
                || e.receipts.len() > 100
                || e.receipts
                    .iter()
                    .any(|r| !crate::server::binding::session_id(&r.message))
        }) {
            return Err(invalid("Invalid harness session index"));
        }
        std::fs::create_dir_all(&root)
            .map_err(os_failure("Cannot create the harness data directory"))?;
        let instance = key();
        let config = overlay::Overlay::create(&root, &instance, pi)?;
        let (change, _) = watch::channel(1);
        let agent = Arc::new(Self {
            instance,
            version,
            profile: p.clone(),
            root,
            config,
            home: m.home.clone(),
            port: m.port,
            links: m.links.clone(),
            state: Mutex::new(state),
            serial: Default::default(),
            change,
            stopped: false.into(),
            lease: Mutex::new(Some(lease)),
        });
        // Both catalogs require a real session. Keep the probe available to the first
        // user-created conversation instead of starting a second process on submit.
        let spare = key();
        if let Err(e) = agent.connect(&spare, None).await {
            agent.close().await;
            return Err(e);
        }
        agent.state.lock_or_recover().spare = Some(spare);
        Ok(agent)
    }
    async fn close(&self) {
        self.stopped.store(true, Ordering::Release);
        let _serial = self.serial.lock().await;
        // ACP keeps empty stubs across restarts. Discard only the unclaimed
        // catalog probe, never a user-created conversation.
        if !self.pi() {
            let spare = self.state.lock_or_recover().spare.take();
            if let Some(id) = spare {
                let _ = tokio::time::timeout(Duration::from_secs(2), self.detach(&id)).await;
            }
        }
        let workers = {
            let mut state = self.state.lock_or_recover();
            let sessions = std::mem::take(&mut state.live);
            self.touch();
            if let Some(w) = state.omp.take() {
                vec![w]
            } else {
                sessions.into_values().map(|s| s.wire).collect()
            }
        };
        futures_util::future::join_all(workers.iter().map(|w| w.close())).await;
        self.lease.lock_or_recover().take();
    }
    fn reap(agent: &Arc<Self>) {
        if !agent.pi() {
            return;
        }
        let weak = Arc::downgrade(agent);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let Some(agent) = weak.upgrade() else { return };
                if agent.stopped.load(Ordering::Acquire) {
                    return;
                }
                let _serial = agent.serial.lock().await;
                agent.state.lock_or_recover().live.retain(|_, s| {
                    if !s.loading
                        && s.run.is_none()
                        && s.asks.is_empty()
                        && s.last.elapsed() >= IDLE
                    {
                        s.wire.stop();
                        false
                    } else {
                        true
                    }
                });
            }
        });
    }
}
impl Agent {
    pub(super) fn checks(&self) -> Vec<Value> {
        let state = self.state.lock_or_recover();
        let linked = state
            .live
            .values()
            .any(|s| s.wire.alive() && self.links.as_ref().is_some_and(|l| l.has(&s.launch)));
        let count = state.catalog["models"]
            .as_array()
            .map(Vec::len)
            .unwrap_or_default();
        vec![
            json!({"id":"mcp","harness":self.profile.harness,"profileId":self.profile.id,"status":if linked{"ok"}else{"warning"},"message":if linked{"Session browser MCP connected"}else{"No connected session"}}),
            json!({"id":"model","harness":self.profile.harness,"profileId":self.profile.id,"status":if count>0{"ok"}else{"warning"},"modelCount":count,"message":format!("{count} models")}),
        ]
    }
}
