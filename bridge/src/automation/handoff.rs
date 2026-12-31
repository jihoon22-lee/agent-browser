//! Human-in-the-loop auto-handoff pause state (login expiry, 2FA/CAPTCHA, unapproved write, payment).
use super::store::{read_json, truncate_utf8, validate_id, write_json_atomic};
use super::{
    batch_runner::Claim,
    replay::{ReplayOutcome, ReplayRequest, run_protected, stopped_midway},
    scheduler::{self, RunOwner},
    store::invalid,
};
use crate::{
    MutexExt,
    rpc::{ErrorCode, RpcError},
    server::{conn::ServerState, now_ms},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HandoffReason {
    LoginRedirect,
    Captcha2fa,
    UnapprovedWrite,
    Payment,
    RepeatedFailure,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffPause {
    pub id: String,
    pub reason: HandoffReason,
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// All tabs of the run when it had more than `tab_id`, the one it began in first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tabs: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_row_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_step: Option<usize>,
    /// Inside repeatNext, odd offsets click Next and even offsets read the new page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_offset: Option<u8>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub resume_variables: BTreeMap<String, String>,
    #[serde(default)]
    pub playbook_revision: Option<u64>,
    #[serde(default)]
    pub document_id: Option<String>,
    #[serde(default)]
    pub browser_id: Option<String>,
    #[serde(default)]
    pub approve_step: bool,
    /// Identity of the inspected DOM node, never an authorization by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    /// Existing saved pauses were all resumed as unattended.
    #[serde(default)]
    pub manual: bool,
    #[serde(default)]
    pub close_tab_on_done: bool,
    /// The run may submit and change data without asking, as its schedule, watch or caller allowed.
    #[serde(default)]
    pub allow_unattended_write: bool,
    /// The schedule or watch that waits for this run, and what the run has read for it so far.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<RunOwner>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extracted: Vec<Value>,
    #[serde(default)]
    pub resuming: bool,
    pub created_at: u64,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<u64>,
}

impl HandoffPause {
    /// Nothing continues from here: drop what was kept for it.
    fn forget(&mut self) {
        self.resume_variables.clear();
        self.extracted.clear();
    }
    /// What pages wrote stays on disk, for the run that goes on. The question goes around without it.
    pub(super) fn hide_pages(&mut self) {
        self.extracted.clear();
        self.resume_variables
            .retain(|name, _| !name.starts_with("steps."));
    }
}

const MAX_HANDOFFS: usize = 60;

pub fn load_handoffs(path: &Path) -> Result<Vec<HandoffPause>, RpcError> {
    Ok(read_json::<Vec<HandoffPause>>(path)?.unwrap_or_default())
}

pub fn record_handoff(path: &Path, mut pause: HandoffPause) -> Result<HandoffPause, RpcError> {
    if pause.id.trim().is_empty() {
        pause.id = format!("ho-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    } else {
        pause.id = validate_id(&pause.id)?.to_string();
    }
    pause.title = truncate_utf8(pause.title.trim(), 160).to_string();
    pause.detail = truncate_utf8(pause.detail.trim(), 800).to_string();
    let mut list = load_handoffs(path)?;
    if list
        .iter()
        .any(|item| item.id == pause.id && !item.resolved)
    {
        return Err(invalid("이미 확인을 기다리는 실행입니다."));
    }
    list.retain(|item| item.id != pause.id);
    list.insert(0, pause.clone());
    while list.len() > MAX_HANDOFFS {
        let Some(i) = list.iter().rposition(|h| h.resolved) else {
            return Err(invalid(
                "확인을 기다리는 실행이 너무 많습니다. 자동화 탭에서 먼저 처리하세요.",
            ));
        };
        list.remove(i);
    }
    write_json_atomic(path, &list)?;
    Ok(pause)
}

pub fn resolve_handoff(
    path: &Path,
    id: &str,
    now_ms: u64,
) -> Result<Option<HandoffPause>, RpcError> {
    let id = validate_id(id)?;
    let mut list = load_handoffs(path)?;
    let mut updated = None;
    for item in &mut list {
        if item.id == id && !item.resolved && !item.resuming {
            item.resolved = true;
            item.resolved_at = Some(now_ms);
            updated = Some(item.clone());
            break;
        }
    }
    if updated.is_some() {
        write_json_atomic(path, &list)?;
    }
    Ok(updated)
}

/// A cancelled or deleted batch can no longer claim any of its approvals.
pub(super) fn retire_batch(state: &ServerState, batch_id: &str) -> Result<(), RpcError> {
    let mgr = &state.automation;
    let _lock = mgr.io_lock.lock_or_recover();
    let mut list = mgr.list_handoffs()?;
    let mut changed = false;
    for h in list
        .iter_mut()
        .filter(|h| !h.resolved && h.batch_id.as_deref() == Some(batch_id))
    {
        h.resolved = true;
        h.resolved_at = Some(now_ms());
        h.forget();
        changed = true;
    }
    if changed {
        write_json_atomic(&mgr.handoffs_path(), &list)?;
        super::emit_automation_event(state, serde_json::json!({"kind":"handoff.updated"}));
    }
    Ok(())
}

pub(super) fn close(
    mgr: &super::AutomationManager,
    id: &str,
    review: bool,
) -> Result<Option<HandoffPause>, RpcError> {
    let id = validate_id(id)?;
    let _lock = mgr.io_lock.lock_or_recover();
    if mgr.active_handoffs.lock_or_recover().contains(id) {
        return Err(invalid(
            "이어서 실행하는 중입니다. 결과를 확인한 다음 끝내세요.",
        ));
    }
    let mut list = mgr.list_handoffs()?;
    let Some(item) = list.iter_mut().find(|h| h.id == id && !h.resolved) else {
        return Ok(None);
    };
    if (item.resuming || item.playbook_id.is_some()) && !review {
        return Err(invalid("어디까지 처리됐는지 직접 확인한 뒤 끝내세요."));
    }
    if let (Some(batch), Some(index)) = (&item.batch_id, item.batch_row_index)
        && mgr.batches.get(batch, |_| ())?.is_some()
    {
        super::batch_runner::abandon(mgr.batches.slot(batch)?, index, id)?;
    }
    item.resuming = false;
    item.resolved = true;
    item.resolved_at = Some(now_ms());
    item.forget();
    let done = item.clone();
    write_json_atomic(&mgr.handoffs_path(), &list)?;
    Ok(Some(done))
}

struct ActiveApproval<'a> {
    manager: &'a super::AutomationManager,
    id: String,
}

impl Drop for ActiveApproval<'_> {
    fn drop(&mut self) {
        self.manager
            .active_handoffs
            .lock_or_recover()
            .remove(&self.id);
    }
}

/// Persist the reservation before acting. After an interrupted resume, do not offer
/// the same approval a second time without an explicit review.
fn reserve<'a>(
    state: &'a ServerState,
    id: &str,
) -> Result<(HandoffPause, ActiveApproval<'a>), RpcError> {
    let mgr = &state.automation;
    let _lock = mgr.io_lock.lock_or_recover();
    let mut list = mgr.list_handoffs()?;
    let h = list
        .iter_mut()
        .find(|h| h.id == id && !h.resolved && !h.resuming)
        .ok_or_else(|| invalid("이미 처리했거나 이어서 실행하는 중입니다."))?;
    if h.playbook_id.is_none()
        || h.tab_id.is_none()
        || h.resume_step.is_none()
        || h.playbook_revision.is_none()
        || h.browser_id.is_none()
        || h.browser_id != state.registry.selected_client()
    {
        return Err(invalid(
            "기다리는 동안 탭이나 플레이북이 바뀌었습니다. 확인한 뒤 다시 실행하세요.",
        ));
    }
    h.resuming = true;
    let copy = h.clone();
    write_json_atomic(&mgr.handoffs_path(), &list)?;
    mgr.active_handoffs.lock_or_recover().insert(id.to_string());
    Ok((
        copy,
        ActiveApproval {
            manager: mgr,
            id: id.to_string(),
        },
    ))
}

