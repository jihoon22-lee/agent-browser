//! Guarded binding of id-less browser tool calls to the open panel request (handoff §11).
//! A caller that names its OpenCode session (v2) is bound to that session's request. Without a
//! session it binds only when the caller is the current launch's MCP proxy for the request's
//! OpenCode directory and no other session of that directory is working.
use super::conn::ServerState;
use super::operation::BoundRequest;
use super::router::Caller;
use crate::MutexExt;

/// OpenCode starts one proxy per directory with that directory as its cwd. A WSL proxy is a
/// Windows process, so its cwd is a `\\wsl.localhost\<distro>\…` path, or the drive path of a
/// `/mnt/<drive>/…` directory; anything else never matches.
pub fn same_directory(cwd: &str, directory: &str, wsl: bool) -> bool {
    if directory.is_empty() || cwd.is_empty() {
        return false;
    }
    if wsl {
        let lower = cwd.to_ascii_lowercase();
        let linux = ["\\\\wsl.localhost\\", "\\\\wsl$\\"]
            .iter()
            .find_map(|prefix| {
                if !lower.starts_with(prefix) {
                    return None;
                }
                let rest = &cwd[prefix.len()..];
                if rest.is_empty() {
                    return None;
                }
                match rest.split_once('\\') {
                    Some((distro, path)) if !distro.is_empty() => {
                        Some(format!("/{}", path.replace('\\', "/")))
                    }
                    None => Some("/".to_string()),
                    _ => None,
                }
            });
        if let Some(path) = linux {
            fn norm(s: &str) -> &str {
                let t = s.trim_end_matches('/');
                if t.is_empty() { "/" } else { t }
            }
            return norm(&path) == norm(directory);
        }
        // A directory under /mnt/<drive> is a Windows folder: the proxy sees its drive path.
        return crate::runtime::windows_to_wsl(cwd)
            .is_some_and(|path| path.trim_end_matches('/') == directory.trim_end_matches('/'));
    }
    // OpenCode keys its instances by the directory string, and busy sessions are read with the
    // request's exact string; only the drive letter and separators may differ.
    let normal = |path: &str| {
        let mut path = path.replace('/', "\\").trim_end_matches('\\').to_string();
        if path.as_bytes().get(1) == Some(&b':') {
            path[..1].make_ascii_lowercase();
        }
        path
    };
    normal(cwd) == normal(directory)
}

/// The request's own session may be working (it is calling this tool) or between steps.
pub fn only_this_session_busy(busy: &[String], session: &str) -> bool {
    busy.iter().all(|id| id == session)
}

/// What an id-less call may be tied to.
pub enum Binding {
    Bound(BoundRequest),
    /// The caller named its session, and that session owns none of the open panel requests.
    Foreign,
    /// Nothing ties this call to a request; explicit ids still work.
    Unbound,
}

impl Binding {
    pub fn request(self) -> Option<BoundRequest> {
        match self {
            Binding::Bound(request) => Some(request),
            _ => None,
        }
    }
}

/// How far a sub-session may be from the conversation that started it.
const ANCESTOR_LIMIT: usize = 8;
const KNOWN_PARENTS: usize = 512;

/// Parents of runtime sessions already looked up, by (profile, session). A session's parent never changes.
#[derive(Default)]
pub struct SessionParents(
    std::sync::Mutex<std::collections::HashMap<(String, String), Option<String>>>,
);

impl SessionParents {
    /// The sessions above `session` on this profile's runtime, nearest first.
    pub async fn ancestors(
        &self,
        state: &ServerState,
        profile: &str,
        session: &str,
    ) -> Result<Vec<String>, crate::rpc::RpcError> {
        let mut chain: Vec<String> = Vec::new();
        let mut current = session.to_string();
        while chain.len() < ANCESTOR_LIMIT {
            let key = (profile.to_string(), current.clone());
            let known = self.0.lock_or_recover().get(&key).cloned();
            let parent = match known {
                Some(parent) => parent,
                None => {
                    let parent = state.runtime.session_parent(profile, &current).await?;
                    let mut cache = self.0.lock_or_recover();
                    if cache.len() >= KNOWN_PARENTS {
                        cache.clear();
                    }
                    cache.insert(key, parent.clone());
                    parent
                }
            };
            match parent {
                Some(parent)
                    if parent != session && !chain.contains(&parent) && session_id(&parent) =>
                {
                    chain.push(parent.clone());
                    current = parent;
                }
                _ => break,
            }
        }
        Ok(chain)
    }
}

