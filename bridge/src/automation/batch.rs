//! Local CSV / JSON / XLSX (pinned MIT `calamine`) parsing, sequential single-tab batch runner,
//! failed-row CSV retry export, workdir output writer, and scoped upload/download file handoff.
use super::store::{invalid, io_err, truncate_utf8, validate_id, write_bytes_atomic};
use crate::rpc::{ErrorCode, Retry, RpcError};
use calamine::{Data as CellData, Reader, open_workbook_auto_from_rs};

const B64_ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn b64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(B64_ALPHA[(b0 >> 2) as usize] as char);
        out.push(B64_ALPHA[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_ALPHA[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_ALPHA[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn b64_decode(input: &str) -> Result<Vec<u8>, RpcError> {
    let bytes: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !bytes.len().is_multiple_of(4) {
        return Err(invalid("Invalid base64 length"));
    }
    let val = |c: u8| -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for chunk in bytes.as_chunks::<4>().0 {
        let a = val(chunk[0]).ok_or_else(|| invalid("Invalid base64 character"))?;
        let b = val(chunk[1]).ok_or_else(|| invalid("Invalid base64 character"))?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| invalid("Invalid base64 character"))?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| invalid("Invalid base64 character"))?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};

pub const MAX_TABULAR_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_TABULAR_ROWS: usize = 5_000;
pub const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_DOWNLOAD_HANDOFF_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabularData {
    pub columns: Vec<String>,
    pub rows: Vec<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sheets: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchRowStatus {
    #[default]
    Pending,
    Running,
    Succeeded,
    Failed,
    PausedHandoff,
    Skipped,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRow {
    pub index: usize,
    pub values: BTreeMap<String, String>,
    #[serde(default)]
    pub status: BatchRowStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_id: Option<String>,
    #[serde(default)]
    pub attempts: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchJob {
    pub id: String,
    pub name: String,
    pub playbook_id: String,
    #[serde(default)]
    pub column_map: BTreeMap<String, String>,
    #[serde(default)]
    pub allow_unattended_write: bool,
    /// `idle`, `running`, `paused`, `completed`, or `cancelled`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub current_row: usize,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Vec<BatchRow>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

fn ensure_no_symlink(path: &Path) -> Result<(), RpcError> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| io_err("cannot inspect file", e))?;
    if meta.file_type().is_symlink() {
        return Err(invalid("Symbolic links are not allowed"));
    }
    Ok(())
}

/// Parses RFC 4180 CSV text (BOM-tolerant, quoted commas/newlines/escaped quotes).
pub fn parse_csv(raw: &str) -> Result<TabularData, RpcError> {
    if raw.len() > MAX_TABULAR_BYTES {
        return Err(invalid("CSV input exceeds 10 MiB limit"));
    }
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' if field.is_empty() => in_quotes = true,
                ',' => {
                    row.push(std::mem::take(&mut field));
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|cell| !cell.trim().is_empty()) {
                        records.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                    if records.len() > MAX_TABULAR_ROWS + 1 {
                        return Err(invalid("CSV exceeds 5,000 rows limit"));
                    }
                }
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|cell| !cell.trim().is_empty()) {
                        records.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                    if records.len() > MAX_TABULAR_ROWS + 1 {
                        return Err(invalid("CSV exceeds 5,000 rows limit"));
                    }
                }
                _ => field.push(c),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.iter().any(|cell| !cell.trim().is_empty()) {
            records.push(row);
        }
    }
    if records.is_empty() {
        return Ok(TabularData::default());
    }
    let columns: Vec<String> = records[0]
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let trimmed = h.trim();
            if trimmed.is_empty() {
                format!("col_{}", i + 1)
            } else {
                trimmed.to_string()
            }
        })
        .collect();
    let mut rows = Vec::with_capacity(records.len().saturating_sub(1));
    for rec in records.into_iter().skip(1) {
        let mut map = BTreeMap::new();
        for (idx, col) in columns.iter().enumerate() {
            map.insert(col.clone(), rec.get(idx).cloned().unwrap_or_default());
        }
        rows.push(map);
    }
    Ok(TabularData {
        columns,
        rows,
        sheet: None,
        sheets: Vec::new(),
    })
}

pub fn parse_json_tabular(raw: &str) -> Result<TabularData, RpcError> {
    if raw.len() > MAX_TABULAR_BYTES {
        return Err(invalid("JSON input exceeds 10 MiB limit"));
    }
    let parsed: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| invalid(format!("Invalid JSON: {e}")))?;
    let array = if let Some(arr) = parsed.as_array() {
        arr
    } else if let Some(arr) = parsed.get("rows").and_then(|v| v.as_array()) {
        arr
    } else {
        return Err(invalid(
            "JSON batch file must be an array of objects or { rows: [...] }",
        ));
    };
    if array.len() > MAX_TABULAR_ROWS {
        return Err(invalid("JSON batch exceeds 5,000 rows limit"));
    }
    let mut columns = Vec::new();
    let mut rows = Vec::with_capacity(array.len());
    for item in array {
        let Some(obj) = item.as_object() else {
            return Err(invalid("Every JSON batch row must be an object"));
        };
        let mut map = BTreeMap::new();
        for (k, v) in obj {
            if !columns.iter().any(|c| c == k) {
                columns.push(k.clone());
            }
            let text = match v {
                serde_json::Value::Null => String::new(),
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            map.insert(k.clone(), text);
        }
        rows.push(map);
    }
    Ok(TabularData {
        columns,
        rows,
        sheet: None,
        sheets: Vec::new(),
    })
}

fn cell_to_string(cell: &CellData) -> String {
    match cell {
        CellData::Empty => String::new(),
        CellData::String(s) => s.clone(),
        CellData::Int(n) => n.to_string(),
        CellData::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        CellData::Bool(b) => b.to_string(),
        CellData::DateTime(dt) => dt.to_string(),
        CellData::DateTimeIso(s) | CellData::DurationIso(s) => s.clone(),
        CellData::Error(e) => format!("{e:?}"),
    }
}

/// Parses `.xlsx`, `.xls`, or `.ods` bytes using pinned MIT `calamine`.
pub fn parse_xlsx_bytes(bytes: &[u8], sheet: Option<&str>) -> Result<TabularData, RpcError> {
    if bytes.len() > MAX_TABULAR_BYTES {
        return Err(invalid("Spreadsheet exceeds 10 MiB limit"));
    }
    let cursor = Cursor::new(bytes);
    let mut workbook = open_workbook_auto_from_rs(cursor)
        .map_err(|e| invalid(format!("Cannot parse spreadsheet: {e}")))?;
    let sheets = workbook.sheet_names();
    if sheets.is_empty() {
        return Ok(TabularData::default());
    }
    let target_sheet = match sheet.filter(|s| !s.trim().is_empty()) {
        Some(name) => {
            if !sheets.iter().any(|s| s == name) {
                return Err(invalid(format!("Sheet not found: {name}")));
            }
            name.to_string()
        }
        None => sheets[0].clone(),
    };
    let range = workbook
        .worksheet_range(&target_sheet)
        .map_err(|e| invalid(format!("Cannot read sheet '{target_sheet}': {e}")))?;
    let mut iter = range.rows();
    let Some(header_row) = iter.next() else {
        return Ok(TabularData {
            columns: Vec::new(),
            rows: Vec::new(),
            sheet: Some(target_sheet),
            sheets,
        });
    };
    let columns: Vec<String> = header_row
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let s = cell_to_string(c).trim().to_string();
            if s.is_empty() {
                format!("col_{}", i + 1)
            } else {
                s
            }
        })
        .collect();
    let mut rows = Vec::new();
    for r in iter {
        if rows.len() >= MAX_TABULAR_ROWS {
            return Err(invalid("Spreadsheet exceeds 5,000 rows limit"));
        }
        let mut map = BTreeMap::new();
        let mut non_empty = false;
        for (idx, col) in columns.iter().enumerate() {
            let val = r.get(idx).map(cell_to_string).unwrap_or_default();
            if !val.trim().is_empty() {
                non_empty = true;
            }
            map.insert(col.clone(), val);
        }
        if non_empty {
            rows.push(map);
        }
    }
    Ok(TabularData {
        columns,
        rows,
        sheet: Some(target_sheet),
        sheets,
    })
}

