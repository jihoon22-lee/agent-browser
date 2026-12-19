mod common;
use agent_browser_bridge::{
    rpc::{Envelope, ErrorCode},
    runtime::{Manager, profile::Profile},
};
use common::*;
use serde_json::json;

#[tokio::test]
async fn management_is_extension_only_and_redacts_persisted_secrets() {
    let (_home, serve, cfg) = start_test_serve().await;
    let mut extension = ws_connect(
        serve.port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    hello(&mut extension, "extension", &cfg.token, "browser").await;
    let profile = json!({"id":"external","name":"External","kind":"external","directory":"/fixture","baseUrl":"https://example.test","password":"private-auth","env":{"PRIVATE_ENV":"private-value"}});
    let saved = call(&mut extension, "profile.save", json!({"profile":profile})).await;
    assert!(matches!(saved, Envelope::Res { ok: true, .. }));
    let listed = call(&mut extension, "profile.list", json!({}))
        .await
        .to_text();
    assert!(!listed.contains("private-auth") && !listed.contains("private-value"));
    let mut mcp = ws_connect(serve.port, "/mcp-proxy", None).await.unwrap();
    hello(&mut mcp, "mcp", &cfg.token, "agent").await;
    for method in [
        "profile.list",
        "profile.save",
        "profile.delete",
        "runtime.ensure",
        "runtime.status",
        "runtime.stop",
        "doctor.run",
    ] {
        assert_eq!(
            err_code(&call(&mut mcp, method, json!({})).await),
            Some(ErrorCode::ForbiddenMethod)
        );
    }
    let stopped = call(
        &mut extension,
        "runtime.stop",
        json!({"profileId":"external"}),
    )
    .await;
    assert!(
        matches!(stopped,Envelope::Res {ok:true,result:Some(ref result),..} if result["stopped"] == false)
    );
    let _ = serve.shutdown.send(());
}

/// The Code Mode setting of Bridge-started runtimes: read and changed by the extension only, kept by the Bridge.
#[tokio::test]
async fn the_code_mode_setting_is_read_and_changed_through_the_extension_connection() {
    let (_home, serve, cfg) = start_test_serve().await;
    let mut extension = ws_connect(
        serve.port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    hello(&mut extension, "extension", &cfg.token, "browser").await;
    let default = agent_browser_bridge::runtime::CODE_MODE_DEFAULT;
    let read = call(&mut extension, "settings.get", json!({})).await;
    assert!(
        matches!(read,Envelope::Res {ok:true,result:Some(ref result),..} if result["codeMode"] == default && result["codeModeDefault"] == default && result["codeModeChosen"] == false),
        "{read:?}"
    );
    let changed = call(&mut extension, "settings.set", json!({"codeMode":!default})).await;
    assert!(
        matches!(changed,Envelope::Res {ok:true,result:Some(ref result),..} if result["codeMode"] == !default && result["codeModeChosen"] == true),
        "{changed:?}"
    );
    assert_eq!(
        err_code(&call(&mut extension, "settings.set", json!({"codeMode":"on"})).await),
        Some(ErrorCode::InvalidParams)
    );
    let mut mcp = ws_connect(serve.port, "/mcp-proxy", None).await.unwrap();
    hello(&mut mcp, "mcp", &cfg.token, "agent").await;
    for method in ["settings.get", "settings.set"] {
        assert_eq!(
            err_code(&call(&mut mcp, method, json!({"codeMode":true})).await),
            Some(ErrorCode::ForbiddenMethod)
        );
    }
    let _ = serve.shutdown.send(());
}

#[tokio::test]
async fn occupied_requested_port_never_adopts_or_authenticates_an_unowned_server() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 4317);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let profile: Profile = serde_json::from_value(json!({"id":"collision","name":"Collision","kind":"windows","directory":home.path(),"executable":std::env::current_exe().unwrap(),"port":listener.local_addr().unwrap().port()})).unwrap();
    manager.save(profile, false).unwrap();
    let result = manager
        .ensure(
            "collision",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        )
        .await
        .unwrap();
    assert_eq!(result["state"], "error");
    assert!(result["error"].as_str().unwrap().contains("occupied"));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), listener.accept())
            .await
            .is_err()
    );
    assert_eq!(
        manager.status("collision").await.unwrap()["state"],
        "stopped"
    );
}

