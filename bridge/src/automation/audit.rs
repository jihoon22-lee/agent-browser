//! Lightweight visual audit log with redaction and 50-run / 7-day / 100MiB retention pruning.
use super::playbook::is_sensitive_name;
use super::store::{list_json_dir, read_json, truncate_utf8, validate_id, write_json_atomic};
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const AUDIT_MAX_RUNS: usize = 50;
pub const AUDIT_MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const AUDIT_MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 256 * 1024;
const MAX_DIFF_BYTES: usize = 16 * 1024;
const MAX_PARAMS_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditStep {
    pub index: usize,
    pub at_ms: u64,
    /// `write`, `navigate`, `failure`, `handoff`, or `summary`.
    pub kind: String,
    pub tool: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub outcome: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params_redacted: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_data_url: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRun {
    pub id: String,
    pub source: String, // "playbook" | "schedule" | "watch" | "batch" | "qa"
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    pub status: String, // "ok" | "paused_handoff" | "failed" | "cancelled"
    pub started_at: u64,
    pub finished_at: u64,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub steps: Vec<AuditStep>,
}

pub fn scrub_secrets(text: &str, secret_values: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secret_values {
        if secret.len() >= 2 && out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), "[REDACTED]");
        }
    }
    out
}

pub fn redact_params(value: &Value) -> Value {
    redact_params_with_secrets(value, false, &[])
}

pub fn redact_params_with_secrets(
    value: &Value,
    force_redact_text: bool,
    secret_values: &[String],
) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            let sensitive_target = force_redact_text
                || map
                    .get("find")
                    .and_then(Value::as_str)
                    .is_some_and(is_sensitive_name);
            for (k, v) in map {
                if is_sensitive_name(k)
                    || (sensitive_target && matches!(k.as_str(), "text" | "value" | "option"))
                {
                    out.insert(k.clone(), Value::String("[REDACTED]".into()));
                } else {
                    out.insert(
                        k.clone(),
                        redact_params_with_secrets(v, false, secret_values),
                    );
                }
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|v| redact_params_with_secrets(v, false, secret_values))
                .collect(),
        ),
        Value::String(s) => Value::String(scrub_secrets(s, secret_values)),
        other => other.clone(),
    }
}

fn sanitize_thumbnail(raw: Option<String>) -> Option<String> {
    let url = raw?;
    let trimmed = url.trim();
    if !(trimmed.starts_with("data:image/jpeg;base64,")
        || trimmed.starts_with("data:image/webp;base64,")
        || trimmed.starts_with("data:image/png;base64,"))
    {
        return None;
    }
    if trimmed.len() > MAX_THUMBNAIL_BYTES {
        return None;
    }
    Some(trimmed.to_string())
}

fn bound_params(value: Option<Value>) -> Option<Value> {
    let val = redact_params(&value?);
    if serde_json::to_string(&val)
        .map(|s| s.len())
        .unwrap_or(usize::MAX)
        > MAX_PARAMS_BYTES
    {
        return Some(serde_json::json!({ "truncated": true }));
    }
    Some(val)
}

pub fn sanitize_audit_run(mut run: AuditRun, now_ms: u64) -> Result<AuditRun, RpcError> {
    run.id = validate_id(&run.id)?.to_string();
    run.title = truncate_utf8(run.title.trim(), 160).to_string();
    run.summary = truncate_utf8(run.summary.trim(), 1000).to_string();
    if run.started_at == 0 {
        run.started_at = now_ms;
    }
    if run.finished_at == 0 {
        run.finished_at = now_ms;
    }
    run.steps.truncate(120);
    for step in &mut run.steps {
        step.target = truncate_utf8(&step.target, 160).to_string();
        step.outcome = truncate_utf8(&step.outcome, 64).to_string();
        step.params_redacted = bound_params(step.params_redacted.take());
        step.diff_summary = step
            .diff_summary
            .as_deref()
            .map(|d| truncate_utf8(d, MAX_DIFF_BYTES).to_string());
        step.thumbnail_data_url = sanitize_thumbnail(step.thumbnail_data_url.take());
    }
    Ok(run)
}

pub fn save_audit_run(
    dir: &Path,
    run: AuditRun,
    now_ms: u64,
    max_runs: usize,
    max_age_ms: u64,
    max_total_bytes: u64,
) -> Result<AuditRun, RpcError> {
    let clean = sanitize_audit_run(run, now_ms)?;
    let path = dir.join(format!("{}.json", clean.id));
    write_json_atomic(&path, &clean)?;
    prune_audit_dir(dir, now_ms, max_runs, max_age_ms, max_total_bytes)?;
    Ok(clean)
}

pub fn load_audit_run(dir: &Path, id: &str) -> Result<Option<AuditRun>, RpcError> {
    let id = validate_id(id)?;
    read_json(&dir.join(format!("{id}.json")))
}

/// Lists audit runs newest-first without carrying heavy base64 thumbnails in the list payload.
/// Full thumbnails and step payloads are returned by `load_audit_run` (`audit.get`).
pub fn list_audit_runs(dir: &Path) -> Result<Vec<AuditRun>, RpcError> {
    let mut runs: Vec<AuditRun> = list_json_dir(dir, AUDIT_MAX_RUNS * 2)?;
    for run in &mut runs {
        for step in &mut run.steps {
            step.thumbnail_data_url = None;
        }
    }
    runs.sort_by(|a, b| {
        b.finished_at
            .cmp(&a.finished_at)
            .then_with(|| b.started_at.cmp(&a.started_at))
    });
    Ok(runs)
}

/// Prunes audit files exceeding age, count, or total byte ceilings (strictly oldest first).
pub fn prune_audit_dir(
    dir: &Path,
    now_ms: u64,
    max_runs: usize,
    max_age_ms: u64,
    max_total_bytes: u64,
) -> Result<usize, RpcError> {
    let dir = dir.to_path_buf();
    crate::blocking_io(move || {
        let entries = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(super::store::io_err("cannot read audit dir", e)),
        };
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct AuditHeader {
            #[serde(default)]
            started_at: u64,
            #[serde(default)]
            finished_at: u64,
        }
        struct Item {
            path: PathBuf,
            timestamp: u64,
            corrupt: bool,
            bytes: u64,
        }
        let mut items = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json")
                || path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with('.'))
            {
                continue;
            }
            let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let parsed = std::fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice::<AuditHeader>(&b).ok());
            let (timestamp, corrupt) = match parsed {
                Some(h) => (h.finished_at.max(h.started_at), false),
                None => (0, true),
            };
            items.push(Item {
                path,
                timestamp,
                corrupt,
                bytes,
            });
        }
        // Newest first.
        items.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
        let cutoff = now_ms.saturating_sub(max_age_ms);
        let mut kept_count = 0usize;
        let mut kept_bytes = 0u64;
        let mut budget_exhausted = false;
        let mut removed = 0usize;
        for item in items {
            let too_old = item.corrupt || item.timestamp == 0 || item.timestamp < cutoff;
            let too_many = kept_count >= max_runs;
            let too_big = budget_exhausted
                || (kept_count > 0 && kept_bytes.saturating_add(item.bytes) > max_total_bytes);
            if too_old || too_many || too_big {
                if !too_old && too_big {
                    budget_exhausted = true;
                }
                if std::fs::remove_file(&item.path).is_ok() {
                    removed += 1;
                }
            } else {
                kept_count += 1;
                kept_bytes = kept_bytes.saturating_add(item.bytes);
            }
        }
        Ok(removed)
    })
}
