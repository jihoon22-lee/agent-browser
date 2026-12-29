//! Batched multi-step browser tool execution (`browser_batch`).
use super::{
    Caller, Executed, FOLLOW_UP_MAX_ELEMENTS, FOLLOW_UP_TIMEOUT, HANDOFF_WAIT, ToolOutcome,
    fields_hint,
    find::{self, Listing},
    observe_shown, run_with_budget, unlisted_offset, unobserved_follow_up,
    validate::{invalid, validate, validate_action, without_null_options},
};
use crate::mcp::tools;
use crate::rpc::{ErrorCode, Retry, RpcError};
use crate::server::{conn::ServerState, registry::CommandClass};
use serde_json::{Value, json};
use std::time::Duration;

/// A step written the way a tool call is, `{tool, arguments: {...}}`: the nested arguments become the
/// step's own, without replacing any it already has. Anything else under those names is left for
/// validation to refuse.
fn unnested(mut step: Value) -> Value {
    let Some(fields) = step.as_object_mut() else {
        return step;
    };
    for key in ["arguments", "args"] {
        if !fields.get(key).is_some_and(Value::is_object) {
            continue;
        }
        let Some(Value::Object(nested)) = fields.remove(key) else {
            continue;
        };
        for (name, value) in nested {
            fields.entry(name).or_insert(value);
        }
    }
    step
}

/// The tools a batch step may name. The schema leaves `tool` a free string so the names models reach
/// for (`check`, `browser_fill`) arrive here to be read; the Code Mode guide lists these.
pub(crate) const BATCH_TOOLS: [&str; 10] = [
    "click", "fill", "select", "press", "scroll", "wait", "snapshot", "extract", "navigate", "tabs",
];
const MAX_STEPS: usize = 20;
/// Steps whose answer is what the model asked for: their `data` stays in the step.
const READS: [&str; 3] = ["browser_snapshot", "browser_extract", "browser_wait"];

#[derive(Clone, Copy)]
pub(super) struct Limits {
    /// No new step starts after this.
    pub start_by: Duration,
    /// Hard cap for the steps, finds and hold waits; the attached snapshot comes after it.
    pub budget: Duration,
}
pub(super) const LIMITS: Limits = Limits {
    start_by: Duration::from_secs(45),
    budget: Duration::from_secs(75),
};
/// Step data a result carries. With the steps' own fields and an attached snapshot (1500 characters,
/// 40 elements) it stays under MAX_TOOL_TEXT_BYTES, so the MCP layer never replaces a batch that ran actions.
pub(super) const STEP_DATA_BYTES: usize = 26_000;
/// A step running past the budget is stopped this much later: a step's own timeout answers first.
const OVERRUN: Duration = Duration::from_secs(1);

pub(super) async fn run_batch(state: &ServerState, caller: &Caller, args: &Value) -> ToolOutcome {
    run_batch_within(state, caller, args, LIMITS).await
}

/// Any of these names an element the model saw before the batch: after a page change it may point elsewhere.
fn uses_ref(args: &Value) -> bool {
    ["ref", "toRef", "refGone", "frameRef"]
        .iter()
        .any(|key| args.get(*key).is_some_and(|v| !v.is_null()))
}

/// The page the model last saw is gone: a navigation, a tab change, or a click or key that changed it.
fn changed_page(name: &str, args: &Value, outcome: &ToolOutcome) -> bool {
    outcome.verified["urlChanged"] == true
        || outcome.data["currentTab"].is_number()
        || (outcome.ok
            && (name == "browser_navigate"
                || (name == "browser_tabs"
                    && matches!(args["action"].as_str(), Some("new" | "switch" | "close")))))
        || (name != "browser_fill"
            && name != "browser_select"
            && (outcome.verified["domChanged"] == true
                || outcome.verified["expectationMet"] == true))
}

