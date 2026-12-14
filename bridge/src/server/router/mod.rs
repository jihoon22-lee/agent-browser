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
    pub cwd: Option<String>,
    pub connection_id: Option<String>,
    /// The OpenCode session making this call, when its MCP client names it (v2 does on every call).
    pub session: Option<String>,
    /// The MCP client can ask its user to confirm a refused action (2026-07-28 elicitation).
    pub elicit: bool,
    /// The user's answer to an offered confirmation, carried by the client's retry.
    pub answer: Option<super::confirm::Answer>,
    /// Set by serve: the browser may mark a refusal of this call as confirmable.
    pub may_confirm: bool,
    /// Set by serve: the user confirmed; the browser's marker goes back so it lifts only that check.
    pub confirmed: Option<Value>,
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
    let outcome = run_confirmable(state, caller, name, &args).await;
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

/// Runs a call, offering a confirmable refusal to the user when the client can ask, and honouring
/// the user's answer when the client calls again (see `confirm`).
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
        caller.confirmed = Some(pending.marker);
        let mut outcome = run(state, &caller, name, args).await;
        confirm::take_marker(&mut outcome);
        return outcome;
    }
    caller.may_confirm = caller.elicit
        && confirm::confirmable_call(name, args)
        && confirm_key(state, &caller, name, args).await.is_some();
    let mut outcome = run(state, &caller, name, args).await;
    let marker = confirm::take_marker(&mut outcome);
    if caller.may_confirm
        && let Some(marker) = marker.filter(|marker| confirm::kind_fits(marker, name))
        && let Some(key) = confirm_key(state, &caller, name, args).await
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
        let properties = def.schema["properties"].as_object().unwrap();
        let params = args
            .as_object()
            .unwrap()
            .iter()
            .filter(|(key, _)| properties.contains_key(*key))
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
    if name == "browser_dialog" {
        confirm_params(caller, &mut params);
    }
    let class = tools::class_of(name, args);
    let method = operation_method(name, args);
    let timeout = match budget {
        Some(limit) => timeout_for(name, args).min(
            limit
                .saturating_sub(started.elapsed())
                .max(Duration::from_millis(500)),
        ),
        None => timeout_for(name, args),
    };
    let queued = match queue_operation_tool(state, op_id, &method, params, class, timeout) {
        Ok(queued) => queued,
        Err(error) => return ToolOutcome::rejected(name, Some(op_id), error),
    };
    let origin = queued.origin.clone();
    let mut outcome = finish(
        state,
        name,
        op_id,
        class,
        &origin,
        queued.wait().await,
        !caller.defer_observation,
    );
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
    match result {
        _ if aborted && class == CommandClass::Read => ToolOutcome::failure(
            name,
            Some(op_id),
            true,
            cancellation.expect("captured cancellation"),
        ),
        Ok(mut data) => {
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
            let executed = if class == CommandClass::Write {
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
    let mut params =
        json!({ "maxChars": 1500, "settleMs": 6000, "maxElements": FOLLOW_UP_MAX_ELEMENTS })
            .as_object()
            .cloned()
            .expect("object");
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snapshot_reads_changes_since_an_earlier_snapshot_id_but_not_with_a_query() {
        let snapshot = &tools::find("browser_snapshot").unwrap().schema;
        assert!(validate(snapshot, &json!({"since": 301_234_567})).is_ok());
        assert!(
            validate(snapshot, &json!({"since": "s4h2kxf"})).is_err(),
            "since is the snapshotId number a result returned"
        );
        assert!(validate_action("browser_snapshot", &json!({"since": 7})).is_ok());
        assert!(
            validate_action("browser_snapshot", &json!({"since": 7, "query": "Total"})).is_err(),
            "a diff is of the whole page"
        );
    }

    #[test]
    fn save_pdf_needs_no_download_id_and_has_time_to_print() {
        assert!(validate_action("browser_downloads", &json!({"action":"savePdf"})).is_ok());
        assert!(validate_action("browser_downloads", &json!({"action":"list"})).is_ok());
        for action in ["status", "wait"] {
            assert!(
                validate_action("browser_downloads", &json!({"action":action})).is_err(),
                "{action}"
            );
        }
        assert!(
            timeout_for("browser_downloads", &json!({"action":"savePdf"}))
                >= Duration::from_secs(30)
        );
        assert_eq!(
            timeout_for(
                "browser_downloads",
                &json!({"action":"wait","downloadId":1})
            ),
            Duration::from_secs(8)
        );
    }

    #[test]
    fn a_page_tool_call_names_the_tool_and_may_take_its_time() {
        assert!(validate_action("browser_webmcp", &json!({"action":"list"})).is_ok());
        assert!(
            validate_action("browser_webmcp", &json!({"action":"call"})).is_err(),
            "call needs the page tool's name"
        );
        assert!(
            validate_action(
                "browser_webmcp",
                &json!({"action":"call","name":"add_note"})
            )
            .is_ok()
        );
        assert!(
            validate(
                &tools::find("browser_webmcp").unwrap().schema,
                &json!({"action":"call","name":"a","input":"text"})
            )
            .is_err(),
            "input is an object"
        );
        assert!(
            timeout_for("browser_webmcp", &json!({"action":"call","name":"a"}))
                >= Duration::from_secs(30)
        );
        assert!(
            OPERATION_TOOLS.contains(&"browser_webmcp"),
            "a bound panel request may omit operationId"
        );
    }

    /// Actions that the extension runs differently get their own method, as browser_tabs' do.
    #[tokio::test]
    async fn save_pdf_is_sent_as_its_own_method() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let next = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>| loop {
            let env = parse_envelope(&rx.try_recv().unwrap()).unwrap();
            if !matches!(&env, Envelope::Req { method, .. } if method == "browser.cancel") {
                return env;
            }
        };
        for (name, args, expected) in [
            (
                "browser_downloads",
                json!({"operationId":op.id,"action":"savePdf"}),
                "browser.downloads.savePdf",
            ),
            (
                "browser_downloads",
                json!({"operationId":op.id,"action":"list"}),
                "browser.downloads",
            ),
            (
                "browser_webmcp",
                json!({"operationId":op.id,"action":"list"}),
                "browser.webmcp.list",
            ),
            (
                "browser_webmcp",
                json!({"operationId":op.id,"action":"call","name":"add_note","input":{"text":"x"}}),
                "browser.webmcp.call",
            ),
        ] {
            let mut pending = Box::pin(call_tool(&state, name, args));
            assert!(futures_util::poll!(pending.as_mut()).is_pending());
            let Envelope::Req { method, .. } = next(&mut rx) else {
                panic!()
            };
            assert_eq!(method, expected);
        }
    }

    #[test]
    fn drag_needs_a_target_and_only_drag_takes_one() {
        assert!(validate_action("browser_click", &json!({"ref":"a","mode":"drag"})).is_err());
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"a","mode":"drag","toRef":"b"})
            )
            .is_ok()
        );
        assert!(validate_action("browser_click", &json!({"ref":"a","toRef":"b"})).is_err());
    }

    #[test]
    fn null_optional_fields_are_omitted_but_required_ones_still_fail() {
        let click = &tools::find("browser_click").unwrap().schema;
        assert!(
            validate(
                click,
                &json!({"ref":"a","mode":null,"toRef":null,"newTab":null})
            )
            .is_ok()
        );
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"a","mode":null,"toRef":null})
            )
            .is_ok()
        );
        assert!(
            validate(click, &json!({"ref":null}))
                .and_then(|_| validate_action(
                    "browser_click",
                    &without_null_options("browser_click", json!({"ref":null}))
                ))
                .is_err()
        );
    }

    #[test]
    fn an_action_names_its_target_by_ref_or_by_find_but_not_both() {
        for name in ["browser_click", "browser_fill", "browser_select"] {
            let text = if name == "browser_fill" {
                json!("x")
            } else {
                Value::Null
            };
            let with = |extra: Value| {
                let mut args = extra;
                if !text.is_null() {
                    args["text"] = text.clone();
                }
                args
            };
            assert!(
                validate_action(name, &with(json!({"ref":"s1f0e1"}))).is_ok(),
                "{name}"
            );
            assert!(
                validate_action(name, &with(json!({"find":"저장"}))).is_ok(),
                "{name}"
            );
            let neither = validate_action(name, &with(json!({}))).unwrap_err();
            assert!(
                neither.message.contains("ref") && neither.message.contains("find"),
                "{name}: the message says what to pass: {}",
                neither.message
            );
            assert!(
                validate_action(name, &with(json!({"ref":"s1f0e1","find":"저장"}))).is_err(),
                "{name}"
            );
            for bad in ["", "   ", &"가".repeat(201)] {
                assert!(
                    validate_action(name, &with(json!({"find":bad}))).is_err(),
                    "{name} {bad:?}"
                );
            }
            assert!(
                tools::find(name).unwrap().schema["required"]
                    .as_array()
                    .is_none_or(|r| !r.contains(&json!("ref"))),
                "{name}"
            );
        }
        assert!(
            validate_action("browser_press", &json!({"key":"Enter"})).is_ok(),
            "press may use focus"
        );
        assert!(validate_action("browser_press", &json!({"key":"Enter","find":"검색어"})).is_ok());
        assert!(
            validate_action(
                "browser_press",
                &json!({"key":"Enter","find":"검색어","ref":"s1f0e1"})
            )
            .is_err()
        );
        assert!(
            validate_action(
                "browser_click",
                &json!({"find":"카드","mode":"drag","toRef":"s1f0e2"})
            )
            .is_ok(),
            "toRef stays a ref"
        );
        assert!(
            validate(
                &tools::find("browser_click").unwrap().schema,
                &json!({"find":7})
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn null_optional_fields_are_not_forwarded() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let mut pending = Box::pin(call_tool(
            &state,
            "browser_click",
            json!({"operationId":op.id,"ref":"s1f0e1","mode":null,"toRef":null}),
        ));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        let Envelope::Req { params, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
            panic!()
        };
        assert!(
            params.get("mode").is_none() && params.get("toRef").is_none(),
            "{params}"
        );
    }

    /// The extension answers a page that went silent (a dialog) only if it knows when the Bridge stops waiting.
    #[tokio::test]
    async fn each_page_command_carries_the_wait_the_bridge_gives_it() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        // A dropped pending call cancels its command; only the requests matter here.
        let next = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>| loop {
            let env = parse_envelope(&rx.try_recv().unwrap()).unwrap();
            if !matches!(&env, Envelope::Req { method, .. } if method == "browser.cancel") {
                return env;
            }
        };
        for (name, args) in [
            (
                "browser_wait",
                json!({"operationId":op.id,"text":"Ready","timeoutMs":5000}),
            ),
            (
                "browser_click",
                json!({"operationId":op.id,"ref":"s1f0e1","waitFor":{"text":"Ready","timeoutMs":2000}}),
            ),
            ("browser_snapshot", json!({"operationId":op.id})),
        ] {
            let mut pending = Box::pin(call_tool(&state, name, args.clone()));
            assert!(futures_util::poll!(pending.as_mut()).is_pending());
            let Envelope::Req { params, .. } = next(&mut rx) else {
                panic!()
            };
            assert_eq!(
                params["replyWithinMs"].as_u64(),
                Some(timeout_for(name, &args).as_millis() as u64),
                "{name}: {params}"
            );
        }
        state.ops.release(&op.id).unwrap();
        let op = state.ops.attach(1, "A").unwrap();
        let mut clicked = Box::pin(call_tool(
            &state,
            "browser_click",
            json!({"operationId":op.id,"ref":"s1f0e1"}),
        ));
        assert!(futures_util::poll!(clicked.as_mut()).is_pending());
        let Envelope::Req { id, .. } = next(&mut rx) else {
            panic!()
        };
        state.registry.handle_response(
            conn,
            Envelope::ok(id, json!({"executed":true,"verified":{"domChanged":true}})),
        );
        assert!(futures_util::poll!(clicked.as_mut()).is_pending());
        let Envelope::Req { method, params, .. } = next(&mut rx) else {
            panic!()
        };
        assert_eq!(
            (method.as_str(), params["replyWithinMs"].as_u64()),
            (
                "browser.snapshot",
                Some(FOLLOW_UP_TIMEOUT.as_millis() as u64)
            )
        );
        state.ops.release(&op.id).unwrap();
        let op = state.ops.attach(1, "A").unwrap();
        let mut closing = Box::pin(call_tool(
            &state,
            "browser_tabs",
            json!({"action":"close","operationId":op.id}),
        ));
        assert!(futures_util::poll!(closing.as_mut()).is_pending());
        let Envelope::Req { method, params, .. } = next(&mut rx) else {
            panic!()
        };
        assert_eq!(
            (method.as_str(), params["replyWithinMs"].as_u64()),
            (
                "browser.tabs.close",
                Some(DEFAULT_TIMEOUT.as_millis() as u64)
            )
        );
    }

    #[test]
    fn timeline_names_the_pointer_mode_target_keys_and_file() {
        let line = summarize(
            "browser_click",
            &json!({"ref":"s1f0e1","mode":"drag","toRef":"s1f0e2"}),
        );
        assert!(
            line.contains("mode=drag") && line.contains("toRef=s1f0e2"),
            "{line}"
        );
        assert!(
            summarize(
                "browser_press",
                &json!({"key":"a","modifiers":["Control","Shift"]})
            )
            .contains("modifiers=Control+Shift")
        );
        assert!(
            summarize("browser_upload", &json!({"ref":"s1f0e1","file":"a.png"}))
                .contains("file=a.png")
        );
    }

    #[test]
    fn new_tab_is_only_a_plain_click() {
        for mode in ["hover", "double", "right"] {
            assert!(
                validate_action(
                    "browser_click",
                    &json!({"ref":"a","mode":mode,"newTab":true})
                )
                .is_err(),
                "{mode}"
            );
        }
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"a","mode":"drag","toRef":"b","newTab":true})
            )
            .is_err()
        );
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"a","mode":"click","newTab":true})
            )
            .is_ok()
        );
        assert!(validate_action("browser_click", &json!({"ref":"a","newTab":true})).is_ok());
    }

    #[test]
    fn a_held_operation_is_not_enqueued() {
        let gate = super::super::operation::OperationGate::default();
        let op = gate.attach(12, "browser").unwrap();
        assert!(ensure_not_held(&op).is_ok());
        let held = gate.pause(&op.id, "browser").unwrap();
        assert_eq!(ensure_not_held(&held).unwrap_err().details["handoff"], true);
    }

    #[tokio::test]
    async fn an_unbound_caller_still_needs_an_operation_id() {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let outcome = call_tool_as(
            &state,
            &Caller {
                runtime_id: Some("rid".into()),
                cwd: Some("/w".into()),
                ..Default::default()
            },
            "browser_snapshot",
            json!({}),
        )
        .await;
        assert_eq!(
            outcome.error.as_ref().map(|e| e.code),
            Some(ErrorCode::OperationRequired)
        );
        assert!(!outcome.created_operation);
    }

    #[tokio::test]
    async fn a_null_operation_id_is_a_standalone_new_that_is_still_released_when_cancelled() {
        use crate::rpc::{Envelope, parse_envelope};
        use futures_util::{
            StreamExt,
            future::{AbortHandle, Abortable},
            stream::FuturesUnordered,
        };
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("fixture", tx);
        let (abort, registration) = AbortHandle::new_pair();
        let mut pending = FuturesUnordered::new();
        pending.push(Abortable::new(
            call_tool(
                &state,
                "browser_tabs",
                json!({"action":"new","operationId":null,"url":"https://example.test/"}),
            ),
            registration,
        ));
        assert!(futures_util::poll!(pending.next()).is_pending());
        let Envelope::Req { id, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
            panic!("expected tabs.create")
        };
        state.registry.handle_response(
            conn,
            Envelope::ok(id, json!({"tabId":42,"url":"https://example.test/"})),
        );
        assert!(
            futures_util::poll!(pending.next()).is_pending(),
            "new now waits for its snapshot"
        );
        assert!(state.ops.current().is_some());
        abort.abort();
        assert!(matches!(
            futures_util::poll!(pending.next()),
            std::task::Poll::Ready(Some(Err(_)))
        ));
        assert!(
            state.ops.current().is_none(),
            "a reservation made for a null operationId must not outlive its call"
        );
    }

    #[tokio::test]
    async fn cancelled_standalone_new_drops_its_reservation() {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("fixture", tx);
        let mut pending = Box::pin(call_tool(&state, "browser_tabs", json!({"action":"new"})));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        assert!(state.ops.current().unwrap().tabs.is_empty());
        drop(pending);
        assert!(state.ops.current().is_none());
        assert!(state.ops.attach(7, "fixture").is_ok());
    }

    #[tokio::test]
    async fn cancelled_standalone_new_tells_browsers_the_reservation_is_gone() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("fixture", tx);
        let mut pending = Box::pin(call_tool(&state, "browser_tabs", json!({"action":"new"})));
        assert!(futures_util::poll!(pending.as_mut()).is_pending());
        while rx.try_recv().is_ok() {}
        drop(pending);
        let mut statuses = Vec::new();
        while let Ok(text) = rx.try_recv() {
            if let Envelope::Evt { event, data, .. } = parse_envelope(&text).unwrap() {
                assert_eq!(event, "status.changed");
                statuses.push(data);
            }
        }
        assert!(
            statuses
                .last()
                .is_some_and(|status| status["operation"].is_null()),
            "the panel must not keep showing the cancelled reservation: {statuses:?}"
        );
    }

    #[tokio::test]
    async fn cancelling_attach_while_its_snapshot_is_pending_releases_the_new_operation() {
        use crate::rpc::{Envelope, parse_envelope};
        use futures_util::{
            StreamExt,
            future::{AbortHandle, Abortable},
            stream::FuturesUnordered,
        };
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("fixture", tx);
        let (abort, registration) = AbortHandle::new_pair();
        let mut pending = FuturesUnordered::new();
        pending.push(Abortable::new(
            call_tool(&state, "browser_tabs", json!({"action":"attach"})),
            registration,
        ));
        assert!(futures_util::poll!(pending.next()).is_pending());
        let Envelope::Req { id, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
            panic!("expected tabs.get")
        };
        state
            .registry
            .handle_response(conn, Envelope::ok(id, json!({"tabId":42})));
        assert!(
            futures_util::poll!(pending.next()).is_pending(),
            "attach now waits for its snapshot"
        );
        let Envelope::Req { method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
            panic!("expected snapshot")
        };
        assert_eq!(method, "browser.snapshot");
        assert!(state.ops.current().is_some());
        abort.abort();
        assert!(matches!(
            futures_util::poll!(pending.next()),
            std::task::Poll::Ready(Some(Err(_)))
        ));
        assert!(
            state.ops.current().is_none(),
            "the cancelled attach must not strand its operation"
        );
        assert!(state.ops.attach(43, "replacement").is_ok());
    }

    #[test]
    fn follow_up_reads_fit_inside_the_mcp_reply_window() {
        // A new tab (NAVIGATE_TIMEOUT) plus its snapshot and tab list must answer before the MCP client gives up.
        assert!(NAVIGATE_TIMEOUT + FOLLOW_UP_TIMEOUT * 2 < crate::mcp::client::REPLY_WAIT);
    }

    #[test]
    fn completion_conditions_are_validated_before_dispatch() {
        for conditions in [
            json!({}),
            json!({"text":""}),
            json!({"text":"Ready","timeoutMs":-1}),
            json!({"text":"Ready","match":"wrong"}),
            json!({"text":"Ready","selector":"body"}),
            json!(true),
        ] {
            assert!(
                validate_action(
                    "browser_click",
                    &json!({"ref":"s1f0e1","waitFor":conditions})
                )
                .is_err(),
                "{conditions}"
            );
        }
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"s1f0e1","newTab":true,"waitFor":{"text":"Ready"}})
            )
            .is_ok(),
            "the wait runs in the new tab"
        );
        assert!(validate_action("browser_click",&json!({"ref":"s1f0e1","waitFor":{"text":"Ready","urlIncludes":"/next","timeoutMs":30000}})).is_ok());
    }
    #[test]
    fn completion_wait_gets_its_own_time_budget_and_an_attached_snapshot() {
        let args = json!({"waitFor":{"text":"Ready","timeoutMs":30000}});
        assert!(timeout_for("browser_click", &args) > Duration::from_secs(30));
        assert!(
            timeout_for("browser_click", &args) + FOLLOW_UP_TIMEOUT
                < crate::mcp::client::REPLY_WAIT
        );
        let outcome = ToolOutcome::success(
            "browser_click",
            Some("op"),
            true,
            Executed::Yes,
            json!({"expectationMet":true}),
            json!({}),
        );
        assert!(wants_snapshot("browser_click", &args, &outcome));
    }

    #[tokio::test]
    async fn operation_dispatch_uses_its_owner_even_if_registry_selection_changed() {
        use crate::rpc::{Envelope, parse_envelope};
        use std::sync::Arc;
        let home = tempfile::tempdir().unwrap();
        let state = Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        for client in ["A", "B"] {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
            let conn = state.registry.register(client, tx);
            let state = state.clone();
            tokio::spawn(async move {
                while let Some(text) = rx.recv().await {
                    if let Ok(Envelope::Req {
                        id, method, params, ..
                    }) = parse_envelope(&text)
                    {
                        let value = match method.as_str() {
                            "browser.tabs.create" => json!({"tabId": 2, "owner": client}),
                            "browser.tabs.get" => {
                                json!({"tabId": params["tabId"], "owner": client, "attachable":true})
                            }
                            _ => json!({"owner": client, "tabId": params["tabId"]}),
                        };
                        state
                            .registry
                            .handle_response(conn, Envelope::ok(id, value));
                    }
                }
            });
        }
        let op = state.ops.attach(1, "A").unwrap();
        // A captured operation must never inherit a later profile selection.
        state.registry.use_browser("B");
        let filled = call_tool(
            &state,
            "browser_fill",
            json!({"operationId": op.id, "ref":"s1f0e1", "text":"x"}),
        )
        .await;
        assert_eq!(filled.data["owner"], "A");
        let created = call_tool(
            &state,
            "browser_tabs",
            json!({"action":"new", "operationId":op.id, "url":"http://127.0.0.1/"}),
        )
        .await;
        assert_eq!(created.data["tab"]["owner"], "A");
        let switched = call_tool(
            &state,
            "browser_tabs",
            json!({"action":"switch", "operationId":op.id, "tabId":1}),
        )
        .await;
        assert_eq!(switched.data["tab"]["owner"], "A");
    }

    #[test]
    fn prepared_command_is_not_enqueued_after_abort_or_release() {
        for abort in [true, false] {
            let home = tempfile::tempdir().unwrap();
            let state = ServerState::new(
                home.path().into(),
                crate::config::load_or_init(home.path()).unwrap(),
            );
            let (a, mut from_a) = tokio::sync::mpsc::unbounded_channel();
            let (b, mut from_b) = tokio::sync::mpsc::unbounded_channel();
            state.registry.register("A", a);
            state.registry.register("B", b);
            let old = state.ops.attach(1, "A").unwrap();
            // Preparation may have observed A before another connection stops it and attaches B.
            let captured = state.ops.check(&old.id).unwrap();
            let params = json!({"text":"prepared", "ref":"s1f0e1", "tabId":captured.current_tab})
                .as_object()
                .unwrap()
                .clone();
            if abort {
                state.ops.abort(Some(&old.id));
            } else {
                state.ops.release(&old.id).unwrap();
            }
            state.registry.use_browser("B");
            let new = state.ops.attach(1, "B").unwrap();
            let error = queue_operation_tool(
                &state,
                &old.id,
                "browser.fill",
                params,
                CommandClass::Write,
                DEFAULT_TIMEOUT,
            )
            .err()
            .expect("stale work must be rejected before enqueue");
            assert_eq!(
                error.code,
                if abort {
                    ErrorCode::Cancelled
                } else {
                    ErrorCode::OperationInvalid
                }
            );
            assert!(
                from_a.try_recv().is_err(),
                "binding to old owner is insufficient: no stale command may be sent"
            );
            assert!(
                from_b.try_recv().is_err(),
                "the replacement profile must not receive old work"
            );
            assert_eq!(state.ops.current().unwrap().id, new.id);
        }
    }

    #[tokio::test]
    async fn an_upload_names_the_panel_request_that_owns_its_operation_and_nothing_else() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.registry.register("A", tx);
        async fn sent(
            state: &ServerState,
            op: String,
            rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
        ) -> Value {
            let mut pending = Box::pin(call_tool(
                state,
                "browser_upload",
                json!({"operationId":op,"ref":"s1f0e1","file":"a.png","panelRequestId":"forged"}),
            ));
            assert!(futures_util::poll!(pending.as_mut()).is_pending());
            // Skip notifications such as browser.cancel from the previous operation's release.
            loop {
                if let Envelope::Req { method, params, .. } =
                    parse_envelope(&rx.try_recv().unwrap()).unwrap()
                    && method == "browser.upload"
                {
                    return params;
                }
            }
        }
        let unscoped = state.ops.attach(1, "A").unwrap();
        assert!(
            sent(&state, unscoped.id.clone(), &mut rx)
                .await
                .get("panelRequestId")
                .is_none(),
            "an operation outside a panel request has no attachments, and a caller cannot name one"
        );
        state.ops.release(&unscoped.id).unwrap();
        state.ops.begin_request("turn-a", "A", Some(1)).unwrap();
        let bound = state.ops.attach_request(1, "A", Some("turn-a")).unwrap();
        assert_eq!(
            state.ops.panel_request_of(&bound.id).as_deref(),
            Some("turn-a")
        );
        assert_eq!(
            sent(&state, bound.id, &mut rx).await["panelRequestId"],
            "turn-a"
        );
    }

    #[tokio::test]
    async fn concurrent_pending_commands_keep_the_tab_captured_at_each_enqueue() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        state.ops.add_tab(&op.id, 2).unwrap();
        let first = queue_operation_tool(
            &state,
            &op.id,
            "browser.scroll",
            serde_json::Map::new(),
            CommandClass::Write,
            DEFAULT_TIMEOUT,
        )
        .unwrap();
        state.ops.switch_tab(&op.id, 2).unwrap();
        let second = queue_operation_tool(
            &state,
            &op.id,
            "browser.scroll",
            serde_json::Map::new(),
            CommandClass::Write,
            DEFAULT_TIMEOUT,
        )
        .unwrap();
        let Envelope::Req {
            id: first_id,
            params: first_params,
            ..
        } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        let Envelope::Req {
            id: second_id,
            params: second_params,
            ..
        } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(first_params["tabId"], 1);
        assert_eq!(second_params["tabId"], 2);
        state
            .registry
            .handle_response(conn, Envelope::ok(second_id, json!({"tabId":2})));
        state
            .registry
            .handle_response(conn, Envelope::ok(first_id, json!({"tabId":1})));
        assert_eq!(first.wait().await.unwrap()["tabId"], 1);
        assert_eq!(second.wait().await.unwrap()["tabId"], 2);
    }

    #[tokio::test]
    async fn late_missing_tab_reply_cannot_remove_a_replacement_operations_tab() {
        use crate::rpc::{Envelope, parse_envelope};
        use std::sync::Arc;
        let home = tempfile::tempdir().unwrap();
        let state = Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let old = state.ops.attach(1, "A").unwrap();
        state.ops.add_tab(&old.id, 2).unwrap();
        let task = {
            let state = state.clone();
            let id = old.id.clone();
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_tabs",
                    json!({"action":"switch", "operationId":id, "tabId":2}),
                )
                .await
            })
        };
        let Envelope::Req { id, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap() else {
            panic!()
        };
        state.ops.release(&old.id).unwrap();
        let replacement = state.ops.attach(2, "B").unwrap();
        state.registry.handle_response(
            conn,
            Envelope::err(
                id,
                RpcError::new(ErrorCode::TabNotFound, Retry::Never, "closed"),
            ),
        );
        assert_eq!(
            task.await.unwrap().error.unwrap().code,
            ErrorCode::TabNotFound
        );
        assert_eq!(state.ops.check(&replacement.id).unwrap().tabs, vec![2]);
    }

    #[test]
    fn an_unreadable_page_answer_counts_as_the_observation_but_other_failures_do_not() {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let op = state.ops.attach(1, "A").unwrap();
        state.ops.pause(&op.id, "A").unwrap();
        let held = state.ops.resume(&op.id, "A").unwrap();
        let failed = |code| {
            finish(
                &state,
                "browser_snapshot",
                &op.id,
                CommandClass::Read,
                &held,
                Err(RpcError::new(code, Retry::Never, "x")),
                true,
            )
        };
        failed(ErrorCode::FrameUnavailable);
        assert!(state.ops.check(&op.id).unwrap().needs_observation);
        failed(ErrorCode::UnsupportedPage);
        assert!(
            !state.ops.check(&op.id).unwrap().needs_observation,
            "a blank tab must stay navigable after a hand-back"
        );
    }

    #[test]
    fn a_click_whose_opened_tabs_are_not_adopted_does_not_claim_a_tab_change() {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let op = state.ops.attach(1, "A").unwrap();
        let result = finish(
            &state,
            "browser_click",
            &op.id,
            CommandClass::Write,
            &op,
            Ok(
                json!({"executed":true,"verified":{"urlChanged":false,"domChanged":false},
            "openedTabs":[{"tabId":3,"url":"chrome://settings","sourceTabId":1,"sourceFrameId":0}]}),
            ),
            true,
        );
        assert_eq!(result.data["openedTabs"][0]["adopted"], false);
        assert!(
            result.data.get("currentTab").is_none()
                && result.data.get("nextStep").is_none()
                && result.data.get("operationTabs").is_none(),
            "{}",
            result.data
        );
        assert!(
            !wants_snapshot("browser_click", &json!({}), &result),
            "nothing changed, so the old refs stay valid"
        );
    }

    #[tokio::test]
    async fn delivered_is_false_only_when_no_browser_received_the_command() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let unreachable = call_tool(&state, "browser_bookmarks", json!({"action":"list"})).await;
        assert_eq!(
            (
                unreachable.error.as_ref().map(|e| e.code),
                unreachable.delivered
            ),
            (Some(ErrorCode::BrowserDisconnected), false)
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let mut pending = Box::pin(call_tool(
            &state,
            "browser_tabs",
            json!({"action":"switch","operationId":op.id,"tabId":5}),
        ));
        let refused = loop {
            if let std::task::Poll::Ready(outcome) = futures_util::poll!(pending.as_mut()) {
                break outcome;
            }
            let Envelope::Req { id, method, .. } =
                parse_envelope(&rx.try_recv().expect("a command is waiting")).unwrap()
            else {
                continue;
            };
            let reply = if method == "browser.tabs.get" {
                json!({"tabId":5,"url":"chrome://settings","attachable":false})
            } else {
                json!({"tabs":[]})
            };
            state
                .registry
                .handle_response(conn, Envelope::ok(id, reply));
        };
        assert_eq!(
            (refused.error.as_ref().map(|e| e.code), refused.delivered),
            (Some(ErrorCode::UnsupportedPage), true),
            "the browser answered this call"
        );
    }

    #[test]
    fn navigation_budget_includes_extension_load_and_response_time() {
        assert_eq!(
            timeout_for("browser_navigate", &json!({})),
            Duration::from_secs(35)
        );
        assert_eq!(
            timeout_for("browser_tabs", &json!({"action":"new"})),
            Duration::from_secs(35)
        );
        assert_eq!(
            timeout_for("browser_tabs", &json!({"action":"list"})),
            Duration::from_secs(15)
        );
    }
}

