//! Unified Bridge automation subsystem: playbooks, site notes, hybrid replay, scheduler,
//! watches, inbox, HITL handoffs, visual audit log, and local CSV/TSV/JSON/XLSX batch runner.
mod action_label;
pub mod audit;
pub mod batch;
mod batch_runner;
mod batch_store;
pub mod cron;
pub mod handoff;
mod login;
pub mod playbook;
pub mod replay;
#[cfg(test)]
mod run_tests;
pub mod scheduler;
pub mod site_notes;
pub mod store;

use crate::MutexExt;
use crate::rpc::{ErrorCode, Retry, RpcError};
use crate::server::{conn::ServerState, now_ms};
use audit::{
    AUDIT_MAX_AGE_MS, AUDIT_MAX_RUNS, AUDIT_MAX_TOTAL_BYTES, AuditRun, list_audit_runs,
    load_audit_run,
};
use batch::{
    BatchJob, BatchRow, BatchRowStatus, MAX_TABULAR_BYTES, TabularData,
    assert_not_sensitive_location, assert_within_allowed_roots, copy_handoff_download_to_workdir,
    export_failed_rows_csv, parse_csv, parse_delimited, parse_json_tabular, parse_xlsx_bytes,
    read_approved_upload_file, read_tabular_file, sanitize_batch_job, write_workdir_export,
};
use handoff::{HandoffPause, load_handoffs, record_handoff, resolve_handoff};
use playbook::{
    Playbook, from_skill_markdown, matches_url_pattern, sanitize_playbook, to_skill_markdown,
};
use replay::{ReplayRequest, run_playbook_hybrid};
use scheduler::{
    Conversation, InboxItem, MAX_INBOX_ITEMS, PageWatch, ScheduleJob, execute_schedule_job,
    sanitize_schedule, sanitize_watch,
};
use serde_json::{Value, json};
use site_notes::{
    DEFAULT_SITE_CONTEXT_BUDGET_BYTES, SiteNote, build_site_context, matches_site_note,
    sanitize_site_note,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, atomic::AtomicBool};
use store::{
    MAX_STORE_ITEMS, check_store_capacity, delete_json_file, invalid, list_json_dir, read_json,
    truncate_utf8, validate_id, write_json_atomic,
};

pub struct AutomationManager {
    home: PathBuf,
    batches: batch_store::BatchStore,
    audits: Mutex<audit::AuditIndex>,
    active_handoffs: Mutex<std::collections::HashSet<String>>,
    schedule_lane: tokio::sync::Mutex<()>,
    /// A schedule or a watch waits for the browser. A table lets it go first, between two of its rows.
    turn_wanted: AtomicBool,
    reach: Mutex<Reach>,
    io_lock: Mutex<()>,
}

/// Since when Chrome can be reached, and when it last was.
#[derive(Default)]
struct Reach {
    since: u64,
    seen: u64,
}
/// The scheduler looks for Chrome every 15 seconds. Longer without one: Chrome was closed or the PC slept.
const REACH_GAP_MS: u64 = 60_000;

impl AutomationManager {
    pub fn new(home: PathBuf) -> Self {
        Self {
            schedule_lane: tokio::sync::Mutex::new(()),
            turn_wanted: AtomicBool::new(false),
            reach: Mutex::default(),
            batches: batch_store::BatchStore::new(home.join("data/batches")),
            home,
            audits: Mutex::default(),
            active_handoffs: Mutex::default(),
            io_lock: Mutex::new(()),
        }
    }

    pub fn home_dir(&self) -> &Path {
        &self.home
    }

    /// Chrome is there at `now`. Returns since when it has been, without a break.
    pub(crate) fn browser_seen(&self, now: u64) -> u64 {
        let mut reach = self.reach.lock_or_recover();
        if now.saturating_sub(reach.seen) > REACH_GAP_MS {
            reach.since = now;
        }
        reach.seen = now;
        reach.since
    }

    fn data_dir(&self) -> PathBuf {
        self.home.join("data")
    }
    fn playbooks_dir(&self) -> PathBuf {
        self.data_dir().join("playbooks")
    }
    fn playbook_revisions_dir(&self, id: &str) -> PathBuf {
        self.playbooks_dir().join(".revisions").join(id)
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
    fn inbox_path(&self) -> PathBuf {
        self.data_dir().join("inbox.json")
    }
    fn handoffs_path(&self) -> PathBuf {
        self.data_dir().join("handoffs.json")
    }

    // --- Playbooks ---
    pub fn list_playbooks(&self) -> Result<Vec<Playbook>, RpcError> {
        let mut list: Vec<Playbook> = list_json_dir(&self.playbooks_dir(), MAX_STORE_ITEMS)?;
        list.iter_mut().for_each(playbook::apply_current_rules);
        list.sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        Ok(list)
    }

    pub fn get_playbook(&self, id: &str) -> Result<Option<Playbook>, RpcError> {
        let id = validate_id(id)?;
        let mut saved: Option<Playbook> =
            read_json(&self.playbooks_dir().join(format!("{id}.json")))?;
        if let Some(pb) = &mut saved {
            playbook::apply_current_rules(pb);
        }
        Ok(saved)
    }

    /// Saving over a playbook keeps the version it replaces, as a patch does.
    pub fn save_playbook(&self, pb: Playbook) -> Result<Playbook, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let mut clean = sanitize_playbook(pb, now_ms())?;
        let old = self.get_playbook(&clean.id)?;
        if let Some(old) = &old {
            clean.updated_at = clean.updated_at.max(old.updated_at.saturating_add(1));
        }
        check_store_capacity(&self.playbooks_dir(), &clean.id, MAX_STORE_ITEMS)?;
        let same = |old: &Playbook| {
            Playbook {
                created_at: old.created_at,
                updated_at: old.updated_at,
                ..clean.clone()
            } == *old
        };
        match old.filter(|old| !same(old)) {
            Some(old) => {
                self.replace_playbook(&old, &clean)?;
            }
            None => write_json_atomic(
                &self.playbooks_dir().join(format!("{}.json", clean.id)),
                &clean,
            )?,
        }
        Ok(clean)
    }

