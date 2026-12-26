//! HTTP health, OpenAPI discovery, MCP readiness, and session-status queries for OpenCode v2+.
use super::{
    RuntimeRecord,
    profile::{self, Profile, invalid},
    storage::failure,
};
use crate::MutexExt;
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

pub(super) const OPENCODE_V1_UNSUPPORTED: &str =
    "OpenCode v1 is no longer supported. Upgrade to OpenCode v2.2 or newer.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApiVersion {
    /// Retained only so pre-v0.13 runtime.json records deserialize cleanly during upgrade.
    #[serde(rename = "v1")]
    LegacyV1,
    V2,
}

impl ApiVersion {
    pub fn label(self) -> &'static str {
        match self {
            ApiVersion::LegacyV1 => "v1",
            ApiVersion::V2 => "v2",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum CliVersion {
    Supported(String),
    UnsupportedV1(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCapabilities {
    #[serde(default)]
    pub durable_log: bool,
    #[serde(default)]
    pub instructions: bool,
    #[serde(default)]
    pub jobs: bool,
    #[serde(default)]
    pub forms: bool,
    #[serde(default)]
    pub inbox: bool,
    #[serde(default)]
    pub skills: bool,
    #[serde(default)]
    pub usage_limits: bool,
    #[serde(default)]
    pub artifacts: bool,
    #[serde(default)]
    pub saved_permissions: bool,
    #[serde(default)]
    pub vcs: bool,
    #[serde(default)]
    pub revert_stage: bool,
    #[serde(default)]
    pub persistent_pty: bool,
    #[serde(default)]
    pub automation: bool,
    #[serde(default)]
    pub fs_write: bool,
    #[serde(default)]
    pub context_usage: bool,
    #[serde(default)]
    pub code_mode: bool,
    #[serde(default)]
    pub mcp_elicitation: bool,
    #[serde(default)]
    pub pointer_evidence: bool,
    #[serde(default)]
    pub models: bool,
    #[serde(default)]
    pub agents: bool,
    #[serde(default)]
    pub permissions: bool,
    #[serde(default)]
    pub background: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HealthInfo {
    pub version: String,
    pub api_version: ApiVersion,
    pub capabilities: RuntimeCapabilities,
}

pub(super) type DocCache = std::sync::Mutex<std::collections::HashMap<String, HealthInfo>>;

pub(super) fn parse_major_version(version: &str) -> Option<u32> {
    let major = version.split('.').next()?;
    if major.is_empty() || !major.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    major.parse().ok()
}

/// Parses `opencode --version` output across v1 (`1.18.29`, explicitly rejected) and v2+ (`opencode v2.4.5`, `3.0.0`).
pub(super) fn parse_cli_version(output: &str) -> Option<CliVersion> {
    let trimmed = output.trim();
    if trimmed.is_empty() || trimmed.len() >= 64 {
        return None;
    }
    let rest = trimmed
        .strip_prefix("opencode ")
        .map(str::trim_start)
        .unwrap_or(trimmed);
    let version = rest.strip_prefix('v').unwrap_or(rest);
    if version.len() >= 40
        || !version.contains('.')
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-+".contains(&byte))
    {
        return None;
    }
    match parse_major_version(version)? {
        1 => Some(CliVersion::UnsupportedV1(version.into())),
        major if major >= 2 => Some(CliVersion::Supported(version.into())),
        _ => None,
    }
}

/// v2+ `/api/session/active` wraps the active session map inside `{"data": {...}}`.
/// Every session that is not idle counts as working, so an unknown new state never reads as free;
/// a reply that is not a map is an error, never "no busy sessions".
pub(super) fn busy_from_v2(active: &Value) -> Result<Vec<String>, RpcError> {
    let map = active
        .get("data")
        .and_then(Value::as_object)
        .ok_or_else(|| failure("The runtime's active session list is not a map"))?;
    Ok(map
        .iter()
        .filter(|(_, status)| status["type"].as_str() != Some("idle"))
        .map(|(id, _)| id.clone())
        .collect())
}

pub(super) const UNREACHABLE: &str = "OpenCode is not reachable";
pub(super) const MCP_UNFINISHED: &str =
    "OpenCode HTTP is available but browser MCP initialization did not finish";
pub(super) const MCP_UNLINKED: &str = "OpenCode reports browser MCP connected, but that process has not reached this Bridge. Check the Bridge port and home in this profile's environment";

fn has_openapi_path(paths: &serde_json::Map<String, Value>, pattern: &str) -> bool {
    if paths.contains_key(pattern) {
        return true;
    }
    if !pattern.contains('{') {
        return false;
    }
    let expected: Vec<&str> = pattern.split('/').collect();
    paths.keys().any(|candidate| {
        let actual: Vec<&str> = candidate.split('/').collect();
        actual.len() == expected.len()
            && expected.iter().zip(actual.iter()).all(|(e, a)| {
                (e.starts_with('{') && e.ends_with('}') && a.starts_with('{') && a.ends_with('}'))
                    || e == a
            })
    })
}

fn schema_has_prop(schema: &Value, prop: &str) -> bool {
    if schema
        .get("properties")
        .and_then(Value::as_object)
        .is_some_and(|props| props.contains_key(prop))
    {
        return true;
    }
    for key in ["allOf", "anyOf", "oneOf"] {
        if schema
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|items| items.iter().any(|sub| schema_has_prop(sub, prop)))
        {
            return true;
        }
    }
    false
}

fn has_mcp_local_prop(doc: &Value, prop: &str) -> bool {
    let Some(schemas) = doc["components"]["schemas"].as_object() else {
        return false;
    };
    if let Some(local) = schemas
        .get("Mcp.LocalConfigEncoded")
        .or_else(|| schemas.get("McpLocalConfig"))
        && schema_has_prop(local, prop)
    {
        return true;
    }
    schemas
        .values()
        .any(|schema| schema_has_prop(schema, "command") && schema_has_prop(schema, prop))
}

fn capabilities_from_v2(info: &Value, doc: &Value) -> RuntimeCapabilities {
    let paths = doc["paths"].as_object();
    let has = |pattern: &str| paths.is_some_and(|map| has_openapi_path(map, pattern));
    let forms = has("/api/form") && has("/api/session/{sessionID}/form/{formID}/reply");
    let models = has("/api/provider") && has("/api/model");
    RuntimeCapabilities {
        durable_log: has("/api/experimental/session/{sessionID}/log"),
        instructions: has("/api/experimental/session/{sessionID}/instructions/entries/{key}"),
        jobs: has("/api/experimental/job"),
        forms,
        inbox: has("/api/session/{sessionID}/inbox"),
        skills: has("/api/experimental/session/{sessionID}/skill"),
        usage_limits: has("/api/experimental/usage/limits"),
        artifacts: has("/api/experimental/artifacts"),
        saved_permissions: has("/api/permission/saved"),
        vcs: has("/api/vcs") && has("/api/vcs/status"),
        revert_stage: has("/api/session/{sessionID}/revert/stage"),
        persistent_pty: info["capabilities"]["persistentPty"]
            .as_bool()
            .unwrap_or(false),
        automation: has("/api/experimental/automation"),
        fs_write: has("/api/experimental/fs/write"),
        context_usage: has("/api/experimental/session/{sessionID}/context/usage")
            || has("/api/session/{sessionID}/context/usage"),
        code_mode: has_mcp_local_prop(doc, "codemode"),
        mcp_elicitation: forms && has_mcp_local_prop(doc, "protocol"),
        pointer_evidence: has("/api/model") && has("/api/session/{sessionID}/message"),
        models,
        agents: has("/api/agent"),
        permissions: has("/api/permission/request"),
        background: has("/api/session/{sessionID}/background"),
    }
}

async fn is_legacy_v1_server(authed: &impl Fn(&str) -> reqwest::RequestBuilder) -> bool {
    let Ok(response) = authed("global/health").send().await else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    let Ok(value) = limited_json(response, 64 * 1024).await else {
        return false;
    };
    value["healthy"] == true && value["version"].as_str().and_then(parse_major_version) == Some(1)
}

pub(super) async fn health(
    base: &str,
    username: Option<&str>,
    password: Option<&str>,
    managed: bool,
    verified: &DocCache,
) -> Result<HealthInfo, RpcError> {
    let client = http_client(base)?;
    let endpoint = |path: &str| format!("{}/{}", base.trim_end_matches('/'), path);
    let authed = |path: &str| {
        let request = client.get(endpoint(path));
        if let Some(password) = password.filter(|value| !value.is_empty()) {
            request.basic_auth(username.unwrap_or("opencode"), Some(password))
        } else {
            request
        }
    };

    if managed {
        let response = client
            .get(endpoint("api/info"))
            .send()
            .await
            .map_err(|_| failure(UNREACHABLE))?;
        if response.status() != reqwest::StatusCode::UNAUTHORIZED {
            if is_legacy_v1_server(&authed).await {
                return Err(failure(OPENCODE_V1_UNSUPPORTED));
            }
            return Err(failure(
                "Managed OpenCode must require Basic authentication",
            ));
        }
    }

    let response = authed("api/info").send().await.map_err(|_| {
        failure("OpenCode connection failed; verify URL, system proxy, and trusted certificates")
    })?;
    if !response.status().is_success() {
        let code = response.status().as_u16();
        if !matches!(code, 401 | 403) && is_legacy_v1_server(&authed).await {
            return Err(failure(OPENCODE_V1_UNSUPPORTED));
        }
        return Err(failure(format!("OpenCode health returned HTTP {code}")));
    }
    let value = match limited_json(response, 64 * 1024).await {
        Ok(value) => value,
        Err(error) => {
            if is_legacy_v1_server(&authed).await {
                return Err(failure(OPENCODE_V1_UNSUPPORTED));
            }
            return Err(error);
        }
    };
    let Some(version) = value["version"].as_str() else {
        if is_legacy_v1_server(&authed).await {
            return Err(failure(OPENCODE_V1_UNSUPPORTED));
        }
        return Err(failure("Only OpenCode v2 or newer is supported"));
    };
    match parse_major_version(version) {
        Some(1) => return Err(failure(OPENCODE_V1_UNSUPPORTED)),
        Some(major) if major >= 2 => {}
        _ => return Err(failure("Only OpenCode v2 or newer is supported")),
    }
    finish_v2(base, version, &value, &authed, verified).await
}

async fn finish_v2(
    base: &str,
    version: &str,
    info: &Value,
    authed: &impl Fn(&str) -> reqwest::RequestBuilder,
    verified: &DocCache,
) -> Result<HealthInfo, RpcError> {
    let key = format!("{}#v2#{version}", base.trim_end_matches('/'));
    if let Some(cached) = verified.lock_or_recover().get(&key).cloned() {
        return Ok(cached);
    }
    let doc_response = authed("openapi.json")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| failure("OpenCode v2 API discovery failed"))?;
    if !doc_response.status().is_success() {
        return Err(failure(format!(
            "OpenCode v2 API discovery returned HTTP {}",
            doc_response.status().as_u16()
        )));
    }
    let doc = limited_json(doc_response, 4 * 1024 * 1024).await?;
    let missing: Vec<&str> = ["/api/session", "/api/provider", "/api/event", "/api/mcp"]
        .into_iter()
        .filter(|path| doc["paths"].get(*path).is_none())
        .collect();
    if !missing.is_empty() {
        return Err(failure(format!(
            "The server does not expose the required OpenCode v2 APIs (missing: {})",
            missing.join(", ")
        )));
    }
    let result = HealthInfo {
        version: version.into(),
        api_version: ApiVersion::V2,
        capabilities: capabilities_from_v2(info, &doc),
    };
    {
        let mut cache = verified.lock_or_recover();
        if cache.len() >= 64 {
            cache.clear();
        }
        cache.insert(key, result.clone());
    }
    Ok(result)
}

const MCP_DISCONNECTED: &str = "OpenCode HTTP is available but browser MCP is not connected; inspect WSL interop and the Bridge executable";

/// Scoped to one new managed launch. Diagnostics, status and reuse never reconnect a server.
/// A connect request restarts a live server on OpenCode v2+, so first require the
/// same failed WSL transport on two separately owned, authenticated probes.
#[derive(Default)]
pub(super) enum McpStartup {
    #[default]
    Checking,
    ConfirmFailure,
    ReadOnly,
}

impl McpStartup {
    pub(super) async fn poll(
        &mut self,
        profile: &Profile,
        record: &RuntimeRecord,
        links: Option<&super::Links>,
    ) -> Result<(), RpcError> {
        let value = read_mcp_status(profile, record, Duration::from_secs(35)).await?;
        let key = record.mcp_key();
        if server_connected(&value, key) {
            *self = Self::ReadOnly;
            return Ok(());
        }
        if links.is_some_and(|l| l.has(&record.instance)) {
            *self = Self::ReadOnly;
        }
        if matches!(self, Self::ReadOnly)
            || profile.kind != profile::Kind::Wsl
            || record.wsl_keeper.is_none()
            || !(key == super::NATIVE_SERVER || key == crate::mcp::CODE_MODE_SERVER)
        {
            return Err(failure(MCP_DISCONNECTED));
        }
        let failed = server_status(&value, key).is_some_and(|status| {
            status["status"] == "failed"
                && status["error"].as_str().is_some_and(|e| {
                    e.contains("WSL")
                        && e.contains("UtilAcceptVsock")
                        && e.contains("accept4 failed 110")
                })
        });
        if !failed {
            *self = Self::Checking;
        } else if matches!(self, Self::Checking) {
            *self = Self::ConfirmFailure;
        } else {
            *self = Self::ReadOnly;
            let mut url = mcp_url(profile, record)?;
            url.set_path(&format!("/api/experimental/mcp/{key}/connect"));
            let accepted = http_client(&record.base_url)?
                .post(url)
                .basic_auth(&record.username, Some(&record.password))
                .timeout(Duration::from_secs(10))
                .send()
                .await
                .is_ok_and(|r| r.status().is_success());
            tracing::info!(
                accepted,
                "Requested a single browser MCP reconnect after WSL transport startup failed"
            );
            // Neither an accepted POST nor a lost reply proves readiness. The
            // next status poll must still see connected and the proxy link.
        }
        Err(failure(MCP_DISCONNECTED))
    }
}

pub(super) async fn browser_mcp(profile: &Profile, record: &RuntimeRecord) -> Result<(), RpcError> {
    browser_mcp_with_timeout(profile, record, Duration::from_secs(35)).await
}

pub(super) async fn browser_mcp_with_timeout(
    profile: &Profile,
    record: &RuntimeRecord,
    timeout: Duration,
) -> Result<(), RpcError> {
    let value = read_mcp_status(profile, record, timeout).await?;
    if !server_connected(&value, record.mcp_key()) {
        return Err(failure(MCP_DISCONNECTED));
    }
    Ok(())
}

fn mcp_url(profile: &Profile, record: &RuntimeRecord) -> Result<reqwest::Url, RpcError> {
    let mut url = reqwest::Url::parse(&format!(
        "{}/api/mcp",
        record.base_url.trim_end_matches('/'),
    ))
    .map_err(|_| failure("Invalid managed runtime URL"))?;
    url.query_pairs_mut()
        .append_pair("location[directory]", &profile.directory);
    Ok(url)
}

async fn read_mcp_status(
    profile: &Profile,
    record: &RuntimeRecord,
    timeout: Duration,
) -> Result<Value, RpcError> {
    let response = http_client(&record.base_url)?
        .get(mcp_url(profile, record)?)
        .basic_auth(&record.username, Some(&record.password))
        .timeout(timeout)
        .send()
        .await
        .map_err(|_| failure(MCP_UNFINISHED))?;
    if !response.status().is_success() {
        return Err(failure("Browser MCP status returned an error"));
    }
    limited_json(response, 1024 * 1024).await
}

/// Whether the MCP status lists `server` (the key this launch registered) as connected. Another entry,
/// such as the user's own `browser` beside a Code Mode `agentbrowser`, does not count.
fn server_connected(value: &Value, server: &str) -> bool {
    server_status(value, server).is_some_and(|s| s["status"] == "connected")
}

fn server_status<'a>(value: &'a Value, server: &str) -> Option<&'a Value> {
    let mut matching = value["data"]
        .as_array()?
        .iter()
        .filter(|entry| entry["name"].as_str() == Some(server));
    let status = matching.next()?.get("status")?;
    matching.next().is_none().then_some(status)
}

pub(super) fn http_client(base: &str) -> Result<reqwest::Client, RpcError> {
    static LOOPBACK: std::sync::OnceLock<Result<reqwest::Client, String>> =
        std::sync::OnceLock::new();
    static PROXY: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    let url = reqwest::Url::parse(base).map_err(|_| invalid("Invalid OpenCode URL"))?;
    let is_loopback = profile::is_loopback_host(url.host_str());
    let slot = if is_loopback { &LOOPBACK } else { &PROXY };
    slot.get_or_init(|| {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(3));
        if is_loopback {
            builder = builder.no_proxy();
        }
        builder
            .build()
            .map_err(|_| "Cannot initialize the system TLS client".to_string())
    })
    .as_ref()
    .cloned()
    .map_err(|msg| failure(msg.as_str()))
}

pub(super) async fn limited_json(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Value, RpcError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(failure(
            "OpenCode response exceeded the diagnostic size limit",
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| failure("Cannot read OpenCode response"))?
    {
        if bytes.len() + chunk.len() > limit {
            return Err(failure(
                "OpenCode response exceeded the diagnostic size limit",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| failure("OpenCode returned invalid JSON"))
}

#[cfg(test)]
mod mcp_status_tests {
    #[test]
    fn readiness_waits_for_the_server_this_launch_registered() {
        let status = serde_json::json!({"data":[{"name":"browser","status":{"status":"connected"}},{"name":"agentbrowser","status":{"status":"pending"}}]});
        assert!(super::server_connected(&status, "browser"));
        assert!(
            !super::server_connected(&status, "agentbrowser"),
            "the user's own browser entry is not this launch's server"
        );
        assert!(!super::server_connected(
            &serde_json::json!({"data":[]}),
            "agentbrowser"
        ));
    }
}
