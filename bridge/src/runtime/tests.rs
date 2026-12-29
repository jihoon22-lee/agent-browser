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
            let body = r#"{"data":{"ses_a":{"type":"running"},"ses_b":{"type":"idle"},"ses_c":{"type":"retry","attempt":1,"message":"x","next":1}}}"#;
            let response = if authorized {
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
            } else {
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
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
        seen.lock().unwrap()[0].starts_with("GET /api/session/active "),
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
        busy_from_v2(
            &json!({"data":{"a":{"type":"compacting"},"b":{"type":"idle"},"c":{"type":"running"}}})
        )
        .unwrap(),
        vec!["a", "c"]
    );
    assert!(
        busy_from_v2(&json!({"data":["a"]})).is_err(),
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
            let body = if request.starts_with("GET /openapi.json") {
                counter.fetch_add(1, Ordering::SeqCst);
                r#"{"paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}}"#
            } else {
                r#"{"version":"2.4.5"}"#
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
        health(&base, None, None, false, &cache)
            .await
            .unwrap()
            .version,
        "2.4.5"
    );
    assert_eq!(
        health(&base, None, None, false, &cache)
            .await
            .unwrap()
            .version,
        "2.4.5"
    );
    assert_eq!(docs.load(Ordering::SeqCst), 1);
}

#[test]
fn cli_version_parser_recognizes_v1_rejection_and_v2_plus_formats() {
    assert_eq!(
        parse_cli_version("1.18.29\n"),
        Some(CliVersion::UnsupportedV1("1.18.29".into()))
    );
    assert_eq!(
        parse_cli_version("opencode v2.4.5\n"),
        Some(CliVersion::Supported("2.4.5".into()))
    );
    assert_eq!(
        parse_cli_version("v2.0.0-rc.1"),
        Some(CliVersion::Supported("2.0.0-rc.1".into()))
    );
    assert_eq!(
        parse_cli_version("2.4.5"),
        Some(CliVersion::Supported("2.4.5".into()))
    );
    assert_eq!(
        parse_cli_version("3.0.0"),
        Some(CliVersion::Supported("3.0.0".into()))
    );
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
    let unauth_err = health(&base, None, None, false, &cache).await.unwrap_err();
    assert!(
        unauth_err.message.contains("401"),
        "expected 401 not invalid JSON: {}",
        unauth_err.message
    );
    let found = health(&base, Some("opencode"), Some("pw"), true, &cache)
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
    let cached = health(&base, Some("opencode"), Some("pw"), true, &cache)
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
                    json!({"version":"2.4.5","pid":1,"urls":[],"paths":{"tmp":"/tmp"}}).to_string()
                } else if line.starts_with("GET /openapi.json ") {
                    json!({"paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}}).to_string()
                } else if line.starts_with("GET /api/session/active") {
                    json!({"data":{"ses_1":{"type":"running"},"ses_2":{"type":"idle"}}}).to_string()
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
    manager.overlay_for(&profile, &mut env, false).unwrap();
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
    manager.overlay_for(&profile, &mut env, false).unwrap();
    let value: Value = serde_json::from_str(&env["OPENCODE_CONFIG_CONTENT"]).unwrap();
    assert_eq!(value["mcp"]["servers"]["browser"]["codemode"], false);
}

fn fixture_profile() -> Profile {
    serde_json::from_value(json!({"id":"fixture","name":"Fixture","kind":"windows","directory":"/fixture","executable":"/fixture/opencode"})).unwrap()
}

#[test]
fn with_code_mode_off_the_overlay_is_what_it_was() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54321);
    let exe = std::env::current_exe()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let environment = json!({"AGENT_BROWSER_HOME":home.path().to_string_lossy(),"AGENT_BROWSER_PORT":"54321","AGENT_BROWSER_RUNTIME_ID":"rid-1"});
    let mut env = BTreeMap::from([("AGENT_BROWSER_RUNTIME_ID".to_string(), "rid-1".to_string())]);
    let key = manager
        .overlay_for(&fixture_profile(), &mut env, false)
        .unwrap();
    let v2 = json!({"mcp":{"servers":{"browser":{"type":"local","command":[exe,"mcp"],"environment":environment,"disabled":false,"codemode":false}}}}).to_string();
    assert_eq!(
        (key, env["OPENCODE_CONFIG_CONTENT"].clone()),
        ("browser", v2)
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
        .overlay_for(&fixture_profile(), &mut env, true)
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
        value["mcp"]["servers"]["browser"]["environment"]["AGENT_BROWSER_PORT"],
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
    let home = value["mcp"]["servers"]["browser"]["environment"]["AGENT_BROWSER_HOME"]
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
        let environment = &value["mcp"]["servers"]["browser"]["environment"];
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
        value["mcp"]["servers"]["browser"]["environment"]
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
            value["mcp"]["servers"]["browser"]["environment"]["AGENT_BROWSER_RUNTIME_ID"],
            "rid-1"
        );
        assert_eq!(
            value["mcp"]["servers"]["browser"]["environment"]["WSLENV"]
                .as_str()
                .is_some_and(|v| v.split(':').any(|e| e == "AGENT_BROWSER_RUNTIME_ID/w")),
            *wsl
        );
    }
}