    /// Adds a playbook that came as a file. One that is already here keeps its place: schedules and
    /// watches run it by its id, some of them with leave to write.
    pub fn import_playbook(&self, mut pb: Playbook) -> Result<Playbook, RpcError> {
        let (id, name) = (pb.id.trim().to_string(), pb.name.trim().to_string());
        let mut copy = 1;
        while self.get_playbook(&pb.id)?.is_some() {
            copy += 1;
            pb.id = format!("{}-{copy}", truncate_utf8(&id, 70));
            pb.name = format!("{} ({copy})", truncate_utf8(&name, 150));
        }
        self.save_playbook(pb)
    }

    /// Writes `new` over `old` and keeps `old` among the last three versions. Returns the kept version's id.
    fn replace_playbook(&self, old: &Playbook, new: &Playbook) -> Result<String, RpcError> {
        let dir = self.playbook_revisions_dir(&new.id);
        std::fs::create_dir_all(&dir)
            .map_err(|e| invalid(format!("Cannot create playbook revision dir: {e}")))?;
        // The file name is also the rollback order. Several edits in one millisecond
        // must sort by version, never by the random suffix.
        let kept = format!("{:016}-{}", new.updated_at, uuid::Uuid::new_v4().simple());
        let backup = dir.join(format!("{kept}.json"));
        write_json_atomic(&backup, old)?;
        if let Err(error) =
            write_json_atomic(&self.playbooks_dir().join(format!("{}.json", new.id)), new)
        {
            let _ = delete_json_file(&backup);
            return Err(error);
        }
        for oldest in self.list_playbook_revisions(&new.id)?.iter().skip(3) {
            let _ = delete_json_file(&dir.join(format!("{oldest}.json")));
        }
        Ok(kept)
    }

    pub fn delete_playbook(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        let _ = std::fs::remove_dir_all(self.playbook_revisions_dir(id));
        delete_json_file(&self.playbooks_dir().join(format!("{id}.json")))
    }

