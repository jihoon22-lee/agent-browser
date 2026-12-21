//! Explicit, extension-only discovery. Return paths for the user to select.
//! Never run a candidate, source login files, enumerate project data, or read auth.
use super::{
    limited_output, process,
    profile::{Harness, Kind, invalid},
    storage::failure,
};
use crate::rpc::RpcError;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    harness: Harness,
    kind: Kind,
    distribution: Option<String>,
    user: Option<String>,
}

pub(crate) async fn discover(params: &Value) -> Result<Value, RpcError> {
    let query: Query = serde_json::from_value(params.clone())
        .map_err(|_| invalid("Choose OpenCode, Pi or OMP and a local execution environment"))?;
    let name = match query.harness {
        Harness::OpenCode => "opencode",
        Harness::Pi => "pi",
        Harness::Omp => "omp",
    };
    let paths = match query.kind {
        Kind::External => return Err(invalid("External servers do not have a local executable")),
        Kind::Windows => tokio::task::spawn_blocking(move || {
            let mut paths = Vec::new();
            if let Some(home) = dirs::home_dir() {
                for folder in [
                    ".local/bin",
                    ".bun/bin",
                    ".opencode/bin",
                    "AppData/Roaming/npm",
                ] {
                    paths.push(home.join(folder));
                }
                paths.push(home.join("AppData/Local/Programs").join(name));
            }
            if let Some(path) = std::env::var_os("PATH") {
                paths.extend(std::env::split_paths(&path));
            }
            windows(name, paths)
        })
        .await
        .map_err(|_| failure("Could not enumerate installed harnesses"))?,
        Kind::Wsl => wsl(name, &query).await?,
    };
    Ok(json!({"executables":paths}))
}

// Match the wizard's local search. Do not follow a directory junction or a
// mapped drive when scanning PATH. An explicit path is still accepted on save.
#[cfg(windows)]
fn local_folder(path: &Path) -> bool {
    use std::{
        os::windows::fs::MetadataExt,
        path::{Component, Prefix},
    };
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW};
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(drive) = prefix.kind() else {
        return false;
    };
    let root = [u16::from(drive), 58, 92, 0];
    // SAFETY: root is a NUL-terminated drive root and lives for the call.
    if !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6) {
        return false;
    }
    let mut part = PathBuf::new();
    for component in path.components() {
        part.push(component.as_os_str());
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        if !matches!(component, Component::RootDir | Component::Normal(_))
            || !part.symlink_metadata().is_ok_and(|m| {
                m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            })
        {
            return false;
        }
    }
    true
}
#[cfg(not(windows))]
fn local_folder(path: &Path) -> bool {
    path.is_dir()
}

fn windows(name: &str, dirs: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for dir in dirs {
        if !dir.is_absolute()
            || !seen.insert(dir.to_string_lossy().to_lowercase())
            || !local_folder(&dir)
        {
            continue;
        }
        for ext in ["exe", "cmd", "bat"] {
            let exe = dir.join(format!("{name}.{ext}"));
            if exe.symlink_metadata().is_ok_and(|m| m.is_file()) && exe.to_str().is_some() {
                found.push(exe);
            }
        }
        if found.len() >= 64 {
            break;
        }
    }
    found
}

async fn wsl(name: &str, query: &Query) -> Result<Vec<PathBuf>, RpcError> {
    let distribution = query
        .distribution
        .as_deref()
        .ok_or_else(|| invalid("Select a WSL distribution"))?;
    for item in [Some(distribution), query.user.as_deref()]
        .into_iter()
        .flatten()
    {
        if item.trim().is_empty() || item.starts_with('-') || item.chars().any(char::is_control) {
            return Err(invalid("Invalid WSL distribution or user"));
        }
    }
    let search = || async {
        let mut cmd = tokio::process::Command::new(process::wsl_executable());
        cmd.args(["--distribution", distribution]);
        if let Some(user) = query.user.as_deref() {
            cmd.args(["--user", user]);
        }
        cmd.args(["--exec","/bin/sh","-c",r#"
name=$1
for p in "$(command -v "$name")" "$HOME/.$name/bin/$name" "$HOME/.local/bin/$name" "$HOME/.bun/bin/$name" "$HOME/.npm-global/bin/$name" /usr/local/bin/"$name" "$HOME"/.nvm/versions/node/*/bin/"$name"; do
  case "$p" in /*) if [ -f "$p" ] && [ -x "$p" ]; then printf '%s\0' "$p"; fi;; esac
done
"#,"agent-browser-discover",name]).kill_on_drop(true)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        match tokio::time::timeout(Duration::from_secs(15), limited_output(cmd, 65536)).await {
            Ok(Some((Some(0), paths))) => Some(paths),
            _ => None,
        }
    };
    let paths = match search().await {
        Some(paths) => paths,
        None => {
            // Retry only this read-only probe after a transient WSL startup failure.
            tokio::time::sleep(Duration::from_millis(250)).await;
            search().await.ok_or_else(|| {
                failure("Cannot search the selected WSL distribution. Check its name and user.")
            })?
        }
    };
    let mut out = Vec::new();
    for path in paths
        .split_terminator('\0')
        .filter(|p| p.starts_with('/') && !p.chars().any(char::is_control))
        .take(64)
    {
        let path = PathBuf::from(path);
        if !out.contains(&path) {
            out.push(path);
        }
    }
    Ok(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_candidates_are_named_deduplicated_and_never_executed() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("경로");
        std::fs::create_dir_all(&dir).unwrap();
        for item in ["pi.cmd", "pi.exe", "other.bat", "pi.ps1", "opencode.exe"] {
            std::fs::write(dir.join(item), b"not a program").unwrap();
        }
        let found = windows("pi", [dir.clone(), dir.clone(), PathBuf::from("relative")]);
        assert_eq!(found, vec![dir.join("pi.exe"), dir.join("pi.cmd")]);
    }
    #[tokio::test]
    async fn discovery_only_accepts_a_chosen_local_harness_and_distribution() {
        for query in [
            json!({"kind":"external","harness":"opencode"}),
            json!({"kind":"windows","harness":"other"}),
            json!({"kind":"wsl","harness":"pi"}),
            json!({"kind":"wsl","harness":"pi","distribution":"--help"}),
            json!({"kind":"wsl","harness":"omp","distribution":"Ubuntu","user":"user\nother"}),
            json!({"kind":"windows","harness":"omp","command":"custom"}),
        ] {
            assert!(discover(&query).await.is_err());
        }
        assert!(
            discover(&json!({"kind":"windows","harness":"omp"}))
                .await
                .unwrap()["executables"]
                .is_array()
        );
    }
}
