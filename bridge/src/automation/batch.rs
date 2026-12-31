//! Local CSV / TSV / JSON / XLSX (pinned MIT `calamine`) parsing, sequential single-tab batch runner,
//! failed-row CSV retry export, workdir output writer, and scoped upload/download file handoff.
use super::store::{
    invalid, io_err, is_windows_reserved_name, truncate_utf8, validate_id, write_bytes_atomic,
};
use crate::rpc::{ErrorCode, Retry, RpcError};
use calamine::{Data as CellData, Reader, open_workbook_auto_from_rs};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf, Prefix};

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

pub const MAX_TABULAR_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_XLSX_UNCOMPRESSED_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_XLSX_ZIP_ENTRIES: usize = 1_000;
pub const MAX_TABULAR_ROWS: usize = 5_000;
pub const MAX_TABULAR_COLS: usize = 100;
pub const MAX_CELL_BYTES: usize = 4_000;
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
    NeedsReview,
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
    #[serde(default)]
    pub revision: u64,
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
    /// Single working tab reused across rows so portal sessions/CSRF stay consistent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_operation_id: Option<String>,
    /// Only the pause that stopped this attempt can approve the next step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_handoff_id: Option<String>,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Vec<BatchRow>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

/// Rejects Windows UNC/device prefixes, NUL bytes, NTFS ADS (`:`), and Windows reserved device names.
pub fn reject_unsafe_path_syntax(path: &Path) -> Result<(), RpcError> {
    let raw = path.to_string_lossy();
    if raw.starts_with("\\\\") || raw.starts_with("//") {
        return Err(invalid("Network/UNC paths are not allowed"));
    }
    check_path_names(path)
}

/// What no path may name, on a local disk or a network folder: devices, streams and NUL bytes.
fn check_path_names(path: &Path) -> Result<(), RpcError> {
    let raw = path.to_string_lossy();
    if raw.contains('\0') {
        return Err(invalid("NUL byte in path"));
    }
    if raw.starts_with("\\\\.\\") {
        return Err(invalid("Device paths are not allowed"));
    }
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => match p.kind() {
                Prefix::DeviceNS(_) | Prefix::Verbatim(_) => {
                    return Err(invalid("Device paths are not allowed"));
                }
                Prefix::Disk(_)
                | Prefix::VerbatimDisk(_)
                | Prefix::UNC(_, _)
                | Prefix::VerbatimUNC(_, _) => {}
            },
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.contains(':') {
                    return Err(invalid(
                        "Colon characters (NTFS ADS / drive-relative paths) are not allowed",
                    ));
                }
                if is_windows_reserved_name(&s) {
                    return Err(invalid("Reserved Windows device names are not allowed"));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// Checks every existing path component (ancestors AND leaf) so symlinked parent directories cannot bypass checks.
fn ensure_no_symlink_ancestors(path: &Path) -> Result<(), RpcError> {
    reject_unsafe_path_syntax(path)?;
    let mut walk = PathBuf::new();
    for comp in path.components() {
        walk.push(comp.as_os_str());
        if matches!(comp, Component::Normal(_)) {
            match std::fs::symlink_metadata(&walk) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err(invalid("Symbolic links are not allowed"));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Err(io_err("cannot inspect path", e));
                }
                Err(e) => return Err(io_err("cannot inspect path", e)),
            }
        }
    }
    Ok(())
}

/// Rejects reading/writing Bridge secret data (`home`) or well-known credential folders (`.ssh`, `.aws`, `.gnupg`).
pub fn assert_not_sensitive_location(path: &Path, bridge_home: &Path) -> Result<(), RpcError> {
    reject_unsafe_path_syntax(path)?;
    refuse_secret_folders(path, bridge_home)
}

/// A share is another way to the same folder, and its path does not tell. The Bridge's own configuration
/// has a token that no other folder has.
fn leads_home(path: &Path, bridge_home: &Path) -> bool {
    let Ok(own) = std::fs::read(bridge_home.join("config.json")) else {
        return false;
    };
    path.ancestors().skip(1).any(|folder| {
        let config = folder.join("config.json");
        std::fs::metadata(&config).is_ok_and(|meta| meta.len() == own.len() as u64)
            && std::fs::read(&config).is_ok_and(|other| other == own)
    })
}

