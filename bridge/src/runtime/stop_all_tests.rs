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
    let external = process::spawn("/bin/sleep", &["60".into()], None, &BTreeMap::new()).unwrap();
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
