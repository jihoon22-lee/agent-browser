use crate::MutexExt;
use crate::rpc::{Envelope, ErrorCode, Retry, RpcError};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tokio::sync::{mpsc::UnboundedSender, oneshot};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandClass {
    Read,
    Write,
}
pub type ConnId = u64;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    pub client_id: String,
    pub connected: bool,
    pub selected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser_name: Option<String>,
}

struct Conn {
    client_id: String,
    browser_name: Option<String>,
    tx: UnboundedSender<String>,
}
struct Pending {
    conn: ConnId,
    class: CommandClass,
    tx: oneshot::Sender<Result<Value, RpcError>>,
}

pub struct Registry {
    inner: Mutex<Inner>,
}
struct Inner {
    next: ConnId,
    conns: HashMap<ConnId, Conn>,
    /// The newest connection each browser has made, kept after it closes.
    newest: HashMap<String, ConnId>,
    selected: Option<String>,
    pending: HashMap<String, Pending>,
}

/// A command already enqueued under the operation gate. Awaiting it owns no gate/registry lock.
pub struct QueuedCommand<'a> {
    registry: &'a Registry,
    id: String,
    conn_tx: UnboundedSender<String>,
    class: CommandClass,
    rx: Option<oneshot::Receiver<Result<Value, RpcError>>>,
    complete: bool,
}

impl QueuedCommand<'_> {
    pub async fn wait(mut self, timeout: Duration) -> Result<Value, RpcError> {
        let Some(rx) = self.rx.take() else {
            return Err(lost_error(
                self.class,
                "The bridge command waiter was already consumed.",
            ));
        };
        let result = match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(lost_error(self.class, "The bridge dropped the request.")),
            Err(_) => {
                self.registry
                    .inner
                    .lock_or_recover()
                    .pending
                    .remove(&self.id);
                let _ = self.conn_tx.send(
                    Envelope::req("browser.cancel", json!({ "requestId": self.id })).to_text(),
                );
                Err(match self.class {
                    CommandClass::Read => RpcError::new(
                        ErrorCode::Timeout,
                        Retry::Safe,
                        "The browser did not answer in time.",
                    ),
                    CommandClass::Write => RpcError::new(
                        ErrorCode::ExecutionUnknown,
                        Retry::Unsafe,
                        "No reply in time; the action may or may not have happened. Take a snapshot to check before retrying.",
                    ),
                })
            }
        };
        self.complete = true;
        result
    }
}

impl Drop for QueuedCommand<'_> {
    fn drop(&mut self) {
        if !self.complete
            && self
                .registry
                .inner
                .lock_or_recover()
                .pending
                .remove(&self.id)
                .is_some()
        {
            let _ = self
                .conn_tx
                .send(Envelope::req("browser.cancel", json!({ "requestId": self.id })).to_text());
        }
    }
}

impl Registry {
    pub fn new(selected: Option<String>) -> Self {
        Self {
            inner: Mutex::new(Inner {
                next: 1,
                conns: HashMap::new(),
                newest: HashMap::new(),
                selected,
                pending: HashMap::new(),
            }),
        }
    }

    pub fn register(&self, client_id: &str, tx: UnboundedSender<String>) -> ConnId {
        self.register_with_info(client_id, tx, None)
    }

    pub fn register_with_info(
        &self,
        client_id: &str,
        tx: UnboundedSender<String>,
        browser_name: Option<String>,
    ) -> ConnId {
        let mut g = self.inner.lock_or_recover();
        let id = g.next;
        g.next += 1;
        g.conns.insert(
            id,
            Conn {
                client_id: client_id.into(),
                browser_name,
                tx,
            },
        );
        g.newest.insert(client_id.into(), id);
        if g.selected.is_none() && g.conns.len() == 1 {
            g.selected = Some(client_id.into());
        }
        id
    }

    pub fn unregister(&self, conn: ConnId) {
        let mut g = self.inner.lock_or_recover();
        g.conns.remove(&conn);
        let lost: Vec<String> = g
            .pending
            .iter()
            .filter(|(_, p)| p.conn == conn)
            .map(|(k, _)| k.clone())
            .collect();
        for id in lost {
            if let Some(p) = g.pending.remove(&id) {
                let _ = p.tx.send(Err(lost_error(
                    p.class,
                    "The browser connection closed before replying.",
                )));
            }
        }
    }