fn refuse_secret_folders(path: &Path, bridge_home: &Path) -> Result<(), RpcError> {
    let canon_home = std::fs::canonicalize(bridge_home).ok();
    let canon_target = std::fs::canonicalize(path).or_else(|_| {
        path.parent()
            .ok_or_else(|| std::io::Error::other("no parent"))
            .and_then(std::fs::canonicalize)
    });
    let check_path = canon_target.as_deref().unwrap_or(path);
    if canon_home.is_some_and(|home| check_path.starts_with(home))
        || leads_home(check_path, bridge_home)
    {
        return Err(invalid(
            "Bridge internal configuration and data paths cannot be accessed via batch file RPCs",
        ));
    }
    for comp in check_path.components() {
        if let Component::Normal(part) = comp {
            let lower = part.to_string_lossy().to_ascii_lowercase();
            if matches!(lower.as_str(), ".ssh" | ".aws" | ".gnupg" | ".kube") {
                return Err(invalid("Credential directories are not accessible"));
            }
        }
    }
    Ok(())
}

/// Ensures `path` is canonically contained within at least one registered profile directory.
pub fn assert_within_allowed_roots(path: &Path, allowed_roots: &[PathBuf]) -> Result<(), RpcError> {
    if allowed_roots.is_empty() {
        return Err(invalid(
            "Configure a harness profile working directory before using local file handoff",
        ));
    }
    let canon_target =
        std::fs::canonicalize(path).map_err(|e| io_err("cannot resolve target path", e))?;
    for root in allowed_roots {
        if let Ok(canon_root) = std::fs::canonicalize(root)
            && canon_target.starts_with(&canon_root)
        {
            return Ok(());
        }
    }
    Err(invalid(
        "Path must stay strictly inside a configured profile working directory",
    ))
}

