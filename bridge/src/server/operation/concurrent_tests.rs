use super::*;

fn two() -> OperationGate {
    OperationGate::with_limit(2)
}

#[test]
fn each_request_gets_its_own_operation_and_tab() {
    let g = two();
    g.begin_request_with("a", "browser", Some(1), None, true)
        .unwrap();
    g.begin_request_with("b", "browser", Some(2), None, true)
        .unwrap();
    let (a, b) = (
        g.attach_request(1, "browser", Some("a")).unwrap(),
        g.attach_request(2, "browser", Some("b")).unwrap(),
    );
    assert_ne!(a.id, b.id);
    assert_eq!(g.panel_request_of(&a.id).as_deref(), Some("a"));
    assert_eq!(g.panel_request_of(&b.id).as_deref(), Some("b"));
    assert_eq!(
        g.request_target(Some("b"), "browser", None).unwrap(),
        Some(2),
        "each request keeps its own captured tab"
    );
    assert_eq!(
        g.attach_request(1, "browser", Some("a"))
            .unwrap_err()
            .details["operationId"],
        a.id.as_str()
    );
}

#[test]
fn a_third_request_waits_for_a_free_slot() {
    let g = two();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    g.begin_request_with("b", "browser", None, None, true)
        .unwrap();
    assert_eq!(
        g.begin_request_with("c", "browser", None, None, true)
            .unwrap_err()
            .code,
        ErrorCode::BrowserBusy
    );
    g.end_request("a", "browser").unwrap();
    g.begin_request_with("c", "browser", None, None, true)
        .unwrap();
}

