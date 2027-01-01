pub mod auth;
pub mod automation;
pub mod config;
pub mod mcp;
pub mod rpc;
pub mod runtime;
pub mod server;

/// Keep a synchronous transaction intact while the resident Bridge lends its
/// worker to other tasks. The CLI also calls these functions outside a runtime.
/// Dropping an async caller must not leave a child launched without its owner.
pub(crate) fn blocking_io<T>(work: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(work)
    } else {
        work()
    }
}

/// Extension for `std::sync::Mutex` that recovers the inner guard on poison instead of panicking.
/// Prevents cascading panics across unrelated connections and prevents process aborts in `Drop`.
pub(crate) trait MutexExt<T> {
    fn lock_or_recover(&self) -> std::sync::MutexGuard<'_, T>;
}

impl<T> MutexExt<T> for std::sync::Mutex<T> {
    fn lock_or_recover(&self) -> std::sync::MutexGuard<'_, T> {
        self.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Writes every log line to stderr and, when a file is given, to that file as well.
struct Tee {
    file: Option<std::sync::Arc<std::sync::Mutex<BoundedLog>>>,
}

/// A log file that rotates across bounded generations (`serve.log` -> `.1` -> `.2`) while the
/// process runs so long-lived Bridges keep recent diagnostics without unbounded disk growth.
struct BoundedLog {
    file: Option<std::fs::File>,
    path: std::path::PathBuf,
    written: u64,
    limit: u64,
    generations: usize,
}
impl BoundedLog {
    fn open(path: &std::path::Path, limit: u64) -> std::io::Result<Self> {
        Self::open_with_generations(path, limit, 3)
    }
    fn open_with_generations(
        path: &std::path::Path,
        limit: u64,
        generations: usize,
    ) -> std::io::Result<Self> {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        let written = file.metadata()?.len();
        Ok(Self {
            file: Some(file),
            path: path.to_path_buf(),
            written,
            limit,
            generations: generations.max(1),
        })
    }
    fn generation_path(&self, index: usize) -> std::path::PathBuf {
        let mut os = self.path.as_os_str().to_os_string();
        os.push(format!(".{index}"));
        std::path::PathBuf::from(os)
    }
    fn rotate(&mut self) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(mut f) = self.file.take() {
            let _ = f.flush();
        }
        let mut rotated = false;
        if self.generations > 1 {
            let oldest = self.generation_path(self.generations - 1);
            let _ = std::fs::remove_file(&oldest);
            for generation in (1..self.generations - 1).rev() {
                let src = self.generation_path(generation);
                let dst = self.generation_path(generation + 1);
                if src.exists() {
                    let _ = std::fs::rename(&src, &dst);
                }
            }
            if std::fs::rename(&self.path, self.generation_path(1)).is_ok() {
                rotated = true;
            }
        }
        if rotated {
            let file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)?;
            self.file = Some(file);
            self.written = 0;
            return Ok(());
        }
        // Fallback when another process on Windows holds the active log open (preventing rename):
        // empty through a second write handle so logging continues without losing future lines.
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        self.file = Some(file);
        match std::fs::OpenOptions::new()
            .write(true)
            .open(&self.path)
            .and_then(|f| f.set_len(0))
        {
            Ok(()) => {
                if let Some(f) = self.file.as_mut() {
                    f.write_all(b"log truncated\n")?;
                }
                self.written = 14;
                Ok(())
            }
            Err(_) if self.written < self.limit.saturating_mul(2) => Ok(()),
            Err(err) => Err(err),
        }
    }
    fn write_line(&mut self, line: &[u8]) -> std::io::Result<()> {
        use std::io::Write;
        if self.written + line.len() as u64 > self.limit {
            self.rotate()?;
        }
        if self.file.is_none() {
            self.file = Some(
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.path)?,
            );
        }
        if let Some(f) = self.file.as_mut() {
            f.write_all(line)?;
            self.written += line.len() as u64;
        }
        Ok(())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(f) = self.file.as_mut() {
            f.flush()
        } else {
            Ok(())
        }
    }
}