    pub fn use_browser(&self, client_id: &str) {
        self.inner.lock_or_recover().selected = Some(client_id.into());
    }
    pub fn selected_client(&self) -> Option<String> {
        self.inner.lock_or_recover().selected.clone()
    }
    pub fn client_id_of(&self, conn: ConnId) -> Option<String> {
        self.inner
            .lock_or_recover()
            .conns
            .get(&conn)
            .map(|c| c.client_id.clone())
    }

    /// True while the browser has stayed away since `conn` closed: it is not connected and has made no
    /// later connection. A later connection gets its own grace period when it closes.
    pub fn stayed_away_since(&self, client_id: &str, conn: ConnId) -> bool {
        let g = self.inner.lock_or_recover();
        g.newest.get(client_id) == Some(&conn)
            && !g.conns.values().any(|c| c.client_id == client_id)
    }

    pub fn has_client(&self, client_id: &str) -> bool {
        self.inner
            .lock_or_recover()
            .conns
            .values()
            .any(|c| c.client_id == client_id)
    }

    /// Only the selected profile's newest authenticated worker may send tab lifecycle events.
    pub fn selected_connection_client(&self, conn: ConnId) -> Option<String> {
        let g = self.inner.lock_or_recover();
        newest_for(&g, g.selected.as_deref())
            .filter(|(id, _)| *id == conn)
            .map(|(_, c)| c.client_id.clone())
    }

    pub fn snapshot(&self) -> Vec<BrowserInfo> {
        let g = self.inner.lock_or_recover();
        let mut ids: Vec<(ConnId, &str, Option<&str>)> = g
            .conns
            .iter()
            .map(|(k, c)| (*k, c.client_id.as_str(), c.browser_name.as_deref()))
            .collect();
        ids.sort_by_key(|(k, _, _)| *k);
        let mut out: Vec<BrowserInfo> = Vec::new();
        for (_, client_id, browser_name) in ids {
            // A service worker that reconnected before its old socket was reaped shows up once.
            if let Some(existing) = out.iter_mut().find(|b| b.client_id == client_id) {
                if browser_name.is_some() {
                    existing.browser_name = browser_name.map(str::to_string);
                }
                continue;
            }
            out.push(BrowserInfo {
                client_id: client_id.to_string(),
                connected: true,
                selected: g.selected.as_deref() == Some(client_id),
                browser_name: browser_name.map(str::to_string),
            });
        }
        if let Some(sel) = &g.selected
            && !out.iter().any(|b| &b.client_id == sel)
        {
            out.push(BrowserInfo {
                client_id: sel.clone(),
                connected: false,
                selected: true,
                browser_name: None,
            });
        }
        out
    }

    pub fn broadcast(&self, text: &str) {
        for c in self.inner.lock_or_recover().conns.values() {
            let _ = c.tx.send(text.to_string());
        }
    }

    /// Cancellation follows the operation owner, even if another profile is now selected.
    pub fn notify_for(&self, client_id: &str, method: &str, params: Value) -> bool {
        let g = self.inner.lock_or_recover();
        let Some((_, c)) = newest_for(&g, Some(client_id)) else {
            return false;
        };
        c.tx.send(Envelope::req(method, params).to_text()).is_ok()
    }

    pub async fn send_command(
        &self,
        method: &str,
        params: Value,
        class: CommandClass,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        let client = self.selected_client().unwrap_or_default();
        self.queue_command_for(&client, method, params, class)?
            .wait(timeout)
            .await
    }

