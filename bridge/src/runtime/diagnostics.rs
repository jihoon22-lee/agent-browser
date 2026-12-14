use crate::rpc::RpcError;
use serde_json::{Value, json};

pub(super) fn wsl_probe_reason(code: Option<i32>) -> &'static str {
    match code {
        Some(0 | 20) => "WSL_PROCESS_STILL_RUNNING",
        Some(11) => "WSL_PROCESS_STOPPED_KEEPER_UNVERIFIED",
        Some(-2) => "WSL_PROBE_TIMEOUT",
        Some(-3) => "WSL_LAUNCH_UNAVAILABLE",
        Some(10) => "WSL_START_PENDING",
        Some(21) => "WSL_OWNER_FILE_MISSING",
        Some(22) => "WSL_OWNER_FILE_UNREADABLE",
        Some(23) => "WSL_OWNER_RECORD_INVALID",
        Some(24) => "WSL_OWNER_NONCE_MISMATCH",
        Some(25) => "WSL_KEEPER_UNVERIFIED",
        Some(31) => "WSL_DIRECTORY_UNAVAILABLE",
        Some(32) => "WSL_EXECUTABLE_UNAVAILABLE",
        Some(33) => "WSL_DATA_ACCESS_DENIED",
        Some(34) => "WSL_REQUIRED_TOOL_MISSING",
        Some(35) => "WSL_PROC_ACCESS_DENIED",
        Some(36) => "WSL_WINDOWS_EXECUTION_FAILED",
        Some(12) => "WSL_PROCESS_OR_KEEPER_UNVERIFIED",
        None => "WSL_PROBE_RECORD_UNAVAILABLE",
        _ => "WSL_CONTROL_FAILED",
    }
}

/// Extracts the `browser` MCP status object from either v1 (`{"browser":{...}}`)
/// or v2 (`{"data":[{"name":"browser","status":{...}}]}`).
/// `server` is the key the runtime was started with (`browser`, or `agentbrowser` in Code Mode).
fn browser_mcp_status<'a>(value: &'a Value, server: &str) -> Result<Option<&'a Value>, ()> {
    let Some(obj) = value.as_object() else {
        return Err(());
    };
    if let Some(servers) = obj.get("data").and_then(Value::as_array) {
        let entry = servers
            .iter()
            .find(|item| item["name"].as_str() == Some(server))
            .and_then(|item| item.get("status"));
        return Ok(entry);
    }
    Ok(obj.get(server))
}

