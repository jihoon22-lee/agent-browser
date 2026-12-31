use crate::MutexExt;
use crate::rpc::{ErrorCode, Retry, RpcError};
use serde_json::json;
use std::collections::HashSet;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OpState {
    Active,
    Aborted,
    Released,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: String,
    pub generation: u64,
    pub tabs: Vec<i64>,
    pub opened_tabs: Vec<i64>,
    pub current_tab: i64,
    pub client_id: String,
    pub state: OpState,
    pub current_tab_closed: bool,
    pub needs_observation: bool,
    /// The user holds the browser: tool calls wait until resume (handoff §16).
    pub paused: bool,
    /// needs_observation was set by a hand-back, not by a tab restore (only the message differs).
    #[serde(skip)]
    pub handed_back: bool,
    #[serde(skip)]
    pub target_epoch: u64,
    #[serde(skip)]
    pub input_connection: Option<String>,
    /// The MCP connection that last called this operation. An operation outside the panel
    /// ends when that link is gone and nothing else has used it since (handoff §11).
    #[serde(skip)]
    pub caller_connection: Option<String>,
    /// The OpenCode session that made this operation and the runtime launch it runs in,
    /// when the MCP client reported them (OpenCode v2 names the session on every call). The session
    /// is published as `sessionId`: a conversation whose browser calls run inside a script (Code
    /// Mode) shows the panel no attach result to learn its operation from.
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(skip)]
    pub runtime: Option<String>,
    /// The panel request this operation works for; None for a call outside the panel.
    #[serde(skip)]
    pub request: Option<String>,
    /// Tabs this operation may adopt children from: it attached, opened or visited them.
    #[serde(skip)]
    owned_tabs: HashSet<i64>,
    /// Tabs that closed while this operation ran; they never join it later.
    #[serde(skip)]
    closed_tabs: HashSet<i64>,
    /// Explicitly visited targets, ordered for deterministic return after close.
    #[serde(skip)]
    recent_tabs: Vec<i64>,
    /// When the last single page action (click, fill, select) of this operation finished.
    #[serde(skip)]
    last_action: Option<std::time::Instant>,
    /// Names the caller gave this operation instead of its id; each is the caller's own.
    #[serde(skip)]
    aliases: Vec<Alias>,
}

/// A model often keeps the operationId it made up at attach rather than the one returned.
#[derive(Debug, Clone)]
struct Alias {
    name: String,
    session: Option<String>,
    connection: Option<String>,
}

impl Alias {
    /// The same conversation: its session when both name one (v2), else its MCP connection.
    fn of(&self, name: &str, session: Option<&str>, connection: Option<&str>) -> bool {
        self.name == name
            && match (self.session.as_deref(), session) {
                (Some(own), Some(calling)) => own == calling,
                _ => connection.is_some() && self.connection.as_deref() == connection,
            }
    }
}

const MAX_ALIASES: usize = 4;
const MAX_ALIAS_CHARS: usize = 64;

#[derive(Debug)]
pub struct AbortedOperation {
    pub id: String,
    pub generation: u64,
    pub client_id: String,
}

pub struct OperationGate {
    inner: Mutex<GateInner>,
    /// Wakes calls waiting on a handoff when it is resumed or the operation ends.
    resumed: tokio::sync::Notify,
}

impl Default for OperationGate {
    fn default() -> Self {
        Self::with_limit(1)
    }
}

/// Sessions remembered as having made an operation.
const STARTED_SESSIONS: usize = 512;

struct GateInner {
    generation: u64,
    /// Running operations, oldest first; at most `limit`.
    ops: Vec<Operation>,
    finished: Vec<(String, OpState)>, // last 50 ended operations, to answer CANCELLED vs OPERATION_INVALID
    /// Names of the last ended operations, so a name answers how its operation ended and never starts another.
    finished_aliases: std::collections::VecDeque<(Alias, String)>,
    /// Open panel requests, oldest first; at most `limit`.
    requests: Vec<RequestTarget>,
    /// The last 50 requests ended by their extension or by the user's Stop: they are never begun again.
    /// A request reclaimed after its browser stayed away is not listed; the reconnected extension restores it.
    ended_requests: std::collections::VecDeque<String>,
    stopped_clients: std::collections::HashMap<String, std::time::Instant>,
    /// The last sessions that made an operation, running or ended. A session's first page call may
    /// attach for itself; one listed here already had its operation, and its end is not undone.
    started_sessions: std::collections::VecDeque<String>,
    limit: usize,
}

/// Which runtime session owns a panel request, as reported by the panel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestScope {
    pub profile: String,
    pub session: String,
    pub directory: String,
}

/// The open scoped panel request and its current operation, if any.
#[derive(Clone, Debug)]
pub struct BoundRequest {
    pub id: String,
    pub client: String,
    pub tab: Option<i64>,
    pub scope: RequestScope,
    pub operation: Option<String>,
}

#[derive(Clone)]
struct RequestTarget {
    id: String,
    client: String,
    tab: Option<i64>,
    scope: Option<RequestScope>,
    /// The panel lets this request run beside other conversations' requests.
    concurrent: bool,
    /// The sole Pi/OMP prompt was admitted. A retried begin must not reset it.
    harness: bool,
    /// Another request ran beside this one: its id-less calls are no longer bound by guesswork.
    overlapped: bool,
}

