use super::*;
#[test]
fn profile_lock_explicitly_unlocks_even_while_a_child_descriptor_copy_exists() {
    let home = tempfile::tempdir().unwrap();
    let manager = Manager::new(home.path().into(), 4317);
    let held = manager.operation_lock("fixture").unwrap();
    let inherited = held.try_clone().unwrap();
    drop(held);
    assert!(
        manager.operation_lock("fixture").is_ok(),
        "Closing only the parent's fd must not leave the operation lock held by a forked child"
    );
    drop(inherited);
}
