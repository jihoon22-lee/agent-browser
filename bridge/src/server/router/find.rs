//! `find`: an action names its target by visible name instead of a ref. The Bridge reads the page's
//! element list and puts the matching element's ref into the arguments, so everything after that is the
//! ref path (document binding, identity checks, trusted input, verification).
use super::{ToolOutcome, finish, observation_required, queue_operation_tool};
use crate::rpc::{ErrorCode, Retry, RpcError};
use crate::server::{conn::ServerState, registry::CommandClass};
use serde_json::{Value, json};
use std::time::Duration;

/// The elements one snapshot listed, over all frames. `complete` is false when some were left out;
/// `top_complete` is true when frame 0 and all read frames were uncut (only child `frameErrors` exist).
#[derive(Debug, Clone, Default)]
pub(super) struct Listing {
    elements: Vec<Value>,
    complete: bool,
    top_complete: bool,
    top_document: Option<String>,
}

impl Listing {
    pub(super) fn from_snapshot(data: &Value) -> Self {
        let frames = data["frames"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let elements = frames
            .iter()
            .flat_map(|frame| frame["elements"].as_array().cloned().unwrap_or_default())
            .collect();
        let cut = |frame: &Value| {
            frame["elementsTruncated"] == true
                || frame["limits"]
                    .as_array()
                    .is_some_and(|limits| limits.iter().any(|l| l == "snapshot-size-limited"))
        };
        let child_errors_only = match &data["frameErrors"] {
            Value::Null => true,
            Value::Array(errors) => errors
                .iter()
                .all(|error| error["frameId"].as_u64().is_some_and(|id| id > 0)),
            _ => false,
        };
        let top_complete = child_errors_only
            && data["framesTruncated"] != true
            && !frames.iter().any(cut)
            && frames.iter().any(|f| f["frameId"] == 0);
        let complete = top_complete && data["frameErrors"].as_array().is_none_or(Vec::is_empty);
        Self {
            elements,
            complete,
            top_complete,
            top_document: frames
                .iter()
                .find(|f| f["frameId"] == 0)
                .and_then(|f| f["documentId"].as_str())
                .map(str::to_owned),
        }
    }
}

fn fold(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// What each tool can act on: fill types into text entry or sets a native slider, select chooses or checks.
fn acts_on(tool: &str, element: &Value) -> bool {
    let (role, tag) = (
        element["role"].as_str().unwrap_or_default(),
        element["tag"].as_str().unwrap_or_default(),
    );
    match tool {
        "browser_fill" => {
            matches!(role, "textbox" | "searchbox" | "spinbutton")
                || (role == "combobox" && tag != "select")
                || (role == "slider" && tag == "input")
        }
        "browser_select" => {
            tag == "select"
                || matches!(
                    role,
                    "checkbox"
                        | "radio"
                        | "switch"
                        | "menuitemcheckbox"
                        | "menuitemradio"
                        | "listbox"
                        | "combobox"
                )
        }
        _ => true,
    }
}

/// The one element `text` names for `tool`, else the error the model reads, with candidates.
pub(super) fn pick(listing: &Listing, tool: &str, text: &str) -> Result<Value, RpcError> {
    let wanted = fold(text);
    let enabled: Vec<&Value> = listing
        .elements
        .iter()
        .filter(|e| e["disabled"] != true && e["ref"].is_string())
        .collect();
    let name = |e: &Value| fold(e["name"].as_str().unwrap_or_default());
    let usable: Vec<&Value> = enabled
        .iter()
        .copied()
        .filter(|e| acts_on(tool, e))
        .collect();
    let exact: Vec<&Value> = usable
        .iter()
        .copied()
        .filter(|e| name(e) == wanted)
        .collect();
    let containing: Vec<&Value> = usable
        .iter()
        .copied()
        .filter(|e| name(e).contains(&wanted))
        .collect();
    let is_top_frame =
        |e: &Value| e["ref"].as_str().and_then(super::validate::element_frame) == Some("0");
    match (exact.as_slice(), containing.as_slice()) {
        ([one], _) if listing.complete || (listing.top_complete && is_top_frame(one)) => {
            Ok((*one).clone())
        }
        ([], [one]) if listing.complete => Ok((*one).clone()),
        ([one], _) | ([], [one]) => Err(not_found(
            "The search was incomplete. Confirm the intended element in a snapshot and pass its ref.".into(),
            &[*one],
        )),
        ([], []) => {
            // Something of another kind may carry the name (a label, the button next to the field).
            let elsewhere: Vec<&Value> = enabled
                .iter()
                .copied()
                .filter(|e| name(e).contains(&wanted))
                .collect();
            let missing = Err(not_found(
                format!(
                    "No enabled element {} \"{}\" was found and nothing ran. Use a ref from browser_snapshot{}.",
                    if tool == "browser_fill" || tool == "browser_select" {
                        "that this tool can act on is named"
                    } else {
                        "is named"
                    },
                    clip(text),
                    if elsewhere.is_empty() {
                        ""
                    } else {
                        ", or one of details.candidates"
                    }
                ),
                &elsewhere,
            ));
            if elsewhere.is_empty() {
                missing.map_err(|error| with_closest(error, listing, tool, text))
            } else {
                missing
            }
        }
        (many, _) if !many.is_empty() => Err(not_found(
            format!(
                "{} elements are named \"{}\" and nothing ran. Pass the ref of the one you mean from details.candidates.",
                many.len(),
                clip(text)
            ),
            many,
        )),
        (_, many) => Err(not_found(
            format!(
                "No element is named exactly \"{}\" and {} contain it; nothing ran. Pass the ref of the one you mean from details.candidates.",
                clip(text),
                many.len()
            ),
            many,
        )),
    }
}

fn clip(text: &str) -> String {
    text.chars().take(80).collect()
}

/// The distinct whole words of a name, case-insensitively.
fn words(text: &str) -> std::collections::HashSet<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// A refusal that found nothing, given the up to five listed elements `tool` can act on whose names
/// share the most words with `text` (ties in list order). Unchanged when no name shares a word.
fn with_closest(error: RpcError, listing: &Listing, tool: &str, text: &str) -> RpcError {
    let wanted = words(text);
    let mut scored: Vec<(usize, &Value)> = listing
        .elements
        .iter()
        .filter(|e| e["disabled"] != true && e["ref"].is_string() && acts_on(tool, e))
        .map(|e| {
            (
                words(e["name"].as_str().unwrap_or_default())
                    .intersection(&wanted)
                    .count(),
                e,
            )
        })
        .filter(|(shared, _)| *shared > 0)
        .collect();
    if scored.is_empty() {
        return error;
    }
    // A stable sort keeps list order among equal scores.
    scored.sort_by_key(|(shared, _)| std::cmp::Reverse(*shared));
    let closest: Vec<&Value> = scored.into_iter().map(|(_, e)| e).collect();
    not_found(
        format!("{} Closest names are in details.candidates.", error.message),
        &closest,
    )
}

/// Nothing matched and nothing near was listed: the refusal a wider listing may still improve.
fn bare_miss(error: &RpcError) -> bool {
    error.code == ErrorCode::ElementNotFound
        && error.details["candidates"]
            .as_array()
            .is_some_and(Vec::is_empty)
}

fn not_found(message: String, matches: &[&Value]) -> RpcError {
    let candidates: Vec<Value> = matches
        .iter()
        .take(5)
        .map(|e| {
            let mut c = json!({"ref": e["ref"], "role": e["role"], "name": e["name"]});
            if e["context"].is_string() {
                c["context"] = e["context"].clone();
            }
            c
        })
        .collect();
    RpcError::new(ErrorCode::ElementNotFound, Retry::Safe, message)
        .with_details(json!({"executed": false, "candidates": candidates}))
}

/// One unfiltered list of the page's elements: little text, as many elements as a snapshot gives.
/// `query` narrows to elements that mention the name, for a page whose full list was cut.
/// The read is not an observation: a write that needs the model to look at the page still does.
async fn read(
    state: &ServerState,
    op_id: &str,
    tool: &str,
    query: Option<&str>,
    timeout: Duration,
) -> Result<Listing, Box<ToolOutcome>> {
    let settle_ms = ((timeout.as_millis() as u64) / 2).min(6000);
    let mut params = serde_json::Map::from_iter([
        ("maxChars".into(), json!(200)),
        ("maxElements".into(), json!(150)),
        ("settleMs".into(), json!(settle_ms)),
        ("includeText".into(), json!(false)),
    ]);
    if let Some(query) = query {
        params.insert("query".into(), json!(clip(query)));
    }
    let queued = queue_operation_tool(
        state,
        op_id,
        "browser.snapshot",
        params,
        CommandClass::Read,
        timeout,
    )
    .map_err(|error| Box::new(ToolOutcome::rejected(tool, Some(op_id), error)))?;
    let origin = queued.origin.clone();
    let outcome = finish(
        state,
        tool,
        op_id,
        CommandClass::Read,
        &origin,
        queued.wait().await,
        false,
    );
    if outcome.ok {
        Ok(Listing::from_snapshot(&outcome.data))
    } else {
        Err(Box::new(outcome))
    }
}

/// Whether the page shows an enabled element of this name that `tool` acts on: one of them, or several.
pub(crate) async fn on_page(state: &ServerState, op_id: &str, tool: &str, name: &str) -> bool {
    let wanted = fold(name);
    let listing = read(state, op_id, tool, Some(name), super::FOLLOW_UP_TIMEOUT).await;
    listing.is_ok_and(|listing| {
        listing.elements.iter().any(|e| {
            let shown = fold(e["name"].as_str().unwrap_or_default());
            e["disabled"] != true && acts_on(tool, e) && shown.contains(&wanted)
        })
    })
}

/// Until v0.14 the name of a list inside its label went on with its choices, cut at 80 characters, and
/// so do the steps recorded of it.
fn formerly_named(element: &Value, wanted: &str) -> bool {
    let bare = |text: &str| fold(text).replace(' ', "");
    let name = bare(element["name"].as_str().unwrap_or_default());
    let choices = element["options"].as_array().into_iter().flatten();
    let left = choices
        .filter_map(Value::as_str)
        .fold(bare(wanted), |left, choice| {
            left.replacen(&bare(choice), "", 1)
        });
    let cut = wanted.chars().count() >= 79;
    !name.is_empty() && (left == name || (cut && left.starts_with(&name)))
}

/// Reads a page for a replay. `document`: the one its live check has seen.
async fn read_checked(
    state: &ServerState,
    op_id: &str,
    tool: &str,
    query: Option<&str>,
    document: Option<&str>,
) -> Result<Listing, Box<ToolOutcome>> {
    let listing = read(state, op_id, tool, query, super::FOLLOW_UP_TIMEOUT).await?;
    if document.is_some_and(|v| listing.top_document.as_deref() != Some(v)) {
        let changed = RpcError::new(
            ErrorCode::StaleElement,
            Retry::Never,
            "The document changed after the live page check.",
        );
        return Err(Box::new(ToolOutcome::failure(
            tool,
            Some(op_id),
            true,
            changed,
        )));
    }
    Ok(listing)
}

/// Replay constraints are private to the extension. Never fall back to a
/// different row (even a unique name) after the recorded row disappears.
pub(crate) async fn recorded_target(
    state: &ServerState,
    op_id: &str,
    tool: &str,
    name: &str,
    role: Option<&str>,
    context: Option<&str>,
    document: Option<&str>,
) -> Result<Value, Box<ToolOutcome>> {
    let mut listing = read_checked(state, op_id, tool, Some(name), document).await?;
    let reject = |err| Box::new(ToolOutcome::failure(tool, Some(op_id), true, err));
    let context = context.map(fold).filter(|s| !s.is_empty());
    let role = role.map(fold).filter(|s| !s.is_empty());
    if context.is_some() || role.is_some() {
        let whole = |listing: &Listing| match listing.complete {
            true => Ok(()),
            false => Err(reject(not_found(
                "Recorded target search was incomplete.".into(),
                &[],
            ))),
        };
        whole(&listing)?;
        let wanted = fold(name);
        let there = |e: &Value| {
            let row = fold(e["context"].as_str().unwrap_or_default());
            role.as_ref().is_none_or(|v| e["role"] == v.as_str())
                && context.as_ref().is_none_or(|v| {
                    *v == row || (!row.is_empty() && *v == format!("{row} {wanted}"))
                })
        };
        listing
            .elements
            .retain(|e| fold(e["name"].as_str().unwrap_or_default()) == wanted && there(e));
        if listing.elements.is_empty() && role.as_deref() == Some("combobox") {
            let all = read_checked(state, op_id, tool, None, document).await?;
            whole(&all)?;
            let mut lists = all.elements.iter().filter(|e| {
                e["disabled"] != true
                    && e["ref"].is_string()
                    && acts_on(tool, e)
                    && there(e)
                    && formerly_named(e, &wanted)
            });
            if let (Some(list), None) = (lists.next(), lists.next()) {
                return Ok(list["ref"].clone());
            }
        }
    }
    let candidate = pick(&listing, tool, name).map_err(reject)?;
    Ok(candidate["ref"].clone())
}

/// Replaces `find` in `args` with the ref it names and returns `{ref, role, name}` (Null without `find`).
/// A batch passes its `listing` so later finds reuse one read until the page changes; a listing kept
/// from an earlier step is read again once if it does not name the target (the step may have added it).
pub(super) async fn resolve(
    state: &ServerState,
    op_id: &str,
    tool: &str,
    args: &mut Value,
    listing: Option<&mut Option<Listing>>,
    timeout: Duration,
) -> Result<Value, Box<ToolOutcome>> {
    let Some(text) = args["find"].as_str().map(str::to_string) else {
        return Ok(Value::Null);
    };
    // A page the user handled must be looked at before changing it: say so without reading it here.
    match state.ops.check_active(op_id) {
        Ok(op) if op.needs_observation => {
            return Err(Box::new(ToolOutcome::rejected(
                tool,
                Some(op_id),
                observation_required(&op),
            )));
        }
        Err(error) => return Err(Box::new(ToolOutcome::rejected(tool, Some(op_id), error))),
        Ok(_) => {}
    }
    let started = tokio::time::Instant::now();
    let picked = match listing {
        // A single call reads only what mentions the name. When nothing does, the names nearest to it
        // are in an unfiltered read, made only if time is left; without it the refusal is as before.
        None => {
            let picked = pick(
                &read(state, op_id, tool, Some(&text), timeout).await?,
                tool,
                &text,
            );
            let left = timeout.saturating_sub(started.elapsed());
            match picked {
                Err(error) if bare_miss(&error) && left >= Duration::from_millis(500) => {
                    match read(state, op_id, tool, None, left).await {
                        Ok(full) => Err(with_closest(error, &full, tool, &text)),
                        Err(_) => Err(error),
                    }
                }
                picked => picked,
            }
        }
        Some(kept) => {
            let reused = kept.is_some();
            if !reused {
                *kept = Some(read(state, op_id, tool, None, timeout).await?);
            }
            let mut picked = match kept.as_ref() {
                Some(snap) => pick(snap, tool, &text),
                None => Err(RpcError::new(
                    ErrorCode::Internal,
                    Retry::Safe,
                    "Missing find snapshot",
                )),
            };
            let left_after_first = timeout.saturating_sub(started.elapsed());
            if picked.is_err()
                && reused
                && kept.as_ref().is_some_and(|snap| snap.complete)
                && left_after_first >= Duration::from_millis(500)
            {
                let fresh = read(state, op_id, tool, None, left_after_first).await?;
                picked = pick(&fresh, tool, &text);
                *kept = Some(fresh);
            }
            let left_for_query = timeout.saturating_sub(started.elapsed());
            if kept.as_ref().is_some_and(|snap| !snap.complete)
                && picked.is_err()
                && left_for_query >= Duration::from_millis(500)
            {
                picked = pick(
                    &read(state, op_id, tool, Some(&text), left_for_query).await?,
                    tool,
                    &text,
                );
            }
            // The read by query lists nothing near the name; the batch's own listing may.
            picked.map_err(|error| {
                if bare_miss(&error)
                    && let Some(snap) = kept.as_ref()
                {
                    with_closest(error, snap, tool, &text)
                } else {
                    error
                }
            })
        }
    };
    let element =
        picked.map_err(|error| Box::new(ToolOutcome::failure(tool, Some(op_id), true, error)))?;
    if let Some(fields) = args.as_object_mut() {
        fields.remove("find");
        fields.insert("ref".into(), element["ref"].clone());
    }
    Ok(json!({"ref": element["ref"], "role": element["role"], "name": element["name"]}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listing(elements: Value) -> Listing {
        Listing {
            elements: elements.as_array().unwrap().clone(),
            complete: true,
            top_complete: true,
            top_document: None,
        }
    }
    fn page() -> Listing {
        listing(json!([
            {"ref":"s1f0e1","role":"textbox","name":"이름","tag":"input"},
            {"ref":"s1f0e2","role":"checkbox","name":"약관 동의","tag":"input","checked":false},
            {"ref":"s1f0e3","role":"combobox","name":"크기","tag":"select","value":"작게"},
            {"ref":"s1f0e4","role":"button","name":"저장","tag":"button"},
            {"ref":"s1f0e5","role":"button","name":"저장 후 닫기","tag":"button"},
            {"ref":"s1f0e6","role":"link","name":"다음","tag":"a"},
            {"ref":"s1f0e7","role":"button","name":"삭제","tag":"button","context":"A-1001 삭제"},
            {"ref":"s1f0e8","role":"button","name":"삭제","tag":"button","context":"A-1002 삭제"},
            {"ref":"s1f0e9","role":"button","name":"보내기","tag":"button","disabled":true},
            {"ref":"s1f0e10","role":"combobox","name":"도시","tag":"input"},
            {"ref":"s1f2e1","role":"textbox","name":"카드 번호","tag":"input"},
        ]))
    }
    fn chosen(tool: &str, text: &str) -> String {
        pick(&page(), tool, text).unwrap()["ref"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn a_list_recorded_with_its_choices_in_the_name_is_still_known() {
        let list = |name: &str, options: Value| json!({"name": name, "role": "combobox", "options": options});
        let year = list("연도 기준", json!(["2025", "2026"]));
        assert!(formerly_named(&year, "연도 2025 2026 기준"));
        assert!(formerly_named(&year, "연도 20252026 기준"));
        // Another control, or a list that has changed since.
        assert!(!formerly_named(&year, "연도 기준별 합계"));
        assert!(!formerly_named(&year, "연도 2024 2025 기준"));
        assert!(!formerly_named(
            &json!({"name": "연도", "role": "textbox"}),
            "연도 2025"
        ));
        assert!(!formerly_named(&list("", json!(["2025"])), "2025"));

        let teams: Vec<String> = (0..20).map(|n| format!("총무 {n}팀")).collect();
        let long: String = format!("부서 {}", teams.join(" "))
            .chars()
            .take(80)
            .collect();
        assert!(formerly_named(&list("부서", json!(teams)), &long));
        assert!(!formerly_named(
            &list("부서", json!(teams)),
            "부서 총무 0팀 총무"
        ));
    }

    #[test]
    fn an_exact_name_wins_over_names_that_contain_it() {
        assert_eq!(chosen("browser_click", "저장"), "s1f0e4");
        assert_eq!(
            chosen("browser_click", "  저장\n후   닫기 "),
            "s1f0e5",
            "whitespace is folded"
        );
        assert_eq!(chosen("browser_click", "다음"), "s1f0e6");
    }

    #[test]
    fn matching_ignores_case_and_reaches_every_frame() {
        let mixed =
            listing(json!([{"ref":"s1f0e1","role":"button","name":"Sign In","tag":"button"}]));
        assert_eq!(
            pick(&mixed, "browser_click", "sign in").unwrap()["ref"],
            "s1f0e1"
        );
        assert_eq!(
            chosen("browser_fill", "카드 번호"),
            "s1f2e1",
            "an element of a child frame"
        );
    }

    #[test]
    fn select_accepts_the_same_aria_widgets_as_the_content_script() {
        for role in [
            "checkbox",
            "radio",
            "switch",
            "menuitemcheckbox",
            "menuitemradio",
            "listbox",
            "combobox",
        ] {
            let element = json!({"role":role,"tag":"div","name":"Widget","ref":"s1f0e1"});
            assert!(acts_on("browser_select", &element), "{role}");
        }
        assert!(!acts_on("browser_select", &json!({"role":"option"})));
    }

    #[test]
    fn each_tool_looks_only_at_what_it_can_act_on() {
        assert_eq!(chosen("browser_fill", "이름"), "s1f0e1");
        assert_eq!(
            chosen("browser_fill", "도시"),
            "s1f0e10",
            "a combobox that takes text"
        );
        assert!(
            pick(&page(), "browser_fill", "크기").is_err(),
            "a <select> takes no text"
        );
        assert_eq!(chosen("browser_select", "크기"), "s1f0e3");
        assert_eq!(
            chosen("browser_select", "약관"),
            "s1f0e2",
            "a checkbox, by the one name containing the text"
        );
        let missing = pick(&page(), "browser_fill", "저장").unwrap_err();
        assert_eq!(missing.code, ErrorCode::ElementNotFound);
        assert_eq!(
            missing.details["candidates"][0]["ref"], "s1f0e4",
            "what carries the name is offered"
        );
        let sliders = listing(json!([
            {"ref": "s1f0e1", "role": "slider", "tag": "input", "name": "용량", "value": "100", "min": "3", "max": "10000"},
            {"ref": "s1f0e2", "role": "slider", "tag": "div", "name": "밝기", "value": "40"},
        ]));
        assert_eq!(
            pick(&sliders, "browser_fill", "용량").unwrap()["ref"],
            "s1f0e1",
            "a native slider takes a number"
        );
        assert!(
            pick(&sliders, "browser_fill", "밝기").is_err(),
            "a drawn slider is moved by keys, not filled"
        );
    }

    #[test]
    fn a_single_containing_name_is_used_but_several_are_not() {
        assert_eq!(chosen("browser_click", "닫기"), "s1f0e5");
        let error = pick(&page(), "browser_click", "저").unwrap_err();
        assert!(error.message.contains("2 contain"), "{}", error.message);
        assert_eq!(error.details["candidates"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn several_exact_names_fail_with_their_rows_as_candidates() {
        let error = pick(&page(), "browser_click", "삭제").unwrap_err();
        assert_eq!(
            (error.code, error.retry),
            (ErrorCode::ElementNotFound, Retry::Safe)
        );
        assert_eq!(error.details["executed"], false);
        assert!(error.message.contains("2 elements"), "{}", error.message);
        assert_eq!(
            error.details["candidates"],
            json!([
            {"ref":"s1f0e7","role":"button","name":"삭제","context":"A-1001 삭제"},
            {"ref":"s1f0e8","role":"button","name":"삭제","context":"A-1002 삭제"}])
        );
        let many = listing(json!(
            (0..9)
                .map(|i| json!({"ref":format!("s1f0e{i}"),"role":"link","name":"보기","tag":"a"}))
                .collect::<Vec<_>>()
        ));
        assert_eq!(
            pick(&many, "browser_click", "보기").unwrap_err().details["candidates"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
    }

    #[test]
    fn nothing_matching_says_so_and_disabled_elements_never_match() {
        let none = pick(&page(), "browser_click", "결제").unwrap_err();
        assert!(
            none.message.contains("No enabled element") && none.details["candidates"] == json!([]),
            "{}",
            none.message
        );
        assert!(
            pick(&page(), "browser_click", "보내기").is_err(),
            "a disabled button is not a target"
        );
    }

    /// A name that matches nothing comes back with the listed names that share the most words with it.
    #[test]
    fn nothing_matching_offers_the_names_that_share_the_most_words() {
        let site = listing(json!([
            {"ref":"s1f0e1","role":"button","name":"Search hotels","tag":"button"},
            {"ref":"s1f0e2","role":"link","name":"Flight status","tag":"a"},
            {"ref":"s1f0e3","role":"button","name":"Search  FLIGHTS","tag":"button"},
            {"ref":"s1f0e4","role":"button","name":"Sign in","tag":"button"},
            {"ref":"s1f0e5","role":"button","name":"Search flights","tag":"button","disabled":true},
            {"ref":"s1f0e6","role":"textbox","name":"Search for a city","tag":"input"},
        ]));
        let error = pick(&site, "browser_click", "search for flights").unwrap_err();
        assert_eq!(
            (error.code, error.details["executed"].clone()),
            (ErrorCode::ElementNotFound, json!(false))
        );
        assert!(
            error
                .message
                .ends_with("Closest names are in details.candidates."),
            "{}",
            error.message
        );
        assert_eq!(
            error.details["candidates"],
            json!([
            {"ref":"s1f0e3","role":"button","name":"Search  FLIGHTS"},
            {"ref":"s1f0e6","role":"textbox","name":"Search for a city"},
            {"ref":"s1f0e1","role":"button","name":"Search hotels"}]),
            "most shared words first, then list order; never a disabled one"
        );
        let fill = pick(&site, "browser_fill", "city search box").unwrap_err();
        assert_eq!(
            fill.details["candidates"],
            json!([{"ref":"s1f0e6","role":"textbox","name":"Search for a city"}]),
            "only what the tool can act on"
        );
        let many = listing(json!((0..9).map(|i| json!({"ref":format!("s1f0e{i}"),"role":"link","name":format!("보기 {i}"),"tag":"a"})).collect::<Vec<_>>()));
        let five = pick(&many, "browser_click", "상세 보기").unwrap_err();
        assert_eq!(
            five.details["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["ref"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["s1f0e0", "s1f0e1", "s1f0e2", "s1f0e3", "s1f0e4"]
        );
        let none = pick(&site, "browser_click", "Checkout").unwrap_err();
        assert!(
            none.details["candidates"] == json!([]) && !none.message.contains("Closest"),
            "{}",
            none.message
        );
    }

    #[test]
    fn the_top_frame_exception_requires_an_actual_top_frame_ref_and_only_child_errors() {
        // "f0e" can be part of the base-36 snapshot id, before the real frame separator.
        let mut snapshot = json!({
            "frames": [
                {"frameId": 0, "elements": [{"ref":"sf0e1f0e1", "name":"Main"}]},
                {"frameId": 4, "elements": [{"ref":"sf0e1f4e1", "name":"Other"}]}
            ],
            "frameErrors": [{"frameId": 7}]
        });
        let listing = Listing::from_snapshot(&snapshot);
        assert!(pick(&listing, "browser_click", "Main").is_ok());
        assert!(pick(&listing, "browser_click", "Other").is_err());
        snapshot["frameErrors"] = json!([{"frameId": 0}]);
        assert!(pick(&Listing::from_snapshot(&snapshot), "browser_click", "Main").is_err());
        snapshot["frameErrors"] = json!([{}]);
        assert!(pick(&Listing::from_snapshot(&snapshot), "browser_click", "Main").is_err());
    }

    #[test]
    fn a_listing_knows_when_it_left_elements_out() {
        let full = json!({"frames":[{"frameId":0,"elements":[{"ref":"s1f0e1","name":"a"}],"elementsTruncated":false,"limits":[]},{"frameId":2,"elements":[{"ref":"s1f2e1","name":"b"}],"elementsTruncated":false,"limits":[]}],"framesTruncated":false,"frameErrors":[]});
        let read = Listing::from_snapshot(&full);
        assert!(read.complete && read.elements.len() == 2);
        for (pointer, value) in [
            ("/frames/1/elementsTruncated", json!(true)),
            ("/frames/0/limits", json!(["snapshot-size-limited"])),
            ("/framesTruncated", json!(true)),
            ("/frameErrors", json!([{"frameId":3}])),
        ] {
            let mut cut = full.clone();
            *cut.pointer_mut(pointer).unwrap() = value;
            assert!(!Listing::from_snapshot(&cut).complete, "{pointer}");
        }
        // Unreadable child iframe (frameErrors) still permits an exact unique match in uncut frame 0,
        // while truncated frame 0 still refuses.
        let mut with_ad_err = full.clone();
        *with_ad_err.pointer_mut("/frameErrors").unwrap() = json!([{"frameId": 3}]);
        let ad_listing = Listing::from_snapshot(&with_ad_err);
        assert!(!ad_listing.complete && ad_listing.top_complete);
        assert_eq!(
            pick(&ad_listing, "browser_click", "a").unwrap()["ref"],
            "s1f0e1"
        );
        let mut cut_top = full.clone();
        *cut_top.pointer_mut("/frames/0/elementsTruncated").unwrap() = json!(true);
        assert!(pick(&Listing::from_snapshot(&cut_top), "browser_click", "a").is_err());
    }
}
