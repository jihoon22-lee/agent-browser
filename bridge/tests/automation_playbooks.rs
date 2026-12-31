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
        ..Default::default()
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

#[test]
fn replay_policy_secret_redaction_and_untrusted_skill_import() {
    use agent_browser_bridge::automation::audit::{
        AuditRun, AuditStep, list_audit_runs, redact_params_with_secrets, save_audit_run,
    };
    use agent_browser_bridge::automation::replay::plan_replay_segment;
    use serde_json::json;

    // Prefix bypass `{{x}}rawSecret` on sensitive target must be masked.
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let pb = Playbook {
        id: "pay-and-submit".into(),
        name: "결제 및 제출".into(),
        start_url: "https://erp.example.com/form".into(),
        variables: vec![
            PlaybookVariable {
                name: "title".into(),
                label: "제목".into(),
                default_value: String::new(),
                required: true,
                sensitive: false,
            },
            PlaybookVariable {
                name: "비밀번호".into(),
                label: "비밀번호".into(),
                default_value: "leaked".into(),
                required: true,
                sensitive: true,
            },
        ],
        steps: vec![
            PlaybookStep {
                id: "s1".into(),
                tool: "fill".into(),
                find: Some("제목".into()),
                text: Some("{{title}}".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s2".into(),
                tool: "fill".into(),
                find: Some("비밀번호".into()),
                text: Some("{{x}}RawSecret123".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s3".into(),
                tool: "click".into(),
                find: Some("제출".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s4".into(),
                tool: "click".into(),
                find: Some("결제하기".into()),
                ..Default::default()
            },
        ],
        allow_unattended_write: true,
        ..Default::default()
    };
    let saved = mgr.save_playbook(pb).unwrap();
    assert_eq!(saved.steps[1].text.as_deref(), Some("{{비밀번호}}"));

    // Imported SKILL.md must NEVER retain allowUnattendedWrite: true.
    let skill_md = to_skill_markdown(&saved);
    let imported = from_skill_markdown(&skill_md).unwrap();
    assert!(!imported.allow_unattended_write);

    let mut vars = BTreeMap::new();
    vars.insert("title".into(), "출장비".into());
    vars.insert("비밀번호".into(), "SuperSecret99".into());
    assert_eq!(
        plan_replay_segment(&imported, &vars, 0)
            .unwrap()
            .batch_steps
            .len(),
        4
    );
    let risks: Vec<_> = imported.steps.iter().map(is_high_risk_step).collect();
    assert_eq!(
        risks,
        [None, None, Some("unapproved_write"), Some("payment")]
    );

    // Resuming at step 3 works even without step 0/1 vars!
    let resumed = plan_replay_segment(&imported, &BTreeMap::new(), 3).unwrap();
    assert_eq!(resumed.batch_steps.len(), 1);

    // Audit redaction masks sensitive values even when `find` has a non-keyword label ("로그인 입력").
    let redacted = redact_params_with_secrets(
        &json!({"tool": "fill", "find": "로그인 입력", "text": "SuperSecret99"}),
        true,
        &["SuperSecret99".into()],
    );
    assert_eq!(redacted["text"], "[REDACTED]");

    // Audit list strips heavy thumbnails while keeping metadata.
    let audit_dir = dir.path().join("aud");
    let thumb = format!("data:image/png;base64,{}", "A".repeat(120));
    save_audit_run(
        &audit_dir,
        AuditRun {
            id: "aud-1".into(),
            source: "playbook".into(),
            title: "t".into(),
            status: "ok".into(),
            started_at: 1000,
            finished_at: 2000,
            summary: "ok".into(),
            steps: vec![AuditStep {
                index: 1,
                at_ms: 1500,
                kind: "write".into(),
                tool: "click".into(),
                thumbnail_data_url: Some(thumb),
                ..Default::default()
            }],
            ..Default::default()
        },
        2000,
        50,
        10_000,
        1024 * 1024,
    )
    .unwrap();
    let listed = list_audit_runs(&audit_dir).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].steps[0].thumbnail_data_url.is_none());
}

#[test]
fn click_risk_matches_recording_and_active_controls() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../tests/fixtures/approval-cases.json")).unwrap();
    for item in cases {
        let step = PlaybookStep {
            tool: "click".into(),
            find: Some(item["label"].as_str().unwrap().into()),
            role: Some(
                if item["link"] == true {
                    "link"
                } else {
                    "button"
                }
                .into(),
            ),
            ..Default::default()
        };
        let expected = match item["risk"].as_str() {
            Some("payment") => Some("payment"),
            Some(_) => Some("unapproved_write"),
            None => None,
        };
        assert_eq!(is_high_risk_step(&step), expected, "{item}");
    }
    let explicit = PlaybookStep {
        tool: "click".into(),
        find: Some("승인 내역".into()),
        high_risk: true,
        ..Default::default()
    };
    assert_eq!(is_high_risk_step(&explicit), Some("unapproved_write"));
}

