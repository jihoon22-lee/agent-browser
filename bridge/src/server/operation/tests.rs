use super::*;
use crate::rpc::ErrorCode;

#[test]
fn a_published_operation_names_the_session_that_made_it() {
    let g = OperationGate::default();
    let op = g.attach(12, "browser").unwrap();
    assert!(
        serde_json::to_value(g.current().unwrap())
            .unwrap()
            .get("sessionId")
            .is_none(),
        "unknown until a caller names it"
    );
    g.note_caller(&op.id, Some("conn-1"), Some("ses_1"), Some("rid-1"));
    let published = serde_json::to_value(g.all()).unwrap();
    assert_eq!(
        published[0]["sessionId"], "ses_1",
        "the panel links a conversation to its operation by this"
    );
    assert!(
        published[0].get("runtime").is_none() && published[0].get("callerConnection").is_none()
    );
}

#[tokio::test]
async fn paused_calls_wait_then_continue_after_resume() {
    let g = std::sync::Arc::new(OperationGate::default());
    let op = g.attach(12, "browser").unwrap();
    assert!(g.pause(&op.id, "browser").unwrap().paused);
    let waiting = {
        let g = g.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            g.wait_until_resumed(&id, std::time::Duration::from_secs(5))
                .await
        })
    };
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(
        !waiting.is_finished(),
        "a call waits while the user holds the browser"
    );
    let resumed = g.resume(&op.id, "browser").unwrap();
    assert!(!resumed.paused && resumed.needs_observation);
    assert!(
        waiting.await.unwrap().is_err(),
        "the waiting call is told to look again, not run"
    );
}

#[tokio::test]
async fn paused_calls_time_out_with_a_handoff_message() {
    let g = OperationGate::default();
    let op = g.attach(12, "browser").unwrap();
    g.pause(&op.id, "browser").unwrap();
    let error = g
        .wait_until_resumed(&op.id, std::time::Duration::from_millis(50))
        .await
        .unwrap_err();
    assert_eq!(
        (error.code, error.retry),
        (ErrorCode::BrowserBusy, Retry::Safe)
    );
    assert_eq!(error.details["handoff"], true);
}

#[tokio::test]
async fn abort_releases_calls_waiting_on_a_handoff() {
    let g = std::sync::Arc::new(OperationGate::default());
    let op = g.attach(12, "browser").unwrap();
    g.pause(&op.id, "browser").unwrap();
    let waiting = {
        let g = g.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            g.wait_until_resumed(&id, std::time::Duration::from_secs(5))
                .await
        })
    };
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    g.abort(Some(&op.id));
    let error = tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
        .await
        .expect("abort wakes the waiter")
        .unwrap()
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::Cancelled);
}

#[tokio::test]
async fn a_call_that_waited_reports_the_hand_back_instead_of_running() {
    let g = std::sync::Arc::new(OperationGate::default());
    let op = g.attach(12, "browser").unwrap();
    g.pause(&op.id, "browser").unwrap();
    let waiting = {
        let g = g.clone();
        let id = op.id.clone();
        tokio::spawn(async move {
            g.wait_until_resumed(&id, std::time::Duration::from_secs(5))
                .await
        })
    };
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    g.resume(&op.id, "browser").unwrap();
    let error = waiting.await.unwrap().unwrap_err();
    assert_eq!(
        (error.code, error.retry),
        (ErrorCode::StaleElement, Retry::Safe)
    );
    assert!(error.message.contains("handed the browser back"));
    assert!(
        g.wait_until_resumed(&op.id, std::time::Duration::from_millis(10))
            .await
            .is_ok(),
        "an unheld operation runs at once"
    );
}

#[test]
fn only_the_owner_pauses_or_resumes() {
    let g = OperationGate::default();
    let op = g.attach(12, "browser").unwrap();
    assert!(g.pause(&op.id, "other").is_err());
    assert!(g.resume(&op.id, "browser").is_err(), "resume needs a pause");
}

