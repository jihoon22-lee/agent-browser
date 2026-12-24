//! Bridge-driven unified scheduler (OpenCode v1/v2, Pi, OMP), page watches, and execution inbox.
use super::{
    cron::{ScheduleTrigger, next_due_ms, validate_trigger},
    replay::{ReplayRequest, run_playbook_hybrid},
    store::{invalid, truncate_utf8, validate_id},
};
use crate::rpc::RpcError;
use crate::server::{conn::ServerState, now_ms, operation::RequestScope};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

pub const MAX_INBOX_ITEMS: usize = 200;
const MISSED_THRESHOLD_MS: u64 = 120_000;
const MAX_CONCURRENT_SCHEDULE_RUNS: usize = 2;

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
    job.playbook_id = job
        .playbook_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(validate_id)
        .transpose()?
        .map(str::to_string);
    job.profile_id = job
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_utf8(s, 80).to_string());
    if job.playbook_id.is_none() && job.prompt.trim().is_empty() {
        return Err(invalid("schedule requires either a playbookId or a prompt"));
    }
    job.prompt = truncate_utf8(job.prompt.trim(), 4000).to_string();
    job.variables = job
        .variables
        .into_iter()
        .take(50)
        .map(|(k, v)| {
            (
                truncate_utf8(k.trim(), 64).to_string(),
                truncate_utf8(&v, 1000).to_string(),
            )
        })
        .filter(|(k, _)| !k.is_empty())
        .collect();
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
    if serde_json::to_string(&watch.condition)
        .map(|s| s.len())
        .unwrap_or(usize::MAX)
        > 4096
    {
        return Err(invalid("watch condition exceeds 4 KiB limit"));
    }
    watch.playbook_id = watch
        .playbook_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(validate_id)
        .transpose()?
        .map(str::to_string);
    watch.profile_id = watch
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_utf8(s, 80).to_string());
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
    let run_slots = Arc::new(Semaphore::new(MAX_CONCURRENT_SCHEDULE_RUNS));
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
                    tick_once(&state, &run_slots).await;
                }
            }
        }
    });
}

async fn tick_once(state: &Arc<ServerState>, run_slots: &Arc<Semaphore>) {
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
    // Persist ONLY the jobs actually affected by `actions` (never clobber or resurrect unrelated schedules).
    let touched_ids: HashSet<&str> = actions
        .iter()
        .map(|a| match a {
            ScheduleAction::Run { job_id, .. } | ScheduleAction::SkippedMissed { job_id, .. } => {
                job_id.as_str()
            }
        })
        .collect();
    for job in jobs.iter().filter(|j| touched_ids.contains(j.id.as_str())) {
        let next_due = job.next_due_at;
        let enabled = job.enabled;
        let last_status = job.last_status.clone();
        let last_summary = job.last_summary.clone();
        let last_run_at = job.last_run_at;
        let run_count = job.run_count;
        let updated_at = job.updated_at;
        let _ = state.automation.update_schedule_if_exists(&job.id, |cur| {
            cur.next_due_at = next_due;
            cur.enabled = enabled;
            if !last_status.is_empty() {
                cur.last_status = last_status;
                cur.last_summary = last_summary;
            }
            cur.last_run_at = last_run_at.or(cur.last_run_at);
            cur.run_count = cur.run_count.max(run_count);
            cur.updated_at = updated_at;
        });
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
                    let st = Arc::clone(state);
                    let slots = Arc::clone(run_slots);
                    tokio::spawn(async move {
                        let Ok(_permit) = slots.acquire_owned().await else {
                            return;
                        };
                        let _ = execute_schedule_job(&st, job, late).await;
                    });
                }
            }
        }
    }
}

