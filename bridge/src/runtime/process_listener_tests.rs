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
