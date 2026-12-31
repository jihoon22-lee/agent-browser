//! A batch checkpoint remains a complete, readable BatchJob. Only progress (never input
//! columns) is appended between checkpoints. A row cannot start before its claim is durable.
use super::batch::{BatchJob, BatchRowStatus};
use super::store::{
    MAX_STORE_ITEMS, check_store_capacity, delete_json_file, invalid, io_err, read_json,
    validate_id, write_json_atomic,
};
use crate::{
    MutexExt,
    rpc::{ErrorCode, Retry, RpcError},
    server::now_ms,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;

/// A page that runs a table asks for the next row as soon as the last one is done. After this long
/// without a word nobody runs it any more.
const QUIET: Duration = Duration::from_secs(10);

type RowChange = (usize, BatchRowStatus, u32, Option<String>, Option<String>);

#[derive(Serialize, Deserialize)]
struct Change {
    revision: u64,
    status: String,
    current: usize,
    tab: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    handoff: Option<String>,
    updated: u64,
    rows: Vec<RowChange>,
}

fn append(path: &Path, change: &Change) -> Result<(), RpcError> {
    let mut buf = serde_json::to_vec(change).map_err(|e| invalid(e.to_string()))?;
    buf.push(b'\n');
    let mut opts = fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .map_err(|e| io_err("open batch progress", e))?;
    file.write_all(&buf)
        .and_then(|_| file.sync_data())
        .map_err(|e| io_err("save batch progress", e))
}

fn replay(path: &Path, job: &mut BatchJob) -> Result<(), RpcError> {
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(io_err("read batch progress", e)),
    };
    // An interrupted last write has no commit marker. A complete damaged record
    // must stop the job, not restore the older rows as runnable.
    let end = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |n| n + 1);
    for line in bytes[..end]
        .split(|b| *b == b'\n')
        .filter(|l| !l.is_empty())
    {
        let c: Change =
            serde_json::from_slice(line).map_err(|_| invalid("Damaged batch progress"))?;
        if c.revision <= job.revision {
            continue;
        }
        if job.revision.checked_add(1) != Some(c.revision) {
            return Err(invalid("Incomplete batch progress"));
        }
        for (i, status, attempts, error, audit_id) in c.rows {
            let row = job
                .rows
                .get_mut(i)
                .ok_or_else(|| invalid("Missing batch progress row"))?;
            row.status = status;
            row.attempts = attempts;
            row.error = error;
            row.audit_id = audit_id;
        }
        job.revision = c.revision;
        job.status = c.status;
        job.current_row = c.current;
        job.tab_id = c.tab;
        job.pending_handoff_id = c.handoff;
        job.updated_at = c.updated;
    }
    if end != bytes.len() {
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|f| f.set_len(end as u64))
            .map_err(|e| io_err("repair incomplete batch progress", e))?;
    }
    Ok(())
}

pub(super) fn summary(job: &BatchJob) -> Value {
    let mut succeeded = 0;
    let mut failed = 0;
    let mut paused = 0;
    let mut review = 0;
    for row in &job.rows {
        match row.status {
            BatchRowStatus::Succeeded => succeeded += 1,
            BatchRowStatus::Failed => failed += 1,
            BatchRowStatus::PausedHandoff => paused += 1,
            // Going on from its pause: the rest of the table still waits for this row.
            BatchRowStatus::Running if job.pending_handoff_id.is_some() => paused += 1,
            BatchRowStatus::NeedsReview => review += 1,
            _ => {}
        }
    }
    json!({"id":job.id,"name":job.name,"status":job.status,"currentRow":job.current_row,
        "playbookId":job.playbook_id,"tabId":job.tab_id,"updatedAt":job.updated_at,"revision":job.revision,
        "total":job.rows.len(),"succeeded":succeeded,"failed":failed,"paused":paused,"needsReview":review})
}

pub(super) fn view(job: &BatchJob, params: &Value) -> Value {
    if params["delta"] == true || params["summary"] == true {
        return summary(job);
    }
    if let Some(n) = params["limit"].as_u64() {
        // `only: "trouble"` leaves the rows the user has to look at; `offset` counts within them.
        let trouble = params["only"] == "trouble";
        let rows: Vec<_> = job
            .rows
            .iter()
            .filter(|row| {
                !trouble
                    || matches!(
                        row.status,
                        BatchRowStatus::Failed
                            | BatchRowStatus::PausedHandoff
                            | BatchRowStatus::NeedsReview
                    )
            })
            .skip(params["offset"].as_u64().unwrap_or(0) as usize)
            .take(n.clamp(1, 100) as usize)
            .collect();
        let mut s = summary(job);
        s["columns"] = json!(job.columns);
        s["rows"] = json!(rows);
        return s;
    }
    json!(job)
}

