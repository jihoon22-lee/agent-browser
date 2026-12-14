use super::*;
#[test]
fn automatic_ports_are_reserved_across_profiles_before_a_process_binds() {
    let home = tempfile::tempdir().unwrap();
    let one = Manager::new(home.path().into(), 4317);
    let two = Manager::new(home.path().into(), 4317);
    let first = one.reserve_port("first", None).unwrap();
    let second = two.reserve_port("second", None).unwrap();
    assert_ne!(first.port, second.port);
    assert_eq!(one.store.read().unwrap().reservations.len(), 2);
    drop(first);
    drop(second);
    assert!(one.store.read().unwrap().reservations.is_empty());
}
#[test]
fn wsl_relay_is_recognised_under_the_actual_windows_and_program_files_folders() {
    for image in [
        r"D:\Program Files\WSL\wslrelay.exe",
        r"d:\program files\wsl\WSLHOST.EXE",
        r"D:\Windows\System32\wslhost.exe",
        r"D:\Program Files\WindowsApps\MicrosoftCorporationII.WindowsSubsystemForLinux_2.7.12.0_x64__8wekyb3d8bbwe\wslrelay.exe",
    ] {
        assert!(
            wsl_relay_image(image, r"D:\Windows", r"D:\Program Files"),
            "{image}"
        );
    }
    assert!(wsl_relay_image(
        r"C:\Program Files\WSL\wslrelay.exe",
        r"C:\Windows\",
        r"C:\Program Files\"
    ));
    for image in [
        r"C:\Program Files\WSL\wslrelay.exe",
        r"D:\Users\fixture\wslrelay.exe",
        r"D:\Program Files\WSL\other.exe",
        r"D:\Program Files\WSLX\wslrelay.exe",
    ] {
        assert!(
            !wsl_relay_image(image, r"D:\Windows", r"D:\Program Files"),
            "{image}"
        );
    }
}
#[test]
fn overlay_reuse_requires_same_port_and_an_existing_original_bridge_executable() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 54321);
    let executable = std::env::current_exe()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let mut record = RuntimeRecord {
        profile_id: "fixture".into(),
        instance: "fixture".into(),
        base_url: "http://127.0.0.1:4096".into(),
        username: "opencode".into(),
        password: "private".into(),
        launcher: process::identity(std::process::id()).unwrap(),
        server: None,
        wsl_owner_file: None,
        version: None,
        api_version: None,
        api_guess: None,
        capabilities: None,
        bridge_port: Some(54321),
        bridge_executable: Some(executable),
        wsl_keeper: None,
        mcp_server: None,
    };
    assert!(manager.overlay_current(&record));
    record.bridge_port = Some(4317);
    assert!(!manager.overlay_current(&record));
    record.bridge_port = Some(54321);
    record.bridge_executable = Some(
        home.path()
            .join("removed-bridge.exe")
            .to_string_lossy()
            .into_owned(),
    );
    assert!(!manager.overlay_current(&record));
}
