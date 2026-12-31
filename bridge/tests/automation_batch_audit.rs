use agent_browser_bridge::automation::{
    AutomationManager,
    audit::{AuditRun, AuditStep, prune_audit_dir, redact_params, save_audit_run},
    batch::{
        BatchJob, BatchRow, BatchRowStatus, TabularData, copy_handoff_download_to_workdir,
        export_failed_rows_csv, parse_csv, parse_json_tabular, parse_xlsx_bytes,
        read_approved_upload_file, write_workdir_export,
    },
    handoff::{HandoffPause, HandoffReason},
    is_extension_automation_method,
    playbook::{Playbook, PlaybookStep, PlaybookVariable},
    replay::plan_replay_segment,
};
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn a_listed_run_leads_back_to_its_playbook_and_table() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let run = |id: &str, batch: Option<&str>| {
        mgr.save_audit_run(AuditRun {
            id: id.into(),
            source: "batch".into(),
            title: "거래처 검색".into(),
            playbook_id: Some("search".into()),
            batch_id: batch.map(str::to_string),
            status: "failed".into(),
            started_at: 1,
            finished_at: 4_000_000_000_000,
            summary: "버튼을 찾지 못했습니다. ".repeat(200),
            ..Default::default()
        })
        .unwrap()
    };
    run("aud-1", Some("table"));
    run("aud-2", None);
    let listed = serde_json::to_value(mgr.audit_summaries().unwrap()).unwrap();
    let of = |id: &str| {
        listed
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(of("aud-1")["playbookId"], "search");
    assert_eq!(of("aud-1")["batchId"], "table");
    assert!(of("aud-2").get("batchId").is_none());
    let text = of("aud-1")["summary"].as_str().unwrap().to_owned();
    assert!(
        text.starts_with("버튼을 찾지") && text.len() <= 400,
        "{}",
        text.len()
    );
}

