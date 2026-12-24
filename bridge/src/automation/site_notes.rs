//! User-approved domain/URL site notes with strict 1KB prompt budget packing.
use super::playbook::{matches_url_pattern, url_origin};
use super::store::{invalid, truncate_utf8, validate_id};
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};

pub const DEFAULT_SITE_CONTEXT_BUDGET_BYTES: usize = 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteNote {
    pub id: String,
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url_pattern: Option<String>,
    pub title: String,
    pub notes: String,
    #[serde(default)]
    pub approved_by_user: bool,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

pub fn sanitize_site_note(mut note: SiteNote, now_ms: u64) -> Result<SiteNote, RpcError> {
    if !note.approved_by_user {
        return Err(invalid(
            "Site notes must be explicitly approved by the user before saving.",
        ));
    }
    note.id = validate_id(&note.id)?.to_string();
    let origin = url_origin(&note.origin)
        .ok_or_else(|| invalid("origin must be a valid http:// or https:// origin"))?;
    note.origin = origin;
    note.url_pattern = note
        .url_pattern
        .map(|p| super::store::checked_field(&p, 500, "사이트 URL 패턴"))
        .transpose()?
        .filter(|p| !p.is_empty());
    if let Some(ref pat) = note.url_pattern
        && url_origin(pat).as_deref() != Some(note.origin.as_str())
    {
        return Err(invalid(
            "urlPattern must share the same origin as the site note",
        ));
    }
    note.title = truncate_utf8(note.title.trim(), 120).to_string();
    if note.title.is_empty() {
        return Err(invalid("site note title is required"));
    }
    note.notes = truncate_utf8(note.notes.trim(), 1000).to_string();
    if note.notes.is_empty() {
        return Err(invalid("site note body is required"));
    }
    if note.created_at == 0 {
        note.created_at = now_ms;
    }
    note.updated_at = now_ms;
    Ok(note)
}

pub fn matches_site_note(note: &SiteNote, url: &str) -> bool {
    if !note.approved_by_user {
        return false;
    }
    match note.url_pattern.as_deref() {
        Some(pattern) => matches_url_pattern(url, pattern),
        None => url_origin(url).as_deref() == Some(note.origin.as_str()),
    }
}

/// Packs approved site notes into a concise prompt block strictly within `max_bytes` UTF-8 bytes.
pub fn build_site_context(notes: &[SiteNote], max_bytes: usize) -> String {
    if notes.is_empty() || max_bytes < 32 {
        return String::new();
    }
    let header = "[사용자 승인 사이트 메모]\n";
    if header.len() >= max_bytes {
        return String::new();
    }
    let mut out = String::from(header);
    for note in notes.iter().filter(|n| n.approved_by_user) {
        let entry = format!("- {}: {}\n", note.title.trim(), note.notes.trim());
        if out.len() + entry.len() <= max_bytes {
            out.push_str(&entry);
        } else {
            let remaining = max_bytes.saturating_sub(out.len());
            if remaining > 16 {
                let clipped = truncate_utf8(&entry, remaining.saturating_sub(3));
                out.push_str(clipped.trim_end());
                out.push_str("...");
            }
            break;
        }
    }
    out
}