#[test]
fn a_scoped_request_reports_its_scope_and_current_operation() {
    let g = OperationGate::default();
    let scope = RequestScope {
        profile: "p".into(),
        session: "ses_1".into(),
        directory: "/w".into(),
    };
    g.begin_scoped_request("req", "browser", Some(12), Some(scope.clone()))
        .unwrap();
    let bound = g.bound_request().unwrap();
    assert_eq!(
        (
            bound.id.as_str(),
            bound.tab,
            &bound.scope,
            bound.operation.as_deref()
        ),
        ("req", Some(12), &scope, None)
    );
    let op = g.attach_request(12, "browser", Some("req")).unwrap();
    assert_eq!(g.bound_request().unwrap().operation, Some(op.id));
    g.end_request("req", "browser").unwrap();
    assert!(
        g.bound_request().is_none(),
        "an ended request binds nothing"
    );
    g.begin_request("plain", "browser", Some(12)).unwrap();
    assert!(
        g.bound_request().is_none(),
        "an unscoped request binds nothing"
    );
}
#[test]
fn replace_tab_invalidates_captures_and_preserves_observation_requirements() {
    let gate = OperationGate::default();
    let op = gate.attach(10, "A").unwrap();
    assert!(gate.replace_tab_for_client("A", 10, 20));
    let replaced = gate.check_active(&op.id).unwrap();
    assert_eq!(replaced.current_tab, 20);
    assert!(replaced.target_epoch > op.target_epoch);
    assert!(!replaced.needs_observation, "a discarded tab can navigate");

    gate.add_and_switch_tab(&op.id, 30).unwrap();
    gate.remove_tab(30);
    let restored = gate.check_active(&op.id).unwrap();
    assert!(gate.replace_tab_for_client("A", 20, 21));
    assert!(gate.replace_tab_for_client("A", 21, 20));
    gate.observe_target(&restored);
    let current = gate.check_active(&op.id).unwrap();
    assert!(current.needs_observation && !current.handed_back);
    gate.observe_target(&current);
    assert!(!gate.check_active(&op.id).unwrap().needs_observation);

    gate.pause(&op.id, "A").unwrap();
    let returned = gate.resume(&op.id, "A").unwrap();
    assert!(gate.replace_tab_for_client("A", 20, 40));
    gate.observe_target(&returned);
    let current = gate.check_active(&op.id).unwrap();
    assert!(current.needs_observation && current.handed_back);
    gate.observe_target(&current);
    assert!(!gate.check_active(&op.id).unwrap().needs_observation);
}

#[test]
fn a_tab_chrome_gave_a_new_id_stays_with_its_operation_and_request() {
    let g = OperationGate::with_limit(2);
    g.begin_request("req", "A", Some(11)).unwrap();
    let op = g.attach_request(11, "A", Some("req")).unwrap();
    assert!(g.replace_tab_for_client("A", 11, 99));
    let now = g.current().unwrap();
    assert_eq!(
        (now.id.as_str(), now.tabs.clone(), now.current_tab),
        (op.id.as_str(), vec![99], 99)
    );
    assert_eq!(
        g.request_target(Some("req"), "A", None).unwrap(),
        Some(99),
        "the request's captured tab follows too"
    );
    assert!(
        !g.replace_tab_for_client("B", 99, 5),
        "another browser's tab ids are its own"
    );
    assert!(
        !g.replace_tab_for_client("A", 11, 7),
        "the old id is no longer held"
    );
    assert_eq!(g.current().unwrap().tabs, vec![99]);
}

#[test]
fn a_finished_request_id_is_explained_instead_of_reported_as_busy() {
    let g = OperationGate::default();
    g.begin_request("turn-a", "browser", Some(12)).unwrap();
    g.end_request("turn-a", "browser").unwrap();
    let error = g.attach_request(12, "browser", Some("turn-a")).unwrap_err();
    assert!(error.message.contains("already ended"), "{}", error.message);
    assert!(!error.message.contains("Wait"));
}

