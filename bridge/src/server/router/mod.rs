//! `tool.call` → browser command routing and outcome classification.
mod batch;
mod find;
mod tabs;
mod validate;

use super::{
    binding::Binding,
    confirm,
    conn::ServerState,
    now_ms,
    registry::{CommandClass, QueuedCommand},
    timeline::TimelineEntry,
};
use crate::mcp::tools;
use crate::rpc::{ErrorCode, Retry, RpcError};
pub(crate) use batch::BATCH_TOOLS;
use batch::run_batch;
pub(crate) use find::{on_page, recorded_target};
use serde::Serialize;
use serde_json::{Value, json};
use std::time::Duration;
use tabs::{add_open_tabs, run_tabs};
pub use validate::validate;
use validate::{check_url, invalid, summarize, timeout_for, validate_action, without_null_options};

pub(super) const DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const NAVIGATE_TIMEOUT: Duration = Duration::from_secs(35);
/// Each read attached to a result. With the longest tool wait it must stay inside the MCP client's REPLY_WAIT.
pub(super) const FOLLOW_UP_TIMEOUT: Duration = Duration::from_secs(8);
/// How long a call waits for the user's answer in the panel. Many MCP clients give up after 60 s, and the
/// confirmed action still has to run; a later answer counts when the model repeats the call.
const PANEL_ANSWER: Duration = Duration::from_secs(40);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Executed {
    Yes,
    No,
    Unknown,
}

/// What the model sees after a tool call. `tool.call` itself always succeeds at the RPC level.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolOutcome {
    pub ok: bool,
    pub tool: String,
    pub operation_id: Option<String>,
    pub delivered: bool,
    pub executed: Executed,
    pub verified: Value,
    pub data: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
    /// An offer to ask the user to confirm this refusal (`handle`, `message`). The MCP proxy takes it
    /// out before the result reaches the model.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation: Option<Value>,
    /// This call created an operation, by explicit or implicit attach/new.
    #[serde(skip)]
    pub created_operation: bool,
}

impl ToolOutcome {
    pub(super) fn success(
        tool: &str,
        operation_id: Option<&str>,
        delivered: bool,
        executed: Executed,
        verified: Value,
        data: Value,
    ) -> Self {
        Self {
            ok: true,
            tool: tool.into(),
            operation_id: operation_id.map(str::to_string),
            delivered,
            executed,
            verified,
            data,
            error: None,
            confirmation: None,
            created_operation: false,
        }
    }

    pub(super) fn failure(
        tool: &str,
        operation_id: Option<&str>,
        delivered: bool,
        error: RpcError,
    ) -> Self {
        let executed = if error.code == ErrorCode::ExecutionUnknown {
            Executed::Unknown
        } else if error.details.get("executed") == Some(&Value::Bool(true)) {
            Executed::Yes
        } else {
            Executed::No
        };
        Self {
            ok: false,
            tool: tool.into(),
            operation_id: operation_id.map(str::to_string),
            delivered,
            executed,
            verified: Value::Null,
            data: Value::Null,
            error: Some(error),
            confirmation: None,
            created_operation: false,
        }
    }

    /// A failure before anything was sent to the browser.
    pub(super) fn rejected(tool: &str, operation_id: Option<&str>, error: RpcError) -> Self {
        Self::failure(tool, operation_id, false, error)
    }

    /// A failed browser command: delivered unless no browser was connected to receive it.
    pub(super) fn from_browser(tool: &str, operation_id: Option<&str>, error: RpcError) -> Self {
        let delivered = error.code != ErrorCode::BrowserDisconnected;
        Self::failure(tool, operation_id, delivered, error)
    }
}

/// Who is calling: a managed runtime's proxy names its launch id and OpenCode directory.
#[derive(Clone, Debug, Default)]
pub struct Caller {
    pub runtime_id: Option<String>,
    /// Internal binding for a single managed Pi/OMP turn, including batch steps.
    pub turn: Option<String>,
    pub cwd: Option<String>,
    pub connection_id: Option<String>,
    /// The OpenCode session making this call, when its MCP client names it (v2 does on every call).
    pub session: Option<String>,
    /// The MCP client can ask its user to confirm a refused action (2026-07-28 elicitation).
    pub elicit: bool,
    /// AgentBrowser may ask in its own panel instead, because an MCP client is waiting for this very
    /// call. A playbook or batch row never sets it: those stop at the step and wait for the user there.
    pub ask_panel: bool,
    /// The user's answer to an offered confirmation, carried by the client's retry.
    pub answer: Option<super::confirm::Answer>,
    /// Set by serve: the browser may mark a refusal of this call as confirmable.
    pub may_confirm: bool,
    /// Set by serve: the user confirmed; the browser's marker goes back so it lifts only that check.
    pub confirmed: Option<Value>,
    /// Sent only by the internal replay runner on a single inspected input.
    pub(crate) replay_target: Option<(String, bool)>,
    /// A run of the Bridge itself: the stop of an agent a moment ago does not hold it back.
    pub(crate) own_run: bool,
    /// Set by a batch for its steps: a snapshot step is the model's look at the page only once the
    /// batch delivers it, so the step itself does not lift the observation gate.
    pub defer_observation: bool,
}

pub async fn call_tool(state: &ServerState, name: &str, args: Value) -> ToolOutcome {
    call_tool_as(state, &Caller::default(), name, args).await
}

pub async fn call_tool_as(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: Value,
) -> ToolOutcome {
    let started = std::time::Instant::now();
    let args = without_null_options(name, args);
    let outcome = if let Some(launch) = caller
        .runtime_id
        .as_deref()
        .filter(|id| crate::runtime::agent::managed(id))
    {
        managed_tool(state, caller, launch, name, &args).await
    } else {
        run_confirmable(state, caller, name, &args).await
    };
    tracing::debug!(
        tool = name,
        ok = outcome.ok,
        elapsed_ms = started.elapsed().as_millis() as u64,
        error_code = ?outcome.error.as_ref().map(|e| e.code),
        "tool finished"
    );
    state.timeline.push(TimelineEntry {
        at_ms: now_ms(),
        operation_id: outcome.operation_id.clone(),
        tool: name.to_string(),
        summary: summarize(name, &args),
        outcome: match &outcome.error {
            None => "ok".to_string(),
            Some(e) => serde_json::to_value(e.code)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default(),
        },
    });
    state.broadcast_status();
    outcome
}

/// A Pi/OMP process can outlive a panel turn. Only its session-specific
/// proxy, during the exact turn that owns the request, may use Chrome.
async fn managed_tool(
    state: &ServerState,
    caller: &Caller,
    launch: &str,
    name: &str,
    args: &Value,
) -> ToolOutcome {
    let reject = || {
        ToolOutcome::rejected(
            name,
            None,
            RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "This harness no longer owns the browser request",
            ),
        )
    };
    let Some(owner) = state.runtime.agents.owner(launch) else {
        return reject();
    };
    if name == "browser_pointer"
        && !state
            .runtime
            .agents
            .get(&owner.profile)
            .is_some_and(|agent| agent.verifies_pointer(launch, args))
    {
        return ToolOutcome::rejected(
            name,
            None,
            RpcError::new(
                ErrorCode::ForbiddenMethod,
                Retry::Never,
                "This harness cannot verify the actual model for a coordinate action",
            ),
        );
    }
    let Some(request) = state
        .ops
        .request_binding(&owner.request)
        .filter(|b| owner.owns(b))
    else {
        return reject();
    };
    if args["requestId"]
        .as_str()
        .is_some_and(|id| id != request.id)
    {
        return reject();
    }
    if let Some(id) = args["operationId"].as_str()
        && state.ops.known_id(id)
        && request.operation.as_deref() != Some(id)
    {
        return reject();
    }
    // No session metadata or confirmation supplied by the model can change this binding.
    let mut caller = Caller {
        session: Some(owner.session.clone()),
        turn: Some(owner.request.clone()),
        answer: None,
        elicit: true,
        ..caller.clone()
    };
    let mut outcome = run_confirmable(state, &caller, name, args).await;
    if let Some(offer) = outcome.confirmation.take()
        && let (Some(handle), Some(message)) = (offer["handle"].as_str(), offer["message"].as_str())
    {
        let accepted = if let Some(agent) = state.runtime.agents.get(&owner.profile) {
            agent.confirm(&owner, message).await
        } else {
            false
        };
        caller.answer = Some(confirm::Answer {
            handle: handle.to_string(),
            accepted,
        });
        // Reuse the original single-use page, target and argument checks.
        outcome = run_confirmable(state, &caller, name, args).await;
    }
    outcome
}