impl std::io::Write for Tee {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let _ = std::io::stderr().write_all(buf);
        if let Some(file) = &self.file {
            let mut guard = file.lock_or_recover();
            let _ = guard.write_line(buf);
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        if let Some(file) = &self.file {
            let mut guard = file.lock_or_recover();
            let _ = guard.flush();
        }
        std::io::stderr().flush()
    }
}

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const MAX_PANIC_LOG_BYTES: u64 = 1024 * 1024;

/// Redacts hex tokens, bearer credentials and secret key=value assignments before persisting crash notes.
pub fn mask_sensitive_log_text(input: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut prev_sensitive_key = false;
    for part in input.split_whitespace() {
        let lower = part.to_ascii_lowercase();
        if prev_sensitive_key {
            tokens.push("[REDACTED]".into());
            prev_sensitive_key = false;
            continue;
        }
        if lower == "bearer" || lower == "basic" {
            tokens.push(part.to_string());
            prev_sensitive_key = true;
            continue;
        }
        if let Some(eq_idx) = part.find('=').or_else(|| part.find(':')) {
            let key = part[..eq_idx].to_ascii_lowercase();
            let is_secret_key = [
                "token",
                "password",
                "passwd",
                "secret",
                "cookie",
                "authorization",
                "api_key",
                "apikey",
                "api-key",
            ]
            .iter()
            .any(|k| key.contains(k));
            if is_secret_key && eq_idx + 1 < part.len() {
                let sep = &part[eq_idx..eq_idx + 1];
                tokens.push(format!("{}{}[REDACTED]", &part[..eq_idx], sep));
                continue;
            }
        }
        let hex_only = part.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if hex_only.len() >= 32 && hex_only.bytes().all(|b| b.is_ascii_hexdigit()) {
            tokens.push("[REDACTED_HEX]".into());
            continue;
        }
        tokens.push(part.to_string());
    }
    tokens.join(" ")
}

/// Appends one masked panic summary line to `<log_dir>/panic.log` (bounded at 1 MiB, 2 generations).
pub fn write_panic_record(log_dir: &std::path::Path, thread: &str, location: &str, message: &str) {
    if std::fs::create_dir_all(log_dir).is_err() {
        return;
    }
    let path = log_dir.join("panic.log");
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let masked = mask_sensitive_log_text(message);
    let line = format!(
        "ts={ts} thread={thread} location={location} message={}\n",
        masked.replace(['\r', '\n'], " ")
    );
    if let Ok(mut log) = BoundedLog::open_with_generations(&path, MAX_PANIC_LOG_BYTES, 2) {
        let _ = log.write_line(line.as_bytes());
        let _ = log.flush();
    }
}

/// Installs a panic hook that writes masked panic summaries to `<log_dir>/panic.log`.
pub fn install_panic_hook(log_dir: std::path::PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".into()
        };
        write_panic_record(&log_dir, &thread, &location, &payload);
        previous(info);
    }));
}

/// `log_file` is used by `serve`, which runs detached with no usable stderr.
/// In `mcp` mode stdout belongs to the MCP transport, so logs never go there.
pub fn init_logging(log_file: Option<std::path::PathBuf>) {
    let file = log_file.and_then(|path| {
        std::fs::create_dir_all(path.parent()?).ok()?;
        Some(std::sync::Arc::new(std::sync::Mutex::new(
            BoundedLog::open(&path, MAX_LOG_BYTES).ok()?,
        )))
    });
    tracing_subscriber::fmt()
        .with_writer(move || Tee { file: file.clone() })
        .with_ansi(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("AGENT_BROWSER_LOG")
                .unwrap_or_else(|_| "info".into()),
        )
        .init();
}