pub(super) fn busy() -> RpcError {
    RpcError::new(
        ErrorCode::BrowserBusy,
        Retry::Safe,
        "A row of this batch is already running.",
    )
}

pub(super) struct Slot {
    path: PathBuf,
    pub job: Option<BatchJob>,
    pub active: Option<u64>,
}
pub(super) type Handle = Arc<Mutex<Slot>>;

impl Slot {
    fn load(&mut self) -> Result<(), RpcError> {
        if self.job.is_some() {
            return Ok(());
        }
        let Some(mut job) = read_json::<BatchJob>(&self.path)? else {
            return Ok(());
        };
        if job.rows.iter().enumerate().any(|(i, r)| r.index != i) {
            return Err(invalid("Batch row indices do not match the stored input."));
        }
        replay(&self.path.with_extension("progress"), &mut job)?;
        if self.active.is_none() {
            let mut recovered = false;
            for row in &mut job.rows {
                if row.status == BatchRowStatus::Running {
                    row.status = BatchRowStatus::NeedsReview;
                    row.error = Some("작업이 중단됐습니다. 실제 처리 여부를 확인하세요.".into());
                    recovered = true;
                }
            }
            if recovered || job.active_operation_id.is_some() {
                if job.status != "cancelled" {
                    job.status = "paused".into();
                }
                job.active_operation_id = None;
                job.updated_at = now_ms();
                write_json_atomic(&self.path, &job)?;
                delete_json_file(&self.path.with_extension("progress"))?;
            }
        }
        self.job = Some(job);
        Ok(())
    }

    pub fn read(&mut self) -> Result<&BatchJob, RpcError> {
        self.load()?;
        self.job
            .as_ref()
            .ok_or_else(|| invalid("Batch job not found"))
    }

    /// Validate all preconditions before mutating. If persistence fails, force a fresh read.
    pub fn update<T>(
        &mut self,
        change: impl FnOnce(&mut BatchJob) -> Result<(T, Vec<usize>), RpcError>,
    ) -> Result<T, RpcError> {
        self.load()?;
        let job = self
            .job
            .as_mut()
            .ok_or_else(|| invalid("Batch job not found"))?;
        let (result, indices) = change(job)?;
        job.revision = job.revision.saturating_add(1);
        job.updated_at = now_ms();
        let path = self.path.with_extension("progress");
        let delta = Change {
            revision: job.revision,
            status: job.status.clone(),
            current: job.current_row,
            tab: job.tab_id,
            handoff: job.pending_handoff_id.clone(),
            updated: job.updated_at,
            rows: indices
                .into_iter()
                .map(|i| {
                    let r = &job.rows[i];
                    (i, r.status, r.attempts, r.error.clone(), r.audit_id.clone())
                })
                .collect(),
        };
        if let Err(err) = append(&path, &delta) {
            self.job = None;
            return Err(err);
        }
        // A failed compaction leaves the authoritative log intact. Old deltas are
        // ignored if a process stops after replacing the checkpoint but before removal.
        if (job.revision.is_multiple_of(512)
            || matches!(job.status.as_str(), "completed" | "cancelled"))
            && write_json_atomic(&self.path, job).is_ok()
        {
            let _ = delete_json_file(&path);
        }
        Ok(result)
    }
}

type Stamp = (u64, std::time::SystemTime);

fn stamp(path: &Path) -> std::io::Result<Stamp> {
    let meta = path.metadata()?;
    Ok((meta.len(), meta.modified()?))
}

// A summary can outlive a spreadsheet in the working set, but never an open
// handle. Changes inside this process remove the summary before loading a job.
// The stamps also notice files replaced or removed outside the process.
fn stamps(path: &Path) -> Option<(Stamp, Option<Stamp>)> {
    let checkpoint = stamp(path).ok()?;
    let log = match stamp(&path.with_extension("progress")) {
        Ok(s) => Some(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return None,
    };
    Some((checkpoint, log))
}

struct ColdSummary {
    stamp: (Stamp, Option<Stamp>),
    updated: u64,
    value: Value,
}

#[derive(Default)]
struct WorkingSet {
    open: VecDeque<(String, Handle)>,
    cold: HashMap<String, ColdSummary>,
}

fn cache_key(id: &str) -> String {
    if cfg!(windows) {
        id.to_ascii_lowercase()
    } else {
        id.into()
    }
}

/// Requests that are on their way for a table, and when the last one came or was answered.
struct Run {
    asking: u32,
    since: Instant,
}

/// A request to run a table, for as long as it takes.
pub(super) struct Turn<'a> {
    store: &'a BatchStore,
    key: String,
    /// Nobody ran the table before.
    pub first: bool,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        if let Some(run) = self.store.runs.lock_or_recover().get_mut(&self.key) {
            run.asking -= 1;
            run.since = Instant::now();
        }
    }
}

