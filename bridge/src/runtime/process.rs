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
    use windows_sys::Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, FILETIME, GetLastError},
        System::Threading::*,
    };
    unsafe {
        let mut created: FILETIME = std::mem::zeroed();
        let mut exit = created;
        let mut kernel = created;
        let mut user = created;
        let mut code = 0;
        if GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) == 0
            || GetExitCodeProcess(handle, &mut code) == 0
            || code != 259
        {
            return None;
        }
        let mut stack_buf = [0u16; 512];
        let mut len = stack_buf.len() as u32;
        let image = if QueryFullProcessImageNameW(handle, 0, stack_buf.as_mut_ptr(), &mut len) != 0
        {
            String::from_utf16_lossy(&stack_buf[..len as usize])
        } else if GetLastError() == ERROR_INSUFFICIENT_BUFFER {
            let mut heap_buf = vec![0u16; 32768];
            let mut heap_len = heap_buf.len() as u32;
            if QueryFullProcessImageNameW(handle, 0, heap_buf.as_mut_ptr(), &mut heap_len) == 0 {
                return None;
            }
            String::from_utf16_lossy(&heap_buf[..heap_len as usize])
        } else {
            return None;
        };
        Some(Identity {
            pid,
            created: ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64,
            image,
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
    crate::blocking_io(|| spawn_and_identify(executable, args, directory, env))
}

fn spawn_and_identify(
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
        && args.len() >= 2
        && args[args.len() - 2].eq_ignore_ascii_case("/c");
    for (index, arg) in args.iter().enumerate() {
        command.push(' ');
        command.push_str(&if raw_cmd_tail && index + 1 == args.len() {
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
        let (Ok(port_bytes), Ok(pid_bytes)) = (
            bytes[base + local_port_offset..base + local_port_offset + 4].try_into(),
            bytes[base + owning_pid_offset..base + owning_pid_offset + 4].try_into(),
        ) else {
            continue;
        };
        let port = u32::from_ne_bytes(port_bytes);
        let pid = u32::from_ne_bytes(pid_bytes);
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

#[cfg(all(test, windows))]
#[path = "process_hidden_console_tests.rs"]
mod hidden_console_tests;
#[cfg(test)]
#[path = "process_listener_tests.rs"]
mod listener_tests;
#[cfg(test)]
#[path = "process_quoting_tests.rs"]
mod quoting_tests;
#[cfg(all(test, unix))]
#[path = "process_spawn_identity_tests.rs"]
mod spawn_identity_tests;
#[cfg(test)]
#[path = "process_tree_tests.rs"]
mod tree_tests;