/// Runs a call. A confirmable refusal goes to the user: through the client when it can ask for the open
/// panel request, in AgentBrowser's own panel otherwise (see `confirm`).
async fn run_confirmable(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
) -> ToolOutcome {
    // Serve decides these two; a caller never brings them in.
    let mut caller = Caller {
        may_confirm: false,
        confirmed: None,
        ..caller.clone()
    };
    if let Some(answer) = caller.answer.take() {
        // The retry after the user answered. The handle is spent whatever the answer, and nothing is asked again.
        caller.elicit = false;
        let pending = state.confirmations.redeem(&answer.handle);
        // Declined, cancelled, unanswerable, late, or about another call, page or conversation: nothing runs. The
        // user was asked about one action only, so the answer never starts a different one.
        let Some(pending) = pending else {
            return not_confirmed(name);
        };
        if !answer.accepted
            || confirm_key(state, &caller, name, args).await.as_ref() != Some(&pending.key)
        {
            // The model sees the refusal it would have seen.
            return pending.refusal;
        }
        return run_confirmed(state, caller, name, args, pending.marker)
            .await
            .unwrap_or(pending.refusal);
    }
    let started = tokio::time::Instant::now();
    let confirmable = confirm::confirmable_call(name, args);
    let client_asks =
        confirmable && caller.elicit && confirm_key(state, &caller, name, args).await.is_some();
    caller.may_confirm = client_asks || (confirmable && caller.ask_panel);
    let mut outcome = run(state, &caller, name, args).await;
    let marker = confirm::take_marker(&mut outcome)
        .filter(|marker| caller.may_confirm && confirm::kind_fits(marker, name));
    let Some(marker) = marker else {
        return outcome;
    };
    if !client_asks {
        return ask_in_panel(state, caller, name, args, marker, outcome, started).await;
    }
    if let Some(key) = confirm_key(state, &caller, name, args).await
        && outcome.operation_id.as_deref() == Some(key.operation.as_str())
    {
        let handle = state.confirmations.mint(confirm::Pending {
            key,
            refusal: outcome.clone(),
            marker: marker.clone(),
        });
        outcome.confirmation = Some(confirm::offer(&handle, &marker));
    }
    outcome
}

/// Runs a call the user confirmed, with only the check they were asked about lifted.
async fn run_confirmed(
    state: &ServerState,
    mut caller: Caller,
    name: &str,
    args: &Value,
    marker: Value,
) -> Option<ToolOutcome> {
    // Resolve a named control once. A second find would mint a new ref and
    // could select a replacement control with the same accessible name.
    let mut approved = std::borrow::Cow::Borrowed(args);
    if matches!(name, "browser_click" | "browser_press") && args["find"].is_string() {
        let original = marker["ref"].as_str()?;
        let fields = approved.to_mut().as_object_mut()?;
        fields.remove("find");
        fields.insert("ref".into(), json!(original));
    }
    caller.may_confirm = false;
    caller.confirmed = Some(marker);
    let mut outcome = run(state, &caller, name, &approved).await;
    confirm::take_marker(&mut outcome);
    Some(outcome)
}

/// Asks in AgentBrowser's own panel while the client waits for this call. A question left unanswered
/// stays open there, and the answer counts once when the model repeats the call.
async fn ask_in_panel(
    state: &ServerState,
    caller: Caller,
    name: &str,
    args: &Value,
    marker: Value,
    mut refusal: ToolOutcome,
    started: tokio::time::Instant,
) -> ToolOutcome {
    let Some(operation) = refusal.operation_id.clone() else {
        return refusal;
    };
    let target = || {
        let op = state.ops.check_active(&operation).ok()?;
        Some((op.generation, op.current_tab, op.target_epoch))
    };
    let asked_about = target();
    // The client stops waiting at REPLY_WAIT; the confirmed action must still fit in.
    let rest = started.elapsed() + timeout_for(name, args) + FOLLOW_UP_TIMEOUT * 2;
    let wait = PANEL_ANSWER
        .min(crate::mcp::client::REPLY_WAIT.saturating_sub(rest))
        .max(Duration::from_secs(1));
    let params = serde_json::Map::from_iter([
        ("message".into(), json!(confirm::question(&marker))),
        ("key".into(), json!(confirm::identity(&marker))),
        ("waitMs".into(), json!(wait.as_millis() as u64)),
    ]);
    let queued = queue_operation_tool(
        state,
        &operation,
        "browser.confirm",
        params,
        CommandClass::Read,
        wait + Duration::from_secs(5),
    );
    let answer = match queued {
        Ok(command) => command.wait().await.unwrap_or(Value::Null),
        Err(_) => Value::Null,
    };
    let note = match answer["answer"].as_str() {
        Some("accepted") if asked_about.is_some() && target() == asked_about => {
            return run_confirmed(state, caller, name, args, marker)
                .await
                .unwrap_or(refusal);
        }
        Some("accepted") => {
            "The page changed while the user was asked, so it did not run. Inspect the page again."
        }
        Some("declined") => "The user was asked and declined. Do not repeat this action.",
        Some("open") => {
            "AgentBrowser is still asking the user and it did not run. Once they allow it, repeat this same call one time."
        }
        // An extension that cannot ask, or nowhere to show the question.
        _ => return refusal,
    };
    if let Some(error) = refusal.error.as_mut() {
        error.message = format!("{} {note}", error.message);
    }
    refusal
}

/// What a confirmation of this call is bound to, or `None` when the call is not the open panel
/// request's own: only that request's user is asked.
async fn confirm_key(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
) -> Option<confirm::Key> {
    let request = super::binding::find(state, caller).await.request()?;
    let operation = request.operation?;
    let own = |explicit: &str| {
        explicit == operation
            || state
                .ops
                .resolve_alias(
                    explicit,
                    caller.session.as_deref(),
                    caller.connection_id.as_deref(),
                )
                .as_deref()
                == Some(operation.as_str())
    };
    if args["operationId"]
        .as_str()
        .is_some_and(|explicit| !own(explicit))
    {
        return None;
    }
    let op = state.ops.check_active(&operation).ok()?;
    Some(confirm::Key {
        runtime: caller.runtime_id.clone(),
        session: caller.session.clone(),
        request: request.id,
        operation,
        generation: op.generation,
        tab: op.current_tab,
        target_epoch: op.target_epoch,
        tool: name.to_string(),
        arguments: confirm::canonical(args),
    })
}

/// An answer whose offer is gone (already answered, expired, or from before a Bridge restart).
fn not_confirmed(name: &str) -> ToolOutcome {
    ToolOutcome::rejected(
        name,
        None,
        RpcError::new(
            ErrorCode::ForbiddenMethod,
            Retry::Never,
            "The user's confirmation for this action is no longer open, and it did not run.",
        ),
    )
}

