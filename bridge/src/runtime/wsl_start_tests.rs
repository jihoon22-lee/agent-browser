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
fn wsl_profile_home_survives_distribution_startup_without_script_interpolation() {
    let home = "/tmp/한글 경로/\"$profile\" '$(false)'";
    for requested in [Some(home), None] {
        let mut env = BTreeMap::from([("AGENT_BROWSER_WSL_HOME".into(), "existing".into())]);
        if let Some(value) = requested {
            env.insert("HOME".into(), value.into());
        }
        let script = wsl_profile_script(
            r#"printf '%s\n' "$HOME" "$AGENT_BROWSER_WSL_HOME""#,
            &mut env,
        );
        assert!(!script.contains(home));
        let result = std::process::Command::new("/bin/sh")
            .args(["-c", &script])
            .env_clear()
            .envs(env)
            // wsl.exe assigns the distribution user's HOME even when HOME/u is in WSLENV.
            .env("HOME", "/default")
            .output()
            .unwrap();
        assert!(result.status.success());
        assert_eq!(
            String::from_utf8(result.stdout).unwrap(),
            format!("{}\nexisting\n", requested.unwrap_or("/default"))
        );
    }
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
    for _ in 0..1000 {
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
            "30",
        ])
        .env("AGENT_BROWSER_RUNTIME_ID", "fixture")
        .spawn()
        .unwrap();
    // A loaded machine takes longer than a moment to start it; the group is stopped below either way.
    for _ in 0..500 {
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
    std::fs::write(&executable, "#!/bin/sh\n[ \"$AB_VERSION_TEST\" = ready ] && [ \"$PWD\" = \"$AB_DIRECTORY_TEST\" ] || exit 1\nprintf 'opencode v2.6.7\\n'\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"fixture","kind":"windows","directory":home.path(),"executable":executable,"env":{"AB_VERSION_TEST":"ready","AB_DIRECTORY_TEST":home.path()}})).unwrap();
    assert_eq!(installation_check(&profile).await["status"], "ok");
}
