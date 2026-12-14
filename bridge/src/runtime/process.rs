use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(unix)]
use std::process::{Command, Stdio};

#[derive(Clone, Serialize, Deserialize)]
pub struct Identity {
    pub pid: u32,
    pub created: u64,
    pub image: String,
}

#[cfg(windows)]
unsafe fn identity_from_handle(
    handle: windows_sys::Win32::Foundation::HANDLE,
    pid: u32,
) -> Option<Identity> {
    use windows_sys::Win32::{Foundation::FILETIME, System::Threading::*};
    unsafe {
        let mut created: FILETIME = std::mem::zeroed();
        let mut exit = created;
        let mut kernel = created;
        let mut user = created;
        let mut image = vec![0u16; 32768];
        let mut len = image.len() as u32;
        let mut code = 0;
        let okay = GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) != 0
            && QueryFullProcessImageNameW(handle, 0, image.as_mut_ptr(), &mut len) != 0
            && GetExitCodeProcess(handle, &mut code) != 0
            && code == 259;
        okay.then(|| Identity {
            pid,
            created: ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64,
            image: String::from_utf16_lossy(&image[..len as usize]),
        })
    }
}

#[cfg(windows)]
pub fn identity(pid: u32) -> Option<Identity> {
    use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::*};
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let result = identity_from_handle(handle, pid);
        CloseHandle(handle);
        result
    }
}

#[cfg(unix)]
pub fn identity(pid: u32) -> Option<Identity> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let tail: Vec<_> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    if tail.first() == Some(&"Z") {
        return None;
    }
    Some(Identity {
        pid,
        created: tail.get(19)?.parse().ok()?,
        image: std::fs::read_link(format!("/proc/{pid}/exe"))
            .ok()?
            .to_string_lossy()
            .into_owned(),
    })
}

pub fn matches(owner: &Identity) -> bool {
    identity(owner.pid).is_some_and(|now| now.created == owner.created && now.image == owner.image)
}

/// Unlike a failed ownership lookup, this is positive evidence that the original
/// launcher exited. Access-denied and other inspection failures remain unknown.
#[cfg(windows)]
pub fn exited(owner: &Identity) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, FILETIME, GetLastError},
        System::Threading::*,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, owner.pid);
        if handle.is_null() {
            return GetLastError() == ERROR_INVALID_PARAMETER;
        }
        let mut code = 0;
        let mut created: FILETIME = std::mem::zeroed();
        let mut exit = created;
        let mut kernel = created;
        let mut user = created;
        let known = GetExitCodeProcess(handle, &mut code) != 0
            && GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) != 0;
        CloseHandle(handle);
        known
            && (code != 259
                || owner.created
                    != ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64)
    }
}
#[cfg(unix)]
pub fn exited(owner: &Identity) -> bool {
    match std::fs::read_to_string(format!("/proc/{}/stat", owner.pid)) {
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        Ok(stat) => stat.rsplit_once(')').is_some_and(|(_, rest)| {
            let fields: Vec<_> = rest.split_whitespace().collect();
            fields.first() == Some(&"Z")
                || fields
                    .get(19)
                    .and_then(|ticks| ticks.parse::<u64>().ok())
                    .is_some_and(|ticks| ticks != owner.created)
        }),
    }
}

#[cfg(unix)]
fn capture_spawn_identity(
    pid: u32,
    parent_image: &str,
    executable_is_parent: bool,
    mut inspect: impl FnMut(u32) -> Option<Identity>,
    mut pause: impl FnMut(),
) -> std::io::Result<Identity> {
    let mut created = None;
    for attempt in 0..200 {
        let current = inspect(pid).ok_or_else(|| {
            std::io::Error::other("Started process exited before ownership could be recorded")
        })?;
        let birth = *created.get_or_insert(current.created);
        if current.pid != pid || current.created != birth {
            return Err(std::io::Error::other(
                "Started process identity changed before exec completed",
            ));
        }
        // A /proc snapshot immediately after spawn can still expose the fork's
        // inherited parent image. Never persist that transient identity. An
        // intentional self-exec has the same image before and after exec.
        if executable_is_parent || current.image != parent_image {
            return Ok(current);
        }
        if attempt < 199 {
            pause();
        }
    }
    Err(std::io::Error::other(
        "Started process did not publish its post-exec identity",
    ))
}