impl GateInner {
    fn op(&self, id: &str) -> Option<&Operation> {
        self.ops.iter().find(|op| op.id == id)
    }
    fn op_mut(&mut self, id: &str) -> Option<&mut Operation> {
        self.ops.iter_mut().find(|op| op.id == id)
    }
    fn request(&self, id: &str) -> Option<&RequestTarget> {
        self.requests.iter().find(|r| r.id == id)
    }
    fn request_ended(&mut self, id: &str) {
        self.ended_requests.push_back(id.into());
        if self.ended_requests.len() > 50 {
            self.ended_requests.pop_front();
        }
    }
    /// Another running operation already works in this tab: one tab, one operation.
    fn held_elsewhere(&self, id: Option<&str>, tab: i64) -> Option<&Operation> {
        self.ops
            .iter()
            .find(|op| Some(op.id.as_str()) != id && op.tabs.contains(&tab))
    }
    fn request_op(&self, request: &RequestTarget) -> Option<&Operation> {
        self.ops.iter().find(|op| {
            op.request.as_deref() == Some(request.id.as_str()) && op.client_id == request.client
        })
    }
}

impl OperationGate {
    /// `limit` is how many operations, and how many panel requests, may run at once.
    pub fn with_limit(limit: usize) -> Self {
        let inner = GateInner {
            generation: 0,
            ops: vec![],
            finished: vec![],
            finished_aliases: Default::default(),
            requests: vec![],
            ended_requests: Default::default(),
            stopped_clients: Default::default(),
            started_sessions: Default::default(),
            limit: limit.max(1),
        };
        Self {
            inner: Mutex::new(inner),
            resumed: tokio::sync::Notify::new(),
        }
    }

    pub fn pin_input_connection(&self, id: &str, connection: &str) {
        let mut g = self.inner.lock_or_recover();
        if let Some(op) = g.op_mut(id)
            && op.input_connection.is_none()
        {
            op.input_connection = Some(connection.into());
        }
    }
    pub fn input_connection_matches(&self, id: &str, connection: Option<&str>) -> bool {
        let g = self.inner.lock_or_recover();
        g.op(id)
            .is_some_and(|op| connection.is_some() && op.input_connection.as_deref() == connection)
    }

    pub fn attach(&self, tab_id: i64, client_id: &str) -> Result<Operation, RpcError> {
        self.attach_request(tab_id, client_id, None)
    }

    #[cfg(test)]
    pub(crate) fn begin_request(
        &self,
        id: &str,
        client: &str,
        tab: Option<i64>,
    ) -> Result<(), RpcError> {
        self.begin_scoped_request(id, client, tab, None)
    }

    pub fn begin_scoped_request(
        &self,
        id: &str,
        client: &str,
        tab: Option<i64>,
        scope: Option<RequestScope>,
    ) -> Result<(), RpcError> {
        self.begin_request_with(id, client, tab, scope, false)
    }

