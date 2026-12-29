use crate::rpc::{ErrorCode, Retry, RpcError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Harness {
    #[default]
    OpenCode,
    Pi,
    Omp,
}

impl Harness {
    pub fn opencode(&self) -> bool {
        *self == Self::OpenCode
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Windows,
    Wsl,
    External,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    // Keep OpenCode profiles readable by previous installers on rollback.
    #[serde(default, skip_serializing_if = "Harness::opencode")]
    pub harness: Harness,
    pub directory: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executable: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distribution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

pub fn invalid(message: impl Into<String>) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, Retry::Never, message)
}

pub(crate) fn is_loopback_host(host: Option<&str>) -> bool {
    matches!(host, Some("127.0.0.1" | "localhost" | "[::1]" | "::1"))
}

impl Profile {
    pub(super) fn validate_name(name: &str) -> Result<(), RpcError> {
        if name.trim().is_empty() || name.len() > 200 {
            return Err(invalid("A profile name of at most 200 bytes is required"));
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), RpcError> {
        if !self.harness.opencode()
            && (self.kind == Kind::External
                || self.port.is_some()
                || self.base_url.is_some()
                || self.username.is_some()
                || self.password.is_some())
        {
            return Err(invalid(
                "Pi and OMP require a Windows or WSL executable without HTTP server fields",
            ));
        }
        if self.id.is_empty()
            || self.id.len() > 64
            || !self
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            return Err(invalid(
                "Profile id must contain 1–64 ASCII letters, digits, _ or -",
            ));
        }
        Self::validate_name(&self.name)?;
        if self.directory.trim().is_empty() || self.directory.contains(['\0', '\r', '\n']) {
            return Err(invalid("An explicit working directory is required"));
        }
        for value in [
            &self.executable,
            &self.distribution,
            &self.user,
            &self.username,
        ] {
            if value
                .as_ref()
                .is_some_and(|value| value.is_empty() || value.contains(['\0', '\r', '\n']))
            {
                return Err(invalid(
                    "Profile fields must not be empty or contain control characters",
                ));
            }
        }
        if self
            .password
            .as_ref()
            .is_some_and(|value| value.contains(['\0', '\r', '\n']))
        {
            return Err(invalid(
                "The server password must not contain control characters",
            ));
        }
        if let Some(env) = &self.env {
            for (key, value) in env {
                if key.is_empty()
                    || !key.bytes().enumerate().all(|(index, c)| {
                        c.is_ascii_alphabetic() || c == b'_' || (index > 0 && c.is_ascii_digit())
                    })
                    || value.contains('\0')
                {
                    return Err(invalid(
                        "Environment keys must be variable names and values must not contain NUL",
                    ));
                }
                if [
                    "AGENT_BROWSER_INTEROP_SOCKET",
                    "WSL_INTEROP",
                    "AGENT_BROWSER_RUNTIME_ID",
                    "AGENT_BROWSER_RUNTIME_OWNER",
                    "AGENT_BROWSER_PROFILE_ENV_KEYS",
                    "AGENT_BROWSER_MCP",
                    "OPENCODE_SERVER_PASSWORD",
                    "OPENCODE_SERVER_USERNAME",
                    "WSLENV",
                ]
                .contains(&key.to_ascii_uppercase().as_str())
                {
                    return Err(invalid(
                        "Runtime ownership and server credentials are managed by the Bridge; use external profile authentication fields for an existing server",
                    ));
                }
                if key.eq_ignore_ascii_case("OPENCODE_CONFIG_CONTENT")
                    && key != "OPENCODE_CONFIG_CONTENT"
                {
                    return Err(invalid(
                        "Use the canonical OPENCODE_CONFIG_CONTENT environment key",
                    ));
                }
            }
        }
        if self.port == Some(0) {
            return Err(invalid(
                "Port must be 1–65535, or omitted for automatic selection",
            ));
        }
        match self.kind {
            Kind::External => {
                self.external_url()?;
            }
            Kind::Windows => {
                let executable = self.executable.as_deref().ok_or_else(|| {
                    invalid("Specify the Windows executable path (.exe, .cmd or .bat)")
                })?;
                #[cfg(windows)]
                if !std::path::Path::new(executable).is_absolute()
                    || !std::path::Path::new(&self.directory).is_absolute()
                {
                    return Err(invalid(
                        "Windows executable and working directory must be absolute paths",
                    ));
                }
                #[cfg(not(windows))]
                if !std::path::Path::new(executable).is_absolute() {
                    return Err(invalid("An absolute executable path is required"));
                }
                if self.directory.contains('"') {
                    return Err(invalid(
                        "Windows working directory must not contain double quotes",
                    ));
                }
                if super::is_batch_launcher(executable)
                    && executable.contains(['%', '!', '&', '|', '<', '>', '^', '"'])
                {
                    return Err(invalid(
                        "A .cmd or .bat launcher path cannot contain cmd metacharacters. Select the underlying .exe instead.",
                    ));
                }
            }
            Kind::Wsl => {
                if !self
                    .executable
                    .as_deref()
                    .is_some_and(|path| path.starts_with('/'))
                    || !self.directory.starts_with('/')
                {
                    return Err(invalid(
                        "WSL executable and working directory must be absolute Linux paths",
                    ));
                }
                if self.distribution.is_none() {
                    return Err(invalid("An explicit WSL distribution is required"));
                }
            }
        }
        Ok(())
    }

    pub fn external_url(&self) -> Result<reqwest::Url, RpcError> {
        let url = reqwest::Url::parse(
            self.base_url
                .as_deref()
                .ok_or_else(|| invalid("An external server URL is required"))?,
        )
        .map_err(|_| invalid("Invalid external server URL"))?;
        let loopback = is_loopback_host(url.host_str());
        if !matches!(url.scheme(), "http" | "https")
            || (url.scheme() == "http" && !loopback)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid(
                "External servers require HTTPS, or loopback HTTP; credentials belong in the authentication fields, not the URL",
            ));
        }
        if url.path() != "/" {
            return Err(invalid(
                "External server URLs must use the origin root; path prefixes are not supported",
            ));
        }
        Ok(url)
    }

    pub fn summary(&self) -> serde_json::Value {
        let mut value = serde_json::to_value(self).unwrap_or_else(|_| serde_json::json!({}));
        if let Some(object) = value.as_object_mut() {
            object.insert("harness".into(), serde_json::json!(self.harness));
            object.remove("password");
            object.remove("env");
            object.insert(
                "hasPassword".into(),
                serde_json::json!(
                    self.password
                        .as_ref()
                        .is_some_and(|value| !value.is_empty())
                ),
            );
            object.insert(
                "envKeys".into(),
                serde_json::json!(
                    self.env
                        .as_ref()
                        .map(|env| env.keys().collect::<Vec<_>>())
                        .unwrap_or_default()
                ),
            );
        }
        value
    }

    pub fn preserve_secrets(&mut self, old: &Profile) {
        if self.harness != old.harness {
            return;
        }
        // A password belongs to one server: never carry it to another kind, origin or user.
        let same_server =
            self.kind == old.kind && self.base_url == old.base_url && self.username == old.username;
        if self.password.is_none() && same_server {
            self.password = old.password.clone();
        }
        if self.env.is_none() {
            self.env = old.env.clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_harness_is_opencode_and_stdio_profiles_have_no_http_fields() {
        let mut data = json!({"id":"work","name":"Work","kind":"wsl","directory":"/w","distribution":"Test","executable":"/bin/code"});
        let legacy: Profile = serde_json::from_value(data.clone()).unwrap();
        assert_eq!(legacy.summary()["harness"], "opencode");
        assert!(
            serde_json::to_value(legacy)
                .unwrap()
                .get("harness")
                .is_none()
        );
        for harness in ["pi", "omp"] {
            data["harness"] = json!(harness);
            let profile: Profile = serde_json::from_value(data.clone()).unwrap();
            profile.validate().unwrap();
            assert_eq!(profile.summary()["harness"], harness);
            for patch in [
                json!({"port":5000}),
                json!({"username":"foo"}),
                json!({"password":"bar"}),
                json!({"baseUrl":"https://example.org","kind":"external"}),
                json!({"env":{"agent_browser_mcp":"bad"}}),
            ] {
                let mut bad = data.clone();
                bad.as_object_mut()
                    .unwrap()
                    .extend(patch.as_object().unwrap().clone());
                assert!(
                    serde_json::from_value::<Profile>(bad)
                        .unwrap()
                        .validate()
                        .is_err()
                );
            }
        }
        data["harness"] = json!("unknown");
        assert!(serde_json::from_value::<Profile>(data).is_err());
    }

    #[test]
    fn credentials_do_not_migrate_to_a_different_harness() {
        let old: Profile = serde_json::from_value(json!({"id":"work","name":"Work","kind":"wsl","directory":"/w","distribution":"Test","executable":"/bin/code","env":{"USER_KEY":"sensitive"}})).unwrap();
        let mut changed: Profile = serde_json::from_value(json!({"id":"work","name":"Work","kind":"wsl","directory":"/w","distribution":"Test","harness":"pi","executable":"/bin/pi"})).unwrap();
        changed.preserve_secrets(&old);
        assert!(changed.env.is_none());
    }

    #[test]
    fn profile_summary_never_contains_secret_values_and_partial_save_keeps_them() {
        let old: Profile = serde_json::from_value(json!({"id":"work", "name":"Work", "kind":"external", "directory":"/work", "baseUrl":"https://example.test", "password":"server-secret", "env":{"PRIVATE_KEY":"env-secret"}})).unwrap();
        old.validate().unwrap();
        let text = old.summary().to_string();
        assert!(!text.contains("server-secret") && !text.contains("env-secret"));
        assert_eq!(old.summary()["envKeys"], json!(["PRIVATE_KEY"]));
        let mut edited: Profile = serde_json::from_value(json!({"id":"work", "name":"Renamed", "kind":"external", "directory":"/work", "baseUrl":"https://example.test"})).unwrap();
        edited.preserve_secrets(&old);
        assert_eq!(edited.password, old.password);
        assert_eq!(edited.env, old.env);
    }

    #[test]
    fn a_password_is_never_carried_to_a_different_server() {
        let old: Profile = serde_json::from_value(json!({"id":"ext","name":"Ext","kind":"external","directory":"/w","baseUrl":"https://a.example/","password":"secret-for-a"})).unwrap();
        let mut moved: Profile = serde_json::from_value(json!({"id":"ext","name":"Ext","kind":"external","directory":"/w","baseUrl":"https://b.example/"})).unwrap();
        moved.preserve_secrets(&old);
        assert_eq!(moved.password, None);
        let mut renamed: Profile = serde_json::from_value(json!({"id":"ext","name":"Renamed","kind":"external","directory":"/w","baseUrl":"https://a.example/"})).unwrap();
        renamed.preserve_secrets(&old);
        assert_eq!(renamed.password.as_deref(), Some("secret-for-a"));
    }

    #[test]
    fn profile_rejects_path_traversal_ids_remote_plaintext_and_url_credentials() {
        for patch in [
            json!({"id":"../x"}),
            json!({"baseUrl":"http://example.test"}),
            json!({"baseUrl":"https://user:secret@example.test"}),
        ] {
            let mut value = json!({"id":"ok","name":"Okay","kind":"external","directory":"/work","baseUrl":"https://example.test"});
            for (key, value_patch) in patch.as_object().unwrap() {
                value[key] = value_patch.clone();
            }
            assert!(
                serde_json::from_value::<Profile>(value)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }

    #[test]
    fn windows_profile_validates_batch_launchers_and_working_directories() {
        let root = std::path::Path::new(if cfg!(windows) { r"C:\Work" } else { "/tmp" });
        let mut profile: Profile = serde_json::from_value(json!({
            "id": "win1",
            "name": "Win",
            "kind": "windows",
            "directory": root,
            "executable": root.join("한글 실행.BaT")
        }))
        .unwrap();
        assert!(profile.validate().is_ok());
        let directory = profile.directory.clone();
        profile.directory.push('"');
        assert!(
            profile
                .validate()
                .unwrap_err()
                .message
                .contains("double quotes")
        );
        profile.directory = directory;
        for extension in ["cmd", "BaT"] {
            let path = root.join(format!("OpenCode & fixture.{extension}"));
            profile.executable = Some(path.to_string_lossy().into_owned());
            let error = profile.validate().unwrap_err();
            assert!(error.message.contains("metacharacters"));
            assert!(
                error
                    .message
                    .contains(&format!(".{}", extension.to_lowercase()))
            );
        }
    }
}
