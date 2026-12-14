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