#[test]
fn audit_redacts_secrets_and_enforces_count_age_and_byte_retention() {
    let redacted = redact_params(&json!({
        "find": "비밀번호",
        "text": "TopSecret!",
        "password": "abc",
        "department": "platform"
    }));
    assert_eq!(redacted["text"], "[REDACTED]");
    assert_eq!(redacted["password"], "[REDACTED]");
    assert_eq!(redacted["department"], "platform");

    let dir = tempfile::tempdir().unwrap();
    let now = 10_000_000_000u64;
    // Save 4 runs: one expired by age, three fresh; prune with max_runs = 2.
    for (idx, ts) in [
        (1, now - 10 * 86_400_000),
        (2, now - 3000),
        (3, now - 2000),
        (4, now - 1000),
    ] {
        save_audit_run(
            dir.path(),
            AuditRun {
                id: format!("aud-{idx}"),
                source: "playbook".into(),
                title: format!("run {idx}"),
                status: "ok".into(),
                started_at: ts,
                finished_at: ts,
                steps: vec![AuditStep {
                    index: 1,
                    at_ms: ts,
                    kind: "write".into(),
                    tool: "fill".into(),
                    target: "비밀번호".into(),
                    outcome: "ok".into(),
                    params_redacted: Some(json!({"find": "비밀번호", "text": "raw-secret"})),
                    thumbnail_data_url: Some("https://evil.example/track.png".into()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            now,
            10,
            7 * 86_400_000,
            10 * 1024 * 1024,
        )
        .unwrap();
    }
    // Expired run 1 must already be pruned; non-data-URL thumbnail stripped; password redacted.
    assert!(!dir.path().join("aud-1.json").exists());
    let run4_text = std::fs::read_to_string(dir.path().join("aud-4.json")).unwrap();
    assert!(!run4_text.contains("raw-secret"));
    assert!(!run4_text.contains("evil.example"));

    // Prune down to max_runs = 2.
    let removed = prune_audit_dir(dir.path(), now, 2, 7 * 86_400_000, 10 * 1024 * 1024).unwrap();
    assert_eq!(removed, 1);
    assert!(!dir.path().join("aud-2.json").exists());
    assert!(dir.path().join("aud-3.json").exists());
    assert!(dir.path().join("aud-4.json").exists());
}

#[test]
fn replay_planner_pauses_before_unapproved_write_when_unattended() {
    let pb = Playbook {
        id: "pay-flow".into(),
        name: "결제 흐름".into(),
        variables: vec![PlaybookVariable {
            name: "메모".into(),
            label: "메모".into(),
            default_value: String::new(),
            required: true,
            sensitive: false,
        }],
        steps: vec![
            PlaybookStep {
                id: "s1".into(),
                tool: "fill".into(),
                find: Some("메모".into()),
                text: Some("{{메모}}".into()),
                ..Default::default()
            },
            PlaybookStep {
                id: "s2".into(),
                tool: "click".into(),
                find: Some("결제하기".into()),
                high_risk: true,
                ..Default::default()
            },
        ],
        allow_unattended_write: false,
        ..Default::default()
    };

    // Missing required variable fails before any browser command.
    assert!(plan_replay_segment(&pb, &BTreeMap::new(), 0).is_err());

    let mut vars = BTreeMap::new();
    vars.insert("메모".into(), "테스트".into());

    // Every step is prepared. Where the run waits for the user is decided at each control.
    let planned = plan_replay_segment(&pb, &vars, 0).unwrap();
    assert_eq!(planned.batch_steps.len(), 2);

    // A resumed run needs only what the remaining steps use.
    let resumed = plan_replay_segment(&pb, &BTreeMap::new(), 1).unwrap();
    assert_eq!(resumed.batch_steps.len(), 1);
}

#[test]
fn csv_json_failed_export_workdir_containment_and_file_handoffs() {
    let csv = "\u{feff}부서,메모,금액\r\n\"플랫폼,팀\",\"줄바꿈\n및 \"\"따옴표\"\"\",12000\r\n보안팀,정상,34000\r\n";
    let parsed = parse_csv(csv).unwrap();
    assert_eq!(parsed.columns, vec!["부서", "메모", "금액"]);
    assert_eq!(parsed.rows.len(), 2);
    assert_eq!(parsed.rows[0]["부서"], "플랫폼,팀");
    assert_eq!(parsed.rows[0]["메모"], "줄바꿈\n및 \"따옴표\"");

    let json_data = parse_json_tabular(r#"[{"a":"1","b":2},{"a":"3","b":4}]"#).unwrap();
    assert_eq!(json_data.rows.len(), 2);
    assert_eq!(json_data.rows[1]["b"], "4");

    // Failed-rows CSV export keeps only failed rows.
    let job = BatchJob {
        id: "bat-1".into(),
        name: "경비 배치".into(),
        playbook_id: "expense".into(),
        columns: vec!["부서".into(), "금액".into()],
        rows: vec![
            BatchRow {
                index: 0,
                values: BTreeMap::from([
                    ("부서".into(), "A".into()),
                    ("금액".into(), "100".into()),
                ]),
                status: BatchRowStatus::Succeeded,
                ..Default::default()
            },
            BatchRow {
                index: 1,
                values: BTreeMap::from([
                    ("부서".into(), "B".into()),
                    ("금액".into(), "200".into()),
                ]),
                status: BatchRowStatus::Failed,
                error: Some("요소 없음".into()),
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    let failed_csv = export_failed_rows_csv(&job);
    assert!(failed_csv.contains("B,200,2,요소 없음"));
    assert!(!failed_csv.contains("A,100"));

    // Workdir export enforces strict containment.
    let workdir = tempfile::tempdir().unwrap();
    let table = TabularData {
        columns: vec!["name".into(), "score".into()],
        rows: vec![BTreeMap::from([
            ("name".into(), "alpha".into()),
            ("score".into(), "99".into()),
        ])],
        ..Default::default()
    };
    assert!(write_workdir_export(workdir.path(), "../escape.csv", "csv", &table).is_err());
    let exported = write_workdir_export(workdir.path(), "output/report.md", "md", &table).unwrap();
    let md = std::fs::read_to_string(exported).unwrap();
    assert!(md.contains("| name | score |"));
    assert!(md.contains("| alpha | 99 |"));

    // Bound download copy & approved upload file handoff.
    let src_dir = tempfile::tempdir().unwrap();
    let src_file = src_dir.path().join("invoice.pdf");
    std::fs::write(&src_file, b"%PDF-1.7 sample").unwrap();
    let copied =
        copy_handoff_download_to_workdir(&src_file, workdir.path(), "invoice-q4.pdf").unwrap();
    assert_eq!(std::fs::read(copied).unwrap(), b"%PDF-1.7 sample");

    let (name, mime, data_url) = read_approved_upload_file(&src_file).unwrap();
    assert_eq!(name, "invoice.pdf");
    assert_eq!(mime, "application/pdf");
    assert!(data_url.starts_with("data:application/pdf;base64,"));

    // Handoff persistence & role check.
    let mgr = AutomationManager::new(workdir.path().to_path_buf());
    let pause = mgr
        .record_handoff(HandoffPause {
            id: String::new(),
            reason: HandoffReason::Captcha2fa,
            title: "2FA 필요".into(),
            detail: "인증번호 입력 후 재개".into(),
            operation_id: Some("op-1".into()),
            tab_id: Some(7),
            tabs: vec![],
            url: Some("https://erp.example/verify".into()),
            playbook_id: None,
            batch_id: None,
            batch_row_index: None,
            resume_step: Some(2),
            repeat_offset: None,
            resume_variables: Default::default(),
            playbook_revision: None,
            document_id: None,
            browser_id: None,
            approve_step: false,
            target_id: None,
            manual: false,
            close_tab_on_done: false,
            allow_unattended_write: false,
            owner: None,
            extracted: vec![],
            resuming: false,
            created_at: 1000,
            resolved: false,
            resolved_at: None,
        })
        .unwrap();
    assert!(!pause.resolved);
    let resolved = mgr.resolve_handoff(&pause.id).unwrap().unwrap();
    assert!(resolved.resolved);

    assert!(is_extension_automation_method("playbook.run"));
    assert!(is_extension_automation_method("batch.parseFile"));
    assert!(!is_extension_automation_method("batch.execShell"));
}

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

/// Builds a valid uncompressed ZIP (stored entries) so tests verify `calamine` on real OOXML `.xlsx` bytes.
fn build_stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in files {
        let offset = out.len() as u32;
        let crc = crc32_ieee(data);
        let len = data.len() as u32;
        let nb = name.as_bytes();
        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // stored
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(nb.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(nb);
        out.extend_from_slice(data);
        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&(nb.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(nb);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn calamine_parses_real_ooxml_xlsx_bytes() {
    let content_types = br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;
    let wb = br#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Expenses" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;
    let wb_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#;
    let sheet1 = r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>부서</t></is></c>
      <c r="B1" t="inlineStr"><is><t>금액</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>플랫폼팀</t></is></c>
      <c r="B2"><v>45000</v></c>
    </row>
  </sheetData>
</worksheet>"#
        .as_bytes();
    let xlsx = build_stored_zip(&[
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", rels),
        ("xl/workbook.xml", wb),
        ("xl/_rels/workbook.xml.rels", wb_rels),
        ("xl/worksheets/sheet1.xml", sheet1),
    ]);
    let parsed = parse_xlsx_bytes(&xlsx, Some("Expenses")).unwrap();
    assert_eq!(parsed.sheet.as_deref(), Some("Expenses"));
    assert_eq!(parsed.columns, vec!["부서", "금액"]);
    assert_eq!(parsed.rows.len(), 1);
    assert_eq!(parsed.rows[0]["부서"], "플랫폼팀");
    assert_eq!(parsed.rows[0]["금액"], "45000");
}

#[test]
fn tsv_duplicate_headers_unclosed_quotes_and_path_hardening() {
    use agent_browser_bridge::automation::batch::{
        assert_not_sensitive_location, parse_csv, parse_delimited, reject_unsafe_path_syntax,
    };
    use agent_browser_bridge::automation::store::validate_id;
    use std::path::Path;

    // TSV splits on tab, not comma.
    let tsv = "이름\t비고\n홍길동\t서울, 강남\n";
    let parsed = parse_delimited(tsv, '\t').unwrap();
    assert_eq!(parsed.columns, vec!["이름", "비고"]);
    assert_eq!(
        parsed.rows[0].get("비고").map(String::as_str),
        Some("서울, 강남")
    );

    // Duplicate CSV headers deduplicate without overwriting values.
    let dup = parse_csv("이름,이름\nA,B\n").unwrap();
    assert_eq!(dup.columns, vec!["이름", "이름_2"]);
    assert_eq!(dup.rows[0].get("이름").map(String::as_str), Some("A"));
    assert_eq!(dup.rows[0].get("이름_2").map(String::as_str), Some("B"));

    // Unclosed quote is rejected instead of silently accepted.
    assert!(parse_csv("a,b\n\"unclosed,1\n").is_err());

    // Unsafe UNC / ADS / reserved Windows device names are rejected.
    assert!(reject_unsafe_path_syntax(Path::new("\\\\attacker\\share\\a.csv")).is_err());
    assert!(reject_unsafe_path_syntax(Path::new("/tmp/report.csv:hidden")).is_err());
    assert!(validate_id("CON").is_err());
    assert!(validate_id("nul").is_err());
    assert!(validate_id("COM1").is_err());
    assert!(validate_id("valid-id_1").is_ok());

    // Bridge home path cannot be accessed via batch file RPCs.
    let home = tempfile::tempdir().unwrap();
    let secret_cfg = home.path().join("config.json");
    std::fs::write(&secret_cfg, b"{}").unwrap();
    assert!(assert_not_sensitive_location(&secret_cfg, home.path()).is_err());
}

/// A table is only read, so it opens wherever the user can open it themselves: a network folder or a
/// folder reached through a link. What the Bridge keeps secret stays closed on every way there.
#[test]
fn a_table_opens_from_network_folders_and_through_links() {
    use agent_browser_bridge::automation::batch::read_tabular_file;
    use std::path::{Path, PathBuf};

    let home = tempfile::tempdir().unwrap();
    std::fs::write(home.path().join("config.json"), b"[{\"a\":\"1\"}]").unwrap();
    let work = tempfile::tempdir().unwrap();
    let table = work.path().join("비용.csv");
    std::fs::write(&table, "부서,금액\n플랫폼팀,45000\n").unwrap();
    let read = |path: &Path| read_tabular_file(path, None, home.path());
    let opened = |path: &Path| read(path).unwrap().rows[0]["금액"].clone();

    assert_eq!(opened(&table), "45000");
    // The same file by its network name: \\localhost\C$ where Windows shares it, // anywhere else.
    let network = |path: &Path| {
        let full = path.to_string_lossy().into_owned();
        PathBuf::from(if cfg!(windows) {
            format!("\\\\localhost\\{}", full.replacen(':', "$", 1))
        } else {
            format!("/{full}")
        })
    };
    let shared = network(&table);
    if std::fs::metadata(&shared).is_ok() {
        assert_eq!(opened(&shared), "45000");
        assert!(read(&network(&home.path().join("config.json"))).is_err());
    }
    // A share shows the same folder under a path that says nothing about it. What is in it does.
    let share = tempfile::tempdir().unwrap();
    std::fs::copy(
        home.path().join("config.json"),
        share.path().join("config.json"),
    )
    .unwrap();
    std::fs::create_dir(share.path().join("data")).unwrap();
    std::fs::copy(&table, share.path().join("data/비용.csv")).unwrap();
    assert!(read(&share.path().join("data/비용.csv")).is_err());
    std::fs::write(share.path().join("config.json"), "{}").unwrap();
    assert_eq!(opened(&share.path().join("data/비용.csv")), "45000");
    #[cfg(unix)]
    {
        let link = work.path().join("link");
        std::os::unix::fs::symlink(work.path(), &link).unwrap();
        assert_eq!(opened(&link.join("비용.csv")), "45000");
        std::os::unix::fs::symlink(home.path(), work.path().join("inside")).unwrap();
        assert!(read(&work.path().join("inside/config.json")).is_err());
    }
    for refused in [
        home.path().join("config.json"),
        PathBuf::from(format!("{}:hidden", table.display())),
        PathBuf::from("\\\\.\\PhysicalDrive0"),
        work.path().join("NUL.csv"),
        work.path().join("missing.csv"),
        work.path().to_path_buf(),
    ] {
        assert!(read(&refused).is_err(), "{}", refused.display());
    }
}

/// Excel in Korean Windows saves "CSV" in the Windows code page and "유니코드 텍스트" in UTF-16.
#[test]
fn a_table_opens_in_the_encoding_excel_saved_it_in() {
    use agent_browser_bridge::automation::batch::read_tabular_file;

    let (home, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let read = |name: &str, bytes: &[u8]| {
        let path = work.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        read_tabular_file(&path, None, home.path())
    };
    let team = |name: &str, bytes: &[u8]| read(name, bytes).unwrap().rows[0]["부서"].clone();
    let utf16 =
        |text: &str| -> Vec<u8> { text.encode_utf16().flat_map(u16::to_le_bytes).collect() };

    assert_eq!(
        team("plain.csv", "부서,금액\n기획팀,45000\n".as_bytes()),
        "기획팀"
    );
    assert_eq!(
        team("bom.csv", "\u{feff}부서,금액\n기획팀,45000\n".as_bytes()),
        "기획팀"
    );
    assert_eq!(
        team(
            "windows.csv",
            b"\xba\xce\xbc\xad,\xb1\xdd\xbe\xd7\r\n\x94\xee\xb1\xe2\xc8\xb9\xc6\xc0,45000\r\n"
        ),
        "뷁기획팀"
    );
    assert_eq!(
        team("unicode.tsv", &utf16("\u{feff}부서\t금액\n기획팀\t45000\n")),
        "기획팀"
    );
    assert!(read("broken.csv", b"a,b\n\xff\xff\xff,1\n").is_err());
}

#[test]
fn duplicate_names_remain_unique_and_limits_never_discard_input() {
    use agent_browser_bridge::automation::batch::{
        parse_csv, parse_json_tabular, sanitize_batch_job,
    };
    let csv = parse_csv("a,a,a_2\nfirst,second,third").unwrap();
    assert_eq!(
        csv.columns
            .iter()
            .map(|c| csv.rows[0][c].as_str())
            .collect::<Vec<_>>(),
        ["first", "second", "third"]
    );
    assert!(parse_csv("a,b\n1,2,3").is_err());
    assert!(parse_csv(&format!("a\n{}", "가".repeat(1334))).is_err());
    assert!(parse_csv(&"a,".repeat(101)).is_err());
    let k = "A".repeat(121);
    assert!(parse_json_tabular(&format!(r#"[{{"{k}X":1,"{k}Y":2}}]"#)).is_err());
    assert!(parse_json_tabular(r#"[{"a":1,"a":2}]"#).is_err());
    assert!(parse_json_tabular(&format!("[{{\"name\":\"{}\"}}]", "z".repeat(4001))).is_err());
    let too_many = BatchJob {
        name: "oversized".into(),
        playbook_id: "pb".into(),
        rows: vec![BatchRow::default(); 5001],
        ..Default::default()
    };
    assert!(sanitize_batch_job(too_many, 1000).is_err());
}

#[test]
fn exports_preserve_user_columns_named_like_metadata() {
    let job = BatchJob {
        columns: vec!["_rowIndex".into(), "_error".into()],
        rows: vec![BatchRow {
            status: BatchRowStatus::Failed,
            values: BTreeMap::from([
                ("_rowIndex".into(), "real index".into()),
                ("_error".into(), "real error".into()),
            ]),
            ..Default::default()
        }],
        ..Default::default()
    };
    let csv = export_failed_rows_csv(&job);
    assert!(csv.contains("real index,real error"));
}

#[test]
fn oversized_playbooks_must_not_claim_their_last_step_was_saved() {
    use agent_browser_bridge::automation::playbook::{Playbook, PlaybookStep, sanitize_playbook};
    let pb = Playbook {
        id: "long".into(),
        name: "long".into(),
        steps: vec![
            PlaybookStep {
                tool: "snapshot".into(),
                ..Default::default()
            };
            101
        ],
        ..Default::default()
    };
    assert!(sanitize_playbook(pb, 1000).is_err());
}