#[cfg(windows)]
pub fn terminate(owner: &Identity) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::Threading::*,
    };
    unsafe {
        let handle = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
            0,
            owner.pid,
        );
        if handle.is_null() {
            return false;
        }
        let mut created: FILETIME = std::mem::zeroed();
        let mut exit = created;
        let mut kernel = created;
        let mut user = created;
        let mut image = vec![0u16; 32768];
        let mut len = image.len() as u32;
        let okay = GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) != 0
            && QueryFullProcessImageNameW(handle, 0, image.as_mut_ptr(), &mut len) != 0
            && owner.created
                == ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64
            && owner.image == String::from_utf16_lossy(&image[..len as usize]);
        let stopped = okay && TerminateProcess(handle, 0) != 0;
        CloseHandle(handle);
        stopped
    }
}
#[cfg(unix)]
pub fn terminate(owner: &Identity) -> bool {
    matches(owner)
        && Command::new("/bin/kill")
            .args(["-TERM", &owner.pid.to_string()])
            .status()
            .is_ok_and(|status| status.success())
}

pub fn spawn(
    executable: &str,
    args: &[String],
    directory: Option<&str>,
    env: &BTreeMap<String, String>,
) -> std::io::Result<Identity> {
    #[cfg(windows)]
    {
        spawn_windows(executable, args, directory, env)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let parent = identity(std::process::id())
            .ok_or_else(|| std::io::Error::other("Cannot inspect the parent process identity"))?;
        let executable_is_parent = std::fs::canonicalize(executable)
            .ok()
            .is_some_and(|path| path.to_string_lossy() == parent.image);
        let mut command = Command::new(executable);
        command
            .args(args)
            .envs(env)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        if let Some(directory) = directory {
            command.current_dir(directory);
        }
        let mut child = command.spawn()?;
        let mut birth = None;
        let result = capture_spawn_identity(
            child.id(),
            &parent.image,
            executable_is_parent,
            |pid| {
                let current = identity(pid);
                if birth.is_none() {
                    birth = current.clone();
                }
                current
            },
            || std::thread::sleep(std::time::Duration::from_millis(5)),
        );
        if result.is_err() {
            // Only our original child can be cleaned up. terminate() re-checks
            // the current PID, birth time, and image immediately before acting.
            if let (Some(birth), Some(current)) = (birth, identity(child.id()))
                && birth.created == current.created
            {
                terminate(&current);
            }
            let _ = child.try_wait();
        }
        result
    }
}

