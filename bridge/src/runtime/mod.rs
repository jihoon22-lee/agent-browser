pub(crate) mod agent;
use crate::MutexExt;
mod diagnostics;
pub(crate) mod discovery;
mod http;
mod process;
pub mod profile;
pub(crate) use process::windows_to_wsl;
mod interop;
#[cfg(all(test, unix))]
mod interop_tests;
mod storage;
mod wsl;

use crate::rpc::RpcError;
use http::*;
use process::Identity;
use profile::{Kind, Profile, invalid};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};
use storage::{Store, failure, os_failure};
use wsl::*;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRecord {
    pub profile_id: String,
    pub instance: String,
    pub base_url: String,
    pub username: String,
    pub password: String,
    pub launcher: Identity,
    pub server: Option<Identity>,
    pub wsl_owner_file: Option<String>,
    pub version: Option<String>,
    #[serde(default)]
    pub api_version: Option<ApiVersion>,
    /// Set when the version check did not answer and the start options were guessed; shown as a warning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_guess: Option<String>,
    #[serde(default)]
    pub capabilities: Option<RuntimeCapabilities>,
    #[serde(default)]
    pub bridge_port: Option<u16>,
    #[serde(default)]
    pub bridge_executable: Option<String>,
    #[serde(default)]
    pub wsl_keeper: Option<interop::Keeper>,
    /// The key the overlay registered the browser MCP server under for this launch. Records written
    /// before Code Mode have none and used `browser`. A changed setting applies to the next launch only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_server: Option<String>,
}

impl RuntimeRecord {
    pub fn mcp_key(&self) -> &str {
        self.mcp_server.as_deref().unwrap_or(NATIVE_SERVER)
    }
}

/// The MCP server key of the browser tools everywhere but a Bridge-started v2 runtime in Code Mode.
pub const NATIVE_SERVER: &str = "browser";
/// Whether a Bridge-started OpenCode v2 runtime offers the browser tools through Code Mode when the
/// user has not chosen. The only place the default is decided.
pub const CODE_MODE_DEFAULT: bool = false;

#[derive(Clone, Serialize, Deserialize)]
pub struct PortReservation {
    pub port: u16,
    pub controller: Identity,
}
struct ReservedPort<'a> {
    store: &'a Store,
    profile: String,
    port: u16,
    armed: bool,
}
impl ReservedPort<'_> {
    fn disarm(&mut self) {
        self.armed = false;
    }
}
impl Drop for ReservedPort<'_> {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.store.update(|config| {
                config.reservations.remove(&self.profile);
                Ok(())
            });
        }
    }
}

/// Busy sessions of a managed runtime directory, for guarded panel request binding.
pub struct RuntimeSessions {
    pub profile_id: String,
    pub wsl: bool,
    pub busy: Vec<String>,
}

/// A managed runtime found by its launch id.
pub struct RuntimeRef {
    pub profile_id: String,
    pub wsl: bool,
    record: RuntimeRecord,
}

/// The MCP proxies linked to this Bridge right now, counted by the runtime launch that started them.
#[derive(Default)]
pub struct Links(std::sync::Mutex<BTreeMap<String, usize>>);
/// One linked proxy; the link ends when this is dropped.
pub struct Linked {
    links: Arc<Links>,
    instance: String,
}
impl Links {
    pub fn enter(self: &Arc<Self>, instance: &str) -> Linked {
        *self.0.lock_or_recover().entry(instance.into()).or_default() += 1;
        Linked {
            links: self.clone(),
            instance: instance.into(),
        }
    }
    pub fn has(&self, instance: &str) -> bool {
        self.0.lock_or_recover().contains_key(instance)
    }
}
impl Drop for Linked {
    fn drop(&mut self) {
        let mut links = self.links.0.lock_or_recover();
        if let Some(count) = links.get_mut(&self.instance) {
            *count -= 1;
            if *count == 0 {
                links.remove(&self.instance);
            }
        }
    }
}

pub struct Manager {
    pub(crate) agents: agent::Pool,
    home: PathBuf,
    port: u16,
    /// Set inside the resident Bridge, which sees the proxies; the CLI cannot and does not judge the link.
    links: Option<Arc<Links>>,
    store: Store,
    locks: std::sync::Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
    verified_docs: DocCache,
    /// How long a stop or delete waits for a profile another process is working on. Zero inside the
    /// resident Bridge; the CLI waits briefly so an update or uninstall does not fail on a status poll.
    busy_wait: Duration,
}

