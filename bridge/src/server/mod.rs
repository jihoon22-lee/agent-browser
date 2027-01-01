mod abandoned;
pub mod binding;
pub mod confirm;
pub mod conn;
pub mod operation;
pub mod registry;
pub mod router;
pub mod timeline;

use crate::config;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::net::TcpListener;

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

const ACCEPT_RETRY: std::time::Duration = std::time::Duration::from_millis(200);

pub struct ServeOptions {
    pub home: PathBuf,
    pub port: u16,
}
#[derive(Debug)]
pub struct ServeHandle {
    pub port: u16,
    pub shutdown: tokio::sync::oneshot::Sender<()>,
    pub join: tokio::task::JoinHandle<()>,
}

#[derive(Debug, thiserror::Error)]
pub enum ServeError {
    #[error("agent-browser serve is already running on 127.0.0.1:{port}")]
    AlreadyRunning { port: u16 },
    #[error("port 127.0.0.1:{port} is used by another program: {source}")]
    PortInUse { port: u16, source: std::io::Error },
    /// Nothing listens there, yet the port cannot be opened. Windows reserves whole port ranges for
    /// Hyper-V, WSL and containers (error 10013) and may pick new ones at every boot.
    #[error(
        "the system refused to open port 127.0.0.1:{port} ({source}); it may be reserved. Choose another Bridge port with setup.ps1 -Port or under advanced settings in AgentBrowser-Setup.exe"
    )]
    PortRefused { port: u16, source: std::io::Error },
}

impl ServeError {
    /// The refusal behind a failed bind; any other error is handed back.
    fn refused(port: u16, source: std::io::Error) -> Result<Self, std::io::Error> {
        if source.kind() == std::io::ErrorKind::PermissionDenied {
            Ok(Self::PortRefused { port, source })
        } else {
            Err(source)
        }
    }
}

/// Whether the system refuses this port. Ask only when nothing answers there and before launching
/// serve: the check holds a free port for an instant.
pub fn port_refusal(port: u16) -> Option<ServeError> {
    let error = std::net::TcpListener::bind(("127.0.0.1", port)).err()?;
    ServeError::refused(port, error).ok()
}

pub async fn start(opts: ServeOptions) -> anyhow::Result<ServeHandle> {
    start_with(opts, None, conn::DISCONNECT_GRACE).await
}

/// Integration tests: like [`start`], with a shorter wait before a disconnected browser's requests are reclaimed.
#[doc(hidden)]
pub async fn start_with_disconnect_grace(
    opts: ServeOptions,
    grace: std::time::Duration,
) -> anyhow::Result<ServeHandle> {
    start_with(opts, None, grace).await
}

/// Like [`start`], and publishes this process's PID to `pid_file` once it owns the port but
/// before it accepts a client. A serve that loses a startup race therefore never touches the
/// file, and a client that has authenticated always finds the winner's PID there.
pub async fn start_publishing_pid(
    opts: ServeOptions,
    pid_file: &Path,
) -> anyhow::Result<ServeHandle> {
    start_with(opts, Some(pid_file), conn::DISCONNECT_GRACE).await
}

/// Removes `pid_file` only while it still names this process, so a later serve's PID survives.
pub fn remove_own_pid_file(pid_file: &Path) {
    if std::fs::read_to_string(pid_file)
        .is_ok_and(|text| text.trim() == std::process::id().to_string())
    {
        let _ = std::fs::remove_file(pid_file);
    }
}

async fn start_with(
    opts: ServeOptions,
    pid_file: Option<&Path>,
    disconnect_grace: std::time::Duration,
) -> anyhow::Result<ServeHandle> {
    let listener = match TcpListener::bind(("127.0.0.1", opts.port)).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            if crate::mcp::client::probe(opts.port).await {
                return Err(ServeError::AlreadyRunning { port: opts.port }.into());
            }
            return Err(ServeError::PortInUse {
                port: opts.port,
                source: e,
            }
            .into());
        }
        Err(e) => {
            return Err(match ServeError::refused(opts.port, e) {
                Ok(refused) => refused.into(),
                Err(e) => e.into(),
            });
        }
    };
    let port = listener.local_addr()?.port();
    // Persist only a successfully bound port. Read the current configuration here so
    // the token, pairing, and browser selection survive a custom-port start.
    let mut cfg = config::load_or_init_async(&opts.home).await?;
    if cfg.port != port {
        cfg.port = port;
        config::save(&opts.home, &cfg)?;
    }
    if let Some(pid_file) = pid_file
        && let Err(error) = std::fs::write(pid_file, std::process::id().to_string())
    {
        tracing::warn!(%error, "cannot publish serve.pid");
    }
    let mut state = conn::ServerState::new_with_port(opts.home, cfg, port);
    state.disconnect_grace = disconnect_grace;
    let state = Arc::new(state);
    let (sched_tx, sched_rx) = tokio::sync::watch::channel(false);
    crate::automation::scheduler::spawn_scheduler_loop(state.clone(), sched_rx);
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let conn_slots = Arc::new(tokio::sync::Semaphore::new(128));
    let join = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => {
                    let _ = sched_tx.send(true);
                    break;
                }
                accepted = listener.accept() => {
                    let stream = match accepted {
                        Ok((stream, _)) => stream,
                        // Out of handles and similar errors repeat at once: say so and back off instead of spinning.
                        Err(error) => { tracing::warn!(%error, "accept failed"); tokio::time::sleep(ACCEPT_RETRY).await; continue; }
                    };
                    let Ok(permit) = conn_slots.clone().try_acquire_owned() else {
                        tracing::warn!("connection limit reached; rejecting client");
                        drop(stream);
                        continue;
                    };
                    let state = state.clone();
                    tokio::spawn(async move { let _permit = permit; conn::handle(stream, state).await });
                }
            }
        }
    });
    tracing::info!(port, "serve listening");
    Ok(ServeHandle {
        port,
        shutdown: tx,
        join,
    })
}

#[cfg(test)]
mod tests {
    use super::ServeError;
    use std::io::{Error, ErrorKind};
    #[test]
    fn only_a_refusal_is_reported_as_a_refused_port() {
        let refused = ServeError::refused(4317, Error::from(ErrorKind::PermissionDenied)).unwrap();
        assert!(
            refused
                .to_string()
                .contains("refused to open port 127.0.0.1:4317"),
            "{refused}"
        );
        assert!(ServeError::refused(4317, Error::from(ErrorKind::AddrInUse)).is_err());
        // A reserved range is WSAEACCES.
        #[cfg(windows)]
        assert!(ServeError::refused(4317, Error::from_raw_os_error(10013)).is_ok());
    }
}
