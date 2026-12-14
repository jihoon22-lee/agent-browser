use crate::MutexExt;
mod diagnostics;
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
        self.locks
            .lock_or_recover()
            .entry(id.into())
            .or_default()
            .clone()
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
                if (old.kind, &old.executable, &old.distribution)
                    != (profile.kind, &profile.executable, &profile.distribution)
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
    fn try_operation_lock(&self, id: &str) -> Result<Option<storage::FileLock>, RpcError> {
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
            .open(directory.join(format!("{id}.lock")))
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
            let inspection = self.inspect(profile, &mut record).await?;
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
        // A slow or failed version check is not a v1 answer: ask again, then fall back to what this profile's server reported last.
        let probed = match probe_cli_version(profile).await {
            Some(found) => Some(found),
            None => probe_cli_version(profile).await,
        }
        .map(|(_, api)| api);
        let choice = choose_api(
            probed,
            self.store.read()?.api_versions.get(&profile.id).copied(),
        );
        if choice.guessed() {
            tracing::warn!(profile_id = %profile.id, choice = ?choice, "OpenCode version check did not answer; start options are guessed");
        }
        match self.launch(profile, origin, choice, None).await? {
            Started::Ready(value) => Ok(value),
            Started::Restart(restart) => {
                match self.launch(profile, origin, choice, Some(restart)).await? {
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
    ) -> Result<Started, RpcError> {
        let api = restart.map_or(choice.api(), Restart::api);
        let may_restart = choice.guessed() && restart.is_none();
        let mut reservation = self.reserve_port(&profile.id, profile.port)?;
        let port = reservation.port;
        let instance = uuid::Uuid::new_v4().simple().to_string();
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
            let mut command = vec![executable.into()];
            command.extend(serve_args);
            let mut launched = self
                .launch_wsl(profile, port, instance, password, env, command)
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
        if profile.kind == Kind::Wsl {
            if let Err(error) = self.persist(&record) {
                self.terminate(profile, &record).await;
                return Err(error);
            }
        } else {
            // Atomically persist the runtime record and drop its port reservation in one lock+write cycle.
            if let Err(error) = self.store.update(|config| {
                config.reservations.remove(&profile.id);
                config
                    .runtimes
                    .insert(record.profile_id.clone(), record.clone());
                Ok(())
            }) {
                self.terminate(profile, &record).await;
                return Err(error);
            }
            reservation.disarm();
        }
        drop(reservation);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        let (mut exited, mut ended_early) = (false, false);
        // The last readiness check that failed. Without it every start failure read the same.
        let mut last_check = LastCheck::default();
        loop {
            let inspection = match self.inspect(profile, &mut record).await {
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
                        match tokio::time::timeout(remaining, browser_mcp(profile, &record)).await {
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
                ended_early = true;
                break;
            }
            // A listener is only adopted through its live launcher, so once the launcher has
            // positively exited without a recorded server nothing can become ready any more.
            if profile.kind != Kind::Wsl && ended(&record) {
                exited = true;
                ended_early = true;
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(if profile.kind == Kind::Wsl {
                1500
            } else {
                400
            }))
            .await;
        }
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
        if exited {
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
    ) -> Result<Inspection, RpcError> {
        if profile.kind == Kind::Wsl {
            let code = wsl_control_status(profile, record, "inspect").await;
            let state = wsl_state_code(code, &record.launcher);
            return Ok(Inspection {
                owned: matches!(code, Some(0 | 20)),
                listener: code == Some(0) && wsl_forwarder(record),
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
        for id in config.runtimes.keys() {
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
    pub fn record_runtime_for_tests(&self, profile: Value, instance: &str, base_url: &str) {
        self.record_for_tests(profile, instance, base_url, None)
    }
    pub fn record_v2_runtime_for_tests(&self, profile: Value, instance: &str, base_url: &str) {
        self.record_for_tests(profile, instance, base_url, Some(ApiVersion::V2))
    }
    fn record_for_tests(
        &self,
        profile: Value,
        instance: &str,
        base_url: &str,
        api_version: Option<ApiVersion>,
    ) {
        let profile: Profile = serde_json::from_value(profile).expect("test profile");
        let identity = process::identity(std::process::id()).expect("test process identity");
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
        self.store
            .update(|config| {
                config.profiles.insert(profile.id.clone(), profile);
                Ok(())
            })
            .expect("store test profile");
        self.persist(&record).expect("store test runtime");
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
        let profile = self.profile(id)?;
        let lock = self.lock(id);
        let Ok(_guard) = lock.try_lock() else {
            return Ok(starting(id, &profile));
        };
        let Some(_operation) = self.try_operation_lock(id)? else {
            return Ok(starting(id, &profile));
        };
        let profile = self.profile(id)?; // Re-read under the cross-process lock before persisting ownership.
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
                    Ok(found) => {
                        json!({"profileId":id,"state":"ready","baseUrl":url.trim_end_matches('/'),"directory":profile.directory,"version":found.version,"apiVersion":found.api_version,"capabilities":found.capabilities,"owned":false})
                    }
                    Err(error) => {
                        json!({"profileId":id,"state":"error","directory":profile.directory,"owned":false,"error":error.message})
                    }
                },
            );
        }
        if let Some(mut record) = self.store.read()?.runtimes.get(id).cloned() {
            let inspection = self.inspect(&profile, &mut record).await?;
            match inspection.state {
                WslState::Starting => {
                    let mut value = info(&profile, &record, "starting", false, &self.home);
                    value["wslProbe"] =
                        json!({"reason":"WSL_START_PENDING","exitCode":inspection.probe_code});
                    return Ok(value);
                }
                WslState::Unknown => {
                    let mut value = info(&profile, &record, "error", false, &self.home);
                    value["owned"] = json!(false);
                    value["error"] = json!(format!(
                        "{}; ownership record was retained",
                        diagnostics::wsl_probe_reason(inspection.probe_code)
                    ));
                    value["wslProbe"] = json!({"reason":diagnostics::wsl_probe_reason(inspection.probe_code),"exitCode":inspection.probe_code});
                    return Ok(value);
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
                    return Ok(value);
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
                    // All state mutations are finished; drop both profile and cross-process locks before the
                    // read-only MCP HTTP probe so Stop/Save/CLI stop-all are never blocked behind a slow /mcp.
                    drop(_operation);
                    drop(_guard);
                    if browser_mcp_with_timeout(&profile, &record, Duration::from_secs(5))
                        .await
                        .is_ok()
                    {
                        return Ok(info(&profile, &record, "ready", false, &self.home));
                    }
                    let mut value = info(&profile, &record, "error", false, &self.home);
                    value["httpReady"] = json!(true);
                    value["error"] =
                        json!("OpenCode HTTP is available but browser MCP is not ready");
                    return Ok(value);
                }
                let mut value = info(&profile, &record, "error", false, &self.home);
                value["error"] = json!(
                    "Owned runtime failed its authenticated HTTP or browser MCP readiness check"
                );
                return Ok(value);
            }
            if inspection.owned {
                let mut value = info(&profile, &record, "error", false, &self.home);
                value["error"] = json!(
                    "Owned process is running, but its listener ownership cannot be verified"
                );
                return Ok(value);
            }
            self.forget_ended(&profile, &record, &inspection.state)
                .await;
        }
        Ok(json!({"profileId":id,"state":"stopped","directory":profile.directory,"owned":false}))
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
        if value["state"] == "ready" {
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
            if profile.kind == Kind::Wsl {
                let owner =
                    process::windows_to_wsl(&self.home.join("diagnostic-probe").to_string_lossy());
                let code = if let Some(owner) = owner {
                    interop::preflight_code(&profile, &owner, "", true).await
                } else {
                    None
                };
                checks.push(json!({"id":"wslPrerequisites","profileId":id,"status":if code==Some(0) {"ok"} else {"error"},"reason":if code==Some(0) {"WSL_PREREQUISITES_AVAILABLE"} else {diagnostics::wsl_probe_reason(code)},"exitCode":code}));
            }
            if profile.kind != Kind::External {
                checks.push(installation_check(&profile).await);
            }
            let status = self.status(&id).await.unwrap_or_else(|error| json!({"profileId":id,"state":"error","directory":profile.directory,"owned":false,"error":error.message}));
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
                let mcp = self
                    .diagnostic_api(&profile, if is_v2 { "api/mcp" } else { "mcp" }, is_v2)
                    .await;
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
                checks.push(diagnostics::mcp_check(
                    &id,
                    profile.kind != Kind::External,
                    &server,
                    mcp.as_ref(),
                ));
                let (providers_ok, provider_count, model_count) = if is_v2 {
                    let providers = self.diagnostic_api(&profile, "api/provider", true).await;
                    let models = self.diagnostic_api(&profile, "api/model", true).await;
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
                                .filter(|m| m["enabled"] != false && m["status"] != "deprecated")
                                .count()
                        });
                    (providers.is_ok() || models.is_ok(), p_count, m_count)
                } else {
                    let providers = self.diagnostic_api(&profile, "provider", false).await;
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
                                        .filter(|provider| connected.contains(&provider["id"]))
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
                    (providers.is_ok(), p_count, m_count)
                };
                checks.push(json!({"id":"model","profileId":id,"status":"warning","message":if providers_ok {"Configured model metadata was read; inference is untested and delegated to the user after deployment"} else {"Provider metadata is unavailable; no inference or provider request was attempted"},"providerCount":provider_count,"modelCount":model_count,"inferenceTested":false}));
            } else {
                checks.push(json!({"id":"mcp","profileId":id,"status":"warning","message":"MCP was not checked because OpenCode is not ready; doctor does not start it"}));
                checks.push(json!({"id":"model","profileId":id,"status":"warning","message":"Model inference is untested and delegated to the user after deployment","inferenceTested":false}));
            }
        }
        Ok(json!({"ok":checks.iter().all(|check| check["status"] != "error"),"checks":checks}))
    }

    async fn diagnostic_api(
        &self,
        profile: &Profile,
        path: &str,
        v2: bool,
    ) -> Result<Value, RpcError> {
        let (base, username, password) = if profile.kind == Kind::External {
            (
                profile.external_url()?.to_string(),
                profile.username.clone(),
                profile.password.clone(),
            )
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
            if !self.inspect(profile, &mut record).await?.listener {
                return Err(failure("Runtime ownership cannot be verified"));
            }
            (
                record.base_url,
                Some(record.username),
                Some(record.password),
            )
        };
        let client = http_client(&base)?;
        let mut url = reqwest::Url::parse(&format!("{}/{}", base.trim_end_matches('/'), path))
            .map_err(|_| invalid("Invalid runtime API URL"))?;
        if v2 {
            url.query_pairs_mut()
                .append_pair("location[directory]", &profile.directory);
        } else {
            url.query_pairs_mut()
                .append_pair("directory", &profile.directory);
        }
        let mut request = client.get(url).timeout(Duration::from_secs(12));
        if let Some(password) = password.filter(|value| !value.is_empty()) {
            request = request.basic_auth(
                username.unwrap_or_else(|| "opencode".into()),
                Some(password),
            );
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

    pub async fn attach(&self, id: &str, origin: &str) -> Result<(), RpcError> {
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
                script.into(),
                "agent-browser".into(),
                profile.directory.clone(),
                executable.into(),
                url.into(),
            ]);
            forward_wsl_env(&mut env);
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
            if executable.to_ascii_lowercase().ends_with(".cmd") {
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
fn native_command(executable: &str, args: Vec<String>) -> (String, Vec<String>) {
    #[cfg(windows)]
    if executable.to_ascii_lowercase().ends_with(".cmd") {
        let cmd = format!(
            "{}\\System32\\cmd.exe",
            std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
        );
        let tail = format!("\"\"{executable}\" {}\"", args.join(" "));
        return (cmd, vec!["/d".into(), "/s".into(), "/c".into(), tail]);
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
async fn probe_cli_version(profile: &Profile) -> Option<(String, ApiVersion)> {
    let mut env = profile.env.clone().unwrap_or_default();
    if profile.kind == Kind::Wsl {
        forward_wsl_env(&mut env);
    }
    let executable = profile.executable.as_deref().unwrap_or_default();
    let mut command;
    if profile.kind == Kind::Wsl {
        let mut args = wsl_args(profile);
        args.extend([
            "--exec".into(),
            "/bin/sh".into(),
            "-c".into(),
            "cd -- \"$1\" && test -x \"$2\" && exec \"$2\" --version".into(),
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
            if executable.to_ascii_lowercase().ends_with(".cmd") {
                use std::os::windows::process::CommandExt;
                command.as_std_mut().args(&args[..3]).raw_arg(&args[3]);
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
    match tokio::time::timeout(probe_timeout, limited_stdout(command, 4096)).await {
        Ok(Some(output)) => parse_cli_version(&output),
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
    match probe_cli_version(profile).await {
        Some((version, api)) => {
            json!({"id":"executable","profileId":profile.id,"status":"ok","version":version,"apiVersion":api,"message":format!("Configured OpenCode {} executable and working directory are available", api.label())})
        }
        None => {
            json!({"id":"executable","profileId":profile.id,"status":"error","message":"Cannot verify OpenCode v1/v2; check the executable, working directory, WSL distribution/user, and interop availability"})
        }
    }
}
/// Standard output of a successful run, refused beyond `limit` bytes: a version probe prints
/// one short line, and whatever else the configured file writes is never buffered. The
/// command must be kill-on-drop, which also ends it when the caller's deadline passes.
async fn limited_stdout(mut command: tokio::process::Command, limit: u64) -> Option<String> {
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
    child
        .wait()
        .await
        .ok()?
        .success()
        .then(|| String::from_utf8(bytes).ok())?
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
mod tests {
    use super::*;
    #[tokio::test]
    async fn busy_sessions_reads_only_the_current_launch_and_directory() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0; 4096];
                let read = stream.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                log.lock()
                    .unwrap()
                    .push(request.lines().next().unwrap_or_default().to_string());
                let authorized = request
                    .to_ascii_lowercase()
                    .contains("authorization: basic");
                let body = r#"{"ses_a":{"type":"busy"},"ses_b":{"type":"idle"},"ses_c":{"type":"retry","attempt":1,"message":"x","next":1}}"#;
                let response = if authorized {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else {
                    "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .into()
                };
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"windows","directory":"C:\\w","executable":"C:\\o\\opencode.exe"})).unwrap();
        manager
            .store
            .update(|config| {
                config.profiles.insert("p".into(), profile);
                Ok(())
            })
            .unwrap();
        manager
            .persist(&RuntimeRecord {
                profile_id: "p".into(),
                instance: "rid-now".into(),
                base_url: base,
                username: "opencode".into(),
                password: "private".into(),
                launcher: process::identity(std::process::id()).unwrap(),
                server: None,
                wsl_owner_file: None,
                version: None,
                api_version: None,
                api_guess: None,
                capabilities: None,
                bridge_port: Some(4317),
                bridge_executable: None,
                wsl_keeper: None,
                mcp_server: None,
            })
            .unwrap();
        let found = manager.busy_sessions("rid-now", "C:\\w").await.unwrap();
        assert_eq!((found.profile_id.as_str(), found.wsl), ("p", false));
        let mut busy = found.busy;
        busy.sort();
        assert_eq!(busy, vec!["ses_a", "ses_c"]);
        assert!(
            seen.lock().unwrap()[0].starts_with("GET /session/status?directory=C%3A%5Cw "),
            "{:?}",
            seen.lock().unwrap()
        );
        assert!(
            manager.busy_sessions("rid-old", "C:\\w").await.is_err(),
            "a previous launch's proxy must not bind"
        );
    }

    #[test]
    fn unknown_session_states_count_as_busy() {
        assert_eq!(
            busy_from(&json!({"a":{"type":"compacting"},"b":{"type":"idle"},"c":{"type":"busy"}}))
                .unwrap(),
            vec!["a", "c"]
        );
        assert!(
            busy_from(&json!(["a"])).is_err(),
            "a reply that is not a map never reads as idle"
        );
    }

    #[test]
    fn only_a_listing_without_the_name_means_unregistered() {
        let listing = "\u{feff}Ubuntu\r\ndocker-desktop\r\n";
        assert!(!unregistered(listing, "Ubuntu"));
        assert!(
            !unregistered(listing, " ubuntu "),
            "names are compared without case"
        );
        assert!(unregistered(listing, "Debian"));
        assert!(
            unregistered("", "Ubuntu"),
            "an empty listing has no distributions"
        );
        assert!(
            !unregistered(listing, ""),
            "a profile without a name proves nothing"
        );
    }
    #[test]
    fn an_unreachable_server_does_not_hide_what_it_said_before() {
        let mut last = LastCheck::default();
        last.failed(Check::Http, UNREACHABLE.into());
        assert_eq!(last.reason(), Some(UNREACHABLE));
        last.failed(Check::Http, "Only OpenCode v1 is supported".into());
        last.failed(Check::Http, UNREACHABLE.into());
        assert_eq!(last.reason(), Some("Only OpenCode v1 is supported"));
        let mut last = LastCheck::default();
        last.passed(Check::Http);
        last.failed(
            Check::Mcp,
            "OpenCode HTTP is available but browser MCP is not connected".into(),
        );
        last.failed(Check::Http, UNREACHABLE.into());
        assert_eq!(
            last.reason(),
            Some("OpenCode HTTP is available but browser MCP is not connected"),
            "a server that went away does not hide its MCP answer"
        );
        let mut last = LastCheck::default();
        last.failed(Check::Http, UNREACHABLE.into());
        last.failed(Check::Mcp, MCP_UNFINISHED.into());
        assert_eq!(
            last.reason(),
            Some(MCP_UNFINISHED),
            "with no answer at all, the latest is kept"
        );
    }
    #[test]
    fn a_check_that_passed_later_no_longer_explains_the_failure() {
        // A cold start: API discovery failed once, then HTTP passed and only the MCP never finished.
        let mut last = LastCheck::default();
        last.failed(Check::Http, "OpenCode v1 API discovery failed".into());
        last.passed(Check::Http);
        last.failed(Check::Mcp, MCP_UNFINISHED.into());
        assert_eq!(last.reason(), Some(MCP_UNFINISHED));
        // An MCP problem is not cleared by HTTP passing again.
        last.failed(
            Check::Mcp,
            "OpenCode HTTP is available but browser MCP is not connected".into(),
        );
        last.passed(Check::Http);
        assert_eq!(
            last.reason(),
            Some("OpenCode HTTP is available but browser MCP is not connected")
        );
    }
    #[test]
    fn a_listing_in_either_encoding_names_the_same_distributions() {
        let utf16 = |text: &str| {
            text.encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<u8>>()
        };
        // Inbox wsl.exe prints UTF-16LE, with or without a byte order mark; WSL_UTF8=1 makes it print UTF-8.
        for bytes in [
            utf16("Ubuntu\r\nDebian\r\n"),
            [vec![0xFF, 0xFE], utf16("Ubuntu\r\n")].concat(),
            b"Ubuntu\r\nDebian\r\n".to_vec(),
            [b"\xEF\xBB\xBF".to_vec(), b"Ubuntu\n".to_vec()].concat(),
        ] {
            assert!(!listing_lacks(&bytes, "Ubuntu"), "{bytes:?}");
            assert!(listing_lacks(&bytes, "Fedora"), "{bytes:?}");
        }
        // Output that is neither proves nothing: the record is kept.
        assert!(!listing_lacks(
            &[0xC3, 0x28, 0xA0, 0xA1, 0x0A, 0x00, 0xFF],
            "Fedora"
        ));
        assert!(!listing_lacks(b"", "Fedora"));
    }
    #[test]
    fn a_start_failure_keeps_its_sentence_and_adds_the_last_failed_check() {
        let base = "OpenCode HTTP and browser MCP did not become ready within 60 seconds. Check the executable/version, port, WSL localhost forwarding, directory, and environment.";
        assert_eq!(with_last_check(base, None), base);
        assert_eq!(with_last_check(base, Some("")), base);
        assert_eq!(
            with_last_check(base, Some("Only OpenCode v1 is supported")),
            format!("{base} Last check: Only OpenCode v1 is supported.")
        );
        assert_eq!(
            with_last_check(base, Some("Ends with a period.")),
            format!("{base} Last check: Ends with a period.")
        );
    }
    #[tokio::test]
    async fn health_verifies_the_api_document_once_per_server_version() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let docs = Arc::new(AtomicUsize::new(0));
        let counter = docs.clone();
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0; 4096];
                let read = stream.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let body = if request.starts_with("GET /doc") {
                    counter.fetch_add(1, Ordering::SeqCst);
                    r#"{"paths":{"/session":{},"/provider":{},"/event":{},"/mcp":{}}}"#
                } else {
                    r#"{"healthy":true,"version":"1.18.29"}"#
                };
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let cache = DocCache::default();
        assert_eq!(
            health(&base, None, None, false, None, &cache)
                .await
                .unwrap()
                .version,
            "1.18.29"
        );
        assert_eq!(
            health(&base, None, None, false, None, &cache)
                .await
                .unwrap()
                .version,
            "1.18.29"
        );
        assert_eq!(docs.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn cli_version_parser_recognizes_v1_and_v2_formats() {
        assert_eq!(
            parse_cli_version("1.18.29\n"),
            Some(("1.18.29".into(), ApiVersion::V1))
        );
        assert_eq!(
            parse_cli_version("opencode v2.4.5\n"),
            Some(("2.4.5".into(), ApiVersion::V2))
        );
        assert_eq!(
            parse_cli_version("v2.0.0-rc.1"),
            Some(("2.0.0-rc.1".into(), ApiVersion::V2))
        );
        assert_eq!(
            parse_cli_version("2.4.5"),
            Some(("2.4.5".into(), ApiVersion::V2))
        );
        assert_eq!(parse_cli_version("3.0.0"), None);
        assert_eq!(parse_cli_version("not-a-version"), None);
    }

    #[tokio::test]
    async fn health_detects_v2_server_extracts_capabilities_and_reports_401_over_spa_html() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let docs = Arc::new(AtomicUsize::new(0));
        let counter = docs.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let counter = counter.clone();
                tokio::spawn(async move {
                    let mut buffer = vec![0; 4096];
                    let read = stream.read(&mut buffer).await.unwrap();
                    let request = String::from_utf8_lossy(&buffer[..read]);
                    let line = request.lines().next().unwrap_or_default();
                    let authed = request
                        .to_ascii_lowercase()
                        .contains("authorization: basic ");
                    let (status, ctype, body) = if line.starts_with("GET /api/info ") {
                        if authed {
                            ("200 OK", "application/json", r#"{"version":"2.4.5","pid":1,"urls":[],"paths":{"tmp":"/tmp"},"capabilities":{"persistentPty":true}}"#.to_string())
                        } else {
                            (
                                "401 Unauthorized",
                                "application/json",
                                r#"{"_tag":"UnauthorizedError"}"#.to_string(),
                            )
                        }
                    } else if line.starts_with("GET /openapi.json ") {
                        if authed {
                            counter.fetch_add(1, Ordering::SeqCst);
                            ("200 OK", "application/json", json!({"paths":{
                                "/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{},
                                "/api/form":{},"/api/session/{sessionID}/form/{formID}/reply":{},
                                "/api/session/{sessionID}/inbox":{},"/api/session/{sessionID}/revert/stage":{},
                                "/api/permission/saved":{},"/api/vcs":{},"/api/vcs/status":{},
                                "/api/experimental/session/{sessionID}/log":{},
                                "/api/experimental/session/{sessionID}/instructions/entries/{key}":{},
                                "/api/experimental/job":{},"/api/experimental/session/{sessionID}/skill":{},
                                "/api/experimental/usage/limits":{},"/api/experimental/artifacts":{}
                            }}).to_string())
                        } else {
                            ("401 Unauthorized", "application/json", "{}".to_string())
                        }
                    } else {
                        (
                            "200 OK",
                            "text/html",
                            "<!doctype html><html><body>SPA</body></html>".to_string(),
                        )
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });
        let cache = DocCache::default();
        let unauth_err = health(&base, None, None, false, None, &cache)
            .await
            .unwrap_err();
        assert!(
            unauth_err.message.contains("401"),
            "expected 401 not invalid JSON: {}",
            unauth_err.message
        );
        let found = health(&base, Some("opencode"), Some("pw"), true, None, &cache)
            .await
            .unwrap();
        assert_eq!(found.version, "2.4.5");
        assert_eq!(found.api_version, ApiVersion::V2);
        assert!(
            found.capabilities.durable_log
                && found.capabilities.instructions
                && found.capabilities.forms
                && found.capabilities.inbox
                && found.capabilities.persistent_pty
                && found.capabilities.vcs
        );
        let cached = health(
            &base,
            Some("opencode"),
            Some("pw"),
            true,
            Some(ApiVersion::V2),
            &cache,
        )
        .await
        .unwrap();
        assert_eq!(cached, found);
        assert_eq!(docs.load(Ordering::SeqCst), 1);
        server.abort();
    }

    #[tokio::test]
    async fn v2_busy_sessions_and_doctor_use_v2_endpoints_and_location_query() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0; 4096];
                    let n = stream.read(&mut buf).await.unwrap();
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let line = req.lines().next().unwrap_or_default().to_string();
                    log.lock().unwrap().push(line.clone());
                    let body = if line.starts_with("GET /api/info ") {
                        json!({"version":"2.4.5","pid":1,"urls":[],"paths":{"tmp":"/tmp"}})
                            .to_string()
                    } else if line.starts_with("GET /openapi.json ") {
                        json!({"paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}}).to_string()
                    } else if line.starts_with("GET /api/session/active") {
                        json!({"data":{"ses_1":{"type":"running"},"ses_2":{"type":"idle"}}})
                            .to_string()
                    } else if line.starts_with("GET /api/mcp") {
                        json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"connected"}}]}).to_string()
                    } else if line.starts_with("GET /api/provider") {
                        json!({"location":{"directory":"/w"},"data":[{"id":"opencode","name":"OpenCode"}]}).to_string()
                    } else if line.starts_with("GET /api/model") {
                        json!({"location":{"directory":"/w"},"data":[{"id":"m1","enabled":true,"status":"active"},{"id":"m2","enabled":false,"status":"active"}]}).to_string()
                    } else {
                        "{}".to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let ext: Profile = serde_json::from_value(
            json!({"id":"v2ext","name":"V2","kind":"external","directory":"/w","baseUrl":base}),
        )
        .unwrap();
        manager.save(ext, false).unwrap();
        let report = manager.doctor(Some("v2ext")).await.unwrap();
        let checks = report["checks"].as_array().unwrap();
        assert!(checks.iter().any(|c| c["id"] == "opencode"
            && c["status"] == "ok"
            && c["runtime"]["apiVersion"] == "v2"));
        assert!(
            checks
                .iter()
                .any(|c| c["id"] == "mcp" && c["status"] == "ok")
        );
        assert!(
            checks
                .iter()
                .any(|c| c["id"] == "model" && c["providerCount"] == 1 && c["modelCount"] == 1)
        );
        assert!(
            seen.lock()
                .unwrap()
                .iter()
                .any(|l| l.contains("/api/mcp?location%5Bdirectory%5D=%2Fw"))
        );

        let mut rec = native_record(process::identity(std::process::id()).unwrap());
        rec.profile_id = "v2ext".into();
        rec.instance = "rid-v2".into();
        rec.base_url = base;
        rec.api_version = Some(ApiVersion::V2);
        manager.persist(&rec).unwrap();
        let busy = manager.busy_sessions("rid-v2", "/w").await.unwrap();
        assert_eq!(busy.busy, vec!["ses_1"]);
        server.abort();
    }

    #[test]
    fn an_unanswered_version_check_is_a_guess_never_a_detected_v1() {
        use ApiVersion::*;
        assert_eq!(
            choose_api(Some(V2), Some(V1)),
            ApiChoice::Probed(V2),
            "an answer wins over the record"
        );
        assert_eq!(choose_api(Some(V1), None), ApiChoice::Probed(V1));
        assert_eq!(choose_api(None, Some(V2)), ApiChoice::LastRecorded(V2));
        assert_eq!(choose_api(None, None), ApiChoice::Default);
        assert_eq!(
            (
                ApiChoice::Default.api(),
                ApiChoice::Default.guessed(),
                ApiChoice::Probed(V1).guessed()
            ),
            (V1, true, false)
        );
        assert_eq!(api_warning(ApiChoice::Probed(V1), None), None);
        let recorded = api_warning(ApiChoice::LastRecorded(V2), None).unwrap();
        assert!(
            recorded.contains("v2 options last recorded") && recorded.contains("confirmed"),
            "{recorded}"
        );
        let reported = api_warning(ApiChoice::Default, Some(Restart::Reported(V2))).unwrap();
        assert!(
            reported.contains("v1 options")
                && reported
                    .contains("reported OpenCode v2, so it was restarted once with the v2 options"),
            "{reported}"
        );
        let exited = api_warning(ApiChoice::Default, Some(Restart::Exited(V2))).unwrap();
        assert!(
            exited.contains(
                "exited with those options, so it was restarted once with the v2 options"
            ),
            "{exited}"
        );
    }
    #[test]
    fn a_recorded_api_version_outlives_the_runtime_but_not_a_changed_executable() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"windows","directory":home.path(),"executable":home.path().join("opencode.exe")})).unwrap();
        manager.save(profile.clone(), false).unwrap();
        let mut record = native_record(gone());
        record.api_version = Some(ApiVersion::V2);
        manager.persist(&record).unwrap();
        manager
            .store
            .update(|config| {
                config.runtimes.clear();
                Ok(())
            })
            .unwrap();
        let recorded = || manager.store.read().unwrap().api_versions.get("p").copied();
        assert_eq!(recorded(), Some(ApiVersion::V2));
        let mut renamed = profile.clone();
        renamed.name = "Renamed".into();
        manager.save(renamed, false).unwrap();
        assert_eq!(
            recorded(),
            Some(ApiVersion::V2),
            "an edit that keeps the executable keeps the version"
        );
        let mut moved = profile;
        moved.executable = Some(
            home.path()
                .join("other-opencode.exe")
                .to_string_lossy()
                .into_owned(),
        );
        manager.save(moved, false).unwrap();
        assert_eq!(recorded(), None);
    }

    #[tokio::test]
    async fn doctor_reports_a_broken_profile_and_still_checks_the_others() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        manager.save(serde_json::from_value(json!({"id":"b-ok","name":"OK","kind":"external","directory":"/w","baseUrl":"http://127.0.0.1:9","password":"doctor-private"})).unwrap(),false).unwrap();
        // Stored without validation, as an older or hand-edited runtime.json can be: status refuses its id.
        let broken: Profile = serde_json::from_value(json!({"id":"a broken","name":"Broken","kind":"external","directory":"/w","baseUrl":"http://127.0.0.1:9"})).unwrap();
        manager
            .store
            .update(|config| {
                config.profiles.insert(broken.id.clone(), broken);
                Ok(())
            })
            .unwrap();
        let report = manager.doctor(None).await.unwrap();
        let checks = report["checks"].as_array().unwrap();
        let failed = checks
            .iter()
            .find(|c| c["profileId"] == "a broken" && c["id"] == "opencode")
            .expect("the broken profile has its own entry");
        assert_eq!(
            (failed["status"].as_str(), failed["message"].as_str()),
            (Some("error"), Some("Invalid profile id")),
            "{report}"
        );
        for id in ["opencode", "mcp", "model"] {
            assert!(
                checks
                    .iter()
                    .any(|c| c["profileId"] == "b-ok" && c["id"] == id),
                "{id} of the other profile: {report}"
            );
        }
        assert_eq!(report["ok"], false);
        assert!(!report.to_string().contains("doctor-private"));
        let missing = manager.doctor(Some("absent")).await.unwrap();
        assert!(
            missing["checks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["profileId"] == "absent"
                    && c["status"] == "error"
                    && c["message"] == "Unknown runtime profile"),
            "{missing}"
        );
    }

    #[test]
    fn v2_overlay_writes_mcp_servers_browser_with_disabled_false() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
        let mut env = BTreeMap::from([(
            "OPENCODE_CONFIG_CONTENT".into(),
            json!({"mcp":{"servers":{"other":{"type":"local","command":["x"]}}}}).to_string(),
        )]);
        manager
            .overlay_for(&profile, &mut env, ApiVersion::V2, false)
            .unwrap();
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(value["mcp"]["servers"]["other"]["type"], "local");
        assert_eq!(value["mcp"]["servers"]["browser"]["disabled"], false);
        assert_eq!(
            value["mcp"]["servers"]["browser"]["environment"]["AGENT_BROWSER_PORT"],
            "54321"
        );
    }

    #[test]
    fn v2_overlay_offers_the_browser_tools_natively_rather_than_through_code_mode() {
        // In Code Mode, OpenCode 2.4.5 and 2.5.1 describe a server named `browser` with the text of their own
        // desktop-app browser (`browser.tabs.open({ url })`) and show none of its tool schemas.
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
        let mut env = BTreeMap::new();
        manager
            .overlay_for(&profile, &mut env, ApiVersion::V2, false)
            .unwrap();
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(value["mcp"]["servers"]["browser"]["codemode"], false);
        let mut v1 = BTreeMap::new();
        manager
            .overlay_for(&profile, &mut v1, ApiVersion::V1, false)
            .unwrap();
        let value: Value = serde_json::from_str(&v1["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert!(
            value["mcp"]["browser"].get("codemode").is_none(),
            "v1 has no Code Mode option"
        );
    }

    fn fixture_profile() -> Profile {
        serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap()
    }

    #[test]
    fn with_code_mode_off_or_on_v1_the_overlay_is_what_it_was() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let exe = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let environment = json!({"AGENT_BROWSER_HOME":home.path().to_string_lossy(),"AGENT_BROWSER_PORT":"54321","AGENT_BROWSER_RUNTIME_ID":"rid-1"});
        let run = |api, code_mode| {
            let mut env =
                BTreeMap::from([("AGENT_BROWSER_RUNTIME_ID".to_string(), "rid-1".to_string())]);
            let key = manager
                .overlay_for(&fixture_profile(), &mut env, api, code_mode)
                .unwrap();
            (key, env["OPENCODE_CONFIG_CONTENT"].clone())
        };
        let v2 = json!({"mcp":{"servers":{"browser":{"type":"local","command":[exe,"mcp"],"environment":environment,"disabled":false,"codemode":false}}}}).to_string();
        let v1 = json!({"mcp":{"browser":{"type":"local","command":[exe,"mcp"],"environment":environment,"enabled":true}}}).to_string();
        assert_eq!(run(ApiVersion::V2, false), ("browser", v2));
        assert_eq!(run(ApiVersion::V1, false), ("browser", v1.clone()));
        assert_eq!(
            run(ApiVersion::V1, true),
            ("browser", v1),
            "v1 has no Code Mode"
        );
    }

    #[test]
    fn code_mode_registers_one_agentbrowser_server_with_code_mode_on() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let own = json!({"type":"local","command":["/old/bridge","mcp"],"environment":{"AGENT_BROWSER_HOME":"/old","AGENT_BROWSER_PORT":"1"},"disabled":false,"codemode":false});
        let inherited =
            json!({"mcp":{"servers":{"browser":own,"other":{"type":"local","command":["x"]}}}})
                .to_string();
        let mut env = BTreeMap::from([
            ("OPENCODE_CONFIG_CONTENT".to_string(), inherited),
            ("AGENT_BROWSER_RUNTIME_ID".to_string(), "rid-1".to_string()),
        ]);
        let key = manager
            .overlay_for(&fixture_profile(), &mut env, ApiVersion::V2, true)
            .unwrap();
        assert_eq!(key, crate::mcp::CODE_MODE_SERVER);
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        let servers = value["mcp"]["servers"].as_object().unwrap();
        let server = &servers["agentbrowser"];
        assert_eq!(server["codemode"], true);
        assert_eq!(server["disabled"], false);
        assert_eq!(server["command"][1], "mcp");
        assert_eq!(server["environment"]["AGENT_BROWSER_CODEMODE"], "1");
        assert_eq!(server["environment"]["AGENT_BROWSER_RUNTIME_ID"], "rid-1");
        assert_eq!(server["environment"]["AGENT_BROWSER_PORT"], "54321");
        // The earlier entry, and the one the installer wrote into the user's own settings, would be a second
        // active copy: a whole entry with disabled:true replaces it.
        assert_eq!(
            servers["browser"],
            json!({"type":"local","command":[server["command"][0].clone(),"mcp"],"disabled":true}),
            "{value}"
        );
        assert_eq!(
            servers
                .values()
                .filter(|entry| entry["disabled"] == false)
                .count(),
            1,
            "one active browser server: {value}"
        );
        assert_eq!(
            servers["other"]["command"],
            json!(["x"]),
            "other servers stay"
        );
    }

    #[test]
    fn a_wsl_proxy_gets_the_code_mode_variable_through_wslenv() {
        let environment = mcp_environment(
            std::path::Path::new("/home"),
            4317,
            Some("rid-1"),
            &["AB_ADDED"],
            true,
            true,
        );
        let forwarded: Vec<&str> = environment["WSLENV"].as_str().unwrap().split(':').collect();
        for key in [
            "AGENT_BROWSER_HOME/w",
            "AGENT_BROWSER_PORT/w",
            "AGENT_BROWSER_RUNTIME_ID/w",
            "AGENT_BROWSER_PROFILE_ENV_KEYS/w",
            "AGENT_BROWSER_CODEMODE/w",
        ] {
            assert!(forwarded.contains(&key), "{key} in {forwarded:?}");
        }
        let native = mcp_environment(
            std::path::Path::new("/home"),
            4317,
            Some("rid-1"),
            &[],
            true,
            false,
        );
        assert!(
            native.get("AGENT_BROWSER_CODEMODE").is_none()
                && !native["WSLENV"].as_str().unwrap().contains("CODEMODE")
        );
        assert!(
            mcp_environment(std::path::Path::new("/home"), 4317, None, &[], false, true)
                .get("WSLENV")
                .is_none()
        );
    }

    #[test]
    fn the_code_mode_setting_starts_at_the_bridge_default_and_is_kept() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        assert_eq!(
            manager.settings().unwrap(),
            json!({"codeMode":CODE_MODE_DEFAULT,"codeModeDefault":CODE_MODE_DEFAULT,"codeModeChosen":false})
        );
        manager
            .save_settings(&json!({"codeMode":!CODE_MODE_DEFAULT}))
            .unwrap();
        let reopened = Manager::new(home.path().into(), 54321);
        assert_eq!(reopened.settings().unwrap()["codeMode"], !CODE_MODE_DEFAULT);
        assert_eq!(reopened.settings().unwrap()["codeModeChosen"], true);
        assert!(reopened.save_settings(&json!({"codeMode":"yes"})).is_err());
        // null goes back to the default.
        assert_eq!(
            reopened.save_settings(&json!({"codeMode":null})).unwrap()["codeModeChosen"],
            false
        );
        assert!(
            !std::fs::read_to_string(home.path().join("runtime.json"))
                .unwrap()
                .contains("codeMode"),
            "an unchosen setting is not written"
        );
    }

    #[test]
    fn a_record_names_the_server_it_was_started_with() {
        let old: RuntimeRecord = serde_json::from_value(
            serde_json::to_value(native_record(
                process::identity(std::process::id()).unwrap(),
            ))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            old.mcp_key(),
            "browser",
            "records from before Code Mode used browser"
        );
        assert!(
            serde_json::to_value(&old)
                .unwrap()
                .get("mcpServer")
                .is_none()
        );
        let mut code = old.clone();
        code.mcp_server = Some("agentbrowser".into());
        assert_eq!(code.mcp_key(), "agentbrowser");
    }

    fn native_record(launcher: Identity) -> RuntimeRecord {
        RuntimeRecord {
            profile_id: "p".into(),
            instance: "rid".into(),
            base_url: "http://127.0.0.1:65531".into(),
            username: "opencode".into(),
            password: "private".into(),
            launcher,
            server: None,
            wsl_owner_file: None,
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(4317),
            bridge_executable: None,
            wsl_keeper: None,
            mcp_server: None,
        }
    }
    // No process can have this id: Linux caps PIDs far below it and Windows PIDs are multiples of four.
    fn gone() -> Identity {
        Identity {
            pid: 4_000_000_001,
            created: 1,
            image: "ended-fixture".into(),
        }
    }

    #[tokio::test]
    async fn status_forgets_a_native_runtime_whose_processes_ended() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"windows","directory":home.path(),"executable":std::env::current_exe().unwrap()})).unwrap();
        manager.save(profile.clone(), false).unwrap();
        manager.persist(&native_record(gone())).unwrap();
        assert_eq!(manager.status("p").await.unwrap()["state"], "stopped");
        assert!(
            manager.store.read().unwrap().runtimes.is_empty(),
            "a record of ended processes must not keep blocking profile edits"
        );
        manager.save(profile, false).unwrap();
    }

    #[test]
    fn profile_edit_drops_an_ended_native_record_but_not_a_live_one() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"windows","directory":home.path(),"executable":std::env::current_exe().unwrap()})).unwrap();
        manager.save(profile.clone(), false).unwrap();
        manager
            .persist(&native_record(
                process::identity(std::process::id()).unwrap(),
            ))
            .unwrap();
        assert!(
            manager.save(profile.clone(), false).is_err(),
            "a live runtime still has to be stopped first"
        );
        manager.persist(&native_record(gone())).unwrap();
        manager.save(profile, false).unwrap();
        assert!(manager.store.read().unwrap().runtimes.is_empty());
    }

    #[tokio::test]
    async fn an_unverifiable_wsl_record_is_retained_by_status_and_profile_edit() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"wsl","distribution":"agent-browser-absent-fixture","directory":"/tmp","executable":"/bin/true"})).unwrap();
        manager.save(profile.clone(), false).unwrap();
        let mut record = native_record(gone());
        record.wsl_owner_file = Some("/mnt/c/agent-browser-absent-fixture/rid.owner".into());
        manager.persist(&record).unwrap();
        assert_eq!(manager.status("p").await.unwrap()["state"], "error");
        assert!(manager.save(profile, false).is_err());
        assert_eq!(
            manager.store.read().unwrap().runtimes["p"].instance,
            "rid",
            "unknown WSL state keeps the ownership record"
        );
    }

    #[test]
    fn installer_create_only_does_not_replace_an_existing_profile() {
        let home = tempfile::tempdir().unwrap();
        let first = Manager::new(home.path().into(), 4317);
        let second = Manager::new(home.path().into(), 4317);
        let profile: Profile=serde_json::from_value(json!({"id":"existing","name":"Original","kind":"external","directory":"/fixture","baseUrl":"https://example.test","password":"original-secret"})).unwrap();
        first.save_new(profile.clone(), false).unwrap();
        let mut changed = profile;
        changed.name = "Changed".into();
        changed.password = Some("replacement-secret".into());
        assert!(second.save_new(changed, false).is_err());
        assert_eq!(first.list().unwrap()["profiles"][0]["name"], "Original");
        assert_eq!(
            first.profile("existing").unwrap().password.as_deref(),
            Some("original-secret")
        );
    }

    #[tokio::test]
    async fn review_status_holds_profile_locks_until_inspection_finishes() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let home = tempfile::tempdir().unwrap();
        let manager = Arc::new(Manager::new(home.path().into(), 4317));
        let other = Manager::new(home.path().into(), 4317);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"external","directory":"/fixture","baseUrl":format!("http://{}",listener.local_addr().unwrap())})).unwrap();
        manager.save(profile.clone(), false).unwrap();
        let (entered, inspecting) = tokio::sync::oneshot::channel();
        let (release, resume) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 4];
            stream.read_exact(&mut request).await.unwrap();
            assert_eq!(&request, b"GET ");
            entered.send(()).unwrap();
            resume.await.unwrap();
            stream
                .write_all(
                    b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let inspecting_manager = manager.clone();
        let status = tokio::spawn(async move { inspecting_manager.status("fixture").await });
        tokio::time::timeout(Duration::from_secs(2), inspecting)
            .await
            .unwrap()
            .unwrap();
        let local_blocked = manager.lock("fixture").try_lock().is_err();
        let other_manager_blocked = other.save(profile.clone(), false).is_err();
        release.send(()).unwrap();
        assert_eq!(status.await.unwrap().unwrap()["state"], "error");
        server.await.unwrap();
        assert!(
            local_blocked,
            "Stop must not race an in-flight status inspection"
        );
        assert!(
            other_manager_blocked,
            "Profile edits from another manager must not race status either"
        );
        assert!(manager.lock("fixture").try_lock().is_ok());
        other.save(profile, false).unwrap();
    }

    #[test]
    fn overlay_preserves_settings_and_uses_actual_bridge_port() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
        let mut env = BTreeMap::from([("OPENCODE_CONFIG_CONTENT".into(),json!({"model":"fixture/model","provider":{"fixture":{"options":{"secret":"private"}}},"plugin":["fixture"],"mcp":{"existing":{"enabled":false}}}).to_string())]);
        manager.overlay(&profile, &mut env).unwrap();
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(value["model"], "fixture/model");
        assert_eq!(value["provider"]["fixture"]["options"]["secret"], "private");
        assert_eq!(value["plugin"], json!(["fixture"]));
        assert_eq!(value["mcp"]["existing"]["enabled"], false);
        assert_eq!(
            value["mcp"]["browser"]["environment"]["AGENT_BROWSER_PORT"],
            "54321"
        );
    }
    #[test]
    fn overlay_hands_the_mcp_proxy_an_absolute_home() {
        let manager = Manager::new("relative-home".into(), 54321);
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
        let mut env = BTreeMap::new();
        manager.overlay(&profile, &mut env).unwrap();
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        let home = value["mcp"]["browser"]["environment"]["AGENT_BROWSER_HOME"]
            .as_str()
            .unwrap();
        assert!(
            std::path::Path::new(home).is_absolute(),
            "the proxy runs in the project directory: {home}"
        );
    }
    #[test]
    fn overlay_names_the_profile_variables_the_proxy_must_not_pass_on() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let kinds: &[&str] = if cfg!(windows) {
            &["windows", "wsl"]
        } else {
            &["windows"]
        };
        for kind in kinds {
            let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":kind,"distribution":"Ubuntu","directory":"/fixture","executable":"/fixture/opencode",
                "env":{"AB_FIXTURE_ADDED_ONE":"1","AB_FIXTURE_ADDED_TWO":"2","PATH":"/profile/bin","OPENCODE_CONFIG_CONTENT":"{}"}})).unwrap();
            assert!(
                std::env::var_os("PATH").is_some()
                    && std::env::var_os("AB_FIXTURE_ADDED_ONE").is_none()
            );
            let mut env = profile.env.clone().unwrap();
            env.insert("AGENT_BROWSER_RUNTIME_ID".into(), "rid-1".into());
            manager.overlay(&profile, &mut env).unwrap();
            let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
            let environment = &value["mcp"]["browser"]["environment"];
            assert_eq!(
                environment["AGENT_BROWSER_PROFILE_ENV_KEYS"],
                "AB_FIXTURE_ADDED_ONE,AB_FIXTURE_ADDED_TWO",
                "an inherited key such as PATH cannot be restored and is not listed"
            );
            if *kind == "wsl" {
                assert!(
                    environment["WSLENV"]
                        .as_str()
                        .unwrap()
                        .split(':')
                        .any(|entry| entry == "AGENT_BROWSER_PROFILE_ENV_KEYS/w")
                );
            }
        }
        let plain: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
        let mut env = BTreeMap::new();
        manager.overlay(&plain, &mut env).unwrap();
        let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert!(
            value["mcp"]["browser"]["environment"]
                .get("AGENT_BROWSER_PROFILE_ENV_KEYS")
                .is_none()
        );
    }
    #[test]
    fn overlay_hands_the_runtime_id_to_the_browser_mcp() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let kinds: &[(&str, bool)] = if cfg!(windows) {
            &[("windows", false), ("wsl", true)]
        } else {
            &[("windows", false)]
        };
        for (kind, wsl) in kinds {
            let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":kind,"distribution":"Ubuntu","directory":"/fixture","executable":"/fixture/opencode"})).unwrap();
            let mut env =
                BTreeMap::from([("AGENT_BROWSER_RUNTIME_ID".to_string(), "rid-1".to_string())]);
            manager.overlay(&profile, &mut env).unwrap();
            let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
            assert_eq!(
                value["mcp"]["browser"]["environment"]["AGENT_BROWSER_RUNTIME_ID"],
                "rid-1"
            );
            assert_eq!(
                value["mcp"]["browser"]["environment"]["WSLENV"]
                    .as_str()
                    .is_some_and(|v| v.split(':').any(|e| e == "AGENT_BROWSER_RUNTIME_ID/w")),
                *wsl
            );
        }
    }
}