#[cfg(test)]
mod issue8_tests {
    use super::*;
    #[test]
    fn adopts_an_explicit_new_tab_while_its_http_navigation_is_pending() {
        let home = tempfile::tempdir().unwrap();
        let state = ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        );
        let op = state.ops.attach(1, "browser").unwrap();
        let result = finish(
            &state,
            "browser_click",
            &op.id,
            CommandClass::Write,
            &op,
            Ok(json!({"executed":true,"openedTabs":[
                {"tabId":2,"url":"","pendingUrl":"https://example.test/heavy","sourceTabId":1,"sourceFrameId":0},
                {"tabId":3,"url":"","pendingUrl":"chrome://settings","sourceTabId":1,"sourceFrameId":0}
            ]})),
            true,
        );
        assert_eq!(result.data["openedTabs"][0]["adopted"], true);
        assert_eq!(result.data["openedTabs"][1]["adopted"], false);
        assert_eq!(state.ops.current().unwrap().tabs, vec![1, 2]);
    }

    #[test]
    fn validate_checks_nested_objects_arrays_and_max_length() {
        let screenshot = tools::find("browser_screenshot").unwrap();
        assert!(
            validate(&screenshot.schema, &json!({"scope":"region","region":{}})).is_err(),
            "empty region misses required fields"
        );
        assert!(
            validate(
                &screenshot.schema,
                &json!({"scope":"region","region":{"x":0,"y":0,"width":0,"height":10}})
            )
            .is_err(),
            "zero width violates exclusiveMinimum"
        );
        assert!(
            validate(
                &screenshot.schema,
                &json!({"scope":"region","region":{"x":0,"y":0,"width":10,"height":10}})
            )
            .is_ok()
        );

        let press = tools::find("browser_press").unwrap();
        assert!(
            validate(&press.schema, &json!({"key":"a","modifiers":"Control"})).is_err(),
            "modifiers must be an array"
        );
        assert!(
            validate(&press.schema, &json!({"key":"a","modifiers":["Bogus"]})).is_err(),
            "invalid modifier enum"
        );
        assert!(
            validate(
                &press.schema,
                &json!({"key":"Enter","modifiers":["Control","Shift","Alt","Meta","Control"]})
            )
            .is_err(),
            "too many modifiers"
        );
        assert!(
            validate(&press.schema, &json!({"key":"x".repeat(31)})).is_err(),
            "key exceeds maxLength"
        );
        // A key written with its modifiers (`Shift+Tab`) is read by the extension; the longest it names fits.
        for key in [
            "Shift+Enter",
            "Shift+ArrowDown",
            "Control+Shift+ArrowDown",
            "Control+Backspace",
        ] {
            assert!(
                validate(&press.schema, &json!({"key":key})).is_ok(),
                "{key}"
            );
        }

        let snapshot = tools::find("browser_snapshot").unwrap();
        assert!(
            validate(&snapshot.schema, &json!({"query":"x".repeat(81)})).is_err(),
            "query exceeds maxLength"
        );
    }

    #[tokio::test]
    async fn batch_propagates_dialog_pending_without_follow_up_snapshot_and_keeps_data() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let task = {
            let state = state.clone();
            let id = op.id.clone();
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_batch",
                    json!({
                        "operationId": id,
                        "steps": [
                            {"tool":"click","ref":"s1f0e1"},
                            {"tool":"click","ref":"s1f0e2"}
                        ]
                    }),
                )
                .await
            })
        };
        let mut methods = Vec::new();
        let mut task = task;
        let outcome = loop {
            tokio::select! {
                res = &mut task => break res.unwrap(),
                msg = rx.recv() => {
                    let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                    methods.push(method.clone());
                    let reply = json!({
                        "executed": true,
                        "verified": { "dialogPending": true, "urlChanged": false, "domChanged": false },
                        "dialog": { "dialogId": "dlg-1", "type": "confirm", "message": "Proceed?" }
                    });
                    state.registry.handle_response(conn, Envelope::ok(id, reply));
                }
            }
        };
        assert_eq!(
            methods,
            vec!["browser.click"],
            "must not fire follow-up snapshot into modal dialog"
        );
        assert_eq!(
            outcome.verified["dialogPending"], true,
            "verified: {}",
            outcome.verified
        );
        assert_eq!(
            outcome.verified["pageChanged"], false,
            "verified: {}",
            outcome.verified
        );
        assert_eq!(
            outcome.data["dialog"]["dialogId"], "dlg-1",
            "data: {}",
            outcome.data
        );
    }

    #[tokio::test]
    async fn attach_releases_selection_lock_while_waiting_for_tabs_get() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let task = {
            let state = state.clone();
            tokio::spawn(async move {
                call_tool(&state, "browser_tabs", json!({"action":"attach"})).await
            })
        };
        let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(method, "browser.tabs.get");
        assert!(
            state.selection.try_read().is_ok(),
            "concurrent request.begin (try_read) must not be blocked during browser.tabs.get await"
        );
        assert!(
            state.selection.try_write().is_err(),
            "browser.use (try_write) must stay blocked during browser.tabs.get await"
        );
        state.registry.handle_response(conn, Envelope::ok(id, json!({"tabId": 10, "windowId": 1, "url": "https://example.test", "attachable": true})));
        // Drain follow-up snapshot and openTabs
        let mut task = task;
        let outcome = loop {
            tokio::select! {
                res = &mut task => break res.unwrap(),
                msg = rx.recv() => {
                    let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                    let reply = if method == "browser.snapshot" { json!({"tabId":10,"elements":[],"text":""}) } else { json!({"tabs":[]}) };
                    state.registry.handle_response(conn, Envelope::ok(id, reply));
                }
            }
        };
        assert!(outcome.ok);
    }

    #[tokio::test]
    async fn standalone_new_tab_failure_does_not_return_released_operation_id() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let task = {
            let state = state.clone();
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_tabs",
                    json!({"action":"new","url":"https://example.test"}),
                )
                .await
            })
        };
        let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(method, "browser.tabs.create");
        state.registry.handle_response(
            conn,
            Envelope::err(id, RpcError::new(ErrorCode::Internal, Retry::Never, "boom")),
        );
        let outcome = task.await.unwrap();
        assert!(!outcome.ok);
        assert_eq!(
            outcome.operation_id, None,
            "released temporary reservation must not be leaked in failed outcome"
        );
    }

    #[tokio::test]
    async fn batch_step2_stale_element_attaches_follow_up_snapshot_and_summarizes_steps() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let task = {
            let state = state.clone();
            let id = op.id.clone();
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_batch",
                    json!({
                        "operationId": id,
                        "steps": [
                            {"tool":"fill","ref":"s1f0e1","text":"abc"},
                            {"tool":"click","ref":"s1f0e2"}
                        ]
                    }),
                )
                .await
            })
        };
        let mut methods = Vec::new();
        let mut task = task;
        let outcome = loop {
            tokio::select! {
                res = &mut task => break res.unwrap(),
                msg = rx.recv() => {
                    let Envelope::Req { id, method, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                    methods.push(method.clone());
                    let reply = match method.as_str() {
                        "browser.fill" => Envelope::ok(id, json!({"executed": true, "verified": {"value": "abc"}})),
                        "browser.click" => Envelope::err(id, RpcError::new(ErrorCode::StaleElement, Retry::Safe, "stale")),
                        "browser.snapshot" => Envelope::ok(id, json!({"tabId": 1, "elements": [], "text": "fresh"})),
                        other => panic!("unexpected method {other}"),
                    };
                    state.registry.handle_response(conn, reply);
                }
            }
        };
        assert!(!outcome.ok);
        assert_eq!(outcome.executed, Executed::Yes);
        assert_eq!(
            methods,
            vec!["browser.fill", "browser.click", "browser.snapshot"]
        );
        assert_eq!(outcome.data["snapshot"]["text"], "fresh");
        let last = state.timeline.entries().into_iter().last().unwrap();
        assert!(
            last.summary.contains("steps=2 (fill,click)"),
            "summary: {}",
            last.summary
        );
    }

    /// A ref counted on past a cut list was never printed. The snapshot that comes back with the
    /// failure reads the part of the list that holds it, not the same first part again. Where the
    /// extension names no part (the list was not cut, or was filtered), it is the ordinary snapshot.
    #[tokio::test]
    async fn a_ref_past_the_listed_elements_gets_the_next_part_of_the_list() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        for (tool, args, part) in [
            ("browser_fill", json!({"operationId": op.id, "ref": "s1f0e41", "text": "abc"})),
            ("browser_batch", json!({"operationId": op.id, "steps": [{"tool": "fill", "ref": "s1f0e41", "text": "abc"}]})),
        ].into_iter().flat_map(|(tool, args)| [Some(40), None].map(|part| (tool, args.clone(), part))) {
            let details = match part { Some(offset) => json!({"ref": "s1f0e41", "unlisted": true, "elementOffset": offset}), None => json!({"ref": "s1f0e41", "unlisted": true}) };
            let mut task = { let state = state.clone(); tokio::spawn(async move { call_tool(&state, tool, args).await }) };
            let mut asked = Vec::new();
            let outcome = loop {
                tokio::select! {
                    res = &mut task => break res.unwrap(),
                    msg = rx.recv() => {
                        let Envelope::Req { id, method, params, .. } = parse_envelope(&msg.unwrap()).unwrap() else { continue };
                        let reply = match method.as_str() {
                            "browser.fill" => Envelope::err(id, RpcError::new(ErrorCode::StaleElement, Retry::Never, "never listed")
                                .with_details(details.clone())),
                            "browser.snapshot" => { asked.push(params["elementOffset"].clone()); Envelope::ok(id, json!({"tabId": 1, "elements": [], "text": "next part"})) }
                            other => panic!("unexpected method {other}"),
                        };
                        state.registry.handle_response(conn, reply);
                    }
                }
            };
            assert_eq!(outcome.error.as_ref().map(|error| error.code), Some(ErrorCode::StaleElement), "{tool}");
            assert_eq!(asked, vec![part.map_or(Value::Null, |offset| json!(offset))], "{tool} {part:?}");
            assert_eq!(outcome.data["snapshot"]["text"], "next part", "{tool}");
        }
    }

    #[tokio::test]
    async fn tab_not_found_on_page_tool_reconciles_operation_gate() {
        use crate::rpc::{Envelope, parse_envelope};
        let home = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(10, "A").unwrap();
        state.ops.add_and_switch_tab(&op.id, 20).unwrap();
        let task = {
            let state = state.clone();
            let id = op.id.clone();
            tokio::spawn(async move {
                call_tool(&state, "browser_snapshot", json!({"operationId": id})).await
            })
        };
        let Envelope::Req { id, method, .. } = parse_envelope(&rx.recv().await.unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(method, "browser.snapshot");
        state.registry.handle_response(
            conn,
            Envelope::err(
                id,
                RpcError::new(ErrorCode::TabNotFound, Retry::Never, "gone"),
            ),
        );
        let outcome = task.await.unwrap();
        assert!(!outcome.ok);
        let active = state.ops.check_active(&op.id).unwrap();
        assert_eq!(
            active.current_tab, 10,
            "gate must fall back to prior tab when current tab vanishes"
        );
        assert!(active.needs_observation);
    }
}

