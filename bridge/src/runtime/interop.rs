//! A runtime owns its relay keeper. No user's terminal or init fallback is borrowed.
use super::*;
use std::io::{Read, Write};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keeper {
    pub launcher: Identity,
    pub owner_file: String,
    pub socket: String,
}

/// A pending marker can outlive the version probe, but must not outlive a
/// cancelled start. Once wsl.exe launches, only the runtime may clean it up.
pub(super) struct PendingOwner {
    path: PathBuf,
    mapped: String,
    pub(super) instance: String,
}

impl PendingOwner {
    fn create(path: PathBuf, mapped: String, instance: &str) -> Result<Self, RpcError> {
        let mut file = std::fs::File::create_new(&path)
            .map_err(os_failure("Cannot create WSL ownership marker"))?;
        if let Err(error) = writeln!(file, "pending {instance}") {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(os_failure("Cannot initialize WSL ownership marker")(error));
        }
        Ok(Self {
            path,
            mapped,
            instance: instance.into(),
        })
    }

    fn is_pending(&self) -> bool {
        let expected = format!("pending {}\n", self.instance);
        let mut content = String::new();
        std::fs::File::open(&self.path)
            .and_then(|file| {
                file.take(expected.len() as u64 + 1)
                    .read_to_string(&mut content)
            })
            .is_ok()
            && content == expected
    }

    fn launched(mut self) -> String {
        std::mem::take(&mut self.mapped)
    }
}

impl Drop for PendingOwner {
    fn drop(&mut self) {
        if !self.mapped.is_empty() && self.is_pending() {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub(super) fn wsl_preflight_script() -> String {
    const CHECKS: &str = r#"set -eu
[ -d "$1" ] && [ -x "$1" ] || exit 31
[ -f "$4" ] && [ -x "$4" ] || exit 32
[ "${5:-}" = diagnose ] || { [ -r "$2" ] && [ -w "$2" ] && [ "$(cat "$2")" = "pending $3" ] || exit 33; }
[ -w "$(dirname "$2")" ] || exit 33
for tool in /usr/bin/setsid /usr/bin/timeout /bin/kill; do [ -x "$tool" ] || exit 34; done
for tool in awk cat grep tr readlink mv sleep; do command -v "$tool" >/dev/null || exit 34; done
[ -r /proc/$$/environ ] && [ -r /proc/$$/stat ] && [ -r /proc/sys/kernel/random/boot_id ] || exit 35
# Registration metadata can be unavailable even when interop works. Exercise
# this exact Windows Bridge, without starting its server or changing WSL policy.
probe_windows "$6" || exit 36
if [ "$5" = diagnose ]; then
  cd -- "$1" || exit 31
  "$4" --version || exit 37
fi
"#;
    format!("{CANARY_FUNCTION}\n{CHECKS}")
}

/// Bound a cold WSL boot plus at most two read-only version probes.
const WSL_PREFLIGHT_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) async fn preflight(
    profile: &Profile,
    owner: &str,
    instance: &str,
    diagnostic: bool,
) -> (Option<i32>, Option<(String, ApiVersion)>) {
    // Unit-test harness executables do not implement the Bridge CLI. Native
    // persistence tests use the separately built real Bridge for this canary.
    #[cfg(test)]
    let executable = std::env::var_os("AGENT_BROWSER_TEST_EXE")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::current_exe().ok());
    #[cfg(not(test))]
    let executable = std::env::current_exe().ok();
    let bridge = executable.and_then(|path| process::windows_to_wsl(&path.to_string_lossy()));
    let Some(bridge) = bridge else {
        return (Some(36), None);
    };
    let mut args = wsl_args(profile);
    let mut script = wsl_preflight_script();
    let mut env = BTreeMap::new();
    if diagnostic {
        env = profile.env.clone().unwrap_or_default();
        script = wsl_profile_script(&script, &mut env);
    }
    args.extend([
        "--exec".into(),
        "/bin/sh".into(),
        "-c".into(),
        script,
        "agent-browser-preflight".into(),
        profile.directory.clone(),
        owner.into(),
        instance.into(),
        profile.executable.clone().unwrap_or_default(),
        if diagnostic { "diagnose" } else { "launch" }.into(),
        bridge,
    ]);
    let mut probe = tokio::process::Command::new(process::wsl_executable());
    probe
        .envs(env)
        .env_remove("WSL_INTEROP")
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        probe.creation_flags(0x08000000);
    }
    match tokio::time::timeout(WSL_PREFLIGHT_TIMEOUT, limited_output(probe, 4096)).await {
        Err(_) => (Some(-2), None),
        Ok(None) => (Some(-3), None),
        // The canary passed, but the configured executable failed its version query.
        Ok(Some((Some(37), _))) if diagnostic => (Some(0), None),
        Ok(Some((Some(0), stdout))) if diagnostic => (Some(0), parse_cli_version(&stdout)),
        Ok(Some((code, _))) => (code, None),
    }
}

