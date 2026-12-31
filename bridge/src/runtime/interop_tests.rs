use super::*;

fn preflight_fixture() -> (
    tempfile::TempDir,
    std::path::PathBuf,
    std::path::PathBuf,
    String,
) {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let owner = home.path().join("owner");
    let canary = home.path().join("Windows Bridge.exe");
    std::fs::write(&owner, "pending fixture\n").unwrap();
    std::fs::write(
        &canary,
        "#!/bin/sh\n[ \"$1\" = --version ] || exit 1\nprintf 'browser-bridge 0.0.0\\n'\n",
    )
    .unwrap();
    std::fs::set_permissions(&canary, std::fs::Permissions::from_mode(0o700)).unwrap();
    let script = interop::wsl_preflight_script().replace(
        "/proc/sys/fs/binfmt_misc",
        home.path().join("absent-registry").to_str().unwrap(),
    );
    (home, owner, canary, script)
}

#[test]
fn wsl_preflight_rejects_inaccessible_inputs_before_launch() {
    let (home, owner, canary, script) = preflight_fixture();
    let probe = |directory: &str, executable: &str| {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                &script,
                "fixture",
                directory,
                owner.to_str().unwrap(),
                "fixture",
                executable,
                "launch",
                canary.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .code()
    };
    assert_eq!(probe(home.path().to_str().unwrap(), "/bin/true"), Some(0));
    assert_eq!(
        probe("/agent-browser-missing-fixture", "/bin/true"),
        Some(31)
    );
    assert_eq!(
        probe(
            home.path().to_str().unwrap(),
            "/agent-browser-missing-fixture"
        ),
        Some(32)
    );
    std::fs::remove_file(&owner).unwrap();
    assert_eq!(probe(home.path().to_str().unwrap(), "/bin/true"), Some(33));
}

#[test]
fn wsl_preflight_retries_only_the_version_probe_once() {
    let (home, owner, canary, script) = preflight_fixture();
    let attempts = home.path().join("count");
    let run = |succeed_on_second: bool| {
        std::fs::write(&attempts, "").unwrap();
        std::fs::write(
            &canary,
            r#"#!/bin/sh
[ "$1" = --version ] && [ "$#" -eq 1 ] || exit 2
printf x >> "$COUNT"
[ "$RECOVER" = true ] && [ "$(cat "$COUNT")" = xx ] || exit 1
printf 'browser-bridge 0.0.0\n'
"#,
        )
        .unwrap();
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                &script,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                "/bin/true",
                "launch",
                canary.to_str().unwrap(),
            ])
            .env("COUNT", &attempts)
            .env("RECOVER", succeed_on_second.to_string())
            .status()
            .unwrap()
            .code()
    };
    assert_eq!(run(true), Some(0));
    assert_eq!(std::fs::read_to_string(&attempts).unwrap(), "xx");
    assert_eq!(run(false), Some(36));
    assert_eq!(std::fs::read_to_string(&attempts).unwrap(), "xx");
    assert_eq!(std::fs::read_to_string(owner).unwrap(), "pending fixture\n");
}

#[test]
fn wsl_preflight_checks_execution_instead_of_registration_metadata() {
    let (home, owner, canary, script) = preflight_fixture();
    std::fs::remove_file(&owner).unwrap();
    let probe = || {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                &script,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                "/bin/true",
                "diagnose",
                canary.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .code()
    };
    assert_eq!(
        probe(),
        Some(0),
        "Readable binfmt metadata is not necessary when the Windows canary works"
    );
    // A success exit without the expected version is not a working Bridge.
    std::fs::write(&canary, "#!/bin/sh\nprintf 'unexpected-output\\n'\n").unwrap();
    assert_eq!(probe(), Some(36));
    std::fs::write(&canary, "#!/bin/sh\nexit 1\n").unwrap();
    assert_eq!(probe(), Some(36));
    assert!(
        !owner.exists(),
        "Diagnostic preflight must not create ownership records"
    );
}

#[test]
fn wsl_control_distinguishes_missing_malformed_and_foreign_owner_records() {
    let home = tempfile::tempdir().unwrap();
    let owner = home.path().join("owner");
    let control = || {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                "fixture",
                "state",
                "0000",
            ])
            .status()
            .unwrap()
            .code()
    };
    assert_eq!(control(), Some(21));
    std::fs::write(&owner, "broken\n").unwrap();
    assert_eq!(control(), Some(23));
    std::fs::write(&owner, "123 456 foreign\n").unwrap();
    assert_eq!(control(), Some(24));
    std::fs::write(&owner, "pending fixture\n").unwrap();
    assert_eq!(control(), Some(10));
}