    /// Queue synchronously so the caller can hold the operation gate until the command is sent.
    /// The chosen connection and timeout cancellation stay bound to the requested owner.
    pub fn queue_command_for(
        &self,
        client_id: &str,
        method: &str,
        params: Value,
        class: CommandClass,
    ) -> Result<QueuedCommand<'_>, RpcError> {
        let req = Envelope::req(method, params);
        let id = req.id().unwrap_or_default().to_string();
        let text = req.to_text();
        let (tx, rx) = oneshot::channel();
        let mut g = self.inner.lock_or_recover();
        let Some((conn, conn_tx)) =
            newest_for(&g, Some(client_id)).map(|(id, c)| (id, c.tx.clone()))
        else {
            return Err(RpcError::new(
                ErrorCode::BrowserDisconnected,
                Retry::Safe,
                "Chrome is not connected to the bridge. Ask the user to open Chrome with the AgentBrowser extension.",
            ));
        };
        g.pending.insert(id.clone(), Pending { conn, class, tx });
        if conn_tx.send(text).is_err() {
            g.pending.remove(&id);
            return Err(RpcError::new(
                ErrorCode::BrowserDisconnected,
                Retry::Safe,
                "The browser connection is closing.",
            ));
        }
        Ok(QueuedCommand {
            registry: self,
            id,
            conn_tx,
            class,
            rx: Some(rx),
            complete: false,
        })
    }

    pub fn handle_response(&self, conn: ConnId, env: Envelope) {
        let Envelope::Res {
            id,
            ok,
            result,
            error,
            ..
        } = env
        else {
            return;
        };
        let mut g = self.inner.lock_or_recover();
        let Some(p) = g.pending.get(&id) else {
            tracing::debug!(%id, "late or unknown response ignored");
            return;
        };
        if p.conn != conn {
            tracing::debug!(%id, "response from a different connection ignored");
            return;
        }
        let Some(p) = g.pending.remove(&id) else {
            return;
        };
        drop(g);
        let r = if ok {
            Ok(result.unwrap_or(Value::Null))
        } else {
            Err(error.unwrap_or_else(|| {
                RpcError::new(ErrorCode::Internal, Retry::Never, "error without details")
            }))
        };
        let _ = p.tx.send(r);
    }

    /// A reply that named this connection's command but could not be read: end the command now
    /// instead of at its timeout. A write may have run, so it is reported like a lost reply.
    pub fn fail_unreadable_response(&self, conn: ConnId, id: &str, reason: &str) {
        let mut g = self.inner.lock_or_recover();
        if g.pending.get(id).is_none_or(|p| p.conn != conn) {
            return;
        }
        let Some(p) = g.pending.remove(id) else {
            return;
        };
        drop(g);
        tracing::warn!(%id, reason, "unreadable browser reply");
        let _ = p.tx.send(Err(match p.class {
            CommandClass::Read => RpcError::new(ErrorCode::Internal, Retry::Safe, "The browser's reply could not be read. Try again, with a smaller maxChars for a read."),
            CommandClass::Write => RpcError::new(ErrorCode::ExecutionUnknown, Retry::Unsafe,
                "The browser's reply could not be read. The action may or may not have happened. Take a snapshot to check before retrying."),
        }));
    }
}

/// The newest connection of the selected client. Never falls back to a different client.
fn newest_for<'a>(g: &'a Inner, client_id: Option<&str>) -> Option<(ConnId, &'a Conn)> {
    let client_id = client_id?;
    g.conns
        .iter()
        .filter(|(_, c)| c.client_id == client_id)
        .max_by_key(|(k, _)| **k)
        .map(|(k, c)| (*k, c))
}