fn read_bounded(path: &Path, max_bytes: usize) -> Result<Vec<u8>, RpcError> {
    let file = std::fs::File::open(path).map_err(|e| io_err("cannot open file", e))?;
    let mut buf = Vec::new();
    file.take((max_bytes as u64).saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| io_err("cannot read file", e))?;
    if buf.len() > max_bytes {
        return Err(invalid(format!(
            "File exceeds {} MiB limit",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(buf)
}

fn unique_name(base: &str, used: impl Fn(&str) -> bool) -> String {
    if !used(base) {
        return base.into();
    }
    let mut n = 2;
    loop {
        let candidate = format!("{base}_{n}");
        if !used(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn dedupe_columns(headers: Vec<String>) -> Result<Vec<String>, RpcError> {
    if headers.len() > MAX_TABULAR_COLS {
        return Err(invalid("입력 열은 100개까지 지원합니다."));
    }
    let mut used = HashSet::new();
    let original: HashSet<_> = headers.iter().map(|s| s.trim()).collect();
    let mut names = Vec::with_capacity(headers.len());
    for (i, header) in headers.iter().enumerate() {
        let mut name = header.trim().to_owned();
        if name.is_empty() {
            name = format!("col_{}", i + 1);
        }
        if used.contains(&name) || (header.trim().is_empty() && original.contains(name.as_str())) {
            name = unique_name(&name, |s| used.contains(s) || original.contains(s));
        }
        if name.len() > 120 {
            return Err(invalid(format!(
                "{}번째 열 이름이 120바이트를 초과합니다.",
                i + 1
            )));
        }
        used.insert(name.clone());
        names.push(name);
    }
    Ok(names)
}

fn check_cell(value: &str, row: usize, col: usize) -> Result<(), RpcError> {
    if value.len() > MAX_CELL_BYTES {
        return Err(invalid(format!(
            "데이터 {row}행 {col}열이 {MAX_CELL_BYTES}바이트를 초과합니다. 값을 줄인 뒤 다시 불러오세요."
        )));
    }
    Ok(())
}

/// Parses RFC 4180 CSV text (BOM-tolerant, quoted commas/newlines/escaped quotes).
pub fn parse_csv(raw: &str) -> Result<TabularData, RpcError> {
    parse_delimited(raw, ',')
}

/// Parses RFC 4180 delimited text (`,` for CSV, `\t` for TSV).
pub fn parse_delimited(raw: &str, delimiter: char) -> Result<TabularData, RpcError> {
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
                ch if ch == delimiter => {
                    if row.len() + 1 >= MAX_TABULAR_COLS {
                        return Err(invalid("입력 열은 100개까지 지원합니다."));
                    }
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
    if in_quotes {
        return Err(invalid("Unclosed quoted field in delimited input"));
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.iter().any(|cell| !cell.trim().is_empty()) {
            records.push(row);
        }
    }
    if records.len() > MAX_TABULAR_ROWS + 1 {
        return Err(invalid("CSV exceeds 5,000 rows limit"));
    }
    if records.is_empty() {
        return Ok(TabularData::default());
    }
    let columns = dedupe_columns(records[0].clone())?;
    let mut rows = Vec::with_capacity(records.len().saturating_sub(1));
    for rec in records.into_iter().skip(1) {
        if rec.len() > columns.len() {
            return Err(invalid(format!(
                "데이터 {}행의 열 수가 머리글보다 많습니다.",
                rows.len() + 1
            )));
        }
        let mut map = BTreeMap::new();
        for (idx, col) in columns.iter().enumerate() {
            let val = rec.get(idx).map(String::as_str).unwrap_or("");
            check_cell(val, rows.len() + 1, idx + 1)?;
            map.insert(col.clone(), val.to_owned());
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

// serde_json::Value silently replaces duplicate object members. Validate each
// row while the duplicate keys are still visible to the deserializer.
struct JsonRow(BTreeMap<String, serde_json::Value>);
impl<'de> Deserialize<'de> for JsonRow {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct RowVisitor;
        impl<'de> serde::de::Visitor<'de> for RowVisitor {
            type Value = JsonRow;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("JSON row object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut a: A,
            ) -> Result<JsonRow, A::Error> {
                let mut row = BTreeMap::new();
                while let Some((k, v)) = a.next_entry::<String, serde_json::Value>()? {
                    if row.insert(k, v).is_some() {
                        return Err(serde::de::Error::custom("duplicate JSON column"));
                    }
                }
                Ok(JsonRow(row))
            }
        }
        d.deserialize_map(RowVisitor)
    }
}

pub fn parse_json_tabular(raw: &str) -> Result<TabularData, RpcError> {
    if raw.len() > MAX_TABULAR_BYTES {
        return Err(invalid("JSON input exceeds 10 MiB limit"));
    }
    #[derive(Deserialize)]
    struct Wrapper {
        rows: Vec<JsonRow>,
    }
    let array = if raw.trim_start().starts_with('[') {
        serde_json::from_str::<Vec<JsonRow>>(raw)
    } else {
        serde_json::from_str::<Wrapper>(raw).map(|w| w.rows)
    }
    .map_err(|e| invalid(format!("Invalid JSON batch: {e}")))?;
    if array.len() > MAX_TABULAR_ROWS {
        return Err(invalid("JSON batch exceeds 5,000 rows limit"));
    }
    let mut columns = Vec::new();
    let mut rows = Vec::with_capacity(array.len());
    for JsonRow(obj) in array {
        let mut map = BTreeMap::new();
        for (col, (key, value)) in obj.into_iter().enumerate() {
            if key.trim().is_empty() || key.len() > 120 {
                return Err(invalid("JSON 열 이름은 1~120바이트여야 합니다."));
            }
            if !columns.contains(&key) {
                if columns.len() >= MAX_TABULAR_COLS {
                    return Err(invalid("JSON 열이 100개를 초과합니다."));
                }
                columns.push(key.clone());
            }
            let text = match value {
                serde_json::Value::Null => String::new(),
                serde_json::Value::String(s) => s,
                other => other.to_string(),
            };
            check_cell(&text, rows.len() + 1, col + 1)?;
            map.insert(key, text);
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

/// Inspects ZIP central-directory headers before handing OOXML/ODS bytes to `calamine`
/// so zip bombs with huge uncompressed payloads are rejected before decompression.
fn check_zip_uncompressed_bounds(bytes: &[u8]) -> Result<(), RpcError> {
    if bytes.len() < 22 || !bytes.starts_with(b"PK\x03\x04") {
        return Ok(());
    }
    // Locate End of Central Directory record (EOCD signature 0x06054b50) within last 64 KiB + 22 bytes.
    let search_start = bytes.len().saturating_sub(65_557);
    let mut eocd_pos = None;
    for i in (search_start..=bytes.len() - 22).rev() {
        if bytes[i..i + 4] == [0x50, 0x4b, 0x05, 0x06] {
            eocd_pos = Some(i);
            break;
        }
    }
    let Some(pos) = eocd_pos else {
        return Ok(());
    };
    let entry_count = u16::from_le_bytes([bytes[pos + 10], bytes[pos + 11]]) as usize;
    if entry_count > MAX_XLSX_ZIP_ENTRIES {
        return Err(invalid("Spreadsheet archive contains too many entries"));
    }
    let cd_size = u32::from_le_bytes([
        bytes[pos + 12],
        bytes[pos + 13],
        bytes[pos + 14],
        bytes[pos + 15],
    ]) as usize;
    let cd_offset = u32::from_le_bytes([
        bytes[pos + 16],
        bytes[pos + 17],
        bytes[pos + 18],
        bytes[pos + 19],
    ]) as usize;
    if cd_offset.saturating_add(cd_size) > bytes.len() {
        return Err(invalid("Corrupt spreadsheet archive central directory"));
    }
    let mut cursor = cd_offset;
    let cd_end = cd_offset + cd_size;
    let mut total_uncompressed: u64 = 0;
    let mut seen = 0usize;
    while cursor + 46 <= cd_end {
        if bytes[cursor..cursor + 4] != [0x50, 0x4b, 0x01, 0x02] {
            break;
        }
        let uncomp = u32::from_le_bytes([
            bytes[cursor + 24],
            bytes[cursor + 25],
            bytes[cursor + 26],
            bytes[cursor + 27],
        ]) as u64;
        if uncomp == u32::MAX as u64 {
            return Err(invalid(
                "ZIP64 spreadsheets exceeding size bounds are rejected",
            ));
        }
        total_uncompressed = total_uncompressed.saturating_add(uncomp);
        if total_uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES {
            return Err(invalid(
                "Spreadsheet uncompressed content exceeds 50 MiB safety limit",
            ));
        }
        let name_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        cursor = cursor.saturating_add(46 + name_len + extra_len + comment_len);
        seen += 1;
        if seen > MAX_XLSX_ZIP_ENTRIES {
            return Err(invalid("Spreadsheet archive contains too many entries"));
        }
    }
    Ok(())
}

/// Converts Excel serial day number (1900 date system) into an ISO-8601 date or datetime string.
fn format_excel_serial_date(serial: f64) -> String {
    if !serial.is_finite() || serial < 0.0 || serial > 2_958_466.0 {
        return serial.to_string();
    }
    let whole_days = serial.floor() as i64;
    let frac = serial - (whole_days as f64);
    // Excel 1900 epoch: serial 1 = 1900-01-01, serial 60 = bogus 1900-02-29, so >= 60 shifts by 25569 days to 1970-01-01.
    let unix_days = if whole_days >= 60 {
        whole_days - 25_569
    } else {
        whole_days - 25_568
    };
    let z = unix_days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    let total_secs = (frac * 86_400.0).round() as u32;
    if total_secs == 0 || total_secs >= 86_400 {
        format!("{year:04}-{m:02}-{d:02}")
    } else {
        let hh = total_secs / 3600;
        let mm = (total_secs % 3600) / 60;
        let ss = total_secs % 60;
        format!("{year:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}")
    }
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
        CellData::DateTime(dt) => format_excel_serial_date(dt.as_f64()),
        CellData::DateTimeIso(s) | CellData::DurationIso(s) => s.clone(),
        CellData::Error(e) => e.to_string(),
    }
}

/// Parses `.xlsx`, `.xls`, or `.ods` bytes using pinned MIT `calamine`.
pub fn parse_xlsx_bytes(bytes: &[u8], sheet: Option<&str>) -> Result<TabularData, RpcError> {
    if bytes.len() > MAX_TABULAR_BYTES {
        return Err(invalid("Spreadsheet exceeds 10 MiB limit"));
    }
    check_zip_uncompressed_bounds(bytes)?;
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
    // Skip any leading empty rows before the header row.
    let header_row = iter.find(|r| r.iter().any(|c| !cell_to_string(c).trim().is_empty()));
    let Some(header_row) = header_row else {
        return Ok(TabularData {
            columns: Vec::new(),
            rows: Vec::new(),
            sheet: Some(target_sheet),
            sheets,
        });
    };
    let columns = dedupe_columns(header_row.iter().map(cell_to_string).collect())?;
    let mut rows = Vec::new();
    for r in iter {
        let mut map = BTreeMap::new();
        let mut non_empty = false;
        for (idx, col) in columns.iter().enumerate() {
            let raw_val = r.get(idx).map(cell_to_string).unwrap_or_default();
            if !raw_val.trim().is_empty() {
                non_empty = true;
            }
            check_cell(&raw_val, rows.len() + 1, idx + 1)?;
            map.insert(col.clone(), raw_val);
        }
        if non_empty {
            if rows.len() >= MAX_TABULAR_ROWS {
                return Err(invalid("Spreadsheet exceeds 5,000 rows limit"));
            }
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

/// Excel in Korean Windows saves CSV in the Windows code page and "Unicode text" in UTF-16.
fn decode_text(bytes: &[u8]) -> Result<String, RpcError> {
    let (text, _, broken) = encoding_rs::UTF_8.decode(bytes);
    if !broken {
        return Ok(text.into_owned());
    }
    encoding_rs::EUC_KR
        .decode_without_bom_handling_and_without_replacement(bytes)
        .map(|text| text.into_owned())
        .ok_or_else(|| invalid("The file must be valid UTF-8, UTF-16 or Windows Korean text"))
}

/// Reads a table the user named. It opens wherever Windows opens it for them, network folders and linked
/// folders included; only the Bridge's own data and credential folders stay closed.
pub fn read_tabular_file(
    path: &Path,
    sheet: Option<&str>,
    bridge_home: &Path,
) -> Result<TabularData, RpcError> {
    let (path, home) = (path.to_path_buf(), bridge_home.to_path_buf());
    let sheet = sheet.map(str::to_string);
    // A network folder can take its time, also to say that it is not there.
    crate::blocking_io(move || {
        check_path_names(&path)?;
        refuse_secret_folders(&path, &home)?;
        let meta = std::fs::metadata(&path).map_err(|e| io_err("cannot read tabular file", e))?;
        if !meta.is_file() {
            return Err(invalid("Selected path is not a regular file"));
        }
        let bytes = read_bounded(&path, MAX_TABULAR_BYTES)?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "csv" => parse_csv(&decode_text(&bytes)?),
            "tsv" => parse_delimited(&decode_text(&bytes)?, '\t'),
            "json" => parse_json_tabular(&decode_text(&bytes)?),
            "xlsx" | "xls" | "xlsb" | "ods" => parse_xlsx_bytes(&bytes, sheet.as_deref()),
            _ => Err(invalid(format!(
                "Unsupported batch file format '.{ext}'; use .csv, .tsv, .json, or .xlsx"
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

/// Exports failed and handoff-paused rows from a `BatchJob` as RFC 4180 CSV for inspection or retry.
pub fn export_failed_rows_csv(job: &BatchJob) -> String {
    let mut cols = job.columns.clone();
    let index_col = unique_name("_rowIndex", |s| cols.iter().any(|c| c == s));
    let error_col = unique_name("_error", |s| cols.iter().any(|c| c == s));
    cols.extend([index_col.clone(), error_col.clone()]);
    let failed: Vec<BTreeMap<String, String>> = job
        .rows
        .iter()
        .filter(|r| {
            matches!(
                r.status,
                BatchRowStatus::Failed
                    | BatchRowStatus::PausedHandoff
                    | BatchRowStatus::NeedsReview
            )
        })
        .map(|r| {
            let mut m = r.values.clone();
            m.insert(index_col.clone(), (r.index + 1).to_string());
            m.insert(error_col.clone(), r.error.clone().unwrap_or_default());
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
    let columns: HashSet<_> = job.columns.iter().map(String::as_str).collect();
    if job.rows.len() > MAX_TABULAR_ROWS
        || job.columns.len() > MAX_TABULAR_COLS
        || columns.len() != job.columns.len()
        || columns.iter().any(|c| c.trim().is_empty() || c.len() > 120)
    {
        return Err(invalid("표의 행 수, 열 수, 열 이름을 확인하세요."));
    }
    if job.column_map.len() > MAX_TABULAR_COLS
        || job
            .column_map
            .iter()
            .any(|(k, v)| k.len() > 64 || (!v.is_empty() && !columns.contains(v.as_str())))
    {
        return Err(invalid("플레이북 입력값에 연결한 열을 확인하세요."));
    }
    for (idx, row) in job.rows.iter_mut().enumerate() {
        row.index = idx;
        for (j, (key, value)) in row.values.iter().enumerate() {
            if !columns.contains(key.as_str()) {
                return Err(invalid(format!(
                    "{}행에 알 수 없는 열이 있습니다.",
                    idx + 1
                )));
            }
            check_cell(value, idx + 1, j + 1)?;
        }
        row.error = row
            .error
            .as_deref()
            .map(|e| truncate_utf8(e, 1000).to_owned());
    }
    if job.created_at == 0 {
        job.created_at = now;
    }
    job.updated_at = now;
    Ok(job)
}

/// Safely resolves a relative target inside `workdir`, rejecting `..`, roots, UNC, `:`, reserved names, and symlinks.
fn resolve_contained_path(workdir: &Path, relative_subpath: &str) -> Result<PathBuf, RpcError> {
    reject_unsafe_path_syntax(workdir)?;
    if !workdir.is_absolute() {
        return Err(invalid("workdir must be an absolute path"));
    }
    ensure_no_symlink_ancestors(workdir)?;
    let rel = Path::new(relative_subpath.trim());
    if rel.as_os_str().is_empty() || rel.is_absolute() {
        return Err(invalid("relative output path is required"));
    }
    let mut clean = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.contains('\0') || s.contains(':') || is_windows_reserved_name(&s) {
                    return Err(invalid("Unsafe component in relative output path"));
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
    let workdir = workdir.to_path_buf();
    let relative_subpath = relative_subpath.to_string();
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
    let target = crate::blocking_io(move || resolve_contained_path(&workdir, &relative_subpath))?;
    write_bytes_atomic(&target, content.as_bytes())?;
    Ok(target)
}

fn plain_filename(name: &str) -> Result<String, RpcError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains(['/', '\\', '\0', ':'])
        || is_windows_reserved_name(trimmed)
    {
        return Err(invalid("Invalid plain filename"));
    }
    Ok(trimmed.to_string())
}

/// Copies a user-bound downloaded file into `<workdir>/downloads/<target_name>` safely via bounded streaming.
pub fn copy_handoff_download_to_workdir(
    source_file: &Path,
    workdir: &Path,
    target_name: &str,
) -> Result<PathBuf, RpcError> {
    let source_file = source_file.to_path_buf();
    let workdir = workdir.to_path_buf();
    let filename = plain_filename(target_name)?;
    crate::blocking_io(move || {
        ensure_no_symlink_ancestors(&source_file)?;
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
        // Stream directly to a private temp file and rename so we never double-buffer 50 MiB in RAM.
        let tmp_path =
            target.with_file_name(format!(".{filename}.tmp-{}", uuid::Uuid::new_v4().simple()));
        let mut src = std::fs::File::open(&source_file)
            .map_err(|e| io_err("cannot open download file", e))?;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut dst = opts
            .open(&tmp_path)
            .map_err(|e| io_err("cannot create handoff temp file", e))?;
        let copied = std::io::copy(
            &mut (&mut src).take(MAX_DOWNLOAD_HANDOFF_BYTES.saturating_add(1)),
            &mut dst,
        );
        match copied {
            Ok(n) if n <= MAX_DOWNLOAD_HANDOFF_BYTES => {
                let _ = dst.sync_all();
                drop(dst);
                std::fs::rename(&tmp_path, &target).map_err(|e| {
                    let _ = std::fs::remove_file(&tmp_path);
                    io_err("cannot commit handoff download", e)
                })?;
                Ok(target)
            }
            Ok(_) => {
                drop(dst);
                let _ = std::fs::remove_file(&tmp_path);
                Err(invalid("Download file exceeds 50 MiB handoff limit"))
            }
            Err(e) => {
                drop(dst);
                let _ = std::fs::remove_file(&tmp_path);
                Err(io_err("cannot copy download file", e))
            }
        }
    })
}

/// Reads an explicitly user-selected local file as a data URL for `browser_upload`.
pub fn read_approved_upload_file(path: &Path) -> Result<(String, String, String), RpcError> {
    let path = path.to_path_buf();
    crate::blocking_io(move || {
        ensure_no_symlink_ancestors(&path)?;
        let meta = std::fs::metadata(&path).map_err(|e| io_err("cannot stat upload file", e))?;
        if !meta.is_file() {
            return Err(invalid("Upload target is not a regular file"));
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| invalid("Invalid upload filename"))?;
        let name = plain_filename(name)?;
        let bytes = read_bounded(&path, MAX_UPLOAD_BYTES)?;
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
