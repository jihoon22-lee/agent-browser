//! Asking the user to confirm an action the browser refused, for MCP clients that can ask
//! (2026-07-28 input-required retry; measured on OpenCode 2.4.5 and 2.5.1).
//!
//! The following refusals can be confirmed: closing a tab whose form was edited, leaving a page
//! through a leave-page dialog this request caused, and an optional high-risk submit/delete click
//! when the user enabled high-risk pre-confirmation. Serve tells the browser it may mark such a
//! refusal (`mayConfirm`) only for a call of the open panel request from a client that can ask.
//! The refusal and the facts the browser refused on are kept under a random single-use handle; the
//! MCP proxy asks the user and the client calls again with the handle and the answer. Only an
//! accepted answer for the same call on the same page runs it again, with just that check lifted
//! (`userConfirmed`). Any other answer gets the stored refusal and runs nothing.
use super::router::ToolOutcome;
use crate::MutexExt;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// OpenCode keeps an unanswered form open for more than 150 s. A later answer finds the handle
/// gone: it confirms nothing and the call runs as a new one.
pub const TTL: Duration = Duration::from_secs(10 * 60);
const MAX_PENDING: usize = 64;

/// What a confirmation is bound to: the same caller, panel request, operation, page and call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Key {
    pub runtime: Option<String>,
    pub session: Option<String>,
    pub request: String,
    pub operation: String,
    pub generation: u64,
    pub tab: i64,
    pub target_epoch: u64,
    pub tool: String,
    /// The call's arguments as the client sent them, with object keys sorted.
    pub arguments: String,
}

/// A refusal waiting for the user's answer.
pub struct Pending {
    pub key: Key,
    /// What the model sees if the user does not accept.
    pub refusal: ToolOutcome,
    /// The browser's marker: the kind and the facts it refused on, sent back once confirmed.
    pub marker: Value,
}

/// The answer a retried call carries.
#[derive(Clone, Debug)]
pub struct Answer {
    pub handle: String,
    pub accepted: bool,
}

#[derive(Default)]
pub struct Confirmations(Mutex<HashMap<String, (Pending, Instant)>>);

impl Confirmations {
    /// Only the paired Extension needs to correlate OpenCode's project-wide
    /// forms. Never return handles, caller arguments, or the refusal itself.
    pub(super) fn pending_for(&self, ops: &super::operation::OperationGate, client: &str) -> Value {
        let now = Instant::now();
        let candidates: Vec<_> = self
            .0
            .lock_or_recover()
            .values()
            .filter(|(_, minted)| now.saturating_duration_since(*minted) < TTL)
            .map(|(p, _)| {
                let k = &p.key;
                (
                    k.request.clone(),
                    k.operation.clone(),
                    k.generation,
                    k.tab,
                    k.target_epoch,
                    k.tool.clone(),
                    question(&p.marker),
                )
            })
            .collect();
        let pending: Vec<_> = candidates
            .into_iter()
            .filter_map(
                |(request, operation, generation, tab, epoch, tool, message)| {
                    let bound = ops.request_binding(&request)?;
                    if bound.client != client || bound.operation.as_ref() != Some(&operation) {
                        return None;
                    }
                    let op = ops.check_active(&operation).ok()?;
                    (op.client_id == client
                        && op.generation == generation
                        && op.current_tab == tab
                        && op.target_epoch == epoch
                        && !op.current_tab_closed)
                        .then(|| json!({"requestId":request,"tool":tool,"message":message}))
                },
            )
            .collect();
        json!({"pending":pending})
    }

    pub fn mint(&self, pending: Pending) -> String {
        self.mint_at(pending, Instant::now())
    }

    fn mint_at(&self, pending: Pending, now: Instant) -> String {
        let handle = format!("cfm_{}", uuid::Uuid::new_v4().simple());
        let mut all = self.0.lock_or_recover();
        all.retain(|_, (_, minted)| now.saturating_duration_since(*minted) < TTL);
        while all.len() >= MAX_PENDING {
            let Some(oldest) = all
                .iter()
                .min_by_key(|(_, (_, minted))| *minted)
                .map(|(handle, _)| handle.clone())
            else {
                break;
            };
            all.remove(&oldest);
        }
        all.insert(handle.clone(), (pending, now));
        handle
    }