fn lost_error(class: CommandClass, msg: &str) -> RpcError {
    match class {
        CommandClass::Read => RpcError::new(ErrorCode::BrowserDisconnected, Retry::Safe, msg),
        CommandClass::Write => RpcError::new(
            ErrorCode::ExecutionUnknown,
            Retry::Unsafe,
            format!(
                "{msg} The action may or may not have happened. Take a snapshot to check before retrying."
            ),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{Envelope, ErrorCode, parse_envelope};
    use std::time::Duration;

    fn reg() -> Registry {
        Registry::new(None)
    }

    #[test]
    fn a_reconnect_gives_the_browser_a_new_grace_period() {
        let r = reg();
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let first = r.register("cli-1", tx.clone());
        r.unregister(first);
        assert!(r.stayed_away_since("cli-1", first));
        let second = r.register("cli-1", tx.clone());
        assert!(
            !r.stayed_away_since("cli-1", first),
            "the browser is connected again"
        );
        r.unregister(second);
        assert!(
            !r.stayed_away_since("cli-1", first),
            "the timer of the first disconnect must not reap right after a second one"
        );
        assert!(r.stayed_away_since("cli-1", second));
        assert!(
            !r.stayed_away_since("cli-2", second),
            "another browser is not concerned"
        );
    }

    #[tokio::test]
    async fn single_connection_is_auto_selected_and_answers() {
        let r = std::sync::Arc::new(reg());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = r.register("cli-1", tx);
        let r2 = r.clone();
        let task = tokio::spawn(async move {
            r2.send_command(
                "browser.tabs.list",
                json!({}),
                CommandClass::Read,
                Duration::from_secs(2),
            )
            .await
        });
        let Envelope::Req { id, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap() else {
            panic!()
        };
        r.handle_response(conn, Envelope::ok(id, json!({"tabs": []})));
        assert_eq!(task.await.unwrap().unwrap(), json!({"tabs": []}));
    }

    #[tokio::test]
    async fn two_connections_without_selection_are_not_guessed() {
        let r = reg();
        let (a, _ra) = tokio::sync::mpsc::unbounded_channel();
        let (b, _rb) = tokio::sync::mpsc::unbounded_channel();
        r.register("cli-1", a);
        r.register("cli-2", b);
        // cli-1 was auto-selected when it was alone; it stays selected.
        assert_eq!(r.selected_client().as_deref(), Some("cli-1"));
        let r = Registry::new(None);
        let (a, _ra) = tokio::sync::mpsc::unbounded_channel();
        let (b, _rb) = tokio::sync::mpsc::unbounded_channel();
        let ca = r.register("cli-1", a);
        r.register("cli-2", b);
        r.unregister(ca);
        // selected browser disconnected: do not silently move to cli-2
        let err = r
            .send_command(
                "browser.tabs.list",
                json!({}),
                CommandClass::Read,
                Duration::from_millis(200),
            )
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::BrowserDisconnected);
    }

    #[tokio::test]
    async fn write_lost_on_disconnect_is_execution_unknown() {
        let r = std::sync::Arc::new(reg());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = r.register("cli-1", tx);
        let r2 = r.clone();
        let task = tokio::spawn(async move {
            r2.send_command(
                "browser.click",
                json!({}),
                CommandClass::Write,
                Duration::from_secs(2),
            )
            .await
        });
        rx.recv().await.unwrap();
        r.unregister(conn);
        let err = task.await.unwrap().unwrap_err();
        assert_eq!(err.code, ErrorCode::ExecutionUnknown);
    }

    #[tokio::test]
    async fn read_lost_on_disconnect_is_retryable_disconnect() {
        let r = std::sync::Arc::new(reg());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = r.register("cli-1", tx);
        let r2 = r.clone();
        let task = tokio::spawn(async move {
            r2.send_command(
                "browser.snapshot",
                json!({}),
                CommandClass::Read,
                Duration::from_secs(2),
            )
            .await
        });
        rx.recv().await.unwrap();
        r.unregister(conn);
        let err = task.await.unwrap().unwrap_err();
        assert_eq!(err.code, ErrorCode::BrowserDisconnected);
        assert_eq!(err.retry, crate::rpc::Retry::Safe);
    }

    #[tokio::test]
    async fn write_timeout_is_unknown_and_sends_cancel() {
        let r = reg();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        r.register("cli-1", tx);
        let err = r
            .send_command(
                "browser.click",
                json!({}),
                CommandClass::Write,
                Duration::from_millis(100),
            )
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::ExecutionUnknown);
        let _cmd = rx.recv().await.unwrap();
        let cancel = parse_envelope(&rx.recv().await.unwrap()).unwrap();
        assert!(matches!(cancel, Envelope::Req { ref method, .. } if method == "browser.cancel"));
    }

    #[tokio::test]
    async fn timeout_and_operation_cancel_stay_with_the_captured_owner() {
        let registry = reg();
        let (a, mut from_a) = tokio::sync::mpsc::unbounded_channel();
        let (b, mut from_b) = tokio::sync::mpsc::unbounded_channel();
        registry.register("A", a);
        registry.register("B", b);
        let queued = registry
            .queue_command_for("A", "browser.click", json!({}), CommandClass::Write)
            .unwrap();
        registry.use_browser("B");
        assert_eq!(
            queued
                .wait(Duration::from_millis(1))
                .await
                .unwrap_err()
                .code,
            ErrorCode::ExecutionUnknown
        );
        let command = parse_envelope(&from_a.recv().await.unwrap()).unwrap();
        let cancel = parse_envelope(&from_a.recv().await.unwrap()).unwrap();
        assert!(
            matches!(cancel, Envelope::Req { ref method, ref params, .. } if method == "browser.cancel" && params["requestId"] == command.id().unwrap())
        );
        registry.notify_for("A", "browser.cancel", json!({"operationId":"old-A"}));
        assert!(
            matches!(parse_envelope(&from_a.recv().await.unwrap()).unwrap(), Envelope::Req { ref method, .. } if method == "browser.cancel")
        );
        assert!(from_b.try_recv().is_err());
    }

    #[test]
    fn dropping_an_unawaited_command_removes_pending_state_and_cancels_it() {
        let registry = reg();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        registry.register("A", tx);
        let queued = registry
            .queue_command_for("A", "browser.wait", json!({}), CommandClass::Read)
            .unwrap();
        drop(queued);
        assert!(registry.inner.lock().unwrap().pending.is_empty());
        assert!(rx.try_recv().is_ok());
        assert!(
            matches!(parse_envelope(&rx.try_recv().unwrap()).unwrap(), Envelope::Req { ref method, .. } if method == "browser.cancel")
        );
    }

    #[tokio::test]
    async fn a_response_from_a_different_connection_does_not_complete_the_command() {
        let r = reg();
        let (a_tx, mut a_rx) = tokio::sync::mpsc::unbounded_channel();
        let (b_tx, _b_rx) = tokio::sync::mpsc::unbounded_channel();
        let a = r.register("cli-1", a_tx);
        let b = r.register("cli-2", b_tx);
        let queued = r
            .queue_command_for("cli-1", "browser.snapshot", json!({}), CommandClass::Read)
            .unwrap();
        let Envelope::Req { id, .. } = parse_envelope(&a_rx.recv().await.unwrap()).unwrap() else {
            panic!()
        };
        r.handle_response(b, Envelope::ok(id.clone(), json!({"forged": true})));
        assert!(
            r.inner.lock().unwrap().pending.contains_key(&id),
            "a different connection completed the command"
        );
        r.handle_response(a, Envelope::ok(id, json!({"tabs": []})));
        assert_eq!(
            queued.wait(Duration::from_secs(2)).await.unwrap(),
            json!({"tabs": []})
        );
    }

    #[tokio::test]
    async fn late_response_after_timeout_is_ignored() {
        let r = reg();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = r.register("cli-1", tx);
        let _ = r
            .send_command(
                "browser.snapshot",
                json!({}),
                CommandClass::Read,
                Duration::from_millis(50),
            )
            .await;
        let Envelope::Req { id, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap() else {
            panic!()
        };
        // must not panic or resolve anything
        r.handle_response(conn, Envelope::ok(id, json!({})));
    }

    #[tokio::test]
    async fn reconnect_with_same_client_id_keeps_selection_and_routes_to_newest_connection() {
        let r = std::sync::Arc::new(reg());
        let (old_tx, mut old_rx) = tokio::sync::mpsc::unbounded_channel();
        let (new_tx, mut new_rx) = tokio::sync::mpsc::unbounded_channel();
        r.register("cli-1", old_tx);
        let new_conn = r.register("cli-1", new_tx); // service worker restarted before the old socket was reaped
        assert_eq!(r.selected_client().as_deref(), Some("cli-1"));
        assert_eq!(r.snapshot().len(), 1);
        let r2 = r.clone();
        let task = tokio::spawn(async move {
            r2.send_command(
                "browser.snapshot",
                json!({}),
                CommandClass::Read,
                Duration::from_millis(200),
            )
            .await
        });
        let Envelope::Req { id, .. } = parse_envelope(&new_rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        assert!(
            old_rx.try_recv().is_err(),
            "old connection must not receive the command"
        );
        r.handle_response(new_conn, Envelope::ok(id, json!({})));
        assert!(task.await.unwrap().is_ok());
    }
}
