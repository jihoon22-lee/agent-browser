use agent_browser_bridge::{
    config,
    server::{self, ServeOptions},
};
use futures_util::StreamExt;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

#[tokio::test]
async fn port_conflict_probe_does_not_send_the_pairing_token_to_the_other_program() {
    let squatter = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = squatter.local_addr().unwrap().port();
    let (seen_tx, seen_rx) = tokio::sync::oneshot::channel::<String>();
    tokio::spawn(async move {
        let (stream, _) = squatter.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        if let Some(Ok(Message::Text(t))) = ws.next().await {
            let _ = seen_tx.send(t.to_string());
        }
    });
    let home = tempfile::tempdir().unwrap();
    let cfg = config::load_or_init(home.path()).unwrap();
    let err = server::start(ServeOptions {
        home: home.path().to_path_buf(),
        port,
    })
    .await
    .unwrap_err();
    assert!(err.to_string().contains("used by another program"), "{err}");
    let seen = tokio::time::timeout(Duration::from_secs(3), seen_rx)
        .await
        .unwrap()
        .unwrap();
    assert!(
        !seen.contains(&cfg.token),
        "pairing token leaked to the program that owns the port"
    );
}

#[tokio::test]
async fn instance_with_a_different_token_is_still_reported_as_already_running() {
    let home_a = tempfile::tempdir().unwrap();
    let a = server::start(ServeOptions {
        home: home_a.path().to_path_buf(),
        port: 0,
    })
    .await
    .unwrap();
    let home_b = tempfile::tempdir().unwrap();
    let err = server::start(ServeOptions {
        home: home_b.path().to_path_buf(),
        port: a.port,
    })
    .await
    .unwrap_err();
    assert!(err.to_string().contains("already running"), "{err}");
}

fn bin() -> std::path::PathBuf {
    // A cross-built Windows test runs with an explicit local copy of the same exe.
    std::env::var_os("AGENT_BROWSER_TEST_EXE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| env!("CARGO_BIN_EXE_browser-bridge").into())
}

#[tokio::test]
async fn losing_serve_keeps_the_running_servers_pid_file() {
    let home = tempfile::tempdir().unwrap();
    let winner = server::start(ServeOptions {
        home: home.path().to_path_buf(),
        port: 0,
    })
    .await
    .unwrap();
    // Stands in for the PID that the serve owning the port published.
    let pid_file = home.path().join("serve.pid");
    std::fs::write(&pid_file, "4242").unwrap();
    let output = tokio::time::timeout(
        Duration::from_secs(15),
        tokio::process::Command::new(bin())
            .args(["serve", "--port", &winner.port.to_string()])
            .env("AGENT_BROWSER_HOME", home.path())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(!output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("already running"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        std::fs::read_to_string(&pid_file).unwrap(),
        "4242",
        "a serve that lost the port must not touch serve.pid"
    );
    let _ = winner.shutdown.send(());
}

async fn spawn_serve(home: &std::path::Path) -> (tokio::process::Child, u16) {
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let child = tokio::process::Command::new(bin())
        .args(["serve", "--port", &port.to_string()])
        .env("AGENT_BROWSER_HOME", home)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while !agent_browser_bridge::mcp::client::probe(port).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "serve did not start"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    (child, port)
}

#[tokio::test]
async fn serve_publishes_its_pid_before_answering_clients() {
    let home = tempfile::tempdir().unwrap();
    let (child, _port) = spawn_serve(home.path()).await;
    let published = std::fs::read_to_string(home.path().join("serve.pid")).unwrap();
    assert_eq!(published, child.id().unwrap().to_string());
}

#[cfg(unix)]
async fn interrupt(mut child: tokio::process::Child) {
    std::process::Command::new("kill")
        .arg("-INT")
        .arg(child.id().unwrap().to_string())
        .status()
        .unwrap();
    let status = tokio::time::timeout(Duration::from_secs(10), child.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(status.success(), "{status}");
}

#[cfg(unix)]
#[tokio::test]
async fn graceful_exit_removes_only_its_own_pid_file() {
    let home = tempfile::tempdir().unwrap();
    let pid_file = home.path().join("serve.pid");
    let (child, _port) = spawn_serve(home.path()).await;
    interrupt(child).await;
    assert!(!pid_file.exists());
    let (child, _port) = spawn_serve(home.path()).await;
    // Another serve's PID, e.g. one written by an older Bridge version, is left in place.
    std::fs::write(&pid_file, "4242").unwrap();
    interrupt(child).await;
    assert_eq!(std::fs::read_to_string(&pid_file).unwrap(), "4242");
}

/// A port that nothing uses and the system still refuses to open. On Windows that is a range reserved for
/// Hyper-V, WSL or containers; elsewhere a privileged port. `None` where the machine has no such port.
fn refused_port() -> Option<u16> {
    use std::io::Write as _;
    // Windows also refuses a port that its own web service holds (80, 5985): something answers there.
    let refused = |port: &u16| {
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], *port));
        std::net::TcpListener::bind(address)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::PermissionDenied)
            && std::net::TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_err()
    };
    #[cfg(windows)]
    let candidates: Vec<u16> = {
        let output = std::process::Command::new("netsh")
            .args([
                "interface",
                "ipv4",
                "show",
                "excludedportrange",
                "protocol=tcp",
            ])
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| line.split_whitespace().next()?.parse().ok())
            .collect()
    };
    #[cfg(not(windows))]
    let candidates: Vec<u16> = vec![1];
    let port = candidates.into_iter().find(refused);
    // Past the test harness, which hides what a passing test prints: a skip has to show in the log.
    let _ = match port {
        Some(port) => writeln!(std::io::stderr(), "refused port: {port}"),
        None => writeln!(
            std::io::stderr(),
            "skipped: this machine refuses no unused port"
        ),
    };
    port
}

