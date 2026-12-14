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
