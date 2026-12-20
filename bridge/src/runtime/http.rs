//! HTTP health, OpenAPI discovery, MCP readiness, and session-status queries for OpenCode v1 and v2.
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApiVersion {
    V1,
    V2,
}

impl ApiVersion {
    pub fn label(self) -> &'static str {
        match self {
            ApiVersion::V1 => "v1",
            ApiVersion::V2 => "v2",
        }
    }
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
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HealthInfo {
    pub version: String,
    pub api_version: ApiVersion,
    pub capabilities: RuntimeCapabilities,
}

pub(super) type DocCache = std::sync::Mutex<std::collections::HashMap<String, HealthInfo>>;

/// Parses `opencode --version` output across v1 (`1.18.29`) and v2 (`opencode v2.4.5` / `2.4.5`).
pub(super) fn parse_cli_version(output: &str) -> Option<(String, ApiVersion)> {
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
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-+".contains(&byte))
    {
        return None;
    }
    if version.starts_with("1.") {
        Some((version.into(), ApiVersion::V1))
    } else if version.starts_with("2.") {
        Some((version.into(), ApiVersion::V2))
    } else {
        None
    }
}

/// Every session that is not idle counts as working, so an unknown new state never reads as free;
/// a reply that is not a map is an error, never "no busy sessions".
pub(super) fn busy_from(statuses: &Value) -> Result<Vec<String>, RpcError> {
    let map = statuses
        .as_object()
        .ok_or_else(|| failure("The runtime's session status is not a map"))?;
    Ok(map
        .iter()
        .filter(|(_, status)| status["type"].as_str() != Some("idle"))
        .map(|(id, _)| id.clone())
        .collect())
}

/// v2 `/api/session/active` wraps the active session map inside `{"data": {...}}`.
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

fn capabilities_from_v2(info: &Value, doc: &Value) -> RuntimeCapabilities {
    let has = |path: &str| doc["paths"].get(path).is_some();
    RuntimeCapabilities {
        durable_log: has("/api/experimental/session/{sessionID}/log"),
        instructions: has("/api/experimental/session/{sessionID}/instructions/entries/{key}"),
        jobs: has("/api/experimental/job"),
        forms: has("/api/form") && has("/api/session/{sessionID}/form/{formID}/reply"),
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
    }
}

pub(super) async fn health(
    base: &str,
    username: Option<&str>,
    password: Option<&str>,
    managed: bool,
    hint: Option<ApiVersion>,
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

    if hint == Some(ApiVersion::V2) {
        return health_v2(base, &client, &endpoint, &authed, managed, verified).await;
    }
    if hint == Some(ApiVersion::V1) {
        return health_v1(base, &client, &endpoint, &authed, managed, verified).await;
    }

    // Auto-detect when hint is absent (external profiles or legacy records).
    let mut v2_auth_status: Option<u16> = None;
    if managed {
        let unauth_v2 = client
            .get(endpoint("api/info"))
            .send()
            .await
            .map_err(|_| failure(UNREACHABLE))?;
        if unauth_v2.status() == reqwest::StatusCode::UNAUTHORIZED
            && let Ok(info) = health_v2(base, &client, &endpoint, &authed, false, verified).await
        {
            return Ok(info);
        }
    } else if let Ok(response) = authed("api/info").send().await {
        let status = response.status();
        if status.is_success() {
            if let Ok(value) = limited_json(response, 64 * 1024).await
                && let Some(version) = value["version"].as_str().filter(|v| v.starts_with("2."))
            {
                return finish_v2(base, version, &value, &authed, verified).await;
            }
        } else if matches!(status.as_u16(), 401 | 403) {
            v2_auth_status = Some(status.as_u16());
        }
    }

    match health_v1(base, &client, &endpoint, &authed, managed, verified).await {
        Ok(info) => Ok(info),
        Err(error) => {
            // On an unauthenticated v2 server, /global/health serves HTML (invalid JSON) while /api/info returns 401/403.
            if let Some(code) = v2_auth_status
                && (error.message.contains("invalid JSON")
                    || error.message.contains("Only OpenCode"))
            {
                return Err(failure(format!("OpenCode health returned HTTP {code}")));
            }
            Err(error)
        }
    }
}