impl Manager {
    pub fn new(home: PathBuf, port: u16) -> Self {
        let home = crate::config::absolute_home(home);
        Self {
            store: Store::new(home.clone()),
            agents: Default::default(),
            home,
            port,
            links: None,
            locks: Default::default(),
            verified_docs: Default::default(),
            busy_wait: Duration::ZERO,
        }
    }
    pub fn with_links(mut self, links: Arc<Links>) -> Self {
        self.links = Some(links);
        self
    }
    pub fn waiting_for_busy_profiles(mut self, wait: Duration) -> Self {
        self.busy_wait = wait;
        self
    }
    fn lock(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.locks.lock_or_recover();
        if locks.len() > 64 {
            locks.retain(|k, v| k == id || Arc::strong_count(v) > 1);
        }
        locks.entry(id.into()).or_default().clone()
    }
    fn reserve_port(
        &self,
        profile: &str,
        requested: Option<u16>,
    ) -> Result<ReservedPort<'_>, RpcError> {
        let controller = process::identity(std::process::id())
            .ok_or_else(|| failure("Cannot verify the Bridge process identity"))?;
        let port = self.store.update(|config| {
            config
                .reservations
                .retain(|_, reservation| process::matches(&reservation.controller));
            let mut excluded: std::collections::BTreeSet<u16> = config
                .runtimes
                .values()
                .filter_map(|runtime| {
                    reqwest::Url::parse(&runtime.base_url)
                        .ok()
                        .and_then(|url| url.port())
                })
                .collect();
            excluded.extend(
                config
                    .reservations
                    .values()
                    .map(|reservation| reservation.port),
            );
            let port = choose_port(requested, &excluded)?;
            config
                .reservations
                .insert(profile.into(), PortReservation { port, controller });
            Ok(port)
        })?;
        Ok(ReservedPort {
            store: &self.store,
            profile: profile.into(),
            port,
            armed: true,
        })
    }
    fn overlay_current(&self, record: &RuntimeRecord) -> bool {
        record.bridge_port == Some(self.port)
            && record
                .bridge_executable
                .as_ref()
                .is_some_and(|path| std::path::Path::new(path).is_file())
            && (record.wsl_owner_file.is_none() || record.wsl_keeper.is_some())
    }
    pub fn list(&self) -> Result<Value, RpcError> {
        let config = self.store.read()?;
        Ok(
            json!({"profiles":config.profiles.values().map(Profile::summary).collect::<Vec<_>>(),"defaultProfileId":config.default_profile_id}),
        )
    }
    /// The settings of the runtimes this Bridge starts: the effective value, the Bridge's default, and
    /// whether the user chose one.
    pub fn settings(&self) -> Result<Value, RpcError> {
        let chosen = self.store.read()?.code_mode;
        Ok(
            json!({"codeMode":chosen.unwrap_or(CODE_MODE_DEFAULT),"codeModeDefault":CODE_MODE_DEFAULT,"codeModeChosen":chosen.is_some()}),
        )
    }
    /// `codeMode`: true or false to choose, null to go back to the default. Applies from the next start.
    pub fn save_settings(&self, params: &Value) -> Result<Value, RpcError> {
        let code_mode = match params.get("codeMode") {
            Some(Value::Bool(on)) => Some(*on),
            Some(Value::Null) => None,
            _ => return Err(invalid("codeMode must be true, false or null")),
        };
        self.store.update(|config| {
            config.code_mode = code_mode;
            Ok(())
        })?;
        self.settings()
    }
    pub fn save(&self, profile: Profile, make_default: bool) -> Result<Value, RpcError> {
        self.save_mode(profile, make_default, false)
    }
    pub fn save_new(&self, profile: Profile, make_default: bool) -> Result<Value, RpcError> {
        self.save_mode(profile, make_default, true)
    }
    fn save_mode(
        &self,
        mut profile: Profile,
        make_default: bool,
        create_only: bool,
    ) -> Result<Value, RpcError> {
        profile.validate()?;
        let _operation = self.operation_lock(&profile.id)?;
        let _agent = self.agent_lock(&profile.id)?;
        self.store.update(|config| {
            if create_only && config.profiles.contains_key(&profile.id) {
                return Err(invalid(
                    "This profile id already exists; no profile was changed",
                ));
            }
            // After a reboot or crash the record of a native runtime outlives its processes.
            if config.runtimes.get(&profile.id).is_some_and(ended) {
                config.runtimes.remove(&profile.id);
            }
            if config.runtimes.contains_key(&profile.id) {
                return Err(invalid(
                    "Stop the managed runtime before editing its profile",
                ));
            }
            if let Some(old) = config.profiles.get(&profile.id) {
                profile.preserve_secrets(old);
                // Another OpenCode installation may be another version: its recorded one no longer applies.
                if (old.harness, old.kind, &old.executable, &old.distribution)
                    != (
                        profile.harness,
                        profile.kind,
                        &profile.executable,
                        &profile.distribution,
                    )
                {
                    config.api_versions.remove(&profile.id);
                }
            }
            if make_default || config.default_profile_id.is_none() {
                config.default_profile_id = Some(profile.id.clone());
            }
            config.profiles.insert(profile.id.clone(), profile.clone());
            Ok(json!({"profile":profile.summary()}))
        })
    }
    fn profile(&self, id: &str) -> Result<Profile, RpcError> {
        self.store
            .read()?
            .profiles
            .get(id)
            .cloned()
            .ok_or_else(|| invalid("Unknown runtime profile"))
    }
    fn operation_lock(&self, id: &str) -> Result<storage::FileLock, RpcError> {
        self.try_operation_lock(id)?.ok_or_else(|| {
            invalid("Another operation is already managing this profile; wait for it to finish")
        })
    }
    /// For stop and delete: the lock, waiting up to `busy_wait` for whoever holds it.
    async fn operation_lock_when_free(&self, id: &str) -> Result<storage::FileLock, RpcError> {
        let deadline = tokio::time::Instant::now() + self.busy_wait;
        loop {
            if let Some(lock) = self.try_operation_lock(id)? {
                return Ok(lock);
            }
            if tokio::time::Instant::now() >= deadline {
                return self.operation_lock(id);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    // The short operation lock serializes changes. The second lock lives for as
    // long as a stdio profile is open, even in a different Bridge process.
    fn agent_lock(&self, id: &str) -> Result<storage::FileLock, RpcError> {
        self.try_profile_lock(id, "agent.lock")?.ok_or_else(|| {
            invalid("Stop the managed harness in extension Options before changing its profile")
        })
    }
    fn try_operation_lock(&self, id: &str) -> Result<Option<storage::FileLock>, RpcError> {
        self.try_profile_lock(id, "lock")
    }
    fn try_profile_lock(
        &self,
        id: &str,
        suffix: &str,
    ) -> Result<Option<storage::FileLock>, RpcError> {
        if id.is_empty()
            || id.len() > 64
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            return Err(invalid("Invalid profile id"));
        }
        let directory = self.home.join("runtime");
        std::fs::create_dir_all(&directory)
            .map_err(os_failure("Cannot create runtime directory"))?;
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(directory.join(format!("{id}.{suffix}")))
            .map_err(os_failure("Cannot open profile operation lock"))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(storage::FileLock(file))),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => {
                Err(os_failure("Cannot lock profile operation")(error))
            }
        }
    }
    pub async fn delete(&self, id: &str) -> Result<Value, RpcError> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let _operation = self.operation_lock_when_free(id).await?;
        let profile = self.profile(id)?;
        self.stop_inner(&profile).await?;
        self.store.update(|config| {
            config.profiles.remove(id);
            config.api_versions.remove(id);
            if config.default_profile_id.as_deref() == Some(id) {
                config.default_profile_id = config.profiles.keys().next().cloned();
            }
            Ok(json!({"deleted":true}))
        })
    }
    pub async fn ensure(&self, id: &str, origin: &str) -> Result<Value, RpcError> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let _operation = self.operation_lock(id)?;
        let profile = self.profile(id)?;
        let result = self.ensure_inner(&profile, origin).await;
        Ok(match result {
            Ok(value) => value,
            Err(error) => {
                let owned = if let Some(record) = self.store.read()?.runtimes.get(id) {
                    self.owned(&profile, record).await
                } else {
                    false
                };
                json!({"profileId":id,"directory":profile.directory,"state":"error","owned":owned,"error":error.message})
            }
        })
    }
    async fn ensure_inner(&self, profile: &Profile, origin: &str) -> Result<Value, RpcError> {
        if !profile.harness.opencode() {
            return self.agents.ensure(self, profile).await;
        }
        if profile.kind == Kind::External {
            let url = profile.external_url()?.to_string();
            let found = health(
                &url,
                profile.username.as_deref(),
                profile.password.as_deref(),
                false,
                None,
                &self.verified_docs,
            )
            .await?;
            return Ok(
                json!({"profileId":profile.id,"state":"ready","baseUrl":url.trim_end_matches('/'),"directory":profile.directory,"username":profile.username,"password":profile.password,"version":found.version,"apiVersion":found.api_version,"capabilities":found.capabilities,"owned":false,"attachCommand":attach(&profile.id,&self.home)}),
            );
        }
        if let Some(mut record) = self.store.read()?.runtimes.get(&profile.id).cloned() {
            let inspection = self.inspect(profile, &mut record, None).await?;
            if inspection.listener {
                if !self.overlay_current(&record) {
                    return Err(failure(
                        "The managed runtime needs its browser MCP configuration refreshed (Bridge endpoint or owned WSL keeper). Stop this profile in Options, then start it again. The existing runtime was left running.",
                    ));
                }
                let found = health(
                    &record.base_url,
                    Some(&record.username),
                    Some(&record.password),
                    true,
                    record.api_version,
                    &self.verified_docs,
                )
                .await?;
                record.version = Some(found.version);
                record.api_version = Some(found.api_version);
                record.capabilities = Some(found.capabilities);
                browser_mcp(profile, &record).await?;
                self.persist_changed(&record)?;
                return Ok(info(profile, &record, "ready", true, &self.home));
            }
            if inspection.owned {
                return Err(failure(
                    "The owned runtime is running but its listener cannot be verified; stop it before retrying",
                ));
            }
            if profile.kind == Kind::Wsl
                && !matches!(inspection.state, WslState::NotStarted | WslState::Stopped)
            {
                return Err(failure(format!(
                    "{}: WSL ownership could not be verified; its record was retained. Run diagnose.cmd in the installation folder.",
                    diagnostics::wsl_probe_reason(inspection.probe_code)
                )));
            }
            if profile.kind == Kind::Wsl && self.terminate_wsl(profile, &record).await.is_none() {
                return Err(failure(
                    "Cannot safely stop the previous WSL interop keeper; retry Stop",
                ));
            }
            self.store.update(|config| {
                config.runtimes.remove(&profile.id);
                Ok(())
            })?;
            self.remove_wsl_markers(&record);
        }
        // The version query and WSL preflight are independent. Start the keeper
        // only after preflight succeeds and the API options have been selected.
        let prepare = || async {
            if profile.kind != Kind::Wsl {
                return Ok(None);
            }
            let instance = uuid::Uuid::new_v4().simple().to_string();
            self.prepare_keeper(profile, &instance).await.map(Some)
        };
        let version = async {
            // An unanswered query is not a v1 answer. Retry before using the last known API.
            match probe_cli_version(profile).await {
                Some(found) => Some(found),
                None => probe_cli_version(profile).await,
            }
            .map(|(_, api)| api)
        };
        let (keeper, probed) = tokio::join!(prepare(), version);
        let keeper = keeper?;
        let choice = choose_api(
            probed,
            self.store.read()?.api_versions.get(&profile.id).copied(),
        );
        if choice.guessed() {
            tracing::warn!(profile_id = %profile.id, choice = ?choice, "OpenCode version check did not answer; start options are guessed");
        }
        match self.launch(profile, origin, choice, None, keeper).await? {
            Started::Ready(value) => Ok(value),
            Started::Restart(restart) => {
                match self
                    .launch(profile, origin, choice, Some(restart), prepare().await?)
                    .await?
                {
                    Started::Ready(value) => Ok(value),
                    Started::Restart(_) => Err(failure(
                        "OpenCode did not start with either API version's options",
                    )),
                }
            }
        }
    }
    /// One start with the options of `choice`, or of `restart` on the single retry. Only a guessed first
    /// start may ask for that retry: when its server reports the other API version, or exits before answering.
    async fn launch(
        &self,
        profile: &Profile,
        origin: &str,
        choice: ApiChoice,
        restart: Option<Restart>,
        keeper: Option<interop::PendingOwner>,
    ) -> Result<Started, RpcError> {
        let api = restart.map_or(choice.api(), Restart::api);
        let may_restart = choice.guessed() && restart.is_none();
        let mut reservation = self.reserve_port(&profile.id, profile.port)?;
        let port = reservation.port;
        let instance = keeper
            .as_ref()
            .map(|pending| pending.instance.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        let password = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let executable = profile
            .executable
            .as_deref()
            .ok_or_else(|| invalid("Missing OpenCode executable"))?;
        // Without a version answer the health check detects the version instead of assuming the guess.
        let known_api = (!choice.guessed()).then_some(api);
        let api_guess = api_warning(choice, restart);
        let mut env = profile.env.clone().unwrap_or_default();
        env.insert("OPENCODE_SERVER_USERNAME".into(), "opencode".into());
        env.insert("OPENCODE_SERVER_PASSWORD".into(), password.clone());
        env.insert("AGENT_BROWSER_RUNTIME_ID".into(), instance.clone());
        // Read at each launch, so a changed setting applies from the next start and survives a Bridge restart.
        let server_key = self.overlay_for(
            profile,
            &mut env,
            api,
            self.store.read()?.code_mode.unwrap_or(CODE_MODE_DEFAULT),
        )?;
        let mut serve_args = vec![
            "serve".into(),
            "--hostname".into(),
            "127.0.0.1".into(),
            "--port".into(),
            port.to_string(),
            "--cors".into(),
            origin.into(),
        ];
        if api == ApiVersion::V1 {
            serve_args.push("--pure".into());
        }
        let mut record = if profile.kind == Kind::Wsl {
            let keeper = keeper.ok_or_else(|| failure("Missing WSL keeper preflight"))?;
            let mut command = vec![executable.into()];
            command.extend(serve_args);
            let mut launched = self
                .launch_wsl(profile, port, keeper, password, env, command)
                .await?;
            launched.api_version = known_api;
            launched.api_guess = api_guess;
            launched
        } else {
            let (program, args) = native_command(executable, serve_args);
            let launcher = process::spawn(&program, &args, Some(&profile.directory), &env).map_err(os_failure("Cannot launch OpenCode; check the executable, working directory, and environment"))?;
            RuntimeRecord {
                profile_id: profile.id.clone(),
                instance,
                base_url: format!("http://127.0.0.1:{port}"),
                username: "opencode".into(),
                password,
                launcher,
                server: None,
                wsl_owner_file: None,
                version: None,
                api_version: known_api,
                api_guess,
                capabilities: None,
                bridge_port: Some(self.port),
                bridge_executable: std::env::current_exe()
                    .ok()
                    .map(|path| path.to_string_lossy().into_owned()),
                wsl_keeper: None,
                mcp_server: None,
            }
        };
        // Recorded only when it is not the usual one, so a native launch writes the record it always did.
        record.mcp_server = (server_key != NATIVE_SERVER).then(|| server_key.to_string());
        // Atomically persist the runtime record and drop its port reservation in one lock+write cycle.
        if let Err(error) = self.store.update(|config| {
            config.reservations.remove(&profile.id);
            if let Some(api) = record.api_version {
                config.api_versions.insert(record.profile_id.clone(), api);
            }
            config
                .runtimes
                .insert(record.profile_id.clone(), record.clone());
            Ok(())
        }) {
            self.terminate(profile, &record).await;
            return Err(error);
        }
        reservation.disarm();
        drop(reservation);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        // The last readiness check that failed. Without it every start failure read the same.
        let mut last_check = LastCheck::default();
        let mut mcp = McpStartup::default();
        let mut polls = 0u32;
        let ended_early = loop {
            let inspection = match self.inspect(profile, &mut record, Some(deadline)).await {
                Ok(value) => value,
                Err(error) => {
                    let _ = self.stop_inner(profile).await;
                    return Err(error);
                }
            };
            if inspection.listener {
                match health(
                    &record.base_url,
                    Some(&record.username),
                    Some(&record.password),
                    true,
                    record.api_version,
                    &self.verified_docs,
                )
                .await
                {
                    Ok(found) if may_restart && found.api_version != api => {
                        tracing::warn!(profile_id = %profile.id, started = ?api, reported = ?found.api_version, "OpenCode reported another API version than its guessed start options; restarting once");
                        self.stop_inner(profile).await?;
                        return Ok(Started::Restart(Restart::Reported(found.api_version)));
                    }
                    Ok(found) => {
                        last_check.passed(Check::Http);
                        record.version = Some(found.version);
                        record.api_version = Some(found.api_version);
                        record.capabilities = Some(found.capabilities);
                        let remaining =
                            deadline.saturating_duration_since(tokio::time::Instant::now());
                        match tokio::time::timeout(
                            remaining,
                            mcp.poll(profile, &record, self.links.as_deref()),
                        )
                        .await
                        {
                            // The proxy answers OpenCode before it has reached this Bridge; a tool call needs both.
                            Ok(Ok(()))
                                if self
                                    .links
                                    .as_ref()
                                    .is_some_and(|links| !links.has(&record.instance)) =>
                            {
                                last_check.failed(Check::Mcp, MCP_UNLINKED.into())
                            }
                            Ok(Ok(())) => {
                                self.persist(&record)?;
                                tracing::info!(profile_id = %profile.id, api_version = ?record.api_version, "OpenCode HTTP and browser MCP ready");
                                return Ok(Started::Ready(info(
                                    profile, &record, "ready", true, &self.home,
                                )));
                            }
                            Ok(Err(error)) => last_check.failed(Check::Mcp, error.message),
                            Err(_) => last_check.failed(Check::Mcp, MCP_UNFINISHED.into()),
                        }
                    }
                    Err(error) => last_check.failed(Check::Http, error.message),
                }
            }
            if profile.kind == Kind::Wsl
                && matches!(inspection.state, WslState::Stopped | WslState::NotStarted)
            {
                break true;
            }
            // A listener is only adopted through its live launcher, so once the launcher has
            // positively exited without a recorded server nothing can become ready any more.
            if profile.kind != Kind::Wsl && ended(&record) {
                break true;
            }
            if tokio::time::Instant::now() >= deadline {
                break false;
            }
            polls = polls.saturating_add(1);
            if profile.kind == Kind::Wsl {
                wait_for_wsl_probe(polls, inspection.listener, || wsl_forwarder(&record)).await;
            } else {
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        };
        let cleaned = self.stop_inner(profile).await.inspect_err(|err| tracing::warn!(profile_id = %profile.id, error = %err.message, "cleanup after failed ensure failed")).is_ok();
        // v2 refuses v1's `--pure` and exits at once, so a wrong guess may never answer the health check.
        if may_restart && ended_early && cleaned {
            let other = if api == ApiVersion::V1 {
                ApiVersion::V2
            } else {
                ApiVersion::V1
            };
            tracing::warn!(profile_id = %profile.id, started = ?api, "OpenCode exited with guessed start options; restarting once with the other API version's options");
            return Ok(Started::Restart(Restart::Exited(other)));
        }
        if ended_early {
            return Err(failure(with_last_check(
                "OpenCode exited before its server became ready. Check the executable/version, port, directory, and environment.",
                last_check.reason(),
            )));
        }
        Err(failure(with_last_check(
            "OpenCode HTTP and browser MCP did not become ready within 60 seconds. Check the executable/version, port, WSL localhost forwarding, directory, and environment.",
            last_check.reason(),
        )))
    }
    fn persist(&self, record: &RuntimeRecord) -> Result<(), RpcError> {
        self.store.update(|config| {
            // Only a version the CLI or the server answered: a guessed start has none until its health check.
            if let Some(api) = record.api_version {
                config.api_versions.insert(record.profile_id.clone(), api);
            }
            config
                .runtimes
                .insert(record.profile_id.clone(), record.clone());
            Ok(())
        })
    }
    /// Status polls and doctor run every few seconds: they publish runtime.json only when the record differs.
    fn persist_changed(&self, record: &RuntimeRecord) -> Result<(), RpcError> {
        let unchanged = self
            .store
            .read()?
            .runtimes
            .get(&record.profile_id)
            .is_some_and(|stored| {
                serde_json::to_value(stored).ok() == serde_json::to_value(record).ok()
            });
        if unchanged {
            Ok(())
        } else {
            self.persist(record)
        }
    }
    #[cfg(test)]
    fn overlay(
        &self,
        profile: &Profile,
        env: &mut BTreeMap<String, String>,
    ) -> Result<(), RpcError> {
        self.overlay_for(profile, env, ApiVersion::V1, false)
            .map(|_| ())
    }
    /// Writes the browser MCP server into the runtime's config overlay and returns the key it used:
    /// `agentbrowser` with Code Mode for v2 when `code_mode` is on, `browser` with native tools otherwise.
    fn overlay_for(
        &self,
        profile: &Profile,
        env: &mut BTreeMap<String, String>,
        api: ApiVersion,
        code_mode: bool,
    ) -> Result<&'static str, RpcError> {
        let code_mode = code_mode && api == ApiVersion::V2;
        let existing = env
            .get("OPENCODE_CONFIG_CONTENT")
            .cloned()
            .or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok());
        let mut overlay: Value = existing
            .map(|text| {
                serde_json::from_str(&text)
                    .map_err(|_| invalid("OPENCODE_CONFIG_CONTENT must be a JSON object"))
            })
            .transpose()?
            .unwrap_or_else(|| json!({}));
        let object = overlay
            .as_object_mut()
            .ok_or_else(|| invalid("OPENCODE_CONFIG_CONTENT must be a JSON object"))?;
        let mcp = object
            .entry("mcp")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or_else(|| invalid("OPENCODE_CONFIG_CONTENT.mcp must be an object"))?;
        let exe = std::env::current_exe()
            .map_err(|_| failure("Cannot resolve the Bridge executable"))?
            .to_string_lossy()
            .into_owned();
        let exe = if profile.kind == Kind::Wsl {
            process::windows_to_wsl(&exe).ok_or_else(|| {
                invalid("The Bridge executable must be on a Windows drive for WSL profiles")
            })?
        } else {
            exe
        };
        // The proxy names this launch so the server can bind a guarded panel request.
        let runtime_id = env.get("AGENT_BROWSER_RUNTIME_ID").cloned();
        // A serve started by the proxy must not keep this profile's variables (see PROFILE_ENV_KEYS).
        // Keys the Bridge already has are not listed: the proxy cannot restore their original value.
        let added: Vec<&str> = profile
            .env
            .iter()
            .flatten()
            .map(|(key, _)| key.as_str())
            .filter(|key| *key != "OPENCODE_CONFIG_CONTENT" && std::env::var_os(key).is_none())
            .collect();
        let mcp_env = mcp_environment(
            &self.home,
            self.port,
            runtime_id.as_deref(),
            &added,
            profile.kind == Kind::Wsl,
            code_mode,
        );
        let key = if api == ApiVersion::V2 {
            let servers = mcp
                .entry("servers")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .ok_or_else(|| invalid("OPENCODE_CONFIG_CONTENT.mcp.servers must be an object"))?;
            if code_mode {
                // Code Mode under its own name: OpenCode describes a server named `browser` as its own
                // desktop-app browser (2.4.5 and 2.5.1). The `browser` entry the installer wrote into the
                // user's own settings, or an inherited overlay's, would be a second copy of the same tools
                // next to it. Only a whole entry with `disabled: true` turns it off; a partial one is
                // ignored (2.5.1, measured 2026-12-11).
                servers.insert(
                    NATIVE_SERVER.into(),
                    json!({"type":"local","command":[&exe,"mcp"],"disabled":true}),
                );
                servers.insert(crate::mcp::CODE_MODE_SERVER.into(), json!({"type":"local","command":[exe,"mcp"],"environment":mcp_env,"disabled":false,"codemode":true}));
                crate::mcp::CODE_MODE_SERVER
            } else {
                // Native tools: in Code Mode OpenCode hides the tool schemas and describes `browser` as its own browser.
                servers.insert(NATIVE_SERVER.into(), json!({"type":"local","command":[exe,"mcp"],"environment":mcp_env,"disabled":false,"codemode":false}));
                NATIVE_SERVER
            }
        } else {
            mcp.insert(
                NATIVE_SERVER.into(),
                json!({"type":"local","command":[exe,"mcp"],"environment":mcp_env,"enabled":true}),
            );
            NATIVE_SERVER
        };
        env.insert("OPENCODE_CONFIG_CONTENT".into(), overlay.to_string());
        Ok(key)
    }
    async fn inspect(
        &self,
        profile: &Profile,
        record: &mut RuntimeRecord,
        start_deadline: Option<tokio::time::Instant>,
    ) -> Result<Inspection, RpcError> {
        if profile.kind == Kind::Wsl {
            let code = inspect_listener(start_deadline, |limit| {
                wsl_control_with_timeout(profile, record, "inspect", limit)
            })
            .await;
            let state = wsl_state_code(code, &record.launcher);
            return Ok(Inspection {
                owned: matches!(code, Some(0 | 20)),
                listener: code == Some(0) && wsl_forwarder(record).await,
                state,
                probe_code: code,
            });
        }
        let owned = self.owned(profile, record).await;
        let listener = owned && self.verify_listener(profile, record).await?;
        Ok(Inspection {
            owned,
            listener,
            state: if owned {
                WslState::Running
            } else {
                WslState::Stopped
            },
            probe_code: None,
        })
    }
    async fn owned(&self, profile: &Profile, record: &RuntimeRecord) -> bool {
        if profile.kind == Kind::Wsl {
            wsl_control(profile, record, "check").await
        } else {
            record.server.as_ref().is_some_and(process::matches)
                || process::matches(&record.launcher)
        }
    }
    async fn verify_listener(
        &self,
        profile: &Profile,
        record: &mut RuntimeRecord,
    ) -> Result<bool, RpcError> {
        if !self.listener_owned(profile, record).await {
            return Ok(false);
        }
        // The listener's identity is cleanup data, even when the health endpoint fails.
        self.persist_changed(record)?;
        Ok(true)
    }
    async fn listener_owned(&self, profile: &Profile, record: &mut RuntimeRecord) -> bool {
        #[cfg(windows)]
        {
            let _ = profile;
            let Some(port) = reqwest::Url::parse(&record.base_url)
                .ok()
                .and_then(|url| url.port())
            else {
                return false;
            };
            // Another process may hold the same port number on another address: take the row
            // that is the recorded server, or else one started by our launcher.
            let listeners = process::listeners(port);
            let known = listeners.iter().find(|listener| {
                record.server.as_ref().is_some_and(|server| {
                    server.pid == listener.pid
                        && server.created == listener.created
                        && server.image == listener.image
                })
            });
            let Some(listener) = known.or_else(|| {
                listeners
                    .iter()
                    .find(|listener| process::descendant(listener, &record.launcher))
            }) else {
                return false;
            };
            record.server = Some(listener.clone());
            true
        }
        #[cfg(not(windows))]
        {
            let _ = profile;
            process::matches(&record.launcher)
        }
    }
    async fn terminate_wsl(&self, profile: &Profile, record: &RuntimeRecord) -> Option<bool> {
        let stopped = self.terminate_wsl_process(profile, record).await?;
        if let Some(keeper) = &record.wsl_keeper
            && record.wsl_owner_file.as_deref() != Some(&keeper.owner_file)
        {
            let mut keeper_record = record.clone();
            keeper_record.launcher = keeper.launcher.clone();
            keeper_record.wsl_owner_file = Some(keeper.owner_file.clone());
            keeper_record.wsl_keeper = None;
            return Some(self.terminate_wsl_process(profile, &keeper_record).await? || stopped);
        }
        Some(stopped)
    }
    async fn terminate_wsl_process(
        &self,
        profile: &Profile,
        record: &RuntimeRecord,
    ) -> Option<bool> {
        // Revoke before inspecting: a delayed WSL launch can publish ownership
        // after a timeout or after its Windows launcher has already exited.
        let revoked = self.revoke_wsl_permit(record);
        let mut stopped = false;
        let mut running = 0;
        // A pending owner is a launch in progress, including during persistence failure.
        for _ in 0..20 {
            match wsl_state(profile, record).await {
                WslState::NotStarted if !revoked => break,
                WslState::NotStarted | WslState::Stopped => {
                    process::terminate(&record.launcher);
                    return Some(stopped);
                }
                WslState::Running => {
                    stopped |= wsl_control(profile, record, wsl_stop_mode(running)).await;
                    running += 1;
                }
                WslState::Starting => {}
                WslState::Unknown => break,
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        None
    }
    async fn terminate(&self, profile: &Profile, record: &RuntimeRecord) -> bool {
        if profile.kind == Kind::Wsl {
            return self.terminate_wsl(profile, record).await.unwrap_or(false);
        }
        // The Bridge itself can be inside the tree: an MCP proxy of this runtime starts a
        // resident serve when none answers. It must survive the runtime it manages.
        let mut spare: Vec<String> = record.bridge_executable.iter().cloned().collect();
        if let Ok(current) = std::env::current_exe() {
            spare.push(current.to_string_lossy().into_owned());
        }
        let stopped = process::terminate_tree(&record.launcher, &spare);
        record
            .server
            .as_ref()
            .is_some_and(|server| process::terminate_tree(server, &spare))
            || stopped
    }
    async fn stop_inner(&self, profile: &Profile) -> Result<Value, RpcError> {
        if !profile.harness.opencode() {
            if self.agents.get(&profile.id).is_none() {
                let _agent = self.agent_lock(&profile.id)?;
                return Ok(json!({"stopped":false}));
            }
            return self.agents.stop(&profile.id).await;
        }
        if profile.kind == Kind::External {
            return Ok(json!({"stopped":false}));
        }
        let Some(record) = self.store.read()?.runtimes.get(&profile.id).cloned() else {
            return Ok(json!({"stopped":false}));
        };
        if profile.kind == Kind::Wsl {
            if let Some(stopped) = self.terminate_wsl(profile, &record).await {
                self.store.update(|config| {
                    config.runtimes.remove(&profile.id);
                    Ok(())
                })?;
                self.remove_wsl_markers(&record);
                return Ok(json!({"stopped": stopped}));
            }
            // A distribution that was unregistered cannot hold a process any more. Without this its record
            // could never be stopped or deleted, and it blocked update and uninstall.
            if wsl_distribution_unregistered(profile).await {
                self.store.update(|config| {
                    config.runtimes.remove(&profile.id);
                    Ok(())
                })?;
                self.remove_wsl_markers(&record);
                return Ok(json!({"stopped": false, "reason": "distribution-unregistered"}));
            }
            let code = wsl_control_status(profile, &record, "state").await;
            return Err(failure(format!(
                "{}: Cannot confirm the WSL runtime stopped; ownership record was retained. Run diagnose.cmd in the installation folder.",
                diagnostics::wsl_probe_reason(code)
            )));
        }
        let stopped = self.terminate(profile, &record).await;
        for _ in 0..20 {
            if !self.owned(profile, &record).await {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if self.owned(profile, &record).await {
            return Err(failure(
                "Owned OpenCode process could not be stopped; ownership record was retained",
            ));
        }
        self.store.update(|config| {
            config.runtimes.remove(&profile.id);
            Ok(())
        })?;
        Ok(json!({"stopped":stopped}))
    }
    pub async fn stop(&self, id: &str) -> Result<Value, RpcError> {
        let lock = self.lock(id);
        let _guard = lock.lock().await;
        let _operation = self.operation_lock_when_free(id).await?;
        self.stop_inner(&self.profile(id)?).await
    }
    pub async fn stop_all(&self) -> Result<Value, RpcError> {
        let config = self.store.read()?;
        let skipped: Vec<_> = config
            .profiles
            .values()
            .filter(|profile| profile.kind == Kind::External)
            .map(|profile| profile.id.clone())
            .collect();
        let mut stopped = Vec::new();
        let mut errors = Vec::new();
        for id in config.runtimes.keys().chain(self.agents.ids().iter()) {
            if skipped.contains(id) {
                continue;
            }
            match self.stop(id).await {
                Ok(result) if result["stopped"] == true => stopped.push(id.clone()),
                Ok(_) => {}
                Err(error) => errors.push(json!({"profileId":id,"message":error.message})),
            }
        }
        Ok(json!({"stoppedProfiles":stopped,"skippedExternal":skipped,"errors":errors}))
    }
    /// Integration tests: store a profile and a runtime record owned by this test process.
    #[doc(hidden)]
    pub fn record_runtime_for_tests(
        &self,
        profile: Value,
        instance: &str,
        base_url: &str,
    ) -> Result<(), RpcError> {
        self.record_for_tests(profile, instance, base_url, None)
    }
    #[doc(hidden)]
    pub fn record_v2_runtime_for_tests(
        &self,
        profile: Value,
        instance: &str,
        base_url: &str,
    ) -> Result<(), RpcError> {
        self.record_for_tests(profile, instance, base_url, Some(ApiVersion::V2))
    }
    fn record_for_tests(
        &self,
        profile: Value,
        instance: &str,
        base_url: &str,
        api_version: Option<ApiVersion>,
    ) -> Result<(), RpcError> {
        let profile: Profile =
            serde_json::from_value(profile).map_err(|_| invalid("Invalid test profile"))?;
        let identity = process::identity(std::process::id())
            .ok_or_else(|| failure("Cannot identify test process"))?;
        let record = RuntimeRecord {
            profile_id: profile.id.clone(),
            instance: instance.into(),
            base_url: base_url.into(),
            username: "opencode".into(),
            password: "test".into(),
            launcher: identity,
            server: None,
            wsl_owner_file: None,
            version: None,
            api_version,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(self.port),
            bridge_executable: None,
            wsl_keeper: None,
            mcp_server: None,
        };
        self.store.update(|config| {
            config.profiles.insert(profile.id.clone(), profile);
            Ok(())
        })?;
        self.persist(&record)
    }

    /// The runtime launched as `instance`, read from the store without any HTTP call.
    pub fn runtime_of(&self, instance: &str) -> Result<RuntimeRef, RpcError> {
        let config = self.store.read()?;
        let record = config
            .runtimes
            .values()
            .find(|record| record.instance == instance)
            .cloned()
            .ok_or_else(|| {
                invalid("This MCP proxy does not belong to the current runtime launch")
            })?;
        let wsl = config
            .profiles
            .get(&record.profile_id)
            .is_some_and(|profile| profile.kind == Kind::Wsl);
        Ok(RuntimeRef {
            profile_id: record.profile_id.clone(),
            wsl,
            record,
        })
    }

    /// Sessions of one directory that are not idle, read from the runtime itself.
    pub async fn busy_in(
        &self,
        runtime: &RuntimeRef,
        directory: &str,
    ) -> Result<Vec<String>, RpcError> {
        let record = &runtime.record;
        let is_v2 = record.api_version == Some(ApiVersion::V2);
        let mut url = reqwest::Url::parse(&format!(
            "{}/{}",
            record.base_url.trim_end_matches('/'),
            if is_v2 {
                "api/session/active"
            } else {
                "session/status"
            }
        ))
        .map_err(|_| failure("Invalid managed runtime URL"))?;
        if !is_v2 {
            url.query_pairs_mut().append_pair("directory", directory);
        }
        let response = http_client(&record.base_url)?
            .get(url)
            .basic_auth(&record.username, Some(&record.password))
            .send()
            .await
            .map_err(|_| failure("Cannot read the runtime's session status"))?;
        if !response.status().is_success() {
            return Err(failure("The runtime refused the session status request"));
        }
        let json = limited_json(response, 1 << 20).await?;
        if is_v2 {
            busy_from_v2(&json)
        } else {
            busy_from(&json)
        }
    }

    /// The parent of a session on a profile's OpenCode v2: `None` for a root session, and for a
    /// session that server does not have. v1 never names the calling session, so it is not asked.
    pub async fn session_parent(
        &self,
        profile_id: &str,
        session: &str,
    ) -> Result<Option<String>, RpcError> {
        let (base, username, password) = {
            let config = self.store.read()?;
            match config.runtimes.get(profile_id) {
                Some(record) if record.api_version == Some(ApiVersion::V2) => (
                    record.base_url.clone(),
                    Some(record.username.clone()),
                    Some(record.password.clone()),
                ),
                Some(_) => return Err(failure("This runtime does not report session parents")),
                None => {
                    let profile = config
                        .profiles
                        .get(profile_id)
                        .ok_or_else(|| invalid("Unknown runtime profile"))?;
                    if profile.kind != Kind::External {
                        return Err(failure("This profile's OpenCode is not running"));
                    }
                    (
                        profile.external_url()?.to_string(),
                        profile.username.clone(),
                        profile.password.clone(),
                    )
                }
            }
        };
        let mut url =
            reqwest::Url::parse(&base).map_err(|_| failure("Invalid managed runtime URL"))?;
        // The id comes from an MCP client: it travels as one path segment, never as raw text.
        url.path_segments_mut()
            .map_err(|_| failure("Invalid managed runtime URL"))?
            .pop_if_empty()
            .extend(["api", "session", session]);
        let mut request = http_client(&base)?.get(url);
        if let Some(password) = password.filter(|value| !value.is_empty()) {
            request = request.basic_auth(
                username.unwrap_or_else(|| "opencode".into()),
                Some(password),
            );
        }
        let response = request
            .send()
            .await
            .map_err(|_| failure("Cannot read the session from the runtime"))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err(failure("The runtime refused the session request"));
        }
        let json = limited_json(response, 1 << 20).await?;
        let info = json
            .get("data")
            .filter(|data| data.is_object())
            .ok_or_else(|| failure("The runtime's session reply is not a session"))?;
        Ok(info["parentID"]
            .as_str()
            .filter(|parent| !parent.is_empty())
            .map(String::from))
    }

    /// Sessions that are not idle on the v2 runtime launched as `instance`, in any directory.
    pub async fn active_sessions(&self, instance: &str) -> Result<(String, Vec<String>), RpcError> {
        let runtime = self.runtime_of(instance)?;
        if runtime.record.api_version != Some(ApiVersion::V2) {
            return Err(failure("This runtime does not list active sessions"));
        }
        let busy = self.busy_in(&runtime, "").await?;
        Ok((runtime.profile_id, busy))
    }

    /// Busy sessions of one OpenCode directory on the runtime launched as `instance`.
    /// A proxy from an earlier launch finds no record and gets an error.
    pub async fn busy_sessions(
        &self,
        instance: &str,
        directory: &str,
    ) -> Result<RuntimeSessions, RpcError> {
        let runtime = self.runtime_of(instance)?;
        let busy = self.busy_in(&runtime, directory).await?;
        Ok(RuntimeSessions {
            profile_id: runtime.profile_id,
            wsl: runtime.wsl,
            busy,
        })
    }

    pub async fn status(&self, id: &str) -> Result<Value, RpcError> {
        self.status_with_target(id).await.map(|(value, _)| value)
    }

    async fn status_with_target(
        &self,
        id: &str,
    ) -> Result<(Value, Option<(String, Option<String>, Option<String>)>), RpcError> {
        let profile = self.profile(id)?;
        let lock = self.lock(id);
        let Ok(_guard) = lock.try_lock() else {
            return Ok((starting(id, &profile), None));
        };
        let Some(_operation) = self.try_operation_lock(id)? else {
            return Ok((starting(id, &profile), None));
        };
        let profile = self.profile(id)?; // Re-read under the cross-process lock before persisting ownership.
        if !profile.harness.opencode() {
            return Ok((self.agents.get(id).map(|a|a.info()).unwrap_or_else(||json!({"profileId":id,"harness":profile.harness,"state":"stopped","directory":profile.directory,"owned":false})),None));
        }
        if profile.kind == Kind::External {
            let url = profile.external_url()?.to_string();
            return Ok(
                match health(
                    &url,
                    profile.username.as_deref(),
                    profile.password.as_deref(),
                    false,
                    None,
                    &self.verified_docs,
                )
                .await
                {
                    Ok(found) => (
                        json!({"profileId":id,"state":"ready","baseUrl":url.trim_end_matches('/'),"directory":profile.directory,"version":found.version,"apiVersion":found.api_version,"capabilities":found.capabilities,"owned":false}),
                        Some((url, profile.username.clone(), profile.password.clone())),
                    ),
                    Err(error) => (
                        json!({"profileId":id,"state":"error","directory":profile.directory,"owned":false,"error":error.message}),
                        None,
                    ),
                },
            );
        }
        if let Some(mut record) = self.store.read()?.runtimes.get(id).cloned() {
            let inspection = self.inspect(&profile, &mut record, None).await?;
            match inspection.state {
                WslState::Starting => {
                    let mut value = info(&profile, &record, "starting", false, &self.home);
                    value["wslProbe"] =
                        json!({"reason":"WSL_START_PENDING","exitCode":inspection.probe_code});
                    return Ok((value, None));
                }
                WslState::Unknown => {
                    let mut value = info(&profile, &record, "error", false, &self.home);
                    value["owned"] = json!(false);
                    value["error"] = json!(format!(
                        "{}; ownership record was retained",
                        diagnostics::wsl_probe_reason(inspection.probe_code)
                    ));
                    value["wslProbe"] = json!({"reason":diagnostics::wsl_probe_reason(inspection.probe_code),"exitCode":inspection.probe_code});
                    return Ok((value, None));
                }
                _ => {}
            }
            if inspection.listener {
                if !self.overlay_current(&record) {
                    let mut value = info(&profile, &record, "error", false, &self.home);
                    value["reason"] = json!("OVERLAY_OUTDATED");
                    value["error"] = json!(
                        "Bridge MCP configuration changed. Stop this profile in Options, then start it again; its existing runtime was left running."
                    );
                    return Ok((value, None));
                }
                if let Ok(found) = health(
                    &record.base_url,
                    Some(&record.username),
                    Some(&record.password),
                    true,
                    record.api_version,
                    &self.verified_docs,
                )
                .await
                {
                    record.version = Some(found.version);
                    record.api_version = Some(found.api_version);
                    record.capabilities = Some(found.capabilities);
                    let _ = self.persist_changed(&record);
                    let target = (
                        record.base_url.clone(),
                        Some(record.username.clone()),
                        Some(record.password.clone()),
                    );
                    // All state mutations are finished; drop both profile and cross-process locks before the
                    // read-only MCP HTTP probe so Stop/Save/CLI stop-all are never blocked behind a slow /mcp.
                    drop(_operation);
                    drop(_guard);
                    if browser_mcp_with_timeout(&profile, &record, Duration::from_secs(5))
                        .await
                        .is_ok()
                    {
                        return Ok((
                            info(&profile, &record, "ready", false, &self.home),
                            Some(target),
                        ));
                    }
                    let mut value = info(&profile, &record, "error", false, &self.home);
                    value["httpReady"] = json!(true);
                    value["error"] =
                        json!("OpenCode HTTP is available but browser MCP is not ready");
                    return Ok((value, Some(target)));
                }
                let mut value = info(&profile, &record, "error", false, &self.home);
                value["error"] = json!(
                    "Owned runtime failed its authenticated HTTP or browser MCP readiness check"
                );
                return Ok((value, None));
            }
            if inspection.owned {
                let mut value = info(&profile, &record, "error", false, &self.home);
                value["error"] = json!(
                    "Owned process is running, but its listener ownership cannot be verified"
                );
                return Ok((value, None));
            }
            self.forget_ended(&profile, &record, &inspection.state)
                .await;
        }
        Ok((
            json!({"profileId":id,"state":"stopped","directory":profile.directory,"owned":false}),
            None,
        ))
    }
    /// Drops a record once nothing it owns is left, so a reboot does not keep blocking profile
    /// edits. WSL only on a confirmed Stopped/NotStarted state (its keeper is stopped first);
    /// an unknown state never reaches this and keeps the record.
    async fn forget_ended(&self, profile: &Profile, record: &RuntimeRecord, state: &WslState) {
        let confirmed = if profile.kind == Kind::Wsl {
            matches!(state, WslState::NotStarted | WslState::Stopped)
                && self.terminate_wsl(profile, record).await.is_some()
        } else {
            ended(record)
        };
        if !confirmed {
            return;
        }
        let removed = self.store.update(|config| {
            if config
                .runtimes
                .get(&profile.id)
                .is_some_and(|stored| stored.instance == record.instance)
            {
                config.runtimes.remove(&profile.id);
            }
            Ok(())
        });
        match removed {
            Ok(()) => self.remove_wsl_markers(record),
            Err(error) => {
                tracing::warn!(profile_id = %profile.id, error = %error.message, "cannot remove the record of an ended runtime")
            }
        }
    }
    /// Extension-only connection discovery. Never launches a stopped runtime;
    /// ordinary status and doctor continue to omit credentials.
    pub async fn connection_status(&self, id: &str) -> Result<Value, RpcError> {
        let mut value = self.status(id).await?;
        if value["state"] == "ready" && value.get("harness").is_none() {
            let config = self.store.read()?;
            let profile = config
                .profiles
                .get(id)
                .ok_or_else(|| invalid("Unknown runtime profile"))?;
            if profile.kind == Kind::External {
                if value["baseUrl"] != profile.external_url()?.as_str().trim_end_matches('/') {
                    return Err(invalid("Profile changed during connection discovery"));
                }
                value["username"] = json!(profile.username);
                value["password"] = json!(profile.password);
            } else if let Some(record) = config
                .runtimes
                .get(id)
                .filter(|r| value["baseUrl"] == r.base_url)
            {
                value["username"] = json!(record.username);
                value["password"] = json!(record.password);
            } else {
                return Err(invalid("Runtime changed during connection discovery"));
            }
        }
        Ok(value)
    }

    pub async fn doctor(&self, id: Option<&str>) -> Result<Value, RpcError> {
        // One profile that cannot be read or inspected gets an error entry; it never hides the others' checks.
        let mut profile_errors = Vec::new();
        let ids: Vec<_> = match (id, self.store.read()) {
            (Some(id), _) => vec![id.to_string()],
            (None, Ok(config)) => config.profiles.keys().cloned().collect(),
            (None, Err(error)) => {
                profile_errors
                    .push(json!({"id":"profiles","status":"error","message":error.message}));
                vec![]
            }
        };
        let bridge = crate::mcp::client::probe_authenticated(&self.home, self.port).await;
        let bridge_check = if bridge {
            json!({"id":"bridge","status":"ok","message":format!("Authenticated Bridge {} · 127.0.0.1:{}",env!("CARGO_PKG_VERSION"),self.port)})
        } else if crate::mcp::client::probe(self.port).await {
            json!({"id":"bridge","status":"warning","reason":"query_authentication_failed","message":format!("Bridge is listening at 127.0.0.1:{}, but authentication failed; verify data home and pairing credentials",self.port)})
        } else if matches!(
            tokio::time::timeout(
                Duration::from_millis(500),
                tokio::net::TcpStream::connect(("127.0.0.1", self.port))
            )
            .await,
            Ok(Ok(_))
        ) {
            json!({"id":"bridge","status":"warning","reason":"connection_failed","message":format!("Port 127.0.0.1:{} is occupied by another process (not AgentBrowser Bridge); doctor did not start it",self.port)})
        } else {
            json!({"id":"bridge","status":"warning","message":format!("Bridge is not running at 127.0.0.1:{}; doctor did not start it",self.port)})
        };
        let mut checks = vec![
            bridge_check,
            json!({"id":"extension","status":"warning","message":"Check the connected and selected Chrome profile in the extension diagnostics"}),
        ];
        checks.append(&mut profile_errors);
        for id in ids {
            let profile = match self.profile(&id) {
                Ok(profile) => profile,
                Err(error) => {
                    checks.push(json!({"id":"opencode","profileId":id,"status":"error","message":error.message}));
                    continue;
                }
            };
            if !profile.harness.opencode() {
                let check = match agent::version(&profile).await {
                    Ok(version) => {
                        json!({"id":"harness","profileId":id,"harness":profile.harness,"status":"ok","version":version,"message":format!("{:?} {version}",profile.harness)})
                    }
                    Err(e) => {
                        json!({"id":"harness","profileId":id,"harness":profile.harness,"status":"error","message":e.message})
                    }
                };
                checks.push(check);
                if let Some(a) = self.agents.get(&id) {
                    checks.extend(a.checks());
                } else {
                    checks.push(json!({"id":"mcp","harness":profile.harness,"profileId":id,"status":"warning","message":"Open the profile in the panel to check the session MCP link"}));
                }
                continue;
            }
            // One WSL invocation checks the installation and interop. In parallel,
            // inspect the live runtime once and reuse its verified target for HTTP.
            let (installation, status_res) = tokio::join!(
                async {
                    match profile.kind {
                        Kind::External => vec![],
                        Kind::Windows => vec![installation_check(&profile).await],
                        Kind::Wsl => {
                            let owner = process::windows_to_wsl(
                                &self.home.join("diagnostic-probe").to_string_lossy(),
                            );
                            let (code, version) = match owner {
                                Some(owner) => interop::preflight(&profile, &owner, "", true).await,
                                None => (None, None),
                            };
                            vec![
                                json!({"id":"wslPrerequisites","profileId":id,"status":if code==Some(0) {"ok"} else {"error"},"reason":if code==Some(0) {"WSL_PREREQUISITES_AVAILABLE"} else {diagnostics::wsl_probe_reason(code)},"exitCode":code}),
                                version_check(&profile, version),
                            ]
                        }
                    }
                },
                self.status_with_target(&id),
            );
            checks.extend(installation);
            let (status, verified_target) = status_res.unwrap_or_else(|error| {
                (
                    json!({"profileId":id,"state":"error","directory":profile.directory,"owned":false,"error":error.message}),
                    None,
                )
            });
            let mut check = json!({"id":"opencode","profileId":id,"status":if status["state"] == "ready" {"ok"} else if status["state"] == "stopped" || status["state"] == "starting" {"warning"} else {"error"},"message":status["error"].as_str().unwrap_or(status["state"].as_str().unwrap_or("unknown")),"runtime":status});
            if let Some(reason) = check["runtime"]["reason"].as_str() {
                check["reason"] = json!(reason);
            }
            checks.push(check);
            if let Some(warning) = status["warning"].as_object() {
                checks.push(json!({"id":"apiVersion","profileId":id,"status":"warning","reason":warning["reason"],"message":warning["message"]}));
            }
            if status["state"] == "ready" || status["httpReady"] == true {
                let is_v2 = status["apiVersion"] == "v2";
                // Reuse the single verified runtime target from status_with_target instead of re-running
                // inspect() / wsl.exe three more times, and query diagnostic endpoints concurrently.
                let target = match verified_target {
                    Some(t) => Ok(t),
                    None => self.diagnostic_target(&profile).await,
                };
                // A managed runtime is checked under the key it was started with; an external one under `browser`.
                let server = self
                    .store
                    .read()
                    .ok()
                    .and_then(|config| {
                        config
                            .runtimes
                            .get(&id)
                            .filter(|_| profile.kind != Kind::External)
                            .map(|record| record.mcp_key().to_string())
                    })
                    .unwrap_or_else(|| NATIVE_SERVER.into());
                let (mcp, providers_ok, provider_count, model_count) = match target {
                    Err(error) => (Err(error), false, 0, 0),
                    Ok((ref base, ref username, ref password)) => {
                        if is_v2 {
                            let (mcp, providers, models) = tokio::join!(
                                diagnostic_http(
                                    base,
                                    username.as_deref(),
                                    password.as_deref(),
                                    &profile.directory,
                                    "api/mcp",
                                    true
                                ),
                                diagnostic_http(
                                    base,
                                    username.as_deref(),
                                    password.as_deref(),
                                    &profile.directory,
                                    "api/provider",
                                    true
                                ),
                                diagnostic_http(
                                    base,
                                    username.as_deref(),
                                    password.as_deref(),
                                    &profile.directory,
                                    "api/model",
                                    true
                                ),
                            );
                            let p_count = providers
                                .as_ref()
                                .ok()
                                .and_then(|v| v["data"].as_array())
                                .map_or(0, Vec::len);
                            let m_count = models
                                .as_ref()
                                .ok()
                                .and_then(|v| v["data"].as_array())
                                .map_or(0, |items| {
                                    items
                                        .iter()
                                        .filter(|m| {
                                            m["enabled"] != false && m["status"] != "deprecated"
                                        })
                                        .count()
                                });
                            (mcp, providers.is_ok() || models.is_ok(), p_count, m_count)
                        } else {
                            let (mcp, providers) = tokio::join!(
                                diagnostic_http(
                                    base,
                                    username.as_deref(),
                                    password.as_deref(),
                                    &profile.directory,
                                    "mcp",
                                    false
                                ),
                                diagnostic_http(
                                    base,
                                    username.as_deref(),
                                    password.as_deref(),
                                    &profile.directory,
                                    "provider",
                                    false
                                ),
                            );
                            let (p_count, m_count) = providers
                                .as_ref()
                                .map(|value| {
                                    let connected =
                                        value["connected"].as_array().cloned().unwrap_or_default();
                                    let count = value["all"]
                                        .as_array()
                                        .map(|providers| {
                                            providers
                                                .iter()
                                                .filter(|provider| {
                                                    connected.contains(&provider["id"])
                                                })
                                                .map(|provider| {
                                                    provider["models"]
                                                        .as_object()
                                                        .map_or(0, |models| models.len())
                                                })
                                                .sum::<usize>()
                                        })
                                        .unwrap_or(0);
                                    (connected.len(), count)
                                })
                                .unwrap_or((0, 0));
                            (mcp, providers.is_ok(), p_count, m_count)
                        }
                    }
                };
                checks.push(diagnostics::mcp_check(
                    &id,
                    profile.kind != Kind::External,
                    &server,
                    mcp.as_ref(),
                ));
                checks.push(json!({"id":"model","profileId":id,"status":"warning","message":if providers_ok {"Configured model metadata was read; inference is untested and delegated to the user after deployment"} else {"Provider metadata is unavailable; no inference or provider request was attempted"},"providerCount":provider_count,"modelCount":model_count,"inferenceTested":false}));
            } else {
                checks.push(json!({"id":"mcp","profileId":id,"status":"warning","message":"MCP was not checked because OpenCode is not ready; doctor does not start it"}));
                checks.push(json!({"id":"model","profileId":id,"status":"warning","message":"Model inference is untested and delegated to the user after deployment","inferenceTested":false}));
            }
        }
        Ok(json!({"ok":checks.iter().all(|check| check["status"] != "error"),"checks":checks}))
    }

    async fn diagnostic_target(
        &self,
        profile: &Profile,
    ) -> Result<(String, Option<String>, Option<String>), RpcError> {
        if profile.kind == Kind::External {
            Ok((
                profile.external_url()?.to_string(),
                profile.username.clone(),
                profile.password.clone(),
            ))
        } else {
            // Inspection can record the listener: never race Stop or a profile edit with that write.
            let lock = self.lock(&profile.id);
            let Ok(_guard) = lock.try_lock() else {
                return Err(failure("Another operation is managing this profile"));
            };
            let Some(_operation) = self.try_operation_lock(&profile.id)? else {
                return Err(failure("Another operation is managing this profile"));
            };
            let mut record = self
                .store
                .read()?
                .runtimes
                .get(&profile.id)
                .cloned()
                .ok_or_else(|| failure("No managed runtime"))?;
            if !self.inspect(profile, &mut record, None).await?.listener {
                return Err(failure("Runtime ownership cannot be verified"));
            }
            Ok((
                record.base_url,
                Some(record.username),
                Some(record.password),
            ))
        }
    }

    #[cfg(all(test, unix))]
    async fn diagnostic_api(
        &self,
        profile: &Profile,
        path: &str,
        v2: bool,
    ) -> Result<Value, RpcError> {
        let (base, username, password) = self.diagnostic_target(profile).await?;
        diagnostic_http(
            &base,
            username.as_deref(),
            password.as_deref(),
            &profile.directory,
            path,
            v2,
        )
        .await
    }

    pub async fn attach(&self, id: &str, origin: &str) -> Result<(), RpcError> {
        if !self.profile(id)?.harness.opencode() {
            return Err(invalid(
                "Pi and OMP sessions are managed from the Chrome panel",
            ));
        }
        let ready = self.ensure(id, origin).await?;
        if ready["state"] != "ready" {
            return Err(failure(
                ready["error"].as_str().unwrap_or("Runtime is not ready"),
            ));
        }
        let is_v2 = ready["apiVersion"] == "v2";
        let profile = self.profile(id)?;
        let mut env = profile.env.clone().unwrap_or_default();
        if let Some(username) = ready["username"].as_str() {
            env.insert("OPENCODE_SERVER_USERNAME".into(), username.into());
        }
        if let Some(password) = ready["password"].as_str() {
            env.insert("OPENCODE_SERVER_PASSWORD".into(), password.into());
        }
        let url = ready["baseUrl"]
            .as_str()
            .ok_or_else(|| failure("Runtime URL is missing"))?;
        let executable = profile.executable.as_deref().unwrap_or("opencode");
        let mut command;
        if profile.kind == Kind::Wsl {
            let script = if is_v2 {
                "cd -- \"$1\" && exec \"$2\" --server \"$3\" \"$1\""
            } else {
                "cd -- \"$1\" && exec \"$2\" attach \"$3\" --dir \"$1\""
            };
            let mut args = wsl_args(&profile);
            args.extend([
                "--exec".into(),
                "/bin/sh".into(),
                "-c".into(),
                wsl_profile_script(script, &mut env),
                "agent-browser".into(),
                profile.directory.clone(),
                executable.into(),
                url.into(),
            ]);
            command = std::process::Command::new(process::wsl_executable());
            command.args(args);
        } else {
            command = std::process::Command::new(executable);
            if is_v2 {
                command
                    .args(["--server", url, &profile.directory])
                    .current_dir(&profile.directory);
            } else {
                command
                    .args(["attach", url, "--dir", &profile.directory])
                    .current_dir(&profile.directory);
            }
            #[cfg(windows)]
            if is_batch_launcher(executable) {
                use std::os::windows::process::CommandExt;
                env.insert("AGENT_BROWSER_ATTACH_EXEC".into(), executable.into());
                env.insert("AGENT_BROWSER_ATTACH_URL".into(), url.into());
                env.insert(
                    "AGENT_BROWSER_ATTACH_DIRECTORY".into(),
                    profile.directory.clone(),
                );
                command = std::process::Command::new(format!(
                    "{}\\System32\\cmd.exe",
                    std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
                ));
                let raw = if is_v2 {
                    "\"\"%AGENT_BROWSER_ATTACH_EXEC%\" --server \"%AGENT_BROWSER_ATTACH_URL%\" \"%AGENT_BROWSER_ATTACH_DIRECTORY%\"\""
                } else {
                    "\"\"%AGENT_BROWSER_ATTACH_EXEC%\" attach \"%AGENT_BROWSER_ATTACH_URL%\" --dir \"%AGENT_BROWSER_ATTACH_DIRECTORY%\"\""
                };
                command
                    .args(["/d", "/v:off", "/s", "/c"])
                    .raw_arg(raw)
                    .current_dir(&profile.directory);
            }
        }
        let status = command
            .env_remove("OPENCODE_SERVER_USERNAME")
            .env_remove("OPENCODE_SERVER_PASSWORD")
            .envs(env)
            .status()
            .map_err(|_| failure("Cannot launch the OpenCode attach client"))?;
        if !status.success() {
            return Err(failure("The OpenCode attach client exited unsuccessfully"));
        }
        Ok(())
    }
}

/// Positive evidence that no process of a native runtime record is left; an inspection
/// failure (access denied) is not evidence. WSL records are judged by their owner markers.
fn ended(record: &RuntimeRecord) -> bool {
    record.wsl_owner_file.is_none()
        && process::exited(&record.launcher)
        && record.server.as_ref().is_none_or(process::exited)
}
fn starting(id: &str, profile: &Profile) -> Value {
    json!({"profileId":id,"state":"starting","directory":profile.directory,"owned":false,"reason":"PROFILE_OPERATION_IN_PROGRESS"})
}
/// The browser MCP proxy's environment: where the Bridge is, which launch started it, the profile
/// variables it must not pass on, and Code Mode. A WSL proxy gets each one through `WSLENV`.
fn mcp_environment(
    home: &std::path::Path,
    port: u16,
    runtime_id: Option<&str>,
    added: &[&str],
    wsl: bool,
    code_mode: bool,
) -> Value {
    let mut mcp_env =
        json!({"AGENT_BROWSER_HOME":home.to_string_lossy(), "AGENT_BROWSER_PORT":port.to_string()});
    if let Some(id) = runtime_id {
        mcp_env["AGENT_BROWSER_RUNTIME_ID"] = json!(id);
    }
    if !added.is_empty() {
        mcp_env[crate::mcp::client::PROFILE_ENV_KEYS] = json!(added.join(","));
    }
    if code_mode {
        mcp_env[crate::mcp::CODE_MODE_ENV] = json!("1");
    }
    if wsl {
        let forwarded: Vec<String> = mcp_env
            .as_object()
            .into_iter()
            .flatten()
            .map(|(key, _)| format!("{key}/w"))
            .collect();
        mcp_env["WSLENV"] = json!(forwarded.join(":"));
    }
    mcp_env
}

fn info(
    profile: &Profile,
    record: &RuntimeRecord,
    state: &str,
    secrets: bool,
    home: &std::path::Path,
) -> Value {
    let mut value = json!({"profileId":profile.id,"state":state,"baseUrl":record.base_url,"directory":profile.directory,"version":record.version,"apiVersion":record.api_version.unwrap_or(ApiVersion::V1),"owned":true,"attachCommand":attach(&profile.id,home)});
    if let Some(capabilities) = &record.capabilities {
        value["capabilities"] = json!(capabilities);
    }
    if let Some(message) = &record.api_guess {
        value["warning"] = json!({"reason":API_GUESSED,"message":message});
    }
    if secrets {
        value["username"] = json!(record.username);
        value["password"] = json!(record.password);
    }
    value
}
fn attach(id: &str, home: &std::path::Path) -> String {
    format!(
        "& {} --home {} attach --profile {}",
        quote_display(
            &std::env::current_exe()
                .map(|exe| exe.to_string_lossy().into_owned())
                .unwrap_or_else(|_| "browser-bridge.exe".into())
        ),
        quote_display(&home.to_string_lossy()),
        quote_display(id)
    )
}
fn quote_display(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}
fn choose_port(
    requested: Option<u16>,
    excluded: &std::collections::BTreeSet<u16>,
) -> Result<u16, RpcError> {
    let bind = |port| std::net::TcpListener::bind(("127.0.0.1", port));
    if requested.is_some_and(|port| excluded.contains(&port)) {
        return Err(invalid(
            "The requested OpenCode port is reserved by another managed profile",
        ));
    }
    for _ in 0..64 {
        let listener = if let Some(port) = requested {
            bind(port).map_err(|_| invalid("The requested OpenCode port is already occupied; select another port or an external profile"))?
        } else if !excluded.contains(&4096) {
            bind(4096)
                .or_else(|_| bind(0))
                .map_err(|_| failure("No loopback port is available"))?
        } else {
            bind(0).map_err(|_| failure("No loopback port is available"))?
        };
        let port = listener
            .local_addr()
            .map(|address| address.port())
            .map_err(|_| failure("Cannot inspect the selected port"))?;
        if !excluded.contains(&port) {
            return Ok(port);
        }
    }
    Err(failure("Cannot reserve an unused OpenCode port"))
}
fn is_batch_launcher(executable: &str) -> bool {
    let lower = executable.to_ascii_lowercase();
    lower.ends_with(".cmd") || lower.ends_with(".bat")
}

fn native_command(executable: &str, args: Vec<String>) -> (String, Vec<String>) {
    #[cfg(windows)]
    if is_batch_launcher(executable) {
        let cmd = format!(
            "{}\\System32\\cmd.exe",
            std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
        );
        let quoted_args: Vec<String> = args
            .iter()
            .map(|a| {
                if a.contains(' ') || a.contains('\t') {
                    format!("\"{a}\"")
                } else {
                    a.clone()
                }
            })
            .collect();
        let tail = format!("\"\"{executable}\" {}\"", quoted_args.join(" "));
        return (
            cmd,
            vec!["/d".into(), "/v:off".into(), "/s".into(), "/c".into(), tail],
        );
    }
    (executable.into(), args)
}
/// Where a start's API version came from. Only `Probed` is an answer; the others are guesses.
#[derive(Clone, Copy, Debug, PartialEq)]
enum ApiChoice {
    Probed(ApiVersion),
    LastRecorded(ApiVersion),
    Default,
}
impl ApiChoice {
    fn api(self) -> ApiVersion {
        match self {
            Self::Probed(api) | Self::LastRecorded(api) => api,
            Self::Default => ApiVersion::V1,
        }
    }
    fn guessed(self) -> bool {
        !matches!(self, Self::Probed(_))
    }
}
fn choose_api(probed: Option<ApiVersion>, recorded: Option<ApiVersion>) -> ApiChoice {
    match (probed, recorded) {
        (Some(api), _) => ApiChoice::Probed(api),
        (None, Some(api)) => ApiChoice::LastRecorded(api),
        (None, None) => ApiChoice::Default,
    }
}
/// Why a guessed start was started once more, with the options of the carried version.
#[derive(Clone, Copy, Debug)]
enum Restart {
    Reported(ApiVersion),
    Exited(ApiVersion),
}
impl Restart {
    fn api(self) -> ApiVersion {
        match self {
            Self::Reported(api) | Self::Exited(api) => api,
        }
    }
}
enum Started {
    Ready(Value),
    Restart(Restart),
}
const API_GUESSED: &str = "API_VERSION_UNVERIFIED";
/// The warning a guessed start carries in status and doctor. Fixed texts only.
fn api_warning(choice: ApiChoice, restart: Option<Restart>) -> Option<String> {
    let started = match choice {
        ApiChoice::Probed(_) => return None,
        ApiChoice::LastRecorded(api) => format!("The OpenCode version check did not answer, so the runtime was started with the {} options last recorded for this profile.", api.label()),
        ApiChoice::Default => "The OpenCode version check did not answer and this profile has no recorded version, so the runtime was started with the v1 options.".to_string(),
    };
    Some(match restart {
        None => format!("{started} The server confirmed that version."),
        Some(Restart::Reported(api)) => format!(
            "{started} The server reported OpenCode {0}, so it was restarted once with the {0} options.",
            api.label()
        ),
        Some(Restart::Exited(api)) => format!(
            "{started} OpenCode exited with those options, so it was restarted once with the {} options.",
            api.label()
        ),
    })
}
async fn diagnostic_http(
    base: &str,
    username: Option<&str>,
    password: Option<&str>,
    directory: &str,
    path: &str,
    v2: bool,
) -> Result<Value, RpcError> {
    let client = http_client(base)?;
    let mut url = reqwest::Url::parse(&format!("{}/{}", base.trim_end_matches('/'), path))
        .map_err(|_| invalid("Invalid runtime API URL"))?;
    if v2 {
        url.query_pairs_mut()
            .append_pair("location[directory]", directory);
    } else {
        url.query_pairs_mut().append_pair("directory", directory);
    }
    let mut request = client.get(url).timeout(Duration::from_secs(12));
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        request = request.basic_auth(username.unwrap_or("opencode"), Some(password));
    }
    let response = request.send().await.map_err(|error| {
        failure("Runtime diagnostic API is unavailable")
            .with_details(json!({"reason":if error.is_timeout() {"timeout"} else {"network"}}))
    })?;
    if !response.status().is_success() {
        return Err(failure("Runtime diagnostic API returned an error")
            .with_details(json!({"httpStatus":response.status().as_u16()})));
    }
    limited_json(response, 8 * 1024 * 1024).await
}

async fn probe_cli_version(profile: &Profile) -> Option<(String, ApiVersion)> {
    parse_cli_version(&cli_version_output(profile).await?)
}

async fn cli_version_output(profile: &Profile) -> Option<String> {
    let mut env = profile.env.clone().unwrap_or_default();
    let executable = profile.executable.as_deref().unwrap_or_default();
    let mut command;
    if profile.kind == Kind::Wsl {
        let mut args = wsl_args(profile);
        args.extend([
            "--exec".into(),
            "/bin/sh".into(),
            "-c".into(),
            wsl_profile_script(
                "cd -- \"$1\" && test -x \"$2\" && exec \"$2\" --version",
                &mut env,
            ),
            "agent-browser".into(),
            profile.directory.clone(),
            executable.into(),
        ]);
        command = tokio::process::Command::new(process::wsl_executable());
        command.args(args);
    } else {
        if !std::path::Path::new(executable).is_file()
            || !std::path::Path::new(&profile.directory).is_dir()
        {
            return None;
        }
        let (program, args) = native_command(executable, vec!["--version".into()]);
        command = tokio::process::Command::new(program);
        #[cfg(windows)]
        {
            if is_batch_launcher(executable) {
                use std::os::windows::process::CommandExt;
                command.as_std_mut().args(&args[..4]).raw_arg(&args[4]);
            } else {
                command.args(args);
            }
        }
        #[cfg(not(windows))]
        {
            command.args(args);
        }
        command.current_dir(&profile.directory);
    }
    command
        .envs(env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    // Cold WSL boot can exceed 8s; align WSL version probe timeout with WSL_PROBE_TIMEOUT (15s+).
    let probe_timeout = if profile.kind == Kind::Wsl {
        Duration::from_secs(18)
    } else {
        Duration::from_secs(8)
    };
    match tokio::time::timeout(probe_timeout, limited_output(command, 4096)).await {
        Ok(Some((Some(0), output))) => Some(output),
        _ => None,
    }
}
async fn installation_check(profile: &Profile) -> Value {
    if profile.kind != Kind::Wsl {
        let executable = profile.executable.as_deref().unwrap_or_default();
        if !std::path::Path::new(executable).is_file()
            || !std::path::Path::new(&profile.directory).is_dir()
        {
            return json!({"id":"executable","profileId":profile.id,"status":"error","message":"The configured OpenCode executable or working directory does not exist"});
        }
    }
    version_check(profile, probe_cli_version(profile).await)
}
fn version_check(profile: &Profile, version: Option<(String, ApiVersion)>) -> Value {
    match version {
        Some((version, api)) => {
            json!({"id":"executable","profileId":profile.id,"status":"ok","version":version,"apiVersion":api,"message":format!("Configured OpenCode {} executable and working directory are available", api.label())})
        }
        None => {
            json!({"id":"executable","profileId":profile.id,"status":"error","message":"Cannot verify OpenCode v1/v2; check the executable, working directory, WSL distribution/user, and interop availability"})
        }
    }
}
/// Exit code and standard output, refused beyond `limit` bytes: a version probe prints
/// one short line, and whatever else the configured file writes is never buffered. The
/// command must be kill-on-drop, which also ends it when the caller's deadline passes.
async fn limited_output(
    mut command: tokio::process::Command,
    limit: u64,
) -> Option<(Option<i32>, String)> {
    use tokio::io::AsyncReadExt;
    let mut child = command.spawn().ok()?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    if bytes.len() as u64 > limit {
        return None;
    }
    let code = child.wait().await.ok()?.code();
    Some((code, String::from_utf8(bytes).ok()?))
}
#[derive(Clone, Copy, PartialEq)]
enum Check {
    Http,
    Mcp,
}
/// The readiness check that last failed, for the start-failure message.
#[derive(Default)]
struct LastCheck(Option<(Check, String)>);
impl LastCheck {
    /// A server that answered and then went away is last seen without an answer; what it said while it
    /// was up explains more, so a reason without an answer never replaces one the server gave.
    fn failed(&mut self, check: Check, reason: String) {
        let unanswered = |text: &str| text == UNREACHABLE || text == MCP_UNFINISHED;
        if !unanswered(&reason) || self.0.as_ref().is_none_or(|(_, text)| unanswered(text)) {
            self.0 = Some((check, reason));
        }
    }
    /// A check that passed afterwards no longer explains the failure.
    fn passed(&mut self, check: Check) {
        if self.0.as_ref().is_some_and(|(failed, _)| *failed == check) {
            self.0 = None;
        }
    }
    fn reason(&self) -> Option<&str> {
        self.0.as_ref().map(|(_, reason)| reason.as_str())
    }
}
/// The extension recognises a start failure by its fixed sentence, so that sentence stays as it is and
/// the cause follows it. Causes are this module's own fixed texts, never child process output.
fn with_last_check(message: &str, reason: Option<&str>) -> String {
    match reason.map(|reason| reason.trim_end_matches('.')) {
        Some(reason) if !reason.is_empty() => format!("{message} Last check: {reason}."),
        _ => message.to_string(),
    }
}

#[cfg(test)]
mod issue8_runtime_tests;
#[cfg(all(test, unix))]
mod lock_release_tests;
#[cfg(test)]
mod mcp_start_tests;
#[cfg(test)]
mod overlay_identity_tests;
#[cfg(all(test, unix))]
mod stop_all_tests;
#[cfg(test)]
mod tests;
#[cfg(all(test, windows))]
mod wsl_persist_failure_tests;
#[cfg(all(test, unix))]
mod wsl_start_tests;
