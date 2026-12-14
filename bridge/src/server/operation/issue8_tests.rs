use super::*;
#[test]
fn omitted_request_id_can_be_corrected_without_releasing_or_exposing_the_owner() {
    let g = OperationGate::default();
    g.begin_request("private-request", "browser", Some(7))
        .unwrap();
    let error = g.request_target(None, "browser", None).unwrap_err();
    assert_eq!(error.code, ErrorCode::OperationInvalid);
    assert_eq!(error.retry, Retry::Safe);
    assert!(error.message.contains("requestId") && error.message.contains("latest user request"));
    assert!(!error.message.contains("private-request"));
    assert_eq!(
        g.request_target(Some("wrong"), "browser", None)
            .unwrap_err()
            .retry,
        Retry::Never
    );
    assert_eq!(
        g.request_target(None, "other-client", None)
            .unwrap_err()
            .retry,
        Retry::Never
    );
    assert_eq!(
        g.request_target(Some("private-request"), "browser", None)
            .unwrap(),
        Some(7)
    );
    let op = g
        .attach_request(7, "browser", Some("private-request"))
        .unwrap();
    g.end_request("private-request", "browser").unwrap();
    assert!(g.check(&op.id).is_err());
    assert!(
        g.request_target(Some("private-request"), "browser", None)
            .is_err()
    );
    g.begin_request("cancel-me", "browser", Some(7)).unwrap();
    g.cancel_request("cancel-me", "browser").unwrap();
    assert_eq!(
        g.request_target(None, "browser", None).unwrap_err().code,
        ErrorCode::Cancelled
    );
    g.begin_request("after-stop", "browser", Some(8)).unwrap();
    assert_eq!(
        g.request_target(None, "browser", None).unwrap_err().retry,
        Retry::Safe
    );
    assert_eq!(
        g.request_target(Some("cancel-me"), "browser", None)
            .unwrap_err()
            .retry,
        Retry::Never
    );
}
#[test]
fn stop_cancels_the_operation_and_blocks_unscoped_reattach() {
    let g = OperationGate::default();
    g.begin_request("req", "browser", Some(7)).unwrap();
    let op = g.attach_request(7, "browser", Some("req")).unwrap();
    g.cancel_request("req", "browser").unwrap();
    assert_eq!(g.check(&op.id).unwrap_err().code, ErrorCode::Cancelled);
    assert_eq!(
        g.attach(9, "browser").unwrap_err().code,
        ErrorCode::Cancelled
    );
    g.begin_request("next", "browser", Some(9)).unwrap();
    assert!(g.attach_request(9, "browser", Some("next")).is_ok());
}
#[test]
fn mcp_abort_keeps_the_captured_request_and_tab() {
    let g = OperationGate::default();
    g.begin_request("req", "browser", Some(7)).unwrap();
    let op = g.attach_request(7, "browser", Some("req")).unwrap();
    g.abort(Some(&op.id));
    assert_eq!(
        g.request_target(Some("req"), "browser", None).unwrap(),
        Some(7)
    );
    assert!(g.attach(42, "browser").is_err());
    assert!(g.attach_request(7, "browser", Some("req")).is_ok());
}
#[test]
fn normal_completion_releases_the_request_for_cli() {
    let g = OperationGate::default();
    g.begin_request("req", "browser", Some(7)).unwrap();
    let op = g.attach_request(7, "browser", Some("req")).unwrap();
    g.end_request("req", "browser").unwrap();
    assert_eq!(
        g.check(&op.id).unwrap_err().code,
        ErrorCode::OperationInvalid
    );
    assert!(g.attach(9, "browser").is_ok());
}