async fn health_v2(
    base: &str,
    client: &reqwest::Client,
    endpoint: &impl Fn(&str) -> String,
    authed: &impl Fn(&str) -> reqwest::RequestBuilder,
    managed: bool,
    verified: &DocCache,
) -> Result<HealthInfo, RpcError> {
    if managed {
        let response = client
            .get(endpoint("api/info"))
            .send()
            .await
            .map_err(|_| failure(UNREACHABLE))?;
        if response.status() != reqwest::StatusCode::UNAUTHORIZED {
            return Err(failure(
                "Managed OpenCode must require Basic authentication",
            ));
        }
    }
    let response = authed("api/info").send().await.map_err(|_| {
        failure("OpenCode connection failed; verify URL, system proxy, and trusted certificates")
    })?;
    if !response.status().is_success() {
        return Err(failure(format!(
            "OpenCode health returned HTTP {}",
            response.status().as_u16()
        )));
    }
    let value = limited_json(response, 64 * 1024).await?;
    let version = value["version"]
        .as_str()
        .filter(|v| v.starts_with("2."))
        .ok_or_else(|| failure("Only OpenCode v1 and v2 are supported"))?;
    finish_v2(base, version, &value, authed, verified).await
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
    if !["/api/session", "/api/provider", "/api/event", "/api/mcp"]
        .iter()
        .all(|path| doc["paths"].get(*path).is_some())
    {
        return Err(failure(
            "The server does not expose the required OpenCode v2 APIs",
        ));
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

async fn health_v1(
    base: &str,
    client: &reqwest::Client,
    endpoint: &impl Fn(&str) -> String,
    authed: &impl Fn(&str) -> reqwest::RequestBuilder,
    managed: bool,
    verified: &DocCache,
) -> Result<HealthInfo, RpcError> {
    if managed {
        let response = client
            .get(endpoint("global/health"))
            .send()
            .await
            .map_err(|_| failure(UNREACHABLE))?;
        if response.status() != reqwest::StatusCode::UNAUTHORIZED {
            return Err(failure(
                "Managed OpenCode must require Basic authentication",
            ));
        }
    }
    let response = authed("global/health").send().await.map_err(|_| {
        failure("OpenCode connection failed; verify URL, system proxy, and trusted certificates")
    })?;
    if !response.status().is_success() {
        return Err(failure(format!(
            "OpenCode health returned HTTP {}",
            response.status().as_u16()
        )));
    }
    let value = limited_json(response, 64 * 1024).await?;
    let version = value["version"]
        .as_str()
        .filter(|v| v.starts_with("1."))
        .ok_or_else(|| failure("Only OpenCode v1 and v2 are supported"))?;
    if value["healthy"] != true {
        return Err(failure("OpenCode reported unhealthy"));
    }
    // The ~825 KB API document only changes with the server version; status polls run every 15 s.
    let key = format!("{}#v1#{version}", base.trim_end_matches('/'));
    if let Some(cached) = verified.lock_or_recover().get(&key).cloned() {
        return Ok(cached);
    }
    let doc_response = authed("doc")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| failure("OpenCode v1 API discovery failed"))?;
    if !doc_response.status().is_success() {
        return Err(failure(format!(
            "OpenCode v1 API discovery returned HTTP {}",
            doc_response.status().as_u16()
        )));
    }
    let doc = limited_json(doc_response, 4 * 1024 * 1024).await?;
    if !["/session", "/provider", "/event", "/mcp"]
        .iter()
        .all(|path| doc["paths"].get(*path).is_some())
    {
        return Err(failure(
            "The server does not expose the required OpenCode v1 APIs",
        ));
    }
    let result = HealthInfo {
        version: version.into(),
        api_version: ApiVersion::V1,
        capabilities: RuntimeCapabilities::default(),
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
/// A connect request restarts a live server on OpenCode v2, so first require the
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
        let v2 = record.api_version == Some(ApiVersion::V2);
        let key = record.mcp_key();
        if server_connected(&value, v2, key) {
            *self = Self::ReadOnly;
            return Ok(());
        }
        if links.is_some_and(|l| l.has(&record.instance)) {
            *self = Self::ReadOnly;
        }
        if matches!(self, Self::ReadOnly)
            || profile.kind != profile::Kind::Wsl
            || record.wsl_keeper.is_none()
            || !(key == super::NATIVE_SERVER || (v2 && key == crate::mcp::CODE_MODE_SERVER))
        {
            return Err(failure(MCP_DISCONNECTED));
        }
        let failed = server_status(&value, v2, key).is_some_and(|status| {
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
            url.set_path(&if v2 {
                format!("/api/experimental/mcp/{key}/connect")
            } else {
                format!("/mcp/{key}/connect")
            });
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
    if !server_connected(
        &value,
        record.api_version == Some(ApiVersion::V2),
        record.mcp_key(),
    ) {
        return Err(failure(MCP_DISCONNECTED));
    }
    Ok(())
}

fn mcp_url(profile: &Profile, record: &RuntimeRecord) -> Result<reqwest::Url, RpcError> {
    let is_v2 = record.api_version == Some(ApiVersion::V2);
    let mut url = reqwest::Url::parse(&format!(
        "{}/{}",
        record.base_url.trim_end_matches('/'),
        if is_v2 { "api/mcp" } else { "mcp" }
    ))
    .map_err(|_| failure("Invalid managed runtime URL"))?;
    if is_v2 {
        url.query_pairs_mut()
            .append_pair("location[directory]", &profile.directory);
    } else {
        url.query_pairs_mut()
            .append_pair("directory", &profile.directory);
    }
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
fn server_connected(value: &Value, is_v2: bool, server: &str) -> bool {
    server_status(value, is_v2, server).is_some_and(|s| s["status"] == "connected")
}

fn server_status<'a>(value: &'a Value, is_v2: bool, server: &str) -> Option<&'a Value> {
    if !is_v2 {
        return value.get(server);
    }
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
        assert!(super::server_connected(&status, true, "browser"));
        assert!(
            !super::server_connected(&status, true, "agentbrowser"),
            "the user's own browser entry is not this launch's server"
        );
        assert!(super::server_connected(
            &serde_json::json!({"browser":{"status":"connected"}}),
            false,
            "browser"
        ));
        assert!(!super::server_connected(
            &serde_json::json!({"data":[]}),
            true,
            "agentbrowser"
        ));
    }
}