/// Each step runs exactly as its own tool would (checks, hold wait, gate), without follow-up reads.
/// After a page change the batch goes on only with steps that name no ref; `find` targets are resolved
/// on the page as it now is.
pub(super) async fn run_batch_within(
    state: &ServerState,
    caller: &Caller,
    args: &Value,
    limits: Limits,
) -> ToolOutcome {
    const NAME: &str = "browser_batch";
    let op_id = args["operationId"].as_str().unwrap_or_default().to_string();
    let reject = |message: String| ToolOutcome::rejected(NAME, Some(&op_id), invalid(message));
    let steps = args["steps"].as_array().cloned().unwrap_or_default();
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return reject(format!("steps must list 1 to {MAX_STEPS} actions"));
    }
    let mut planned = vec![];
    // Every step is checked before the first runs: a batch never stops on a typo halfway through.
    for (index, step) in steps.iter().enumerate() {
        let n = index + 1;
        // The names models reach for: a checkbox is "checked", text is "typed".
        let (tool, checked) = match step["tool"]
            .as_str()
            .map(|tool| tool.trim_start_matches("browser_"))
        {
            Some("check") => (Some("select"), Some(true)),
            Some("uncheck") => (Some("select"), Some(false)),
            Some("type") => (Some("fill"), None),
            other => (other, None),
        };
        let Some(tool) = tool.filter(|tool| BATCH_TOOLS.contains(tool)) else {
            let given = step["tool"]
                .as_str()
                .map(|tool| format!(" (not `{}`)", tool.chars().take(40).collect::<String>()))
                .unwrap_or_default();
            return reject(format!(
                "step {n} needs tool click, fill, select, press, scroll, wait, snapshot, extract, navigate or tabs{given}"
            ));
        };
        let name = format!("browser_{tool}");
        let mut step_args = without_null_options(&name, unnested(step.clone()));
        let Some(fields) = step_args.as_object_mut() else {
            return reject(format!("step {n} must be an object"));
        };
        fields.remove("tool");
        fields.insert("operationId".into(), json!(op_id));
        if let Some(checked) = checked {
            fields.insert("checked".into(), json!(checked));
        }
        if tool == "tabs" {
            // An attach written as a step is a switch inside the batch's operation; without a tab
            // it names the tab the operation is already on.
            if fields.get("action").and_then(Value::as_str) == Some("attach") {
                fields.insert("action".into(), json!("switch"));
                if !fields.get("tabId").is_some_and(Value::is_i64)
                    && let Ok(op) = state.ops.check_active(&op_id)
                {
                    if op.current_tab_closed {
                        return reject(format!(
                            "step {n}: current tab is closed; pass an explicit tabId"
                        ));
                    }
                    fields.insert("tabId".into(), json!(op.current_tab));
                }
            }
            match fields.get("action").and_then(Value::as_str) {
                Some("new" | "switch" | "close") => {}
                Some("release") if n == steps.len() => {}
                Some("release") => {
                    return reject(format!(
                        "step {n}: release ends the operation, so only the last step may release"
                    ));
                }
                _ => {
                    return reject(format!(
                        "step {n}: tabs in a batch takes action new, switch, close or release"
                    ));
                }
            }
            if fields.contains_key("requestId") {
                return reject(format!(
                    "step {n}: tabs steps use the batch's operation; omit requestId"
                ));
            }
        }
        // A batch reads at the size of an attached snapshot unless the step asks for more.
        if tool == "snapshot" && !fields.contains_key("maxChars") {
            fields.insert("maxChars".into(), json!(1500));
            fields.insert("maxElements".into(), json!(FOLLOW_UP_MAX_ELEMENTS));
        }
        if tool == "snapshot" {
            fields.insert("settleMs".into(), json!(6000));
        }
        let Some(def) = tools::find(&name) else {
            return reject(format!("step {n}: unknown tool {name}"));
        };
        if let Err(error) =
            validate(&def.schema, &step_args).and_then(|_| validate_action(&name, &step_args))
        {
            return reject(format!("step {n}: {}", error.message));
        }
        planned.push((name, step_args));
    }
    let started = tokio::time::Instant::now();
    let deadline = started + limits.budget;
    let mut listing: Option<Listing> = None;
    let (mut ran, mut executed, mut stop, mut last) =
        (vec![], Executed::No, None::<&str>, None::<ToolOutcome>);
    let (mut changed_at, mut snapshot_at, mut bytes, mut no_target) =
        (None::<usize>, None::<usize>, 0usize, false);
    // The observation gate is lifted only by a snapshot the model receives in this result: the last
    // snapshot step whose data is kept (with the target it read), or the attached snapshot.
    let mut seen: Option<(crate::server::operation::Operation, Value)> = None;
    let step_caller = Caller {
        defer_observation: true,
        ..caller.clone()
    };
    for (index, (name, step_args)) in planned.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if index > 0 {
            if started.elapsed() > limits.start_by || remaining < Duration::from_secs(1) {
                stop = Some("time");
                break;
            }
            if changed_at.is_some() && uses_ref(step_args) {
                stop = Some("pageChanged");
                break;
            }
            // The user handled the browser, or a closed tab sent the operation back: the model looks
            // before anything changes the page. Reads go on; they do not count as that look.
            if tools::class_of(name, step_args) == CommandClass::Write
                && state
                    .ops
                    .check_active(&op_id)
                    .is_ok_and(|op| op.needs_observation)
            {
                stop = Some("observe");
                break;
            }
        }
        let target = state
            .ops
            .check_active(&op_id)
            .ok()
            .filter(|_| name == "browser_snapshot");
        let step = run_step(
            state,
            &step_caller,
            name,
            step_args,
            &mut listing,
            remaining,
        );
        let (mut outcome, resolved) = match tokio::time::timeout(remaining + OVERRUN, step).await {
            Ok(done) => done,
            Err(_) => (out_of_time(name, step_args, &op_id), Value::Null),
        };
        executed = match (executed, outcome.executed) {
            (Executed::Unknown, _) | (_, Executed::Unknown) => Executed::Unknown,
            (Executed::Yes, _) | (_, Executed::Yes) => Executed::Yes,
            _ => Executed::No,
        };
        // A standalone field action reports what the page kept. In a batch, the
        // model cannot inspect that answer before the next (possibly submitting) step.
        if outcome.ok
            && matches!(name.as_str(), "browser_fill" | "browser_select")
            && outcome.verified["matches"] == false
        {
            outcome.ok = false;
            outcome.error = Some(RpcError::new(
                ErrorCode::ElementNotInteractable, Retry::Never,
                format!("Step {} did not retain the requested value. Inspect its verification before continuing. Later steps did not run.", index + 1),
            ).with_details(json!({"executed":outcome.executed == Executed::Yes,"verificationMismatch":true})));
        }
        let dialog_pending = outcome.verified["dialogPending"] == true;
        if changed_page(name, step_args, &outcome) {
            changed_at = Some(index);
            listing = None;
        }
        if name == "browser_snapshot" && outcome.ok {
            snapshot_at = Some(index);
        }
        if name == "browser_tabs"
            && outcome.ok
            && (step_args["action"] == "release"
                || (step_args["action"] == "close" && !outcome.data["currentTab"].is_number()))
        {
            no_target = true;
        }
        let mut entry = json!({"step": index + 1, "tool": name, "ok": outcome.ok, "executed": outcome.executed, "verified": outcome.verified, "error": outcome.error});
        if !resolved.is_null() {
            entry["resolved"] = resolved;
        }
        let data = if READS.contains(&name.as_str())
            || matches!(name.as_str(), "browser_navigate" | "browser_tabs")
        {
            outcome.data.clone()
        } else {
            // An action's answer is in verified; what it opened or raised, or how it was read, stays with the step.
            let kept: serde_json::Map<String, Value> = [
                "openedTabs",
                "currentTab",
                "operationTabs",
                "dialog",
                "note",
            ]
            .iter()
            .filter_map(|key| {
                outcome
                    .data
                    .get(*key)
                    .map(|value| (key.to_string(), value.clone()))
            })
            .collect();
            if kept.is_empty() {
                Value::Null
            } else {
                Value::Object(kept)
            }
        };
        let mut over = false;
        if !data.is_null() {
            let size = data.to_string().len();
            over = bytes + entry.to_string().len() + size > STEP_DATA_BYTES;
            entry["data"] = if over {
                json!({"omitted": true, "bytes": size})
            } else {
                data
            };
        }
        bytes += entry.to_string().len();
        if let Some(target) = target.filter(|_| outcome.ok && !over) {
            seen = Some((target, outcome.data.clone()));
        }
        ran.push(entry);
        let ok = outcome.ok;
        last = Some(outcome);
        if !ok {
            stop = Some("failed");
            break;
        }
        if dialog_pending {
            stop = Some("dialogPending");
            break;
        }
        if over {
            stop = Some("outputLimit");
            break;
        }
    }
    let Some(last) = last else {
        return reject("batch ran no steps".into());
    };
    let completed = ran.len();
    let dialog_pending = stop == Some("dialogPending") || last.verified["dialogPending"] == true;
    let mut data = json!({"steps": ran});
    // The last action's own data (openedTabs, currentTab, operationTabs, dialog, nextStep, …); a read's is in its step.
    if !READS.contains(&planned[completed - 1].0.as_str())
        && let (Some(dst), Some(src)) = (data.as_object_mut(), last.data.as_object())
    {
        for (k, v) in src {
            if k != "steps" && k != "note" {
                dst.insert(k.clone(), v.clone());
            }
        }
    }
    let total = planned.len();
    let rest = if completed < total {
        format!(" Steps {}-{total} did not run.", completed + 1)
    } else {
        String::new()
    };
    match stop {
        Some("failed")
            if last.tool == "browser_click"
                && last.executed == Executed::No
                && last
                    .error
                    .as_ref()
                    .is_some_and(|e| e.details["highRisk"].is_string())
                && planned[completed - 1].1["mode"].as_str().unwrap_or("click") == "click" =>
        {
            data["note"] = json!(format!(
                "Confirmation required at step {completed}. This click did not run.{rest} Never repeat the batch or earlier steps. Use browser_click for this step alone to request confirmation."
            ));
        }
        Some("dialogPending") if completed < total => {
            data["note"] = json!(format!(
                "Stopped after step {completed}: a dialog opened.{rest} Handle the dialog with browser_dialog."
            ))
        }
        Some("pageChanged") => {
            data["note"] = json!(format!(
                "Stopped after step {completed}: the page changed and step {} names a ref from before.{rest} Use the returned snapshot; after a page change, name targets with find.",
                completed + 1
            ))
        }
        Some("observe") => {
            data["note"] = json!(format!(
                "Stopped after step {completed}: the user handled the browser or a closed tab sent the operation back.{rest} Review the returned snapshot before acting."
            ))
        }
        Some("time") => {
            data["note"] = json!(format!(
                "Stopped before step {}: time ran out.{rest} Take browser_snapshot first.",
                completed + 1
            ))
        }
        Some("outputLimit") => {
            data["note"] = json!(format!(
                "Stopped after step {completed}: the results reached the output limit, so its data was left out.{rest} Read that part in its own call."
            ))
        }
        _ => {}
    }
    let mut verified =
        json!({"completed": completed, "total": total, "pageChanged": changed_at.is_some()});
    if dialog_pending {
        verified["dialogPending"] = json!(true);
    }
    if let Some(reason) = stop.filter(|reason| *reason != "failed") {
        verified["stopped"] = json!(reason);
    }
    if last
        .error
        .as_ref()
        .is_some_and(|e| e.details["verificationMismatch"] == true)
    {
        verified["stopped"] = json!("verificationMismatch");
    }
    let stale = stop == Some("failed")
        && last
            .error
            .as_ref()
            .is_some_and(|error| error.code == ErrorCode::StaleElement);
    // One snapshot of the page as the batch left it, unless a snapshot step already read it.
    let unseen_change =
        changed_at.is_some_and(|changed| snapshot_at.is_none_or(|read| read < changed));
    // A batch that acted and then failed (an unmet waitFor, a wait that timed out, a name not found)
    // left a page the model has not seen: showing it saves the snapshot call that would follow.
    // Not after a Stop: nothing more is read for a stopped call.
    let acted_then_failed = stop == Some("failed")
        && executed == Executed::Yes
        && last
            .error
            .as_ref()
            .is_some_and(|error| error.code != ErrorCode::Cancelled);
    let attach = !dialog_pending
        && !no_target
        && (unseen_change || stale || acted_then_failed || stop == Some("observe"));
    let mut outcome = match last.error.filter(|_| stop == Some("failed")) {
        Some(error) => {
            let mut failed = ToolOutcome::failure(NAME, Some(&op_id), last.delivered, error);
            failed.executed = executed;
            failed.verified = verified;
            failed.data = data;
            failed
        }
        None => ToolOutcome::success(NAME, Some(&op_id), true, executed, verified, data),
    };
    let mut attached = None;
    if attach {
        match unobserved_follow_up(
            state,
            &op_id,
            unlisted_offset(outcome.error.as_ref()).filter(|_| stale),
        )
        .await
        {
            Ok((snapshot, target)) => {
                if let Some(hint) = fields_hint(&snapshot) {
                    outcome.data["hint"] = json!(hint);
                }
                outcome.data["snapshot"] = snapshot.clone();
                attached = Some((target, snapshot));
            }
            Err(error) => {
                outcome.data["snapshotError"] =
                    json!({ "code": error.code, "message": error.message })
            }
        }
        // The steps' results come first: a snapshot that would not fit is left for its own call, and
        // was not seen.
        if serde_json::to_string(&outcome).map_or(0, |text| text.len())
            > crate::mcp::MAX_TOOL_TEXT_BYTES
        {
            outcome.data["snapshot"] = Value::Null;
            if let Some(data) = outcome.data.as_object_mut() {
                data.remove("hint");
            }
            outcome.data["snapshotError"] = json!({"code": ErrorCode::InvalidParams, "tooLarge": true, "message": "The page snapshot did not fit beside the step results. Call browser_snapshot."});
            attached = None;
        }
    }
    for (target, shown) in seen.iter().chain(attached.iter()) {
        observe_shown(state, target, shown);
    }
    outcome
}