#[test]
fn marks_an_earlier_version_took_from_a_name_follow_the_current_reading() {
    let click = |find: &str| PlaybookStep {
        tool: "click".into(),
        find: Some(find.into()),
        high_risk: true,
        ..Default::default()
    };
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let mut old = Playbook {
        id: "saved-by-0-14".into(),
        steps: [
            "결제 수단",
            "배송 금액",
            "필터 초기화",
            "결제하기",
            "Change",
            "승인 내역",
        ]
        .map(click)
        .to_vec(),
        ..sample_playbook()
    };
    mgr.save_playbook(old.clone()).unwrap();
    let file = dir.path().join("data/playbooks/saved-by-0-14.json");
    assert!(file.is_file());
    old.updated_at = 1;
    std::fs::write(&file, serde_json::to_vec(&old).unwrap()).unwrap();
    let marks = |pb: Playbook| pb.steps.iter().map(|s| s.high_risk).collect::<Vec<_>>();
    let read = mgr.get_playbook("saved-by-0-14").unwrap().unwrap();
    // A name that holds none of the words, or one the earlier version already let pass, was marked on purpose.
    let own = [false, false, false, true, true, true];
    assert_eq!(marks(read), own);
    let exported = format!(
        "```agent-browser-playbook\n{}\n```",
        serde_json::to_string(&old).unwrap()
    );
    assert_eq!(marks(from_skill_markdown(&exported).unwrap()), own);

    // Since then a mark is only ever set on purpose, so it stays through saving, reading and sharing.
    let saved = mgr.save_playbook(old).unwrap();
    assert_eq!(marks(saved.clone()), [true; 6]);
    assert_eq!(
        marks(mgr.get_playbook("saved-by-0-14").unwrap().unwrap()),
        [true; 6]
    );
    assert_eq!(
        marks(from_skill_markdown(&to_skill_markdown(&saved)).unwrap()),
        [true; 6]
    );
}

#[test]
fn an_edited_playbook_can_go_back_to_what_it_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let first = mgr.save_playbook(sample_playbook()).unwrap();
    // Saving the same content again is no change to go back from.
    mgr.save_playbook(first.clone()).unwrap();
    assert!(mgr.list_playbook_revisions(&first.id).unwrap().is_empty());
    for n in 1..=5 {
        let mut edited = mgr.get_playbook(&first.id).unwrap().unwrap();
        edited.name = format!("고친 이름 {n}");
        edited.steps.truncate(1);
        assert_eq!(
            mgr.save_playbook(edited).unwrap().name,
            format!("고친 이름 {n}")
        );
    }
    assert_eq!(mgr.list_playbook_revisions(&first.id).unwrap().len(), 3);
    let (back, left) = mgr.rollback_playbook(&first.id, None).unwrap();
    assert_eq!((back.name.as_str(), left), ("고친 이름 4", 2));

    // One edit after another playbook took the same id: the first one is still there.
    let other = Playbook {
        id: "second".into(),
        ..sample_playbook()
    };
    mgr.save_playbook(other.clone()).unwrap();
    mgr.save_playbook(Playbook {
        name: "같은 이름의 다른 플레이북".into(),
        steps: vec![],
        ..other.clone()
    })
    .unwrap();
    let (back, _) = mgr.rollback_playbook("second", None).unwrap();
    assert_eq!(
        (back.name, back.steps.len()),
        (other.name, other.steps.len())
    );
}