async fn wait_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async { if let Some(s) = term.as_mut() { let _ = s.recv().await; } else { std::future::pending::<()>().await; } } => {}
        }
    }
    #[cfg(windows)]
    {
        use tokio::signal::windows::{ctrl_break, ctrl_close};
        let mut brk = ctrl_break().ok();
        let mut cls = ctrl_close().ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async { if let Some(s) = brk.as_mut() { let _ = s.recv().await; } else { std::future::pending::<()>().await; } } => {}
            _ = async { if let Some(s) = cls.as_mut() { let _ = s.recv().await; } else { std::future::pending::<()>().await; } } => {}
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

fn resolve_port(explicit: Option<u16>, cfg: &config::Config) -> u16 {
    explicit.unwrap_or_else(|| bridge_port(cfg))
}

pub fn run_serve(port: Option<u16>) -> anyhow::Result<()> {
    let home = config::home_dir()?;
    let cfg = config::load_or_init(&home)?;
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async move {
        // Lets `start`, the installer, and tests find the detached process; removed again on a graceful exit.
        let pid_file = home.join("serve.pid");
        let handle = server::start_publishing_pid(
            server::ServeOptions {
                home: home.clone(),
                port: resolve_port(port, &cfg),
            },
            &pid_file,
        )
        .await
        .inspect_err(|error| {
            // Detached, this process has no stderr anyone sees. Losing to a running Bridge is normal.
            if !matches!(
                error.downcast_ref(),
                Some(server::ServeError::AlreadyRunning { .. })
            ) {
                tracing::error!("serve did not start: {error}");
            }
        })?;
        wait_shutdown_signal().await;
        // Removed while this process still holds the port, so no successor's PID can be in it yet.
        server::remove_own_pid_file(&pid_file);
        let _ = handle.shutdown.send(());
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), handle.join).await;
        Ok(())
    })
}
pub fn run_mcp() -> anyhow::Result<()> {
    let home = config::home_dir()?;
    let cfg = config::load_or_init(&home)?;
    let port = bridge_port(&cfg);
    let exe = std::env::current_exe()?;
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async move {
        use rmcp::ServiceExt;
        // The MCP handshake is answered at once: OpenCode marks a server failed when `initialize` is slow,
        // and reaching serve (or starting it) can take longer than that. A call made meanwhile waits for the link.
        let client = std::sync::Arc::new(mcp::client::ServeClient::from_token(
            &home, port, &exe, cfg.token,
        ));
        let link = client.clone();
        // Until the selected browser says otherwise, tools behind settings are left out.
        let (hidden, view) = tokio::sync::watch::channel(mcp::tools::default_hidden());
        let code_mode = mcp::code_mode_from_env();
        let mut init_view = view.clone();
        tokio::spawn(async move {
            link.warm_up().await;
            link.watch_tools(hidden).await
        });
        if code_mode {
            let _ =
                tokio::time::timeout(std::time::Duration::from_millis(250), init_view.changed())
                    .await;
        }
        let server = mcp::BridgeMcp {
            client,
            tools: mcp::ToolView::new(view),
            code_mode,
        }
        .serve(rmcp::transport::stdio())
        .await?;
        server.waiting().await?;
        Ok(())
    })
}
fn bridge_port(cfg: &config::Config) -> u16 {
    std::env::var("AGENT_BROWSER_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(cfg.port)
}

pub fn run_pair(open: bool, extension_id: Option<String>, seconds: u64) -> anyhow::Result<()> {
    let home = config::home_dir()?;
    let cfg = config::load_or_init(&home)?;
    if open {
        let extension_id = extension_id
            .ok_or_else(|| anyhow::anyhow!("--extension-id is required with --open"))?;
        let result = tokio::runtime::Runtime::new()?.block_on(mcp::client::admin_request(
            &home,
            bridge_port(&cfg),
            "pairing.open",
            serde_json::json!({ "extensionId": extension_id, "seconds": seconds }),
        ))?;
        println!("{}", serde_json::to_string(&result)?);
        return Ok(());
    }
    // The token is printed only on explicit request so the user can paste it into the extension options page.
    println!("{}", cfg.token);
    eprintln!("config: {}", home.join("config.json").display());
    Ok(())
}

pub fn run_status() -> anyhow::Result<()> {
    let home = config::home_dir()?;
    let cfg = config::load_or_init(&home)?;
    let result = tokio::runtime::Runtime::new()?.block_on(mcp::client::admin_request(
        &home,
        bridge_port(&cfg),
        "status.get",
        serde_json::json!({}),
    ))?;
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}

pub fn run_start(port: Option<u16>) -> anyhow::Result<()> {
    let home = config::home_dir()?;
    let cfg = config::load_or_init(&home)?;
    let port = resolve_port(port, &cfg);
    let exe = std::env::current_exe()?;
    tokio::runtime::Runtime::new()?.block_on(async {
        let client = mcp::client::ServeClient::connect_or_start(&home, port, &exe).await?;
        anyhow::ensure!(
            client.connected().await,
            "Cannot start or authenticate the resident Bridge: {}",
            client.last_error()
        );
        let pid = std::fs::read_to_string(home.join("serve.pid"))
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok());
        println!(
            "{}",
            serde_json::json!({"running":true,"port":port,"pid":pid,"home":home})
        );
        Ok(())
    })
}

