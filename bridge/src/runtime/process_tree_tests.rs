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
