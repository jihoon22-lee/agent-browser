//! Bridge-driven unified scheduler (OpenCode v2, Pi, OMP), page watches, and execution inbox.
use super::{
    cron::{ScheduleTrigger, next_due_ms, validate_trigger},
    replay::{ReplayRequest, run_playbook_hybrid},
    store::{invalid, truncate_utf8, validate_id},
};
use crate::rpc::RpcError;
use crate::server::{conn::ServerState, now_ms};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

pub const MAX_INBOX_ITEMS: usize = 200;
const MISSED_THRESHOLD_MS: u64 = 120_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissedPolicy {
    #[default]
    Skip,
    RunOnce,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionIsolation {
    #[default]
    PerRun,
    Dedicated,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleJob {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub trigger: ScheduleTrigger,
    #[serde(default)]
    pub missed_policy: MissedPolicy,
    #[serde(default)]
    pub session_isolation: SessionIsolation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub variables: BTreeMap<String, String>,
    #[serde(default)]
    pub allow_unattended_write: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_due_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<u64>,
    #[serde(default)]
    pub last_status: String,
    #[serde(default)]
    pub last_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedicated_session_id: Option<String>,
    #[serde(default)]
    pub run_count: u64,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageWatch {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub url: String,
    #[serde(default = "default_interval")]
    pub interval_minutes: u32,
    #[serde(default)]
    pub condition: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub session_isolation: SessionIsolation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_checked_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_changed_at: Option<u64>,
    #[serde(default)]
    pub last_status: String,
    #[serde(default)]
    pub last_summary: String,
    #[serde(default)]
    pub trigger_count: u64,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxItem {
    pub id: String,
    /// `schedule`, `watch`, `handoff`, `batch`, `audit`, or `qa`.
    pub kind: String,
    pub title: String,
    pub summary: String,
    /// `info`, `ok`, `warn`, or `error`.
    pub severity: String,
    pub created_at: u64,
    #[serde(default)]
    pub read: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_interval() -> u32 {
    15
}

pub fn sanitize_schedule(mut job: ScheduleJob, now: u64) -> Result<ScheduleJob, RpcError> {
    if job.id.trim().is_empty() {
        job.id = format!("sch-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    } else {
        job.id = validate_id(&job.id)?.to_string();
    }
    job.name = truncate_utf8(job.name.trim(), 120).to_string();
    if job.name.is_empty() {
        return Err(invalid("schedule name is required"));
    }
    validate_trigger(&job.trigger)?;
    if job.playbook_id.as_deref().unwrap_or("").trim().is_empty() && job.prompt.trim().is_empty() {
        return Err(invalid("schedule requires either a playbookId or a prompt"));
    }
    job.prompt = truncate_utf8(job.prompt.trim(), 4000).to_string();
    if job.created_at == 0 {
        job.created_at = now;
    }
    job.updated_at = now;
    if job.enabled && job.next_due_at.is_none() {
        job.next_due_at = next_due_ms(&job.trigger, now)?;
    }
    Ok(job)
}

pub fn sanitize_watch(mut watch: PageWatch, now: u64) -> Result<PageWatch, RpcError> {
    if watch.id.trim().is_empty() {
        watch.id = format!("wch-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    } else {
        watch.id = validate_id(&watch.id)?.to_string();
    }
    watch.name = truncate_utf8(watch.name.trim(), 120).to_string();
    if watch.name.is_empty() {
        return Err(invalid("watch name is required"));
    }
    let url = watch.url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(invalid("watch url must start with http:// or https://"));
    }
    watch.url = truncate_utf8(url, 2000).to_string();
    if watch.interval_minutes == 0 || watch.interval_minutes > 1440 {
        return Err(invalid("intervalMinutes must be between 1 and 1440"));
    }
    watch.prompt = truncate_utf8(watch.prompt.trim(), 4000).to_string();
    if watch.created_at == 0 {
        watch.created_at = now;
    }
    watch.updated_at = now;
    Ok(watch)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduleAction {
    Run { job_id: String, late: bool },
    SkippedMissed { job_id: String, due_at: u64 },
}

/// Evaluates due jobs against `now_ms`. Never dispatches while Chrome is disconnected; when
/// Chrome reconnects, missed runs follow each job's `MissedPolicy` (`Skip` vs `RunOnce`).
pub fn evaluate_due_schedules(
    jobs: &mut [ScheduleJob],
    now: u64,
    browser_connected: bool,
) -> Vec<ScheduleAction> {
    if !browser_connected {
        return Vec::new();
    }
    let mut actions = Vec::new();
    for job in jobs.iter_mut() {
        if !job.enabled {
            continue;
        }
        let Some(due) = job.next_due_at else {
            continue;
        };
        if due > now {
            continue;
        }
        let missed = now.saturating_sub(due) > MISSED_THRESHOLD_MS;
        let next = next_due_ms(&job.trigger, now).ok().flatten();
        job.next_due_at = next;
        if matches!(job.trigger, ScheduleTrigger::At { .. }) {
            job.enabled = false;
        }
        if missed && job.missed_policy == MissedPolicy::Skip {
            job.last_status = "skipped".into();
            job.last_summary =
                "Chrome 미연결/절전으로 놓친 일정을 정책에 따라 건너뛰었습니다.".into();
            job.updated_at = now;
            actions.push(ScheduleAction::SkippedMissed {
                job_id: job.id.clone(),
                due_at: due,
            });
        } else {
            job.last_run_at = Some(now);
            job.run_count = job.run_count.saturating_add(1);
            job.updated_at = now;
            actions.push(ScheduleAction::Run {
                job_id: job.id.clone(),
                late: missed,
            });
        }
    }
    actions
}

/// Spawns the lightweight background tick loop inside `serve`. Never launches Chrome itself.
pub fn spawn_scheduler_loop(
    state: Arc<ServerState>,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(15));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip immediate startup tick so connections can establish first.
        ticker.tick().await;
        loop {
            tokio::select! {
                _ = shutdown.changed() => {
                    if *shutdown.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    tick_once(&state).await;
                }
            }
        }
    });
}

async fn tick_once(state: &ServerState) {
    let connected = state
        .registry
        .snapshot()
        .iter()
        .any(|b| b.selected && b.connected);
    if !connected {
        return;
    }
    let Ok(mut jobs) = state.automation.list_schedules() else {
        return;
    };
    let actions = evaluate_due_schedules(&mut jobs, now_ms(), true);
    if actions.is_empty() {
        return;
    }
    for job in &jobs {
        let _ = state.automation.persist_schedule_raw(job);
    }
    for action in actions {
        match action {
            ScheduleAction::SkippedMissed { job_id, .. } => {
                if let Some(job) = jobs.iter().find(|j| j.id == job_id) {
                    let _ = state.automation.push_inbox_item(
                        "schedule",
                        &format!("놓친 예약 건너뜀: {}", job.name),
                        &job.last_summary,
                        "info",
                        None,
                        None,
                        None,
                        None,
                        job.playbook_id.clone(),
                        job.dedicated_session_id.clone(),
                    );
                    super::emit_automation_event(
                        state,
                        json!({"kind": "schedule.skipped", "jobId": job.id, "name": job.name}),
                    );
                }
            }
            ScheduleAction::Run { job_id, late } => {
                if let Some(job) = jobs.iter().find(|j| j.id == job_id).cloned() {
                    let _ = execute_schedule_job(state, job, late).await;
                }
            }
        }
    }
}

pub async fn execute_schedule_job(
    state: &ServerState,
    mut job: ScheduleJob,
    late: bool,
) -> Result<Value, RpcError> {
    let now = now_ms();
    if let Some(ref pb_id) = job.playbook_id {
        let outcome = run_playbook_hybrid(
            state,
            ReplayRequest {
                playbook_id: pb_id.clone(),
                variables: job.variables.clone(),
                unattended: true,
                allow_write_once: job.allow_unattended_write,
                source: Some("schedule".into()),
                ..Default::default()
            },
        )
        .await;
        match outcome {
            Ok(res) => {
                job.last_status = res.status.clone();
                job.last_summary = if late {
                    format!("(지연 실행) {}", res.summary)
                } else {
                    res.summary.clone()
                };
                job.last_run_at = Some(now);
                job.updated_at = now;
                let _ = state.automation.persist_schedule_raw(&job);
                let severity = match res.status.as_str() {
                    "ok" => "ok",
                    "paused_handoff" => "warn",
                    _ => "error",
                };
                let _ = state.automation.push_inbox_item(
                    "schedule",
                    &format!("예약 실행: {}", job.name),
                    &job.last_summary,
                    severity,
                    res.tab_id,
                    None,
                    res.audit_id.clone(),
                    res.handoff.as_ref().map(|h| h.id.clone()),
                    Some(pb_id.clone()),
                    job.dedicated_session_id.clone(),
                );
                super::emit_automation_event(
                    state,
                    json!({
                        "kind": "schedule.ran",
                        "jobId": job.id,
                        "name": job.name,
                        "status": res.status,
                        "summary": job.last_summary,
                        "selfHeal": res.self_heal,
                        "profileId": job.profile_id,
                        "sessionIsolation": job.session_isolation,
                        "dedicatedSessionId": job.dedicated_session_id,
                        "prompt": job.prompt,
                    }),
                );
                return serde_json::to_value(res).map_err(|e| invalid(e.to_string()));
            }
            Err(err) => {
                job.last_status = "failed".into();
                job.last_summary = err.message.clone();
                job.last_run_at = Some(now);
                job.updated_at = now;
                let _ = state.automation.persist_schedule_raw(&job);
                let _ = state.automation.push_inbox_item(
                    "schedule",
                    &format!("예약 실패: {}", job.name),
                    &err.message,
                    "error",
                    None,
                    None,
                    None,
                    None,
                    Some(pb_id.clone()),
                    job.dedicated_session_id.clone(),
                );
                return Err(err);
            }
        }
    }

    // Prompt-only schedule: notify extension to dispatch in isolated session on OpenCode v2 / Pi / OMP.
    job.last_status = "dispatched".into();
    job.last_summary = if late {
        "(지연 실행) 하네스 격리 세션으로 예약 프롬프트 전달".into()
    } else {
        "하네스 격리 세션으로 예약 프롬프트 전달".into()
    };
    job.last_run_at = Some(now);
    job.updated_at = now;
    let _ = state.automation.persist_schedule_raw(&job);
    let _ = state.automation.push_inbox_item(
        "schedule",
        &format!("예약 실행: {}", job.name),
        &job.last_summary,
        "info",
        None,
        None,
        None,
        None,
        None,
        job.dedicated_session_id.clone(),
    );
    super::emit_automation_event(
        state,
        json!({
            "kind": "schedule.dispatchPrompt",
            "jobId": job.id,
            "name": job.name,
            "profileId": job.profile_id,
            "prompt": job.prompt,
            "sessionIsolation": job.session_isolation,
            "dedicatedSessionId": job.dedicated_session_id,
            "allowUnattendedWrite": job.allow_unattended_write,
        }),
    );
    Ok(json!({"dispatched": true, "jobId": job.id}))
}