/// Only three inactive spreadsheets stay in memory. An in-flight guard owns
/// a handle and cannot be evicted or replaced by an independent lock.
pub(super) struct BatchStore {
    dir: PathBuf,
    slots: Mutex<WorkingSet>,
    create: Mutex<()>,
    /// The tables that somebody runs. A page can go without a word: its tab crashed, or Chrome was closed.
    runs: Mutex<HashMap<String, Run>>,
}

impl BatchStore {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            slots: Mutex::default(),
            create: Mutex::new(()),
            runs: Mutex::default(),
        }
    }
    pub fn turn(&self, id: &str) -> Turn<'_> {
        let key = cache_key(id.trim());
        let mut runs = self.runs.lock_or_recover();
        let first = !runs.contains_key(&key);
        let since = Instant::now();
        let run = runs.entry(key.clone()).or_insert(Run { asking: 0, since });
        run.asking += 1;
        Turn {
            store: self,
            key,
            first,
        }
    }
    /// The tables that nobody runs any more, once each.
    pub fn left(&self) -> Vec<String> {
        let quiet: Vec<String> = self
            .runs
            .lock_or_recover()
            .extract_if(|_, run| run.asking == 0 && run.since.elapsed() >= QUIET)
            .map(|(id, _)| id)
            .collect();
        let unfinished = |id: &String| self.get(id, |job| job.status == "running");
        quiet
            .into_iter()
            .filter(|id| matches!(unfinished(id), Ok(Some(true))))
            .collect()
    }
    /// A job as the screens show it: one that nobody runs has stopped. What is stored stays as it is, so a
    /// page that was only asleep goes on.
    pub fn told(&self, mut job: Value) -> Value {
        if job["status"] == "running" {
            let key = job["id"].as_str().map(cache_key).unwrap_or_default();
            if !self.runs.lock_or_recover().contains_key(&key) {
                job["status"] = json!("paused");
            }
        }
        job
    }
    pub fn slot(&self, id: &str) -> Result<Handle, RpcError> {
        let id = validate_id(id)?;
        let key = cache_key(id);
        let mut slots = self.slots.lock_or_recover();
        slots.cold.remove(&key);
        let entry = slots
            .open
            .iter()
            .position(|(k, _)| *k == key)
            .and_then(|i| slots.open.remove(i))
            .map(|(_, v)| v)
            .unwrap_or_else(|| {
                Arc::new(Mutex::new(Slot {
                    path: self.dir.join(format!("{id}.json")),
                    job: None,
                    active: None,
                }))
            });
        while slots.open.len() >= 3 {
            let Some(index) = slots
                .open
                .iter()
                .position(|(_, v)| Arc::strong_count(v) == 1)
            else {
                break;
            };
            if let Some((id, old)) = slots.open.remove(index)
                && slots.cold.len() < MAX_STORE_ITEMS
                && let Ok(slot) = old.try_lock()
                && let Some(job) = &slot.job
                && let Some(stamp) = stamps(&slot.path)
            {
                slots.cold.insert(
                    id,
                    ColdSummary {
                        stamp,
                        updated: job.updated_at,
                        value: summary(job),
                    },
                );
            }
        }
        slots.open.push_back((key, entry.clone()));
        Ok(entry)
    }
    pub fn save(&self, mut job: BatchJob) -> Result<BatchJob, RpcError> {
        let _create = self.create.lock_or_recover();
        let handle = self.slot(&job.id)?;
        let mut slot = handle.lock_or_recover();
        if slot.active.is_some() {
            return Err(busy());
        }
        slot.load()?;
        check_store_capacity(&self.dir, &job.id, MAX_STORE_ITEMS)?;
        job.revision = slot
            .job
            .as_ref()
            .map_or(0, |old| old.revision.saturating_add(1));
        write_json_atomic(&slot.path, &job)?;
        slot.job = Some(job.clone());
        delete_json_file(&slot.path.with_extension("progress"))?;
        Ok(job)
    }
    pub fn get<T>(&self, id: &str, f: impl FnOnce(&BatchJob) -> T) -> Result<Option<T>, RpcError> {
        let h = self.slot(id)?;
        let mut slot = h.lock_or_recover();
        slot.load()?;
        Ok(slot.job.as_ref().map(f))
    }
    pub fn list<T>(&self, f: impl Fn(&BatchJob) -> T) -> Result<Vec<T>, RpcError> {
        self.scan(|id, _| self.get(id, |job| (job.updated_at, f(job))))
    }
    /// Jobs with rows a playbook could still run. One that cannot be read cannot run either.
    pub fn unfinished(&self, playbook_id: &str) -> Result<Vec<String>, RpcError> {
        self.scan(|id, _| {
            let open = self.get(id, |job| {
                let over = match job.status.as_str() {
                    "cancelled" => true,
                    "completed" => !job.rows.iter().any(|r| r.status == BatchRowStatus::Failed),
                    _ => false,
                };
                job.playbook_id == playbook_id && !over
            });
            Ok(matches!(open, Ok(Some(true))).then(|| (0, id.to_owned())))
        })
    }
    pub fn summaries(&self) -> Result<Vec<Value>, RpcError> {
        self.scan(|id, path| {
            let key = cache_key(validate_id(id)?);
            let cached = {
                let slots = self.slots.lock_or_recover();
                slots
                    .cold
                    .get(&key)
                    .map(|s| (s.stamp, s.updated, s.value.clone()))
            };
            if let Some((stamp, updated, row)) = cached
                && Some(stamp) == stamps(path)
            {
                return Ok(Some((updated, row)));
            }
            self.get(id, |job| (job.updated_at, summary(job)))
        })
    }
    fn scan<T>(
        &self,
        read: impl Fn(&str, &Path) -> Result<Option<(u64, T)>, RpcError>,
    ) -> Result<Vec<T>, RpcError> {
        let entries = match fs::read_dir(&self.dir) {
            Ok(it) => it,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(io_err("list batches", e)),
        };
        let mut result = vec![];
        for entry in entries {
            let path = entry.map_err(|e| io_err("read batch entry", e))?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            if result.len() >= MAX_STORE_ITEMS {
                break;
            }
            let Some(id) = path.file_stem().and_then(|v| v.to_str()) else {
                continue;
            };
            if let Some(x) = read(id, &path)? {
                result.push(x);
            }
        }
        result.sort_by_key(|(updated, _)| std::cmp::Reverse(*updated));
        Ok(result.into_iter().map(|(_, v)| v).collect())
    }
    pub fn delete(&self, id: &str) -> Result<bool, RpcError> {
        let h = self.slot(id)?;
        let mut slot = h.lock_or_recover();
        if slot.active.is_some() {
            return Err(busy());
        }
        let deleted = delete_json_file(&slot.path)?;
        slot.job = None;
        delete_json_file(&slot.path.with_extension("progress"))?;
        Ok(deleted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::batch::BatchRow;

    fn initial() -> BatchJob {
        BatchJob {
            id: "fixture".to_owned(),
            status: "idle".into(),
            rows: vec![BatchRow {
                values: [("key".into(), "original".into())].into(),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn a_page_of_rows_can_be_limited_to_those_that_went_wrong() {
        use BatchRowStatus::*;
        let states = [
            Succeeded,
            Failed,
            Pending,
            NeedsReview,
            Skipped,
            PausedHandoff,
        ];
        let rows = (0..60).map(|index| BatchRow {
            index,
            status: states[index % 6],
            ..Default::default()
        });
        let job = BatchJob {
            rows: rows.collect(),
            ..Default::default()
        };
        let page = |params: Value| {
            let rows = view(&job, &params)["rows"].clone();
            rows.as_array()
                .unwrap()
                .iter()
                .map(|r| r["index"].as_u64().unwrap())
                .collect::<Vec<_>>()
        };
        assert_eq!(page(json!({"limit": 3, "offset": 58})), [58, 59]);
        assert_eq!(page(json!({"limit": 4, "only": "trouble"})), [1, 3, 5, 7]);
        assert_eq!(
            page(json!({"limit": 100, "offset": 28, "only": "trouble"})),
            [57, 59]
        );
        assert!(page(json!({"limit": 100, "offset": 30, "only": "trouble"})).is_empty());
    }

    #[test]
    fn a_torn_last_record_preserves_the_pending_claim_for_review() {
        let dir = tempfile::tempdir().unwrap();
        let factory = || BatchStore::new(dir.path().to_owned());
        let store = factory();
        store.save(initial()).unwrap();
        let slot = store.slot("fixture").unwrap();
        slot.lock_or_recover()
            .update(|job| {
                job.rows[0].status = BatchRowStatus::Running;
                job.rows[0].attempts += 1;
                Ok(((), vec![0]))
            })
            .unwrap();
        let path = dir.path().join("fixture.progress");
        let bytes = fs::read_to_string(&path).unwrap();
        assert!(!bytes.contains("original"));
        fs::write(&path, format!("{bytes}{{\"revision\":")).unwrap();
        let recovered = factory().get("fixture", Clone::clone).unwrap().unwrap();
        assert_eq!(recovered.status, "paused");
        assert_eq!(recovered.rows[0].status, BatchRowStatus::NeedsReview);
        assert_eq!(recovered.rows[0].values["key"], "original");
        assert_eq!(recovered.rows[0].attempts, 1);
        assert!(!path.exists());
        assert_eq!(
            factory().get("fixture", Clone::clone).unwrap(),
            Some(recovered)
        );
    }

    #[test]
    fn compacted_revisions_are_idempotent_and_damaged_progress_is_not_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let factory = || BatchStore::new(dir.path().to_owned());
        let store = factory();
        let mut job = initial();
        job.status = "completed".into();
        job.rows[0].status = BatchRowStatus::Succeeded;
        let saved = store.save(job).unwrap();
        let path = dir.path().join("fixture.progress");
        append(
            &path,
            &Change {
                revision: saved.revision,
                current: 0,
                tab: None,
                handoff: None,
                updated: 4,
                status: "running".into(),
                rows: vec![(0, BatchRowStatus::Running, 1, None, None)],
            },
        )
        .unwrap();
        assert_eq!(factory().get("fixture", Clone::clone).unwrap(), Some(saved));
        fs::write(&path, b"damaged\n").unwrap();
        assert!(factory().get("fixture", Clone::clone).is_err());
    }

    #[test]
    fn list_and_cache_eviction_between_rows_do_not_pause_an_active_run() {
        let dir = tempfile::tempdir().unwrap();
        let store = BatchStore::new(dir.path().to_owned());
        let mut job = initial();
        job.status = "running".into();
        store.save(job).unwrap();
        for i in 0..5 {
            store.slot(&format!("other{i}")).unwrap();
        }
        assert_eq!(
            store.get("fixture", |j| j.status.clone()).unwrap().unwrap(),
            "running"
        );
    }

    #[test]
    fn listing_summaries_does_not_evict_the_current_spreadsheet() {
        let dir = tempfile::tempdir().unwrap();
        let store = BatchStore::new(dir.path().to_owned());
        for i in 0..8 {
            store
                .save(BatchJob {
                    id: format!("job{i}"),
                    ..initial()
                })
                .unwrap();
        }
        let current = Arc::downgrade(&store.slot("job7").unwrap());
        for _ in 0..2 {
            let rows = store.summaries().unwrap();
            assert_eq!(rows.len(), 8);
            assert!(
                rows.iter()
                    .all(|v| v.get("rows").is_none() && v["total"] == 1)
            );
        }
        assert!(
            current.upgrade().is_some(),
            "listing reopened cold sheets and evicted the working set"
        );
        let h = store.slot("job0").unwrap();
        h.lock_or_recover()
            .update(|job| {
                job.rows[0].status = BatchRowStatus::Succeeded;
                Ok(((), vec![0]))
            })
            .unwrap();
        drop(h);
        for i in 1..8 {
            store.get(&format!("job{i}"), |_| ()).unwrap();
        }
        let succeeded = || {
            store
                .summaries()
                .unwrap()
                .into_iter()
                .find(|v| v["id"] == "job0")
                .unwrap()["succeeded"]
                .clone()
        };
        assert_eq!(succeeded(), 1);
        store.delete("job0").unwrap();
        assert_eq!(store.summaries().unwrap().len(), 7);
        store
            .save(BatchJob {
                id: "job0".into(),
                ..initial()
            })
            .unwrap();
        assert_eq!(succeeded(), 0);
    }

    #[test]
    fn a_cached_summary_does_not_mask_new_progress_or_damage() {
        let dir = tempfile::tempdir().unwrap();
        let store = BatchStore::new(dir.path().to_owned());
        store.save(initial()).unwrap();
        let evict = || {
            for i in 0..3 {
                store.slot(&format!("other{i}")).unwrap();
            }
        };
        evict();
        let path = dir.path().join("fixture.progress");
        append(
            &path,
            &Change {
                revision: 1,
                current: 0,
                tab: None,
                handoff: None,
                updated: 2,
                status: "completed".into(),
                rows: vec![(0, BatchRowStatus::Succeeded, 1, None, None)],
            },
        )
        .unwrap();
        assert_eq!(store.summaries().unwrap()[0]["succeeded"], 1);
        evict();
        fs::write(&path, b"broken\n").unwrap();
        assert!(store.summaries().is_err());
    }
}