#[test]
fn review_previous_boot_is_stopped_even_when_keeper_is_also_gone() {
    let home = tempfile::tempdir().unwrap();
    let owner = home.path().join("owner");
    let keeper = home.path().join("keeper");
    let previous = "00000000-0000-0000-0000-000000000000";
    assert_ne!(
        std::fs::read_to_string("/proc/sys/kernel/random/boot_id")
            .unwrap()
            .trim(),
        previous
    );
    for path in [&owner, &keeper] {
        std::fs::write(path, format!("2147483647 1 fixture {previous}\n")).unwrap();
    }
    let result = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            WSL_CONTROL,
            "fixture",
            owner.to_str().unwrap(),
            "fixture",
            "inspect",
            "0000",
            keeper.to_str().unwrap(),
            "/run/WSL/2147483647_interop",
        ])
        .status()
        .unwrap()
        .code();
    assert_eq!(
        result,
        Some(11),
        "A known previous boot is stopped, not uninspectable because its keeper also ended"
    );
}

fn orphan_group_result(child_nonce: &str) -> (Option<i32>, Option<i32>, bool) {
    let home = tempfile::tempdir().unwrap();
    let owner = home.path().join("owner");
    let child_file = home.path().join("child");
    std::fs::write(home.path().join("owner.start"), "fixture").unwrap();
    let mut leader=std::process::Command::new("/usr/bin/setsid").args(["--wait","/bin/sh","-c",WSL_LAUNCH,"fixture",home.path().to_str().unwrap(),owner.to_str().unwrap(),"fixture","/bin/sh","-c","AGENT_BROWSER_RUNTIME_ID=\"$2\" /bin/sleep 90 & printf '%s\\n' \"$!\" > \"$1\"; exit 0","fixture",child_file.to_str().unwrap(),child_nonce])
        .env("AGENT_BROWSER_RUNTIME_ID","fixture").spawn().unwrap();
    leader.wait().unwrap();
    let pid = std::fs::read_to_string(child_file)
        .unwrap()
        .trim()
        .parse::<u32>()
        .unwrap();
    // The shell publishes $! before the child execs sleep. Pin the test child's
    // final image, otherwise a harmless exec looks like a killed foreign owner.
    let expected = std::fs::canonicalize("/bin/sleep")
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let mut child = process::identity(pid).unwrap();
    for _ in 0..1000 {
        if child.image == expected {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
        child = process::identity(pid).unwrap();
    }
    assert_eq!(child.image, expected, "fixture child did not exec sleep");
    let control = |mode| {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                "fixture",
                mode,
                "0000",
            ])
            .status()
            .unwrap()
            .code()
    };
    let state = control("state");
    let stopped = control("stop");
    for _ in 0..1000 {
        if !process::matches(&child) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let survived = process::matches(&child);
    process::terminate(&child);
    (state, stopped, survived)
}

#[test]
fn review_exited_group_leader_does_not_hide_an_owned_surviving_child() {
    let (state, stopped, survived) = orphan_group_result("fixture");
    assert_eq!(
        state,
        Some(0),
        "The owned process group still has a live nonce-bound member"
    );
    assert_eq!(stopped, Some(0));
    assert!(
        !survived,
        "Stop must not drop the record while its child remains alive"
    );
}

#[test]
fn review_orphan_group_with_a_foreign_nonce_is_never_adopted_or_stopped() {
    let (state, stopped, survived) = orphan_group_result("foreign");
    assert_eq!(state, Some(12));
    assert_ne!(stopped, Some(0));
    assert!(survived);
}

