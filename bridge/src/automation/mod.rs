//! Unified Bridge automation subsystem: playbooks, site notes, hybrid replay, scheduler,
//! watches, inbox, HITL handoffs, visual audit log, and local CSV/JSON/XLSX batch runner.
pub mod audit;
pub mod batch;
pub mod cron;
pub mod handoff;
pub mod playbook;
pub mod replay;
pub mod scheduler;
pub mod site_notes;
pub mod store;

use crate::MutexExt;
use crate::rpc::RpcError;
use crate::server::{conn::ServerState, now_ms};
use audit::{
    AUDIT_MAX_AGE_MS, AUDIT_MAX_RUNS, AUDIT_MAX_TOTAL_BYTES, AuditRun, list_audit_runs,
    load_audit_run, save_audit_run,
};
use batch::{
    BatchJob, BatchRow, BatchRowStatus, TabularData, copy_handoff_download_to_workdir,
    export_failed_rows_csv, parse_csv, parse_json_tabular, parse_tabular_file, parse_xlsx_bytes,
    read_approved_upload_file, sanitize_batch_job, write_workdir_export,
};
use handoff::{HandoffPause, load_handoffs, record_handoff, resolve_handoff};
use playbook::{
    Playbook, from_skill_markdown, matches_url_pattern, sanitize_playbook, to_skill_markdown,
};
use replay::{ReplayRequest, run_playbook_hybrid};
use scheduler::{
    InboxItem, MAX_INBOX_ITEMS, PageWatch, ScheduleJob, execute_schedule_job, sanitize_schedule,
    sanitize_watch,
};
use serde_json::{Value, json};
use site_notes::{
    DEFAULT_SITE_CONTEXT_BUDGET_BYTES, SiteNote, build_site_context, matches_site_note,
    sanitize_site_note,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use store::{
    MAX_STORE_ITEMS, delete_json_file, invalid, list_json_dir, read_json, truncate_utf8,
    validate_id, write_json_atomic,
};

pub struct AutomationManager {
    home: PathBuf,
    io_lock: Mutex<()>,
}

impl AutomationManager {
    pub fn new(home: PathBuf) -> Self {
        Self {
            home,
            io_lock: Mutex::new(()),
        }
    }

    fn data_dir(&self) -> PathBuf {
        self.home.join("data")
    }
    fn playbooks_dir(&self) -> PathBuf {
        self.data_dir().join("playbooks")
    }
    fn site_notes_dir(&self) -> PathBuf {
        self.data_dir().join("site-notes")
    }
    fn schedules_dir(&self) -> PathBuf {
        self.data_dir().join("schedules")
    }
    fn watches_dir(&self) -> PathBuf {
        self.data_dir().join("watches")
    }
    fn audit_dir(&self) -> PathBuf {
        self.data_dir().join("audit")
    }
    fn batches_dir(&self) -> PathBuf {
        self.data_dir().join("batches")
    }
    fn inbox_path(&self) -> PathBuf {
        self.data_dir().join("inbox.json")
    }
    fn handoffs_path(&self) -> PathBuf {
        self.data_dir().join("handoffs.json")
    }

    // --- Playbooks ---
    pub fn list_playbooks(&self) -> Result<Vec<Playbook>, RpcError> {
        let mut list: Vec<Playbook> = list_json_dir(&self.playbooks_dir(), MAX_STORE_ITEMS)?;
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn get_playbook(&self, id: &str) -> Result<Option<Playbook>, RpcError> {
        let id = validate_id(id)?;
        read_json(&self.playbooks_dir().join(format!("{id}.json")))
    }

    pub fn save_playbook(&self, pb: Playbook) -> Result<Playbook, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let clean = sanitize_playbook(pb, now_ms())?;
        let path = self.playbooks_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub fn delete_playbook(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.playbooks_dir().join(format!("{id}.json")))
    }

    pub fn match_playbooks(&self, url: &str) -> Result<Vec<Playbook>, RpcError> {
        let all = self.list_playbooks()?;
        Ok(all
            .into_iter()
            .filter(|pb| {
                pb.url_patterns
                    .iter()
                    .any(|pattern| matches_url_pattern(url, pattern))
            })
            .collect())
    }

    // --- Site Notes ---
    pub fn list_site_notes(&self) -> Result<Vec<SiteNote>, RpcError> {
        let mut list: Vec<SiteNote> = list_json_dir(&self.site_notes_dir(), MAX_STORE_ITEMS)?;
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn save_site_note(&self, note: SiteNote) -> Result<SiteNote, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let clean = sanitize_site_note(note, now_ms())?;
        let path = self.site_notes_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub fn delete_site_note(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.site_notes_dir().join(format!("{id}.json")))
    }

    pub fn match_site_notes(&self, url: &str) -> Result<Vec<SiteNote>, RpcError> {
        let all = self.list_site_notes()?;
        Ok(all
            .into_iter()
            .filter(|note| matches_site_note(note, url))
            .collect())
    }

    // --- Schedules ---
    pub fn list_schedules(&self) -> Result<Vec<ScheduleJob>, RpcError> {
        let mut list: Vec<ScheduleJob> = list_json_dir(&self.schedules_dir(), MAX_STORE_ITEMS)?;
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn get_schedule(&self, id: &str) -> Result<Option<ScheduleJob>, RpcError> {
        let id = validate_id(id)?;
        read_json(&self.schedules_dir().join(format!("{id}.json")))
    }

    pub fn save_schedule(&self, job: ScheduleJob) -> Result<ScheduleJob, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let clean = sanitize_schedule(job, now_ms())?;
        let path = self.schedules_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub(crate) fn persist_schedule_raw(&self, job: &ScheduleJob) -> Result<(), RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(&job.id)?;
        write_json_atomic(&self.schedules_dir().join(format!("{id}.json")), job)
    }

    pub fn delete_schedule(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.schedules_dir().join(format!("{id}.json")))
    }

    // --- Page Watches ---
    pub fn list_watches(&self) -> Result<Vec<PageWatch>, RpcError> {
        let mut list: Vec<PageWatch> = list_json_dir(&self.watches_dir(), MAX_STORE_ITEMS)?;
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn save_watch(&self, watch: PageWatch) -> Result<PageWatch, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let clean = sanitize_watch(watch, now_ms())?;
        let path = self.watches_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub fn delete_watch(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.watches_dir().join(format!("{id}.json")))
    }

    // --- Inbox ---
    pub fn list_inbox(&self) -> Result<Vec<InboxItem>, RpcError> {
        Ok(read_json::<Vec<InboxItem>>(&self.inbox_path())?.unwrap_or_default())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_inbox_item(
        &self,
        kind: &str,
        title: &str,
        summary: &str,
        severity: &str,
        tab_id: Option<i64>,
        url: Option<String>,
        audit_id: Option<String>,
        handoff_id: Option<String>,
        playbook_id: Option<String>,
        session_id: Option<String>,
    ) -> Result<InboxItem, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let item = InboxItem {
            id: format!("inb-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
            kind: kind.to_string(),
            title: truncate_utf8(title.trim(), 160).to_string(),
            summary: truncate_utf8(summary.trim(), 800).to_string(),
            severity: severity.to_string(),
            created_at: now_ms(),
            read: false,
            tab_id,
            url,
            audit_id,
            handoff_id,
            playbook_id,
            session_id,
        };
        let mut items = read_json::<Vec<InboxItem>>(&self.inbox_path())?.unwrap_or_default();
        items.insert(0, item.clone());
        items.truncate(MAX_INBOX_ITEMS);
        write_json_atomic(&self.inbox_path(), &items)?;
        Ok(item)
    }

    pub fn mark_inbox_read(&self, id: Option<&str>) -> Result<usize, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let mut items = read_json::<Vec<InboxItem>>(&self.inbox_path())?.unwrap_or_default();
        let mut changed = 0usize;
        for item in &mut items {
            if !item.read && (id.is_none() || id == Some(item.id.as_str())) {
                item.read = true;
                changed += 1;
            }
        }
        if changed > 0 {
            write_json_atomic(&self.inbox_path(), &items)?;
        }
        Ok(changed)
    }

    // --- Handoffs ---
    pub fn list_handoffs(&self) -> Result<Vec<HandoffPause>, RpcError> {
        load_handoffs(&self.handoffs_path())
    }

    pub fn record_handoff(&self, pause: HandoffPause) -> Result<HandoffPause, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        record_handoff(&self.handoffs_path(), pause)
    }

    pub fn resolve_handoff(&self, id: &str) -> Result<Option<HandoffPause>, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        resolve_handoff(&self.handoffs_path(), id, now_ms())
    }

    // --- Audit Runs ---
    pub fn save_audit_run(&self, run: AuditRun) -> Result<AuditRun, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        save_audit_run(
            &self.audit_dir(),
            run,
            now_ms(),
            AUDIT_MAX_RUNS,
            AUDIT_MAX_AGE_MS,
            AUDIT_MAX_TOTAL_BYTES,
        )
    }

    pub fn list_audit_runs(&self) -> Result<Vec<AuditRun>, RpcError> {
        list_audit_runs(&self.audit_dir())
    }

    pub fn get_audit_run(&self, id: &str) -> Result<Option<AuditRun>, RpcError> {
        load_audit_run(&self.audit_dir(), id)
    }

    // --- Batch Jobs ---
    pub fn list_batches(&self) -> Result<Vec<BatchJob>, RpcError> {
        let mut list: Vec<BatchJob> = list_json_dir(&self.batches_dir(), MAX_STORE_ITEMS)?;
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn get_batch(&self, id: &str) -> Result<Option<BatchJob>, RpcError> {
        let id = validate_id(id)?;
        read_json(&self.batches_dir().join(format!("{id}.json")))
    }

    pub fn save_batch(&self, job: BatchJob) -> Result<BatchJob, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let clean = sanitize_batch_job(job, now_ms())?;
        let path = self.batches_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub fn delete_batch(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.batches_dir().join(format!("{id}.json")))
    }
}

