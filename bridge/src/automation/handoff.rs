//! Human-in-the-loop auto-handoff pause state (login expiry, 2FA/CAPTCHA, unapproved write, payment).
use super::store::{read_json, truncate_utf8, validate_id, write_json_atomic};
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HandoffReason {
    LoginRedirect,
    Captcha2fa,
    UnapprovedWrite,
    Payment,
    RepeatedFailure,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffPause {
    pub id: String,
    pub reason: HandoffReason,
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playbook_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_row_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_step: Option<usize>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub resume_variables: BTreeMap<String, String>,
    pub created_at: u64,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<u64>,
}

const MAX_HANDOFFS: usize = 60;

pub fn load_handoffs(path: &Path) -> Result<Vec<HandoffPause>, RpcError> {
    Ok(read_json::<Vec<HandoffPause>>(path)?.unwrap_or_default())
}

pub fn record_handoff(path: &Path, mut pause: HandoffPause) -> Result<HandoffPause, RpcError> {
    if pause.id.trim().is_empty() {
        pause.id = format!("ho-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    } else {
        pause.id = validate_id(&pause.id)?.to_string();
    }
    pause.title = truncate_utf8(pause.title.trim(), 160).to_string();
    pause.detail = truncate_utf8(pause.detail.trim(), 800).to_string();
    let mut list = load_handoffs(path)?;
    list.retain(|item| item.id != pause.id);
    list.insert(0, pause.clone());
    list.truncate(MAX_HANDOFFS);
    write_json_atomic(path, &list)?;
    Ok(pause)
}

pub fn resolve_handoff(
    path: &Path,
    id: &str,
    now_ms: u64,
) -> Result<Option<HandoffPause>, RpcError> {
    let id = validate_id(id)?;
    let mut list = load_handoffs(path)?;
    let mut updated = None;
    for item in &mut list {
        if item.id == id {
            item.resolved = true;
            item.resolved_at = Some(now_ms);
            updated = Some(item.clone());
            break;
        }
    }
    if updated.is_some() {
        write_json_atomic(path, &list)?;
    }
    Ok(updated)
}