pub(super) fn mcp_check(
    profile_id: &str,
    managed: bool,
    server: &str,
    result: Result<&Value, &RpcError>,
) -> Value {
    let (reason, message) = match result {
        Err(error) if error.details["reason"] == "timeout" => (
            "query_timeout",
            "OpenCode MCP status request timed out; registration state is unknown.",
        ),
        Err(error) if matches!(error.details["httpStatus"].as_u64(), Some(401 | 403)) => (
            "query_authentication_failed",
            "OpenCode rejected the MCP status request credentials; registration state is unknown.",
        ),
        Err(_) => (
            "query_failed",
            "OpenCode MCP status could not be read; registration state is unknown.",
        ),
        Ok(value) => match browser_mcp_status(value, server) {
            Err(()) => (
                "invalid_response",
                "OpenCode returned an invalid MCP status response; registration state is unknown.",
            ),
            Ok(None) => (
                "registration_missing",
                if managed {
                    "This managed OpenCode instance has no browser MCP registration. Inspect this profile's runtime overlay; a missing global mcp block is not itself an error."
                } else {
                    "This external OpenCode instance has no browser MCP registration. Check the configuration used by this instance."
                },
            ),
            Ok(Some(browser)) => match browser["status"].as_str() {
                Some("connected") => ("connected", "browser MCP is connected to OpenCode."),
                Some("pending") => (
                    "connecting",
                    "OpenCode reports that browser MCP is still connecting.",
                ),
                Some("disabled") => (
                    "disabled",
                    "OpenCode reports browser MCP disabled in this instance's effective configuration.",
                ),
                Some("needs_auth" | "needs_client_registration") => (
                    "authentication_required",
                    "OpenCode reports that browser MCP needs authentication or client registration.",
                ),
                Some("failed") => {
                    // Never expose the raw error: OpenCode may include a command,
                    // environment values, credentials or arbitrary subprocess output.
                    let error = browser["error"].as_str().unwrap_or("").to_ascii_lowercase();
                    if error.contains("enoent")
                        || error.contains("file not found")
                        || error.contains("no such file")
                    {
                        (
                            "executable_missing",
                            "OpenCode reports that the browser MCP executable or working directory was not found (ENOENT). Check the effective Bridge path for this Windows/WSL profile.",
                        )
                    } else if error.contains("eacces")
                        || error.contains("eperm")
                        || error.contains("access is denied")
                        || error.contains("permission denied")
                    {
                        (
                            "permission_denied",
                            "OpenCode reports access denied while starting browser MCP. Check the selected file's permissions and applicable company policy; no policy was changed.",
                        )
                    } else if error.contains("timeout")
                        || error.contains("timed out")
                        || error.contains("-32001")
                    {
                        (
                            "connection_timeout",
                            "OpenCode reports a browser MCP connection timeout. Check this profile's Bridge executable, data home and port.",
                        )
                    } else {
                        (
                            "connection_failed",
                            "OpenCode reports browser MCP connection failure. Its raw error was withheld because it may contain credentials; check this profile's effective Bridge executable, data home and port.",
                        )
                    }
                }
                _ => (
                    "unknown_status",
                    "OpenCode returned an unrecognized browser MCP status; no registration change was made.",
                ),
            },
        },
    };
    json!({"id":"mcp","profileId":profile_id,"status":if reason=="connected" {"ok"} else {"warning"},"reason":reason,"scope":if managed {"managed_runtime"} else {"external_instance"},"message":message})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{ErrorCode, Retry};
    #[test]
    fn mcp_diagnostic_distinguishes_missing_disabled_failed_and_query_failure() {
        let cases = [
            (json!({}), "registration_missing"),
            (json!({"browser":{"status":"connected"}}), "connected"),
            (json!({"browser":{"status":"disabled"}}), "disabled"),
            (
                json!({"browser":{"status":"failed","error":"spawn C:\\private\\secret.exe ENOENT token=do-not-print"}}),
                "executable_missing",
            ),
            (
                json!({"browser":{"status":"failed","error":"MCP error -32001: Request timed out; password=do-not-print"}}),
                "connection_timeout",
            ),
            (
                json!({"browser":{"status":"failed","error":"EACCES secret-path"}}),
                "permission_denied",
            ),
            (
                json!({"browser":{"status":"failed","error":"Connection closed: private detail"}}),
                "connection_failed",
            ),
            (
                json!({"browser":{"status":"needs_auth"}}),
                "authentication_required",
            ),
            (
                json!({"browser":{"status":"future-state","environment":{"TOKEN":"do-not-print"}}}),
                "unknown_status",
            ),
            (json!([]), "invalid_response"),
            // v2 array response format
            (
                json!({"location":{"directory":"/w"},"data":[]}),
                "registration_missing",
            ),
            (
                json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"connected"}}]}),
                "connected",
            ),
            (
                json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"pending"}}]}),
                "connecting",
            ),
            (
                json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"disabled"}}]}),
                "disabled",
            ),
            (
                json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"needs_auth"}}]}),
                "authentication_required",
            ),
            (
                json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"failed","error":"spawn missing.exe ENOENT secret-path"}}]}),
                "executable_missing",
            ),
        ];
        for (value, expected) in cases {
            let check = mcp_check("fixture", true, "browser", Ok(&value));
            assert_eq!(check["reason"], expected);
            let text = check.to_string();
            for private in [
                "do-not-print",
                "secret-path",
                "private detail",
                "secret.exe",
                "future-state",
            ] {
                assert!(!text.contains(private));
            }
        }
        let query = RpcError::new(
            ErrorCode::Internal,
            Retry::Never,
            "private token=do-not-print",
        )
        .with_details(json!({"reason":"timeout"}));
        let check = mcp_check("fixture", true, "browser", Err(&query));
        assert_eq!(check["reason"], "query_timeout");
        assert!(!check.to_string().contains("do-not-print"));
        assert!(!check.to_string().contains("registration_missing"));
        let unauthorized = RpcError::new(ErrorCode::Internal, Retry::Never, "private")
            .with_details(json!({"httpStatus":401}));
        assert_eq!(
            mcp_check("fixture", false, "browser", Err(&unauthorized))["reason"],
            "query_authentication_failed"
        );
    }
    #[test]
    fn a_code_mode_runtime_is_checked_under_the_name_it_was_started_with() {
        // The user's own `browser` entry next to it is not the managed registration.
        let both = json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"connected"}},{"name":"agentbrowser","status":{"status":"failed","error":"ENOENT"}}]});
        assert_eq!(
            mcp_check("fixture", true, "agentbrowser", Ok(&both))["reason"],
            "executable_missing"
        );
        assert_eq!(
            mcp_check("fixture", true, "browser", Ok(&both))["reason"],
            "connected"
        );
        let only_browser = json!({"location":{"directory":"/w"},"data":[{"name":"browser","status":{"status":"connected"}}]});
        assert_eq!(
            mcp_check("fixture", true, "agentbrowser", Ok(&only_browser))["reason"],
            "registration_missing"
        );
        assert_eq!(
            mcp_check(
                "fixture",
                true,
                "agentbrowser",
                Ok(&json!({"agentbrowser":{"status":"connected"}}))
            )["reason"],
            "connected"
        );
    }
}
