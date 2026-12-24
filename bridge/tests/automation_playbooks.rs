use agent_browser_bridge::automation::{
    AutomationManager,
    playbook::{
        Playbook, PlaybookStep, PlaybookVariable, from_skill_markdown, is_high_risk_step,
        matches_url_pattern, substitute_text, to_skill_markdown,
    },
    site_notes::{SiteNote, build_site_context},
};
use std::collections::BTreeMap;

fn sample_playbook() -> Playbook {
    Playbook {
        id: "expense-submit".into(),
        name: "경비 정산 입력".into(),
        description: "사내 ERP 경비 폼 작성 후 제출".into(),
        start_url: "https://erp.corp.example/expense/new".into(),
        url_patterns: vec!["https://erp.corp.example/expense*".into()],
        variables: vec![
            PlaybookVariable {
                name: "부서명".into(),
                label: "부서명".into(),
                default_value: "플랫폼팀".into(),
                required: true,
                sensitive: false,
            },
            PlaybookVariable {
                name: "금액".into(),
                label: "금액".into(),
                default_value: "50000".into(),
                required: true,
                sensitive: false,
            },
        ],
        steps: vec![
            PlaybookStep {
                id: "s1".into(),
                tool: "fill".into(),
                find: Some("부서명".into()),
                text: Some("{{부서명}}".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s2".into(),
                tool: "fill".into(),
                find: Some("금액".into()),
                text: Some("{{금액}}".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s3".into(),
                tool: "click".into(),
                find: Some("최종 제출".into()),
                high_risk: true,
                ..Default::default()
            },
        ],
        markdown: "1. 부서명과 금액 입력\n2. 최종 제출 클릭".into(),
        allow_unattended_write: false,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_000_000,
    }
}

#[test]
fn playbook_store_crud_rejects_path_traversal_and_matches_urls() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());

    let mut bad = sample_playbook();
    bad.id = "../escape".into();
    assert!(mgr.save_playbook(bad).is_err());

    let saved = mgr.save_playbook(sample_playbook()).unwrap();
    assert_eq!(saved.id, "expense-submit");
    assert_eq!(mgr.list_playbooks().unwrap().len(), 1);
    assert_eq!(
        mgr.get_playbook("expense-submit").unwrap().unwrap().name,
        "경비 정산 입력"
    );

    // URL matching respects origin + glob path and rejects spoofed hostnames.
    assert!(matches_url_pattern(
        "https://erp.corp.example/expense/new?tab=1",
        "https://erp.corp.example/expense*"
    ));
    assert!(!matches_url_pattern(
        "https://erp.corp.example.evil.test/expense/new",
        "https://erp.corp.example/expense*"
    ));
    assert!(!matches_url_pattern(
        "http://erp.corp.example/expense/new",
        "https://erp.corp.example/expense*"
    ));
    assert_eq!(
        mgr.match_playbooks("https://erp.corp.example/expense/edit/42")
            .unwrap()
            .len(),
        1
    );

    assert!(mgr.delete_playbook("expense-submit").unwrap());
    assert!(mgr.list_playbooks().unwrap().is_empty());
}

#[test]
fn playbook_skill_markdown_roundtrip_and_variable_substitution() {
    let pb = sample_playbook();
    let md = to_skill_markdown(&pb);
    assert!(md.contains("name: expense-submit"));
    assert!(md.contains("{{부서명}}"));

    let imported = from_skill_markdown(&md).unwrap();
    assert_eq!(imported.id, pb.id);
    assert_eq!(imported.steps.len(), pb.steps.len());
    assert_eq!(imported.variables.len(), pb.variables.len());

    let mut vars = BTreeMap::new();
    vars.insert("부서명".into(), "인프라팀".into());
    let (rendered, missing) = substitute_text("{{부서명}} - {{금액}}", &vars);
    assert_eq!(rendered, "인프라팀 - {{금액}}");
    assert_eq!(missing, vec!["금액"]);

    assert_eq!(is_high_risk_step(&pb.steps[0]), None);
    assert_eq!(is_high_risk_step(&pb.steps[2]), Some("unapproved_write"));
}

#[test]
fn site_notes_require_user_approval_and_respect_1kb_budget() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());

    let unapproved = SiteNote {
        id: "erp-note".into(),
        origin: "https://erp.corp.example".into(),
        url_pattern: Some("https://erp.corp.example/expense*".into()),
        title: "ERP 주의사항".into(),
        notes: "검색 버튼을 눌러야 표가 갱신됩니다.".into(),
        approved_by_user: false,
        created_at: 100,
        updated_at: 100,
    };
    assert!(mgr.save_site_note(unapproved.clone()).is_err());

    let mut approved = unapproved;
    approved.approved_by_user = true;
    mgr.save_site_note(approved).unwrap();

    let matched = mgr
        .match_site_notes("https://erp.corp.example/expense/list")
        .unwrap();
    assert_eq!(matched.len(), 1);

    // Budget cap holds even with huge notes.
    let huge = vec![SiteNote {
        id: "big".into(),
        origin: "https://erp.corp.example".into(),
        url_pattern: None,
        title: "긴 메모".into(),
        notes: "가".repeat(2000),
        approved_by_user: true,
        created_at: 1,
        updated_at: 1,
    }];
    let ctx = build_site_context(&huge, 1024);
    assert!(
        ctx.len() <= 1024,
        "context exceeded 1KB: {} bytes",
        ctx.len()
    );
}