#[test]
fn ending_or_stopping_one_request_leaves_the_other_running() {
    let g = two();
    g.begin_request_with("a", "browser", Some(1), None, true)
        .unwrap();
    g.begin_request_with("b", "browser", Some(2), None, true)
        .unwrap();
    let (a, b) = (
        g.attach_request(1, "browser", Some("a")).unwrap(),
        g.attach_request(2, "browser", Some("b")).unwrap(),
    );
    assert_eq!(g.end_request("a", "browser").unwrap().unwrap().id, a.id);
    assert!(g.check(&b.id).is_ok());
    assert_eq!(g.abort_user(Some(&b.id)).len(), 1);
    assert_eq!(g.check(&b.id).unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(
        g.check(&a.id).unwrap_err().code,
        ErrorCode::OperationInvalid
    );
}

#[test]
fn stopping_one_operation_keeps_the_other_request_open() {
    let g = two();
    g.begin_request_with("a", "browser", Some(1), None, true)
        .unwrap();
    g.begin_request_with("b", "browser", Some(2), None, true)
        .unwrap();
    let a = g.attach_request(1, "browser", Some("a")).unwrap();
    g.abort_user(Some(&a.id));
    assert_eq!(
        g.attach_request(1, "browser", Some("a")).unwrap_err().code,
        ErrorCode::OperationInvalid,
        "the stopped request has ended"
    );
    assert!(
        g.attach_request(2, "browser", Some("b")).is_ok(),
        "the other request still runs"
    );
}

#[test]
fn stop_without_an_id_ends_every_operation_and_request() {
    let g = two();
    g.begin_request_with("a", "browser", Some(1), None, true)
        .unwrap();
    g.begin_request_with("b", "browser", Some(2), None, true)
        .unwrap();
    g.attach_request(1, "browser", Some("a")).unwrap();
    g.attach_request(2, "browser", Some("b")).unwrap();
    assert_eq!(g.abort_user(None).len(), 2);
    assert!(g.current().is_none());
    g.begin_request_with("c", "browser", None, None, true)
        .unwrap();
}

#[test]
fn a_closed_tab_leaves_only_the_operation_that_held_it() {
    let g = two();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    g.begin_request_with("b", "browser", None, None, true)
        .unwrap();
    let (a, b) = (
        g.attach_request(1, "browser", Some("a")).unwrap(),
        g.attach_request(2, "browser", Some("b")).unwrap(),
    );
    g.remove_tab_for_client("browser", 1);
    assert_eq!(g.check(&a.id).unwrap_err().code, ErrorCode::TabClosed);
    assert_eq!(g.check(&b.id).unwrap().current_tab, 2);
    assert!(
        g.adopt_children(&b.id, b.generation, "browser", 1, &[9])
            .is_err(),
        "a tab the other operation held is not a source"
    );
}

#[test]
fn an_operation_outside_the_panel_runs_alone() {
    let g = two();
    let cli = g.attach(1, "browser").unwrap();
    assert_eq!(
        g.begin_request_with("a", "browser", None, None, true)
            .unwrap_err()
            .code,
        ErrorCode::BrowserBusy
    );
    assert_eq!(
        g.attach(2, "browser").unwrap_err().details["operationId"],
        cli.id.as_str()
    );
    g.release(&cli.id).unwrap();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    g.attach_request(1, "browser", Some("a")).unwrap();
    assert_eq!(
        g.attach(2, "browser").unwrap_err().code,
        ErrorCode::OperationInvalid,
        "an id-less call during a panel request must name its request"
    );
}

#[test]
fn a_tab_belongs_to_one_operation() {
    let g = two();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    g.begin_request_with("b", "browser", None, None, true)
        .unwrap();
    let a = g.attach_request(1, "browser", Some("a")).unwrap();
    assert_eq!(
        g.attach_request(1, "browser", Some("b"))
            .unwrap_err()
            .details["operationId"],
        a.id.as_str()
    );
    let b = g.reserve_new("browser", Some("b")).unwrap();
    assert_eq!(
        g.visit_verified_tab(&b.id, 1).unwrap_err().code,
        ErrorCode::BrowserBusy
    );
    assert_eq!(
        g.add_and_switch_tab(&b.id, 1).unwrap_err().code,
        ErrorCode::BrowserBusy
    );
    g.add_and_switch_tab(&b.id, 2).unwrap();
    let adopted = g
        .adopt_children(&a.id, a.generation, "browser", 1, &[2, 3])
        .unwrap();
    assert_eq!(
        adopted.tabs,
        vec![1, 3],
        "a child tab another operation holds is not adopted"
    );
    g.release(&b.id).unwrap();
    g.visit_verified_tab(&a.id, 2).unwrap();
}

#[test]
fn id_less_calls_bind_only_while_one_request_is_open() {
    let g = two();
    let scope = |s: &str| {
        Some(RequestScope {
            profile: "p".into(),
            session: s.into(),
            directory: "/w".into(),
        })
    };
    g.begin_request_with("a", "browser", None, scope("ses_a"), true)
        .unwrap();
    assert_eq!(g.bound_request().unwrap().id, "a");
    g.begin_request_with("b", "browser", None, scope("ses_b"), true)
        .unwrap();
    assert!(g.bound_request().is_none());
    g.end_request("a", "browser").unwrap();
    assert!(
        g.bound_request().is_none(),
        "b ran beside a: its id-less calls stay unbound until it ends"
    );
}

#[test]
fn an_internal_abort_without_an_id_ends_only_one_operation() {
    let g = two();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    g.begin_request_with("b", "browser", None, None, true)
        .unwrap();
    let a = g.attach_request(1, "browser", Some("a")).unwrap();
    let b = g.attach_request(2, "browser", Some("b")).unwrap();
    assert_eq!(g.abort(None).unwrap().id, a.id);
    assert!(g.check(&b.id).is_ok());
}

#[test]
fn the_default_gate_explains_a_wrong_request_id_as_before() {
    let g = OperationGate::default();
    g.begin_request("a", "browser", None).unwrap();
    let error = g.attach_request(1, "browser", Some("old")).unwrap_err();
    assert!(
        error.message.contains("A panel request owns the browser"),
        "{}",
        error.message
    );
}

#[test]
fn requests_run_side_by_side_only_when_each_allows_it() {
    let g = two();
    g.begin_request_with("a", "browser", None, None, true)
        .unwrap();
    assert_eq!(
        g.begin_request_with("b", "browser", None, None, false)
            .unwrap_err()
            .code,
        ErrorCode::BrowserBusy,
        "a request that runs alone waits"
    );
    g.begin_request_with("b", "browser", None, None, true)
        .unwrap();
    assert_eq!(
        g.begin_request_with("c", "browser", None, None, true)
            .unwrap_err()
            .code,
        ErrorCode::BrowserBusy,
        "the limit holds"
    );
    let g = two();
    g.begin_request_with("a", "browser", None, None, false)
        .unwrap();
    assert_eq!(
        g.begin_request_with("b", "browser", None, None, true)
            .unwrap_err()
            .code,
        ErrorCode::BrowserBusy,
        "an older request that runs alone keeps the browser"
    );
}

#[test]
fn a_request_that_ran_beside_another_needs_its_id_or_its_session() {
    let g = two();
    let scope = |s: &str| {
        Some(RequestScope {
            profile: "p".into(),
            session: s.into(),
            directory: "/w".into(),
        })
    };
    g.begin_request_with("a", "browser", None, scope("ses_a"), true)
        .unwrap();
    g.begin_request_with("b", "browser", None, scope("ses_b"), true)
        .unwrap();
    assert_eq!(g.bound_request_for(Some("ses_b")).unwrap().id, "b");
    g.end_request("b", "browser").unwrap();
    assert!(
        g.bound_request().is_none(),
        "a overlapped b, so an id-less call is not bound to it by elimination"
    );
    assert_eq!(g.bound_request_for(Some("ses_a")).unwrap().id, "a");
    assert!(g.bound_request_for(Some("ses_other")).is_none());
}

#[test]
fn the_default_gate_still_runs_one_request() {
    let g = OperationGate::default();
    g.begin_request("a", "browser", None).unwrap();
    assert_eq!(
        g.begin_request("b", "browser", None).unwrap_err().code,
        ErrorCode::BrowserBusy
    );
}

#[test]
fn abort_user_reports_cleared_unattached_requests_and_abort_client_reaps_orphans() {
    let g = OperationGate::default();
    g.begin_request("req-1", "browser-a", None).unwrap();
    let (ops, cleared) = g.abort_user_with_requests(None);
    assert!(ops.is_empty());
    assert!(cleared);
    assert!(g.bound_request().is_none());

    g.begin_request("req-2", "browser-a", None).unwrap();
    let op = g.attach_request(7, "browser-a", Some("req-2")).unwrap();
    let (reaped, cleared_req) = g.abort_client("browser-a");
    assert_eq!(reaped.len(), 1);
    assert_eq!(reaped[0].id, op.id);
    assert!(cleared_req);
    assert!(g.all().is_empty());
    assert!(g.bound_request().is_none());
}

#[test]
fn a_native_turn_is_consumed_once_and_its_ids_are_private_to_its_proxy() {
    let gate = two();
    let scope = |session: &str| {
        Some(RequestScope {
            profile: "work".into(),
            directory: "/work".into(),
            session: session.into(),
        })
    };
    gate.begin_request_with("x", "browser", Some(1), scope("pi"), true)
        .unwrap();
    gate.begin_request_with("y", "browser", Some(2), scope("oc"), true)
        .unwrap();
    let x = gate.request_binding("x").unwrap();
    let mut other = x.clone();
    other.scope.session = "different".into();
    assert!(!gate.claim_harness(&other));
    assert!(gate.claim_harness(&x));
    assert!(!gate.claim_harness(&x));
    gate.begin_request_with("x", "browser", Some(1), scope("pi"), true)
        .unwrap();
    assert!(!gate.claim_harness(&x));
    assert!(
        gate.begin_request_with("x", "browser", Some(1), scope("changed"), true)
            .is_err()
    );
    let first = gate.attach_request(1, "browser", Some("x")).unwrap();
    let second = gate.attach_request(2, "browser", Some("y")).unwrap();
    assert!(gate.allows_turn(Some("x"), Some("x"), Some(&first.id)));
    assert!(!gate.allows_turn(None, Some("x"), None));
    assert!(!gate.allows_turn(None, None, Some(&first.id)));
    assert!(!gate.allows_turn(Some("x"), None, Some(&second.id)));
    assert!(!gate.allows_turn(Some("x"), Some("y"), None));
    assert!(gate.allows_turn(None, Some("y"), Some(&second.id)));
    gate.cancel_request("x", "browser").unwrap();
    assert!(!gate.allows_turn(Some("x"), None, None));
}