#[tokio::test]
async fn contended_profile_operation_reports_starting_to_status_and_doctor() {
    let home = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let manager = Manager::new(home.path().into(), port);
    let profile: Profile = serde_json::from_value(json!({"id":"locked","name":"Locked","kind":"external","directory":"/fixture","baseUrl":"https://127.0.0.1:9/"})).unwrap();
    manager.save(profile, false).unwrap();
    let held = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(home.path().join("runtime").join("locked.lock"))
        .unwrap();
    held.try_lock().unwrap();
    let status = manager.status("locked").await.unwrap();
    assert_eq!(status["state"], "starting");
    assert_eq!(status["reason"], "PROFILE_OPERATION_IN_PROGRESS");
    assert_eq!(status["owned"], false);
    let report = manager.doctor(None).await.unwrap();
    let checks = report["checks"].as_array().unwrap();
    assert!(
        checks.iter().any(|check| check["id"] == "bridge")
            && checks.iter().any(|check| check["id"] == "extension")
    );
    let opencode = checks
        .iter()
        .find(|check| check["id"] == "opencode" && check["profileId"] == "locked")
        .unwrap();
    assert_eq!(opencode["status"], "warning");
    assert_eq!(opencode["reason"], "PROFILE_OPERATION_IN_PROGRESS");
    held.unlock().unwrap();
    assert_ne!(manager.status("locked").await.unwrap()["state"], "starting");
}

#[tokio::test]
async fn status_still_fails_when_the_operation_lock_file_is_unavailable() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 0);
    let profile: Profile = serde_json::from_value(json!({"id":"broken","name":"Broken","kind":"external","directory":"/fixture","baseUrl":"https://127.0.0.1:9/"})).unwrap();
    manager.save(profile, false).unwrap();
    let runtime = home.path().join("runtime");
    std::fs::remove_dir_all(&runtime).unwrap();
    std::fs::write(&runtime, b"occupied").unwrap();
    assert!(manager.status("broken").await.is_err());
}

#[tokio::test]
async fn doctor_does_not_claim_missing_bridge_is_healthy_or_start_processes() {
    let home = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let manager = Manager::new(home.path().into(), port);
    let result = manager.doctor(None).await.unwrap();
    let bridge = result["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|check| check["id"] == "bridge")
        .unwrap();
    assert_ne!(bridge["status"], "ok");
    assert!(!home.path().join("serve.pid").exists());
}

#[tokio::test]
async fn doctor_separates_api_mcp_and_model_metadata_without_leaking_provider_fields() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let requests = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = requests.clone();
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let seen = seen.clone();
            tokio::spawn(async move {
                let mut request = vec![0; 8192];
                let length = stream.read(&mut request).await.unwrap();
                let text = String::from_utf8_lossy(&request[..length]);
                let line = text.lines().next().unwrap().to_string();
                seen.lock().unwrap().push(line.clone());
                let value = if line.contains("/global/health") {
                    json!({"healthy":true,"version":"1.18.29"})
                } else if line.contains("/doc") {
                    json!({"paths":{"/session":{},"/provider":{},"/event":{},"/mcp":{}}})
                } else if line.contains("/mcp") {
                    json!({"browser":{"status":"connected","error":"private-mcp-detail"}})
                } else if line.contains("/provider") {
                    json!({"connected":["fixture"],"all":[{"id":"fixture","options":{"apiKey":"private-api-key"},"models":{"model":{"headers":{"Authorization":"private-header"}}}},{"id":"unavailable","models":{"hidden":{}}}]})
                } else {
                    json!({})
                };
                let body = value.to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            });
        }
    });
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 0);
    let profile: Profile = serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"external","directory":"/synthetic space","baseUrl":format!("http://127.0.0.1:{port}"),"password":"private-password"})).unwrap();
    manager.save(profile, false).unwrap();
    assert!(
        !manager
            .status("fixture")
            .await
            .unwrap()
            .to_string()
            .contains("private-password")
    );
    assert_eq!(
        manager.connection_status("fixture").await.unwrap()["password"],
        "private-password"
    );
    let result = manager.doctor(Some("fixture")).await.unwrap();
    let text = result.to_string();
    for secret in [
        "private-api-key",
        "private-header",
        "private-password",
        "private-mcp-detail",
    ] {
        assert!(!text.contains(secret));
    }
    let checks = result["checks"].as_array().unwrap();
    assert!(
        checks
            .iter()
            .any(|check| check["id"] == "mcp" && check["status"] == "ok")
    );
    assert!(checks.iter().any(|check| check["id"] == "model"
        && check["status"] == "warning"
        && check["modelCount"] == 1
        && check["inferenceTested"] == false));
    assert!(
        requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| request.contains("/provider?directory=%2Fsynthetic+space"))
    );
    server.abort();
}