    pub fn list_playbook_revisions(&self, id: &str) -> Result<Vec<String>, RpcError> {
        let id = validate_id(id)?;
        let dir = self.playbook_revisions_dir(id);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok(vec![]);
        };
        let mut names: Vec<String> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.strip_suffix(".json").map(str::to_string)
            })
            .collect();
        names.sort();
        names.reverse();
        Ok(names)
    }

    /// Replaces one step in an existing playbook and keeps up to 3 previous revisions on disk for 1-click rollback.
    pub fn apply_playbook_patch(
        &self,
        id: &str,
        step_index: usize,
        mut patched_step: playbook::PlaybookStep,
    ) -> Result<(Playbook, String, usize), RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        let pb = self
            .get_playbook(id)?
            .ok_or_else(|| invalid("Playbook not found"))?;
        if step_index >= pb.steps.len() {
            return Err(invalid(format!(
                "stepIndex {step_index} is out of bounds (len={})",
                pb.steps.len()
            )));
        }
        if patched_step.id.trim().is_empty() {
            patched_step.id = pb.steps[step_index].id.clone();
        }
        let mut patched = pb.clone();
        patched.steps[step_index] = patched_step;
        let version = now_ms().max(pb.updated_at.saturating_add(1));
        let clean = sanitize_playbook(patched, version)?;
        let rev_id = self.replace_playbook(&pb, &clean)?;
        let remaining_revs = self.list_playbook_revisions(id)?.len();
        Ok((clean, rev_id, remaining_revs))
    }

    /// Restores the most recent (or specified) backup revision of a playbook.
    pub fn rollback_playbook(
        &self,
        id: &str,
        revision_id: Option<&str>,
    ) -> Result<(Playbook, usize), RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        let revs = self.list_playbook_revisions(id)?;
        let target_rev = match revision_id.filter(|r| !r.trim().is_empty()) {
            Some(req_rev) => {
                let clean_rev = validate_id(req_rev)?;
                if !revs.iter().any(|r| r == clean_rev) {
                    return Err(invalid("Requested playbook revision not found"));
                }
                clean_rev.to_string()
            }
            None => revs
                .first()
                .cloned()
                .ok_or_else(|| invalid("No previous playbook revision to restore"))?,
        };
        let rev_path = self
            .playbook_revisions_dir(id)
            .join(format!("{target_rev}.json"));
        let mut restored: Playbook =
            read_json(&rev_path)?.ok_or_else(|| invalid("Backup revision file is missing"))?;
        let current_updated = self.get_playbook(id)?.map_or(0, |p| p.updated_at);
        restored.updated_at = now_ms().max(current_updated.saturating_add(1));
        playbook::apply_current_rules(&mut restored);
        write_json_atomic(&self.playbooks_dir().join(format!("{id}.json")), &restored)?;
        let _ = delete_json_file(&rev_path);
        let remaining = self.list_playbook_revisions(id)?.len();
        Ok((restored, remaining))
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
        check_store_capacity(&self.site_notes_dir(), &clean.id, MAX_STORE_ITEMS)?;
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

    /// A playbook's sensitive inputs are typed by the user or skipped, never kept with a schedule or
    /// watch, whatever they are called.
    fn drop_sensitive(
        &self,
        playbook_id: Option<&str>,
        variables: &mut BTreeMap<String, String>,
    ) -> Result<(), RpcError> {
        if let Some(id) = playbook_id
            && !variables.is_empty()
            && let Some(pb) = self.get_playbook(id)?
        {
            let sensitive = playbook::sensitive_variables(&pb);
            variables.retain(|name, _| !sensitive.contains(name));
        }
        Ok(())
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

    pub fn save_schedule(&self, mut job: ScheduleJob) -> Result<ScheduleJob, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let now = now_ms();
        let previous = if job.id.trim().is_empty() {
            None
        } else {
            self.get_schedule(&job.id)?
        };
        // Timing, run history and the dedicated session belong to the Bridge.
        // Keep a pending deadline on simple edits, never take it from a stale form.
        job.next_due_at = previous
            .as_ref()
            .filter(|old| old.trigger == job.trigger && old.enabled && job.enabled)
            .and_then(|old| old.next_due_at);
        job.created_at = previous.as_ref().map_or(now, |old| old.created_at);
        job.run_count = previous.as_ref().map_or(0, |old| old.run_count);
        job.last_run_at = previous.as_ref().and_then(|old| old.last_run_at);
        job.last_summary = previous
            .as_ref()
            .map(|old| old.last_summary.clone())
            .unwrap_or_default();
        job.last_status = previous
            .as_ref()
            .map(|old| old.last_status.clone())
            .unwrap_or_default();
        let mut clean = sanitize_schedule(job, now)?;
        self.drop_sensitive(clean.playbook_id.as_deref(), &mut clean.variables)?;
        (clean.dedicated_session_id, clean.dedicated_profile_id) = previous
            .as_ref()
            .filter(|old| {
                clean.session_isolation == scheduler::SessionIsolation::Dedicated
                    && old.session_isolation == clean.session_isolation
                    && old.profile_id == clean.profile_id
            })
            .map(|old| {
                (
                    old.dedicated_session_id.clone(),
                    old.dedicated_profile_id.clone(),
                )
            })
            .unwrap_or_default();
        if let Some(old) = previous {
            clean.updated_at = clean.updated_at.max(old.updated_at.saturating_add(1));
        }
        check_store_capacity(&self.schedules_dir(), &clean.id, MAX_STORE_ITEMS)?;
        let path = self.schedules_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub(crate) fn update_schedule_if_exists<F>(
        &self,
        id: &str,
        mutate: F,
    ) -> Result<Option<ScheduleJob>, RpcError>
    where
        F: FnOnce(&mut ScheduleJob),
    {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        let path = self.schedules_dir().join(format!("{id}.json"));
        let Some(mut cur) = read_json::<ScheduleJob>(&path)? else {
            return Ok(None);
        };
        mutate(&mut cur);
        write_json_atomic(&path, &cur)?;
        Ok(Some(cur))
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

    pub fn get_watch(&self, id: &str) -> Result<Option<PageWatch>, RpcError> {
        let id = validate_id(id)?;
        read_json(&self.watches_dir().join(format!("{id}.json")))
    }

    pub fn save_watch(&self, watch: PageWatch) -> Result<PageWatch, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let now = now_ms();
        let mut clean = sanitize_watch(watch, now)?;
        self.drop_sensitive(clean.playbook_id.as_deref(), &mut clean.variables)?;
        // What has happened so far belongs to the Bridge, not to the form that is saved.
        let old = self.get_watch(&clean.id)?;
        let kept = old.as_ref();
        clean.created_at = kept.map_or(now, |old| old.created_at);
        clean.last_checked_at = kept.and_then(|old| old.last_checked_at);
        clean.last_changed_at = kept.and_then(|old| old.last_changed_at);
        clean.trigger_count = kept.map_or(0, |old| old.trigger_count);
        clean.last_status = kept.map_or_else(String::new, |old| old.last_status.clone());
        clean.last_summary = kept.map_or_else(String::new, |old| old.last_summary.clone());
        clean.recent_events = kept.map_or_else(Vec::new, |old| old.recent_events.clone());
        (clean.dedicated_session_id, clean.dedicated_profile_id) = kept
            .filter(|old| old.profile_id == clean.profile_id)
            .map(|old| {
                (
                    old.dedicated_session_id.clone(),
                    old.dedicated_profile_id.clone(),
                )
            })
            .unwrap_or_default();
        // A change that waits for the browser is followed up by the watch that saw it, not by another one.
        clean.pending_change = kept
            .filter(|old| {
                clean.enabled && (&old.url, &old.playbook_id) == (&clean.url, &clean.playbook_id)
            })
            .and_then(|old| old.pending_change.clone());
        if clean.pending_change.is_none() {
            clean.last_summary = clean.last_summary.replace(scheduler::LATER, "");
        }
        if let Some(old) = old {
            clean.updated_at = clean.updated_at.max(old.updated_at.saturating_add(1));
        }
        check_store_capacity(&self.watches_dir(), &clean.id, MAX_STORE_ITEMS)?;
        let path = self.watches_dir().join(format!("{}.json", clean.id));
        write_json_atomic(&path, &clean)?;
        Ok(clean)
    }

    pub(crate) fn update_watch_if_exists<F>(
        &self,
        id: &str,
        mutate: F,
    ) -> Result<Option<PageWatch>, RpcError>
    where
        F: FnOnce(&mut PageWatch),
    {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        let path = self.watches_dir().join(format!("{id}.json"));
        let Some(mut cur) = read_json::<PageWatch>(&path)? else {
            return Ok(None);
        };
        mutate(&mut cur);
        write_json_atomic(&path, &cur)?;
        Ok(Some(cur))
    }

    pub fn delete_watch(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let id = validate_id(id)?;
        delete_json_file(&self.watches_dir().join(format!("{id}.json")))
    }

    // --- Inbox ---
    pub fn list_inbox(&self) -> Result<Vec<InboxItem>, RpcError> {
        let mut items = read_json::<Vec<InboxItem>>(&self.inbox_path())?.unwrap_or_default();
        // A resolved handoff remains in history, but no longer needs attention.
        if items.iter().any(|i| !i.read && i.handoff_id.is_some()) {
            let pauses = self.list_handoffs()?;
            for item in &mut items {
                if let Some(id) = &item.handoff_id {
                    item.read |= !pauses.iter().any(|h| h.id == *id && !h.resolved);
                }
            }
        }
        Ok(items)
    }

    /// What the user has not seen yet, and what waits for them. A waiting run is counted by its
    /// pause; the line about it in the records is not a second thing to look at.
    pub fn attention(&self) -> Result<(usize, usize), RpcError> {
        let unread = |i: &&InboxItem| !i.read && i.handoff_id.is_none();
        Ok((
            self.list_inbox()?.iter().filter(unread).count(),
            self.list_handoffs()?.iter().filter(|h| !h.resolved).count(),
        ))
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
        conversation: Option<Conversation>,
    ) -> Result<InboxItem, RpcError> {
        let _guard = self.io_lock.lock_or_recover();
        let (session_id, profile_id) = conversation.map(|c| (c.session, c.profile)).unzip();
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
            profile_id: profile_id.flatten(),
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
        crate::blocking_io(|| {
            self.audits.lock_or_recover().save(
                &self.audit_dir(),
                run,
                now_ms(),
                AUDIT_MAX_RUNS,
                AUDIT_MAX_AGE_MS,
                AUDIT_MAX_TOTAL_BYTES,
            )
        })
    }

    pub fn audit_summaries(&self) -> Result<Vec<audit::AuditSummary>, RpcError> {
        crate::blocking_io(|| self.audits.lock_or_recover().list(&self.audit_dir()))
    }

    pub fn list_audit_runs(&self) -> Result<Vec<AuditRun>, RpcError> {
        list_audit_runs(&self.audit_dir())
    }

    pub fn get_audit_run(&self, id: &str) -> Result<Option<AuditRun>, RpcError> {
        load_audit_run(&self.audit_dir(), id)
    }

    // --- Batch Jobs ---
    pub fn list_batches(&self) -> Result<Vec<BatchJob>, RpcError> {
        self.batches.list(Clone::clone)
    }
    pub fn get_batch(&self, id: &str) -> Result<Option<BatchJob>, RpcError> {
        self.batches.get(id, Clone::clone)
    }
    pub fn save_batch(&self, job: BatchJob) -> Result<BatchJob, RpcError> {
        self.batches.save(sanitize_batch_job(job, now_ms())?)
    }
    pub fn delete_batch(&self, id: &str) -> Result<bool, RpcError> {
        self.batches.delete(id)
    }
}