async fn run(home: &std::path::Path, args: &[&str], port: u16) -> std::process::Output {
    run_copy(bin().as_ref(), home, args, port).await
}

async fn run_copy(
    exe: &std::path::Path,
    home: &std::path::Path,
    args: &[&str],
    port: u16,
) -> std::process::Output {
    tokio::time::timeout(
        Duration::from_secs(20),
        tokio::process::Command::new(exe)
            .args(args)
            .env("AGENT_BROWSER_HOME", home)
            .env("AGENT_BROWSER_PORT", port.to_string())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .unwrap()
    .unwrap()
}

#[tokio::test]
async fn start_names_the_port_the_system_refuses_instead_of_waiting_for_a_dead_serve() {
    let Some(port) = refused_port() else { return };
    let home = tempfile::tempdir().unwrap();
    let begun = std::time::Instant::now();
    let output = run(home.path(), &["start"], port).await;
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success());
    assert!(
        stderr.contains(&format!("refused to open port 127.0.0.1:{port}")),
        "{stderr}"
    );
    assert!(
        begun.elapsed() < Duration::from_secs(8),
        "waited {:?} for a serve that cannot start",
        begun.elapsed()
    );
}

/// An installer that undoes this version removes the executable as soon as `start` has failed, and
/// Windows keeps an executable while any process runs it.
#[tokio::test]
async fn a_refused_start_returns_only_after_the_serve_it_launched_has_ended() {
    let Some(port) = refused_port() else { return };
    let home = tempfile::tempdir().unwrap();
    let exe = home
        .path()
        .join(format!("copy{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(bin(), &exe).unwrap();
    let output = run_copy(&exe, home.path(), &["start"], port).await;
    let log = std::fs::read_to_string(home.path().join("logs").join("serve.log"));
    std::fs::remove_file(&exe).unwrap();
    assert!(!output.status.success());
    assert!(
        log.as_ref()
            .is_ok_and(|log| log.contains(&format!("refused to open port 127.0.0.1:{port}"))),
        "{log:?}"
    );
}

#[tokio::test]
async fn an_agent_reads_the_refused_port_again_while_starts_are_paused() {
    let Some(port) = refused_port() else { return };
    let home = tempfile::tempdir().unwrap();
    let client =
        agent_browser_bridge::mcp::client::ServeClient::new(home.path(), port, bin().as_ref())
            .unwrap();
    for call in ["the failed start", "a call right after it"] {
        client.warm_up().await;
        let error = client.last_error();
        assert!(
            error.contains(&format!("refused to open port 127.0.0.1:{port}")),
            "{call}: {error}"
        );
    }
}

#[tokio::test]
async fn a_detached_serve_leaves_the_refused_port_in_its_log() {
    let Some(port) = refused_port() else { return };
    let home = tempfile::tempdir().unwrap();
    let output = run(home.path(), &["serve"], port).await;
    assert!(!output.status.success());
    let log = std::fs::read_to_string(home.path().join("logs").join("serve.log")).unwrap();
    assert!(
        log.contains(&format!("refused to open port 127.0.0.1:{port}")),
        "{log}"
    );
    assert!(!home.path().join("serve.pid").exists());
}

#[tokio::test]
async fn doctor_tells_a_refused_port_from_a_bridge_that_is_only_stopped() {
    let home = tempfile::tempdir().unwrap();
    let bridge = |output: std::process::Output| {
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        report["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|check| check["id"] == "bridge")
            .unwrap()
            .clone()
    };
    let free = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let stopped = bridge(run(home.path(), &["doctor", "--json"], free).await);
    assert_eq!(stopped["status"], "warning");
    assert!(stopped["reason"].is_null(), "{stopped}");
    let Some(port) = refused_port() else { return };
    let refused = bridge(run(home.path(), &["doctor", "--json"], port).await);
    assert_eq!(refused["status"], "warning");
    assert_eq!(refused["reason"], "port_refused", "{refused}");
}