/// Serve's word to the browser on a confirmable refusal: it may mark one, or the user confirmed it.
pub(super) fn confirm_params(caller: &Caller, params: &mut serde_json::Map<String, Value>) {
    if let Some(marker) = caller.confirmed.as_ref() {
        params.insert("userConfirmed".into(), marker.clone());
    } else if caller.may_confirm {
        params.insert("mayConfirm".into(), json!(true));
    }
}

/// Tools that act inside an operation; in a bound panel request their operationId may be omitted.
pub const OPERATION_TOOLS: [&str; 16] = [
    "browser_batch",
    "browser_snapshot",
    "browser_navigate",
    "browser_click",
    "browser_fill",
    "browser_select",
    "browser_press",
    "browser_scroll",
    "browser_wait",
    "browser_extract",
    "browser_screenshot",
    "browser_upload",
    "browser_pointer",
    "browser_dialog",
    "browser_downloads",
    "browser_webmcp",
];

/// Fills ids a model omitted when the caller is bound to the open panel request.
/// Returns the arguments to run with and whether an implicit attach created the operation.
async fn bind_arguments(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
) -> Result<(Value, bool), Box<ToolOutcome>> {
    let action = args["action"].as_str();
    let tabs = name == "browser_tabs";
    // A null id is an omitted id: free models often send optional fields as null.
    let omitted = |key: &str| args.get(key).is_none_or(Value::is_null);
    let wants_request = tabs
        && matches!(action, Some("attach" | "new"))
        && omitted("requestId")
        && omitted("operationId");
    let page_tool = OPERATION_TOOLS.contains(&name);
    let wants_operation = omitted("operationId")
        && (page_tool || (tabs && matches!(action, Some("switch" | "close" | "release"))));
    if !wants_request && !wants_operation {
        return Ok((args.clone(), false));
    }
    let bound = match super::binding::find(state, caller).await {
        Binding::Bound(bound) => bound,
        // Its session is known and owns no open request: "copy the requestId" would be wrong advice.
        Binding::Foreign if wants_request => {
            return Err(Box::new(ToolOutcome::rejected(
                name,
                None,
                RpcError::new(
                    ErrorCode::BrowserBusy,
                    Retry::Never,
                    "The browser is working for a request from another conversation, and no browser action ran. Wait until that request finishes, or ask the user to stop it in the side panel.",
                ),
            )));
        }
        Binding::Foreign | Binding::Unbound => return Ok((args.clone(), false)),
    };
    let mut args = if args.is_object() {
        args.clone()
    } else {
        json!({})
    };
    if wants_request {
        // A request that already has an operation adds new tabs to it, as an explicit caller would.
        match (&bound.operation, action) {
            (Some(operation), Some("new")) => args["operationId"] = json!(operation),
            _ => args["requestId"] = json!(bound.id),
        }
        return Ok((args, false));
    }
    let (operation, created) = match bound.operation {
        Some(operation) => (operation, false),
        None if page_tool => {
            let read = tools::class_of(name, &args) == CommandClass::Read;
            let mut attached = Box::pin(run_as(
                state,
                caller,
                "browser_tabs",
                &json!({"action":"attach","requestId":bound.id}),
                !read,
                None,
                false,
            ))
            .await;
            // A concurrent id-less call may have attached first: join the operation it made.
            if attached
                .error
                .as_ref()
                .is_some_and(|error| error.code == ErrorCode::BrowserBusy)
                && let Some(operation) = state
                    .ops
                    .request_binding(&bound.id)
                    .and_then(|now| now.operation)
            {
                // A write joining it has not seen the page either: hold it like a first write.
                if tools::class_of(name, &args) == CommandClass::Write {
                    return Err(Box::new(ToolOutcome::rejected(
                        name,
                        Some(&operation),
                        RpcError::new(
                            ErrorCode::StaleElement,
                            Retry::Safe,
                            "This request's tab was just attached by another call and the action did not run. Take browser_snapshot, then repeat the action.",
                        ),
                    )));
                }
                args["operationId"] = json!(operation);
                return Ok((args, false));
            }
            let Some(id) = attached.operation_id.clone().filter(|_| attached.ok) else {
                attached.tool = name.to_string();
                return Err(Box::new(attached));
            };
            // Never write on a page the model has not seen: return the attached page instead.
            if tools::class_of(name, &args) == CommandClass::Write {
                let mut held = ToolOutcome::rejected(
                    name,
                    Some(&id),
                    RpcError::new(
                        ErrorCode::StaleElement,
                        Retry::Safe,
                        "This request's tab was just attached and the action did not run. Review the attached snapshot, then repeat the action.",
                    ),
                );
                held.data = attached.data;
                held.created_operation = true;
                return Err(Box::new(held));
            }
            (id, true)
        }
        None => return Ok((args, false)),
    };
    args["operationId"] = json!(operation);
    Ok((args, created))
}

async fn run(state: &ServerState, caller: &Caller, name: &str, args: &Value) -> ToolOutcome {
    run_with(state, caller, name, args, true).await
}

/// `follow_up=false` skips the attached snapshot and tab list: an implicit attach in front of a
/// read discards them, and the read itself reads the page.
async fn run_with(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
    follow_up: bool,
) -> ToolOutcome {
    run_with_budget(state, caller, name, args, follow_up, None).await
}

pub(super) async fn run_with_budget(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
    follow_up: bool,
    budget: Option<Duration>,
) -> ToolOutcome {
    run_as(state, caller, name, args, follow_up, budget, true).await
}

