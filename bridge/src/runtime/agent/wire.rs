//! One stdio transport per Pi conversation or OMP profile. Only replies carry a call ID.
//! Neither child stderr nor unfiltered protocol frames belong in Bridge diagnostics.
use super::super::{native_command, process, profile::Kind, wsl_args, wsl_profile_script};
use super::{Agent, Harness, Profile, RpcError, failure, invalid};
use crate::MutexExt;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, oneshot, watch},
};

const FRAME: u64 = 24 * 1024 * 1024;
pub(super) struct Wire {
    pub id: String,
    pi: bool,
    out: mpsc::Sender<Vec<u8>>,
    next: AtomicU64,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    alive: AtomicBool,
    stop: watch::Sender<bool>,
    exited: watch::Sender<bool>,
}

fn command(profile: &Profile, args: Vec<String>, mcp: Option<&Value>) -> Result<Command, RpcError> {
    let mut env = profile.env.clone().unwrap_or_default();
    if let Some(config) = mcp {
        env.insert("AGENT_BROWSER_MCP".into(), config.to_string());
    }
    let exe = profile
        .executable
        .as_deref()
        .ok_or_else(|| invalid("Missing harness executable"))?;
    let mut cmd;
    if profile.kind == Kind::Wsl {
        let mut launch = wsl_args(profile);
        launch.extend([
            "--exec".into(),
            "/bin/sh".into(),
            "-c".into(),
            wsl_profile_script(r#"cd -- "$1" || exit 1; shift; exec "$@""#, &mut env),
            "agent-browser".into(),
            profile.directory.clone(),
            exe.into(),
        ]);
        cmd = Command::new(process::wsl_executable());
        cmd.args(launch).args(args);
    } else {
        // .cmd arguments here can include generated file paths. Reject shell syntax
        // before passing the already quoted command line through cmd /d /v:off.
        let batch = super::super::is_batch_launcher(exe);
        if batch
            && args
                .iter()
                .any(|a| a.contains(['%', '!', '&', '|', '<', '>', '^', '"', '\n', '\r']))
        {
            return Err(invalid(
                "Select the .exe instead of a batch launcher for this data path",
            ));
        }
        let (prog, args) = native_command(exe, args);
        cmd = Command::new(prog);
        #[cfg(windows)]
        if batch {
            use std::os::windows::process::CommandExt;
            cmd.as_std_mut().args(&args[..4]).raw_arg(&args[4]);
        } else {
            cmd.args(args);
        }
        #[cfg(not(windows))]
        cmd.args(args);
        cmd.current_dir(&profile.directory);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.envs(env)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Ok(cmd)
}

impl Wire {
    pub fn spawn(
        owner: &Arc<Agent>,
        id: String,
        args: Vec<String>,
        config: Option<&Value>,
    ) -> Result<Arc<Self>, RpcError> {
        let mut child = command(&owner.profile, args, config)?
            .spawn()
            .map_err(|_| failure("Could not start the configured harness"))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| failure("Missing harness input"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| failure("Missing harness output"))?;
        let (out, mut lines) = mpsc::channel::<Vec<u8>>(32);
        let (stop, mut stopping) = watch::channel(false);
        let (exited, _) = watch::channel(false);
        let wire = Arc::new(Self {
            id,
            pi: owner.profile.harness == Harness::Pi,
            out,
            next: 1.into(),
            pending: Default::default(),
            alive: true.into(),
            stop,
            exited,
        });
        let weak = Arc::downgrade(&wire);
        let profile = Arc::downgrade(owner);
        tokio::spawn(async move {
            let writer = async {
                while let Some(line) = lines.recv().await {
                    if stdin.write_all(&line).await.is_err() {
                        break;
                    }
                }
            };
            tokio::select! {
                _=Self::read(weak.clone(),profile.clone(),stdout)=>{},
                _=writer=>{},
                _=stopping.changed()=>{},
                _=child.wait()=>{},
            }
            drop(stdin);
            if let Some(w) = weak.upgrade() {
                w.alive.store(false, Ordering::Release);
                w.pending.lock_or_recover().clear();
                if let Some(agent) = profile.upgrade() {
                    agent.disconnected(&w);
                }
            }
            // EOF lets both harnesses close their own stdio MCP children. Never
            // look up or terminate another process by image name or stale PID.
            if tokio::time::timeout(Duration::from_secs(5), child.wait())
                .await
                .is_err()
            {
                let _ = child.kill().await;
            }
            if let Some(w) = weak.upgrade() {
                w.exited.send_replace(true);
            }
        });
        Ok(wire)
    }

    async fn read(wire: Weak<Self>, owner: Weak<Agent>, stdout: tokio::process::ChildStdout) {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut data = Vec::new();
            if !matches!((&mut reader).take(FRAME+1).read_until(b'\n',&mut data).await,Ok(n) if n>0 && n as u64<=FRAME)
            {
                break;
            }
            if data.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let Ok(msg) = serde_json::from_slice::<Value>(&data) else {
                break;
            };
            let Some(w) = wire.upgrade() else {
                break;
            };
            if (msg["type"] == "response"
                || msg.get("method").is_none() && msg.get("jsonrpc").is_some())
                && let Some(id) = msg["id"].as_str()
            {
                if let Some(reply) = w.pending.lock_or_recover().remove(id) {
                    let _ = reply.send(msg);
                }
                continue;
            }
            let Some(agent) = owner.upgrade() else {
                break;
            };
            agent.event(&w, msg);
        }
    }
    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }
    pub fn stop(&self) {
        self.alive.store(false, Ordering::Release);
        self.stop.send_replace(true);
    }
    pub async fn close(&self) {
        self.stop();
        let _ = tokio::time::timeout(
            Duration::from_secs(7),
            self.exited.subscribe().wait_for(|v| *v),
        )
        .await;
    }
    pub fn write(&self, record: Value) -> Result<(), RpcError> {
        let mut line =
            serde_json::to_vec(&record).map_err(|_| invalid("Invalid harness request"))?;
        if line.len() as u64 >= FRAME {
            return Err(invalid("Harness request too large"));
        }
        line.push(b'\n');
        if !self.alive() {
            return Err(failure("The harness stopped"));
        }
        self.out
            .try_send(line)
            .map_err(|_| failure("The harness is unavailable or busy"))
    }
    pub fn notify(&self, method: &str, mut params: Value) -> Result<(), RpcError> {
        if self.pi {
            params["type"] = json!(method);
            self.write(params)
        } else {
            self.write(json!({"jsonrpc":"2.0","method":method,"params":params}))
        }
    }
    // Enqueue synchronously while the caller holds the session lock. A Stop
    // that sees the run must be ordered *after* the prompt on this same pipe.
    pub fn begin(self: &Arc<Self>, method: &str, mut params: Value) -> Result<Pending, RpcError> {
        let id = self.next.fetch_add(1, Ordering::Relaxed).to_string();
        let msg = if self.pi {
            params["type"] = json!(method);
            params["id"] = json!(id);
            params
        } else {
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        };
        let (tx, rx) = oneshot::channel();
        self.pending.lock_or_recover().insert(id.clone(), tx);
        let pending = Pending {
            wire: self.clone(),
            id,
            rx,
        };
        self.write(msg)?;
        Ok(pending)
    }
    pub async fn request(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, RpcError> {
        self.begin(method, params)?
            .wait(Duration::from_secs(40))
            .await
    }
}

pub(super) struct Pending {
    wire: Arc<Wire>,
    id: String,
    rx: oneshot::Receiver<Value>,
}
impl Pending {
    pub async fn wait(mut self, timeout: Duration) -> Result<Value, RpcError> {
        let mut response = tokio::time::timeout(timeout, &mut self.rx)
            .await
            .map_err(|_| failure("Harness reply timed out"))?
            .map_err(|_| failure("The harness stopped before answering"))?;
        if self.wire.pi && response["success"] == true {
            Ok(response["data"].take())
        } else if !self.wire.pi && response.get("result").is_some() {
            Ok(response["result"].take())
        } else {
            Err(failure(
                "The harness rejected the request. Check the model, session and local settings.",
            ))
        }
    }
}

// Also remove the waiter if the parent request is cancelled before a reply.
impl Drop for Pending {
    fn drop(&mut self) {
        self.wire.pending.lock_or_recover().remove(&self.id);
    }
}
