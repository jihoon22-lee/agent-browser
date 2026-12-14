//! Operations started outside a panel request have no request to end them (handoff §11).
//! They end when the MCP link that used them is gone, or when the session that made them
//! is idle and something else needs the browser.
use super::conn::{ServerState, abort_created_operation};
use std::{sync::Arc, time::Duration};

/// How long a closed MCP link may stay away before the operations it left are ended.
/// A proxy loses its link only when it exits or the Bridge restarts.
const LINK_GRACE: Duration = Duration::from_secs(10);
/// The most a caller waits for the runtime to say which sessions are idle.
const IDLE_CHECK: Duration = Duration::from_secs(3);

/// An MCP connection closed: the operations it was the last to use end after the grace,
/// unless another connection or a panel request has taken them up meanwhile.
pub fn link_closed(state: &Arc<ServerState>, connection: &str) {
    let left: Vec<String> = state
        .ops
        .outside_requests()
        .into_iter()
        .filter(|op| op.caller_connection.as_deref() == Some(connection))
        .map(|op| op.id)
        .collect();
    if left.is_empty() {
        return;
    }
    let (state, connection) = (state.clone(), connection.to_string());
    let grace = state.disconnect_grace.min(LINK_GRACE);
    tokio::spawn(async move {
        tokio::time::sleep(grace).await;
        for operation in left {
            if state.ops.left_by(&operation, &connection) {
                tracing::info!(%operation, "ended an operation whose MCP link closed");
                abort_created_operation(&state, &operation);
            }
        }
    });
}

pub fn has_idle_candidates(state: &ServerState, caller: Option<&str>) -> bool {
    state.ops.outside_requests().into_iter().any(|op| {
        op.runtime.is_some()
            && op
                .session
                .as_deref()
                .is_some_and(|session| Some(session) != caller)
    })
}

/// Ends the operations outside requests whose session, and every session above it, is idle
/// on its runtime. Operations of `caller`, of v1 and of clients that name no session are kept:
/// only their link ends them.
pub async fn release_idle(state: &ServerState, caller: Option<&str>) {
    let candidates: Vec<(String, String, String)> = state
        .ops
        .outside_requests()
        .into_iter()
        .filter_map(|op| Some((op.id, op.session?, op.runtime?)))
        .filter(|(_, session, _)| Some(session.as_str()) != caller)
        .collect();
    if candidates.is_empty() {
        return;
    }
    let check = async {
        for (operation, session, runtime) in candidates {
            let Ok((profile, busy)) = state.runtime.active_sessions(&runtime).await else {
                continue;
            };
            // A finished sub-session under a working conversation is not idle.
            let Ok(mut family) = state
                .session_parents
                .ancestors(state, &profile, &session)
                .await
            else {
                continue;
            };
            family.push(session.clone());
            if family.iter().any(|id| busy.contains(id)) {
                continue;
            }
            // It may have ended, or joined a request, while the runtime was asked.
            if state.ops.held_by_session(&operation, &session) {
                tracing::info!(%operation, "ended an operation whose session is idle");
                abort_created_operation(state, &operation);
            }
        }
    };
    if tokio::time::timeout(IDLE_CHECK, check).await.is_err() {
        tracing::debug!("idle sessions were not confirmed in time");
    }
}