pub fn parse_tabular_file(path: &Path, sheet: Option<&str>) -> Result<TabularData, RpcError> {
    let path = path.to_path_buf();
    let sheet = sheet.map(str::to_string);
    crate::blocking_io(move || {
        ensure_no_symlink(&path)?;
        let meta = std::fs::metadata(&path).map_err(|e| io_err("cannot read tabular file", e))?;
        if !meta.is_file() {
            return Err(invalid("Selected path is not a regular file"));
        }
        if meta.len() as usize > MAX_TABULAR_BYTES {
            return Err(invalid("File exceeds 10 MiB limit"));
        }
        let bytes = std::fs::read(&path).map_err(|e| io_err("cannot read tabular file", e))?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "csv" | "tsv" => {
                let text = String::from_utf8(bytes)
                    .map_err(|_| invalid("CSV file must be valid UTF-8"))?;
                parse_csv(&text)
            }
            "json" => {
                let text = String::from_utf8(bytes)
                    .map_err(|_| invalid("JSON file must be valid UTF-8"))?;
                parse_json_tabular(&text)
            }
            "xlsx" | "xls" | "xlsb" | "ods" => parse_xlsx_bytes(&bytes, sheet.as_deref()),
            _ => Err(invalid(format!(
                "Unsupported batch file format '.{ext}'; use .csv, .json, or .xlsx"
            ))),
        }
    })
}