#[test]
fn invalid_test_profile_does_not_panic_or_persist_a_runtime() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().to_owned(), 54401);
    let result = manager.record_v2_runtime_for_tests(
        json!({"id":"incomplete"}),
        "fixture",
        "http://127.0.0.1:1",
    );
    assert_eq!(
        result.unwrap_err().code,
        crate::rpc::ErrorCode::InvalidParams
    );
    assert!(manager.store.read().unwrap().runtimes.is_empty());
}

#[tokio::test]
async fn warm_wsl_listener_rechecks_a_stalled_read_without_extending_the_deadline() {
    use tokio::time::Instant;
    let mut limits = Vec::new();
    let code = inspect_listener(Some(Instant::now() + Duration::from_secs(60)), |limit| {
        limits.push(limit.as_secs());
        std::future::ready(Some(if limits.len() == 1 { -2 } else { 0 }))
    })
    .await;
    assert_eq!(code, Some(0));
    assert_eq!(limits, [3, 6]);

    limits.clear();
    let code = inspect_listener(Some(Instant::now() + Duration::from_secs(60)), |limit| {
        limits.push(limit.as_secs());
        std::future::ready(Some(-2))
    })
    .await;
    assert_eq!(code, Some(-2));
    assert_eq!(limits, [3, 6, 12, 15]);

    let mut attempts = 0;
    let short = Instant::now() + Duration::from_secs(1);
    let code = inspect_listener(Some(short), |limit| {
        assert!(limit <= Duration::from_secs(1));
        attempts += 1;
        std::future::ready(Some(-2))
    })
    .await;
    assert_eq!(code, Some(-2));
    assert_eq!(attempts, 1);
    let code = inspect_listener(Some(Instant::now()), |_| {
        attempts += 1;
        std::future::ready(Some(0))
    })
    .await;
    assert_eq!(code, Some(-2));
    assert_eq!(attempts, 1);
}

#[tokio::test]
async fn cold_checks_and_definitive_wsl_owner_results_are_never_retried() {
    for (deadline, result) in std::iter::once((None, Some(-2))).chain(
        [Some(0), Some(11), Some(20), Some(25), Some(-3), None].map(|code| {
            (
                Some(tokio::time::Instant::now() + Duration::from_secs(60)),
                code,
            )
        }),
    ) {
        let mut calls = 0;
        let code = inspect_listener(deadline, |limit| {
            if deadline.is_none() {
                assert_eq!(limit, WSL_PROBE_TIMEOUT);
            }
            calls += 1;
            std::future::ready(result)
        })
        .await;
        assert_eq!(code, result);
        assert_eq!(calls, 1);
    }
}

#[tokio::test]
async fn wsl_stop_rechecks_a_timed_out_state_read_once() {
    for confirmed in [Some(0), Some(10), Some(11), Some(12), Some(-2), None] {
        let mut limits = Vec::new();
        let result = stop_state_code(|limit| {
            limits.push(limit);
            std::future::ready(if limits.len() == 1 {
                Some(-2)
            } else {
                confirmed
            })
        })
        .await;
        assert_eq!(result, confirmed);
        assert_eq!(limits, [WSL_PROBE_TIMEOUT, Duration::from_secs(3)]);
    }
}

#[tokio::test]
async fn wsl_stop_preserves_a_definitive_or_unverified_state_without_retry() {
    for status in [
        Some(0),
        Some(10),
        Some(11),
        Some(12),
        Some(20),
        Some(-3),
        None,
    ] {
        let mut calls = 0;
        let result = stop_state_code(|limit| {
            calls += 1;
            assert_eq!(limit, WSL_PROBE_TIMEOUT);
            std::future::ready(status)
        })
        .await;
        assert_eq!(result, status);
        assert_eq!(calls, 1);
    }
}

