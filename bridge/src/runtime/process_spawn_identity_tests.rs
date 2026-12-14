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
