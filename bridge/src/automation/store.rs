//! Atomic, private-file JSON storage under `<home>/data/` with strict ID and path containment.
use crate::rpc::{ErrorCode, Retry, RpcError};
use serde::{Serialize, de::DeserializeOwned};
use std::path::{Path, PathBuf};

pub const MAX_STORE_ITEMS: usize = 200;

pub(crate) fn invalid(msg: impl Into<String>) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, Retry::Never, msg.into())
}

/// Action inputs must round-trip. Only presentation fields can be clipped.
pub(super) fn checked_field(value: &str, limit: usize, name: &str) -> Result<String, RpcError> {
    let value = value.trim();
    if value.len() > limit {
        return Err(invalid(format!(
            "{name} 길이가 {limit}바이트를 초과했습니다."
        )));
    }
    Ok(value.to_owned())
}

pub(crate) fn io_err(context: &str, err: std::io::Error) -> RpcError {
    RpcError::new(
        ErrorCode::Internal,
        Retry::Never,
        format!("{context}: {err}"),
    )
}

/// Returns true if `name` (or its stem before `.`) is a Windows reserved DOS device name.
pub fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim();
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Validates a resource identifier so it can never escape its directory on Windows or Unix.
pub fn validate_id(id: &str) -> Result<&str, RpcError> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err(invalid("id must be 1 to 80 ASCII characters"));
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(invalid(
            "id may contain only ASCII letters, digits, '-' and '_'",
        ));
    }
    if is_windows_reserved_name(trimmed) {
        return Err(invalid("id may not be a reserved Windows device name"));
    }
    Ok(trimmed)
}

/// Enforces `max_items` on writes: overwriting an existing `{id}.json` is always allowed,
/// while creating a new file past the ceiling is rejected.
pub fn check_store_capacity(dir: &Path, id: &str, max_items: usize) -> Result<(), RpcError> {
    let target = dir.join(format!("{id}.json"));
    let dir = dir.to_path_buf();
    crate::blocking_io(move || {
        if target.exists() {
            return Ok(());
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(io_err("cannot inspect data directory", e)),
        };
        let count = entries
            .flatten()
            .filter(|entry| {
                let p = entry.path();
                p.extension().and_then(|e| e.to_str()) == Some("json")
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with('.'))
            })
            .count();
        if count >= max_items {
            return Err(invalid(format!(
                "Store item limit reached ({max_items}); delete old entries before creating new ones"
            )));
        }
        Ok(())
    })
}

/// Truncates a string to at most `max_bytes` UTF-8 bytes without splitting a scalar value.
pub fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

struct TempFile(PathBuf);
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), RpcError> {
    let path = path.to_path_buf();
    let bytes = bytes.to_vec();
    crate::blocking_io(move || {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| io_err("cannot create data dir", e))?;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("data.json");
        let tmp =
            TempFile(path.with_file_name(format!(".{name}.tmp-{}", uuid::Uuid::new_v4().simple())));
        write_private(&tmp.0, &bytes).map_err(|e| io_err("cannot write temp data file", e))?;
        let mut last_err = None;
        for attempt in 0..4 {
            match std::fs::rename(&tmp.0, &path) {
                Ok(()) => return Ok(()),
                Err(e)
                    if attempt < 3
                        && (e.kind() == std::io::ErrorKind::PermissionDenied
                            || matches!(e.raw_os_error(), Some(5 | 32))) =>
                {
                    last_err = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(25 * (attempt + 1) as u64));
                }
                Err(e) => return Err(io_err("cannot commit data file", e)),
            }
        }
        Err(io_err(
            "cannot commit data file",
            last_err.unwrap_or_else(|| std::io::Error::other("rename failed")),
        ))
    })
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), RpcError> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| RpcError::new(ErrorCode::Internal, Retry::Never, e.to_string()))?;
    write_bytes_atomic(path, &bytes)
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, RpcError> {
    let path = path.to_path_buf();
    crate::blocking_io(move || match std::fs::read(&path) {
        Ok(bytes) => {
            let value = serde_json::from_slice(&bytes).map_err(|e| {
                RpcError::new(
                    ErrorCode::Internal,
                    Retry::Never,
                    format!("invalid JSON at {}: {e}", path.display()),
                )
            })?;
            Ok(Some(value))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err("cannot read data file", e)),
    })
}

pub fn delete_json_file(path: &Path) -> Result<bool, RpcError> {
    let path = path.to_path_buf();
    crate::blocking_io(move || match std::fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io_err("cannot delete data file", e)),
    })
}

pub fn list_json_dir<T: DeserializeOwned>(
    dir: &Path,
    max_items: usize,
) -> Result<Vec<T>, RpcError> {
    let dir = dir.to_path_buf();
    crate::blocking_io(move || {
        let entries = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(io_err("cannot list data directory", e)),
        };
        let mut paths = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("json")
                && !p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with('.'))
            {
                paths.push(p);
            }
        }
        paths.sort();
        let mut out = Vec::new();
        for p in paths.into_iter().take(max_items) {
            if let Ok(bytes) = std::fs::read(&p)
                && let Ok(parsed) = serde_json::from_slice::<T>(&bytes)
            {
                out.push(parsed);
            }
        }
        Ok(out)
    })
}