/// `own=false` is the attach an id-less panel call makes for itself: it never stands for the
/// caller's existing operation, and `bind_arguments` handles its BROWSER_BUSY.
async fn run_as(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
    follow_up: bool,
    budget: Option<Duration>,
    own: bool,
) -> ToolOutcome {
    let Some(def) = tools::find(name) else {
        return ToolOutcome::rejected(name, None, invalid(format!("unknown tool `{name}`")));
    };
    let empty = json!({});
    let args = if args.is_null() { &empty } else { args };
    let needs_operation = OPERATION_TOOLS.contains(&name);
    // Arguments are checked before binding: a call that cannot run must not attach the request's tab.
    if let Err(e) = validate(&def.schema, args).and_then(|_| validate_action(name, args)) {
        let operation_id = args["operationId"].as_str();
        // A missing operationId is the most actionable mistake: say "attach first" instead of a
        // schema error, unless the panel request or the session would have supplied the operation.
        if needs_operation && operation_id.is_none() {
            return match super::binding::resolve(state, caller).await {
                Some(bound) => ToolOutcome::rejected(name, bound.operation.as_deref(), e),
                None => match session_operation(state, caller) {
                    Some(operation) => ToolOutcome::rejected(name, Some(&operation), e),
                    None => operation_required(name),
                },
            };
        }
        return ToolOutcome::rejected(name, operation_id, e);
    }
    let args_in = args;
    let named = own_name_resolved(state, caller, args).await;
    let (mut args, mut implicit) = match bind_arguments(state, caller, name, &named).await {
        Ok(bound) => bound,
        Err(failed) => return *failed,
    };
    if !state.ops.allows_turn(
        caller.turn.as_deref(),
        args["requestId"].as_str(),
        args["operationId"].as_str(),
    ) || caller.turn.as_deref().is_some_and(|id| {
        !caller
            .runtime_id
            .as_deref()
            .and_then(|launch| state.runtime.agents.owner(launch))
            .is_some_and(|owner| owner.request == id)
    }) {
        return ToolOutcome::rejected(
            name,
            None,
            RpcError::new(
                ErrorCode::OperationInvalid,
                Retry::Never,
                "Browser request belongs to a different or finished harness turn",
            ),
        );
    }
    // A session's first page call makes its operation itself; what it attached goes into the result.
    let first_attached = if own && !implicit {
        match attach_for_first_call(state, caller, name, &mut args).await {
            Ok(attached) => attached,
            Err(held) => return *held,
        }
    } else {
        None
    };
    implicit |= first_attached.is_some();
    let tabs = name == "browser_tabs";
    let action = args["action"].as_str().map(str::to_string);
    // An id that names no operation, given to a call that starts one, is the caller's name for it.
    // Taken out after binding, so it never changes which panel request the call binds to.
    let mut alias = None;
    if tabs
        && matches!(action.as_deref(), Some("attach" | "new"))
        && let Some(id) = args["operationId"].as_str().map(str::to_string)
        && state.ops.check_active(&id).is_err()
        && let Some(given) = args_in["operationId"].as_str()
    {
        // The string the caller wrote is the name; an operation's own id never is.
        let fits = !state.ops.known_id(given) && (1..=64).contains(&given.chars().count());
        // attach never read the id. new keeps today's refusal for an ended id or name (a Stop
        // must not be undone by a new tab), and for a name it could not keep.
        if action.as_deref() == Some("attach") || (fits && id == given) {
            if let Some(map) = args.as_object_mut() {
                map.remove("operationId");
            }
            alias = fits.then(|| given.to_string());
        }
    }
    if own && tabs && action.as_deref() == Some("attach") && let Some(id) = args["operationId"].as_str()
        && let Ok(op) = state.ops.check_active(id)
        && op.session.as_deref().zip(caller.session.as_deref()).is_none_or(|(made, calling)| made == calling)
        // An attach for another panel request is that request's own, as it is today.
        && args["requestId"].as_str().is_none_or(|request| state.ops.panel_request_of(id).as_deref() == Some(request))
    {
        return attach_within(
            state,
            caller,
            &op,
            args["tabId"].as_i64(),
            None,
            follow_up,
            budget,
        )
        .await;
    }
    let wants_operation = OPERATION_TOOLS.contains(&name)
        || (tabs && matches!(action.as_deref(), Some("switch" | "close" | "release")));
    if wants_operation
        && args.get("operationId").is_none()
        && let Some(operation) = session_operation(state, caller)
    {
        args["operationId"] = json!(operation);
    }
    let args = &args;
    // A call about to start an operation first ends the ones conversations left behind.
    if name == "browser_tabs"
        && matches!(args["action"].as_str(), Some("attach" | "new"))
        && args.get("operationId").is_none()
    {
        super::abandoned::release_idle(state, caller.session.as_deref()).await;
    }
    let operation_id = args["operationId"].as_str();
    if needs_operation && operation_id.is_none() {
        return operation_required(name);
    }
    // An implicitly created operation is released if this call is cancelled while it runs.
    let mut implicit_guard = CreatedOperation {
        state,
        id: if implicit {
            operation_id.map(str::to_string)
        } else {
            None
        },
    };
    let mut outcome = if name == "browser_bookmarks" {
        // This read belongs to the selected browser profile, not a page operation.
        let properties = def.schema["properties"].as_object();
        let params = args
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, _)| properties.is_some_and(|p| p.contains_key(*key)))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        match state
            .registry
            .send_command(
                "browser.bookmarks",
                Value::Object(params),
                CommandClass::Read,
                DEFAULT_TIMEOUT,
            )
            .await
        {
            Ok(data) => ToolOutcome::success(name, None, true, Executed::No, Value::Null, data),
            Err(error) => ToolOutcome::from_browser(name, None, error),
        }
    } else if name == "browser_tabs" {
        run_tabs(state, caller, args).await
    } else if name == "browser_batch" {
        run_batch(state, caller, args).await
    } else {
        run_operation_tool(state, caller, name, args, &def.schema, budget).await
    };
    let creates = name == "browser_tabs"
        && (args["action"] == "attach"
            || (args["action"] == "new" && args.get("operationId").is_none()));
    // A v2 session attaching while it holds the operation in the way means a tab inside that operation.
    if own
        && creates
        && args["action"] == "attach"
        && let Some(session) = caller.session.as_deref()
        && let Some(held) = outcome
            .error
            .as_ref()
            .filter(|error| error.code == ErrorCode::BrowserBusy)
            .and_then(|error| error.details["operationId"].as_str())
        && state.ops.session_of(held).as_deref() == Some(session)
        && let Ok(op) = state.ops.check_active(held)
    {
        return Box::pin(attach_within(
            state,
            caller,
            &op,
            args["tabId"].as_i64(),
            alias,
            follow_up,
            budget,
        ))
        .await;
    }
    // The conversation that already holds the browser is told to carry on, not to wait for itself.
    if creates
        && let Some(session) = caller.session.as_deref()
        && let Some(error) = outcome.error.as_mut()
        && error.code == ErrorCode::BrowserBusy
        && error.details["operationId"]
            .as_str()
            .is_some_and(|held| state.ops.held_by_session(held, session))
    {
        error.message = "This conversation already has a browser operation. Continue with its operationId (action=new or switch for another tab), or release it first.".into();
    }
    let mut created = CreatedOperation {
        state,
        id: if creates && outcome.ok {
            outcome.operation_id.clone()
        } else {
            None
        },
    };
    if let Some(id) = outcome.operation_id.as_deref() {
        state.ops.note_caller(
            id,
            caller.connection_id.as_deref(),
            caller.session.as_deref(),
            caller.runtime_id.as_deref(),
        );
    }
    if creates
        && outcome.ok
        && let (Some(id), Some(alias)) = (outcome.operation_id.as_deref(), alias.as_deref())
    {
        keep_name(state, caller, id, alias).await;
    }
    if creates
        && outcome.ok
        && let (Some(id), Some(conn)) = (
            outcome.operation_id.as_deref(),
            caller.connection_id.as_deref(),
        )
    {
        state.ops.pin_input_connection(id, conn);
    }
    if follow_up {
        add_follow_up_snapshot(state, name, args, &mut outcome).await;
        if name == "browser_tabs" {
            add_open_tabs(state, args, &mut outcome).await;
        }
    }
    created.id = None;
    implicit_guard.id = None;
    outcome.created_operation = implicit || (creates && outcome.ok);
    if let (Some(tab), Some(id)) = (first_attached, outcome.operation_id.clone()) {
        if !outcome.data.is_object() {
            outcome.data = json!({});
        }
        outcome.data["attached"] = json!({ "tab": tab, "note": format!("This conversation had no browser operation, so its active tab was attached as {id}. Keep using this operationId.") });
    }
    outcome
}