#[test]
fn standalone_new_respects_request_owner_without_requiring_a_default_tab() {
    let g = OperationGate::default();
    g.begin_request("new-request", "browser", None).unwrap();
    assert!(g.reserve_new("browser", None).is_err());
    assert!(g.reserve_new("other", Some("new-request")).is_err());
    let op = g.reserve_new("browser", Some("new-request")).unwrap();
    assert!(op.tabs.is_empty());
    g.add_and_switch_tab(&op.id, 42).unwrap();
    assert!(g.begin_request("next", "browser", Some(7)).is_err());
    g.end_request("new-request", "browser").unwrap();
    assert!(g.reserve_new("browser", Some("new-request")).is_err());
}

#[test]
fn request_target_is_captured_and_explicit_target_wins() {
    let g = OperationGate::default();
    g.begin_request("turn-a", "browser", Some(12)).unwrap();
    assert_eq!(
        g.request_target(Some("turn-a"), "browser", None).unwrap(),
        Some(12)
    );
    assert_eq!(
        g.request_target(Some("turn-a"), "browser", Some(99))
            .unwrap(),
        Some(99)
    );
    assert!(g.request_target(None, "browser", None).is_err());
    assert!(g.request_target(Some("turn-a"), "other", None).is_err());
    assert!(g.begin_request("turn-b", "browser", Some(22)).is_err());
}

#[test]
fn request_end_invalidates_its_operation_and_late_request_ids() {
    let g = OperationGate::default();
    g.begin_request("turn-a", "browser", Some(12)).unwrap();
    let op = g.attach_request(12, "browser", Some("turn-a")).unwrap();
    assert!(g.end_request("wrong", "browser").is_err());
    assert_eq!(g.check(&op.id).unwrap().current_tab, 12);
    g.end_request("turn-a", "browser").unwrap();
    assert!(g.check(&op.id).is_err());
    assert!(g.attach_request(12, "browser", Some("turn-a")).is_err());
    g.begin_request("turn-b", "browser", Some(22)).unwrap();
    assert_eq!(
        g.request_target(Some("turn-b"), "browser", None).unwrap(),
        Some(22)
    );
}

#[test]
fn ambiguous_default_never_falls_back_but_explicit_target_is_allowed() {
    let g = OperationGate::default();
    g.begin_request("turn-a", "browser", None).unwrap();
    assert!(g.request_target(Some("turn-a"), "browser", None).is_err());
    assert_eq!(
        g.request_target(Some("turn-a"), "browser", Some(7))
            .unwrap(),
        Some(7)
    );
}

#[test]
fn second_attach_while_active_is_busy() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    let err = g.attach(2, "cli").unwrap_err();
    assert_eq!(err.code, ErrorCode::BrowserBusy);
    assert_eq!(err.details["operationId"], op.id);
}

#[test]
fn abort_bumps_generation_and_cancels_further_calls() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    let aborted = g.abort(None).unwrap();
    assert!(aborted.generation > op.generation);
    assert_eq!(aborted.client_id, "cli");
    assert_eq!(g.check(&op.id).unwrap_err().code, ErrorCode::Cancelled);
    // after abort a new attach is allowed
    assert!(g.attach(1, "cli").is_ok());
}

#[test]
fn switch_outside_operation_tabs_is_rejected() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    assert_eq!(
        g.switch_tab(&op.id, 99).unwrap_err().code,
        ErrorCode::TabNotFound
    );
    g.add_tab(&op.id, 7).unwrap();
    g.switch_tab(&op.id, 7).unwrap();
    assert_eq!(g.check(&op.id).unwrap().current_tab, 7);
}

#[test]
fn nested_close_returns_to_recent_targets_without_adopting_other_browsers() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    gate.add_and_switch_tab(&op.id, 2).unwrap();
    gate.add_and_switch_tab(&op.id, 3).unwrap();
    assert!(!gate.remove_tab_for_client("B", 3));
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 3);
    assert!(gate.remove_tab_for_client("A", 3));
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 2);
    assert!(!gate.remove_tab_for_client("A", 999));
    gate.remove_tab_for_operation(&op.id, 2);
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 1);
    gate.observe_target(&op);
    assert!(
        gate.check(&op.id).unwrap().needs_observation,
        "An old snapshot from before the popup cannot acknowledge return"
    );
    let returned = gate.check(&op.id).unwrap();
    gate.observe_target(&returned);
    assert!(!gate.check(&op.id).unwrap().needs_observation);
    gate.visit_verified_tab(&op.id, 9).unwrap();
    assert!(!gate.check(&op.id).unwrap().opened_tabs.contains(&9));
    gate.remove_tab(1);
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 9);
    gate.remove_tab(9);
    assert_eq!(gate.check(&op.id).unwrap_err().code, ErrorCode::TabClosed);
    gate.visit_verified_tab(&op.id, 10).unwrap();
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 10);
    assert_eq!(
        gate.visit_verified_tab(&op.id, 9).unwrap_err().code,
        ErrorCode::TabClosed
    );
}