pub fn csv_escape(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

pub fn format_csv(columns: &[String], rows: &[BTreeMap<String, String>]) -> String {
    let mut lines = Vec::with_capacity(rows.len() + 1);
    lines.push(
        columns
            .iter()
            .map(|c| csv_escape(c))
            .collect::<Vec<_>>()
            .join(","),
    );
    for row in rows {
        lines.push(
            columns
                .iter()
                .map(|c| csv_escape(row.get(c).map(String::as_str).unwrap_or("")))
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    lines.join("\n") + "\n"
}

pub fn format_markdown_table(columns: &[String], rows: &[BTreeMap<String, String>]) -> String {
    if columns.is_empty() {
        return String::new();
    }
    let esc = |s: &str| s.replace('|', "\\|").replace(['\r', '\n'], " ");
    let mut out = Vec::with_capacity(rows.len() + 2);
    out.push(format!(
        "| {} |",
        columns
            .iter()
            .map(|c| esc(c))
            .collect::<Vec<_>>()
            .join(" | ")
    ));
    out.push(format!(
        "| {} |",
        columns
            .iter()
            .map(|_| "---")
            .collect::<Vec<_>>()
            .join(" | ")
    ));
    for row in rows {
        out.push(format!(
            "| {} |",
            columns
                .iter()
                .map(|c| esc(row.get(c).map(String::as_str).unwrap_or("")))
                .collect::<Vec<_>>()
                .join(" | ")
        ));
    }
    out.join("\n") + "\n"
}

/// Exports only failed rows from a `BatchJob` as RFC 4180 CSV for inspection or targeted retry.
pub fn export_failed_rows_csv(job: &BatchJob) -> String {
    let mut cols = job.columns.clone();
    if !cols.iter().any(|c| c == "_rowIndex") {
        cols.push("_rowIndex".into());
    }
    if !cols.iter().any(|c| c == "_error") {
        cols.push("_error".into());
    }
    let failed: Vec<BTreeMap<String, String>> = job
        .rows
        .iter()
        .filter(|r| r.status == BatchRowStatus::Failed)
        .map(|r| {
            let mut m = r.values.clone();
            m.insert("_rowIndex".into(), (r.index + 1).to_string());
            m.insert("_error".into(), r.error.clone().unwrap_or_default());
            m
        })
        .collect();
    format_csv(&cols, &failed)
}

pub fn sanitize_batch_job(mut job: BatchJob, now: u64) -> Result<BatchJob, RpcError> {
    if job.id.trim().is_empty() {
        job.id = format!("bat-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    } else {
        job.id = validate_id(&job.id)?.to_string();
    }
    job.name = truncate_utf8(job.name.trim(), 120).to_string();
    if job.name.is_empty() {
        return Err(invalid("batch name is required"));
    }
    job.playbook_id = validate_id(&job.playbook_id)?.to_string();
    if job.status.trim().is_empty() {
        job.status = "idle".into();
    }
    job.rows.truncate(MAX_TABULAR_ROWS);
    for (idx, row) in job.rows.iter_mut().enumerate() {
        row.index = idx;
    }
    if job.created_at == 0 {
        job.created_at = now;
    }
    job.updated_at = now;
    Ok(job)
}

/// Safely resolves a relative target inside `workdir`, rejecting `..`, roots, drive prefixes, and symlinks.
fn resolve_contained_path(workdir: &Path, relative_subpath: &str) -> Result<PathBuf, RpcError> {
    if !workdir.is_absolute() {
        return Err(invalid("workdir must be an absolute path"));
    }
    let rel = Path::new(relative_subpath.trim());
    if rel.as_os_str().is_empty() || rel.is_absolute() {
        return Err(invalid("relative output path is required"));
    }
    let mut clean = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.contains('\0') {
                    return Err(invalid("NUL byte in path"));
                }
                clean.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(invalid(
                    "Output path must stay strictly inside the selected workdir",
                ));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(invalid("Output filename is required"));
    }
    let canonical_root =
        std::fs::canonicalize(workdir).map_err(|e| io_err("cannot resolve workdir", e))?;
    let target = canonical_root.join(&clean);
    if !target.starts_with(&canonical_root) {
        return Err(invalid("Output path escapes workdir"));
    }
    // Check no existing parent component is a symlink pointing outside.
    let mut walk = canonical_root.clone();
    for comp in clean.components() {
        if let Component::Normal(part) = comp {
            walk.push(part);
            if let Ok(meta) = std::fs::symlink_metadata(&walk)
                && meta.file_type().is_symlink()
            {
                return Err(invalid("Output path traverses a symbolic link"));
            }
        }
    }
    Ok(target)
}

/// Writes extracted tabular results to a contained path inside `workdir` (`csv`, `json`, or `md`).
pub fn write_workdir_export(
    workdir: &Path,
    relative_subpath: &str,
    format: &str,
    data: &TabularData,
) -> Result<PathBuf, RpcError> {
    let target = resolve_contained_path(workdir, relative_subpath)?;
    let content = match format.to_ascii_lowercase().as_str() {
        "csv" => format_csv(&data.columns, &data.rows),
        "json" => serde_json::to_string_pretty(&data.rows)
            .map_err(|e| RpcError::new(ErrorCode::Internal, Retry::Never, e.to_string()))?,
        "md" | "markdown" => format_markdown_table(&data.columns, &data.rows),
        other => {
            return Err(invalid(format!(
                "Unsupported export format '{other}'; use csv, json, or md"
            )));
        }
    };
    write_bytes_atomic(&target, content.as_bytes())?;
    Ok(target)
}

fn plain_filename(name: &str) -> Result<String, RpcError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains(['/', '\\', '\0'])
    {
        return Err(invalid("Invalid plain filename"));
    }
    Ok(trimmed.to_string())
}

/// Copies a user-bound downloaded file into `<workdir>/downloads/<target_name>` safely.
pub fn copy_handoff_download_to_workdir(
    source_file: &Path,
    workdir: &Path,
    target_name: &str,
) -> Result<PathBuf, RpcError> {
    let source_file = source_file.to_path_buf();
    let workdir = workdir.to_path_buf();
    let filename = plain_filename(target_name)?;
    crate::blocking_io(move || {
        ensure_no_symlink(&source_file)?;
        let meta =
            std::fs::metadata(&source_file).map_err(|e| io_err("cannot stat download file", e))?;
        if !meta.is_file() {
            return Err(invalid("Download source is not a regular file"));
        }
        if meta.len() > MAX_DOWNLOAD_HANDOFF_BYTES {
            return Err(invalid("Download file exceeds 50 MiB handoff limit"));
        }
        let target = resolve_contained_path(&workdir, &format!("downloads/{filename}"))?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| io_err("cannot create downloads dir", e))?;
        }
        let bytes = std::fs::read(&source_file).map_err(|e| io_err("cannot read download", e))?;
        write_bytes_atomic(&target, &bytes)?;
        Ok(target)
    })
}

/// Reads an explicitly user-selected local file as a data URL for `browser_upload`.
pub fn read_approved_upload_file(path: &Path) -> Result<(String, String, String), RpcError> {
    let path = path.to_path_buf();
    crate::blocking_io(move || {
        ensure_no_symlink(&path)?;
        let meta = std::fs::metadata(&path).map_err(|e| io_err("cannot stat upload file", e))?;
        if !meta.is_file() {
            return Err(invalid("Upload target is not a regular file"));
        }
        if meta.len() as usize > MAX_UPLOAD_BYTES {
            return Err(invalid("Upload file exceeds 10 MiB limit"));
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| invalid("Invalid upload filename"))?;
        let name = plain_filename(name)?;
        let bytes = std::fs::read(&path).map_err(|e| io_err("cannot read upload file", e))?;
        let mime = match path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "pdf" => "application/pdf",
            "csv" => "text/csv",
            "json" => "application/json",
            "txt" => "text/plain",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            _ => "application/octet-stream",
        }
        .to_string();
        let b64 = b64_encode(&bytes);
        Ok((name, mime.clone(), format!("data:{mime};base64,{b64}")))
    })
}