#[cfg(windows)]
fn spawn_windows(
    executable: &str,
    args: &[String],
    directory: Option<&str>,
    env: &BTreeMap<String, String>,
) -> std::io::Result<Identity> {
    use std::{io, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::*};
    if !std::path::Path::new(executable).is_absolute()
        || executable.contains(['\0', '"'])
        || args.iter().any(|arg| arg.contains('\0'))
        || directory.is_some_and(|path| path.contains('\0'))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid runtime executable, argument, or directory",
        ));
    }
    let mut application: Vec<u16> = executable.encode_utf16().chain([0]).collect();
    let mut command = windows_quote(executable);
    let raw_cmd_tail = executable.to_ascii_lowercase().ends_with("\\cmd.exe")
        && args.len() == 4
        && args[2] == "/c";
    for (index, arg) in args.iter().enumerate() {
        command.push(' ');
        command.push_str(&if raw_cmd_tail && index == 3 {
            arg.clone()
        } else {
            windows_quote(arg)
        });
    }
    let command: Vec<u16> = command.encode_utf16().chain([0]).collect();
    let directory: Option<Vec<u16>> =
        directory.map(|path| path.encode_utf16().chain([0]).collect());
    // Environment keys are case-insensitive on Windows. Preserve inherited Unicode
    // values, then apply validated profile values and managed credentials exactly.
    let mut merged = BTreeMap::new();
    for (key, value) in std::env::vars_os() {
        merged.insert(key.to_string_lossy().to_ascii_uppercase(), (key, value));
    }
    for (key, value) in env {
        merged.insert(
            key.to_ascii_uppercase(),
            (
                std::ffi::OsString::from(key),
                std::ffi::OsString::from(value),
            ),
        );
    }
    let mut block = Vec::<u16>::new();
    for (key, value) in merged.values() {
        block.extend(key.encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    // DETACHED_PROCESS makes Windows ignore CREATE_NO_WINDOW. Its console-less
    // descendants may then allocate visible consoles (including WSL launchers).
    let flags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
    for extra in [CREATE_BREAKAWAY_FROM_JOB, 0] {
        let mut line = command.clone();
        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut process = PROCESS_INFORMATION::default();
        // No inherited handles: in particular, keep caller/WSL/Node pipe handles out
        // of detached runtimes so short-lived CLI start/attach can actually exit.
        let created = unsafe {
            CreateProcessW(
                application.as_mut_ptr(),
                line.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                0,
                flags | extra,
                block.as_ptr().cast(),
                directory.as_ref().map_or(ptr::null(), |path| path.as_ptr()),
                &startup,
                &mut process,
            )
        };
        if created != 0 {
            let owner = unsafe { identity_from_handle(process.hProcess, process.dwProcessId) };
            unsafe {
                if owner.is_none() {
                    let mut code = 0;
                    if GetExitCodeProcess(process.hProcess, &mut code) != 0 && code == 259 {
                        let _ = TerminateProcess(process.hProcess, 1);
                    }
                }
                CloseHandle(process.hThread);
                CloseHandle(process.hProcess);
            }
            return owner.ok_or_else(|| {
                io::Error::other("Started runtime exited before ownership could be recorded")
            });
        }
        if extra == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    unreachable!()
}

#[cfg(any(windows, test))]
fn windows_quote(value: &str) -> String {
    if !value.is_empty() && !value.contains([' ', '\t', '\n', '\r', '"']) {
        return value.into();
    }
    let mut result = String::from("\"");
    let mut slashes = 0;
    for character in value.chars() {
        if character == '\\' {
            slashes += 1;
            continue;
        }
        if character == '"' {
            result.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
        } else {
            result.extend(std::iter::repeat_n('\\', slashes));
        }
        slashes = 0;
        result.push(character);
    }
    result.extend(std::iter::repeat_n('\\', slashes * 2));
    result.push('"');
    result
}

/// Owning PIDs of every listener row on `port`. Several rows can share a port (another
/// address, a reused socket), so the caller decides which owner belongs to its runtime.
#[cfg(any(windows, test))]
fn owners_of_port(rows: impl Iterator<Item = (u32, u32)>, port: u16) -> Vec<u32> {
    let mut owners = Vec::new();
    // dwLocalPort keeps the port in network byte order in its low 16 bits.
    for (local_port, pid) in rows {
        if u16::from_be(local_port as u16) == port && !owners.contains(&pid) {
            owners.push(pid);
        }
    }
    owners
}
/// Parses raw bytes of Windows `MIB_TCPTABLE_OWNER_PID` without creating an over-sized `&MIB_TCPTABLE_OWNER_PID`
/// reference when there are 0 entries (`len == 4`), and verifies row count against the buffer size.
#[cfg(any(windows, test))]
fn parse_tcp_table_rows(
    bytes: &[u8],
    table_offset: usize,
    row_size: usize,
    local_port_offset: usize,
    owning_pid_offset: usize,
) -> Vec<(u32, u32)> {
    if bytes.len() < 4
        || row_size == 0
        || local_port_offset + 4 > row_size
        || owning_pid_offset + 4 > row_size
    {
        return Vec::new();
    }
    let count = u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let available = bytes.len().saturating_sub(table_offset) / row_size;
    let n = count.min(available);
    let mut rows = Vec::with_capacity(n);
    for idx in 0..n {
        let base = table_offset + idx * row_size;
        let port = u32::from_ne_bytes(
            bytes[base + local_port_offset..base + local_port_offset + 4]
                .try_into()
                .unwrap(),
        );
        let pid = u32::from_ne_bytes(
            bytes[base + owning_pid_offset..base + owning_pid_offset + 4]
                .try_into()
                .unwrap(),
        );
        rows.push((port, pid));
    }
    rows
}

#[cfg(windows)]
pub fn listeners(port: u16) -> Vec<Identity> {
    use windows_sys::Win32::{
        Foundation::ERROR_INSUFFICIENT_BUFFER, NetworkManagement::IpHelper::*,
        Networking::WinSock::AF_INET,
    };
    unsafe {
        // The table can grow between the size query and the read: retry a few times with headroom.
        for _ in 0..4 {
            let mut len = 0u32;
            GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut len,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
            let alloc_bytes = (len as usize).saturating_add(256);
            let mut buffer = vec![0u64; alloc_bytes.div_ceil(8)];
            len = (buffer.len() * 8) as u32;
            match GetExtendedTcpTable(
                buffer.as_mut_ptr().cast(),
                &mut len,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            ) {
                0 => {
                    let valid_bytes = (len as usize).min(buffer.len() * 8);
                    let raw = std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), valid_bytes);
                    let rows = parse_tcp_table_rows(
                        raw,
                        std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table),
                        std::mem::size_of::<MIB_TCPROW_OWNER_PID>(),
                        std::mem::offset_of!(MIB_TCPROW_OWNER_PID, dwLocalPort),
                        std::mem::offset_of!(MIB_TCPROW_OWNER_PID, dwOwningPid),
                    );
                    return owners_of_port(rows.into_iter(), port)
                        .into_iter()
                        .filter_map(identity)
                        .collect();
                }
                ERROR_INSUFFICIENT_BUFFER => continue,
                _ => return Vec::new(),
            }
        }
        Vec::new()
    }
}
/// (process id, parent process id) of every live process.
#[cfg(windows)]
fn snapshot() -> Option<Vec<(u32, u32)>> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::*,
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut links = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            links.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        Some(links)
    }
}