#[test]
fn switching_tabs_does_not_stand_in_for_looking_at_the_page() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    gate.add_and_switch_tab(&op.id, 2).unwrap();
    gate.remove_tab(2);
    assert!(gate.check(&op.id).unwrap().needs_observation);
    gate.switch_tab(&op.id, 1).unwrap();
    assert!(
        gate.check(&op.id).unwrap().needs_observation,
        "re-selecting the restored tab is not an observation"
    );
    gate.visit_verified_tab(&op.id, 9).unwrap();
    let moved = gate.check(&op.id).unwrap();
    assert!(
        moved.needs_observation && moved.current_tab == 9,
        "another existing tab has not been seen either"
    );
    gate.observe_target(&moved);
    assert!(!gate.check(&op.id).unwrap().needs_observation);
    gate.pause(&op.id, "A").unwrap();
    gate.resume(&op.id, "A").unwrap();
    gate.switch_tab(&op.id, 1).unwrap();
    let back = gate.check(&op.id).unwrap();
    assert!(
        back.needs_observation && back.handed_back,
        "a switch after a hand-back keeps the hand-back reason"
    );
    gate.add_and_switch_tab(&op.id, 3).unwrap();
    let fresh = gate.check(&op.id).unwrap();
    assert!(
        !fresh.needs_observation && !fresh.handed_back,
        "a tab this operation just created holds nothing unseen"
    );
}

#[test]
fn a_missing_tab_the_operation_never_held_is_not_remembered_as_closed() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    gate.forget_missing_tab(&op.id, 99);
    assert!(
        gate.visit_verified_tab(&op.id, 99).is_ok(),
        "a mistyped id that Chrome later assigns must stay selectable"
    );
    gate.add_tab(&op.id, 2).unwrap();
    gate.forget_missing_tab(&op.id, 2);
    assert_eq!(gate.check(&op.id).unwrap().tabs, vec![1, 99]);
    assert_eq!(
        gate.visit_verified_tab(&op.id, 2).unwrap_err().code,
        ErrorCode::TabClosed,
        "a held tab that is gone stays closed"
    );
    gate.forget_missing_tab("op-other", 99);
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 99);
}

#[test]
fn unvisited_background_tabs_are_not_automatic_close_fallbacks() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    gate.add_tab(&op.id, 2).unwrap();
    gate.remove_tab(1);
    assert_eq!(gate.check(&op.id).unwrap_err().code, ErrorCode::TabClosed);
    gate.switch_tab(&op.id, 2).unwrap();
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 2);
}

#[test]
fn closing_current_tab_falls_back_to_tab_closed_error() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    g.remove_tab(1);
    assert_eq!(g.check(&op.id).unwrap_err().code, ErrorCode::TabClosed);
}

#[test]
fn closed_current_tab_can_switch_to_a_remaining_tab() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    g.add_tab(&op.id, 2).unwrap();
    g.remove_tab(1);
    g.switch_tab(&op.id, 2).unwrap();
    assert_eq!(g.check(&op.id).unwrap().current_tab, 2);
}

#[test]
fn closed_current_tab_can_release() {
    let g = OperationGate::default();
    let op = g.attach(1, "cli").unwrap();
    g.remove_tab(1);
    g.release(&op.id).unwrap();
    assert!(g.current().is_none());
    assert!(g.attach(2, "cli").is_ok());
}

