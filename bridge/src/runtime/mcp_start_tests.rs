use super::*;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const VSOCK: &str = "Connection closed: MCP server process exited with code 1. <3>WSL ERROR: UtilAcceptVsock:273: accept4 failed 110";

struct Fixture {
    profile: Profile,
    record: RuntimeRecord,
    replies: Arc<Mutex<Value>>,
    requests: Arc<Mutex<Vec<String>>>,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn fixture(api: ApiVersion, key: &str) -> Fixture {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let profile = serde_json::from_value(json!({
        "id":"local", "kind":"wsl", "distribution":"Ubuntu", "name":"local",
        "directory":"/work space", "executable":"/bin/true"
    }))
    .unwrap();
    let launcher = json!({"pid":0,"created":0,"image":"fixture"});
    let record = serde_json::from_value(json!({
        "profileId":"local", "instance":"one", "baseUrl":format!("http://127.0.0.1:{port}"),
        "username":"user","password":"test","apiVersion":api,"launcher":launcher,
        "server":null,"wslOwnerFile":"owner","version":null,"mcpServer":key,
        "wslKeeper":{"ownerFile":"keeper","launcher":launcher,"socket":"fixture"}
    }))
    .unwrap();
    let replies = Arc::new(Mutex::new(Value::Null));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let (responses, log) = (replies.clone(), requests.clone());
    let server = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut header = Vec::new();
            while !header.ends_with(b"\r\n\r\n") {
                let Ok(byte) = stream.read_u8().await else {
                    return;
                };
                header.push(byte);
            }
            let header = String::from_utf8(header).unwrap();
            assert!(
                header
                    .to_ascii_lowercase()
                    .contains("authorization: basic ")
            );
            let request = header.lines().next().unwrap().to_owned();
            let post = request.starts_with("POST ");
            log.lock_or_recover().push(request);
            let body = if post {
                String::new()
            } else {
                responses.lock_or_recover().to_string()
            };
            let status = if post && api == ApiVersion::V2 {
                "204 No Content"
            } else {
                "200 OK"
            };
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes()).await;
        }
    });
    Fixture {
        profile,
        record,
        replies,
        requests,
        server,
    }
}

fn v2(status: &str, error: &str) -> Value {
    json!({"data":[{"name":"browser","status":{"status":"connected"}},{"name":"agentbrowser","status":{"status":status,"error":error}}]})
}

#[tokio::test]
async fn only_a_fresh_wsl_launch_reconnects_its_failed_proxy_once_and_waits_for_confirmation() {
    for (api, key, path) in [
        (
            ApiVersion::V1,
            "browser",
            "/mcp/browser/connect?directory=%2Fwork+space",
        ),
        (
            ApiVersion::V2,
            "agentbrowser",
            "/api/experimental/mcp/agentbrowser/connect?location%5Bdirectory%5D=%2Fwork+space",
        ),
    ] {
        let f = fixture(api, key).await;
        let mut startup = McpStartup::default();
        *f.replies.lock_or_recover() = if api == ApiVersion::V2 {
            v2("failed", VSOCK)
        } else {
            json!({"browser":{"status":"failed","error":VSOCK}})
        };
        // Reuse, status and diagnostics must remain read-only, even for this specific transport error.
        assert!(browser_mcp(&f.profile, &f.record).await.is_err());
        assert!(
            browser_mcp_with_timeout(&f.profile, &f.record, Duration::from_secs(3))
                .await
                .is_err()
        );
        assert!(startup.poll(&f.profile, &f.record, None).await.is_err());
        assert!(
            f.requests
                .lock_or_recover()
                .iter()
                .all(|r| r.starts_with("GET "))
        );
        for _ in 0..4 {
            let err = startup.poll(&f.profile, &f.record, None).await.unwrap_err();
            assert!(!err.message.contains(VSOCK));
        }
        let posts: Vec<_> = f
            .requests
            .lock_or_recover()
            .iter()
            .filter(|r| r.starts_with("POST "))
            .cloned()
            .collect();
        assert_eq!(posts, [format!("POST {path} HTTP/1.1")]);
        *f.replies.lock_or_recover() = if api == ApiVersion::V2 {
            v2("connected", "")
        } else {
            json!({"browser":{"status":"connected"}})
        };
        startup.poll(&f.profile, &f.record, None).await.unwrap();
    }
}

#[tokio::test]
async fn startup_never_restarts_a_live_unrelated_pending_disabled_or_unauthorized_server() {
    let mut f = fixture(ApiVersion::V2, "agentbrowser").await;
    for value in [
        v2("disabled", VSOCK),
        v2("pending", VSOCK),
        v2("needs_auth", VSOCK),
        v2("failed", "spawn ENOENT"),
        v2("failed", "network timeout 110"),
        json!({"data":[{"name":"browser","status":{"status":"failed","error":VSOCK}}]}),
        json!({"data":[{"name":"agentbrowser","status":{"status":"failed","error":VSOCK}},{"name":"agentbrowser","status":{"status":"connected"}}]}),
    ] {
        let mut startup = McpStartup::default();
        *f.replies.lock_or_recover() = value;
        for _ in 0..3 {
            assert!(startup.poll(&f.profile, &f.record, None).await.is_err());
        }
    }
    let mut startup = McpStartup::default();
    *f.replies.lock_or_recover() = v2("failed", VSOCK);
    assert!(startup.poll(&f.profile, &f.record, None).await.is_err());
    *f.replies.lock_or_recover() = v2("connected", "");
    startup.poll(&f.profile, &f.record, None).await.unwrap();
    *f.replies.lock_or_recover() = v2("failed", VSOCK);
    for _ in 0..3 {
        assert!(startup.poll(&f.profile, &f.record, None).await.is_err());
    }
    let links = Arc::new(Links::default());
    let _proxy = links.enter("one");
    let mut startup = McpStartup::default();
    for _ in 0..3 {
        assert!(
            startup
                .poll(&f.profile, &f.record, Some(&links))
                .await
                .is_err()
        );
    }
    for kind in [Kind::Windows, Kind::External] {
        f.profile.kind = kind;
        let mut startup = McpStartup::default();
        for _ in 0..3 {
            assert!(startup.poll(&f.profile, &f.record, None).await.is_err());
        }
    }
    assert!(
        f.requests
            .lock_or_recover()
            .iter()
            .all(|r| r.starts_with("GET "))
    );
}