/// Dispatches an isolated prompt directly into the configured OpenCode v1/v2, Pi, or OMP profile
/// from Bridge so scheduled/watch prompts work even when the Chrome Side Panel is closed.
pub async fn dispatch_isolated_prompt(
    state: &ServerState,
    title: &str,
    profile_id: Option<&str>,
    prompt: &str,
    isolation: SessionIsolation,
    dedicated_session_id: Option<&str>,
    allow_unattended_write: bool,
) -> Result<(String, String), RpcError> {
    let listed = state.runtime.list()?;
    let chosen_profile = profile_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| listed["defaultProfileId"].as_str().map(str::to_string))
        .or_else(|| {
            listed["profiles"]
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|p| p["id"].as_str())
                .map(str::to_string)
        })
        .ok_or_else(|| {
            invalid("예약 프롬프트를 실행할 하네스 프로필(OpenCode/Pi/OMP)이 설정되지 않았습니다.")
        })?;

    let ensured = state
        .runtime
        .ensure(&chosen_profile, "http://127.0.0.1")
        .await?;
    if ensured["state"].as_str() == Some("error") {
        let msg = ensured["error"]
            .as_str()
            .unwrap_or("하네스 실행 환경을 시작하지 못했습니다.");
        return Err(invalid(msg));
    }

    let safety_note = if allow_unattended_write {
        "[자동 예약 실행 — 이 작업에 한해 쓰기/제출이 허용됨]"
    } else {
        "[자동 예약 실행 — 읽기·수집·입력 준비까지만 수행하고 결제·삭제·제출은 중단 후 사용자에게 보고하세요]"
    };
    let full_prompt = format!("{safety_note}\n\n{prompt}");
    let session_title = format!("[예약] {}", truncate_utf8(title.trim(), 80));

    // Path A: Native Pi RPC / OMP ACP harness managed by Bridge.
    if let Some(agent) = state.runtime.agents.get(&chosen_profile) {
        let client_id = state
            .registry
            .selected_client()
            .unwrap_or_else(|| "scheduler".into());
        let session_id = if isolation == SessionIsolation::Dedicated
            && let Some(existing) = dedicated_session_id.filter(|s| !s.is_empty())
        {
            existing.to_string()
        } else {
            let created = agent
                .request(
                    "agent.create",
                    &json!({ "profileId": chosen_profile, "title": session_title }),
                    &client_id,
                    &state.ops,
                )
                .await?;
            created["id"]
                .as_str()
                .or_else(|| created["session"]["id"].as_str())
                .ok_or_else(|| invalid("하네스 격리 세션 ID를 받지 못했습니다."))?
                .to_string()
        };
        let directory = ensured["directory"].as_str().unwrap_or("").to_string();
        let request_id = format!(
            "sched-req-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..12]
        );
        let message_id = format!(
            "msg-sched-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..12]
        );
        let scope = RequestScope {
            profile: chosen_profile.clone(),
            directory,
            session: session_id.clone(),
        };
        state
            .ops
            .begin_request_with(&request_id, &client_id, None, Some(scope), true)?;
        let sent = agent
            .request(
                "agent.send",
                &json!({
                    "profileId": chosen_profile,
                    "sessionId": session_id,
                    "requestId": request_id,
                    "messageID": message_id,
                    "text": full_prompt,
                    "instructions": safety_note,
                }),
                &client_id,
                &state.ops,
            )
            .await;
        if let Err(err) = sent {
            let _ = state.ops.end_request(&request_id, &client_id);
            return Err(err);
        }
        return Ok((
            session_id.clone(),
            format!("격리 세션({session_id})에 프롬프트를 전달했습니다."),
        ));
    }

    // Path B: OpenCode v1 / v2 HTTP runtime.
    let base_url = ensured["baseUrl"]
        .as_str()
        .map(|s| s.trim_end_matches('/').to_string())
        .ok_or_else(|| invalid("하네스 서버 주소(baseUrl)가 없습니다."))?;
    let api_v2 = ensured["apiVersion"].as_str() == Some("v2");
    let username = ensured["username"].as_str().map(str::to_string);
    let password = ensured["password"].as_str().map(str::to_string);
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| invalid(format!("HTTP client error: {e}")))?;

    let apply_auth = |req: reqwest::RequestBuilder| -> reqwest::RequestBuilder {
        match (&username, &password) {
            (Some(u), Some(p)) if !u.is_empty() => req.basic_auth(u, Some(p)),
            _ => req,
        }
    };

    let session_id = if isolation == SessionIsolation::Dedicated
        && let Some(existing) = dedicated_session_id.filter(|s| !s.is_empty())
    {
        existing.to_string()
    } else {
        let create_url = if api_v2 {
            format!("{base_url}/api/session")
        } else {
            format!("{base_url}/session")
        };
        let resp = apply_auth(
            http.post(&create_url)
                .json(&json!({ "title": session_title })),
        )
        .send()
        .await
        .map_err(|e| invalid(format!("하네스 세션 생성 실패: {e}")))?;
        if !resp.status().is_success() {
            return Err(invalid(format!(
                "하네스 세션 생성 HTTP 오류: {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| invalid(format!("세션 응답 파싱 실패: {e}")))?;
        body["data"]["id"]
            .as_str()
            .or_else(|| body["id"].as_str())
            .ok_or_else(|| invalid("OpenCode 세션 ID를 받지 못했습니다."))?
            .to_string()
    };

    let msg_id = format!(
        "msg-sched-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    );
    let (send_url, payload) = if api_v2 {
        (
            format!("{base_url}/api/session/{session_id}/prompt"),
            json!({ "id": msg_id, "text": full_prompt }),
        )
    } else {
        (
            format!("{base_url}/session/{session_id}/prompt_async"),
            json!({
                "messageID": msg_id,
                "system": safety_note,
                "parts": [{ "type": "text", "text": full_prompt }],
            }),
        )
    };
    let send_resp = apply_auth(http.post(&send_url).json(&payload))
        .send()
        .await
        .map_err(|e| invalid(format!("하네스 프롬프트 전달 실패: {e}")))?;
    if !send_resp.status().is_success() {
        return Err(invalid(format!(
            "하네스 프롬프트 전달 HTTP 오류: {}",
            send_resp.status()
        )));
    }
    Ok((
        session_id.clone(),
        format!("OpenCode 격리 세션({session_id})에 프롬프트를 전달했습니다."),
    ))
}

pub async fn execute_schedule_job(
    state: &ServerState,
    job: ScheduleJob,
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
                allow_unattended_write: job.allow_unattended_write,
                close_tab_on_done: true,
                source: Some("schedule".into()),
                ..Default::default()
            },
        )
        .await;
        match outcome {
            Ok(res) => {
                let mut final_summary = if late {
                    format!("(지연 실행) {}", res.summary)
                } else {
                    res.summary.clone()
                };
                let mut used_session = job.dedicated_session_id.clone();
                if res.status == "ok" && !job.prompt.trim().is_empty() {
                    let follow_prompt = if res.extracted.is_empty() {
                        job.prompt.clone()
                    } else {
                        let snippet = serde_json::to_string(&res.extracted).unwrap_or_default();
                        format!(
                            "{}\n\n[플레이북 추출 결과]\n{}",
                            job.prompt,
                            truncate_utf8(&snippet, 4000)
                        )
                    };
                    match dispatch_isolated_prompt(
                        state,
                        &job.name,
                        job.profile_id.as_deref(),
                        &follow_prompt,
                        job.session_isolation,
                        job.dedicated_session_id.as_deref(),
                        job.allow_unattended_write,
                    )
                    .await
                    {
                        Ok((sid, msg)) => {
                            if job.session_isolation == SessionIsolation::Dedicated {
                                used_session = Some(sid);
                            }
                            final_summary = format!("{final_summary} · {msg}");
                        }
                        Err(e) => {
                            final_summary =
                                format!("{final_summary} · 후속 프롬프트 전달 실패: {}", e.message);
                        }
                    }
                }
                let st = res.status.clone();
                let sum = final_summary.clone();
                let ded = used_session.clone();
                let _ = state.automation.update_schedule_if_exists(&job.id, |cur| {
                    cur.last_status = st;
                    cur.last_summary = sum;
                    cur.last_run_at = Some(now);
                    if ded.is_some() {
                        cur.dedicated_session_id = ded;
                    }
                    cur.updated_at = now;
                });
                let severity = match res.status.as_str() {
                    "ok" => "ok",
                    "paused_handoff" => "warn",
                    _ => "error",
                };
                let _ = state.automation.push_inbox_item(
                    "schedule",
                    &format!("예약 실행: {}", job.name),
                    &final_summary,
                    severity,
                    res.tab_id,
                    None,
                    res.audit_id.clone(),
                    res.handoff.as_ref().map(|h| h.id.clone()),
                    Some(pb_id.clone()),
                    used_session.clone(),
                );
                super::emit_automation_event(
                    state,
                    json!({
                        "kind": "schedule.ran",
                        "jobId": job.id,
                        "name": job.name,
                        "status": res.status,
                        "summary": final_summary,
                        "auditId": res.audit_id,
                        "tabId": res.tab_id,
                        "selfHeal": res.self_heal,
                        "profileId": job.profile_id,
                        "sessionIsolation": job.session_isolation,
                        "dedicatedSessionId": used_session,
                    }),
                );
                return serde_json::to_value(res).map_err(|e| invalid(e.to_string()));
            }
            Err(err) => {
                let msg = err.message.clone();
                let _ = state.automation.update_schedule_if_exists(&job.id, |cur| {
                    cur.last_status = "failed".into();
                    cur.last_summary = msg;
                    cur.last_run_at = Some(now);
                    cur.updated_at = now;
                });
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

    // Prompt-only schedule: execute directly in an isolated OpenCode v1/v2 / Pi / OMP session.
    match dispatch_isolated_prompt(
        state,
        &job.name,
        job.profile_id.as_deref(),
        &job.prompt,
        job.session_isolation,
        job.dedicated_session_id.as_deref(),
        job.allow_unattended_write,
    )
    .await
    {
        Ok((sid, msg)) => {
            let summary = if late {
                format!("(지연 실행) {msg}")
            } else {
                msg
            };
            let ded = if job.session_isolation == SessionIsolation::Dedicated {
                Some(sid.clone())
            } else {
                job.dedicated_session_id.clone()
            };
            let sum_clone = summary.clone();
            let ded_clone = ded.clone();
            let _ = state.automation.update_schedule_if_exists(&job.id, |cur| {
                cur.last_status = "ok".into();
                cur.last_summary = sum_clone;
                cur.last_run_at = Some(now);
                if ded_clone.is_some() {
                    cur.dedicated_session_id = ded_clone;
                }
                cur.updated_at = now;
            });
            let _ = state.automation.push_inbox_item(
                "schedule",
                &format!("예약 실행: {}", job.name),
                &summary,
                "ok",
                None,
                None,
                None,
                None,
                None,
                Some(sid.clone()),
            );
            super::emit_automation_event(
                state,
                json!({
                    "kind": "schedule.ran",
                    "jobId": job.id,
                    "name": job.name,
                    "status": "ok",
                    "summary": summary,
                    "sessionId": sid,
                }),
            );
            Ok(json!({"dispatched": true, "jobId": job.id, "sessionId": sid}))
        }
        Err(err) => {
            let msg = err.message.clone();
            let _ = state.automation.update_schedule_if_exists(&job.id, |cur| {
                cur.last_status = "failed".into();
                cur.last_summary = msg;
                cur.last_run_at = Some(now);
                cur.updated_at = now;
            });
            let _ = state.automation.push_inbox_item(
                "schedule",
                &format!("예약 실패: {}", job.name),
                &err.message,
                "error",
                None,
                None,
                None,
                None,
                None,
                job.dedicated_session_id.clone(),
            );
            Err(err)
        }
    }
}
