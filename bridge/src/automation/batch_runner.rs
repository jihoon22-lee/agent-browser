//! Only one claim per job. The lease survives asynchronous tab creation and binds
//! cancellation to the actual browser operation before the first replay step.
use super::{
    batch::{BatchJob, BatchRowStatus as Status},
    batch_store::{Handle, busy, view},
    replay::{ReplayOutcome, ReplayRequest, run_protected},
    store::{invalid, truncate_utf8},
};
use crate::{
    MutexExt,
    rpc::{ErrorCode, Retry, RpcError},
    server::conn::ServerState,
};
use serde_json::{Value, json};

fn refresh(job: &mut BatchJob) {
    if job.status == "cancelled" {
        return;
    }
    if job
        .rows
        .iter()
        .any(|r| matches!(r.status, Status::PausedHandoff | Status::NeedsReview))
    {
        job.status = "paused".into();
    } else if !job
        .rows
        .iter()
        .any(|r| matches!(r.status, Status::Pending | Status::Running))
    {
        job.status = "completed".into();
    }
}

fn cancelled() -> RpcError {
    RpcError::new(
        ErrorCode::Cancelled,
        Retry::Never,
        "표 실행이 중단됐습니다.",
    )
}

pub(super) struct Claim {
    handle: Handle,
    generation: u64,
    index: usize,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut slot = self.handle.lock_or_recover();
        if slot.active == Some(self.generation) {
            slot.active = None;
            // Interrupted task: recover the durable claim as an unknown outcome.
            slot.job = None;
        }
    }
}

impl Claim {
    pub fn bind(&self, op: &str) -> Result<(), RpcError> {
        let mut slot = self.handle.lock_or_recover();
        if slot.active != Some(self.generation) {
            return Err(cancelled());
        }
        let job = slot.job.as_mut().ok_or_else(cancelled)?;
        if job.status == "cancelled" {
            return Err(cancelled());
        }
        job.active_operation_id = Some(op.into());
        Ok(())
    }
    fn finish(
        &self,
        out: &Result<ReplayOutcome, RpcError>,
        params: &Value,
        resuming: bool,
    ) -> Result<Value, RpcError> {
        let mut slot = self.handle.lock_or_recover();
        if slot.active != Some(self.generation) {
            return Err(cancelled());
        }
        let i = self.index;
        if slot.read()?.status != "cancelled" {
            slot.update(|job| {
                job.active_operation_id = None;
                let row = &mut job.rows[i];
                let (status, error) = match out {
                    Ok(res) => {
                        if let Some(tid) = res.tab_id {
                            job.tab_id = Some(tid);
                        }
                        row.audit_id.clone_from(&res.audit_id);
                        job.pending_handoff_id = res.handoff.as_ref().map(|h| h.id.clone());
                        match res.status.as_str() {
                            "ok" if res.audit_id.is_none() => {
                                (Status::Succeeded, Some(&res.summary))
                            }
                            "ok" => (Status::Succeeded, None),
                            "paused_handoff" => (Status::PausedHandoff, Some(&res.summary)),
                            "execution_unknown" => (Status::NeedsReview, Some(&res.summary)),
                            _ if res.completed_steps > 0 => {
                                (Status::NeedsReview, Some(&res.summary))
                            }
                            _ => (Status::Failed, Some(&res.summary)),
                        }
                    }
                    Err(e)
                        if matches!(e.code, ErrorCode::ExecutionUnknown | ErrorCode::Cancelled)
                            || (resuming && super::handoff::expired(e)) =>
                    {
                        job.pending_handoff_id = None;
                        (Status::NeedsReview, Some(&e.message))
                    }
                    Err(e) if resuming => (Status::PausedHandoff, Some(&e.message)),
                    Err(e) => (Status::Failed, Some(&e.message)),
                };
                row.status = status;
                row.error = error.map(|s| truncate_utf8(s, 1000).to_string());
                refresh(job);
                Ok(((), vec![i]))
            })?;
        }
        slot.active = None;
        let job = slot.read()?;
        let mut reply = json!({"batch":view(job,params),"rowIndex":i,"done":matches!(job.status.as_str(),"completed"|"cancelled")});
        if params["delta"] == true {
            let row = &job.rows[i];
            // The input columns belong to batch.get and may contain large cells.
            reply["row"] = json!({ "index": i, "status": row.status, "attempts": row.attempts,
                "error": row.error, "auditId": row.audit_id });
        } else if job.status != "cancelled"
            && let Ok(res) = out
        {
            reply["outcome"] = json!(res);
        }
        if let Err(e) = out {
            reply["error"] = json!(e.message);
        }
        Ok(reply)
    }
    pub fn resume(
        handle: Handle,
        index: usize,
        playbook: &str,
        handoff: &str,
    ) -> Result<(Self, bool), RpcError> {
        let mut slot = handle.lock_or_recover();
        if slot.active.is_some() {
            return Err(busy());
        }
        let allowed = slot.update(|job| {
            if job.status == "cancelled"
                || job.playbook_id != playbook
                || job.pending_handoff_id.as_deref() != Some(handoff)
                || job
                    .rows
                    .get(index)
                    .is_none_or(|r| r.status != Status::PausedHandoff)
            {
                return Err(invalid("이 행은 이어서 실행할 수 없습니다."));
            }
            job.rows[index].status = Status::Running;
            Ok((job.allow_unattended_write, vec![index]))
        })?;
        let generation = slot.read()?.revision;
        slot.active = Some(generation);
        drop(slot);
        Ok((
            Self {
                handle,
                generation,
                index,
            },
            allowed,
        ))
    }
    pub fn finish_resume(&self, out: &Result<ReplayOutcome, RpcError>) -> Result<(), RpcError> {
        self.finish(out, &json!({"delta":true}), true).map(|_| ())
    }
}