pub(crate) fn emit_automation_event(state: &ServerState, data: Value) {
    state
        .registry
        .broadcast(&crate::rpc::Envelope::evt("automation.event", data).to_text());
}

pub fn is_extension_automation_method(method: &str) -> bool {
    matches!(
        method,
        "playbook.list"
            | "playbook.get"
            | "playbook.save"
            | "playbook.delete"
            | "playbook.match"
            | "playbook.exportSkill"
            | "playbook.importSkill"
            | "playbook.run"
            | "sitenote.list"
            | "sitenote.save"
            | "sitenote.delete"
            | "sitenote.match"
            | "schedule.list"
            | "schedule.save"
            | "schedule.delete"
            | "schedule.toggle"
            | "schedule.runNow"
            | "watch.list"
            | "watch.save"
            | "watch.delete"
            | "watch.reportChange"
            | "inbox.list"
            | "inbox.markRead"
            | "audit.list"
            | "audit.get"
            | "audit.record"
            | "handoff.list"
            | "handoff.report"
            | "handoff.resolve"
            | "batch.parseFile"
            | "batch.parseInline"
            | "batch.list"
            | "batch.get"
            | "batch.create"
            | "batch.delete"
            | "batch.runNext"
            | "batch.control"
            | "batch.exportFailedCsv"
            | "batch.exportWorkdir"
            | "batch.handoffDownload"
            | "batch.readUploadFile"
    )
}