pub(crate) fn emit_automation_event(state: &ServerState, data: Value) {
    state
        .registry
        .broadcast(&crate::rpc::Envelope::evt("automation.event", data).to_text());
}

fn control_batch(state: &ServerState, id: &str, params: &Value) -> Result<Value, RpcError> {
    let reply = batch_runner::control(state, id, params)?;
    if params["action"] == "cancel" {
        handoff::retire_batch(state, id)?;
        state.broadcast_status();
    }
    batch_changed(state, id);
    Ok(reply)
}

fn batch_changed(state: &ServerState, id: &str) {
    emit_automation_event(state, json!({"kind": "batch.changed", "id": id}));
}

/// Any run can end while the panel shows the records: the user's, an agent's, a schedule's or a table's.
fn audit_saved(state: &ServerState, run: &AuditRun) {
    emit_automation_event(
        state,
        json!({"kind": "audit.saved", "id": run.id, "playbookId": run.playbook_id, "status": run.status}),
    );
}

fn ensure_selected_browser(state: &ServerState, client_id: Option<&str>) -> Result<(), RpcError> {
    if let (Some(caller), Some(selected)) = (client_id, state.registry.selected_client())
        && caller != selected
    {
        return Err(RpcError::new(
            ErrorCode::BrowserBusy,
            Retry::Never,
            "Another Chrome profile is currently selected for automation. Switch browser selection in the Browser tab first.",
        ));
    }
    Ok(())
}