/// A session id as OpenCode writes them; anything else is not used in a lookup.
pub fn session_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

pub async fn resolve(state: &ServerState, caller: &Caller) -> Option<BoundRequest> {
    find(state, caller).await.request()
}

pub async fn find(state: &ServerState, caller: &Caller) -> Binding {
    if let Some(launch) = caller
        .runtime_id
        .as_deref()
        .filter(|id| crate::runtime::agent::managed(id))
    {
        return state
            .runtime
            .agents
            .owner(launch)
            .filter(|owner| caller.session.as_ref() == Some(&owner.session))
            .and_then(|owner| {
                state
                    .ops
                    .request_binding(&owner.request)
                    .filter(|b| owner.owns(b))
            })
            .map_or(Binding::Foreign, Binding::Bound);
    }
    match caller.session.as_deref() {
        Some(session) => by_session(state, caller, session).await,
        None => by_directory(state, caller)
            .await
            .map_or(Binding::Unbound, Binding::Bound),
    }
}

/// OpenCode v2 names the calling session on every tool call. The call belongs to the panel
/// request of that session, or of the conversation that started it as a sub-session; a session
/// that owns no request is never tied to one by elimination.
async fn by_session(state: &ServerState, caller: &Caller, session: &str) -> Binding {
    // A proxy that names a runtime launch must be of the current one, for the request's profile.
    let profile = match caller.runtime_id.as_deref() {
        Some(runtime) => match state.runtime.runtime_of(runtime) {
            Ok(launched) => Some(launched.profile_id),
            Err(error) => {
                tracing::debug!(error = %error.message, "panel request not bound: unknown runtime launch");
                return Binding::Unbound;
            }
        },
        None => None,
    };
    let fits = |request: &BoundRequest| {
        profile
            .as_ref()
            .is_none_or(|profile| *profile == request.scope.profile)
    };
    if let Some(request) = state.ops.bound_request_for(Some(session)) {
        return if fits(&request) {
            Binding::Bound(request)
        } else {
            Binding::Foreign
        };
    }
    let open: Vec<BoundRequest> = state
        .ops
        .scoped_requests()
        .into_iter()
        .filter(fits)
        .collect();
    if open.is_empty() {
        return Binding::Unbound;
    }
    let mut profiles: Vec<&str> = open
        .iter()
        .map(|request| request.scope.profile.as_str())
        .collect();
    profiles.sort_unstable();
    profiles.dedup();
    let mut certain = true;
    for profile in profiles {
        match state
            .session_parents
            .ancestors(state, profile, session)
            .await
        {
            Ok(chain) => {
                let owner = chain.iter().find_map(|ancestor| {
                    open.iter().find(|request| {
                        request.scope.profile == profile && request.scope.session == *ancestor
                    })
                });
                // The request may have ended or changed while the runtime was asked.
                if let Some(owner) = owner {
                    return state
                        .ops
                        .request_binding(&owner.id)
                        .map_or(Binding::Unbound, Binding::Bound);
                }
            }
            Err(error) => {
                tracing::debug!(error = %error.message, "panel request not bound: the session's parents are unknown");
                certain = false;
            }
        }
    }
    if certain {
        Binding::Foreign
    } else {
        Binding::Unbound
    }
}