#[cfg(all(test, unix))]
mod stop_all_tests {
    use super::*;
    #[tokio::test]
    async fn r03_listener_record_write_failure_preserves_existing_runtime() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let owned = process::spawn("/bin/sleep", &["60".into()], None, &BTreeMap::new()).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":home.path(),"executable":"/bin/sleep"})).unwrap();
        let mut record = RuntimeRecord {
            profile_id: "fixture".into(),
            instance: "fixture".into(),
            base_url: "http://127.0.0.1:65531".into(),
            username: "opencode".into(),
            password: "fixture-private".into(),
            launcher: owned.clone(),
            server: Some(owned.clone()),
            wsl_owner_file: None,
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(4317),
            bridge_executable: None,
            wsl_keeper: None,
            mcp_server: None,
        };
        std::fs::create_dir(home.path().join("runtime.json")).unwrap();
        let result = manager.verify_listener(&profile, &mut record).await;
        let alive = process::matches(&owned);
        process::terminate(&owned);
        assert!(
            result.is_err(),
            "Fixture must fail to persist the listener identity"
        );
        assert!(
            alive,
            "A status/reuse check must not terminate the existing runtime when persistence fails"
        );
    }
    #[tokio::test]
    async fn read_paths_do_not_rewrite_an_unchanged_runtime_record() {
        use std::os::unix::fs::MetadataExt;
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let own = process::identity(std::process::id()).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":home.path(),"executable":"/bin/sleep"})).unwrap();
        let mut record = RuntimeRecord {
            profile_id: "fixture".into(),
            instance: "fixture".into(),
            base_url: "http://127.0.0.1:65531".into(),
            username: "opencode".into(),
            password: "fixture-private".into(),
            launcher: own.clone(),
            server: Some(own),
            wsl_owner_file: None,
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(4317),
            bridge_executable: None,
            wsl_keeper: None,
            mcp_server: None,
        };
        manager.persist(&record).unwrap();
        let file = || {
            std::fs::metadata(home.path().join("runtime.json"))
                .unwrap()
                .ino()
        };
        let before = file();
        assert!(
            manager
                .verify_listener(&profile, &mut record)
                .await
                .unwrap()
        );
        assert_eq!(
            file(),
            before,
            "a status poll must not republish runtime.json when nothing changed"
        );
        record.version = Some("1.18.29".into());
        manager.persist_changed(&record).unwrap();
        assert_ne!(file(), before, "a changed record is still written");
        assert_eq!(
            manager.store.read().unwrap().runtimes["fixture"]
                .version
                .as_deref(),
            Some("1.18.29")
        );
    }
    #[tokio::test]
    async fn doctor_inspects_a_managed_runtime_only_under_the_profile_lock() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let own = process::identity(std::process::id()).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":home.path(),"executable":"/bin/sleep"})).unwrap();
        manager
            .persist(&RuntimeRecord {
                profile_id: "fixture".into(),
                instance: "fixture".into(),
                base_url: "http://127.0.0.1:9".into(),
                username: "opencode".into(),
                password: "fixture-private".into(),
                launcher: own,
                server: None,
                wsl_owner_file: None,
                version: None,
                api_version: None,
                api_guess: None,
                capabilities: None,
                bridge_port: Some(4317),
                bridge_executable: None,
                wsl_keeper: None,
                mcp_server: None,
            })
            .unwrap();
        let held = manager.operation_lock("fixture").unwrap();
        let busy = manager
            .diagnostic_api(&profile, "mcp", false)
            .await
            .unwrap_err();
        assert!(
            busy.message.contains("Another operation"),
            "{}",
            busy.message
        );
        drop(held);
        let unreachable = manager
            .diagnostic_api(&profile, "mcp", false)
            .await
            .unwrap_err();
        assert!(
            !unreachable.message.contains("Another operation"),
            "{}",
            unreachable.message
        );
        assert!(
            manager.operation_lock("fixture").is_ok(),
            "the lock is released before the HTTP request returns"
        );
    }
    #[tokio::test]
    async fn stop_all_terminates_owned_processes_and_preserves_external_profiles() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let owned = process::spawn("/bin/sleep", &["60".into()], None, &BTreeMap::new()).unwrap();
        let external =
            process::spawn("/bin/sleep", &["60".into()], None, &BTreeMap::new()).unwrap();
        let managed: Profile = serde_json::from_value(json!({"id":"owned","name":"Owned fixture","kind":"windows","directory":home.path(),"executable":"/bin/sleep"})).unwrap();
        manager.save(managed, false).unwrap();
        let other: Profile = serde_json::from_value(json!({"id":"external","name":"External fixture","kind":"external","directory":"/fixture","baseUrl":"http://127.0.0.1:65530"})).unwrap();
        manager.save(other, false).unwrap();
        manager
            .persist(&RuntimeRecord {
                profile_id: "owned".into(),
                instance: "fixture".into(),
                base_url: "http://127.0.0.1:65531".into(),
                username: "opencode".into(),
                password: "fixture-private".into(),
                launcher: owned.clone(),
                server: Some(owned.clone()),
                wsl_owner_file: None,
                version: None,
                api_version: None,
                api_guess: None,
                capabilities: None,
                bridge_port: Some(4317),
                bridge_executable: None,
                wsl_keeper: None,
                mcp_server: None,
            })
            .unwrap();
        let result = manager.stop_all().await.unwrap();
        assert_eq!(result["stoppedProfiles"], json!(["owned"]));
        assert_eq!(result["skippedExternal"], json!(["external"]));
        assert_eq!(result["errors"], json!([]));
        assert!(!process::matches(&owned));
        assert!(process::matches(&external));
        assert!(!result.to_string().contains("fixture-private"));
        process::terminate(&external);
        assert!(manager.store.read().unwrap().runtimes.is_empty());
        assert_eq!(
            manager.list().unwrap()["profiles"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }
}

