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
    collections::VecDeque,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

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
        let from = params["offset"]
            .as_u64()
            .unwrap_or(0)
            .min(job.rows.len() as u64) as usize;
        let to = (from + n.clamp(1, 100) as usize).min(job.rows.len());
        let mut s = summary(job);
        s["columns"] = json!(job.columns);
        s["rows"] = json!(&job.rows[from..to]);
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

/// Keep the working set small even with 200 imported spreadsheets. An in-flight
/// guard owns a handle and cannot be evicted or replaced by an independent lock.
pub(super) struct BatchStore {
    dir: PathBuf,
    slots: Mutex<VecDeque<(String, Handle)>>,
    create: Mutex<()>,
}

impl BatchStore {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            slots: Mutex::default(),
            create: Mutex::new(()),
        }
    }
    pub fn slot(&self, id: &str) -> Result<Handle, RpcError> {
        let id = validate_id(id)?;
        let key = if cfg!(windows) {
            id.to_ascii_lowercase()
        } else {
            id.into()
        };
        let mut slots = self.slots.lock_or_recover();
        let entry = slots
            .iter()
            .position(|(k, _)| *k == key)
            .and_then(|i| slots.remove(i))
            .map(|(_, v)| v)
            .unwrap_or_else(|| {
                Arc::new(Mutex::new(Slot {
                    path: self.dir.join(format!("{id}.json")),
                    job: None,
                    active: None,
                }))
            });
        while slots.len() >= 3 {
            let Some(index) = slots.iter().position(|(_, v)| Arc::strong_count(v) == 1) else {
                break;
            };
            slots.remove(index);
        }
        slots.push_back((key, entry.clone()));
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
        let entries = match fs::read_dir(&self.dir) {
            Ok(it) => it,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(io_err("list batches", e)),
        };
        let mut result = vec![];
        for entry in entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|ext| ext == "json"))
            .take(MAX_STORE_ITEMS)
        {
            let path = entry.path();
            let Some(id) = path.file_stem().and_then(|v| v.to_str()) else {
                continue;
            };
            if let Some(x) = self.get(id, |job| (job.updated_at, f(job)))? {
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
}
