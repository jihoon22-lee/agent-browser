use super::*;
#[test]
fn an_operation_cannot_transfer_its_input_connection() {
    let gate = OperationGate::default();
    let op = gate.attach(1, "browser").unwrap();
    gate.pin_input_connection(&op.id, "mcp-a");
    assert!(gate.input_connection_matches(&op.id, Some("mcp-a")));
    assert!(!gate.input_connection_matches(&op.id, Some("mcp-b")));
    gate.pin_input_connection(&op.id, "mcp-b");
    assert!(!gate.input_connection_matches(&op.id, Some("mcp-b")));
    assert!(!gate.input_connection_matches(&op.id, None));
}