#[cfg(test)]
mod overlay_identity_tests {
    use super::*;
    #[test]
    fn automatic_ports_are_reserved_across_profiles_before_a_process_binds() {
        let home = tempfile::tempdir().unwrap();
        let one = Manager::new(home.path().into(), 4317);
        let two = Manager::new(home.path().into(), 4317);
        let first = one.reserve_port("first", None).unwrap();
        let second = two.reserve_port("second", None).unwrap();
        assert_ne!(first.port, second.port);
        assert_eq!(one.store.read().unwrap().reservations.len(), 2);
        drop(first);
        drop(second);
        assert!(one.store.read().unwrap().reservations.is_empty());
    }
    #[test]
    fn wsl_relay_is_recognised_under_the_actual_windows_and_program_files_folders() {
        for image in [
            r"D:\Program Files\WSL\wslrelay.exe",
            r"d:\program files\wsl\WSLHOST.EXE",
            r"D:\Windows\System32\wslhost.exe",
            r"D:\Program Files\WindowsApps\MicrosoftCorporationII.WindowsSubsystemForLinux_2.7.12.0_x64__8wekyb3d8bbwe\wslrelay.exe",
        ] {
            assert!(
                wsl_relay_image(image, r"D:\Windows", r"D:\Program Files"),
                "{image}"
            );
        }
        assert!(wsl_relay_image(
            r"C:\Program Files\WSL\wslrelay.exe",
            r"C:\Windows\",
            r"C:\Program Files\"
        ));
        for image in [
            r"C:\Program Files\WSL\wslrelay.exe",
            r"D:\Users\fixture\wslrelay.exe",
            r"D:\Program Files\WSL\other.exe",
            r"D:\Program Files\WSLX\wslrelay.exe",
        ] {
            assert!(
                !wsl_relay_image(image, r"D:\Windows", r"D:\Program Files"),
                "{image}"
            );
        }
    }
    #[test]
    fn overlay_reuse_requires_same_port_and_an_existing_original_bridge_executable() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54321);
        let executable = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let mut record = RuntimeRecord {
            profile_id: "fixture".into(),
            instance: "fixture".into(),
            base_url: "http://127.0.0.1:4096".into(),
            username: "opencode".into(),
            password: "private".into(),
            launcher: process::identity(std::process::id()).unwrap(),
            server: None,
            wsl_owner_file: None,
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(54321),
            bridge_executable: Some(executable),
            wsl_keeper: None,
            mcp_server: None,
        };
        assert!(manager.overlay_current(&record));
        record.bridge_port = Some(4317);
        assert!(!manager.overlay_current(&record));
        record.bridge_port = Some(54321);
        record.bridge_executable = Some(
            home.path()
                .join("removed-bridge.exe")
                .to_string_lossy()
                .into_owned(),
        );
        assert!(!manager.overlay_current(&record));
    }
}