/// Without a session (OpenCode v1) the caller must be the current launch's proxy for the
/// request's directory, and no other session of that directory may be working.
async fn by_directory(state: &ServerState, caller: &Caller) -> Option<BoundRequest> {
    let (runtime, cwd) = (caller.runtime_id.as_deref()?, caller.cwd.as_deref()?);
    let request = state.ops.bound_request()?;
    let launched = match state.runtime.runtime_of(runtime) {
        Ok(launched) => launched,
        Err(error) => {
            tracing::debug!(error = %error.message, "panel request not bound: unknown runtime launch");
            return None;
        }
    };
    // The cheap checks first: a proxy for another profile or folder never costs an HTTP call.
    let (profile, directory) = (
        launched.profile_id == request.scope.profile,
        same_directory(cwd, &request.scope.directory, launched.wsl),
    );
    if !(profile && directory) {
        tracing::debug!(profile, directory, cwd, request_directory = %request.scope.directory, "panel request not bound");
        return None;
    }
    let busy = match state
        .runtime
        .busy_in(&launched, &request.scope.directory)
        .await
    {
        Ok(busy) => busy,
        Err(error) => {
            tracing::debug!(error = %error.message, "panel request not bound: runtime status unavailable");
            return None;
        }
    };
    let idle = only_this_session_busy(&busy, &request.scope.session);
    if !idle {
        tracing::debug!(
            busy = busy.len(),
            "panel request not bound: another session is working"
        );
    }
    // The request may have ended or gained an operation while status was read.
    let now = state.ops.bound_request()?;
    (idle && now.id == request.id).then_some(now)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directories_compare_like_their_platform() {
        assert!(
            same_directory(r"C:\Work\App\", r"c:\Work\App", false),
            "the drive letter and a trailing separator do not matter"
        );
        assert!(
            !same_directory(r"C:\Work\App", r"C:\work\app", false),
            "OpenCode keys instances by the exact string; a differently cased folder is another instance"
        );
        assert!(same_directory("C:/Work/App", r"C:\Work\App", false));
        assert!(!same_directory(r"C:\Work\App2", r"C:\Work\App", false));
        assert!(same_directory(
            r"\\wsl.localhost\Ubuntu\home\u\app",
            "/home/u/app",
            true
        ));
        assert!(same_directory(
            r"\\wsl$\Ubuntu\home\u\app\",
            "/home/u/app",
            true
        ));
        assert!(
            !same_directory(r"\\wsl.localhost\Ubuntu\home\u\App", "/home/u/app", true),
            "Linux paths keep case"
        );
        assert!(
            same_directory(r"C:\Users\U\Work", "/mnt/c/Users/U/Work", true),
            "a WSL directory on a Windows drive is the proxy's drive path"
        );
        assert!(
            same_directory(r"c:\Users\U\Work\", "/mnt/c/Users/U/Work/", true),
            "the drive letter and a trailing separator do not matter"
        );
        assert!(
            !same_directory(r"C:\users\u\work", "/mnt/c/Users/U/Work", true),
            "folder case is kept"
        );
        assert!(!same_directory(
            r"C:\Users\U\Work2",
            "/mnt/c/Users/U/Work",
            true
        ));
        assert!(
            !same_directory(r"C:\Windows\System32", "/home/u/app", true),
            "an unmapped WSL cwd never binds"
        );
        assert!(!same_directory("", "/home/u/app", true));
        assert!(
            same_directory(r"\\WSL.LOCALHOST\Ubuntu\home\u\app", "/home/u/app", true),
            "UNC host is case-insensitive"
        );
        assert!(
            same_directory(r"\\WSL$\Ubuntu\home\u\app\", "/home/u/app", true),
            "legacy WSL UNC host is case-insensitive"
        );
        assert!(
            same_directory(r"\\wsl.localhost\Ubuntu", "/", true),
            "WSL distribution root maps to /"
        );
    }
    #[test]
    fn only_the_request_session_may_be_busy() {
        assert!(only_this_session_busy(&["ses_a".into()], "ses_a"));
        assert!(
            only_this_session_busy(&[], "ses_a"),
            "the request may be between model steps"
        );
        assert!(!only_this_session_busy(
            &["ses_a".into(), "ses_cli".into()],
            "ses_a"
        ));
        assert!(!only_this_session_busy(&["ses_cli".into()], "ses_a"));
    }
}