    /// Takes the pending refusal for this handle: each handle is honoured at most once.
    pub fn redeem(&self, handle: &str) -> Option<Pending> {
        self.redeem_at(handle, Instant::now())
    }

    fn redeem_at(&self, handle: &str, now: Instant) -> Option<Pending> {
        let (pending, minted) = self.0.lock_or_recover().remove(handle)?;
        (now.saturating_duration_since(minted) < TTL).then_some(pending)
    }
}

/// The refusals a user can confirm, and the tool each belongs to.
pub fn kind_fits(marker: &Value, tool: &str) -> bool {
    matches!(
        (marker["kind"].as_str(), tool),
        (Some("closeUnsaved"), "browser_tabs")
            | (Some("leavePage"), "browser_dialog")
            | (Some("highRiskClick"), "browser_click")
    )
}

/// Calls whose refusal may be offered: they ran nothing, so running them again cannot repeat an effect.
pub fn confirmable_call(tool: &str, args: &Value) -> bool {
    match tool {
        "browser_tabs" => args["action"] == "close",
        "browser_dialog" => args["action"] == "respond" && args["accept"] == true,
        "browser_click" => {
            (args["mode"].is_null() || args["mode"] == "click") && args["newTab"] != true
        }
        _ => false,
    }
}

/// Takes the browser's marker out of a refusal, so the model sees the refusal it always saw.
pub fn take_marker(outcome: &mut ToolOutcome) -> Option<Value> {
    let error = outcome.error.as_mut()?;
    let details = error.details.as_object_mut()?;
    let marker = details.remove("confirm");
    if details.is_empty() {
        error.details = Value::Null;
    }
    marker.filter(Value::is_object)
}

/// The arguments in a form that does not depend on the order the client wrote the keys in.
pub fn canonical(value: &Value) -> String {
    fn sorted(value: &Value) -> Value {
        match value {
            Value::Object(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                Value::Object(
                    keys.into_iter()
                        .map(|key| (key.clone(), sorted(&map[key])))
                        .collect(),
                )
            }
            Value::Array(items) => Value::Array(items.iter().map(sorted).collect()),
            other => other.clone(),
        }
    }
    sorted(value).to_string()
}

/// The site of an HTTP(S) address, without its path, query or credentials.
fn site(url: &str) -> Option<&str> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    (!host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b)))
    .then_some(host)
}