impl Manager {
    pub(super) fn revoke_wsl_permit(&self, record: &RuntimeRecord) -> bool {
        // Never derive a removal path from an unchecked runtime.json field.
        if record.instance.is_empty()
            || !record
                .instance
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return false;
        }
        for suffix in ["owner", "keeper"] {
            let directory = self.home.join("runtime");
            let owner = directory.join(format!("{}.{suffix}", record.instance));
            if process::windows_to_wsl(&owner.to_string_lossy()).as_deref()
                != record.wsl_owner_file.as_deref()
            {
                continue;
            }
            let permit = directory.join(format!("{}.{suffix}.start", record.instance));
            return match std::fs::remove_file(&permit) {
                Ok(()) => true,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Err(error) => {
                    tracing::warn!(%error, permit = %permit.display(), "cannot revoke the WSL start permit");
                    false
                }
            };
        }
        false
    }

    /// After a confirmed stop and the removal of its record nothing reads this instance's
    /// owner, keeper, permit and readiness files again; without this they pile up for good.
    pub(super) fn remove_wsl_markers(&self, record: &RuntimeRecord) {
        let known = [
            record.wsl_owner_file.as_deref(),
            record
                .wsl_keeper
                .as_ref()
                .map(|keeper| keeper.owner_file.as_str()),
        ];
        for marker in marker_files(
            &self.home.join("runtime"),
            &record.instance,
            &known,
            process::windows_to_wsl,
        ) {
            match std::fs::remove_file(&marker) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    tracing::warn!(%error, marker = %marker.display(), "cannot remove a WSL runtime marker")
                }
            }
        }
    }

    fn pending_owner(&self, instance: &str, suffix: &str) -> Result<PendingOwner, RpcError> {
        let owner = self
            .home
            .join("runtime")
            .join(format!("{instance}.{suffix}"));
        let mapped = process::windows_to_wsl(&owner.to_string_lossy()).ok_or_else(|| {
            invalid("WSL runtimes require a Windows Bridge home on a drive mounted by WSL")
        })?;
        if let Some(parent) = owner.parent() {
            std::fs::create_dir_all(parent)
                .map_err(os_failure("Cannot create WSL ownership directory"))?;
        }
        PendingOwner::create(owner, mapped, instance)
    }

    pub(super) async fn prepare_keeper(
        &self,
        profile: &Profile,
        instance: &str,
    ) -> Result<PendingOwner, RpcError> {
        let marker = self.pending_owner(instance, "keeper")?;
        let (code, _) = preflight(profile, &marker.mapped, instance, false).await;
        if code != Some(0) {
            return Err(failure(format!(
                "{}: WSL launch prerequisites could not be verified.",
                diagnostics::wsl_probe_reason(code)
            )));
        }
        Ok(marker)
    }

    fn spawn_wsl_owned(
        &self,
        profile: &Profile,
        marker: PendingOwner,
        command: Vec<String>,
        env: &BTreeMap<String, String>,
    ) -> Result<(Identity, String), RpcError> {
        if !marker.is_pending() {
            return Err(failure(
                "The pending WSL ownership marker changed before launch",
            ));
        }
        let mut env = env.clone();
        let mut args = wsl_args(profile);
        args.extend([
            "--exec".into(),
            "/usr/bin/setsid".into(),
            "--wait".into(),
            "/bin/sh".into(),
            "-c".into(),
            wsl_profile_script(WSL_LAUNCH, &mut env),
            "agent-browser".into(),
            profile.directory.clone(),
            marker.mapped.clone(),
            marker.instance.clone(),
        ]);
        args.extend(command);
        let launcher = process::spawn(&process::wsl_executable(), &args, None, &env)
            .map_err(os_failure("Cannot launch the owned WSL runtime"))?;
        Ok((launcher, marker.launched()))
    }

    fn permit_wsl(&self, instance: &str, suffix: &str) -> Result<(), RpcError> {
        std::fs::write(
            self.home
                .join("runtime")
                .join(format!("{instance}.{suffix}.start")),
            instance,
        )
        .map_err(os_failure(
            "Cannot authorize the persisted WSL runtime to start",
        ))
    }

    pub(super) async fn launch_wsl(
        &self,
        profile: &Profile,
        port: u16,
        keeper: PendingOwner,
        password: String,
        mut env: BTreeMap<String, String>,
        command: Vec<String>,
    ) -> Result<RuntimeRecord, RpcError> {
        let instance = keeper.instance.clone();
        let mapped = keeper.mapped.clone();
        let bridge = std::env::current_exe()
            .map_err(|_| failure("Cannot resolve the Bridge executable"))?
            .to_string_lossy()
            .into_owned();
        let probe = process::windows_to_wsl(&bridge)
            .ok_or_else(|| invalid("The Bridge executable must be on a Windows drive"))?;
        let script = format!("{CANARY_FUNCTION}\n{KEEPER_SCRIPT}");
        let (launcher, owner_file) = self.spawn_wsl_owned(
            profile,
            keeper,
            vec![
                "/bin/sh".into(),
                "-c".into(),
                script,
                "agent-browser-keeper".into(),
                mapped,
                instance.clone(),
                probe.clone(),
            ],
            &env,
        )?;
        // This provisional record also covers a crash between keeper and server launch.
        let mut record = RuntimeRecord {
            profile_id: profile.id.clone(),
            instance: instance.clone(),
            base_url: format!("http://127.0.0.1:{port}"),
            username: "opencode".into(),
            password,
            launcher: launcher.clone(),
            server: None,
            wsl_owner_file: Some(owner_file.clone()),
            version: None,
            api_version: None,
            api_guess: None,
            capabilities: None,
            bridge_port: Some(self.port),
            bridge_executable: Some(bridge),
            wsl_keeper: Some(Keeper {
                launcher,
                owner_file,
                socket: String::new(),
            }),
            mcp_server: None,
        };
        if let Err(error) = self.persist(&record) {
            if self.terminate_wsl(profile, &record).await.is_some() {
                self.remove_wsl_markers(&record);
            }
            return Err(error);
        }
        let result = async {
            self.permit_wsl(&instance,"keeper")?;
            let started_at = tokio::time::Instant::now();
            let deadline = started_at + Duration::from_secs(20);
            let ready = self.home.join("runtime").join(format!("{instance}.keeper.ready"));
            let socket = loop {
                if let Ok(value) = std::fs::read_to_string(&ready) {
                    if let Some(socket) = ready_socket(&value,&instance) { break socket; }
                    return Err(failure("WSL interop keeper returned an invalid readiness record"));
                }
                let now = tokio::time::Instant::now();
                if process::exited(&record.launcher) || now >= deadline {
                    return Err(failure("WSL interop keeper could not execute the Windows Bridge canary within 20 seconds; browser MCP was not started"));
                }
                let delay = if now.saturating_duration_since(started_at) < Duration::from_secs(2) { 50 } else { 200 };
                tokio::time::sleep(Duration::from_millis(delay)).await;
            };
            let keeper_owner_file = {
                let keeper = record
                    .wsl_keeper
                    .as_mut()
                    .ok_or_else(|| failure("Missing WSL interop keeper state"))?;
                keeper.socket = socket.clone();
                keeper.owner_file.clone()
            };
            // The shell and MCP use precisely the socket exercised by the canary.
            env.insert("AGENT_BROWSER_INTEROP_SOCKET".into(),socket.clone());
            let overlay_raw = env
                .get("OPENCODE_CONFIG_CONTENT")
                .ok_or_else(|| failure("Missing managed MCP overlay"))?;
            let mut overlay: Value = serde_json::from_str(overlay_raw).map_err(|_| failure("Invalid managed MCP overlay"))?;
            guard_browser_mcp(&mut overlay,&socket,json!(["/bin/sh","-c",MCP_LAUNCH,"agent-browser-mcp",keeper_owner_file,instance,socket,probe]))?;
            env.insert("OPENCODE_CONFIG_CONTENT".into(),overlay.to_string());
            // The keeper just passed WSL preflight and interop canary; skip a duplicate wsl.exe preflight.
            let marker = self.pending_owner(&instance,"owner")?;
            let (launcher,owner) = self.spawn_wsl_owned(profile,marker,command,&env)?;
            record.launcher = launcher; record.wsl_owner_file = Some(owner);
            self.persist(&record)?;
            self.permit_wsl(&instance,"owner")?;
            Ok(record.clone())
        }.await;
        if result.is_err() {
            // Use the in-memory record too: server spawn may have preceded a failed write.
            if self.terminate_wsl(profile, &record).await.is_some() {
                let _ = self.store.update(|config| {
                    config.runtimes.remove(&profile.id);
                    Ok(())
                });
                self.remove_wsl_markers(&record);
            }
        }
        result
    }
}