/// Verifies `child` is a descendant of `parent` by checking creation times at every intermediate hop,
/// preventing false attribution through a recycled intermediate PID.
#[cfg(any(windows, test))]
fn descendant_in(
    child: &Identity,
    parent: &Identity,
    links: &[(u32, u32)],
    inspect: impl Fn(u32) -> Option<Identity>,
) -> bool {
    if child.created < parent.created {
        return false;
    }
    if child.pid == parent.pid {
        return child.created == parent.created && child.image == parent.image;
    }
    let parents: BTreeMap<u32, u32> = links.iter().copied().collect();
    let mut seen = std::collections::BTreeSet::from([child.pid]);
    let mut cur_pid = child.pid;
    let mut cur_created = child.created;
    for _ in 0..64 {
        let Some(&next) = parents.get(&cur_pid) else {
            return false;
        };
        if next == parent.pid {
            return cur_created >= parent.created;
        }
        if next == cur_pid || !seen.insert(next) {
            return false;
        }
        let Some(ancestor) = inspect(next) else {
            return false;
        };
        if ancestor.pid != next
            || ancestor.created > cur_created
            || ancestor.created < parent.created
        {
            return false;
        }
        cur_pid = next;
        cur_created = ancestor.created;
    }
    false
}

#[cfg(windows)]
pub fn descendant(child: &Identity, parent: &Identity) -> bool {
    if !matches(parent) || child.created < parent.created {
        return false;
    }
    if child.pid == parent.pid {
        return child.created == parent.created && child.image == parent.image;
    }
    let Some(links) = snapshot() else {
        return false;
    };
    descendant_in(child, parent, &links, identity)
}