/// A v2 session that has made no operation yet need not attach first: its first page call attaches
/// the active tab (R6). `Ok(Some(tab))` is the attached tab of a call that goes on to run: a read, a
/// navigation, or a batch that starts with a navigation or only reads. Any other action is held, as a panel request's first
/// write is: the page it would act on has not been seen, so the attached page comes back instead.
/// `Ok(None)` leaves the call as it was. That covers a caller without a session (v1 conversations
/// share a connection), a session that already had an operation (the user's Stop is not undone), an
/// id or name that belongs to an operation, and an attach that failed.
async fn attach_for_first_call(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &mut Value,
) -> Result<Option<Value>, Box<ToolOutcome>> {
    let Some(session) = caller.session.as_deref() else {
        return Ok(None);
    };
    if !OPERATION_TOOLS.contains(&name) || state.ops.session_started(session) {
        return Ok(None);
    }
    let given = args["operationId"].as_str().map(str::to_string);
    if let Some(given) = given.as_deref()
        && (state.ops.known_id(given)
            || given.chars().count() > 64
            || state
                .ops
                .resolve_alias(given, Some(session), caller.connection_id.as_deref())
                .is_some())
    {
        return Ok(None);
    }
    if !matches!(super::binding::find(state, caller).await, Binding::Unbound) {
        return Ok(None);
    }
    // A batch may spell the attach out as its first step; the tab it names is the one attached.
    let steps = if name == "browser_batch" {
        args["steps"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default()
    } else {
        &[]
    };
    let step_tool = |step: &Value| {
        step["tool"]
            .as_str()
            .map(|tool| tool.trim_start_matches("browser_").to_string())
    };
    let step_field = |step: &Value, key: &str| {
        ["arguments", "args"]
            .iter()
            .find_map(|nested| step[*nested].get(key))
            .or_else(|| step.get(key))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let attach_step = steps.first().filter(|step| {
        step_tool(step).as_deref() == Some("tabs") && step_field(step, "action") == "attach"
    });
    let tab = attach_step
        .map(|step| step_field(step, "tabId"))
        .filter(Value::is_i64);
    let rest = &steps[usize::from(attach_step.is_some()).min(steps.len())..];
    // A batch runs when it starts by going somewhere, or only reads; one that is nothing but the attach has no action to hold.
    let runs = tools::class_of(name, args) == CommandClass::Read
        || name == "browser_navigate"
        || rest
            .first()
            .is_some_and(|step| step_tool(step).as_deref() == Some("navigate"))
        || (!steps.is_empty()
            && rest.iter().all(|step| {
                matches!(
                    step_tool(step).as_deref(),
                    Some("snapshot" | "extract" | "wait")
                )
            }));
    let mut attach = json!({"action":"attach"});
    if let Some(tab) = tab {
        attach["tabId"] = tab;
    }
    let mut attached = Box::pin(run_as(
        state,
        caller,
        "browser_tabs",
        &attach,
        !runs,
        None,
        false,
    ))
    .await;
    let Some(id) = attached.operation_id.clone().filter(|_| attached.ok) else {
        return Ok(None);
    };
    if let Some(given) = given.as_deref() {
        keep_name(state, caller, &id, given).await;
    }
    if !runs {
        let mut held = ToolOutcome::rejected(
            name,
            Some(&id),
            RpcError::new(
                ErrorCode::StaleElement,
                Retry::Safe,
                format!(
                    "This conversation had no browser operation, so its active tab was attached as {id} and the action did not run. Review the attached snapshot, then repeat the action with this operationId."
                ),
            ),
        );
        held.data = std::mem::take(&mut attached.data);
        held.created_operation = true;
        return Err(Box::new(held));
    }
    args["operationId"] = json!(id);
    Ok(Some(attached.data["tab"].take()))
}

/// An operationId that is the caller's own name for an operation, replaced by the operation's id.
async fn own_name_resolved(state: &ServerState, caller: &Caller, args: &Value) -> Value {
    let mut args = args.clone();
    if let Some(given) = args["operationId"].as_str()
        && let Some(id) = state.ops.resolve_alias(
            given,
            caller.session.as_deref(),
            caller.connection_id.as_deref(),
        )
        && (caller.session.is_some()
            || v1_request_operation(state, caller).await.as_deref() == Some(id.as_str()))
    {
        args["operationId"] = json!(id);
    }
    args
}

/// A name is kept for a v2 session, and for a v1 caller only for its bound panel request's
/// operation: v1 conversations of one server share a connection, so a name kept by connection
/// alone would carry one conversation into another's tab.
async fn keep_name(state: &ServerState, caller: &Caller, id: &str, name: &str) -> bool {
    if caller.session.is_none() && v1_request_operation(state, caller).await.as_deref() != Some(id)
    {
        return false;
    }
    state.ops.add_alias(
        id,
        name,
        caller.session.as_deref(),
        caller.connection_id.as_deref(),
    )
}

/// The operation of the panel request a sessionless caller is bound to.
async fn v1_request_operation(state: &ServerState, caller: &Caller) -> Option<String> {
    super::binding::find(state, caller)
        .await
        .request()?
        .operation
}

/// The one running operation of the calling v2 session. Never without a session: two v1
/// conversations share a connection, and one must not act on the other's tab.
fn session_operation(state: &ServerState, caller: &Caller) -> Option<String> {
    let [only]: [String; 1] = state
        .ops
        .session_operations(caller.session.as_deref()?)
        .try_into()
        .ok()?;
    Some(only)
}

/// An attach by the conversation that already holds `op` is a switch inside it, answered as an
/// attach is (snapshot and openTabs). Nothing is created, so a cancelled call ends nothing.
async fn attach_within(
    state: &ServerState,
    caller: &Caller,
    op: &super::operation::Operation,
    tab: Option<i64>,
    alias: Option<String>,
    follow_up: bool,
    budget: Option<Duration>,
) -> ToolOutcome {
    const NAME: &str = "browser_tabs";
    let tab = match tab {
        Some(tab) => tab,
        None if !op.current_tab_closed => op.current_tab,
        None => return ToolOutcome::rejected(NAME, Some(&op.id), RpcError::new(ErrorCode::TabClosed, Retry::Never,
            "This operation's current tab was closed. Attach with a tabId from browser_tabs list to continue in this operation.").with_details(json!({"operationId": op.id}))),
    };
    let switch = json!({"action":"switch","operationId":op.id,"tabId":tab});
    let mut outcome = Box::pin(run_with_budget(
        state, caller, NAME, &switch, follow_up, budget,
    ))
    .await;
    if !outcome.ok {
        return outcome;
    }
    if let Some(alias) = alias {
        keep_name(state, caller, &op.id, &alias).await;
    }
    if !outcome.data.is_object() {
        outcome.data = json!({});
    }
    outcome.data["operationId"] = json!(op.id);
    outcome.data["note"] = json!(
        "This conversation already holds this operation; attach switched to the tab inside it. Keep using this operationId."
    );
    if follow_up {
        add_open_tabs(state, &json!({"action":"attach"}), &mut outcome).await;
    }
    outcome
}

pub(super) fn operation_required(name: &str) -> ToolOutcome {
    ToolOutcome::rejected(
        name,
        None,
        RpcError::new(
            ErrorCode::OperationRequired,
            Retry::Never,
            "operationId is required. Call browser_tabs with action=attach first.",
        ),
    )
}

/// Two single actions further apart than this had a model turn between them; calls a model sends
/// together arrive within milliseconds.
pub(crate) const SEPARATE_TURN: Duration = Duration::from_millis(400);

/// How long a tool call waits while the user holds the browser; below the MCP reply window.
pub(crate) const HANDOFF_WAIT: Duration = Duration::from_secs(45);

async fn run_operation_tool(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
    schema: &Value,
    budget: Option<Duration>,
) -> ToolOutcome {
    let Some(op_id) = args["operationId"].as_str() else {
        return operation_required(name);
    };
    if name == "browser_pointer"
        && !state
            .ops
            .input_connection_matches(op_id, caller.connection_id.as_deref())
    {
        return ToolOutcome::rejected(
            name,
            Some(op_id),
            RpcError::new(
                ErrorCode::ForbiddenMethod,
                Retry::Never,
                "Visual input must use the MCP connection that attached this request. Start a new panel request after reconnecting.",
            ),
        );
    }
    let started = tokio::time::Instant::now();
    let arrived = std::time::Instant::now();
    let by_name = args.get("find").is_some_and(Value::is_string);
    // Reading the page for `find` takes up to FOLLOW_UP_TIMEOUT of the reply window: the hold wait gives it back.
    let handoff_wait = budget
        .map_or(HANDOFF_WAIT, |limit| HANDOFF_WAIT.min(limit))
        .saturating_sub(if by_name {
            FOLLOW_UP_TIMEOUT
        } else {
            Duration::ZERO
        });
    if let Err(error) = state.ops.wait_until_resumed(op_id, handoff_wait).await {
        return ToolOutcome::rejected(name, Some(op_id), error);
    }
    let original_args = args.clone();
    let mut args = std::borrow::Cow::Borrowed(args);
    let resolved = if by_name {
        let limit = budget.map_or(FOLLOW_UP_TIMEOUT, |limit| {
            FOLLOW_UP_TIMEOUT.min(
                limit
                    .saturating_sub(started.elapsed())
                    .max(Duration::from_millis(500)),
            )
        });
        match find::resolve(state, op_id, name, args.to_mut(), None, limit).await {
            Ok(resolved) => resolved,
            Err(failed) => return *failed,
        }
    } else {
        Value::Null
    };
    let args = args.as_ref();
    // Forward only what the published schema declares; the gate owns operation, generation and tab.
    // A batch's snapshot step also sizes its element list, as a follow-up snapshot does.
    let declared = schema["properties"].as_object();
    let mut params: serde_json::Map<String, Value> = args
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, v)| {
            !v.is_null()
                && (declared.is_some_and(|d| d.contains_key(k.as_str()))
                    || (name == "browser_snapshot"
                        && matches!(k.as_str(), "maxElements" | "settleMs")))
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    // The extension uploads only the attachments of the panel request that owns this operation; after a
    // Bridge restart or outside a panel request there is none, even if the extension still holds files.
    if matches!(name, "browser_upload" | "browser_pointer")
        && let Some(request) = state.ops.panel_request_of(op_id)
    {
        params.insert("panelRequestId".into(), json!(request));
    }
    if matches!(name, "browser_dialog" | "browser_click" | "browser_press") {
        confirm_params(caller, &mut params);
    }
    if matches!(name, "browser_click" | "browser_press")
        && let Some((target_id, approved)) = &caller.replay_target
    {
        params.insert("replayTargetId".into(), json!(target_id));
        params.insert("replayApproved".into(), json!(approved));
    }
    let class = tools::class_of(name, args);
    let method = operation_method(name, args);
    let mut resolved = resolved;
    let mut outcome = {
        let timeout = match budget {
            Some(limit) => {
                let remaining = limit.saturating_sub(started.elapsed());
                if class == CommandClass::Write && remaining < Duration::from_secs(1) {
                    return ToolOutcome::rejected(
                        name,
                        Some(op_id),
                        RpcError::new(
                            ErrorCode::Timeout,
                            Retry::Safe,
                            "Remaining batch budget was too short to start this write safely.",
                        ),
                    );
                }
                timeout_for(name, args).min(remaining.max(Duration::from_millis(500)))
            }
            None => timeout_for(name, args),
        };
        if let Some(settle) = params.get("settleMs").and_then(Value::as_u64) {
            let cap = ((timeout.as_millis() as u64) / 2).min(6000);
            if settle > cap {
                params.insert("settleMs".into(), json!(cap));
            }
        }
        let queued =
            match queue_operation_tool(state, op_id, &method, params.clone(), class, timeout) {
                Ok(queued) => queued,
                Err(error) => return ToolOutcome::rejected(name, Some(op_id), error),
            };
        let origin = queued.origin.clone();
        let attempt = finish(
            state,
            name,
            op_id,
            class,
            &origin,
            queued.wait().await,
            !caller.defer_observation,
        );
        // For standalone `find` calls, if the resolved ref went stale before any execution,
        // re-resolve once from a fresh snapshot (matching batch behavior).
        let can_retry_find = by_name
            && budget.is_none()
            && !attempt.ok
            && attempt.executed == Executed::No
            && attempt
                .error
                .as_ref()
                .is_some_and(|e| e.code == ErrorCode::StaleElement);
        if can_retry_find {
            let mut retry_args = original_args.clone();
            if let Ok(fresh) =
                find::resolve(state, op_id, name, &mut retry_args, None, FOLLOW_UP_TIMEOUT).await
                && let Some(fresh_ref) = fresh["ref"].as_str()
            {
                params.insert("ref".into(), json!(fresh_ref));
                resolved = fresh;
                let retry_queued = match queue_operation_tool(
                    state,
                    op_id,
                    &method,
                    params,
                    class,
                    timeout_for(name, &retry_args),
                ) {
                    Ok(queued) => queued,
                    Err(error) => return ToolOutcome::rejected(name, Some(op_id), error),
                };
                let retry_origin = retry_queued.origin.clone();
                finish(
                    state,
                    name,
                    op_id,
                    class,
                    &retry_origin,
                    retry_queued.wait().await,
                    !caller.defer_observation,
                )
            } else {
                attempt
            }
        } else {
            attempt
        }
    };
    if !resolved.is_null() {
        with_resolved(&mut outcome, resolved);
    }
    if outcome.ok && args[validate::IGNORED_REF] == true {
        if !outcome.data.is_object() {
            outcome.data = if outcome.data.is_null() {
                json!({})
            } else {
                json!({"result": outcome.data.take()})
            };
        }
        outcome.data["note"] = json!("`ref` was not an element ref, so the page was scrolled");
    }
    // One field per model turn is the costly habit; the result of such a call is where the model
    // decides its next one. Steps of a batch and calls sent together are not that habit.
    if !caller.defer_observation
        && outcome.ok
        && matches!(name, "browser_click" | "browser_fill" | "browser_select")
        && state.ops.note_action(op_id, arrived, SEPARATE_TURN)
        && name != "browser_click"
    {
        if !outcome.data.is_object() {
            outcome.data = if outcome.data.is_null() {
                json!({})
            } else {
                json!({"result": outcome.data.take()})
            };
        }
        outcome.data["hint"] = json!(
            "Each separate call costs a model turn: send the remaining fields and the click together in ONE browser_batch call."
        );
    }
    outcome
}

/// What a `find` acted on, so the model knows the ref it may reuse.
pub(super) fn with_resolved(outcome: &mut ToolOutcome, resolved: Value) {
    if !outcome.data.is_object() {
        outcome.data = if outcome.data.is_null() {
            json!({})
        } else {
            json!({"result": outcome.data.take()})
        };
    }
    outcome.data["resolved"] = resolved;
}

/// `browser.<tool>`; an action the extension runs on its own path (and classifies differently) gets
/// its own method, as `browser.tabs.create` does.
fn operation_method(name: &str, args: &Value) -> String {
    match (name, args["action"].as_str()) {
        ("browser_downloads", Some("savePdf")) => "browser.downloads.savePdf".into(),
        ("browser_webmcp", Some(action @ ("list" | "call"))) => format!("browser.webmcp.{action}"),
        _ => format!("browser.{}", name.trim_start_matches("browser_")),
    }
}

struct OperationCommand<'a> {
    queued: QueuedCommand<'a>,
    origin: super::operation::Operation,
    timeout: Duration,
}
impl OperationCommand<'_> {
    async fn wait(self) -> Result<Value, RpcError> {
        self.queued.wait(self.timeout).await
    }
}