#[test]
fn keeper_canary_uses_selected_socket_and_bounds_a_stalled_child() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let probe = home.path().join("canary");
    let script = format!("{}\nprobe_windows \"$1\"", interop::CANARY_FUNCTION);
    let run = || {
        std::process::Command::new("/bin/sh")
            .args(["-c", &script, "fixture", probe.to_str().unwrap()])
            .env("WSL_INTEROP", "/tmp/only-this-fixture-socket")
            .status()
            .unwrap()
    };
    std::fs::write(&probe,"#!/bin/sh\n[ \"$WSL_INTEROP\" = /tmp/only-this-fixture-socket ] && [ \"$1\" = --version ] || exit 1\nsleep 0.2\nprintf 'browser-bridge fixture\\n'\n").unwrap();
    std::fs::set_permissions(&probe, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(run().success());
    std::fs::write(&probe, "#!/bin/sh\nexec /bin/sleep 60\n").unwrap();
    let began = std::time::Instant::now();
    let result = run();
    let elapsed = began.elapsed();
    assert!(!result.success());
    assert!(
        elapsed >= Duration::from_secs(10) && elapsed < Duration::from_secs(16),
        "canary deadline: {elapsed:?}"
    );
}

#[test]
fn keeper_stale_identity_cannot_signal_a_live_group() {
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
            "20",
        ])
        .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
        .spawn()
        .unwrap();
    let control = |mode| {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                "fixture",
                mode,
                "0000",
            ])
            .status()
            .unwrap()
            .code()
    };
    for _ in 0..1000 {
        if owner.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let original = std::fs::read_to_string(&owner).unwrap();
    let mut fields: Vec<_> = original.split_whitespace().map(str::to_string).collect();
    fields[1] = "0".into();
    std::fs::write(&owner, format!("{}\n", fields.join(" "))).unwrap();
    let refused = control("stop") != Some(0);
    let alive = child.try_wait().unwrap().is_none();
    std::fs::write(&owner, &original).unwrap();
    control("stop");
    child.wait().unwrap();
    assert!(
        refused && alive,
        "Stale start ticks must never authorize a signal"
    );
}

#[test]
fn interop_regression_inspection_distinguishes_owned_without_listener() {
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
            "20",
        ])
        .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
        .spawn()
        .unwrap();
    let control = |mode| {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                "fixture",
                mode,
                "0000",
            ])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .code()
    };
    for _ in 0..1000 {
        if owner.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let inspected = control("inspect");
    control("stop");
    child.wait().unwrap();
    assert_eq!(
        inspected,
        Some(20),
        "One inspection must verify identity and report the absent listener"
    );
    assert_eq!(control("inspect"), Some(11));
}

#[tokio::test]
async fn interop_regression_http_health_without_browser_mcp_is_not_ready() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 4317);
    let process = process::spawn("/bin/sleep", &["20".into()], None, &BTreeMap::new()).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = [0; 4096];
            let n = stream.read(&mut bytes).await.unwrap();
            let request = String::from_utf8_lossy(&bytes[..n]);
            let (code, body) = if !request.to_ascii_lowercase().contains("authorization:") {
                (401, "{}".to_owned())
            } else if request.starts_with("GET /openapi.json") {
                (
                    200,
                    json!({"paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}})
                        .to_string(),
                )
            } else if request.starts_with("GET /api/mcp") {
                (
                    200,
                    json!({"data":[{"name":"browser","status":{"status":"failed","error":"synthetic failure"}}]}).to_string(),
                )
            } else {
                (200, json!({"version":"2.6.7"}).to_string())
            };
            let response = format!(
                "HTTP/1.1 {code} Fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":home.path(),"executable":"/bin/sleep"})).unwrap();
    manager.save(profile, false).unwrap();
    let record: RuntimeRecord = serde_json::from_value(json!({"profileId":"fixture","instance":"fixture","baseUrl":url,"username":"opencode","password":"fixture","launcher":process,"server":null,"wslOwnerFile":null,"version":null,"bridgePort":4317,"bridgeExecutable":std::env::current_exe().unwrap()})).unwrap();
    manager.persist(&record).unwrap();
    let status = manager.status("fixture").await;
    process::terminate(&process);
    server.abort();
    assert_ne!(
        status.unwrap()["state"],
        "ready",
        "HTTP readiness must not hide a failed browser MCP connection"
    );
}