/// Marker files of one instance. A path is derived from the instance name only when that
/// name is plain and the marker is the very file the record points at: never follow an
/// unchecked runtime.json field to a file to delete.
fn marker_files(
    directory: &std::path::Path,
    instance: &str,
    known: &[Option<&str>],
    map: impl Fn(&str) -> Option<String>,
) -> Vec<std::path::PathBuf> {
    if instance.is_empty()
        || !instance
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Vec::new();
    }
    let mut files = Vec::new();
    for suffix in ["owner", "keeper"] {
        let marker = directory.join(format!("{instance}.{suffix}"));
        let Some(mapped) = map(&marker.to_string_lossy()) else {
            continue;
        };
        if !known.contains(&Some(mapped.as_str())) {
            continue;
        }
        for extra in ["", ".tmp", ".start", ".ready", ".ready.tmp"] {
            files.push(directory.join(format!("{instance}.{suffix}{extra}")));
        }
    }
    files
}

fn ready_socket(value: &str, instance: &str) -> Option<String> {
    let fields: Vec<_> = value.split_whitespace().collect();
    if fields.len() != 2 || fields[0] != instance {
        return None;
    }
    let pid: u32 = fields[1]
        .strip_prefix("/run/WSL/")?
        .strip_suffix("_interop")?
        .parse()
        .ok()?;
    (pid > 2).then(|| fields[1].to_owned())
}