#[tokio::test]
async fn wsl_waits_for_a_forwarding_hint_only_while_the_listener_is_missing() {
    let mut hints = 0;
    wait_for_wsl_probe(1, false, || {
        hints += 1;
        std::future::ready(hints == 2)
    })
    .await;
    assert_eq!(hints, 2);
    wait_for_wsl_probe(2, true, || {
        hints += 1;
        std::future::ready(true)
    })
    .await;
    assert_eq!(hints, 2, "an established listener needs an MCP check");
    wait_for_wsl_probe(3, false, || {
        hints += 1;
        std::future::ready(false)
    })
    .await;
    assert!(
        (3..=16).contains(&hints),
        "missing forwarder still triggers a bounded owner recheck"
    );
}

#[tokio::test]
async fn opencode_v1_rejected_with_upgrade_guidance_while_v3_contract_passes() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // 1. Legacy v1 server on /global/health is rejected with clear v2.2+ upgrade guidance.
    let v1_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let v1_base = format!("http://{}", v1_listener.local_addr().unwrap());
    let v1_server = tokio::spawn(async move {
        while let Ok((mut stream, _)) = v1_listener.accept().await {
            tokio::spawn(async move {
                let mut buffer = vec![0; 4096];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buffer[..read]);
                let (status, body) = if req.starts_with("GET /global/health ") {
                    ("200 OK", r#"{"healthy":true,"version":"1.19.6"}"#)
                } else {
                    ("404 Not Found", "{}")
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });
    let err = health(&v1_base, None, None, false, &DocCache::default())
        .await
        .unwrap_err();
    v1_server.abort();
    assert!(
        err.message.contains("OpenCode v1 is no longer supported"),
        "expected v1 upgrade guidance: {}",
        err.message
    );

    // 2. Future major OpenCode (3.0.0) exposing the required /api/* OpenAPI contract is accepted.
    let v3_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let v3_base = format!("http://{}", v3_listener.local_addr().unwrap());
    let v3_server = tokio::spawn(async move {
        while let Ok((mut stream, _)) = v3_listener.accept().await {
            tokio::spawn(async move {
                let mut buffer = vec![0; 4096];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buffer[..read]);
                let body = if req.starts_with("GET /api/info ") {
                    r#"{"version":"3.0.0","pid":1,"urls":[],"paths":{"tmp":"/tmp"}}"#
                } else if req.starts_with("GET /openapi.json ") {
                    r#"{"paths":{"/api/session":{},"/api/provider":{},"/api/event":{},"/api/mcp":{}}}"#
                } else {
                    "{}"
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });
    let found = health(&v3_base, None, None, false, &DocCache::default())
        .await
        .expect("OpenCode 3.0.0 with valid /api/* contract must succeed");
    v3_server.abort();
    assert_eq!(found.version, "3.0.0");
    assert_eq!(found.api_version, ApiVersion::V2);

    // 3. Pre-v0.13 runtime.json carrying legacy "apiVersion": "v1" still deserializes cleanly.
    let legacy_json = json!({
        "version": 1,
        "profiles": {},
        "apiVersions": { "old": "v1", "cur": "v2" }
    });
    let parsed: storage::RuntimeConfig = serde_json::from_value(legacy_json).unwrap();
    assert!(parsed.profiles.is_empty());
}

#[tokio::test]
async fn unified_v2_probe_and_doctor_emit_compatibility_report() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buffer = vec![0; 4096];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buffer[..read]);
                let body = if req.starts_with("GET /api/info ") {
                    r#"{"version":"2.7.0","capabilities":{"persistentPty":true}}"#.to_string()
                } else if req.starts_with("GET /openapi.json ") {
                    json!({
                        "paths": {
                            "/api/session": {},
                            "/api/provider": {},
                            "/api/model": {},
                            "/api/agent": {},
                            "/api/event": {},
                            "/api/mcp": {},
                            "/api/form": {},
                            "/api/session/{id}/form/{fid}/reply": {},
                            "/api/session/{id}/message": {},
                            "/api/experimental/automation": {},
                            "/api/experimental/fs/write": {},
                            "/api/experimental/session/{id}/context/usage": {}
                        },
                        "components": {
                            "schemas": {
                                "Mcp.LocalConfigEncoded": {
                                    "properties": {
                                        "command": {},
                                        "codemode": {},
                                        "protocol": {}
                                    }
                                }
                            }
                        }
                    })
                    .to_string()
                } else if req.starts_with("GET /api/mcp") {
                    r#"{"data":[{"name":"browser","status":{"status":"connected"}}]}"#.to_string()
                } else if req.starts_with("GET /api/provider") || req.starts_with("GET /api/model")
                {
                    r#"{"data":[]}"#.to_string()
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
    let manager = Manager::new(home.path().into(), 54377);
    let profile: Profile = serde_json::from_value(json!({
        "id": "ext-v27",
        "name": "External 2.7",
        "kind": "external",
        "baseUrl": base,
        "directory": "/synthetic/work"
    }))
    .unwrap();
    manager.save(profile, true).unwrap();

    let ensured = manager
        .ensure("ext-v27", "chrome-extension://test")
        .await
        .unwrap();
    assert_eq!(ensured["state"], "ready");
    assert_eq!(ensured["capabilities"]["automation"], true);
    assert_eq!(ensured["capabilities"]["fsWrite"], true);
    assert_eq!(ensured["capabilities"]["contextUsage"], true);
    assert_eq!(ensured["capabilities"]["codeMode"], true);
    assert_eq!(ensured["capabilities"]["mcpElicitation"], true);
    assert_eq!(ensured["compatibility"]["verdict"], "compatible");
    assert_eq!(ensured["compatibility"]["version"], "2.7.0");
    assert_eq!(ensured["compatibility"]["verifiedLine"], false);

    let report = manager.doctor(Some("ext-v27")).await.unwrap();
    let compat_check = report["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "compatibility" && c["profileId"] == "ext-v27")
        .expect("doctor emits compatibility check");
    assert_eq!(compat_check["status"], "ok");
    assert_eq!(compat_check["verdict"], "compatible");
    assert!(
        compat_check["compatibility"]["features"]
            .as_array()
            .unwrap()
            .len()
            >= 15
    );
    server.abort();
}

#[test]
fn metadata_only_edits_preserve_live_instances_secrets_and_launch_settings() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 4317);
    let profile: Profile = serde_json::from_value(json!({"id":"p","name":"P","kind":"windows",
        "directory":home.path(),"executable":std::env::current_exe().unwrap(),"port":5812,
        "password":"fixture-value","username":"fixture","env":{"EXAMPLE":"fixture-env"}}))
    .unwrap();
    manager.save(profile.clone(), false).unwrap();
    let mut other = profile.clone();
    other.id = "other".into();
    manager.save(other, true).unwrap();
    manager
        .persist(&native_record(
            process::identity(std::process::id()).unwrap(),
        ))
        .unwrap();
    let _worker = manager.agent_lock("p").unwrap();
    let edit = |changes: Value| manager.update_metadata(&changes);
    for invalid in [
        json!({"profileId":"missing","name":"X"}),
        json!({"profileId":"p","name":" "}),
        json!({"profileId":"p","name":"a".repeat(201)}),
        json!({"profileId":"p","name":"X","port":4444}),
        json!({"profileId":"p","name":"X","password":"changed"}),
        json!({"profileId":"p","name":"X","makeDefault":"true"}),
    ] {
        assert!(edit(invalid).is_err());
    }
    assert_eq!(manager.profile("p").unwrap().name, "P");
    let response = edit(json!({"profileId":"p","name":" 표시 이름 "})).unwrap();
    assert_eq!(response["profile"]["name"], "표시 이름");
    assert!(!response.to_string().contains("fixture-value"));
    assert!(!response.to_string().contains("fixture-env"));
    assert_eq!(manager.list().unwrap()["defaultProfileId"], "other");
    edit(json!({"profileId":"p","name":"표시 이름","makeDefault":true})).unwrap();
    assert_eq!(manager.list().unwrap()["defaultProfileId"], "p");
    let mut expected = profile;
    expected.name = "표시 이름".into();
    assert_eq!(
        serde_json::to_value(manager.profile("p").unwrap()).unwrap(),
        serde_json::to_value(expected).unwrap()
    );
    assert_eq!(manager.store.read().unwrap().runtimes["p"].instance, "rid");
}