pub async fn handle_rpc(
    state: &ServerState,
    method: &str,
    params: &Value,
    _client_id: Option<&str>,
) -> Result<Value, RpcError> {
    let mgr = &state.automation;
    match method {
        "playbook.list" => Ok(json!({ "playbooks": mgr.list_playbooks()? })),
        "playbook.get" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "playbook": mgr.get_playbook(id)? }))
        }
        "playbook.save" => {
            let pb: Playbook =
                serde_json::from_value(params.get("playbook").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid playbook: {e}")))?;
            let saved = mgr.save_playbook(pb)?;
            Ok(json!({ "playbook": saved }))
        }
        "playbook.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "deleted": mgr.delete_playbook(id)? }))
        }
        "playbook.match" => {
            let url = params["url"]
                .as_str()
                .ok_or_else(|| invalid("url is required"))?;
            Ok(json!({ "playbooks": mgr.match_playbooks(url)? }))
        }
        "playbook.exportSkill" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let pb = mgr
                .get_playbook(id)?
                .ok_or_else(|| invalid("Playbook not found"))?;
            Ok(
                json!({ "markdown": to_skill_markdown(&pb), "filename": format!("{}.SKILL.md", pb.id) }),
            )
        }
        "playbook.importSkill" => {
            let markdown = params["markdown"]
                .as_str()
                .ok_or_else(|| invalid("markdown is required"))?;
            let parsed = from_skill_markdown(markdown)?;
            let saved = mgr.save_playbook(parsed)?;
            Ok(json!({ "playbook": saved }))
        }
        "playbook.run" => {
            let req: ReplayRequest = serde_json::from_value(params.clone())
                .map_err(|e| invalid(format!("Invalid replay request: {e}")))?;
            let outcome = run_playbook_hybrid(state, req).await?;
            serde_json::to_value(outcome).map_err(|e| invalid(e.to_string()))
        }

        "sitenote.list" => Ok(json!({ "notes": mgr.list_site_notes()? })),
        "sitenote.save" => {
            let note: SiteNote =
                serde_json::from_value(params.get("note").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid site note: {e}")))?;
            let saved = mgr.save_site_note(note)?;
            Ok(json!({ "note": saved }))
        }
        "sitenote.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "deleted": mgr.delete_site_note(id)? }))
        }
        "sitenote.match" => {
            let url = params["url"]
                .as_str()
                .ok_or_else(|| invalid("url is required"))?;
            let budget = params["maxBytes"]
                .as_u64()
                .map(|b| b.min(4096) as usize)
                .unwrap_or(DEFAULT_SITE_CONTEXT_BUDGET_BYTES);
            let notes = mgr.match_site_notes(url)?;
            let context = build_site_context(&notes, budget);
            Ok(json!({ "notes": notes, "context": context }))
        }

        "schedule.list" => Ok(json!({ "schedules": mgr.list_schedules()? })),
        "schedule.save" => {
            let job: ScheduleJob =
                serde_json::from_value(params.get("schedule").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid schedule: {e}")))?;
            let saved = mgr.save_schedule(job)?;
            Ok(json!({ "schedule": saved }))
        }
        "schedule.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "deleted": mgr.delete_schedule(id)? }))
        }
        "schedule.toggle" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let enabled = params["enabled"]
                .as_bool()
                .ok_or_else(|| invalid("enabled boolean is required"))?;
            let mut job = mgr
                .get_schedule(id)?
                .ok_or_else(|| invalid("Schedule not found"))?;
            job.enabled = enabled;
            if enabled {
                job.next_due_at = cron::next_due_ms(&job.trigger, now_ms())?;
            }
            let saved = mgr.save_schedule(job)?;
            Ok(json!({ "schedule": saved }))
        }
        "schedule.runNow" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let job = mgr
                .get_schedule(id)?
                .ok_or_else(|| invalid("Schedule not found"))?;
            execute_schedule_job(state, job, false).await
        }

        "watch.list" => Ok(json!({ "watches": mgr.list_watches()? })),
        "watch.save" => {
            let watch: PageWatch =
                serde_json::from_value(params.get("watch").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid page watch: {e}")))?;
            let saved = mgr.save_watch(watch)?;
            Ok(json!({ "watch": saved }))
        }
        "watch.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "deleted": mgr.delete_watch(id)? }))
        }
        "watch.reportChange" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let summary = params["summary"]
                .as_str()
                .unwrap_or("페이지 변경이 감지되었습니다.");
            let tab_id = params["tabId"].as_i64();
            let now = now_ms();
            let mut found = None;
            for mut w in mgr.list_watches()? {
                if w.id == id {
                    w.last_checked_at = Some(now);
                    w.last_changed_at = Some(now);
                    w.last_status = "changed".into();
                    w.last_summary = truncate_utf8(summary, 500).to_string();
                    w.trigger_count = w.trigger_count.saturating_add(1);
                    let saved = mgr.save_watch(w)?;
                    found = Some(saved);
                    break;
                }
            }
            let watch = found.ok_or_else(|| invalid("Watch not found"))?;
            let item = mgr.push_inbox_item(
                "watch",
                &format!("페이지 변화 감지: {}", watch.name),
                summary,
                "info",
                tab_id,
                Some(watch.url.clone()),
                None,
                None,
                watch.playbook_id.clone(),
                None,
            )?;
            emit_automation_event(
                state,
                json!({
                    "kind": "watch.changed",
                    "watch": watch,
                    "inboxItem": item,
                    "diff": params.get("diff").cloned().unwrap_or(Value::Null),
                }),
            );
            Ok(json!({ "watch": watch, "inboxItem": item }))
        }

        "inbox.list" => Ok(json!({ "items": mgr.list_inbox()? })),
        "inbox.markRead" => {
            let id = params.get("id").and_then(Value::as_str);
            Ok(json!({ "updated": mgr.mark_inbox_read(id)? }))
        }

        "audit.list" => Ok(json!({ "runs": mgr.list_audit_runs()? })),
        "audit.get" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "run": mgr.get_audit_run(id)? }))
        }
        "audit.record" => {
            let run: AuditRun =
                serde_json::from_value(params.get("run").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid audit run: {e}")))?;
            let saved = mgr.save_audit_run(run)?;
            Ok(json!({ "run": saved }))
        }

        "handoff.list" => Ok(json!({ "handoffs": mgr.list_handoffs()? })),
        "handoff.report" => {
            let pause: HandoffPause =
                serde_json::from_value(params.get("handoff").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid handoff payload: {e}")))?;
            let saved = mgr.record_handoff(pause)?;
            let item = mgr.push_inbox_item(
                "handoff",
                &saved.title,
                &saved.detail,
                "warn",
                saved.tab_id,
                saved.url.clone(),
                None,
                Some(saved.id.clone()),
                saved.playbook_id.clone(),
                None,
            )?;
            emit_automation_event(
                state,
                json!({"kind": "handoff.paused", "handoff": saved, "inboxItem": item}),
            );
            Ok(json!({ "handoff": saved }))
        }
        "handoff.resolve" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let resolved = mgr.resolve_handoff(id)?;
            if let Some(ref h) = resolved {
                emit_automation_event(state, json!({"kind": "handoff.resolved", "handoff": h}));
            }
            Ok(json!({ "handoff": resolved }))
        }

        "batch.parseFile" => {
            let path = params["path"]
                .as_str()
                .ok_or_else(|| invalid("path is required"))?;
            let sheet = params.get("sheet").and_then(Value::as_str);
            let data = parse_tabular_file(Path::new(path), sheet)?;
            Ok(json!({ "data": data }))
        }
        "batch.parseInline" => {
            let format = params["format"]
                .as_str()
                .ok_or_else(|| invalid("format is required"))?;
            let sheet = params.get("sheet").and_then(Value::as_str);
            let data = match format.to_ascii_lowercase().as_str() {
                "csv" => parse_csv(
                    params["text"]
                        .as_str()
                        .ok_or_else(|| invalid("text is required"))?,
                )?,
                "json" => parse_json_tabular(
                    params["text"]
                        .as_str()
                        .ok_or_else(|| invalid("text is required"))?,
                )?,
                "xlsx" | "xls" | "ods" => {
                    let b64 = params["base64"]
                        .as_str()
                        .ok_or_else(|| invalid("base64 is required for spreadsheet input"))?;
                    let bytes = batch::b64_decode(b64)?;
                    parse_xlsx_bytes(&bytes, sheet)?
                }
                other => return Err(invalid(format!("Unsupported format: {other}"))),
            };
            Ok(json!({ "data": data }))
        }
        "batch.list" => Ok(json!({ "batches": mgr.list_batches()? })),
        "batch.get" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "batch": mgr.get_batch(id)? }))
        }
        "batch.create" => {
            let name = params["name"]
                .as_str()
                .ok_or_else(|| invalid("name is required"))?;
            let playbook_id = params["playbookId"]
                .as_str()
                .ok_or_else(|| invalid("playbookId is required"))?;
            let data: TabularData =
                serde_json::from_value(params.get("data").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid tabular data: {e}")))?;
            let column_map: BTreeMap<String, String> = serde_json::from_value(
                params
                    .get("columnMap")
                    .cloned()
                    .unwrap_or_else(|| json!({})),
            )
            .map_err(|e| invalid(format!("Invalid columnMap: {e}")))?;
            let rows = data
                .rows
                .into_iter()
                .enumerate()
                .map(|(index, values)| BatchRow {
                    index,
                    values,
                    status: BatchRowStatus::Pending,
                    error: None,
                    audit_id: None,
                    attempts: 0,
                })
                .collect();
            let job = BatchJob {
                id: String::new(),
                name: name.to_string(),
                playbook_id: playbook_id.to_string(),
                column_map,
                allow_unattended_write: params["allowUnattendedWrite"] == true,
                status: "idle".into(),
                current_row: 0,
                columns: data.columns,
                rows,
                created_at: 0,
                updated_at: 0,
            };
            let saved = mgr.save_batch(job)?;
            Ok(json!({ "batch": saved }))
        }
        "batch.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            Ok(json!({ "deleted": mgr.delete_batch(id)? }))
        }
        "batch.control" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let action = params["action"]
                .as_str()
                .ok_or_else(|| invalid("action is required"))?;
            let mut job = mgr
                .get_batch(id)?
                .ok_or_else(|| invalid("Batch job not found"))?;
            match action {
                "pause" => job.status = "paused".into(),
                "resume" => job.status = "running".into(),
                "cancel" => job.status = "cancelled".into(),
                "retryFailed" => {
                    for row in &mut job.rows {
                        if row.status == BatchRowStatus::Failed
                            || row.status == BatchRowStatus::PausedHandoff
                        {
                            row.status = BatchRowStatus::Pending;
                            row.error = None;
                        }
                    }
                    job.status = "idle".into();
                }
                _ => return Err(invalid(format!("Unknown batch action: {action}"))),
            }
            let saved = mgr.save_batch(job)?;
            Ok(json!({ "batch": saved }))
        }
        "batch.runNext" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let tab_id = params["tabId"].as_i64();
            let allow_write_once = params["allowWriteOnce"] == true;
            let mut job = mgr
                .get_batch(id)?
                .ok_or_else(|| invalid("Batch job not found"))?;
            if job.status == "cancelled" || job.status == "paused" {
                return Ok(json!({ "batch": job, "done": false }));
            }
            let next_idx = job
                .rows
                .iter()
                .position(|r| r.status == BatchRowStatus::Pending);
            let Some(idx) = next_idx else {
                job.status = "completed".into();
                let saved = mgr.save_batch(job)?;
                return Ok(json!({ "batch": saved, "done": true }));
            };
            job.status = "running".into();
            job.current_row = idx;
            job.rows[idx].status = BatchRowStatus::Running;
            job.rows[idx].attempts += 1;
            let mut variables = BTreeMap::new();
            for (var_name, col_name) in &job.column_map {
                if let Some(val) = job.rows[idx].values.get(col_name) {
                    variables.insert(var_name.clone(), val.clone());
                }
            }
            for (col, val) in &job.rows[idx].values {
                variables.entry(col.clone()).or_insert_with(|| val.clone());
            }
            let outcome = run_playbook_hybrid(
                state,
                ReplayRequest {
                    playbook_id: job.playbook_id.clone(),
                    variables,
                    unattended: true,
                    tab_id,
                    allow_write_once: job.allow_unattended_write || allow_write_once,
                    source: Some("batch".into()),
                    batch_id: Some(job.id.clone()),
                    ..Default::default()
                },
            )
            .await;
            match outcome {
                Ok(res) => {
                    job.rows[idx].audit_id = res.audit_id.clone();
                    match res.status.as_str() {
                        "ok" => {
                            job.rows[idx].status = BatchRowStatus::Succeeded;
                            job.rows[idx].error = None;
                        }
                        "paused_handoff" => {
                            job.rows[idx].status = BatchRowStatus::PausedHandoff;
                            job.rows[idx].error = Some(res.summary.clone());
                            job.status = "paused".into();
                        }
                        _ => {
                            job.rows[idx].status = BatchRowStatus::Failed;
                            job.rows[idx].error = Some(res.summary.clone());
                        }
                    }
                    let all_done = !job.rows.iter().any(|r| r.status == BatchRowStatus::Pending);
                    if all_done && job.status == "running" {
                        job.status = "completed".into();
                    }
                    let saved = mgr.save_batch(job)?;
                    Ok(json!({ "batch": saved, "rowIndex": idx, "outcome": res, "done": all_done }))
                }
                Err(err) => {
                    job.rows[idx].status = BatchRowStatus::Failed;
                    job.rows[idx].error = Some(err.message.clone());
                    let saved = mgr.save_batch(job)?;
                    Ok(
                        json!({ "batch": saved, "rowIndex": idx, "error": err.message, "done": false }),
                    )
                }
            }
        }
        "batch.exportFailedCsv" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let job = mgr
                .get_batch(id)?
                .ok_or_else(|| invalid("Batch job not found"))?;
            Ok(
                json!({ "csv": export_failed_rows_csv(&job), "filename": format!("{}-failed.csv", job.id) }),
            )
        }
        "batch.exportWorkdir" => {
            let workdir = params["workdir"]
                .as_str()
                .ok_or_else(|| invalid("workdir is required"))?;
            let subpath = params["relativePath"]
                .as_str()
                .ok_or_else(|| invalid("relativePath is required"))?;
            let format = params["format"].as_str().unwrap_or("csv");
            let data: TabularData =
                serde_json::from_value(params.get("data").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid tabular data: {e}")))?;
            let saved = write_workdir_export(Path::new(workdir), subpath, format, &data)?;
            Ok(json!({ "path": saved.to_string_lossy() }))
        }
        "batch.handoffDownload" => {
            let source = params["sourcePath"]
                .as_str()
                .ok_or_else(|| invalid("sourcePath is required"))?;
            let workdir = params["workdir"]
                .as_str()
                .ok_or_else(|| invalid("workdir is required"))?;
            let target_name = params["targetName"]
                .as_str()
                .ok_or_else(|| invalid("targetName is required"))?;
            let saved = copy_handoff_download_to_workdir(
                Path::new(source),
                Path::new(workdir),
                target_name,
            )?;
            Ok(json!({ "path": saved.to_string_lossy() }))
        }
        "batch.readUploadFile" => {
            let path = params["path"]
                .as_str()
                .ok_or_else(|| invalid("path is required"))?;
            let (name, mime, data_url) = read_approved_upload_file(Path::new(path))?;
            Ok(json!({ "name": name, "mime": mime, "dataUrl": data_url }))
        }
        _ => Err(invalid(format!("Unknown automation method: {method}"))),
    }
}