/// Close a stale approval without granting another action. Persist the row
/// first, so a crash during the second write cannot leave a runnable approval.
pub(super) fn abandon(handle: Handle, index: usize, handoff: &str) -> Result<(), RpcError> {
    let mut slot = handle.lock_or_recover();
    if slot.active.is_some() {
        return Err(busy());
    }
    let job = slot.read()?;
    if job.status == "cancelled"
        || job
            .pending_handoff_id
            .as_deref()
            .is_some_and(|id| id != handoff)
        || job
            .rows
            .get(index)
            .is_none_or(|r| r.status != Status::PausedHandoff)
    {
        return Ok(());
    }
    slot.update(|job| {
        job.pending_handoff_id = None;
        job.rows[index].status = Status::NeedsReview;
        job.rows[index].error = Some(
            "실행을 그만뒀습니다. 어디까지 처리됐는지 확인한 뒤 이 행을 건너뛰거나 다시 실행하세요.".into(),
        );
        refresh(job);
        Ok(((), vec![index]))
    })
}

pub(super) fn control(state: &ServerState, id: &str, params: &Value) -> Result<Value, RpcError> {
    let h = state.automation.batches.slot(id)?;
    let mut slot = h.lock_or_recover();
    let action = params["action"]
        .as_str()
        .ok_or_else(|| invalid("action is required"))?;
    if slot.active.is_some() && !matches!(action, "pause" | "cancel") {
        return Err(busy());
    }
    let job = slot.read()?;
    if job.status == "cancelled" {
        return Err(cancelled());
    }
    if action == "cancel"
        && let Some(id) = job.active_operation_id.as_deref()
    {
        // Stop before any disk write. The command enqueue and abort share the operation gate.
        state.abort_browser(Some(id));
    }
    slot.update(|job| {
        let mut changed = vec![];
        match action {
            "pause" => job.status = "paused".into(),
            "cancel" => {
                job.status = "cancelled".into();
                job.pending_handoff_id = None;
                job.active_operation_id = None;
                for r in &mut job.rows {
                    if matches!(r.status, Status::Running | Status::PausedHandoff) {
                        r.status = Status::NeedsReview;
                        r.error = Some("중단됨. 이미 처리된 내용이 있는지 확인하세요.".into());
                        changed.push(r.index);
                    }
                }
            }
            "resume" => {
                if job
                    .rows
                    .iter()
                    .any(|r| matches!(r.status, Status::NeedsReview | Status::PausedHandoff))
                {
                    return Err(invalid("확인을 기다리는 행을 먼저 처리하세요."));
                }
                job.status = "running".into();
            }
            "retryFailed" => {
                for r in &mut job.rows {
                    if r.status == Status::Failed {
                        r.status = Status::Pending;
                        r.error = None;
                        changed.push(r.index);
                    }
                }
                job.status = "idle".into();
            }
            "reviewSkip" | "reviewRetry" => {
                let row = params["rowIndex"]
                    .as_u64()
                    .and_then(|i| job.rows.get_mut(i as usize))
                    .filter(|r| r.status == Status::NeedsReview)
                    .ok_or_else(|| invalid("확인이 필요한 행이 아닙니다."))?;
                row.status = if action == "reviewSkip" {
                    Status::Skipped
                } else {
                    Status::Pending
                };
                row.error = None;
                changed.push(row.index);
                job.status = "paused".into();
            }
            _ => return Err(invalid("Unknown batch action")),
        }
        refresh(job);
        Ok(((), changed))
    })?;
    Ok(json!({"batch":view(slot.read()?,params)}))
}

pub(super) async fn run_next(
    state: &ServerState,
    id: &str,
    params: &Value,
) -> Result<Value, RpcError> {
    let h = state.automation.batches.slot(id)?;
    let (claim, request) = {
        let mut slot = h.lock_or_recover();
        if slot.active.is_some() {
            return Err(busy());
        }
        let job = slot.read()?;
        let index = job.rows.iter().position(|r| r.status == Status::Pending);
        if matches!(job.status.as_str(), "paused" | "cancelled") || index.is_none() {
            return Ok(
                json!({"batch":view(job,params),"done":index.is_none()||job.status=="cancelled"}),
            );
        }
        let i = index.ok_or_else(|| invalid("No pending row"))?;
        let req = slot.update(|job| {
            let row = &mut job.rows[i];
            let mut variables = row.values.clone();
            for (key, col) in &job.column_map {
                if let Some(value) = row.values.get(col) {
                    variables.insert(key.clone(), value.clone());
                }
            }
            row.status = Status::Running;
            row.attempts = row.attempts.saturating_add(1);
            job.current_row = i;
            job.status = "running".into();
            Ok((
                ReplayRequest {
                    playbook_id: job.playbook_id.clone(),
                    variables,
                    unattended: true,
                    tab_id: params["tabId"].as_i64().or(job.tab_id),
                    allow_unattended_write: job.allow_unattended_write,
                    source: Some("batch".into()),
                    batch_id: Some(id.into()),
                    batch_row_index: Some(i),
                    ..Default::default()
                },
                vec![i],
            ))
        })?;
        let generation = slot.read()?.revision;
        slot.active = Some(generation);
        (
            Claim {
                handle: h.clone(),
                generation,
                index: i,
            },
            req,
        )
    };
    let out = run_protected(state, request, Some(&claim), None).await;
    claim.finish(&out, params, false)
}