fn registered_profile_dirs(state: &ServerState) -> Vec<PathBuf> {
    let Ok(listed) = state.runtime.list() else {
        return Vec::new();
    };
    listed["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["directory"].as_str())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .collect()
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
            | "playbook.applyPatch"
            | "playbook.rollback"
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
            | "handoff.resume"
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
    client_id: Option<&str>,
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
            emit_automation_event(state, json!({ "kind": "playbook.saved", "id": saved.id }));
            Ok(json!({ "playbook": saved }))
        }
        "playbook.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            // What runs it stops first: if that or the deletion fails, the user can try again.
            scheduler::release_playbook(state, validate_id(id)?)?;
            let deleted = mgr.delete_playbook(id)?;
            if deleted {
                emit_automation_event(state, json!({ "kind": "playbook.deleted", "id": id }));
            }
            Ok(json!({ "deleted": deleted }))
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
            let id = parsed.id.clone();
            let saved = mgr.import_playbook(parsed)?;
            emit_automation_event(state, json!({ "kind": "playbook.saved", "id": saved.id }));
            Ok(json!({ "renamed": saved.id != id.trim(), "playbook": saved }))
        }
        "playbook.run" => {
            ensure_selected_browser(state, client_id)?;
            let req: ReplayRequest = serde_json::from_value(params.clone())
                .map_err(|e| invalid(format!("Invalid replay request: {e}")))?;
            if req.batch_id.is_some() || req.batch_row_index.is_some() || req.resume_from_step != 0
            {
                return Err(invalid("인계 ID를 사용해 대기 중인 단계를 재개하세요."));
            }
            let outcome = run_playbook_hybrid(state, req).await?;
            serde_json::to_value(outcome).map_err(|e| invalid(e.to_string()))
        }
        "playbook.applyPatch" => {
            let id = params["playbookId"]
                .as_str()
                .or_else(|| params["id"].as_str())
                .ok_or_else(|| invalid("playbookId is required"))?;
            let step_index = params["stepIndex"]
                .as_u64()
                .ok_or_else(|| invalid("stepIndex is required"))?
                as usize;
            let step: playbook::PlaybookStep =
                serde_json::from_value(params.get("step").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid patched step: {e}")))?;
            let (saved, revision_id, revision_count) =
                mgr.apply_playbook_patch(id, step_index, step)?;
            emit_automation_event(state, json!({ "kind": "playbook.saved", "id": saved.id }));
            Ok(json!({
                "playbook": saved,
                "revisionId": revision_id,
                "revisionCount": revision_count
            }))
        }
        "playbook.rollback" => {
            let id = params["playbookId"]
                .as_str()
                .or_else(|| params["id"].as_str())
                .ok_or_else(|| invalid("playbookId is required"))?;
            let rev = params.get("revisionId").and_then(Value::as_str);
            let (restored, revision_count) = mgr.rollback_playbook(id, rev)?;
            emit_automation_event(
                state,
                json!({ "kind": "playbook.saved", "id": restored.id }),
            );
            Ok(json!({
                "playbook": restored,
                "revisionCount": revision_count
            }))
        }
        "handoff.resume" => {
            ensure_selected_browser(state, client_id)?;
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let outcome = handoff::resume(state, id).await?;
            serde_json::to_value(outcome).map_err(|e| invalid(e.to_string()))
        }
        "sitenote.list" => Ok(json!({ "notes": mgr.list_site_notes()? })),
        "sitenote.save" => {
            let note: SiteNote =
                serde_json::from_value(params.get("note").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid site note: {e}")))?;
            let saved = mgr.save_site_note(note)?;
            emit_automation_event(state, json!({ "kind": "sitenote.saved", "id": saved.id }));
            Ok(json!({ "note": saved }))
        }
        "sitenote.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let deleted = mgr.delete_site_note(id)?;
            if deleted {
                emit_automation_event(state, json!({ "kind": "sitenote.deleted", "id": id }));
            }
            Ok(json!({ "deleted": deleted }))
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

        "schedule.list" if params["includePlaybooks"] == true => {
            let choices: Vec<_> = mgr
                .list_playbooks()?
                .into_iter()
                .filter(|pb| !pb.steps.is_empty())
                .map(|pb| json!({"id": pb.id, "name": pb.name, "variables": pb.variables}))
                .collect();
            Ok(json!({ "schedules": mgr.list_schedules()?, "choices": choices }))
        }
        "schedule.list" => Ok(json!({ "schedules": mgr.list_schedules()? })),
        "schedule.save" => {
            let job: ScheduleJob =
                serde_json::from_value(params.get("schedule").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid schedule: {e}")))?;
            let saved = mgr.save_schedule(job)?;
            emit_automation_event(state, json!({"kind": "schedule.saved", "id": saved.id}));
            Ok(json!({ "schedule": saved }))
        }
        "schedule.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let deleted = mgr.delete_schedule(id)?;
            if deleted {
                scheduler::retire_runs(state, "schedule", id)?;
                emit_automation_event(state, json!({"kind": "schedule.deleted", "id": id}));
            }
            Ok(json!({ "deleted": deleted }))
        }
        "schedule.toggle" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let enabled = params["enabled"]
                .as_bool()
                .ok_or_else(|| invalid("enabled boolean is required"))?;
            let now = now_ms();
            let mut next_err: Option<RpcError> = None;
            let saved = mgr
                .update_schedule_if_exists(id, |job| {
                    if enabled {
                        match cron::next_due_ms(&job.trigger, now) {
                            Ok(Some(next)) => job.next_due_at = Some(next),
                            Ok(None) => {
                                next_err = Some(invalid("다음 실행 시각이 없습니다."));
                                return;
                            }
                            Err(e) => {
                                next_err = Some(e);
                                return;
                            }
                        }
                    }
                    job.enabled = enabled;
                    job.updated_at = now.max(job.updated_at.saturating_add(1));
                })?
                .ok_or_else(|| invalid("Schedule not found"))?;
            if let Some(err) = next_err {
                return Err(err);
            }
            emit_automation_event(state, json!({"kind": "schedule.saved", "id": saved.id}));
            Ok(json!({ "schedule": saved }))
        }
        "schedule.runNow" => {
            ensure_selected_browser(state, client_id)?;
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let _permit = mgr.schedule_lane.try_lock().map_err(|_| {
                RpcError::new(
                    ErrorCode::BrowserBusy,
                    Retry::Safe,
                    "다른 예약이나 감시가 실행 중입니다. 끝난 뒤 다시 실행하세요.",
                )
            })?;
            let before = mgr
                .get_schedule(id)?
                .ok_or_else(|| invalid("Schedule not found"))?;
            // The run that waits for an answer is only given up for one that can begin.
            if !scheduler::may_begin(
                state,
                before.playbook_id.as_deref(),
                before.profile_id.as_deref(),
            ) {
                return Err(replay::occupied());
            }
            scheduler::retire_runs(state, "schedule", id)?;
            let job = mgr
                .update_schedule_if_exists(id, |job| {
                    job.run_count = job.run_count.saturating_add(1);
                    job.last_run_at = Some(now_ms());
                    job.last_status = "running".into();
                    job.last_summary = "실행 중".into();
                    job.updated_at = now_ms().max(job.updated_at.saturating_add(1));
                })?
                .ok_or_else(|| invalid("Schedule not found"))?;
            execute_schedule_job(state, &before, job, false).await
        }

        "watch.list" => Ok(json!({ "watches": mgr.list_watches()? })),
        "watch.save" => {
            let watch: PageWatch =
                serde_json::from_value(params.get("watch").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid page watch: {e}")))?;
            let saved = mgr.save_watch(watch)?;
            emit_automation_event(state, json!({"kind": "watch.saved", "id": saved.id}));
            Ok(json!({ "watch": saved }))
        }
        "watch.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let deleted = mgr.delete_watch(id)?;
            if deleted {
                scheduler::retire_runs(state, "watch", id)?;
                emit_automation_event(state, json!({"kind": "watch.deleted", "id": id}));
            }
            Ok(json!({ "deleted": deleted }))
        }
        "watch.reportChange" => {
            ensure_selected_browser(state, client_id)?;
            scheduler::report_change(state, params, client_id).await
        }

        "inbox.list" if params["summary"] == true => {
            let (unread, pending) = mgr.attention()?;
            Ok(json!({ "unread": unread, "pending": pending }))
        }
        "inbox.list" => Ok(json!({ "items": mgr.list_inbox()? })),
        "inbox.markRead" => {
            let id = params.get("id").and_then(Value::as_str);
            let count = mgr.mark_inbox_read(id)?;
            if count > 0 {
                emit_automation_event(state, json!({"kind":"inbox.read"}));
            }
            Ok(json!({ "updated": count }))
        }

        "audit.list" if params["summary"] == true => Ok(json!({ "runs": mgr.audit_summaries()? })),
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
            audit_saved(state, &saved);
            Ok(json!({ "run": saved }))
        }

        "handoff.list" => {
            let mut handoffs = mgr.list_handoffs()?;
            handoffs.iter_mut().for_each(HandoffPause::hide_pages);
            Ok(json!({ "handoffs": handoffs }))
        }
        "handoff.report" => {
            let pause: HandoffPause =
                serde_json::from_value(params.get("handoff").cloned().unwrap_or(Value::Null))
                    .map_err(|e| invalid(format!("Invalid handoff payload: {e}")))?;
            if pause.playbook_id.is_some()
                || pause.batch_id.is_some()
                || pause.resuming
                || pause.resume_step.is_some()
            {
                return Err(invalid("Use a playbook to create a resumable handoff."));
            }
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
            let resolved = handoff::close(mgr, id, params["review"] == true)?;
            if let Some(ref h) = resolved {
                if let Some(owner) = &h.owner {
                    scheduler::given_up(mgr, owner)?;
                }
                emit_automation_event(state, json!({"kind": "handoff.resolved", "handoff": h}));
            }
            Ok(json!({ "handoff": resolved }))
        }

        "batch.parseFile" => {
            let path = params["path"]
                .as_str()
                .ok_or_else(|| invalid("path is required"))?;
            let sheet = params.get("sheet").and_then(Value::as_str);
            let data = read_tabular_file(Path::new(path), sheet, mgr.home_dir())?;
            Ok(json!({ "data": data }))
        }
        "batch.parseInline" => {
            let format = params["format"]
                .as_str()
                .ok_or_else(|| invalid("format is required"))?
                .to_ascii_lowercase();
            let sheet = params
                .get("sheet")
                .and_then(Value::as_str)
                .map(str::to_string);
            let text_opt = params
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_string);
            let b64_opt = params
                .get("base64")
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(ref b64) = b64_opt
                && b64.len() > (MAX_TABULAR_BYTES * 4 / 3) + 16
            {
                return Err(invalid("Spreadsheet base64 input exceeds 10 MiB limit"));
            }
            let data = crate::blocking_io(move || match format.as_str() {
                "csv" => parse_csv(
                    text_opt
                        .as_deref()
                        .ok_or_else(|| invalid("text is required"))?,
                ),
                "tsv" => parse_delimited(
                    text_opt
                        .as_deref()
                        .ok_or_else(|| invalid("text is required"))?,
                    '\t',
                ),
                "json" => parse_json_tabular(
                    text_opt
                        .as_deref()
                        .ok_or_else(|| invalid("text is required"))?,
                ),
                "xlsx" | "xls" | "ods" => {
                    let b64 = b64_opt
                        .as_deref()
                        .ok_or_else(|| invalid("base64 is required for spreadsheet input"))?;
                    let bytes = batch::b64_decode(b64)?;
                    parse_xlsx_bytes(&bytes, sheet.as_deref())
                }
                other => Err(invalid(format!("Unsupported format: {other}"))),
            })?;
            Ok(json!({ "data": data }))
        }
        "batch.list" => {
            let batches = if params["summary"] == true || params["delta"] == true {
                mgr.batches.summaries()?
            } else {
                mgr.batches.list(|job| batch_store::view(job, params))?
            };
            let batches = batches.into_iter().map(|job| mgr.batches.told(job));
            Ok(json!({ "batches": batches.collect::<Vec<_>>() }))
        }
        "batch.get" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let batch = mgr.batches.get(id, |job| batch_store::view(job, params))?;
            Ok(json!({ "batch": batch.map(|job| mgr.batches.told(job)) }))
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
                revision: 0,
                id: String::new(),
                name: name.to_string(),
                playbook_id: playbook_id.to_string(),
                column_map,
                allow_unattended_write: params["allowUnattendedWrite"] == true,
                status: "idle".into(),
                current_row: 0,
                tab_id: None,
                active_operation_id: None,
                pending_handoff_id: None,
                columns: data.columns,
                rows,
                created_at: 0,
                updated_at: 0,
            };
            let saved = mgr.save_batch(job)?;
            batch_changed(state, &saved.id);
            Ok(json!({ "batch": batch_store::view(&saved,params) }))
        }
        "batch.delete" => {
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let deleted = mgr.delete_batch(id)?;
            handoff::retire_batch(state, id)?;
            batch_changed(state, id);
            Ok(json!({ "deleted": deleted }))
        }
        "batch.control" => {
            ensure_selected_browser(state, client_id)?;
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            control_batch(state, id, params)
        }
        "batch.runNext" => {
            ensure_selected_browser(state, client_id)?;
            let id = params["id"]
                .as_str()
                .ok_or_else(|| invalid("id is required"))?;
            let reply = batch_runner::run_next(state, id, params).await;
            // Rows follow each other quickly; other screens only need to know when they stop.
            if !matches!(&reply, Ok(out) if out["batch"]["status"] == "running") {
                batch_changed(state, id);
            }
            reply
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
            let wd = Path::new(workdir);
            assert_not_sensitive_location(wd, mgr.home_dir())?;
            assert_within_allowed_roots(wd, &registered_profile_dirs(state))?;
            let saved = write_workdir_export(wd, subpath, format, &data)?;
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
            let src = Path::new(source);
            let wd = Path::new(workdir);
            assert_not_sensitive_location(src, mgr.home_dir())?;
            assert_not_sensitive_location(wd, mgr.home_dir())?;
            assert_within_allowed_roots(wd, &registered_profile_dirs(state))?;
            let saved = copy_handoff_download_to_workdir(src, wd, target_name)?;
            Ok(json!({ "path": saved.to_string_lossy() }))
        }
        "batch.readUploadFile" => {
            let path = params["path"]
                .as_str()
                .ok_or_else(|| invalid("path is required"))?;
            let p = Path::new(path);
            assert_not_sensitive_location(p, mgr.home_dir())?;
            assert_within_allowed_roots(p, &registered_profile_dirs(state))?;
            let (name, mime, data_url) = read_approved_upload_file(p)?;
            Ok(json!({ "name": name, "mime": mime, "dataUrl": data_url }))
        }
        _ => Err(invalid(format!("Unknown automation method: {method}"))),
    }
}