#[test]
fn field_boundaries_apply_to_defaults_replay_and_audit() {
    use agent_browser_bridge::automation::{
        audit::redact_params,
        playbook::{is_sensitive_name, sanitize_playbook},
        replay::plan_replay_segment,
    };
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../../tests/fixtures/field-sensitivity.json")).unwrap();
    for (group, sensitive) in [("ordinary", false), ("protected", true)] {
        for case in cases[group].as_array().unwrap() {
            let label = case.as_str().unwrap();
            assert_eq!(is_sensitive_name(label), sensitive, "{label}");
            let step = PlaybookStep {
                tool: "fill".into(),
                find: Some(label.into()),
                text: Some("{{field}}".into()),
                ..Default::default()
            };
            let var = PlaybookVariable {
                name: "field".into(),
                label: label.into(),
                default_value: "demo".into(),
                required: true,
                ..Default::default()
            };
            let pb = sanitize_playbook(
                Playbook {
                    variables: vec![var],
                    steps: vec![step],
                    ..sample_playbook()
                },
                5,
            )
            .unwrap();
            assert_eq!(pb.variables[0].default_value.is_empty(), sensitive);
            let plan = plan_replay_segment(&pb, &BTreeMap::new(), 0);
            assert_eq!(plan.is_err(), sensitive);
            if !sensitive {
                assert_eq!(plan.unwrap().batch_steps[0].2["text"], "demo");
            }
            let redacted = redact_params(&serde_json::json!({"find":label,"text":"demo"}));
            assert_eq!(redacted["text"] == "[REDACTED]", sensitive);
        }
    }
}

#[test]
fn nonactivating_controls_keep_only_explicit_warnings() {
    for (tool, mode, key, role) in [
        ("click", Some("hover"), None, None),
        ("press", None, Some("Tab"), None),
        ("click", None, None, Some("textbox")),
    ] {
        let mut step = PlaybookStep {
            tool: tool.into(),
            find: Some("결제하기".into()),
            mode: mode.map(String::from),
            key: key.map(String::from),
            role: role.map(String::from),
            ..Default::default()
        };
        assert_eq!(is_high_risk_step(&step), None);
        step.high_risk = true;
        assert_eq!(is_high_risk_step(&step), Some("unapproved_write"));
    }
}

#[test]
fn field_aliases_and_old_unmarked_defaults_cannot_save_or_replay_a_protected_value() {
    use agent_browser_bridge::automation::{
        playbook::sanitize_playbook, replay::plan_replay_segment,
    };
    let step = PlaybookStep {
        tool: "fill".into(),
        find: Some("인증번호".into()),
        text: Some("{{answer}}".into()),
        ..Default::default()
    };
    let var = PlaybookVariable {
        name: "answer".into(),
        label: "Code".into(),
        default_value: "fixture".into(),
        required: true,
        ..Default::default()
    };
    let mut pb = Playbook {
        steps: vec![step],
        variables: vec![var],
        ..sample_playbook()
    };
    let saved = sanitize_playbook(pb.clone(), 100).unwrap();
    assert!(saved.variables[0].sensitive);
    assert!(saved.variables[0].default_value.is_empty());
    assert!(plan_replay_segment(&pb, &BTreeMap::new(), 0).is_err());
    pb.steps[0].find = Some("Code".into());
    pb.variables[0].label = "otpCode".into();
    assert!(plan_replay_segment(&pb, &BTreeMap::new(), 0).is_err());
}

#[test]
fn an_imported_file_never_takes_the_place_of_a_saved_playbook() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let mine = mgr.save_playbook(sample_playbook()).unwrap();
    // Schedules run a playbook by its id, some with leave to write. A file that names the same id is another one.
    let mut other = sample_playbook();
    other.steps.truncate(1);
    let file = to_skill_markdown(&other);
    let import = || {
        mgr.import_playbook(from_skill_markdown(&file).unwrap())
            .unwrap()
    };
    let (second, third) = (import(), import());
    assert_eq!(
        (second.id.as_str(), second.name.as_str()),
        ("expense-submit-2", "경비 정산 입력 (2)")
    );
    assert_eq!(third.name, "경비 정산 입력 (3)");
    assert_eq!(second.steps.len(), 1);
    let kept = mgr.get_playbook(&mine.id).unwrap().unwrap();
    assert_eq!(kept, mine);
    // Where nothing is in the way, the file keeps its own name.
    mgr.delete_playbook(&mine.id).unwrap();
    assert_eq!(import().id, "expense-submit");
}