/// The extension is told how long this wait is (replyWithinMs), so a page that went silent behind a
/// dialog is reported by the extension, which knows why, before this side gives up.
pub(super) fn reply_within(params: &mut serde_json::Map<String, Value>, timeout: Duration) {
    params.insert(
        "replyWithinMs".into(),
        json!(u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX)),
    );
}

fn queue_operation_tool<'a>(
    state: &'a ServerState,
    op_id: &str,
    method: &str,
    mut params: serde_json::Map<String, Value>,
    class: CommandClass,
    timeout: Duration,
) -> Result<OperationCommand<'a>, RpcError> {
    state.ops.with_checked(op_id, true, |op| {
        ensure_not_held(op)?;
        if class == CommandClass::Write && op.needs_observation {
            return Err(observation_required(op));
        }
        params.insert("operationId".into(), json!(op.id));
        params.insert("generation".into(), json!(op.generation));
        params.insert("targetEpoch".into(), json!(op.target_epoch));
        params.insert("tabId".into(), json!(op.current_tab));
        reply_within(&mut params, timeout);
        let queued = state.registry.queue_command_for(
            &op.client_id,
            method,
            Value::Object(params),
            class,
        )?;
        Ok(OperationCommand {
            queued,
            origin: op.clone(),
            timeout,
        })
    })
}