#[cfg(test)]
mod p5_patch_and_flexibility_tests {
    use super::*;
    use playbook::{PlaybookStep, RepeatNext};
    use replay::plan_replay_segment;

    #[test]
    fn playbook_patch_keeps_last_three_revisions_and_rolls_back() {
        let dir = std::env::temp_dir().join(format!(
            "ab-pb-patch-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = AutomationManager::new(dir.clone());
        let pb = mgr
            .save_playbook(Playbook {
                id: "erp-flow".into(),
                name: "ERP 승인".into(),
                start_url: "https://erp.example.test/".into(),
                steps: vec![PlaybookStep {
                    id: "step-1".into(),
                    tool: "click".into(),
                    find: Some("결재 v0".into()),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(pb.steps[0].find.as_deref(), Some("결재 v0"));

        // Simulate multiple edits inside a clock tick, independent of disk speed.
        let mut ahead = pb.clone();
        ahead.updated_at = now_ms() + 60_000;
        write_json_atomic(&mgr.playbooks_dir().join("erp-flow.json"), &ahead).unwrap();
        let mut previous = ahead.updated_at;
        for v in 1..=5 {
            let (updated, rev, count) = mgr
                .apply_playbook_patch(
                    "erp-flow",
                    0,
                    PlaybookStep {
                        id: "step-1".into(),
                        tool: "click".into(),
                        find: Some(format!("결재 v{v}")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                updated.steps[0].find.as_deref(),
                Some(format!("결재 v{v}").as_str())
            );
            assert!(count <= 3, "revisions must be capped at 3, got {count}");
            assert!(updated.updated_at > previous);
            assert!(rev.starts_with(&format!("{:016}-", updated.updated_at)));
            assert_eq!(mgr.list_playbook_revisions("erp-flow").unwrap()[0], rev);
            previous = updated.updated_at;
        }
        assert_eq!(mgr.list_playbook_revisions("erp-flow").unwrap().len(), 3);

        let (rolled, remaining) = mgr.rollback_playbook("erp-flow", None).unwrap();
        assert_eq!(rolled.steps[0].find.as_deref(), Some("결재 v4"));
        assert_eq!(remaining, 2);

        let (rolled2, remaining2) = mgr.rollback_playbook("erp-flow", None).unwrap();
        assert_eq!(rolled2.steps[0].find.as_deref(), Some("결재 v3"));
        assert_eq!(remaining2, 1);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn optional_save_as_and_repeat_next_sanitize_and_plan_deferred_step_vars() {
        let pb = sanitize_playbook(
            Playbook {
                id: "collect-table".into(),
                name: "표 수집".into(),
                start_url: "https://app.example.test/list".into(),
                steps: vec![
                    PlaybookStep {
                        id: "s1".into(),
                        tool: "click".into(),
                        find: Some("쿠키 닫기".into()),
                        optional: true,
                        ..Default::default()
                    },
                    PlaybookStep {
                        id: "s2".into(),
                        tool: "extract".into(),
                        kind: Some("text".into()),
                        save_as: Some("order_code".into()),
                        repeat_next: Some(RepeatNext {
                            next_find: "다음 페이지".into(),
                            max_pages: 99,
                        }),
                        ..Default::default()
                    },
                    PlaybookStep {
                        id: "s3".into(),
                        tool: "fill".into(),
                        find: Some("메모".into()),
                        text: Some("코드: {{steps.order_code}}".into()),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            1000,
        )
        .unwrap();
        assert!(pb.steps[0].optional);
        assert_eq!(pb.steps[1].save_as.as_deref(), Some("order_code"));
        assert_eq!(pb.steps[1].repeat_next.as_ref().unwrap().max_pages, 30);

        let planned = plan_replay_segment(&pb, &BTreeMap::new(), 0).unwrap();
        assert_eq!(planned.batch_steps.len(), 3);
        assert_eq!(
            planned.batch_steps[2].2["text"],
            "코드: {{steps.order_code}}"
        );
    }
}