#[test]
fn ended_operation_cannot_mutate_a_replacement() {
    let g = OperationGate::default();
    let old = g.attach(1, "cli").unwrap();
    g.abort(Some(&old.id));
    let new = g.attach(2, "cli").unwrap();
    assert_eq!(
        g.add_tab(&old.id, 3).unwrap_err().code,
        ErrorCode::Cancelled
    );
    assert_eq!(
        g.switch_tab(&old.id, 2).unwrap_err().code,
        ErrorCode::Cancelled
    );
    assert_eq!(g.release(&old.id).unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(g.current().unwrap().id, new.id);
    assert_eq!(g.current().unwrap().tabs, vec![2]);
}

#[test]
fn abort_cannot_pass_the_validation_enqueue_boundary() {
    use std::sync::{Arc, mpsc};
    let gate = Arc::new(OperationGate::default());
    let op = gate.attach(1, "A").unwrap();
    let (entered, wait_entered) = mpsc::sync_channel(0);
    let (proceed, wait_proceed) = mpsc::sync_channel(0);
    let dispatcher = {
        let gate = gate.clone();
        let id = op.id.clone();
        std::thread::spawn(move || {
            gate.with_checked(&id, true, |_| {
                entered.send(()).unwrap();
                wait_proceed.recv().unwrap();
                Ok(()) // The real router enqueues synchronously at this boundary.
            })
        })
    };
    wait_entered.recv().unwrap();
    assert!(
        matches!(
            gate.inner.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ),
        "abort/release share the held gate lock"
    );
    proceed.send(()).unwrap();
    dispatcher.join().unwrap().unwrap();
    let aborted = gate.abort(Some(&op.id)).unwrap();
    assert_eq!(aborted.client_id, "A");
    let mut sent = false;
    let error = gate
        .with_checked(&op.id, true, |_| {
            sent = true;
            Ok(())
        })
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::Cancelled);
    assert!(!sent);
}

#[test]
fn unknown_operation_is_invalid() {
    let g = OperationGate::default();
    assert_eq!(
        g.check("op-nope").unwrap_err().code,
        ErrorCode::OperationInvalid
    );
}

#[test]
fn child_adoption_keeps_original_tab_and_rejects_other_owner_or_generation() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    assert!(
        gate.adopt_children(&op.id, op.generation, "B", 1, &[2])
            .is_err()
    );
    assert!(
        gate.adopt_children(&op.id, op.generation + 1, "A", 1, &[2])
            .is_err()
    );
    assert!(
        gate.adopt_children(&op.id, op.generation, "A", 99, &[2])
            .is_err()
    );
    let adopted = gate
        .adopt_children(&op.id, op.generation, "A", 1, &[2])
        .unwrap();
    assert_eq!(adopted.tabs, vec![1, 2]);
    assert_eq!(adopted.current_tab, 2);
    gate.switch_tab(&op.id, 1).unwrap();
    assert_eq!(gate.check(&op.id).unwrap().current_tab, 1);
}

#[test]
fn closed_children_and_late_aborted_results_cannot_be_resurrected() {
    let gate = OperationGate::default();
    let old = gate.attach(1, "A").unwrap();
    gate.remove_tab_for_client("A", 2);
    let op = gate
        .adopt_children(&old.id, old.generation, "A", 1, &[2])
        .unwrap();
    assert_eq!(op.tabs, vec![1]);
    assert_eq!(op.current_tab, 1);
    gate.abort(Some(&old.id));
    let new = gate.attach(1, "A").unwrap();
    assert_eq!(
        gate.adopt_children(&old.id, old.generation, "A", 1, &[3])
            .unwrap_err()
            .code,
        ErrorCode::Cancelled
    );
    assert_eq!(gate.current().unwrap().id, new.id);
    assert_eq!(gate.current().unwrap().tabs, vec![1]);
}

#[test]
fn child_adoption_does_not_override_an_explicit_concurrent_tab_switch() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "A").unwrap();
    gate.add_tab(&op.id, 7).unwrap();
    gate.switch_tab(&op.id, 7).unwrap();
    let result = gate
        .adopt_children(&op.id, op.generation, "A", 1, &[2])
        .unwrap();
    assert_eq!(result.tabs, vec![1, 7, 2]);
    assert_eq!(result.current_tab, 7);
}