/// Live processes started, directly or indirectly, by `root`: parents before their children.
/// A parent id alone proves nothing, because the id of an exited parent is reused: a process
/// created before the process its parent id now names is not that process's child, and it is
/// skipped together with everything below it. `spare` prunes a process and its own tree.
#[cfg(any(windows, test))]
fn descendants_in(
    root: &Identity,
    links: &[(u32, u32)],
    inspect: impl Fn(u32) -> Option<Identity>,
    spare: impl Fn(&Identity) -> bool,
) -> Vec<Identity> {
    let mut found = Vec::<Identity>::new();
    let mut seen = std::collections::BTreeSet::from([root.pid]);
    let mut parents = std::collections::VecDeque::from([(root.pid, root.created)]);
    while let Some((parent, parent_created)) = parents.pop_front() {
        for (pid, _) in links
            .iter()
            .filter(|(pid, parent_pid)| *parent_pid == parent && *pid != parent)
        {
            if !seen.insert(*pid) {
                continue;
            }
            let Some(process) = inspect(*pid) else {
                continue;
            };
            if process.pid != *pid || process.created < parent_created || spare(&process) {
                continue;
            }
            parents.push_back((process.pid, process.created));
            found.push(process);
        }
    }
    found
}
#[cfg(any(windows, test))]
fn same_program(image: &str, other: &str) -> bool {
    let name = |path: &str| {
        path.rsplit(['\\', '/'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    !name(image).is_empty() && name(image) == name(other)
}

/// Stops `owner` and the processes it started. A `.cmd` launcher is only cmd.exe: the server
/// it runs, and that server's children, would otherwise outlive Stop whenever the listener
/// was never recorded. Every process is terminated through `terminate`, which re-reads its
/// creation time and image at that moment. Programs named like one of `spare` (the Bridge:
/// a resident serve started by an MCP proxy lives inside this tree) are left running.
pub fn terminate_tree(owner: &Identity, spare: &[String]) -> bool {
    #[cfg(windows)]
    {
        let mut stopped = false;
        // Descendants first: once the launcher is gone its tree can no longer be attributed.
        for _ in 0..3 {
            if !matches(owner) {
                break;
            }
            let Some(links) = snapshot() else {
                break;
            };
            let found = descendants_in(owner, &links, identity, |process| {
                process.pid == std::process::id()
                    || spare.iter().any(|kept| same_program(&process.image, kept))
            });
            if found.is_empty() {
                break;
            }
            for process in &found {
                stopped |= terminate(process);
            }
        }
        terminate(owner) || stopped
    }
    #[cfg(unix)]
    {
        let _ = spare;
        terminate(owner)
    }
}

pub fn wsl_executable() -> String {
    #[cfg(windows)]
    {
        format!(
            "{}\\System32\\wsl.exe",
            std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
        )
    }
    #[cfg(not(windows))]
    {
        "/mnt/c/Windows/System32/wsl.exe".into()
    }
}

pub fn windows_to_wsl(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    (bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/'))
    .then(|| {
        format!(
            "/mnt/{}/{}",
            (bytes[0] as char).to_ascii_lowercase(),
            path[2..].trim_start_matches(['\\', '/']).replace('\\', "/")
        )
    })
}

#[cfg(test)]
mod tree_tests {
    use super::{Identity, descendants_in, same_program};
    fn process(pid: u32, created: u64, image: &str) -> Identity {
        Identity {
            pid,
            created,
            image: image.into(),
        }
    }

    #[test]
    fn only_verified_descendants_of_the_launcher_are_collected() {
        let root = process(10, 100, r"C:\Windows\System32\cmd.exe");
        let live = [
            process(11, 110, r"C:\node\node.exe"),
            process(12, 120, r"C:\node\node.exe"),
            // Parent id 10 belonged to an earlier process: created before the launcher.
            process(13, 50, r"C:\other\old.exe"),
            process(14, 130, r"C:\other\child-of-old.exe"),
            // The resident Bridge started by an MCP proxy, and what it started.
            process(15, 125, r"C:\App\browser-bridge.exe"),
            process(16, 140, r"C:\opencode\other-runtime.exe"),
            // Created before the process its parent id now names (12 was reused).
            process(18, 115, r"C:\other\reused-parent.exe"),
            process(20, 200, r"C:\unrelated\app.exe"),
        ];
        let links = [
            (10, 4),
            (11, 10),
            (12, 11),
            (13, 10),
            (14, 13),
            (15, 11),
            (16, 15),
            (17, 12),
            (18, 12),
            (20, 99),
            (0, 0),
            (4, 0),
        ];
        let inspect = |pid: u32| live.iter().find(|process| process.pid == pid).cloned();
        let spare = |process: &Identity| same_program(&process.image, r"c:\app\Browser-Bridge.exe");
        let found: Vec<u32> = descendants_in(&root, &links, inspect, spare)
            .iter()
            .map(|process| process.pid)
            .collect();
        assert_eq!(
            found,
            vec![11, 12],
            "parents first; reused ids, the Bridge, its tree, and exited processes are left alone"
        );
    }

    #[test]
    fn windows_to_wsl_rejects_drive_relative_paths() {
        assert_eq!(
            super::windows_to_wsl(r"C:\Work\App"),
            Some("/mnt/c/Work/App".into())
        );
        assert_eq!(
            super::windows_to_wsl("C:/Work/App"),
            Some("/mnt/c/Work/App".into())
        );
        assert_eq!(
            super::windows_to_wsl("C:foo"),
            None,
            "drive-relative path must not map to /mnt/c/foo"
        );
        assert_eq!(super::windows_to_wsl("C:"), None);
    }

    #[test]
    fn tcp_table_parsing_handles_empty_and_truncated_buffers_without_oob() {
        // 0 listeners (4-byte buffer): must not panic or read out of bounds.
        assert!(super::parse_tcp_table_rows(&0u32.to_ne_bytes(), 4, 24, 8, 20).is_empty());
        // Claims 5 rows but buffer only holds 1 row (4 + 24 = 28 bytes).
        let mut buf = Vec::new();
        buf.extend_from_slice(&5u32.to_ne_bytes());
        buf.extend_from_slice(&0u32.to_ne_bytes()); // state
        buf.extend_from_slice(&0u32.to_ne_bytes()); // local addr
        buf.extend_from_slice(&(u32::from(4317u16.to_be())).to_ne_bytes()); // local port
        buf.extend_from_slice(&0u32.to_ne_bytes()); // remote addr
        buf.extend_from_slice(&0u32.to_ne_bytes()); // remote port
        buf.extend_from_slice(&999u32.to_ne_bytes()); // owning pid
        let rows = super::parse_tcp_table_rows(&buf, 4, 24, 8, 20);
        assert_eq!(rows.len(), 1);
        assert_eq!(super::owners_of_port(rows.into_iter(), 4317), vec![999]);
    }

    #[test]
    fn descendant_in_rejects_reused_intermediate_ancestor_pid() {
        let root = process(10, 100, r"C:\cmd.exe");
        let mid_ok = process(11, 110, r"C:\node.exe");
        let mid_reused = process(11, 130, r"C:\other.exe"); // created AFTER child
        let child = process(12, 120, r"C:\opencode.exe");
        let links = [(11, 10), (12, 11)];
        assert!(super::descendant_in(&child, &root, &links, |pid| (pid
            == 11)
            .then(|| mid_ok.clone())));
        assert!(!super::descendant_in(&child, &root, &links, |pid| (pid
            == 11)
            .then(|| mid_reused.clone())));
    }

    #[test]
    fn a_launcher_without_children_or_with_a_parent_cycle_terminates_the_search() {
        let root = process(10, 100, "launcher");
        assert!(
            descendants_in(
                &root,
                &[(10, 10), (11, 12), (12, 11)],
                |pid| Some(process(pid, 200, "x")),
                |_| false
            )
            .is_empty()
        );
    }

    #[test]
    fn programs_are_compared_by_file_name_without_case() {
        assert!(same_program(
            r"C:\A\Browser-Bridge.EXE",
            r"D:\b\browser-bridge.exe"
        ));
        assert!(!same_program(r"C:\A\node.exe", r"C:\A\browser-bridge.exe"));
        assert!(!same_program("", ""));
    }
}

#[cfg(test)]
mod listener_tests {
    #[test]
    fn every_owner_of_a_port_is_reported_once() {
        let row = |port: u16, pid: u32| (u32::from(port.to_be()), pid);
        let rows = [
            row(4096, 700),
            row(4097, 701),
            row(4096, 702),
            row(4096, 700),
        ];
        assert_eq!(
            super::owners_of_port(rows.into_iter(), 4096),
            vec![700, 702]
        );
        assert!(super::owners_of_port(rows.into_iter(), 5000).is_empty());
    }
}

#[cfg(test)]
mod quoting_tests {
    use super::windows_quote;
    #[test]
    fn structured_windows_arguments_preserve_unicode_quotes_and_trailing_backslashes() {
        assert_eq!(windows_quote("plain"), "plain");
        assert_eq!(windows_quote(""), "\"\"");
        assert_eq!(windows_quote("한글 space\\"), "\"한글 space\\\\\"");
        assert_eq!(windows_quote("a\"b"), "\"a\\\"b\"");
        assert_eq!(windows_quote("a\\\" b"), "\"a\\\\\\\" b\"");
    }
}

#[cfg(all(test, windows))]
mod hidden_console_tests {
    use super::*;
    const HELPER: &str = "runtime::process::hidden_console_tests::console_child_fixture";

    #[test]
    #[ignore = "subprocess fixture for background_launch_keeps_descendant_console_hidden"]
    fn console_child_fixture() {
        let Ok(report) = std::env::var("AGENT_BROWSER_CONSOLE_REPORT") else {
            return;
        };
        if std::env::var_os("AGENT_BROWSER_CONSOLE_LEAF").is_some() {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetConsoleWindow() -> *mut std::ffi::c_void;
            }
            #[link(name = "user32")]
            unsafe extern "system" {
                fn IsWindowVisible(window: *mut std::ffi::c_void) -> i32;
            }
            let visible = unsafe { IsWindowVisible(GetConsoleWindow()) != 0 };
            std::fs::write(report, if visible { "visible" } else { "hidden" }).unwrap();
        } else {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", HELPER])
                .env("AGENT_BROWSER_CONSOLE_LEAF", "1")
                .status()
                .unwrap();
            assert!(status.success());
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }

    #[test]
    fn background_launch_keeps_descendant_console_hidden() {
        let temp = tempfile::tempdir().unwrap();
        let report = temp.path().join("console.txt");
        let owner = spawn(
            std::env::current_exe().unwrap().to_str().unwrap(),
            &["--ignored".into(), "--exact".into(), HELPER.into()],
            None,
            &BTreeMap::from([(
                "AGENT_BROWSER_CONSOLE_REPORT".into(),
                report.to_string_lossy().into_owned(),
            )]),
        )
        .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !report.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let observed = std::fs::read_to_string(report);
        terminate(&owner);
        assert_eq!(
            observed.unwrap(),
            "hidden",
            "Background launcher descendants must not open a console window"
        );
    }

    #[test]
    #[ignore = "Requires local WSL Ubuntu and Windows interop; launches only this synthetic helper"]
    fn wsl_background_launch_keeps_interop_console_hidden() {
        let temp = tempfile::tempdir().unwrap();
        let report = temp.path().join("wsl-console.txt");
        let helper = windows_to_wsl(std::env::current_exe().unwrap().to_str().unwrap()).unwrap();
        let env = BTreeMap::from([
            (
                "AGENT_BROWSER_CONSOLE_REPORT".into(),
                report.to_string_lossy().into_owned(),
            ),
            ("WSLENV".into(), "AGENT_BROWSER_CONSOLE_REPORT".into()),
        ]);
        let args = [
            "--distribution",
            "Ubuntu",
            "--exec",
            &helper,
            "--ignored",
            "--exact",
            HELPER,
        ]
        .map(str::to_owned);
        let owner = spawn(&wsl_executable(), &args, None, &env).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        while !report.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let observed = std::fs::read_to_string(report);
        terminate(&owner);
        assert_eq!(
            observed.unwrap(),
            "hidden",
            "WSL interop descendants must keep their console hidden"
        );
    }
}

#[cfg(all(test, unix))]
mod spawn_identity_tests {
    use super::{Identity, capture_spawn_identity};

    fn snapshot(created: u64, image: &str) -> Identity {
        Identity {
            pid: 42,
            created,
            image: image.into(),
        }
    }

    #[test]
    fn waits_for_child_exec_instead_of_recording_the_inherited_parent_image() {
        let mut samples = [
            Some(snapshot(100, "/test-parent")),
            Some(snapshot(100, "/test-parent")),
            Some(snapshot(100, "/node")),
        ]
        .into_iter();
        let mut pauses = 0;
        let result = capture_spawn_identity(
            42,
            "/test-parent",
            false,
            |_| samples.next().flatten(),
            || pauses += 1,
        )
        .unwrap();
        assert_eq!(result.image, "/node");
        assert_eq!(result.created, 100);
        assert_eq!(pauses, 2);
    }

    #[test]
    fn changed_start_identity_is_never_adopted_during_exec_wait() {
        let mut samples = [
            Some(snapshot(100, "/test-parent")),
            Some(snapshot(101, "/node")),
        ]
        .into_iter();
        assert!(
            capture_spawn_identity(
                42,
                "/test-parent",
                false,
                |_| samples.next().flatten(),
                || {}
            )
            .is_err()
        );
    }

    #[test]
    fn intentionally_launching_the_same_executable_keeps_its_stable_identity() {
        let result = capture_spawn_identity(
            42,
            "/test-parent",
            true,
            |_| Some(snapshot(100, "/test-parent")),
            || panic!("same executable needs no image transition"),
        )
        .unwrap();
        assert_eq!(result.image, "/test-parent");
    }

    #[test]
    fn an_exited_child_is_not_replaced_by_a_later_snapshot() {
        let mut samples = [
            Some(snapshot(100, "/test-parent")),
            None,
            Some(snapshot(101, "/node")),
        ]
        .into_iter();
        assert!(
            capture_spawn_identity(
                42,
                "/test-parent",
                false,
                |_| samples.next().flatten(),
                || {}
            )
            .is_err()
        );
    }

    #[test]
    fn a_parent_image_that_never_transitions_fails_with_bounded_probes() {
        let mut probes = 0;
        let result = capture_spawn_identity(
            42,
            "/test-parent",
            false,
            |_| {
                probes += 1;
                Some(snapshot(100, "/test-parent"))
            },
            || {},
        );
        assert!(result.is_err());
        assert_eq!(probes, 200);
    }
}