    /// `concurrent` requests may run beside each other, up to the gate's limit; any other request runs alone.
    pub fn begin_request_with(
        &self,
        id: &str,
        client: &str,
        tab: Option<i64>,
        scope: Option<RequestScope>,
        concurrent: bool,
    ) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        if let Some(r) = g.request(id) {
            if r.client == client && r.scope == scope {
                return Ok(());
            }
            return Err(RpcError::new(
                ErrorCode::BrowserBusy,
                Retry::Never,
                "Another user request owns the browser. Wait for it to finish or stop it.",
            ));
        }
        if g.ended_requests.iter().any(|ended| ended == id) {
            return Err(RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "This requestId belongs to a request that already ended. A new panel request provides a new requestId.",
            ));
        }
        Self::room(&g, concurrent)?;
        let overlapped = !g.requests.is_empty();
        for other in &mut g.requests {
            other.overlapped = true;
        }
        g.requests.push(RequestTarget {
            id: id.into(),
            client: client.into(),
            tab,
            scope,
            concurrent,
            harness: false,
            overlapped,
        });
        Ok(())
    }

    /// Whether another panel request may run now, beside those that already do.
    fn room(g: &GateInner, concurrent: bool) -> Result<(), RpcError> {
        let busy =
            |message: &str| Err(RpcError::new(ErrorCode::BrowserBusy, Retry::Never, message));
        let beside = concurrent && g.requests.iter().all(|r| r.concurrent);
        if beside && g.requests.len() >= g.limit {
            return busy(&format!(
                "{} browser requests are already running. Wait for one to finish or stop it.",
                g.limit
            ));
        }
        if !g.requests.is_empty() && !beside || g.requests.len() >= g.limit {
            return busy(
                "Another user request owns the browser. Wait for it to finish or stop it.",
            );
        }
        // An operation outside the panel holds the browser until it ends.
        if g.ops.iter().any(|op| op.request.is_none()) || g.ops.len() >= g.limit {
            return busy(
                "Finish or stop the previous browser operation before starting a new request.",
            );
        }
        Ok(())
    }

    /// Whether a conversation that runs beside others could begin a request now.
    pub(crate) fn has_room(&self) -> bool {
        Self::room(&self.inner.lock_or_recover(), true).is_ok()
    }

    /// Nothing runs in the browser, and no panel request is open.
    pub(crate) fn idle(&self) -> bool {
        let g = self.inner.lock_or_recover();
        g.ops.is_empty() && g.requests.is_empty()
    }

    /// The panel request that owns this active operation, if any: only its attachments may be uploaded.
    pub fn panel_request_of(&self, op_id: &str) -> Option<String> {
        let g = self.inner.lock_or_recover();
        let op = g.op(op_id).filter(|o| o.state == OpState::Active)?;
        let r = g.request(op.request.as_deref()?)?;
        (r.client == op.client_id).then(|| r.id.clone())
    }

    /// The open panel request and its current operation, when the panel said which
    /// runtime session owns it. Binding still needs the caller-side guard in `binding`.
    pub fn bound_request(&self) -> Option<BoundRequest> {
        self.bound_request_for(None)
    }

    /// With `session` (reported by a runtime the Bridge launched), the request of that session.
    /// Without it, only a lone request that never ran beside another: no guessing between conversations.
    pub fn bound_request_for(&self, session: Option<&str>) -> Option<BoundRequest> {
        let g = self.inner.lock_or_recover();
        let r = match session {
            Some(session) => g.requests.iter().find(|r| {
                r.scope
                    .as_ref()
                    .is_some_and(|scope| scope.session == session)
            })?,
            None => {
                let [r] = g.requests.as_slice() else {
                    return None;
                };
                if r.overlapped {
                    return None;
                }
                r
            }
        };
        Self::binding_of(&g, r)
    }

    /// The open scoped request with this id, as it is now: a binding is checked again after any wait.
    pub fn request_binding(&self, id: &str) -> Option<BoundRequest> {
        let g = self.inner.lock_or_recover();
        g.request(id).and_then(|r| Self::binding_of(&g, r))
    }

    /// Atomically consume the right to submit a single stdio prompt. It lasts
    /// until request.end even if the model finishes before Chrome gets the ack.
    pub(crate) fn claim_harness(&self, bound: &BoundRequest) -> bool {
        let mut gate = self.inner.lock_or_recover();
        let Some(target) = gate
            .requests
            .iter_mut()
            .find(|target| target.id == bound.id)
        else {
            return false;
        };
        if target.harness
            || target.client != bound.client
            || target.scope.as_ref() != Some(&bound.scope)
        {
            return false;
        }
        target.harness = true;
        true
    }

    /// Explicit IDs and resolved aliases follow the same ownership rules as
    /// implicit ones. Only serve sets turn, from the calling worker's launch.
    pub(crate) fn allows_turn(
        &self,
        turn: Option<&str>,
        request: Option<&str>,
        operation: Option<&str>,
    ) -> bool {
        let gate = self.inner.lock_or_recover();
        if let Some(id) = turn {
            if !gate.request(id).is_some_and(|r| r.harness) || request.is_some_and(|r| r != id) {
                return false;
            }
            return operation
                .and_then(|op| gate.op(op))
                .is_none_or(|op| op.request.as_deref() == Some(id));
        }
        let foreign = |id: &str| gate.request(id).is_some_and(|r| r.harness);
        !request.is_some_and(foreign)
            && !operation
                .and_then(|id| gate.op(id))
                .and_then(|op| op.request.as_deref())
                .is_some_and(foreign)
    }

    /// Every open panel request whose runtime session the panel named.
    pub fn scoped_requests(&self) -> Vec<BoundRequest> {
        let g = self.inner.lock_or_recover();
        g.requests
            .iter()
            .filter_map(|r| Self::binding_of(&g, r))
            .collect()
    }

    fn binding_of(g: &GateInner, r: &RequestTarget) -> Option<BoundRequest> {
        let scope = r.scope.clone()?;
        let operation = g
            .request_op(r)
            .filter(|o| o.state == OpState::Active)
            .map(|o| o.id.clone());
        Some(BoundRequest {
            id: r.id.clone(),
            client: r.client.clone(),
            tab: r.tab,
            scope,
            operation,
        })
    }

    /// Records who is using an operation: the MCP connection of this call and, once, the
    /// session and runtime launch its client reported.
    pub fn note_caller(
        &self,
        id: &str,
        connection: Option<&str>,
        session: Option<&str>,
        runtime: Option<&str>,
    ) {
        let mut g = self.inner.lock_or_recover();
        let Some(op) = g.op_mut(id) else { return };
        if let Some(connection) = connection {
            op.caller_connection = Some(connection.into());
        }
        if op.session.is_none()
            && let Some(session) = session
        {
            op.session = Some(session.into());
            op.runtime = runtime.map(String::from);
            if !g.started_sessions.iter().any(|started| started == session) {
                if g.started_sessions.len() >= STARTED_SESSIONS {
                    g.started_sessions.pop_front();
                }
                g.started_sessions.push_back(session.into());
            }
        }
    }

    /// Whether this session has made an operation, running or ended (among the last `STARTED_SESSIONS`).
    pub fn session_started(&self, session: &str) -> bool {
        self.inner
            .lock_or_recover()
            .started_sessions
            .iter()
            .any(|started| started == session)
    }

    /// Running operations outside every panel request: nothing but their caller ends them.
    pub fn outside_requests(&self) -> Vec<Operation> {
        self.inner
            .lock_or_recover()
            .ops
            .iter()
            .filter(|op| op.request.is_none())
            .cloned()
            .collect()
    }

    /// Whether this operation still runs outside every panel request with the same last caller.
    pub fn left_by(&self, id: &str, connection: &str) -> bool {
        self.inner.lock_or_recover().op(id).is_some_and(|op| {
            op.request.is_none() && op.caller_connection.as_deref() == Some(connection)
        })
    }

    /// Whether this operation still runs outside every panel request for the same session.
    pub fn held_by_session(&self, id: &str, session: &str) -> bool {
        self.inner
            .lock_or_recover()
            .op(id)
            .is_some_and(|op| op.request.is_none() && op.session.as_deref() == Some(session))
    }

    /// The session that made this running operation, inside or outside a panel request.
    pub fn session_of(&self, id: &str) -> Option<String> {
        self.inner
            .lock_or_recover()
            .op(id)
            .and_then(|op| op.session.clone())
    }

    /// The running operations this session made.
    pub fn session_operations(&self, session: &str) -> Vec<String> {
        self.inner
            .lock_or_recover()
            .ops
            .iter()
            .filter(|op| op.session.as_deref() == Some(session))
            .map(|op| op.id.clone())
            .collect()
    }

    /// Whether `id` is an operation's own id, running or ended; such an id is never a name.
    pub fn known_id(&self, id: &str) -> bool {
        let g = self.inner.lock_or_recover();
        g.op(id).is_some() || g.finished.iter().any(|(ended, _)| ended == id)
    }

    /// The operation this caller gave `name`: a running one, else the ended one so its end is reported.
    /// A real running id is never read as a name.
    pub fn resolve_alias(
        &self,
        name: &str,
        session: Option<&str>,
        connection: Option<&str>,
    ) -> Option<String> {
        let g = self.inner.lock_or_recover();
        if g.op(name).is_some() {
            return None;
        }
        g.ops
            .iter()
            .rev()
            .find(|op| {
                op.aliases
                    .iter()
                    .any(|alias| alias.of(name, session, connection))
            })
            .map(|op| op.id.clone())
            .or_else(|| {
                g.finished_aliases
                    .iter()
                    .rev()
                    .find(|(alias, _)| alias.of(name, session, connection))
                    .map(|(_, id)| id.clone())
            })
    }

    /// Lets this caller name a running operation `name`. Refused for a name that is too long, an
    /// operation's own id, or an operation that already has four names.
    pub fn add_alias(
        &self,
        id: &str,
        name: &str,
        session: Option<&str>,
        connection: Option<&str>,
    ) -> bool {
        let mut g = self.inner.lock_or_recover();
        let length = name.chars().count();
        if length == 0
            || length > MAX_ALIAS_CHARS
            || g.op(name).is_some()
            || g.finished.iter().any(|(ended, _)| ended == name)
            || g.ops.iter().any(|op| {
                op.id != id
                    && op
                        .aliases
                        .iter()
                        .any(|alias| alias.of(name, session, connection))
            })
        {
            return false;
        }
        let Some(idx) = g.ops.iter().position(|op| op.id == id) else {
            return false;
        };
        if g.ops[idx]
            .aliases
            .iter()
            .any(|alias| alias.of(name, session, connection))
        {
            return true;
        }
        if g.ops[idx].aliases.len() >= MAX_ALIASES {
            return false;
        }
        // A name the caller gave an operation that ended now means this one.
        g.finished_aliases
            .retain(|(alias, _)| !alias.of(name, session, connection));
        g.ops[idx].aliases.push(Alias {
            name: name.into(),
            session: session.map(String::from),
            connection: connection.map(String::from),
        });
        true
    }

    /// An agent whose request the user stopped does not go on by itself.
    fn not_stopped(g: &GateInner, id: Option<&str>, client: &str) -> Result<(), RpcError> {
        if g.requests.is_empty()
            && id.is_none()
            && g.stopped_clients
                .get(client)
                .is_some_and(|until| *until > std::time::Instant::now())
        {
            return Err(RpcError::new(
                ErrorCode::Cancelled,
                Retry::Never,
                "A panel request was stopped. Unscoped attach is blocked for 30 seconds; wait for a new user request.",
            ));
        }
        Ok(())
    }

    fn request_matches(g: &GateInner, id: Option<&str>, client: &str) -> Result<(), RpcError> {
        match id {
            None if g.requests.is_empty() => Ok(()),
            Some(id) if g.request(id).is_some_and(|r| r.client == client) => Ok(()),
            None if g.requests.iter().any(|r| r.client == client) => Err(RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Safe,
                "Missing requestId. No browser action ran. Copy requestId from the Browser context for the latest user request into browser_tabs attach/new arguments and retry. Do not reuse an earlier requestId or operationId; if that context is unavailable, stop and ask for a new panel request.",
            )),
            Some(_) if g.requests.is_empty() => Err(RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "This requestId belongs to a request that already ended. Do not reuse it; a new panel request provides a new requestId. Outside the panel, omit requestId.",
            )),
            _ => Err(RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "A panel request owns the browser. Wait for completion or stop it in the panel; scoped calls must use that requestId.",
            )),
        }
    }

    pub fn request_target(
        &self,
        id: Option<&str>,
        client: &str,
        explicit: Option<i64>,
    ) -> Result<Option<i64>, RpcError> {
        let g = self.inner.lock_or_recover();
        Self::not_stopped(&g, id, client)?;
        Self::request_matches(&g, id, client)?;
        if explicit.is_some() {
            return Ok(explicit);
        }
        match id.and_then(|id| g.request(id)) {
            Some(r)=>r.tab.map(Some).ok_or_else(||RpcError::new(ErrorCode::TabNotFound,Retry::Never,"No safe active tab was available when the user submitted this request. Ask for an explicit tab.")),
            None=>Ok(None),
        }
    }

    pub fn end_request(
        &self,
        id: &str,
        client: &str,
    ) -> Result<Option<AbortedOperation>, RpcError> {
        self.finish_request(id, client, false)
    }

    pub fn cancel_request(
        &self,
        id: &str,
        client: &str,
    ) -> Result<Option<AbortedOperation>, RpcError> {
        self.finish_request(id, client, true)
    }

    fn stop_client(g: &mut GateInner, client: &str) {
        let now = std::time::Instant::now();
        g.stopped_clients.retain(|_, until| *until > now);
        g.stopped_clients
            .insert(client.into(), now + std::time::Duration::from_secs(30));
    }

    fn finish_request(
        &self,
        id: &str,
        client: &str,
        cancel: bool,
    ) -> Result<Option<AbortedOperation>, RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::request_matches(&g, Some(id), client)?;
        if cancel {
            Self::stop_client(&mut g, client);
        }
        g.requests.retain(|r| r.id != id);
        g.request_ended(id);
        g.generation += 1;
        let generation = g.generation;
        let state = if cancel {
            OpState::Aborted
        } else {
            OpState::Released
        };
        let op = g
            .ops
            .iter()
            .find(|op| op.request.as_deref() == Some(id))
            .map(|op| op.id.clone());
        let finished = op
            .and_then(|op| Self::finish(&mut g, &op, state))
            .map(|op| AbortedOperation {
                id: op.id,
                generation,
                client_id: op.client_id,
            });
        drop(g);
        self.resumed.notify_waiters();
        Ok(finished)
    }

    pub fn attach_request(
        &self,
        tab_id: i64,
        client_id: &str,
        request_id: Option<&str>,
    ) -> Result<Operation, RpcError> {
        self.begin(Some(tab_id), client_id, request_id, false)
    }

    /// For a run of the Bridge itself, in this tab or one it is about to open: the user started or
    /// planned it, whatever was stopped a moment ago.
    pub(crate) fn begin_own(
        &self,
        tab_id: Option<i64>,
        client_id: &str,
    ) -> Result<Operation, RpcError> {
        self.begin(tab_id, client_id, None, true)
    }

    pub fn reserve_new(
        &self,
        client_id: &str,
        request_id: Option<&str>,
    ) -> Result<Operation, RpcError> {
        self.begin(None, client_id, request_id, false)
    }

    fn begin(
        &self,
        tab_id: Option<i64>,
        client_id: &str,
        request_id: Option<&str>,
        own: bool,
    ) -> Result<Operation, RpcError> {
        let mut g = self.inner.lock_or_recover();
        if !own {
            Self::not_stopped(&g, request_id, client_id)?;
        }
        Self::request_matches(&g, request_id, client_id)?;
        if let Some(op) = request_id.and_then(|id| {
            g.ops
                .iter()
                .find(|op| op.request.as_deref() == Some(id) && op.client_id == client_id)
        }) {
            return Err(RpcError::new(ErrorCode::BrowserBusy,Retry::Safe,"This request already has an operation. Use its operationId with action=new or switch to continue; do not create a new requestId per tab.").with_details(json!({"operationId":op.id})));
        }
        // An operation outside the panel runs alone, as before concurrent requests.
        let blocking = g
            .ops
            .iter()
            .find(|op| request_id.is_none() || op.request.is_none())
            .or(g.ops.first().filter(|_| g.ops.len() >= g.limit));
        if let Some(op) = blocking {
            return Err(RpcError::new(ErrorCode::BrowserBusy, Retry::Never,
                "Another browser operation is running. Wait for it to finish or ask the user to press Stop.")
                .with_details(json!({ "operationId": op.id })));
        }
        if let Some(other) = tab_id.and_then(|tab| g.held_elsewhere(None, tab)) {
            return Err(Self::tab_taken(other));
        }
        g.generation += 1;
        let op = Operation {
            id: format!("op-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]),
            generation: g.generation,
            tabs: tab_id.into_iter().collect(),
            opened_tabs: vec![],
            current_tab: tab_id.unwrap_or(0),
            client_id: client_id.to_string(),
            state: OpState::Active,
            current_tab_closed: tab_id.is_none(),
            needs_observation: false,
            paused: false,
            handed_back: false,
            target_epoch: 0,
            input_connection: None,
            caller_connection: None,
            session: None,
            runtime: None,
            request: request_id.map(String::from),
            owned_tabs: tab_id.into_iter().collect(),
            closed_tabs: HashSet::new(),
            recent_tabs: tab_id.into_iter().collect(),
            last_action: None,
            aliases: vec![],
        };
        g.ops.push(op.clone());
        Ok(op)
    }

    /// Validates operation identity/state, even when its current tab has closed.
    pub fn check_active(&self, id: &str) -> Result<Operation, RpcError> {
        let g = self.inner.lock_or_recover();
        Self::active(&g, id).cloned()
    }

    #[cfg(test)]
    pub(crate) fn check(&self, id: &str) -> Result<Operation, RpcError> {
        self.with_checked(id, true, |op| Ok(op.clone()))
    }

    /// The callback is synchronous: validation and command enqueue share this lock with
    /// abort/release/switch. Never wait for a browser response while holding the gate.
    pub fn with_checked<T>(
        &self,
        id: &str,
        require_open_tab: bool,
        f: impl FnOnce(&Operation) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let g = self.inner.lock_or_recover();
        let op = Self::active(&g, id)?;
        if require_open_tab && op.current_tab_closed {
            return Err(RpcError::new(ErrorCode::TabClosed, Retry::Never,
                "The operation's current tab was closed. Use browser_tabs action=switch or release.")
                .with_details(json!({ "tabId": op.current_tab })));
        }
        f(op)
    }

    pub fn select_browser<T>(
        &self,
        client_id: &str,
        select: impl FnOnce() -> T,
    ) -> Result<T, RpcError> {
        let g = self.inner.lock_or_recover();
        if g.requests.iter().any(|r| r.client != client_id) {
            return Err(RpcError::new(
                ErrorCode::BrowserBusy,
                Retry::Never,
                "Another request has captured a different browser.",
            ));
        }
        if let Some(op) = g.ops.iter().find(|op| op.client_id != client_id) {
            return Err(RpcError::new(
                ErrorCode::BrowserBusy,
                Retry::Never,
                "Finish or stop the current operation before selecting another browser.",
            )
            .with_details(json!({ "operationId": op.id })));
        }
        Ok(select())
    }

    fn tab_taken(other: &Operation) -> RpcError {
        RpcError::new(ErrorCode::BrowserBusy, Retry::Never,
            "Another request is working in this tab. Open a new tab with browser_tabs action=new, or pick a tab no other request uses.")
            .with_details(json!({ "operationId": other.id }))
    }

    fn active<'a>(g: &'a GateInner, id: &str) -> Result<&'a Operation, RpcError> {
        match g.op(id) {
            Some(op) if op.state == OpState::Active => Ok(op),
            _ => match g.finished.iter().rev().find(|(fid, _)| fid == id) {
                Some((_, OpState::Aborted)) => Err(RpcError::new(
                    ErrorCode::Cancelled,
                    Retry::Never,
                    "Stopped by the user. Start a new operation with browser_tabs action=attach after taking a fresh snapshot.",
                )),
                Some(_) => Err(RpcError::new(
                    ErrorCode::OperationInvalid,
                    Retry::Never,
                    "This operation was released. Start a new one with browser_tabs action=attach.",
                )),
                None => Err(RpcError::new(
                    ErrorCode::OperationInvalid,
                    Retry::Never,
                    "Unknown operationId. Call browser_tabs with action=attach first.",
                )),
            },
        }
    }

    #[cfg(test)]
    pub(crate) fn add_tab(&self, id: &str, tab: i64) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        let op = g.op_mut(id).ok_or_else(|| {
            RpcError::new(
                ErrorCode::Internal,
                Retry::Never,
                format!("Operation {id} not found"),
            )
        })?;
        if op.closed_tabs.contains(&tab) {
            return Err(RpcError::new(
                ErrorCode::TabClosed,
                Retry::Never,
                "The new tab closed before it could join the operation",
            ));
        }
        op.owned_tabs.insert(tab);
        if !op.tabs.contains(&tab) {
            op.tabs.push(tab);
            op.opened_tabs.push(tab);
        }
        Ok(())
    }

    pub fn add_and_switch_tab(&self, id: &str, tab: i64) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        if let Some(other) = g.held_elsewhere(Some(id), tab) {
            return Err(Self::tab_taken(other));
        }
        let op = g.op_mut(id).ok_or_else(|| {
            RpcError::new(
                ErrorCode::Internal,
                Retry::Never,
                format!("Operation {id} not found"),
            )
        })?;
        if op.closed_tabs.contains(&tab) {
            return Err(RpcError::new(
                ErrorCode::TabClosed,
                Retry::Never,
                "The new tab closed before it could join the operation",
            ));
        }
        op.owned_tabs.insert(tab);
        if !op.tabs.contains(&tab) {
            op.tabs.push(tab);
            op.opened_tabs.push(tab);
        }
        Self::select_tab(op, tab);
        // A tab this operation just created holds nothing the model has yet to see, and a blank
        // one cannot be read before its first navigation.
        op.needs_observation = false;
        op.handed_back = false;
        Ok(())
    }

    /// The source was captured under the same gate lock as command enqueue. Only
    /// that operation/generation/profile may adopt Chrome-confirmed child tabs.
    pub fn adopt_children(
        &self,
        id: &str,
        generation: u64,
        client: &str,
        source: i64,
        tabs: &[i64],
    ) -> Result<Operation, RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        let elsewhere: Vec<i64> = tabs
            .iter()
            .copied()
            .filter(|tab| g.held_elsewhere(Some(id), *tab).is_some())
            .collect();
        let op = g.op_mut(id).ok_or_else(|| {
            RpcError::new(
                ErrorCode::Internal,
                Retry::Never,
                format!("Operation {id} not found"),
            )
        })?;
        if op.generation != generation || op.client_id != client || !op.owned_tabs.contains(&source)
        {
            return Err(RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "New-tab source does not belong to this operation generation",
            ));
        }
        let tabs: Vec<_> = tabs
            .iter()
            .copied()
            .filter(|tab| {
                *tab > 0
                    && *tab != source
                    && !op.closed_tabs.contains(tab)
                    && !elsewhere.contains(tab)
            })
            .collect();
        op.owned_tabs.extend(tabs.iter().copied());
        for tab in &tabs {
            if !op.tabs.contains(tab) {
                op.tabs.push(*tab);
                op.opened_tabs.push(*tab);
            }
        }
        // A concurrent explicit switch wins over an older click's new-tab result.
        let target = if op.current_tab == source {
            tabs.first().copied()
        } else {
            None
        };
        if let Some(tab) = target {
            Self::select_tab(op, tab);
        }
        Ok(op.clone())
    }

    fn select_tab(op: &mut Operation, tab: i64) {
        op.recent_tabs.retain(|visited| *visited != tab);
        op.recent_tabs.push(tab);
        // Selecting a tab is not looking at it: only observe_target lifts needs_observation.
        op.current_tab = tab;
        op.current_tab_closed = false;
        op.target_epoch += 1;
    }

    #[cfg(test)]
    pub(crate) fn switch_tab(&self, id: &str, tab: i64) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        let op = Self::active(&g, id)?;
        if !op.tabs.contains(&tab) {
            return Err(RpcError::new(
                ErrorCode::TabNotFound,
                Retry::Never,
                "Tab has not been verified for this operation",
            ));
        }
        Self::select_tab(g.op_mut(id).unwrap(), tab);
        Ok(())
    }

    /// Only call after this operation's browser has returned the exact tab.
    pub fn visit_verified_tab(&self, id: &str, tab: i64) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        if let Some(other) = g.held_elsewhere(Some(id), tab) {
            return Err(Self::tab_taken(other));
        }
        let op = g.op_mut(id).ok_or_else(|| {
            RpcError::new(
                ErrorCode::Internal,
                Retry::Never,
                format!("Operation {id} not found"),
            )
        })?;
        if op.closed_tabs.contains(&tab) {
            return Err(RpcError::new(
                ErrorCode::TabClosed,
                Retry::Never,
                "The selected tab closed during verification",
            ));
        }
        op.owned_tabs.insert(tab);
        if !op.tabs.contains(&tab) {
            op.tabs.push(tab);
        }
        Self::select_tab(op, tab);
        Ok(())
    }

    fn remove_current_tab(op: &mut Operation, tab: i64) {
        op.closed_tabs.insert(tab);
        op.owned_tabs.remove(&tab);
        op.recent_tabs.retain(|visited| *visited != tab);
        op.tabs.retain(|t| *t != tab);
        op.opened_tabs.retain(|t| *t != tab);
        if op.current_tab == tab {
            if let Some(previous) = op
                .recent_tabs
                .iter()
                .rev()
                .find(|id| op.tabs.contains(id))
                .copied()
            {
                op.current_tab = previous;
                op.current_tab_closed = false;
                op.target_epoch += 1;
                op.needs_observation = true;
                op.handed_back = false;
            } else {
                op.current_tab_closed = true;
            }
        }
    }

    /// A single page action that arrived at `arrived` has finished. Returns whether the one before
    /// it had finished more than `gap` earlier: the model spent a turn between two actions.
    pub fn note_action(
        &self,
        id: &str,
        arrived: std::time::Instant,
        gap: std::time::Duration,
    ) -> bool {
        let mut g = self.inner.lock_or_recover();
        let Some(op) = g.op_mut(id) else { return false };
        let separate = op.last_action.is_some_and(|before| {
            arrived
                .checked_duration_since(before)
                .is_some_and(|since| since > gap)
        });
        op.last_action = Some(std::time::Instant::now());
        separate
    }

    pub fn observe_target(&self, origin: &Operation) {
        let mut g = self.inner.lock_or_recover();
        if let Some(op) = g.op_mut(&origin.id).filter(|op| {
            op.target_epoch == origin.target_epoch
                && op.current_tab == origin.current_tab
                && !op.current_tab_closed
        }) {
            op.needs_observation = false;
            op.handed_back = false;
        }
    }

    #[cfg(test)]
    pub(crate) fn remove_tab(&self, tab: i64) {
        let mut g = self.inner.lock_or_recover();
        for op in &mut g.ops {
            Self::remove_current_tab(op, tab);
        }
    }

    pub fn remove_tab_for_operation(&self, id: &str, tab: i64) {
        let mut g = self.inner.lock_or_recover();
        if let Some(op) = g.op_mut(id) {
            Self::remove_current_tab(op, tab);
        }
    }

    /// The browser no longer has a tab this operation asked for. Only a tab the operation held is
    /// recorded as closed: an id it never held may be a guess that Chrome assigns later.
    pub fn forget_missing_tab(&self, id: &str, tab: i64) {
        let mut g = self.inner.lock_or_recover();
        if let Some(op) = g.op_mut(id).filter(|op| op.tabs.contains(&tab)) {
            Self::remove_current_tab(op, tab);
        }
    }

    /// A close event from another browser must not change this request's target.
    /// Returns true if any active operation of this browser owned the closed tab.
    pub fn remove_tab_for_client(&self, client_id: &str, tab: i64) -> bool {
        let mut g = self.inner.lock_or_recover();
        let mut changed = false;
        for op in g.ops.iter_mut().filter(|op| op.client_id == client_id) {
            if op.tabs.contains(&tab) {
                changed = true;
            }
            Self::remove_current_tab(op, tab);
        }
        changed
    }

    /// Chrome gave a tab a new id (it unloads idle tabs to save memory and swaps them): whatever
    /// held the old id now holds the new one. Its page is gone, so reads reload it.
    pub fn replace_tab_for_client(&self, client_id: &str, removed: i64, added: i64) -> bool {
        let mut g = self.inner.lock_or_recover();
        let mut changed = false;
        for request in g
            .requests
            .iter_mut()
            .filter(|r| r.client == client_id && r.tab == Some(removed))
        {
            request.tab = Some(added);
            changed = true;
        }
        for op in g
            .ops
            .iter_mut()
            .filter(|op| op.client_id == client_id && op.tabs.contains(&removed))
        {
            changed = true;
            for list in [&mut op.tabs, &mut op.opened_tabs, &mut op.recent_tabs] {
                for tab in list.iter_mut().filter(|tab| **tab == removed) {
                    *tab = added;
                }
            }
            if op.owned_tabs.remove(&removed) {
                op.owned_tabs.insert(added);
            }
            if op.current_tab == removed {
                op.current_tab = added;
                // A replacement invalidates captures. It is still the same tab, so keep any
                // existing observation requirement (restore or hand-back) and its reason.
                op.target_epoch += 1;
            }
        }
        changed
    }

    fn finish(g: &mut GateInner, id: &str, state: OpState) -> Option<Operation> {
        let index = g.ops.iter().position(|op| op.id == id)?;
        let mut op = g.ops.remove(index);
        op.state = state;
        g.finished.push((op.id.clone(), state));
        if g.finished.len() > 50 {
            g.finished.remove(0);
        }
        for alias in &op.aliases {
            g.finished_aliases.push_back((alias.clone(), op.id.clone()));
        }
        while g.finished_aliases.len() > 50 {
            g.finished_aliases.pop_front();
        }
        Some(op)
    }

    pub fn release(&self, id: &str) -> Result<(), RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        Self::finish(&mut g, id, OpState::Released);
        drop(g);
        self.resumed.notify_waiters();
        Ok(())
    }

    /// The user takes the browser over; only the operation's own browser may do so.
    pub fn pause(&self, id: &str, client: &str) -> Result<Operation, RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        let op = g
            .op_mut(id)
            .filter(|op| op.client_id == client)
            .ok_or_else(|| {
                RpcError::new(
                    ErrorCode::OperationInvalid,
                    Retry::Never,
                    "Only the browser running this operation can take it over.",
                )
            })?;
        op.paused = true;
        Ok(op.clone())
    }

    /// Hands the browser back. The user may have changed the page, so the next write needs a fresh snapshot.
    pub fn resume(&self, id: &str, client: &str) -> Result<Operation, RpcError> {
        let mut g = self.inner.lock_or_recover();
        Self::active(&g, id)?;
        let op = g
            .op_mut(id)
            .filter(|op| op.client_id == client && op.paused)
            .ok_or_else(|| {
                RpcError::new(
                    ErrorCode::OperationInvalid,
                    Retry::Never,
                    "This operation is not held by this browser.",
                )
            })?;
        op.paused = false;
        op.target_epoch += 1;
        op.needs_observation = true;
        op.handed_back = true;
        let op = op.clone();
        drop(g);
        self.resumed.notify_waiters();
        Ok(op)
    }

    /// Waits while the user holds the operation; returns at once when it is not held.
    pub async fn wait_until_resumed(
        &self,
        id: &str,
        limit: std::time::Duration,
    ) -> Result<(), RpcError> {
        let deadline = tokio::time::Instant::now() + limit;
        let mut waited = false;
        loop {
            let notified = self.resumed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if !self.check_active(id)?.paused {
                // A call that waited does not run: the page may have changed, and the remaining
                // MCP reply window may not fit the command and its follow-up reads.
                if waited {
                    return Err(RpcError::new(
                        ErrorCode::StaleElement,
                        Retry::Safe,
                        "The user handed the browser back. Nothing ran; take browser_snapshot to see the current page, then continue.",
                    ));
                }
                return Ok(());
            }
            waited = true;
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return Err(RpcError::new(ErrorCode::BrowserBusy, Retry::Safe,
                    "The user has taken over this tab. Wait, then try again; take a fresh snapshot before acting.")
                    .with_details(json!({"handoff": true})));
            }
        }
    }

    /// Closes the gate first: any later call for this operation gets CANCELLED.
    pub fn abort(&self, id: Option<&str>) -> Option<AbortedOperation> {
        self.abort_inner(id, false).0.into_iter().next()
    }

    /// The user's Stop: one operation, or with no id every operation and open panel request.
    pub fn abort_user(&self, id: Option<&str>) -> Vec<AbortedOperation> {
        self.abort_inner(id, true).0
    }

    /// Like `abort_user`, also reports whether any unattached panel request was cleared.
    pub fn abort_user_with_requests(&self, id: Option<&str>) -> (Vec<AbortedOperation>, bool) {
        self.abort_inner(id, true)
    }

    /// Reaps orphaned operations and open panel requests owned by a client that failed to reconnect.
    pub fn abort_client(&self, client_id: &str) -> (Vec<AbortedOperation>, bool) {
        let mut g = self.inner.lock_or_recover();
        let before_reqs = g.requests.len();
        g.requests.retain(|r| r.client != client_id);
        let cleared_reqs = g.requests.len() < before_reqs;
        let targets: Vec<String> = g
            .ops
            .iter()
            .filter(|o| o.client_id == client_id)
            .map(|o| o.id.clone())
            .collect();
        if targets.is_empty() {
            return (vec![], cleared_reqs);
        }
        let mut aborted = vec![];
        for target in targets {
            g.generation += 1;
            let generation = g.generation;
            if let Some(op) = Self::finish(&mut g, &target, OpState::Aborted) {
                aborted.push(AbortedOperation {
                    id: op.id,
                    generation,
                    client_id: op.client_id,
                });
            }
        }
        drop(g);
        self.resumed.notify_waiters();
        (aborted, cleared_reqs)
    }

    fn abort_inner(&self, id: Option<&str>, user: bool) -> (Vec<AbortedOperation>, bool) {
        let mut g = self.inner.lock_or_recover();
        // Without an id, the user's Stop ends everything; any other caller ends only the oldest.
        let targets: Vec<String> = g
            .ops
            .iter()
            .filter(|o| id.is_none_or(|i| i == o.id))
            .take(if user || id.is_some() { usize::MAX } else { 1 })
            .map(|o| o.id.clone())
            .collect();
        let mut cleared_reqs = false;
        if user {
            let requests: Vec<RequestTarget> = match id {
                None => std::mem::take(&mut g.requests),
                Some(_) => {
                    let owned: Vec<String> = targets
                        .iter()
                        .filter_map(|t| g.op(t)?.request.clone())
                        .collect();
                    let (stopped, kept) = std::mem::take(&mut g.requests)
                        .into_iter()
                        .partition(|r| owned.contains(&r.id));
                    g.requests = kept;
                    stopped
                }
            };
            cleared_reqs = !requests.is_empty();
            for request in requests {
                Self::stop_client(&mut g, &request.client);
                g.request_ended(&request.id);
            }
        }
        if targets.is_empty() {
            return (vec![], cleared_reqs);
        }
        let mut aborted = vec![];
        for target in targets {
            g.generation += 1;
            let generation = g.generation;
            if let Some(op) = Self::finish(&mut g, &target, OpState::Aborted) {
                aborted.push(AbortedOperation {
                    id: op.id,
                    generation,
                    client_id: op.client_id,
                });
            }
        }
        drop(g);
        self.resumed.notify_waiters();
        (aborted, cleared_reqs)
    }

    /// Every running operation, oldest first.
    pub fn all(&self) -> Vec<Operation> {
        self.inner.lock_or_recover().ops.clone()
    }

    /// The oldest running operation; the panel's status shows this one.
    pub fn current(&self) -> Option<Operation> {
        self.inner.lock_or_recover().ops.first().cloned()
    }
}

#[cfg(test)]
mod concurrent_tests;
#[cfg(test)]
mod input_owner_tests;
#[cfg(test)]
mod issue8_tests;

#[cfg(test)]
mod tests;