#[cfg(all(test, unix))]
mod lock_release_tests {
    use super::*;
    #[test]
    fn profile_lock_explicitly_unlocks_even_while_a_child_descriptor_copy_exists() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let held = manager.operation_lock("fixture").unwrap();
        let inherited = held.try_clone().unwrap();
        drop(held);
        assert!(
            manager.operation_lock("fixture").is_ok(),
            "Closing only the parent's fd must not leave the operation lock held by a forked child"
        );
        drop(inherited);
    }
}

#[cfg(all(test, unix))]
mod wsl_start_tests {
    use super::*;
    fn control(owner: &std::path::Path, instance: &str, mode: &str) -> Option<i32> {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                instance,
                mode,
                "0000",
            ])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .code()
    }
    #[test]
    fn r04_launch_records_identity_before_cd_can_fail() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        let status = std::process::Command::new("/usr/bin/setsid")
            .args([
                "--wait",
                "/bin/sh",
                "-c",
                WSL_LAUNCH,
                "fixture",
                "/nonexistent-agent-browser-fixture",
                owner.to_str().unwrap(),
                "fixture",
                "/bin/true",
            ])
            .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(!status.success());
        assert!(std::fs::read_to_string(&owner).unwrap().contains("fixture"));
        assert_eq!(control(&owner, "fixture", "state"), Some(11));
    }
    #[test]
    fn review_wsl_launch_requires_matching_persisted_start_permit() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        let executed = home.path().join("executed");
        let mut child = std::process::Command::new("/usr/bin/setsid")
            .args([
                "--wait",
                "/bin/sh",
                "-c",
                WSL_LAUNCH,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                "/bin/sh",
                "-c",
                "printf executed > \"$1\"",
                "fixture",
                executed.to_str().unwrap(),
            ])
            .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
            .spawn()
            .unwrap();
        for _ in 0..100 {
            if owner.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(150));
        let before = executed.exists();
        std::fs::write(home.path().join("owner.start"), "wrong-instance").unwrap();
        std::thread::sleep(Duration::from_millis(150));
        let wrong = executed.exists();
        std::fs::write(home.path().join("owner.start"), "fixture").unwrap();
        let status = child.wait().unwrap();
        assert!(
            !before && !wrong,
            "An unpersisted or wrong-instance launch must not execute OpenCode"
        );
        assert!(
            status.success() && executed.exists(),
            "The matching persisted start permit must allow execution"
        );
    }
    #[test]
    fn r04_missing_corrupt_and_nonce_mismatched_markers_are_never_dead() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        assert_eq!(control(&owner, "fixture", "state"), Some(21));
        for marker in [
            "",
            "pending wrong\n",
            "pending fixture extra\n",
            "0 0 fixture\n",
            "1234 0 wrong\n",
            "1234 invalid fixture\n",
            "1234 123 fixture malformed-boot\n",
        ] {
            std::fs::write(&owner, marker).unwrap();
            assert!(![Some(0), Some(10), Some(11)].contains(&control(&owner, "fixture", "state")));
        }
        std::fs::write(&owner, "pending fixture\n").unwrap();
        assert_eq!(control(&owner, "fixture", "state"), Some(10));
        assert_ne!(control(&owner, "fixture", "stop"), Some(0));
    }
    #[test]
    fn r04_running_owner_is_verified_and_stops_only_its_own_group() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        let mut child = std::process::Command::new("/usr/bin/setsid")
            .args([
                "--wait",
                "/bin/sh",
                "-c",
                WSL_LAUNCH,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                "/bin/sleep",
                "5",
            ])
            .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
            .spawn()
            .unwrap();
        for _ in 0..50 {
            if control(&owner, "fixture", "state") == Some(0) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(control(&owner, "fixture", "state"), Some(0));
        assert_ne!(control(&owner, "wrong", "stop"), Some(0));
        assert_eq!(control(&owner, "fixture", "state"), Some(0));
        assert_eq!(control(&owner, "fixture", "stop"), Some(0));
        child.wait().unwrap();
        assert_eq!(control(&owner, "fixture", "state"), Some(11));
    }
    #[test]
    fn a_group_that_ignores_sigterm_is_only_ended_by_the_kill_stage() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        std::fs::write(home.path().join("owner.start"), "fixture").unwrap();
        let mut child = std::process::Command::new("/usr/bin/setsid")
            .args([
                "--wait",
                "/bin/sh",
                "-c",
                WSL_LAUNCH,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                "/bin/sh",
                "-c",
                "trap '' TERM; n=0; while [ $n -lt 30 ]; do /bin/sleep 1; n=$((n+1)); done",
            ])
            .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
            .spawn()
            .unwrap();
        for _ in 0..200 {
            if control(&owner, "fixture", "state") == Some(0) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(control(&owner, "fixture", "state"), Some(0));
        assert_eq!(control(&owner, "fixture", "stop"), Some(0));
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(
            control(&owner, "fixture", "state"),
            Some(0),
            "premise: SIGTERM alone leaves this group running"
        );
        assert_ne!(
            control(&owner, "wrong", "kill"),
            Some(0),
            "a foreign nonce is never killed"
        );
        assert_eq!(control(&owner, "fixture", "state"), Some(0));
        assert_eq!(control(&owner, "fixture", "kill"), Some(0));
        // The fixture ends itself after 30 seconds; a missing kill stage must fail, not hang.
        let mut ended = false;
        for _ in 0..500 {
            if child.try_wait().unwrap().is_some() {
                ended = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(ended, "SIGKILL must end the group");
        assert_eq!(control(&owner, "fixture", "state"), Some(11));
    }
    #[test]
    fn stop_escalates_to_sigkill_only_after_the_grace_period() {
        assert_eq!(wsl_stop_mode(0), "stop");
        assert_eq!(wsl_stop_mode(WSL_TERM_ATTEMPTS - 1), "stop");
        assert_eq!(wsl_stop_mode(WSL_TERM_ATTEMPTS), "kill");
        assert_eq!(wsl_stop_mode(19), "kill");
    }
    #[tokio::test]
    async fn version_probe_refuses_unbounded_output_without_waiting_for_the_process() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let executable = home.path().join("noisy.sh");
        std::fs::write(
            &executable,
            "#!/bin/sh\nhead -c 3000000 /dev/zero | tr '\\000' 1\nexec sleep 30\n",
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"fixture","kind":"windows","directory":home.path(),"executable":executable})).unwrap();
        let started = std::time::Instant::now();
        assert_eq!(installation_check(&profile).await["status"], "error");
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "the probe must stop at its output limit: {:?}",
            started.elapsed()
        );
    }
    #[tokio::test]
    async fn d01_doctor_uses_profile_env_and_directory() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let executable = home.path().join("version.sh");
        std::fs::write(&executable, "#!/bin/sh\n[ \"$AB_VERSION_TEST\" = ready ] && [ \"$PWD\" = \"$AB_DIRECTORY_TEST\" ] || exit 1\nprintf '1.18.29\\n'\n").unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"fixture","kind":"windows","directory":home.path(),"executable":executable,"env":{"AB_VERSION_TEST":"ready","AB_DIRECTORY_TEST":home.path()}})).unwrap();
        assert_eq!(installation_check(&profile).await["status"], "ok");
    }
}