#[test]
fn diagnosis_reads_the_configured_version_in_the_same_wsl_invocation_as_preflight() {
    use std::os::unix::fs::PermissionsExt;
    let (home, owner, canary, script) = preflight_fixture();
    let exe = home.path().join("OpenCode with spaces");
    let check = |mode| {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                &script,
                "fixture",
                home.path().to_str().unwrap(),
                owner.to_str().unwrap(),
                "fixture",
                exe.to_str().unwrap(),
                mode,
                canary.to_str().unwrap(),
            ])
            .output()
            .unwrap()
    };
    std::fs::write(
        &exe,
        r#"#!/bin/sh
[ "$1" = --version ] && [ "$#" = 1 ] && [ "$PWD/OpenCode with spaces" = "$0" ] || exit 1
printf 'opencode v2.6.3\n'
"#,
    )
    .unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
    let answer = check("diagnose");
    assert!(answer.status.success());
    assert_eq!(answer.stdout, b"opencode v2.6.3\n");
    // Launch has already selected the API, so this must remain a canary-only check.
    assert!(check("launch").stdout.is_empty());
    std::fs::write(&exe, "#!/bin/sh\nprintf 'opencode v2.6.3\\n'\nexit 1\n").unwrap();
    assert_eq!(check("diagnose").status.code(), Some(37));
    assert_eq!(std::fs::read_to_string(owner).unwrap(), "pending fixture\n");
}

#[test]
fn owned_listener_inspection_batches_open_descriptors() {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;
    let (home, owner, _, _) = preflight_fixture();
    let counter = home.path().join("readlink");
    std::fs::write(
        &counter,
        "#!/bin/sh\nprintf x >> calls\nexec /usr/bin/readlink \"$@\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&counter, std::fs::Permissions::from_mode(0o700)).unwrap();
    // An unrelated socket or one owned by a child requires a process-group scan.
    // Reading /proc should not launch a utility for each process on the machine.
    let cat = home.path().join("cat");
    std::fs::write(
        &cat,
        r#"#!/bin/sh
case "$1" in /proc/[0-9]*/stat) printf x >> stat_calls;; esac
exec /bin/cat "$@"
"#,
    )
    .unwrap();
    std::fs::set_permissions(&cat, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(home.path().join("owner.start"), "fixture").unwrap();
    let mut child = Command::new("/usr/bin/setsid")
        .args([
            "--wait",
            "/bin/sh",
            "-c",
            WSL_LAUNCH,
            "fixture",
            home.path().to_str().unwrap(),
            owner.to_str().unwrap(),
            "fixture",
            "python3",
            "-c",
            r#"import os, socket, time
fds = [open('/dev/null') for _ in range(80)]
server = socket.socket()
server.bind(('127.0.0.1',0))
server.listen()
if os.fork() == 0:
    with open('/proc/self/comm', 'w') as f: f.write('embedded) \nname')
    child_server = socket.socket()
    child_server.bind(('127.0.0.1',0))
    child_server.listen()
    with open('child-listening', 'w') as f: f.write('%04X' % child_server.getsockname()[1])
    time.sleep(20)
    os._exit(0)
with open('listening', 'w') as f: f.write('%04X' % server.getsockname()[1])
time.sleep(20)"#,
        ])
        .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
        .spawn()
        .unwrap();
    let ready = home.path().join("listening");
    let mut port = String::new();
    let mut child_port = String::new();
    for _ in 0..1000 {
        port = std::fs::read_to_string(&ready).unwrap_or_default();
        child_port =
            std::fs::read_to_string(home.path().join("child-listening")).unwrap_or_default();
        if !port.is_empty() && !child_port.is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let control = |mode, port: &str| {
        Command::new("/bin/sh")
            .args([
                "-c",
                WSL_CONTROL,
                "fixture",
                owner.to_str().unwrap(),
                "fixture",
                mode,
                port,
            ])
            .current_dir(home.path())
            .env("PATH", format!("{}:/usr/bin:/bin", home.path().display()))
            .status()
            .unwrap()
            .code()
    };
    let ours = control("inspect", port.trim());
    let calls = std::fs::read(home.path().join("calls"))
        .unwrap_or_default()
        .len();
    let unrelated = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let other = control(
        "inspect",
        &format!("{:04X}", unrelated.local_addr().unwrap().port()),
    );
    let descendant = control("inspect", child_port.trim());
    let stat_calls = std::fs::read(home.path().join("stat_calls"))
        .unwrap_or_default()
        .len();
    control("stop", "0000");
    child.wait().unwrap();
    assert_eq!(ours, Some(0));
    assert_eq!(descendant, Some(0));
    assert_eq!(other, Some(20));
    assert!(calls <= 3, "a probe spawned readlink {calls} times");
    assert!(
        stat_calls == 0,
        "listener probes spawned cat {stat_calls} times for stat"
    );
}