/// Inspect an actual element through the operation gate. Its identity never
/// becomes an MCP argument, even when replay executes a one-step browser_batch.
pub(crate) async fn replay_target(
    state: &ServerState,
    op_id: &str,
    step: &Value,
) -> Result<Value, RpcError> {
    let params = ["ref", "mode", "key"]
        .into_iter()
        .filter_map(|k| step.get(k).map(|v| (k.to_string(), v.clone())))
        .collect();
    let cmd = queue_operation_tool(
        state,
        op_id,
        "browser.replayCheck",
        params,
        CommandClass::Read,
        FOLLOW_UP_TIMEOUT,
    )?;
    let origin = cmd.origin.clone();
    let out = finish(
        state,
        "browser.replayCheck",
        op_id,
        CommandClass::Read,
        &origin,
        cmd.wait().await,
        false,
    );
    match out.error {
        Some(err) => Err(err),
        None => Ok(out.data),
    }
}

/// Turns the browser's reply into an outcome, re-checking the gate so a stopped operation's late result
/// is not handed to the model as fresh information.
/// `observe`: a snapshot or capture in this answer reaches the model, so it is its look at the page.
fn finish(
    state: &ServerState,
    name: &str,
    op_id: &str,
    class: CommandClass,
    origin: &super::operation::Operation,
    result: Result<Value, RpcError>,
    observe: bool,
) -> ToolOutcome {
    let cancellation = state
        .ops
        .check_active(op_id)
        .err()
        .filter(|e| e.code == ErrorCode::Cancelled);
    let aborted = cancellation.is_some();
    if class == CommandClass::Read
        && let Some(error) = cancellation
    {
        return ToolOutcome::failure(name, Some(op_id), true, error);
    }
    match result {
        Ok(mut data) => {
            // A batch can switch tabs between two extracts. Label each table with
            // the actual dispatch tab even if the operation has since moved on.
            if name == "browser_extract" && data["rows"].is_array() {
                data["tabId"] = json!(origin.current_tab);
            }
            if observe
                && ((name == "browser_snapshot"
                    && data["tabId"].as_i64() == Some(origin.current_tab))
                    || (name == "browser_screenshot"
                        && data["captureId"].is_string()
                        && data["geometry"]["tabId"].as_i64() == Some(origin.current_tab)))
            {
                state.ops.observe_target(origin);
            }
            if matches!(name, "browser_click" | "browser_press") {
                let mut adopted = None;
                if let Some(children) = data.get_mut("openedTabs").and_then(Value::as_array_mut) {
                    let ids: Vec<_> = children
                        .iter()
                        .take(16)
                        .filter(|tab| {
                            tab["sourceTabId"].as_i64() == Some(origin.current_tab)
                                && tab["sourceFrameId"]
                                    .as_i64()
                                    .is_some_and(|frame| frame >= 0)
                                && (tab["url"]
                                    .as_str()
                                    .is_some_and(|url| check_url(url).is_ok())
                                    || (matches!(tab["url"].as_str(), Some("" | "about:blank"))
                                        && tab["pendingUrl"]
                                            .as_str()
                                            .is_some_and(|url| check_url(url).is_ok())))
                        })
                        .filter_map(|tab| tab["tabId"].as_i64())
                        .collect();
                    if !aborted {
                        adopted = state
                            .ops
                            .adopt_children(
                                op_id,
                                origin.generation,
                                &origin.client_id,
                                origin.current_tab,
                                &ids,
                            )
                            .ok();
                    }
                    for child in children {
                        if child.is_object() {
                            child["adopted"] = json!(adopted.as_ref().is_some_and(|op| {
                                child["tabId"]
                                    .as_i64()
                                    .is_some_and(|id| ids.contains(&id) && op.tabs.contains(&id))
                            }));
                        }
                    }
                }
                // Only a tab that actually joined changes the target; otherwise the page and its refs are as they were.
                if let Some(op) = adopted.filter(|_| {
                    data["openedTabs"]
                        .as_array()
                        .is_some_and(|tabs| tabs.iter().any(|tab| tab["adopted"] == true))
                }) {
                    data["currentTab"] = json!(op.current_tab);
                    data["operationTabs"] = json!(op.tabs);
                    data["nextStep"] = json!(
                        "Take a fresh browser_snapshot in the current tab before acting; previous-tab refs do not transfer."
                    );
                }
            }
            let verified = data
                .as_object_mut()
                .and_then(|o| o.remove("verified"))
                .unwrap_or(Value::Null);
            if aborted {
                data = match data {
                    Value::Object(mut o) => {
                        o.insert("abortedAfter".into(), Value::Bool(true));
                        Value::Object(o)
                    }
                    other => json!({ "result": other, "abortedAfter": true }),
                };
            }
            // A checkbox/radio already in the requested state is verified without a click.
            let executed = if class == CommandClass::Write && data["executed"] != false {
                Executed::Yes
            } else {
                Executed::No
            };
            ToolOutcome::success(name, Some(op_id), true, executed, verified, data)
        }
        Err(mut e) => {
            // A page that cannot be read has nothing unseen to act on: the answer itself is the
            // observation, so a blank or internal tab can still be navigated away from.
            if observe && name == "browser_snapshot" && e.code == ErrorCode::UnsupportedPage {
                state.ops.observe_target(origin);
            }
            // If the extension reports the target tab no longer exists, reconcile the gate immediately
            // (matching browser_tabs switch) so the operation is not stranded on a dead tab when
            // Chrome's tab.closed event was missed or delayed.
            if matches!(e.code, ErrorCode::TabNotFound | ErrorCode::TabClosed) {
                state.ops.forget_missing_tab(op_id, origin.current_tab);
            }
            if aborted {
                let mut details = if e.details.is_object() {
                    e.details.clone()
                } else {
                    json!({})
                };
                details["abortedAfter"] = Value::Bool(true);
                e.details = details;
            }
            ToolOutcome::from_browser(name, Some(op_id), e)
        }
    }
}

/// Page-changing tools return the page they produced, so the model needs no extra snapshot call.
/// Unchanged pages keep their refs, so an unchanged click returns none and saves context.
pub(super) fn wants_snapshot(name: &str, args: &Value, outcome: &ToolOutcome) -> bool {
    if outcome.verified["dialogPending"] == true {
        return false;
    }
    match name {
        "browser_click" | "browser_upload" => {
            outcome.verified["expectationMet"] == true
                || outcome.verified["urlChanged"] == true
                || outcome.verified["domChanged"] == true
                || outcome.data["currentTab"].is_number()
        }
        "browser_press" | "browser_navigate" => true,
        "browser_tabs" => match args["action"].as_str() {
            Some("attach" | "switch") => true,
            Some("new") => args["url"].as_str().is_some_and(|url| url != "about:blank"),
            _ => false,
        },
        _ => false,
    }
}