/// A page-provided button label is displayed as a short quoted value only. Never
/// let a title, a dialog body, a second line or a direction override become a prompt.
fn button_name(marker: &Value) -> String {
    let Some(label) = marker["name"].as_str() else {
        return String::new();
    };
    let text: String = label
        .chars()
        .take(80)
        .map(|ch| {
            if ch.is_control()
                || matches!(ch, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '「' | '」')
            {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let name = text.trim();
    if name.is_empty() {
        return String::new();
    }
    format!(" (페이지에 표시된 이름 「{name}」)")
}

/// The question is constructed by the Bridge. Only the host is shown from a URL.
pub fn question(marker: &Value) -> String {
    let site = marker["url"].as_str().and_then(site);
    match marker["kind"].as_str() {
        Some("leavePage") => match site {
            Some(site) => format!("AgentBrowser가 {site} 페이지를 나가려고 합니다. 페이지가 나가기 전에 확인을 요청했고, 나가면 저장하지 않은 내용이 사라질 수 있습니다. 페이지를 나갈까요?"),
            None => "AgentBrowser가 이 페이지를 나가려고 합니다. 페이지가 나가기 전에 확인을 요청했고, 나가면 저장하지 않은 내용이 사라질 수 있습니다. 페이지를 나갈까요?".into(),
        },
        Some("highRiskClick") => {
            let action = match marker["risk"].as_str() {
                Some("delete") => "삭제·제거 성격의 버튼",
                _ => "제출·결제 성격의 버튼",
            };
            let host = site.unwrap_or("이");
            let label = button_name(marker);
            format!("AgentBrowser가 {host} 페이지에서 {action}{label}을 클릭하려고 합니다. 이 클릭을 한 번 허용할까요?")
        }
        _ => match site {
            Some(site) => format!("AgentBrowser가 {site} 탭을 닫으려고 합니다. 이 탭에는 저장하지 않은 입력이 있을 수 있고, 닫으면 사라집니다. 탭을 닫을까요?"),
            None => "AgentBrowser가 이 탭을 닫으려고 합니다. 이 탭에는 저장하지 않은 입력이 있을 수 있고, 닫으면 사라집니다. 탭을 닫을까요?".into(),
        },
    }
}

/// What the proxy needs to ask: the handle to send back and the question. Never shown to the model.
pub fn offer(handle: &str, marker: &Value) -> Value {
    json!({"handle": handle, "message": question(marker)})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{ErrorCode, Retry, RpcError};

    fn key(tool: &str) -> Key {
        Key {
            runtime: None,
            session: Some("ses_a".into()),
            request: "req".into(),
            operation: "op".into(),
            generation: 1,
            tab: 11,
            target_epoch: 0,
            tool: tool.into(),
            arguments: canonical(&json!({"action":"close"})),
        }
    }
    fn pending(tool: &str) -> Pending {
        let refusal = ToolOutcome::rejected(
            tool,
            None,
            RpcError::new(
                ErrorCode::ElementNotInteractable,
                Retry::Never,
                "preserve the tab",
            ),
        );
        Pending {
            key: key(tool),
            refusal,
            marker: json!({"kind":"closeUnsaved"}),
        }
    }

    #[test]
    fn a_handle_is_honoured_once() {
        let store = Confirmations::default();
        let handle = store.mint(pending("browser_tabs"));
        assert!(handle.starts_with("cfm_") && handle.len() > 20, "{handle}");
        assert_eq!(
            store.redeem(&handle).map(|p| p.key),
            Some(key("browser_tabs"))
        );
        assert!(
            store.redeem(&handle).is_none(),
            "a second presentation finds nothing"
        );
        assert!(store.redeem("cfm_made_up").is_none());
        assert_ne!(
            store.mint(pending("browser_tabs")),
            store.mint(pending("browser_tabs")),
            "handles are random"
        );
    }

    #[test]
    fn a_late_answer_finds_the_handle_gone() {
        let store = Confirmations::default();
        let start = Instant::now();
        let handle = store.mint_at(pending("browser_tabs"), start);
        assert!(
            store.redeem_at(&handle, start + TTL).is_none(),
            "expired at TTL"
        );
        let handle = store.mint_at(pending("browser_tabs"), start);
        assert!(
            store
                .redeem_at(&handle, start + TTL - Duration::from_secs(1))
                .is_some()
        );
        assert!(
            TTL > Duration::from_secs(150),
            "longer than OpenCode keeps a form open by default"
        );
    }

    #[test]
    fn the_store_keeps_only_the_newest_offers() {
        let store = Confirmations::default();
        let start = Instant::now();
        let first = store.mint_at(pending("browser_tabs"), start);
        for n in 1..=MAX_PENDING as u64 {
            store.mint_at(pending("browser_tabs"), start + Duration::from_millis(n));
        }
        assert!(store.redeem(&first).is_none(), "the oldest offer gave way");
        assert_eq!(store.0.lock().unwrap().len(), MAX_PENDING);
    }

    #[test]
    fn the_marker_is_taken_out_of_the_refusal() {
        let mut outcome = ToolOutcome::rejected(
            "browser_tabs",
            None,
            RpcError::new(ErrorCode::ElementNotInteractable, Retry::Never, "x").with_details(
                json!({"confirm":{"kind":"closeUnsaved","url":"https://a.example/"}}),
            ),
        );
        assert_eq!(
            take_marker(&mut outcome),
            Some(json!({"kind":"closeUnsaved","url":"https://a.example/"}))
        );
        assert!(
            outcome.error.as_ref().unwrap().details.is_null(),
            "an emptied details object is dropped, as before"
        );
        let mut kept = ToolOutcome::rejected(
            "browser_tabs",
            None,
            RpcError::new(ErrorCode::ElementNotInteractable, Retry::Never, "x")
                .with_details(json!({"executed":false,"confirm":"not an object"})),
        );
        assert_eq!(take_marker(&mut kept), None);
        assert_eq!(kept.error.unwrap().details, json!({"executed":false}));
    }

    #[test]
    fn only_a_refusal_that_ran_nothing_can_be_offered_and_only_for_its_own_tool() {
        assert!(confirmable_call("browser_tabs", &json!({"action":"close"})));
        assert!(!confirmable_call(
            "browser_tabs",
            &json!({"action":"attach"})
        ));
        assert!(confirmable_call(
            "browser_dialog",
            &json!({"action":"respond","accept":true})
        ));
        assert!(
            !confirmable_call(
                "browser_dialog",
                &json!({"action":"respond","accept":false})
            ),
            "staying on the page is not offered"
        );
        assert!(
            !confirmable_call("browser_batch", &json!({"steps":[]})),
            "a batch may have run earlier steps"
        );
        assert!(
            confirmable_call("browser_click", &json!({"ref":"e1"}))
                && confirmable_call("browser_click", &json!({"ref":"e1","mode":"click"}))
                && !confirmable_call("browser_click", &json!({"ref":"e1","mode":"hover"}))
                && !confirmable_call("browser_click", &json!({"ref":"e1","newTab":true}))
        );
        assert!(
            kind_fits(&json!({"kind":"closeUnsaved"}), "browser_tabs")
                && kind_fits(&json!({"kind":"leavePage"}), "browser_dialog")
                && kind_fits(&json!({"kind":"highRiskClick"}), "browser_click")
        );
        assert!(
            !kind_fits(&json!({"kind":"leavePage"}), "browser_tabs")
                && !kind_fits(&json!({"kind":"highRiskClick"}), "browser_tabs")
                && !kind_fits(&json!({"kind":"other"}), "browser_dialog")
        );
    }

    #[test]
    fn arguments_compare_whatever_the_key_order() {
        assert_eq!(
            canonical(&json!({"b":1,"a":{"d":2,"c":[{"f":1,"e":2}]}})),
            canonical(&json!({"a":{"c":[{"e":2,"f":1}],"d":2},"b":1}))
        );
        assert_ne!(
            canonical(&json!({"dialogId":"a"})),
            canonical(&json!({"dialogId":"b"}))
        );
    }

    #[test]
    fn the_question_uses_only_the_host_and_a_bounded_button_label() {
        let close = question(
            &json!({"kind":"closeUnsaved","url":"https://user:pw@shop.example:8443/cart?item=7#x"}),
        );
        assert!(
            close.contains("shop.example:8443") && close.contains("탭을 닫을까요"),
            "{close}"
        );
        assert!(
            !close.contains("user") && !close.contains("item") && !close.contains("cart"),
            "{close}"
        );
        let leave = question(&json!({"kind":"leavePage","url":"http://127.0.0.1:9000/a"}));
        assert!(
            leave.contains("127.0.0.1:9000") && leave.contains("페이지를 나갈까요"),
            "{leave}"
        );
        let high_risk = question(
            &json!({"kind":"highRiskClick","risk":"delete","name":"Delete draft","url":"https://shop.example/items/99?secret=1"}),
        );
        assert!(
            high_risk.contains("shop.example")
                && high_risk.contains("삭제·제거")
                && high_risk.contains("Delete draft")
                && !high_risk.contains("secret")
                && !high_risk.contains("items"),
            "{high_risk}"
        );
        let odd = question(&json!({"kind":"closeUnsaved","url":"https://evil.example\u{202e}/"}));
        assert!(
            !odd.contains('\u{202e}') && odd.contains("이 탭을"),
            "a host with unusual characters is left out: {odd}"
        );
        assert!(
            question(&json!({"kind":"closeUnsaved","url":"chrome://settings"})).contains("이 탭을")
        );
    }
}