#[tokio::test]
async fn slow_runtime_management_keeps_extension_heartbeats_responsive() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let http = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut bytes = [0; 4096];
                let len = stream.read(&mut bytes).await.unwrap();
                let request = String::from_utf8_lossy(&bytes[..len]);
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                let body = if request.contains("/global/health") {
                    json!({"healthy":true,"version":"1.18.29"})
                } else {
                    json!({"paths":{"/session":{},"/provider":{},"/event":{},"/mcp":{}}})
                }
                .to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    let (_home, serve, cfg) = start_test_serve().await;
    let mut extension = ws_connect(
        serve.port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    hello(&mut extension, "extension", &cfg.token, "browser").await;
    let profile = json!({"id":"slow","name":"Slow","kind":"external","directory":"/fixture","baseUrl":format!("http://127.0.0.1:{port}")});
    call(&mut extension, "profile.save", json!({"profile":profile})).await;
    let ensure = Envelope::req("runtime.ensure", json!({"profileId":"slow"}));
    send_raw(&mut extension, &ensure.to_text()).await;
    let heartbeat = Envelope::req("heartbeat", json!({}));
    send_raw(&mut extension, &heartbeat.to_text()).await;
    loop {
        let reply =
            tokio::time::timeout(std::time::Duration::from_millis(200), recv(&mut extension))
                .await
                .unwrap();
        if matches!(reply, Envelope::Res { .. }) {
            assert_eq!(reply.id(), heartbeat.id());
            break;
        }
    }
    let _ = serve.shutdown.send(());
    http.abort();
}

#[tokio::test]
async fn successful_custom_bind_persists_port_without_losing_pairing_or_later_reverting_it() {
    use agent_browser_bridge::{
        config,
        server::{self, ServeOptions},
    };
    let home = tempfile::tempdir().unwrap();
    let mut cfg = config::load_or_init(home.path()).unwrap();
    cfg.paired_extension_id = Some("abcdefghijklmnopabcdefghijklmnop".into());
    cfg.selected_client_id = Some("original".into());
    config::save(home.path(), &cfg).unwrap();
    let serve = server::start(ServeOptions {
        home: home.path().into(),
        port: 0,
    })
    .await
    .unwrap();
    let stored = config::load_or_init(home.path()).unwrap();
    assert_eq!(stored.port, serve.port);
    assert_eq!(stored.token, cfg.token);
    assert_eq!(stored.paired_extension_id, cfg.paired_extension_id);
    assert_eq!(stored.selected_client_id, cfg.selected_client_id);
    let mut extension = ws_connect(
        serve.port,
        "/extension",
        Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
    )
    .await
    .unwrap();
    hello(&mut extension, "extension", &cfg.token, "replacement").await;
    call(
        &mut extension,
        "browser.use",
        json!({"clientId":"replacement"}),
    )
    .await;
    let updated = config::load_or_init(home.path()).unwrap();
    assert_eq!(updated.port, serve.port);
    assert_eq!(updated.selected_client_id.as_deref(), Some("replacement"));
    assert_eq!(updated.token, cfg.token);
    let _ = serve.shutdown.send(());
}

#[test]
fn external_profiles_reject_prefixes_and_accept_only_origin_root() {
    for url in [
        "https://example.test/opencode",
        "https://example.test/v1/",
        "http://localhost:4096/prefix",
    ] {
        let profile: Profile = serde_json::from_value(json!({"id":"external","name":"External","kind":"external","directory":"/fixture","baseUrl":url})).unwrap();
        assert!(
            profile.validate().is_err(),
            "Unexpected accepted path prefix: {url}"
        );
    }
    for url in [
        "https://example.test",
        "https://example.test/",
        "http://127.0.0.1:4096/",
    ] {
        let profile: Profile = serde_json::from_value(json!({"id":"external","name":"External","kind":"external","directory":"/fixture","baseUrl":url})).unwrap();
        assert!(profile.validate().is_ok());
    }
}

#[tokio::test]
async fn cli_doctor_honors_explicit_bridge_port_environment() {
    use agent_browser_bridge::config;
    let (home, serve, mut cfg) = start_test_serve().await;
    cfg.port = 1;
    config::save(home.path(), &cfg).unwrap();
    let output = tokio::process::Command::new(env!("CARGO_BIN_EXE_browser-bridge"))
        .args(["doctor", "--json"])
        .env("AGENT_BROWSER_HOME", home.path())
        .env("AGENT_BROWSER_PORT", serve.port.to_string())
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        report["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|check| check["id"] == "bridge" && check["status"] == "ok")
    );
    let _ = serve.shutdown.send(());
}