/// Follow-up snapshots ride on every page-changing action; on busy pages the next step rarely
/// needs more than the first screenful of controls, and elementsNextOffset says how to read on.
pub(crate) const FOLLOW_UP_MAX_ELEMENTS: u64 = 40;

async fn follow_up_snapshot(
    state: &ServerState,
    op_id: &str,
    element_offset: Option<u64>,
) -> Result<Value, RpcError> {
    let (data, origin) = unobserved_follow_up(state, op_id, element_offset).await?;
    observe_shown(state, &origin, &data);
    Ok(data)
}

/// Where the list continues for a ref the snapshot never printed (a number counted on past a cut
/// list): the follow-up reads that part, since the first part would not print the ref either.
pub(super) fn unlisted_offset(error: Option<&RpcError>) -> Option<u64> {
    let error = error.filter(|error| error.code == ErrorCode::StaleElement)?;
    if error.details["unlisted"] != true {
        return None;
    }
    error.details["elementOffset"].as_u64()
}

/// The attached snapshot, read without lifting the observation gate: a caller that may still drop it
/// for size calls `observe_shown` only once it is sure the model receives it.
pub(super) async fn unobserved_follow_up(
    state: &ServerState,
    op_id: &str,
    element_offset: Option<u64>,
) -> Result<(Value, super::operation::Operation), RpcError> {
    // A smaller text budget: the elements are what the next action needs. settleMs lets a
    // link click finish committing the next document before it is read.
    // Collapse huge repetitive nav/footer link clusters (>=12 links) to save model tokens.
    let mut params = serde_json::Map::from_iter([
        ("maxChars".into(), json!(1500)),
        ("settleMs".into(), json!(6000)),
        ("maxElements".into(), json!(FOLLOW_UP_MAX_ELEMENTS)),
        ("collapseNav".into(), json!(true)),
    ]);
    if let Some(offset) = element_offset {
        params.insert("elementOffset".into(), json!(offset));
    }
    let queued = queue_operation_tool(
        state,
        op_id,
        "browser.snapshot",
        params,
        CommandClass::Read,
        FOLLOW_UP_TIMEOUT,
    )?;
    let origin = queued.origin.clone();
    let result = queued.wait().await;
    let outcome = finish(
        state,
        "browser_snapshot",
        op_id,
        CommandClass::Read,
        &origin,
        result,
        false,
    );
    match outcome.error {
        Some(error) => Err(error),
        None => Ok((outcome.data, origin)),
    }
}

/// A snapshot of `origin`'s target that reaches the model is its look at the page. The gate itself
/// ignores it if the target changed since (another tab, a hand-back).
pub(super) fn observe_shown(
    state: &ServerState,
    origin: &super::operation::Operation,
    snapshot: &Value,
) {
    if snapshot["tabId"].as_i64() == Some(origin.current_tab) {
        state.ops.observe_target(origin);
    }
}

/// A model shown a form tends to fill it one call, and one model turn, per field. Said where it
/// decides its next call: with the page that has the fields.
pub(super) fn fields_hint(snapshot: &Value) -> Option<String> {
    const FIELDS: [&str; 9] = [
        "textbox",
        "searchbox",
        "spinbutton",
        "slider",
        "combobox",
        "listbox",
        "checkbox",
        "radio",
        "switch",
    ];
    let fields = snapshot["frames"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|frame| frame["elements"].as_array().into_iter().flatten())
        .filter(|element| {
            element["role"]
                .as_str()
                .is_some_and(|role| FIELDS.contains(&role))
        })
        .count();
    (fields >= 2).then(|| format!("This page has {fields} form fields: fill them and click in ONE browser_batch call (fill/select steps, then click with waitFor)."))
}

async fn add_follow_up_snapshot(
    state: &ServerState,
    name: &str,
    args: &Value,
    outcome: &mut ToolOutcome,
) {
    // A batch attaches its own: it knows whether a snapshot step already read the changed page.
    if name == "browser_batch" {
        return;
    }
    let stale_write = !outcome.ok
        && tools::class_of(name, args) == CommandClass::Write
        && outcome.executed == Executed::No
        && outcome.verified["dialogPending"] != true
        && outcome
            .error
            .as_ref()
            .is_some_and(|error| error.code == ErrorCode::StaleElement);
    // A click or key that ran without reaching its waitFor left a page the model has not seen.
    // Not after a Stop during the wait: nothing more is read for a stopped call.
    let unmet_wait = !outcome.ok
        && outcome.executed == Executed::Yes
        && matches!(name, "browser_click" | "browser_press")
        && outcome.error.as_ref().is_some_and(|error| {
            error.code == ErrorCode::Timeout && error.details["expectationMet"] == false
        });
    if !(outcome.ok && wants_snapshot(name, args, outcome)) && !stale_write && !unmet_wait {
        return;
    }
    let Some(op_id) = outcome.operation_id.clone() else {
        return;
    };
    if !outcome.data.is_object() {
        outcome.data = if outcome.data.is_null() {
            json!({})
        } else {
            json!({ "result": outcome.data.take() })
        };
    }
    match follow_up_snapshot(
        state,
        &op_id,
        unlisted_offset(outcome.error.as_ref()).filter(|_| stale_write),
    )
    .await
    {
        Ok(snapshot) => {
            if let Some(hint) = fields_hint(&snapshot) {
                outcome.data["hint"] = json!(hint);
            }
            outcome.data["snapshot"] = snapshot;
        }
        Err(error) => {
            outcome.data["snapshotError"] = json!({ "code": error.code, "message": error.message })
        }
    }
}

/// A call cancelled while its follow-up reads are pending must not strand the operation it
/// created: the MCP client never learned its operationId and could not release it.
struct CreatedOperation<'a> {
    state: &'a ServerState,
    id: Option<String>,
}
impl Drop for CreatedOperation<'_> {
    fn drop(&mut self) {
        let Some(id) = self.id.take() else { return };
        if let Some(op) = self.state.ops.abort(Some(&id)) {
            self.state.registry.notify_for(
                &op.client_id,
                "browser.cancel",
                json!({ "operationId": op.id, "generation": op.generation }),
            );
            self.state.broadcast_status();
        }
    }
}

/// The user may take the browser over between the handoff wait and the enqueue.
pub(super) fn ensure_not_held(op: &super::operation::Operation) -> Result<(), RpcError> {
    if !op.paused {
        return Ok(());
    }
    Err(RpcError::new(ErrorCode::BrowserBusy, Retry::Safe,
        "The user has taken over this tab. Wait, then try again; take a fresh snapshot before acting.").with_details(json!({"handoff": true})))
}

/// Why the next write needs a fresh snapshot: the user handled the browser, or a closed tab sent
/// the operation back to an earlier one.
pub(super) fn observation_required(op: &super::operation::Operation) -> RpcError {
    if op.handed_back {
        RpcError::new(
            ErrorCode::StaleElement,
            Retry::Safe,
            "The user handled the browser and handed it back. Take browser_snapshot to see the current page before changing it.",
        )
    } else {
        restored_target_needs_snapshot()
    }
}

fn restored_target_needs_snapshot() -> RpcError {
    RpcError::new(
        ErrorCode::StaleElement,
        Retry::Safe,
        "The current tab closed and this operation returned to a previously visited tab. Take browser_snapshot to confirm the restored target before changing or closing it.",
    )
}

/// Calls whose intent is clear are not refused (R1-R5): each refusal costs the model a round trip.
#[cfg(test)]
mod conversation_tests;
#[cfg(test)]
mod issue8_tests;
#[cfg(test)]
mod tests;