/// One step: `find` resolved against the batch's listing, then the tool itself. A resolved ref the page
/// no longer has (stale, nothing ran) is resolved again on a fresh listing and tried once more.
async fn run_step(
    state: &ServerState,
    caller: &Caller,
    name: &str,
    args: &Value,
    listing: &mut Option<Listing>,
    remaining: Duration,
) -> (ToolOutcome, Value) {
    let started = tokio::time::Instant::now();
    let left = || remaining.saturating_sub(started.elapsed());
    let mut planned = args.clone();
    // A wait gets the smaller of its own timeout and what is left (the Bridge adds 3 s to a wait).
    // A wait naming no condition is a pause, one second unless it says how long.
    if name == "browser_wait" {
        let pause = ![
            "text",
            "textGone",
            "refGone",
            "urlIncludes",
            "element",
            "elementGone",
            "ref",
        ]
        .iter()
        .any(|key| planned.get(*key).is_some_and(|v| !v.is_null()));
        let own = planned["timeoutMs"]
            .as_u64()
            .unwrap_or(if pause { 1000 } else { 5000 });
        let room = left()
            .saturating_sub(Duration::from_millis(3500))
            .as_millis() as u64;
        planned["timeoutMs"] = json!(own.min(room).max(100));
    }
    let op_id = planned["operationId"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let by_name = planned.get("find").is_some_and(Value::is_string);
    for attempt in 0..2 {
        let mut step_args = planned.clone();
        let mut resolved = Value::Null;
        if by_name {
            // The listing is read on the page as the user leaves it, not while they hold it.
            if let Err(error) = state
                .ops
                .wait_until_resumed(&op_id, HANDOFF_WAIT.min(left()))
                .await
            {
                return (
                    ToolOutcome::rejected(name, Some(&op_id), error),
                    Value::Null,
                );
            }
            let limit = FOLLOW_UP_TIMEOUT
                .min(left())
                .max(Duration::from_millis(500));
            match find::resolve(state, &op_id, name, &mut step_args, Some(listing), limit).await {
                Ok(found) => resolved = found,
                Err(failed) => return (*failed, Value::Null),
            }
        }
        let outcome = Box::pin(run_with_budget(
            state,
            caller,
            name,
            &step_args,
            false,
            Some(left()),
        ))
        .await;
        let stale = outcome.delivered
            && outcome.executed == Executed::No
            && outcome
                .error
                .as_ref()
                .is_some_and(|error| error.code == ErrorCode::StaleElement);
        if attempt == 0 && by_name && stale && left() > Duration::from_secs(1) {
            *listing = None;
            continue;
        }
        return (outcome, resolved);
    }
    unreachable!("the second attempt returns")
}

/// A step still running when the budget ran out: a write may have taken effect.
fn out_of_time(name: &str, args: &Value, op_id: &str) -> ToolOutcome {
    let error = if tools::class_of(name, args) == CommandClass::Write {
        RpcError::new(
            ErrorCode::ExecutionUnknown,
            Retry::Unsafe,
            "The batch ran out of time during this step, which may have run. Check the page before repeating it.",
        )
    } else {
        RpcError::new(
            ErrorCode::Timeout,
            Retry::Safe,
            "The batch ran out of time during this step.",
        )
    };
    ToolOutcome::failure(name, Some(op_id), true, error)
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod tests;