/// Calls whose intent is clear are not refused (R1-R5): each refusal costs the model a round trip.
#[cfg(test)]
mod conversation_tests {
    use super::*;
    use crate::rpc::{Envelope, parse_envelope};
    use std::sync::{Arc, Mutex};

    type Sent = Arc<Mutex<Vec<(String, Value)>>>;

    fn fixture() -> (tempfile::TempDir, Arc<ServerState>) {
        let home = tempfile::tempdir().unwrap();
        let state = Arc::new(ServerState::new(
            home.path().into(),
            crate::config::load_or_init(home.path()).unwrap(),
        ));
        (home, state)
    }

    /// A browser "A" that answers every command and records what it was sent.
    fn browser(state: &Arc<ServerState>) -> Sent {
        let sent: Sent = Default::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let conn = state.registry.register("A", tx);
        let (state, log) = (state.clone(), sent.clone());
        tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                let Ok(Envelope::Req {
                    id, method, params, ..
                }) = parse_envelope(&text)
                else {
                    continue;
                };
                log.lock().unwrap().push((method.clone(), params.clone()));
                let tab = params["tabId"].as_i64().unwrap_or(1);
                let reply = match method.as_str() {
                    "browser.tabs.get" => {
                        json!({"tabId":tab,"windowId":1,"url":format!("https://example.test/{tab}"),"attachable":true})
                    }
                    "browser.tabs.list" => json!({"tabs":[]}),
                    "browser.tabs.close" => json!({"closed":true}),
                    "browser.tabs.create" => json!({"tabId":8,"windowId":1,"url":params["url"]}),
                    "browser.snapshot" => json!({"tabId":tab,"frames":[]}),
                    _ => json!({"executed":true,"tabId":tab}),
                };
                state
                    .registry
                    .handle_response(conn, Envelope::ok(id, reply));
            }
        });
        sent
    }

    fn v1(connection: &str) -> Caller {
        Caller {
            connection_id: Some(connection.into()),
            ..Default::default()
        }
    }
    fn v2(connection: &str, session: &str) -> Caller {
        Caller {
            connection_id: Some(connection.into()),
            session: Some(session.into()),
            ..Default::default()
        }
    }
    fn code(outcome: &ToolOutcome) -> Option<ErrorCode> {
        outcome.error.as_ref().map(|e| e.code)
    }

    #[tokio::test]
    async fn r1_a_name_given_at_attach_reaches_the_operation_for_its_caller_only() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let a = v2("conn-a", "ses_a");
        let attached = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"attach-search-tab"}),
        )
        .await;
        assert!(attached.ok, "{:?}", attached.error);
        let real = attached.operation_id.clone().unwrap();
        assert!(
            real.starts_with("op-"),
            "the result reports the real id: {real}"
        );
        let selected = call_tool_as(
            &state,
            &a,
            "browser_select",
            json!({"operationId":"attach-search-tab","ref":"s1f0e1","option":"x"}),
        )
        .await;
        assert!(selected.ok, "{:?}", selected.error);
        assert_eq!(selected.operation_id.as_deref(), Some(real.as_str()));
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.select"
                    && params["operationId"] == real.as_str())
        );
        let stranger = call_tool_as(
            &state,
            &v2("conn-b", "ses_b"),
            "browser_select",
            json!({"operationId":"attach-search-tab","ref":"s1f0e1","option":"x"}),
        )
        .await;
        assert_eq!(
            code(&stranger),
            Some(ErrorCode::OperationInvalid),
            "another session's name is unknown to this caller"
        );
        state.ops.release(&real).unwrap();
        let ended = call_tool_as(
            &state,
            &a,
            "browser_snapshot",
            json!({"operationId":"attach-search-tab"}),
        )
        .await;
        assert_eq!(
            code(&ended),
            Some(ErrorCode::OperationInvalid),
            "a name dies with its operation"
        );
        assert!(
            ended.error.unwrap().message.contains("released"),
            "and says how it ended"
        );
        let again = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"new","operationId":real,"url":"https://example.test/n"}),
        )
        .await;
        assert_eq!(
            code(&again),
            Some(ErrorCode::OperationInvalid),
            "an ended real id never starts a new operation"
        );
        let named = call_tool_as(&state, &a, "browser_tabs", json!({"action":"new","operationId":"attach-search-tab","url":"https://example.test/n"})).await;
        assert_eq!(
            code(&named),
            Some(ErrorCode::OperationInvalid),
            "nor does an ended operation's name"
        );
        assert!(state.ops.all().is_empty());
    }

    #[tokio::test]
    async fn r1_a_name_used_again_after_its_operation_ended_names_the_new_one() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let a = v2("conn-a", "ses_a");
        let first = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"search"}),
        )
        .await
        .operation_id
        .unwrap();
        state.ops.release(&first).unwrap();
        let second = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"search"}),
        )
        .await;
        let second = second
            .operation_id
            .clone()
            .unwrap_or_else(|| panic!("{:?}", second.error));
        assert_ne!(first, second);
        let read = call_tool_as(
            &state,
            &a,
            "browser_snapshot",
            json!({"operationId":"search"}),
        )
        .await;
        assert_eq!(
            read.operation_id.as_deref(),
            Some(second.as_str()),
            "{:?}",
            read.error
        );
        // The ended operation's own id is never taken as a name, even attached again.
        state.ops.release(&second).unwrap();
        let third = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":second}),
        )
        .await
        .operation_id
        .unwrap();
        assert_eq!(
            code(
                &call_tool_as(
                    &state,
                    &a,
                    "browser_snapshot",
                    json!({"operationId":second})
                )
                .await
            ),
            Some(ErrorCode::OperationInvalid)
        );
        state.ops.release(&third).unwrap();
        let third = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"form"}),
        )
        .await
        .operation_id
        .unwrap();
        let ran = call_tool_as(
            &state,
            &a,
            "browser_batch",
            json!({"operationId":"form","steps":[{"tool":"click","ref":"s1f0e1"}]}),
        )
        .await;
        assert_eq!(
            ran.operation_id.as_deref(),
            Some(third.as_str()),
            "{:?}",
            ran.error
        );
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.click"
                    && params["operationId"] == third.as_str()),
            "batch steps reach the real operation"
        );
    }

    /// v1 conversations of one OpenCode server share one connection: outside a panel request a v1
    /// name is not kept, so one conversation's name never reaches another's operation.
    #[tokio::test]
    async fn r1_a_v1_name_outside_a_panel_request_is_not_kept() {
        let (_home, state) = fixture();
        browser(&state);
        let (a, b) = (v1("shared"), v1("shared"));
        let attached = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"op1"}),
        )
        .await;
        let real = attached
            .operation_id
            .clone()
            .unwrap_or_else(|| panic!("attach still succeeds: {:?}", attached.error));
        assert_eq!(
            code(&call_tool_as(&state, &b, "browser_snapshot", json!({"operationId":"op1"})).await),
            Some(ErrorCode::OperationInvalid)
        );
        let joined = call_tool_as(
            &state,
            &b,
            "browser_tabs",
            json!({"action":"attach","operationId":"op1","tabId":2}),
        )
        .await;
        assert_ne!(
            joined.operation_id.as_deref(),
            Some(real.as_str()),
            "B never enters A's operation: {:?}",
            joined.error
        );
        assert_eq!(
            state.ops.check_active(&real).unwrap().current_tab,
            1,
            "A's tab is unchanged"
        );
        assert_eq!(
            code(&call_tool_as(&state, &a, "browser_snapshot", json!({"operationId":"op1"})).await),
            Some(ErrorCode::OperationInvalid),
            "the cost: A cannot use it either"
        );
        state.ops.release(&real).unwrap();
        let created = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"new","operationId":"tab-x","url":"https://example.test/n"}),
        )
        .await;
        assert!(
            created.ok,
            "new with a made-up id still runs: {:?}",
            created.error
        );
        assert_eq!(
            code(
                &call_tool_as(
                    &state,
                    &a,
                    "browser_snapshot",
                    json!({"operationId":"tab-x"})
                )
                .await
            ),
            Some(ErrorCode::OperationInvalid)
        );
    }

    const DIR: &str = "C:\\w";

    /// A managed v1 runtime for `DIR` whose sessions are all idle, so its proxy binds to the panel request.
    async fn v1_runtime(state: &ServerState) -> Caller {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buffer = vec![0; 4096];
                let _ = stream.read(&mut buffer).await;
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").await;
            }
        });
        state.runtime.record_runtime_for_tests(json!({"id":"p","name":"P","kind":"windows","directory":DIR,"executable":"C:\\o\\opencode.exe"}), "rid-now", &base);
        Caller {
            runtime_id: Some("rid-now".into()),
            cwd: Some(DIR.into()),
            connection_id: Some("proxy".into()),
            ..Default::default()
        }
    }

    fn begin(state: &ServerState, request: &str) {
        let scope = super::super::operation::RequestScope {
            profile: "p".into(),
            session: "ses_panel".into(),
            directory: DIR.into(),
        };
        state
            .ops
            .begin_scoped_request(request, "A", Some(1), Some(scope))
            .unwrap();
    }

    #[tokio::test]
    async fn r1_a_v1_name_lives_in_its_panel_request_only() {
        let (_home, state) = fixture();
        browser(&state);
        let caller = v1_runtime(&state).await;
        begin(&state, "req-1");
        let attached = call_tool_as(
            &state,
            &caller,
            "browser_tabs",
            json!({"action":"attach","requestId":"req-1","operationId":"op1"}),
        )
        .await;
        let first = attached
            .operation_id
            .clone()
            .unwrap_or_else(|| panic!("{:?}", attached.error));
        let read = call_tool_as(
            &state,
            &caller,
            "browser_snapshot",
            json!({"operationId":"op1"}),
        )
        .await;
        assert_eq!(
            read.operation_id.as_deref(),
            Some(first.as_str()),
            "bound to the request whose operation it named: {:?}",
            read.error
        );
        let back = call_tool_as(
            &state,
            &caller,
            "browser_tabs",
            json!({"action":"attach","operationId":"op1","tabId":2}),
        )
        .await;
        assert_eq!(
            (
                back.operation_id.as_deref(),
                back.data["tab"]["tabId"].as_i64()
            ),
            (Some(first.as_str()), Some(2)),
            "{:?}",
            back.error
        );
        state.ops.end_request("req-1", "A").unwrap();
        begin(&state, "req-2");
        let second = call_tool_as(
            &state,
            &caller,
            "browser_tabs",
            json!({"action":"attach","requestId":"req-2"}),
        )
        .await
        .operation_id
        .unwrap();
        assert_ne!(first, second);
        let stale = call_tool_as(
            &state,
            &caller,
            "browser_snapshot",
            json!({"operationId":"op1"}),
        )
        .await;
        assert_eq!(
            code(&stale),
            Some(ErrorCode::OperationInvalid),
            "another request's name does not resolve: {:?}",
            stale.operation_id
        );
    }

    #[tokio::test]
    async fn r1_a_session_s_name_works_on_any_of_its_connections_and_for_no_other_session() {
        let (_home, state) = fixture();
        browser(&state);
        let attached = call_tool_as(
            &state,
            &v2("lane-1", "ses_1"),
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"mine"}),
        )
        .await;
        let real = attached.operation_id.clone().unwrap();
        let read = call_tool_as(
            &state,
            &v2("lane-2", "ses_1"),
            "browser_snapshot",
            json!({"operationId":"mine"}),
        )
        .await;
        assert_eq!(
            (read.ok, read.operation_id.as_deref()),
            (true, Some(real.as_str())),
            "{:?}",
            read.error
        );
        let other = call_tool_as(
            &state,
            &v2("lane-1", "ses_2"),
            "browser_snapshot",
            json!({"operationId":"mine"}),
        )
        .await;
        assert_eq!(
            code(&other),
            Some(ErrorCode::OperationInvalid),
            "a shared connection does not make another session the caller"
        );
    }

    #[tokio::test]
    async fn r1_a_standalone_new_takes_the_name_it_was_given() {
        let (_home, state) = fixture();
        browser(&state);
        let a = v2("conn-a", "ses_a");
        let created = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"new","operationId":"tab-x","url":"https://example.test/n"}),
        )
        .await;
        assert!(
            created.ok && created.created_operation,
            "{:?}",
            created.error
        );
        let real = created.operation_id.clone().unwrap();
        let read = call_tool_as(
            &state,
            &a,
            "browser_snapshot",
            json!({"operationId":"tab-x"}),
        )
        .await;
        assert_eq!(
            read.operation_id.as_deref(),
            Some(real.as_str()),
            "{:?}",
            read.error
        );
        let more = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"new","operationId":"tab-x","url":"https://example.test/m"}),
        )
        .await;
        assert_eq!(
            (more.ok, more.operation_id.as_deref()),
            (true, Some(real.as_str())),
            "a later new adds a tab to the named operation"
        );
        assert_eq!(state.ops.all().len(), 1);
    }

    #[tokio::test]
    async fn r1_names_are_short_few_and_never_hide_a_real_id() {
        let (_home, state) = fixture();
        browser(&state);
        let s = v2("lane-1", "ses_1");
        let long = "n".repeat(65);
        let first = call_tool_as(
            &state,
            &s,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":long}),
        )
        .await;
        let real = first.operation_id.clone().unwrap();
        assert_eq!(
            code(&call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":long})).await),
            Some(ErrorCode::OperationInvalid),
            "a name over 64 characters is not kept"
        );
        for name in ["a1", "a2", "a3", "a4", "a5"] {
            let again = call_tool_as(
                &state,
                &s,
                "browser_tabs",
                json!({"action":"attach","tabId":1,"operationId":name}),
            )
            .await;
            assert_eq!(
                again.operation_id.as_deref(),
                Some(real.as_str()),
                "{name}: {:?}",
                again.error
            );
        }
        for name in ["a1", "a4"] {
            assert!(
                call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":name}))
                    .await
                    .ok,
                "{name}"
            );
        }
        assert_eq!(
            code(&call_tool_as(&state, &s, "browser_snapshot", json!({"operationId":"a5"})).await),
            Some(ErrorCode::OperationInvalid),
            "at most four names"
        );
        assert!(
            !state
                .ops
                .add_alias(&real, &real, Some("ses_1"), Some("lane-1")),
            "a real id is never a name"
        );
    }

    #[tokio::test]
    async fn r2_attach_by_the_operation_s_own_caller_switches_within_it() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let a = v2("conn-a", "ses_a");
        let real = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","tabId":1,"operationId":"work"}),
        )
        .await
        .operation_id
        .unwrap();
        let back = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","operationId":"work","tabId":2}),
        )
        .await;
        assert!(back.ok, "{:?}", back.error);
        assert_eq!(back.operation_id.as_deref(), Some(real.as_str()));
        assert_eq!(back.data["tab"]["tabId"], 2);
        assert_eq!(
            back.data["snapshot"]["tabId"], 2,
            "the switched-to tab's snapshot: {}",
            back.data
        );
        assert!(
            back.data["openTabs"].is_array(),
            "attach's tab list: {}",
            back.data
        );
        assert!(!back.created_operation);
        assert_eq!(
            (
                state.ops.all().len(),
                state.ops.check_active(&real).unwrap().current_tab
            ),
            (1, 2)
        );
        let current = call_tool_as(
            &state,
            &a,
            "browser_tabs",
            json!({"action":"attach","operationId":real}),
        )
        .await;
        assert_eq!(
            (current.ok, current.data["tab"]["tabId"].as_i64()),
            (true, Some(2)),
            "without tabId, the current tab: {:?}",
            current.error
        );
        assert!(
            !sent
                .lock()
                .unwrap()
                .iter()
                .any(|(method, _)| method == "browser.tabs.create")
        );
        let by_id = call_tool_as(
            &state,
            &v1("conn-a"),
            "browser_tabs",
            json!({"action":"attach","operationId":real,"tabId":1}),
        )
        .await;
        assert_eq!(
            (by_id.ok, by_id.data["tab"]["tabId"].as_i64()),
            (true, Some(1)),
            "v1 naming the real running id still switches: {:?}",
            by_id.error
        );
        let busy = call_tool_as(
            &state,
            &v1("conn-a"),
            "browser_tabs",
            json!({"action":"attach","tabId":3}),
        )
        .await;
        assert_eq!(
            code(&busy),
            Some(ErrorCode::BrowserBusy),
            "v1 without an id is not recognised by its connection"
        );
    }

    #[tokio::test]
    async fn r2_a_v2_session_attaching_again_switches_and_another_session_is_still_busy() {
        let (_home, state) = fixture();
        browser(&state);
        let real = call_tool_as(
            &state,
            &v2("lane-1", "ses_1"),
            "browser_tabs",
            json!({"action":"attach","tabId":1}),
        )
        .await
        .operation_id
        .unwrap();
        let again = call_tool_as(
            &state,
            &v2("lane-2", "ses_1"),
            "browser_tabs",
            json!({"action":"attach","tabId":3}),
        )
        .await;
        assert_eq!(
            (
                again.ok,
                again.operation_id.as_deref(),
                again.data["tab"]["tabId"].as_i64()
            ),
            (true, Some(real.as_str()), Some(3)),
            "{:?}",
            again.error
        );
        assert_eq!(state.ops.check_active(&real).unwrap().current_tab, 3);
        let other = call_tool_as(
            &state,
            &v2("lane-1", "ses_2"),
            "browser_tabs",
            json!({"action":"attach","tabId":4}),
        )
        .await;
        assert_eq!(code(&other), Some(ErrorCode::BrowserBusy));
        let named = call_tool_as(
            &state,
            &v2("lane-1", "ses_2"),
            "browser_tabs",
            json!({"action":"attach","tabId":4,"operationId":real}),
        )
        .await;
        assert_eq!(
            code(&named),
            Some(ErrorCode::BrowserBusy),
            "another session naming the id is still another conversation"
        );
        assert_eq!(state.ops.check_active(&real).unwrap().current_tab, 3);
    }

    #[tokio::test]
    async fn r2_a_cancelled_attach_as_switch_leaves_the_operation_running() {
        use futures_util::{
            StreamExt,
            future::{AbortHandle, Abortable},
            stream::FuturesUnordered,
        };
        let (_home, state) = fixture();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let op = state.ops.attach(1, "A").unwrap();
        let (abort, registration) = AbortHandle::new_pair();
        let caller = v1("conn-a");
        let mut pending = FuturesUnordered::new();
        pending.push(Abortable::new(
            call_tool_as(
                &state,
                &caller,
                "browser_tabs",
                json!({"action":"attach","operationId":op.id,"tabId":2}),
            ),
            registration,
        ));
        assert!(futures_util::poll!(pending.next()).is_pending());
        let Envelope::Req { id, method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(method, "browser.tabs.get");
        state.registry.handle_response(
            conn,
            Envelope::ok(
                id,
                json!({"tabId":2,"url":"https://example.test/2","attachable":true}),
            ),
        );
        assert!(futures_util::poll!(pending.next()).is_pending());
        let Envelope::Req { method, .. } = parse_envelope(&rx.try_recv().unwrap()).unwrap() else {
            panic!()
        };
        assert_eq!(method, "browser.snapshot");
        abort.abort();
        assert!(matches!(
            futures_util::poll!(pending.next()),
            std::task::Poll::Ready(Some(Err(_)))
        ));
        assert!(
            state.ops.check_active(&op.id).is_ok(),
            "the caller's operation is not one this call created"
        );
    }

    #[tokio::test]
    async fn r3_a_v2_session_with_one_operation_may_omit_its_id() {
        let (_home, state) = fixture();
        browser(&state);
        let real = call_tool_as(
            &state,
            &v2("lane-1", "ses_1"),
            "browser_tabs",
            json!({"action":"attach","tabId":1}),
        )
        .await
        .operation_id
        .unwrap();
        let read = call_tool_as(
            &state,
            &v2("lane-2", "ses_1"),
            "browser_snapshot",
            json!({}),
        )
        .await;
        assert_eq!(
            (read.ok, read.operation_id.as_deref()),
            (true, Some(real.as_str())),
            "{:?}",
            read.error
        );
        let switched = call_tool_as(
            &state,
            &v2("lane-2", "ses_1"),
            "browser_tabs",
            json!({"action":"switch","tabId":2}),
        )
        .await;
        assert_eq!(
            (switched.ok, switched.operation_id.as_deref()),
            (true, Some(real.as_str())),
            "{:?}",
            switched.error
        );
        let wrong = call_tool_as(&state, &v2("lane-1", "ses_1"), "browser_click", json!({})).await;
        assert_eq!(
            (code(&wrong), wrong.operation_id.as_deref()),
            (Some(ErrorCode::InvalidParams), Some(real.as_str())),
            "a malformed call is told what is wrong, not to attach"
        );
        for caller in [v2("lane-1", "ses_2"), v1("lane-1")] {
            assert_eq!(
                code(&call_tool_as(&state, &caller, "browser_snapshot", json!({})).await),
                Some(ErrorCode::OperationRequired),
                "{caller:?}"
            );
        }
    }

    /// R6: a v2 session that has made no operation yet does not need to attach first. A read or a
    /// navigation attaches the active tab and runs; the result names the tab and the operation.
    #[tokio::test]
    async fn r6_a_sessions_first_call_attaches_the_active_tab_itself() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let s = v2("lane-1", "ses_first");
        let read = call_tool_as(&state, &s, "browser_snapshot", json!({})).await;
        assert!(read.ok, "{:?}", read.error);
        let op = read
            .operation_id
            .clone()
            .expect("the read reports the operation it made");
        assert!(op.starts_with("op-"), "{op}");
        assert_eq!(
            read.data["attached"]["tab"]["tabId"], 1,
            "the result says which tab was attached: {}",
            read.data
        );
        assert!(
            read.data["attached"]["note"]
                .as_str()
                .is_some_and(|note| note.contains(&op)),
            "{}",
            read.data
        );
        assert!(read.created_operation);
        // The next call without an id is the same operation, and attaches nothing.
        let gets = |sent: &Sent| {
            sent.lock()
                .unwrap()
                .iter()
                .filter(|(method, _)| method == "browser.tabs.get")
                .count()
        };
        let before = gets(&sent);
        let again = call_tool_as(&state, &s, "browser_snapshot", json!({})).await;
        assert_eq!(
            (again.ok, again.operation_id.as_deref(), gets(&sent)),
            (true, Some(op.as_str()), before)
        );
        assert!(again.data.get("attached").is_none());
        // A navigation as the first call runs too: it does not depend on what the tab shows.
        let other = v2("lane-2", "ses_nav");
        state.ops.release(&op).unwrap();
        let went = call_tool_as(
            &state,
            &other,
            "browser_navigate",
            json!({"url":"https://example.test/x"}),
        )
        .await;
        assert!(went.ok, "{:?}", went.error);
        assert_eq!(went.data["attached"]["tab"]["tabId"], 1);
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.navigate"
                    && params["operationId"] == went.operation_id.as_deref().unwrap())
        );
    }

    /// R6: an id the session made up for an operation it does not have yet is that operation's name.
    #[tokio::test]
    async fn r6_a_made_up_id_on_the_first_call_names_the_operation() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let s = v2("lane-1", "ses_named");
        let read = call_tool_as(
            &state,
            &s,
            "browser_snapshot",
            json!({"operationId":"op_01"}),
        )
        .await;
        assert!(read.ok, "{:?}", read.error);
        let op = read.operation_id.clone().unwrap();
        assert_ne!(op, "op_01");
        let clicked = call_tool_as(
            &state,
            &s,
            "browser_click",
            json!({"operationId":"op_01","ref":"s1f0e1"}),
        )
        .await;
        assert_eq!(
            (clicked.ok, clicked.operation_id.as_deref()),
            (true, Some(op.as_str())),
            "{:?}",
            clicked.error
        );
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.click"
                    && params["operationId"] == op.as_str())
        );
    }

    /// R6: a first call that would act on the page does not run on a page the model has not seen.
    /// The tab is attached and its page comes back, so the next call is the action, not an attach.
    #[tokio::test]
    async fn r6_a_first_write_attaches_and_returns_the_page_without_acting() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        for (session, tool, args) in [
            ("ses_click", "browser_click", json!({"find":"Search"})),
            (
                "ses_fill",
                "browser_fill",
                json!({"operationId":"made-up","find":"Search","text":"x"}),
            ),
            (
                "ses_steps",
                "browser_batch",
                json!({"operationId":"made-up","steps":[{"tool":"click","find":"Search"}]}),
            ),
        ] {
            let held = call_tool_as(&state, &v2("lane-1", session), tool, args).await;
            assert_eq!(
                code(&held),
                Some(ErrorCode::StaleElement),
                "{tool}: {:?}",
                held.error
            );
            let op = held.operation_id.clone().expect("the operation exists");
            assert!(state.ops.check_active(&op).is_ok(), "{tool}");
            assert!(
                held.error.as_ref().unwrap().message.contains(&op),
                "{tool}: the refusal names the operation to use"
            );
            assert_eq!(held.data["tab"]["tabId"], 1, "{tool}: {}", held.data);
            assert!(
                held.data["snapshot"].is_object(),
                "{tool}: the attached page comes back: {}",
                held.data
            );
            assert!(
                !sent
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(method, _)| matches!(method.as_str(), "browser.click" | "browser.fill")),
                "{tool}: nothing ran"
            );
            state.ops.release(&op).unwrap();
        }
        // A batch that starts by going somewhere runs: it attaches, navigates and goes on.
        let b = v2("lane-3", "ses_batch");
        let ran = call_tool_as(&state, &b, "browser_batch", json!({"operationId":"task-1","steps":[{"tool":"browser_tabs","action":"attach"},{"tool":"navigate","url":"https://example.test/y"},{"tool":"snapshot"}]})).await;
        assert!(ran.ok, "{:?} {}", ran.error, ran.data);
        assert_eq!(ran.data["attached"]["tab"]["tabId"], 1);
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, _)| method == "browser.navigate")
        );
        // So does a batch that only reads.
        let r = v2("lane-4", "ses_reads");
        state
            .ops
            .release(ran.operation_id.as_deref().unwrap())
            .unwrap();
        let read = call_tool_as(&state, &r, "browser_batch", json!({"operationId":"look","steps":[{"tool":"browser_snapshot"},{"tool":"browser_extract","kind":"text"}]})).await;
        assert!(read.ok, "{:?} {}", read.error, read.data);
        assert_eq!(read.data["attached"]["tab"]["tabId"], 1);
        // And a batch that is nothing but the attach: there is no action to hold back.
        let only = v2("lane-5", "ses_only_attach");
        state
            .ops
            .release(read.operation_id.as_deref().unwrap())
            .unwrap();
        let attached = call_tool_as(
            &state,
            &only,
            "browser_batch",
            json!({"operationId":"start","steps":[{"tool":"browser_tabs","action":"attach"}]}),
        )
        .await;
        assert!(attached.ok, "{:?} {}", attached.error, attached.data);
        assert_eq!(attached.data["attached"]["tab"]["tabId"], 1);
    }

    /// R6 changes only "no operation yet". After the session's operation ended (released, or stopped
    /// by the user), a call without a usable id is refused as before: a Stop is not undone by the
    /// next call. Callers without a session, and ids of ended operations, are refused as before too.
    #[tokio::test]
    async fn r6_only_a_session_that_never_had_an_operation_is_attached_for() {
        let (_home, state) = fixture();
        browser(&state);
        let s = v2("lane-1", "ses_stopped");
        let op = call_tool_as(&state, &s, "browser_snapshot", json!({}))
            .await
            .operation_id
            .unwrap();
        assert_eq!(state.ops.abort_user(Some(&op)).len(), 1);
        assert_eq!(
            code(&call_tool_as(&state, &s, "browser_snapshot", json!({})).await),
            Some(ErrorCode::OperationRequired)
        );
        assert_eq!(
            code(
                &call_tool_as(
                    &state,
                    &s,
                    "browser_snapshot",
                    json!({"operationId":"anything"})
                )
                .await
            ),
            Some(ErrorCode::OperationInvalid)
        );
        assert_eq!(
            code(
                &call_tool_as(
                    &state,
                    &s,
                    "browser_navigate",
                    json!({"url":"https://example.test/"})
                )
                .await
            ),
            Some(ErrorCode::OperationRequired)
        );
        assert!(
            state.ops.all().is_empty(),
            "nothing was attached after the Stop"
        );
        // A caller without a session is not a conversation the Bridge can tell apart.
        assert_eq!(
            code(&call_tool_as(&state, &v1("lane-9"), "browser_snapshot", json!({})).await),
            Some(ErrorCode::OperationRequired)
        );
        assert_eq!(
            code(
                &call_tool_as(
                    &state,
                    &v1("lane-9"),
                    "browser_snapshot",
                    json!({"operationId":"op_01"})
                )
                .await
            ),
            Some(ErrorCode::OperationInvalid)
        );
        // The id of an ended operation never starts another, whoever sends it.
        let fresh = v2("lane-2", "ses_fresh");
        let ended = call_tool_as(
            &state,
            &fresh,
            "browser_snapshot",
            json!({"operationId":op}),
        )
        .await;
        assert!(
            matches!(
                code(&ended),
                Some(ErrorCode::OperationInvalid | ErrorCode::Cancelled)
            ),
            "{:?}",
            ended.error
        );
        assert!(state.ops.all().is_empty());
    }

    #[test]
    fn r4_a_new_tab_click_may_wait_for_its_page() {
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"s1f0e1","newTab":true,"waitFor":{"text":"이름"}})
            )
            .is_ok()
        );
        assert!(
            validate_action(
                "browser_click",
                &json!({"ref":"s1f0e1","newTab":true,"waitFor":{}})
            )
            .is_err(),
            "the conditions are still checked"
        );
        assert!(validate_action("browser_wait", &json!({"waitFor":{"text":"x"}})).is_err());
    }

    #[tokio::test]
    async fn r5_close_names_another_tab_of_the_operation() {
        let (_home, state) = fixture();
        let sent = browser(&state);
        let op = state.ops.attach(1, "A").unwrap();
        state.ops.add_tab(&op.id, 2).unwrap();
        let closed = call_tool(
            &state,
            "browser_tabs",
            json!({"action":"close","operationId":op.id,"tabId":2}),
        )
        .await;
        assert!(closed.ok, "{:?}", closed.error);
        assert!(
            sent.lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.tabs.close" && params["tabId"] == 2)
        );
        let now = state.ops.check_active(&op.id).unwrap();
        assert_eq!(
            (now.current_tab, now.tabs.clone()),
            (1, vec![1]),
            "the current tab is unchanged"
        );
        assert_eq!(
            (
                closed.data["tabId"].as_i64(),
                closed.data["currentTab"].as_i64()
            ),
            (Some(2), Some(1))
        );
        let foreign = call_tool(
            &state,
            "browser_tabs",
            json!({"action":"close","operationId":op.id,"tabId":7}),
        )
        .await;
        assert_eq!(code(&foreign), Some(ErrorCode::InvalidParams));
        assert!(
            foreign
                .error
                .unwrap()
                .message
                .contains("does not belong to this operation")
        );
        assert!(
            !sent
                .lock()
                .unwrap()
                .iter()
                .any(|(method, params)| method == "browser.tabs.close" && params["tabId"] == 7)
        );
        assert!(
            call_tool(
                &state,
                "browser_tabs",
                json!({"action":"close","operationId":op.id,"tabId":1})
            )
            .await
            .ok,
            "naming the current tab closes it as before"
        );
    }
}