#[cfg(unix)]
#[path = "common/runtime_fixture.rs"]
mod runtime_fixture;

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_profiles_reserve_distinct_ports_and_changed_bridge_port_refuses_reuse() {
    use std::{os::unix::fs::PermissionsExt, sync::Arc, time::Duration};
    let home = tempfile::tempdir().unwrap();
    let executable = home.path().join("fixture-opencode.cjs");
    let node = std::process::Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(node.status.success());
    let node = String::from_utf8(node.stdout).unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!{}\n{}",
            node.trim(),
            include_str!("fixtures/opencode-server.cjs")
        ),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let syntax = std::process::Command::new(node.trim())
        .arg("--check")
        .arg(&executable)
        .output()
        .unwrap();
    assert!(
        syntax.status.success(),
        "Synthetic CommonJS fixture failed Node preflight: {}",
        String::from_utf8_lossy(&syntax.stderr)
    );
    let manager = Arc::new(Manager::new(home.path().into(), 54321));
    for id in ["first", "second"] {
        let profile: Profile = serde_json::from_value(json!({"id":id,"name":id,"kind":"windows","directory":home.path(),"executable":executable,"env":{"AGENT_BROWSER_FIXTURE_LOG":home.path().join(format!("{id}.jsonl"))}})).unwrap();
        manager.save(profile, false).unwrap();
    }
    let one = manager.clone();
    let two = manager.clone();
    let first = tokio::spawn(async move {
        one.ensure(
            "first",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        )
        .await
    });
    let second = tokio::spawn(async move {
        two.ensure(
            "second",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        )
        .await
    });
    // Manager::ensure has a 60-second startup contract. The former unrelated eight-
    // second deadline discarded its error and all child diagnostics on hosted CI.
    // Fail immediately on a duplicate reservation, dead/mismatched child, or fixture
    // error; otherwise allow the actual contract to complete, with five seconds
    // solely for returning the result. This does not retry a failed startup.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(65);
    let mut failure = None;
    while !first.is_finished() || !second.is_finished() {
        let evidence = runtime_fixture::diagnostics(home.path());
        if let Some(reason) = runtime_fixture::startup_failure(&evidence) {
            failure = Some(reason);
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            failure = Some(
                "Runtime startup exceeded its 60-second contract plus result-delivery allowance"
                    .into(),
            );
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    if let Some(reason) = failure {
        let mut evidence = runtime_fixture::diagnostics(home.path());
        first.abort();
        second.abort();
        let _ = first.await;
        let _ = second.await;
        evidence["cleanup"] = match tokio::time::timeout(Duration::from_secs(5), manager.stop_all())
            .await
        {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => json!({"error":error.message}),
            Err(_) => {
                json!({"error":"cleanup timed out; fixture exits when its isolated script is removed"})
            }
        };
        runtime_fixture::fail(&reason, evidence);
    }
    let first = runtime_fixture::outcome(first.await);
    let second = runtime_fixture::outcome(second.await);
    if first["state"] != "ready" || second["state"] != "ready" {
        let mut evidence = runtime_fixture::diagnostics(home.path());
        evidence["outcomes"] = json!([
            runtime_fixture::summary(&first),
            runtime_fixture::summary(&second)
        ]);
        evidence["cleanup"] = manager
            .stop_all()
            .await
            .map_err(|error| error.message)
            .unwrap_or_else(|error| json!({"error":error}));
        runtime_fixture::fail("Concurrent runtimes returned a startup error", evidence);
    }
    let changed = Manager::new(home.path().into(), 54322);
    let refused = changed
        .ensure(
            "first",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        )
        .await
        .unwrap();
    let still_running = manager.status("first").await.unwrap();
    let stopped = manager.stop_all().await.unwrap();
    assert_ne!(first["baseUrl"], second["baseUrl"]);
    assert_eq!(refused["state"], "error");
    assert_eq!(refused["owned"], true);
    assert!(
        !refused
            .to_string()
            .contains(first["password"].as_str().unwrap())
    );
    assert_eq!(still_running["state"], "ready");
    assert_eq!(stopped["errors"], json!([]));
}

/// OpenCode calls the browser MCP connected as soon as the proxy answers it. Inside the resident
/// Bridge a runtime is ready only once that proxy has also linked to this Bridge.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_runtime_inside_the_bridge_is_ready_only_after_its_mcp_proxy_linked() {
    use std::{os::unix::fs::PermissionsExt, sync::Arc, time::Duration};
    let home = tempfile::tempdir().unwrap();
    let executable = home.path().join("fixture-opencode.cjs");
    let node = std::process::Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(node.status.success());
    let node = String::from_utf8(node.stdout).unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!{}\n{}",
            node.trim(),
            include_str!("fixtures/opencode-server.cjs")
        ),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let links = Arc::new(agent_browser_bridge::runtime::Links::default());
    let manager = Arc::new(Manager::new(home.path().into(), 54361).with_links(links.clone()));
    // Its own port: left to choose, it races the default-port test running beside it for 4096.
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let profile: Profile = serde_json::from_value(json!({"id":"linked","name":"linked","kind":"windows","directory":home.path(),"executable":executable,"port":port,"env":{"AGENT_BROWSER_FIXTURE_LOG":home.path().join("linked.jsonl")}})).unwrap();
    manager.save(profile, false).unwrap();
    let starting = manager.clone();
    let start = tokio::spawn(async move {
        starting
            .ensure(
                "linked",
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
            )
            .await
    });
    // The fixture answers health and reports the browser MCP connected at once; no proxy has linked.
    let instance = loop {
        let stored: serde_json::Value = std::fs::read(home.path().join("runtime.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if let Some(instance) = stored["runtimes"]["linked"]["instance"].as_str() {
            break instance.to_string();
        }
        assert!(
            !start.is_finished(),
            "start ended before it recorded a launch"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert!(
        !start.is_finished(),
        "the runtime was reported ready before its MCP proxy reached the Bridge"
    );
    let _proxy = links.enter(&instance);
    let outcome = tokio::time::timeout(Duration::from_secs(20), start)
        .await
        .expect("ready after the link")
        .unwrap();
    let stopped = manager.stop_all().await.unwrap();
    assert_eq!(runtime_fixture::outcome(Ok(outcome))["state"], "ready");
    assert_eq!(stopped["errors"], json!([]));
}

#[cfg(unix)]
#[tokio::test]
async fn runtime_fixture_records_bind_failure_and_stderr_without_authentication_secrets() {
    let home = tempfile::tempdir().unwrap();
    let log = home.path().join("fixture.jsonl");
    let occupied = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = occupied.local_addr().unwrap().port().to_string();
    let mut command = tokio::process::Command::new("node");
    command
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/opencode-server.cjs"
        ))
        .args(["serve", "--port", &port])
        .env("AGENT_BROWSER_FIXTURE_LOG", &log)
        .env("OPENCODE_SERVER_USERNAME", "fixture")
        .env(
            "OPENCODE_SERVER_PASSWORD",
            "must-not-appear-in-fixture-diagnostics",
        )
        .kill_on_drop(true);
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), command.output())
        .await
        .unwrap()
        .unwrap();
    assert!(!result.status.success());
    let evidence =
        std::fs::read_to_string(log).expect("Fixture failures must retain diagnostic events");
    assert!(evidence.contains("EADDRINUSE") && evidence.contains("stderr"));
    assert!(!evidence.contains("must-not-appear-in-fixture-diagnostics"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_launcher_that_exits_without_a_server_fails_without_the_startup_wait() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let executable = home.path().join("exits.sh");
    std::fs::write(&executable, "#!/bin/sh\nsleep 0.3\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let manager = Manager::new(home.path().into(), 4317);
    let profile: Profile = serde_json::from_value(json!({"id":"exits","name":"Exits","kind":"windows","directory":home.path(),"executable":executable})).unwrap();
    manager.save(profile.clone(), false).unwrap();
    let started = std::time::Instant::now();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        manager.ensure(
            "exits",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        ),
    )
    .await
    .expect("an exited launcher must not wait for the 60-second startup deadline")
    .unwrap();
    assert_eq!(result["state"], "error");
    assert!(
        result["error"].as_str().unwrap().contains("exited"),
        "{result}"
    );
    assert!(started.elapsed() < std::time::Duration::from_secs(15));
    assert_eq!(manager.status("exits").await.unwrap()["state"], "stopped");
    manager
        .save(profile, false)
        .expect("no ownership record may remain");
}

#[cfg(unix)]
fn fixture_profile(home: &std::path::Path, id: &str, env: serde_json::Value) -> Profile {
    use std::os::unix::fs::PermissionsExt;
    let executable = home.join("fixture-opencode.cjs");
    if !executable.exists() {
        let node = std::process::Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(node.status.success());
        std::fs::write(
            &executable,
            format!(
                "#!{}\n{}",
                String::from_utf8(node.stdout).unwrap().trim(),
                include_str!("fixtures/opencode-server.cjs")
            ),
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let mut env = env;
    env["AGENT_BROWSER_FIXTURE_LOG"] = json!(home.join(format!("{id}.jsonl")));
    // Each test has its own data folder, so nothing stops two of them choosing the default port.
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    serde_json::from_value(json!({"id":id,"name":id,"kind":"windows","directory":home,"executable":executable,"port":port,"env":env})).unwrap()
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_start_says_which_readiness_check_failed_last() {
    let exited = "OpenCode exited before its server became ready. Check the executable/version, port, directory, and environment.";
    for (id, env, reason) in [
        (
            "notv1",
            json!({"AGENT_BROWSER_FIXTURE_DOC":"not-v1","AGENT_BROWSER_FIXTURE_EXIT_MS":"3000"}),
            "The server does not expose the required OpenCode v1 APIs",
        ),
        (
            "refused",
            json!({"AGENT_BROWSER_FIXTURE_AUTH":"reject","AGENT_BROWSER_FIXTURE_EXIT_MS":"3000"}),
            "OpenCode health returned HTTP 401",
        ),
        (
            "mcpfailed",
            json!({"AGENT_BROWSER_FIXTURE_MCP_STATUS":"failed","AGENT_BROWSER_FIXTURE_EXIT_MS":"3000"}),
            "OpenCode HTTP is available but browser MCP is not connected; inspect WSL interop and the Bridge executable",
        ),
    ] {
        let home = tempfile::tempdir().unwrap();
        let manager = Manager::new(home.path().into(), 54331);
        let profile = fixture_profile(home.path(), id, env);
        manager.save(profile.clone(), false).unwrap();
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            manager.ensure(id, "chrome-extension://abcdefghijklmnopabcdefghijklmnop"),
        )
        .await
        .expect("a server that exits ends the start without the 60-second wait")
        .unwrap();
        let error = result["error"].as_str().unwrap_or_default();
        assert_eq!(result["state"], "error", "{id}: {result}");
        assert!(
            error.starts_with(exited),
            "{id}: the fixed sentence comes first: {error}"
        );
        assert!(
            error.ends_with(&format!(" Last check: {reason}.")),
            "{id}: {error}"
        );
        assert!(
            !error.contains(result["password"].as_str().unwrap_or("no-password")),
            "{id}: no secret in the message"
        );
        manager
            .save(profile, false)
            .expect("no ownership record may remain");
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_start_that_becomes_ready_late_is_still_ready() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54341);
    manager
        .save(
            fixture_profile(
                home.path(),
                "late",
                json!({"AGENT_BROWSER_FIXTURE_MCP_DELAY_MS":"3000"}),
            ),
            false,
        )
        .unwrap();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(65),
        manager.ensure(
            "late",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(result["state"], "ready", "{result}");
    assert_eq!(manager.stop_all().await.unwrap()["errors"], json!([]));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cli_stop_waits_for_a_profile_another_process_is_briefly_using() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54351);
    for id in ["brief", "stuck"] {
        manager
            .save(fixture_profile(home.path(), id, json!({})), false)
            .unwrap();
    }
    let stop_all = || {
        tokio::process::Command::new(env!("CARGO_BIN_EXE_browser-bridge"))
            .args(["runtime", "stop-all", "--json"])
            .env("AGENT_BROWSER_HOME", home.path())
            .env("AGENT_BROWSER_PORT", "54351")
            .output()
    };
    let held = |id: &str| {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(home.path().join("runtime").join(format!("{id}.lock")))
            .unwrap();
        file.try_lock().unwrap();
        file
    };

    assert_eq!(
        manager
            .ensure(
                "brief",
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
            )
            .await
            .unwrap()["state"],
        "ready"
    );
    let lock = held("brief");
    let release = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        drop(lock);
    });
    let output = stop_all().await.unwrap();
    release.await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        output.status.success(),
        "a status poll holding the profile for 3 s must not fail the stop: {report} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(report["stoppedProfiles"], json!(["brief"]));

    assert_eq!(
        manager
            .ensure(
                "stuck",
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
            )
            .await
            .unwrap()["state"],
        "ready"
    );
    let lock = held("stuck");
    let started = std::time::Instant::now();
    let output = stop_all().await.unwrap();
    let waited = started.elapsed();
    drop(lock);
    let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(!output.status.success(), "{report}");
    assert!(
        report["errors"][0]["message"]
            .as_str()
            .unwrap()
            .starts_with("Another operation is already managing this profile"),
        "{report}"
    );
    assert!(
        waited >= std::time::Duration::from_secs(9) && waited < std::time::Duration::from_secs(20),
        "the CLI waits about 10 s, not forever: {waited:?}"
    );
    assert_eq!(manager.stop_all().await.unwrap()["errors"], json!([]));
}

/// Whether each `serve` launch of the fixture profile `id` was given `--pure` (the v1 option), in order.
#[cfg(unix)]
fn pure_flags(home: &std::path::Path, id: &str) -> Vec<bool> {
    std::fs::read_to_string(home.join(format!("{id}.jsonl")))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|event| event["event"] == "started")
        .map(|event| event["pure"] == true)
        .collect()
}
#[cfg(unix)]
const ORIGIN: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
#[cfg(unix)]
async fn ensure_within(manager: &Manager, id: &str) -> serde_json::Value {
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        manager.ensure(id, ORIGIN),
    )
    .await
    .expect("the start ends")
    .unwrap()
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_version_check_that_fails_once_is_asked_again() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54361);
    let once = home.path().join("fail-once");
    std::fs::write(&once, "").unwrap();
    manager.save(fixture_profile(home.path(),"retry",json!({"AGENT_BROWSER_FIXTURE_API":"v2","AGENT_BROWSER_FIXTURE_VERSION_FAIL_ONCE":once})),false).unwrap();
    let result = ensure_within(&manager, "retry").await;
    assert_eq!(
        (result["state"].as_str(), result["apiVersion"].as_str()),
        (Some("ready"), Some("v2")),
        "{result}"
    );
    assert!(
        result.get("warning").is_none(),
        "the second answer is a real answer: {result}"
    );
    assert_eq!(pure_flags(home.path(), "retry"), [false]);
    assert_eq!(manager.stop_all().await.unwrap()["errors"], json!([]));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unanswered_version_check_starts_v1_and_restarts_once_for_v2_with_a_warning() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54371);
    manager
        .save(
            fixture_profile(
                home.path(),
                "guess",
                json!({"AGENT_BROWSER_FIXTURE_API":"v2","AGENT_BROWSER_FIXTURE_VERSION":"fail"}),
            ),
            false,
        )
        .unwrap();
    let result = ensure_within(&manager, "guess").await;
    assert_eq!(
        (result["state"].as_str(), result["apiVersion"].as_str()),
        (Some("ready"), Some("v2")),
        "{result}"
    );
    assert_eq!(
        pure_flags(home.path(), "guess"),
        [true, false],
        "v2 refuses --pure, so the one restart uses the v2 options"
    );
    assert_eq!(
        result["warning"]["reason"], "API_VERSION_UNVERIFIED",
        "{result}"
    );
    assert!(
        result["warning"]["message"]
            .as_str()
            .unwrap()
            .contains("restarted once with the v2 options"),
        "{result}"
    );
    let status = manager.status("guess").await.unwrap();
    assert_eq!(
        status["warning"], result["warning"],
        "the warning stays with the runtime: {status}"
    );
    let doctor = manager.doctor(Some("guess")).await.unwrap();
    assert!(
        doctor["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|check| check["id"] == "apiVersion"
                && check["status"] == "warning"
                && check["reason"] == "API_VERSION_UNVERIFIED"),
        "{doctor}"
    );
    assert_eq!(manager.stop_all().await.unwrap()["errors"], json!([]));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unanswered_version_check_uses_the_version_last_recorded_for_the_profile() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54381);
    let profile = |env| fixture_profile(home.path(), "recorded", env);
    manager
        .save(profile(json!({"AGENT_BROWSER_FIXTURE_API":"v2"})), false)
        .unwrap();
    assert_eq!(
        ensure_within(&manager, "recorded").await["apiVersion"],
        "v2"
    );
    manager.stop("recorded").await.unwrap();
    // The same executable stops answering its version check: the v2 options recorded last are used.
    manager
        .save(
            profile(
                json!({"AGENT_BROWSER_FIXTURE_API":"v2","AGENT_BROWSER_FIXTURE_VERSION":"fail"}),
            ),
            false,
        )
        .unwrap();
    let result = ensure_within(&manager, "recorded").await;
    assert_eq!(
        (result["state"].as_str(), result["apiVersion"].as_str()),
        (Some("ready"), Some("v2")),
        "{result}"
    );
    assert_eq!(
        pure_flags(home.path(), "recorded"),
        [false, false],
        "no restart when the server confirms the recorded version"
    );
    assert!(
        result["warning"]["message"]
            .as_str()
            .unwrap()
            .contains("last recorded"),
        "{result}"
    );
    manager.stop("recorded").await.unwrap();
    // The server reports another version than the recorded one: one restart with its options.
    manager
        .save(
            profile(json!({"AGENT_BROWSER_FIXTURE_VERSION":"fail"})),
            false,
        )
        .unwrap();
    let result = ensure_within(&manager, "recorded").await;
    assert_eq!(
        (result["state"].as_str(), result["apiVersion"].as_str()),
        (Some("ready"), Some("v1")),
        "{result}"
    );
    assert_eq!(
        pure_flags(home.path(), "recorded"),
        [false, false, false, true]
    );
    assert!(
        result["warning"]["message"]
            .as_str()
            .unwrap()
            .contains("reported OpenCode v1"),
        "{result}"
    );
    assert_eq!(manager.stop_all().await.unwrap()["errors"], json!([]));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_guessed_start_is_restarted_at_most_once() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54391);
    manager.save(fixture_profile(home.path(),"twice",json!({"AGENT_BROWSER_FIXTURE_API":"v2","AGENT_BROWSER_FIXTURE_VERSION":"fail","AGENT_BROWSER_FIXTURE_EXIT_MS":"100"})),false).unwrap();
    let result = ensure_within(&manager, "twice").await;
    assert_eq!(result["state"], "error", "{result}");
    assert_eq!(
        pure_flags(home.path(), "twice"),
        [true, false],
        "one restart, never a loop"
    );
    manager
        .save(fixture_profile(home.path(), "twice", json!({})), false)
        .expect("no ownership record may remain");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_releases_profile_locks_before_slow_browser_mcp_probe() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // Spin up a fake managed v2 HTTP server whose /api/info + /openapi.json respond immediately
    // while /api/mcp stalls for 1.2s, mimicking a wedged MCP endpoint.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let mcp_hit = std::sync::Arc::new(tokio::sync::Notify::new());
    let hit = mcp_hit.clone();
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let hit = hit.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]);
                let path = head.split_whitespace().nth(1).unwrap_or("");
                let has_auth = head
                    .lines()
                    .any(|line| line.to_ascii_lowercase().starts_with("authorization:"));
                let (status, body) = if !has_auth {
                    ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
                } else if path.starts_with("/api/info") {
                    ("200 OK", r#"{"version":"2.5.1","capabilities":{}}"#)
                } else if path.starts_with("/openapi.json") {
                    (
                        "200 OK",
                        r#"{"openapi":"3.1.0","paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}}"#,
                    )
                } else if path.starts_with("/api/mcp") {
                    hit.notify_one();
                    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                    (
                        "200 OK",
                        r#"{"data":[{"name":"browser","status":{"status":"connected"}}]}"#,
                    )
                } else {
                    ("404 Not Found", "{}")
                };
                let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).as_bytes()).await;
            });
        }
    });
    let home = tempfile::tempdir().unwrap();
    let manager = std::sync::Arc::new(Manager::new(home.path().into(), 54401));
    let exe = std::env::current_exe().unwrap();
    manager.record_v2_runtime_for_tests(
        json!({"id":"managed-slow","name":"Managed Slow","kind":"windows","directory":"/tmp","executable":exe.to_string_lossy()}),
        "inst-slow",
        &format!("http://{addr}"),
    ).unwrap();
    // Mark the runtime's overlay as current so status() proceeds past overlay_current() into /api/mcp.
    let runtime_path = home.path().join("runtime.json");
    let mut stored: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&runtime_path).unwrap()).unwrap();
    stored["runtimes"]["managed-slow"]["bridgeExecutable"] = json!(exe.to_string_lossy());
    std::fs::write(
        &runtime_path,
        serde_json::to_string_pretty(&stored).unwrap(),
    )
    .unwrap();
    let status_mgr = manager.clone();
    let status_task = tokio::spawn(async move { status_mgr.status("managed-slow").await });
    tokio::time::timeout(std::time::Duration::from_secs(3), mcp_hit.notified())
        .await
        .expect("status should reach /api/mcp");
    // While status() waits on /api/mcp, another manager (e.g. CLI runtime stop-all / profile.save)
    // must not be blocked on the profile/file lock.
    let other = Manager::new(home.path().into(), 54401);
    let started = std::time::Instant::now();
    let err = other.save(serde_json::from_value(json!({"id":"managed-slow","name":"Renamed","kind":"windows","directory":"/tmp","executable":exe.to_string_lossy()})).unwrap(), false).unwrap_err();
    assert!(
        err.message.contains("Stop the managed runtime"),
        "lock should be free so save reaches runtime check, not lock contention: {err:?}"
    );
    assert!(
        started.elapsed() < std::time::Duration::from_millis(400),
        "save waited on /api/mcp: {:?}",
        started.elapsed()
    );
    let result = status_task.await.unwrap().unwrap();
    assert_eq!(result["state"], "ready", "{result}");
    server.abort();
}