/// These failures permanently invalidate the approved target. A login that
/// is still waiting or a temporarily busy browser can use the original pause.
pub(super) fn expired(error: &RpcError) -> bool {
    matches!(
        error.code,
        ErrorCode::TabNotFound | ErrorCode::TabClosed | ErrorCode::StaleElement
    )
}

pub(super) async fn resume(state: &ServerState, id: &str) -> Result<ReplayOutcome, RpcError> {
    let (h, _approval) = reserve(state, validate_id(id)?)?;
    let out = async {
        let mut req = ReplayRequest {
            playbook_id: h
                .playbook_id
                .clone()
                .ok_or_else(|| invalid("Missing playbook"))?,
            tab_id: h.tab_id,
            unattended: !h.manual,
            close_tab_on_done: h.close_tab_on_done,
            resume_from_step: h.resume_step.ok_or_else(|| invalid("Missing step"))?,
            batch_id: h.batch_id.clone(),
            batch_row_index: h.batch_row_index,
            variables: h.resume_variables.clone(),
            allow_unattended_write: h.allow_unattended_write
                && match &h.owner {
                    Some(owner) => scheduler::may_still_write(state, owner)?,
                    None => true,
                },
            owner: h.owner.clone(),
            source: Some("handoff".into()),
            ..Default::default()
        };
        let claim = if let (Some(bid), Some(i)) = (&h.batch_id, h.batch_row_index) {
            let (claim, allowed) = Claim::resume(
                state.automation.batches.slot(bid)?,
                i,
                &req.playbook_id,
                &h.id,
            )?;
            req.allow_unattended_write = allowed;
            Some(claim)
        } else {
            None
        };
        let out = run_protected(state, req, claim.as_ref(), Some(&h)).await;
        if let Some(c) = claim {
            c.finish_resume(&out)?;
        }
        out
    }
    .await;
    let uncertain = matches!(&out,Err(e) if e.code==ErrorCode::ExecutionUnknown)
        || matches!(&out,Ok(r) if r.status=="execution_unknown");
    // A returned outcome has consumed this pause. A successor (or a row
    // awaiting review) owns any remaining work. Only pre-dispatch errors
    // such as a missing login can keep the same handoff open.
    let resolved = out.is_ok()
        || matches!(&out, Err(e) if expired(e) || stopped_midway(e))
        || (h.batch_id.is_some()
            && matches!(&out, Err(e) if matches!(e.code, ErrorCode::Cancelled | ErrorCode::ExecutionUnknown)));
    {
        let mgr = &state.automation;
        let _lock = mgr.io_lock.lock_or_recover();
        let mut list = mgr.list_handoffs()?;
        if let Some(saved) = list.iter_mut().find(|h| h.id == id) {
            saved.resuming = uncertain && !resolved;
            saved.resolved |= resolved;
            if resolved {
                saved.forget();
            }
            saved.resolved_at = saved.resolved.then(now_ms);
            write_json_atomic(&mgr.handoffs_path(), &list)?;
        }
    }
    super::emit_automation_event(state, serde_json::json!({"kind":"handoff.updated","id":id}));
    match &h.owner {
        Some(owner) if resolved => scheduler::finish_resumed(state, owner, out).await,
        _ => out,
    }
}