// A live socket is insufficient: execute the native Bridge with a deadline. Both the
// preflight and the keeper can encounter a transient failure at WSL interop startup.
pub(super) const CANARY_FUNCTION: &str = r#"probe_windows() {
  attempt=0
  while :; do
    attempt=$((attempt + 1))
    if version=$(/usr/bin/timeout -k 1 5 "$1" --version 2>/dev/null); then
      case $version in 'browser-bridge '*) return 0;; esac
    fi
    [ "$attempt" -lt 2 ] || return 1
    sleep 1
  done
}"#;

// WSL_LAUNCH has already recorded and durably authorized this process group.
// Select only a socket belonging to our ancestry, excluding init's shared fallback.
pub(super) const KEEPER_SCRIPT: &str = r#"set -eu
owner=$1; instance=$2; bridge=$3
ancestor=$$
socket=
while [ "$ancestor" -gt 2 ]; do
  candidate=/run/WSL/${ancestor}_interop
  if [ -S "$candidate" ]; then socket=$candidate; break; fi
  stat=$(cat /proc/$ancestor/stat) || exit 1
  rest=${stat##*) }
  ancestor=$(printf '%s\n' "$rest" | awk '{print $2}')
done
[ -n "$socket" ] || exit 1
export WSL_INTEROP=$socket
probe_windows "$bridge" || exit 1
printf '%s %s\n' "$instance" "$socket" > "$owner.ready.tmp"
mv -- "$owner.ready.tmp" "$owner.ready"
exec /bin/sleep infinity"#;

// Check again at every MCP launch. In particular, don't intentionally fall back
// to init or another terminal when a formerly good keeper socket disappears.
pub(super) const MCP_LAUNCH: &str = r#"set -eu
owner=$1; expected=$2; socket=$3; bridge=$4
read -r pid ticks instance boot < "$owner"
[ "$instance" = "$expected" ]
case $pid in ''|*[!0-9]*) exit 1;; esac
[ "$pid" -gt 2 ]
[ "$boot" = "$(cat /proc/sys/kernel/random/boot_id)" ]
stat=$(cat /proc/$pid/stat); rest=${stat##*) }
[ "$(printf '%s\n' "$rest" | awk '{print $20}')" = "$ticks" ]
[ "$(printf '%s\n' "$rest" | awk '{print $3}')" = "$pid" ]
[ "$(printf '%s\n' "$rest" | awk '{print $1}')" != Z ]
tr '\000' '\n' </proc/$pid/environ | grep -Fqx "AGENT_BROWSER_RUNTIME_ID=$expected"
read -r nonce ready_socket < "$owner.ready"
[ "$nonce" = "$expected" ] && [ "$ready_socket" = "$socket" ] && [ -S "$socket" ]
export WSL_INTEROP=$socket
exec "$bridge" mcp"#;

/// Routes the managed browser MCP entry through the interop keeper. The entry is the one the overlay
/// wrote for the detected OpenCode version: `mcp.servers.browser` for v2, `mcp.browser` for v1. OpenCode v2
/// ignores a legacy `mcp.browser`, so writing there would leave its real entry without the guard.
fn guard_browser_mcp(overlay: &mut Value, socket: &str, command: Value) -> Result<(), RpcError> {
    let managed = |path: &str| {
        overlay
            .pointer(&format!("{path}/environment/AGENT_BROWSER_HOME"))
            .is_some()
    };
    // Code Mode writes the managed entry as mcp.servers.agentbrowser.
    let path = [
        "/mcp/servers/agentbrowser",
        "/mcp/servers/browser",
        "/mcp/browser",
    ]
    .into_iter()
    .find(|path| managed(path))
    .ok_or_else(|| failure("Invalid managed MCP overlay"))?;
    let entry = overlay
        .pointer_mut(path)
        .ok_or_else(|| failure("Invalid managed MCP overlay"))?;
    entry["environment"]["WSL_INTEROP"] = json!(socket);
    entry["command"] = command;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abandoning_preflight_removes_only_its_own_unclaimed_marker() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.keeper");
        let create = || PendingOwner::create(path.clone(), "/fixture/test.keeper".into(), "test");
        let pending = create().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "pending test\n");
        assert!(
            create().is_err(),
            "a collision must not overwrite an existing file"
        );
        drop(pending);
        assert!(!path.exists());

        let changed = create().unwrap();
        std::fs::write(&path, "pending another\n").unwrap();
        assert!(!changed.is_pending());
        drop(changed);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "pending another\n");
    }

    #[test]
    fn a_launched_group_keeps_its_marker_until_the_runtime_confirms_stop() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.owner");
        let marker =
            PendingOwner::create(path.clone(), "/fixture/test.owner".into(), "test").unwrap();
        assert_eq!(marker.launched(), "/fixture/test.owner");
        assert!(path.is_file(), "WSL may still be publishing its pid");
    }

    #[test]
    fn only_the_recorded_markers_of_a_plain_instance_are_listed_for_removal() {
        let directory = std::path::Path::new("/home/runtime");
        // Path::join uses the host separator; the mapped form is always a WSL path.
        let same = |path: &str| Some(path.replace('\\', "/"));
        let names = |files: Vec<std::path::PathBuf>| {
            files
                .into_iter()
                .filter_map(|file| file.file_name().map(|n| n.to_string_lossy().into_owned()))
                .collect::<Vec<_>>()
        };
        let both = [
            Some("/home/runtime/rid-1.owner"),
            Some("/home/runtime/rid-1.keeper"),
        ];
        assert_eq!(
            names(marker_files(directory, "rid-1", &both, same)),
            [
                "rid-1.owner",
                "rid-1.owner.tmp",
                "rid-1.owner.start",
                "rid-1.owner.ready",
                "rid-1.owner.ready.tmp",
                "rid-1.keeper",
                "rid-1.keeper.tmp",
                "rid-1.keeper.start",
                "rid-1.keeper.ready",
                "rid-1.keeper.ready.tmp"
            ]
        );
        assert_eq!(
            names(marker_files(
                directory,
                "rid-1",
                &[Some("/home/runtime/rid-1.keeper"), None],
                same
            ))
            .first()
            .map(String::as_str),
            Some("rid-1.keeper"),
            "a provisional record owns only its keeper"
        );
        assert!(
            marker_files(
                directory,
                "rid-1",
                &[Some("/elsewhere/rid-1.owner"), None],
                same
            )
            .is_empty(),
            "a record pointing elsewhere removes nothing"
        );
        assert!(
            marker_files(directory, "rid-1", &both, |_| None).is_empty(),
            "an unmappable home removes nothing"
        );
        for instance in ["", "../rid-1", "rid/1", "rid 1"] {
            assert!(
                marker_files(
                    directory,
                    instance,
                    &[Some("/home/runtime/../rid-1.owner"), None],
                    same
                )
                .is_empty(),
                "{instance:?}"
            );
        }
    }
    #[test]
    fn the_keeper_guard_goes_on_the_browser_entry_each_opencode_version_reads() {
        let managed = json!({"type":"local","command":["/mnt/c/bridge.exe","mcp"],"environment":{"AGENT_BROWSER_HOME":"C:\\home","AGENT_BROWSER_PORT":"4317"}});
        let guard = json!(["/bin/sh", "-c", "launch"]);
        // OpenCode v2 reads mcp.servers.browser and ignores a legacy mcp.browser entry.
        let mut v2 = json!({"mcp":{"servers":{"browser":managed.clone(),"other":{"type":"local","command":["x"]}}}});
        guard_browser_mcp(&mut v2, "/run/WSL/9_interop", guard.clone()).unwrap();
        assert_eq!(
            v2["mcp"]["servers"]["browser"]["environment"]["WSL_INTEROP"],
            "/run/WSL/9_interop"
        );
        assert_eq!(v2["mcp"]["servers"]["browser"]["command"], guard);
        assert_eq!(
            v2["mcp"]["servers"]["browser"]["environment"]["AGENT_BROWSER_PORT"],
            "4317"
        );
        assert!(
            v2["mcp"].get("browser").is_none(),
            "no legacy entry is invented for v2"
        );
        assert_eq!(v2["mcp"]["servers"]["other"]["command"], json!(["x"]));
        let mut v1 = json!({"mcp":{"browser":managed.clone()}});
        guard_browser_mcp(&mut v1, "/run/WSL/9_interop", guard.clone()).unwrap();
        assert_eq!(
            v1["mcp"]["browser"]["environment"]["WSL_INTEROP"],
            "/run/WSL/9_interop"
        );
        assert_eq!(v1["mcp"]["browser"]["command"], guard);
        assert!(
            v1["mcp"].get("servers").is_none(),
            "no v2 entry is invented for v1"
        );
        // A v1 server that happens to be named "servers" is not the managed entry.
        let mut named =
            json!({"mcp":{"servers":{"type":"local","command":["y"]},"browser":managed}});
        guard_browser_mcp(&mut named, "/run/WSL/9_interop", guard.clone()).unwrap();
        assert_eq!(named["mcp"]["browser"]["command"], guard);
        assert_eq!(
            named["mcp"]["servers"],
            json!({"type":"local","command":["y"]})
        );
        // Code Mode registers the managed entry as mcp.servers.agentbrowser; a user's browser entry stays untouched.
        let mut code = json!({"mcp":{"servers":{"agentbrowser":managed.clone(),"browser":{"type":"remote","url":"https://example.test/mcp"}}}});
        guard_browser_mcp(&mut code, "/run/WSL/9_interop", guard.clone()).unwrap();
        assert_eq!(code["mcp"]["servers"]["agentbrowser"]["command"], guard);
        assert_eq!(
            code["mcp"]["servers"]["agentbrowser"]["environment"]["WSL_INTEROP"],
            "/run/WSL/9_interop"
        );
        assert!(code["mcp"]["servers"]["browser"].get("command").is_none());
        assert!(
            guard_browser_mcp(&mut json!({"mcp":{}}), "/run/WSL/9_interop", guard).is_err(),
            "an overlay without the managed entry is rejected"
        );
    }
    #[test]
    fn keeper_readiness_rejects_init_foreign_nonce_and_malformed_paths() {
        assert_eq!(
            ready_socket("nonce /run/WSL/123_interop\n", "nonce"),
            Some("/run/WSL/123_interop".into())
        );
        for value in [
            "other /run/WSL/123_interop",
            "nonce /run/WSL/1_interop",
            "nonce /run/WSL/2_interop",
            "nonce /tmp/123_interop",
            "nonce /run/WSL/123_interop extra",
        ] {
            assert!(ready_socket(value, "nonce").is_none());
        }
    }
}