#[cfg(all(test, windows))]
mod wsl_persist_failure_tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires a local WSL Ubuntu distribution; uses only a synthetic sleep process"]
    async fn review_pending_wsl_owner_is_cleaned_after_initial_persist_failure() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let directory = home.path().join("runtime");
        std::fs::create_dir(&directory).unwrap();
        let owner = directory.join("fixture.owner");
        let executed = directory.join("executed");
        std::fs::write(&owner, "pending fixture\n").unwrap();
        let mapped = process::windows_to_wsl(&owner.to_string_lossy()).unwrap();
        let executed_linux = process::windows_to_wsl(&executed.to_string_lossy()).unwrap();
        let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":"Ubuntu","directory":"/tmp","executable":"/bin/sh"})).unwrap();
        let mut args = wsl_args(&profile);
        args.extend([
            "--exec".into(),
            "/usr/bin/setsid".into(),
            "--wait".into(),
            "/bin/sh".into(),
            "-c".into(),
            format!("sleep 1; {WSL_LAUNCH}"),
            "fixture".into(),
            "/tmp".into(),
            mapped.clone(),
            "fixture".into(),
            "/bin/sh".into(),
            "-c".into(),
            "printf executed > \"$1\"; exec /bin/sleep 10".into(),
            "fixture".into(),
            executed_linux,
        ]);
        let mut env = BTreeMap::from([("AGENT_BROWSER_RUNTIME_ID".into(), "fixture".into())]);
        forward_wsl_env(&mut env);
        let launcher = process::spawn(&process::wsl_executable(), &args, None, &env).unwrap();
        let record = RuntimeRecord {
            profile_id: "fixture".into(),
            instance: "fixture".into(),
            base_url: "http://127.0.0.1:65531".into(),
            username: "opencode".into(),
            password: "fixture".into(),
            launcher,
            server: None,
            wsl_owner_file: Some(mapped),
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(4317),
            bridge_executable: None,
            wsl_keeper: None,
            mcp_server: None,
        };
        let pending = std::fs::read_to_string(&owner).unwrap() == "pending fixture\n";
        std::fs::create_dir(home.path().join("runtime.json")).unwrap();
        let persist_failed = manager.persist(&record).is_err();
        let stopped = manager.terminate(&profile, &record).await;
        tokio::time::sleep(Duration::from_millis(1400)).await;
        let late_execution = executed.exists();
        // Always clean this fixture's nonce-verified process group before asserting.
        wsl_control(&profile, &record, "stop").await;
        for _ in 0..30 {
            if matches!(
                wsl_state(&profile, &record).await,
                WslState::Stopped | WslState::NotStarted
            ) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let ended = matches!(
            wsl_state(&profile, &record).await,
            WslState::Stopped | WslState::NotStarted
        );
        if ended {
            process::terminate(&record.launcher);
        }
        assert!(
            pending && persist_failed,
            "Fixture must reach initial persistence failure with a pending owner"
        );
        assert!(ended, "Synthetic WSL process must be cleaned up");
        assert!(
            stopped && !late_execution,
            "Pending cleanup returned before ownership was published; child executed after persistence failed"
        );
    }
}