#[cfg(test)]
mod log_tests {
    use super::{BoundedLog, mask_sensitive_log_text, write_panic_record};
    #[test]
    fn rotates_across_three_generations_within_cap() {
        let directory = std::env::temp_dir().join(format!(
            "ab-log-rot-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("serve.log");
        let line = format!("{}\n", "x".repeat(199));
        let mut log = BoundedLog::open(&path, 1024).unwrap();
        for _ in 0..24 {
            log.write_line(line.as_bytes()).unwrap();
        }
        log.flush().unwrap();
        let gen1 = directory.join("serve.log.1");
        let gen2 = directory.join("serve.log.2");
        let gen3 = directory.join("serve.log.3");
        assert!(path.exists() && gen1.exists() && gen2.exists());
        assert!(!gen3.exists(), "must never exceed 3 generations");
        let total: u64 = [&path, &gen1, &gen2]
            .iter()
            .map(|p| std::fs::metadata(p).unwrap().len())
            .sum();
        assert!(total <= 3 * 1024, "total bytes {total} exceeded 3x limit");
        for file in [&path, &gen1, &gen2] {
            let text = std::fs::read_to_string(file).unwrap();
            assert!(
                text.lines().all(|kept| kept.len() == 199),
                "a line was cut in {}",
                file.display()
            );
        }
        // An existing file already over the limit rotates cleanly on the next line.
        drop(log);
        std::fs::write(&path, "y".repeat(4096)).unwrap();
        let mut log = BoundedLog::open(&path, 1024).unwrap();
        log.write_line(line.as_bytes()).unwrap();
        assert!(std::fs::metadata(&path).unwrap().len() < 1024);
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn panic_record_masks_tokens_and_secrets() {
        let directory = std::env::temp_dir().join(format!(
            "ab-panic-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let raw = format!(
            "boom token={token} Authorization: Bearer mySecretJwt123 password=topsecret {token}"
        );
        let masked = mask_sensitive_log_text(&raw);
        assert!(!masked.contains(token));
        assert!(!masked.contains("mySecretJwt123"));
        assert!(!masked.contains("topsecret"));
        write_panic_record(&directory, "worker", "src/lib.rs:10:1", &raw);
        let text = std::fs::read_to_string(directory.join("panic.log")).unwrap();
        assert!(text.contains("thread=worker"));
        assert!(text.contains("src/lib.rs:10:1"));
        assert!(!text.contains(token));
        assert!(!text.contains("topsecret"));
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn lock_or_recover_recovers_after_mutex_poisoning() {
        use super::MutexExt;
        let m = std::sync::Arc::new(std::sync::Mutex::new(1u32));
        let m2 = std::sync::Arc::clone(&m);
        let _ = std::thread::spawn(move || {
            let mut g = m2.lock().unwrap();
            *g = 42;
            panic!("intentional poison");
        })
        .join();
        assert!(m.is_poisoned());
        assert_eq!(*m.lock_or_recover(), 42);
    }
}