#[cfg(all(test, windows))]
mod persistence_tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires local WSL; verifies preflight without starting a runtime"]
    async fn unavailable_opencode_is_rejected_before_keeper_start() {
        let distribution = std::env::var("AGENT_BROWSER_TEST_WSL_DISTRIBUTION")
            .unwrap_or_else(|_| "Ubuntu".into());
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54329);
        let instance = uuid::Uuid::new_v4().simple().to_string();
        let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":distribution,"directory":"/tmp","executable":format!("/tmp/agent-browser-absent-{instance}")})).unwrap();
        let error = match manager.prepare_keeper(&profile, &instance).await {
            Err(error) => error,
            Ok(_) => panic!("Missing executable launched"),
        };
        assert!(
            error.message.starts_with("WSL_EXECUTABLE_UNAVAILABLE"),
            "{}",
            error.message
        );
        assert!(manager.store.read().unwrap().runtimes.is_empty());
        assert!(
            !home
                .path()
                .join("runtime")
                .join(format!("{instance}.keeper"))
                .exists(),
            "No keeper may publish ownership before executable validation, and the unused marker is removed"
        );
    }
    #[tokio::test]
    #[ignore = "Requires local WSL Ubuntu; only launches isolated failing fixtures"]
    async fn explicit_wsl_user_failed_start_can_stop_delete_and_register_again() {
        let distribution = std::env::var("AGENT_BROWSER_TEST_WSL_DISTRIBUTION")
            .unwrap_or_else(|_| "Ubuntu".into());
        let output = std::process::Command::new(process::wsl_executable())
            .args(["-d", &distribution, "--exec", "id", "-un"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let user = std::env::var("AGENT_BROWSER_TEST_WSL_USER")
            .unwrap_or_else(|_| String::from_utf8(output.stdout).unwrap().trim().to_owned());
        for explicit_user in [None, Some(user)] {
            let home = tempfile::tempdir().unwrap();
            let manager = Manager::new(home.path().into(), 54329);
            let instance = uuid::Uuid::new_v4().simple().to_string();
            let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":distribution,"user":explicit_user,"directory":format!("/tmp/agent-browser-absent-{instance}"),"executable":"/bin/false"})).unwrap();
            manager.save(profile.clone(), false).unwrap();
            let runtime_files = || {
                std::fs::read_dir(home.path().join("runtime"))
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name())
                    .collect::<std::collections::BTreeSet<_>>()
            };
            let before = runtime_files();
            let result = manager
                .ensure("fixture", "http://127.0.0.1:54329")
                .await
                .unwrap();
            assert_eq!(result["state"], "error");
            assert_eq!(result["owned"], false);
            assert!(
                result["error"]
                    .as_str()
                    .is_some_and(|message| message.starts_with("WSL_DIRECTORY_UNAVAILABLE")),
                "{result}"
            );
            assert_eq!(
                runtime_files(),
                before,
                "Failed preflight must remove the pending keeper marker"
            );
            manager
                .stop("fixture")
                .await
                .expect("Failed start must permit Stop");
            manager
                .delete("fixture")
                .await
                .expect("Failed start must permit Delete");
            manager
                .save(profile, false)
                .expect("Deleted profile must permit registration again");
            assert!(manager.store.read().unwrap().runtimes.is_empty());
        }
    }
    #[tokio::test]
    #[ignore = "Requires local WSL Ubuntu; only creates a delayed fixture"]
    async fn stop_revokes_permission_before_a_delayed_wsl_launch_can_exec() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        let directory = home.path().join("runtime");
        std::fs::create_dir(&directory).unwrap();
        let owner = directory.join("fixture.owner");
        let executed = directory.join("executed");
        std::fs::write(&owner, "pending fixture\n").unwrap();
        let mapped = process::windows_to_wsl(&owner.to_string_lossy()).unwrap();
        let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":"Ubuntu","directory":"/tmp","executable":"/bin/sh"})).unwrap();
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
            process::windows_to_wsl(&executed.to_string_lossy()).unwrap(),
        ]);
        let mut env = BTreeMap::from([("AGENT_BROWSER_RUNTIME_ID".into(), "fixture".into())]);
        forward_wsl_env(&mut env);
        let launcher = process::spawn(&process::wsl_executable(), &args, None, &env).unwrap();
        let record:RuntimeRecord=serde_json::from_value(json!({"profileId":"fixture","instance":"fixture","baseUrl":"http://127.0.0.1:65531","username":"opencode","password":"fixture","launcher":launcher,"server":null,"wslOwnerFile":mapped,"version":null})).unwrap();
        manager.persist(&record).unwrap();
        manager.permit_wsl("fixture", "owner").unwrap();
        let stopped = manager.terminate_wsl(&profile, &record).await;
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let late = executed.exists();
        let ended = wsl_control_status(&profile, &record, "state").await == Some(11);
        assert!(
            stopped.is_some() && ended,
            "The fixture must be fully stopped"
        );
        assert!(
            !late,
            "Stop must revoke an already-persisted permit before a delayed WSL launch executes"
        );
    }
    #[tokio::test]
    #[ignore = "Requires local WSL Ubuntu and AGENT_BROWSER_TEST_EXE set to the real Windows Bridge"]
    async fn keeper_initial_persist_failure_cleans_the_unpermitted_group() {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 4317);
        std::fs::create_dir(home.path().join("runtime.json")).unwrap();
        let instance = uuid::Uuid::new_v4().simple().to_string();
        // WSL_LAUNCH fills keeper.tmp before renaming it. Keep a test-only
        // link to that identity so cleanup can remove every real marker and
        // we can still check the exact Linux process group independently.
        let runtime = home.path().join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        let temporary = runtime.join(format!("{instance}.keeper.tmp"));
        let captured = home.path().join("captured-keeper");
        std::fs::write(&temporary, []).unwrap();
        std::fs::hard_link(&temporary, &captured).unwrap();
        let profile:Profile=serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"wsl","distribution":"Ubuntu","directory":"/tmp","executable":"/bin/true"})).unwrap();
        let env = BTreeMap::from([
            ("AGENT_BROWSER_RUNTIME_ID".into(), instance.clone()),
            ("OPENCODE_CONFIG_CONTENT".into(), "{}".into()),
        ]);
        let result = manager
            .launch_wsl(
                &profile,
                65531,
                manager.prepare_keeper(&profile, &instance).await.unwrap(),
                "fixture".into(),
                env,
                vec!["/bin/true".into()],
            )
            .await;
        let error = result.err().expect("Fixture persistence must fail");
        assert!(
            !error.message.starts_with("WSL_"),
            "Fixture must reach persistence, not fail its preflight: {}",
            error.message
        );
        for suffix in ["", ".tmp", ".start", ".ready", ".ready.tmp"] {
            assert!(!runtime.join(format!("{instance}.keeper{suffix}")).exists());
        }
        let record: RuntimeRecord = serde_json::from_value(json!({
            "profileId": "fixture", "instance": instance, "baseUrl": "http://127.0.0.1:65531",
            "username": "opencode", "password": "fixture",
            "launcher": {"pid":0, "created":0, "image":"absent"},
            "server": null, "wslOwnerFile": process::windows_to_wsl(&captured.to_string_lossy()),
            "version": null
        }))
        .unwrap();
        assert_eq!(
            wsl_control_status(&profile, &record, "state").await,
            Some(11),
            "A failed initial persist must leave no permitted keeper"
        );
    }
}