#[cfg(test)]
mod issue8_runtime_tests {
    use super::*;
    #[tokio::test]
    async fn f15_unmappable_home_returns_invalid_params_before_launch() {
        let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":"Ubuntu","directory":"/tmp","executable":"/bin/true"})).unwrap();
        for home in [
            r"\\server\share\agent-browser",
            r"\\?\C:\fixture\agent-browser",
        ] {
            let manager = Manager::new(home.into(), 4317);
            let result = manager
                .launch_wsl(
                    &profile,
                    65531,
                    "fixture".into(),
                    "fixture".into(),
                    BTreeMap::new(),
                    vec!["/bin/true".into()],
                )
                .await;
            let error = match result {
                Err(error) => error,
                Ok(_) => panic!("Unmappable home must fail before spawning"),
            };
            assert_eq!(error.code, crate::rpc::ErrorCode::InvalidParams);
            assert!(
                error.message.contains("Windows Bridge home"),
                "{}",
                error.message
            );
        }
    }
    #[tokio::test]
    async fn f14_managed_http_ready_mcp_failure_reaches_doctor_details() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut bytes = [0; 8192];
                    let n = stream.read(&mut bytes).await.unwrap();
                    let request = String::from_utf8_lossy(&bytes[..n]);
                    let authorized = request
                        .to_ascii_lowercase()
                        .contains("authorization: basic ");
                    let value = if request.contains("/global/health") {
                        json!({"healthy":true,"version":"1.18.29"})
                    } else if request.contains("/doc") {
                        json!({"paths":{"/session":{},"/provider":{},"/event":{},"/mcp":{}}})
                    } else if request.contains("/mcp") {
                        json!({"browser":{"status":"failed","error":"spawn missing.exe ENOENT private-fixture-detail"}})
                    } else {
                        json!({})
                    };
                    let body = value.to_string();
                    let status = if authorized {
                        "200 OK"
                    } else {
                        "401 Unauthorized"
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes()).await;
                });
            }
        });
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 0);
        let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":home.path(),"executable":home.path().join("absent-opencode.exe")})).unwrap();
        manager.save(profile, false).unwrap();
        let identity = process::identity(std::process::id()).unwrap();
        manager
            .persist(&RuntimeRecord {
                profile_id: "fixture".into(),
                instance: "fixture".into(),
                base_url: format!("http://127.0.0.1:{port}"),
                username: "opencode".into(),
                password: "private-fixture-password".into(),
                launcher: identity.clone(),
                server: Some(identity),
                wsl_owner_file: None,
                version: None,
                api_version: None,
                api_guess: None,
                capabilities: None,
                bridge_port: Some(0),
                bridge_executable: Some(
                    std::env::current_exe()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                ),
                wsl_keeper: None,
                mcp_server: None,
            })
            .unwrap();
        let status = manager.status("fixture").await.unwrap();
        assert_eq!(status["state"], "error");
        let doctor = manager.doctor(Some("fixture")).await.unwrap();
        server.abort();
        assert!(
            doctor["checks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|check| check["id"] == "mcp" && check["reason"] == "executable_missing"),
            "{doctor}"
        );
        assert!(!doctor.to_string().contains("private-fixture"));
        assert!(!status.to_string().contains("private-fixture"));
    }

    #[tokio::test]
    async fn doc_non_2xx_reports_http_status_and_outdated_overlay_sets_reason() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut bytes = [0; 4096];
                    let n = stream.read(&mut bytes).await.unwrap();
                    let req = String::from_utf8_lossy(&bytes[..n]);
                    let (status, body) = if req.contains("/global/health") {
                        (
                            "200 OK",
                            json!({"healthy":true,"version":"1.18.29"}).to_string(),
                        )
                    } else {
                        ("503 Service Unavailable", "unavailable".to_string())
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });
        let err = health(
            &format!("http://127.0.0.1:{port}"),
            None,
            None,
            false,
            None,
            &DocCache::default(),
        )
        .await
        .unwrap_err();
        server.abort();
        assert!(
            err.message.contains("503"),
            "expected 503 in error: {}",
            err.message
        );

        let overlay_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let overlay_port = overlay_listener.local_addr().unwrap().port();
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let profile: Profile = serde_json::from_value(json!({"id":"p1","name":"P1","kind":"windows","directory":home.path(),"executable":home.path().join("absent.exe")})).unwrap();
        manager.save(profile, false).unwrap();
        let identity = process::identity(std::process::id()).unwrap();
        manager
            .persist(&RuntimeRecord {
                profile_id: "p1".into(),
                instance: "inst".into(),
                base_url: format!("http://127.0.0.1:{overlay_port}"),
                username: "opencode".into(),
                password: "pw".into(),
                launcher: identity.clone(),
                server: Some(identity),
                wsl_owner_file: None,
                version: None,
                api_version: None,
                api_guess: None,
                capabilities: None,
                bridge_port: Some(9999),
                bridge_executable: Some(
                    std::env::current_exe()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                ),
                wsl_keeper: None,
                mcp_server: None,
            })
            .unwrap();
        let st = manager.status("p1").await.unwrap();
        drop(overlay_listener);
        assert_eq!(st["state"], "error");
        assert_eq!(st["reason"], "OVERLAY_OUTDATED");
    }
}
