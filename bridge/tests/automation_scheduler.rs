use agent_browser_bridge::automation::{
    AutomationManager,
    cron::{ScheduleTrigger, next_due_ms, validate_trigger},
    scheduler::{
        MissedPolicy, PageWatch, ScheduleAction, ScheduleJob, SessionIsolation,
        evaluate_due_schedules,
    },
};
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn cron_every_and_at_evaluators_compute_exact_next_due_times() {
    // 2026-12-24 00:00:00 UTC (Thursday) -> in KST (+540m) it is 09:00 KST.
    // Using 2026-12-23T23:55:00Z = 1798070100000 ms (08:55 KST Thu).
    let base_utc_ms: u64 = 1_798_070_100_000;
    let trigger = ScheduleTrigger::Cron {
        expr: "0 9 * * 1-5".into(),
        tz_offset_minutes: 540,
    };
    let next = next_due_ms(&trigger, base_utc_ms).unwrap().unwrap();
    // 5 minutes later = 09:00 KST (00:00 UTC).
    assert_eq!(next - base_utc_ms, 5 * 60_000);

    // Invalid cron expressions are rejected cleanly.
    assert!(
        validate_trigger(&ScheduleTrigger::Cron {
            expr: "0 9 * *".into(),
            tz_offset_minutes: 0
        })
        .is_err()
    );
    assert!(validate_trigger(&ScheduleTrigger::Every { minutes: 0 }).is_err());

    // Every 15 minutes
    let every = ScheduleTrigger::Every { minutes: 15 };
    assert_eq!(
        next_due_ms(&every, 1_000_000).unwrap(),
        Some(1_000_000 + 15 * 60_000)
    );

    // One-shot At in the past returns None
    assert_eq!(
        next_due_ms(&ScheduleTrigger::At { at_ms: 500 }, 1000).unwrap(),
        None
    );
}

#[test]
fn scheduler_respects_chrome_connection_and_missed_run_policies() {
    let base = 1_700_000_000_000u64;
    let make_job = |id: &str, policy: MissedPolicy, due: u64| ScheduleJob {
        id: id.into(),
        name: id.into(),
        enabled: true,
        trigger: ScheduleTrigger::Every { minutes: 30 },
        missed_policy: policy,
        session_isolation: SessionIsolation::PerRun,
        profile_id: Some("p1".into()),
        playbook_id: Some("pb1".into()),
        prompt: String::new(),
        variables: BTreeMap::new(),
        allow_unattended_write: false,
        next_due_at: Some(due),
        last_run_at: None,
        last_status: String::new(),
        last_summary: String::new(),
        dedicated_session_id: None,
        run_count: 0,
        created_at: base,
        updated_at: base,
    };

    // Disconnected Chrome -> zero executions.
    let mut jobs = vec![
        make_job("skip-job", MissedPolicy::Skip, base),
        make_job("run-job", MissedPolicy::RunOnce, base),
    ];
    let offline_actions = evaluate_due_schedules(&mut jobs, base + 600_000, false);
    assert!(offline_actions.is_empty());

    // Reconnected 10 minutes late -> Skip skips, RunOnce runs once as late.
    let online_actions = evaluate_due_schedules(&mut jobs, base + 600_000, true);
    assert_eq!(online_actions.len(), 2);
    assert_eq!(
        online_actions[0],
        ScheduleAction::SkippedMissed {
            job_id: "skip-job".into(),
            due_at: base,
        }
    );
    assert_eq!(
        online_actions[1],
        ScheduleAction::Run {
            job_id: "run-job".into(),
            late: true,
        }
    );
    assert_eq!(jobs[0].run_count, 0);
    assert_eq!(jobs[1].run_count, 1);
    assert!(jobs[0].next_due_at.unwrap() > base + 600_000);
}

#[test]
fn watch_and_inbox_persistence_and_read_tracking() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());

    let watch = mgr
        .save_watch(PageWatch {
            id: "notice-watch".into(),
            name: "공지 감시".into(),
            enabled: true,
            url: "https://portal.example.com/notices".into(),
            interval_minutes: 10,
            condition: json!({"kind": "keyword_added", "keyword": "긴급"}),
            profile_id: None,
            playbook_id: None,
            prompt: "요약해줘".into(),
            session_isolation: SessionIsolation::Dedicated,
            last_checked_at: None,
            last_changed_at: None,
            last_status: String::new(),
            last_summary: String::new(),
            trigger_count: 0,
            created_at: 0,
            updated_at: 0,
        })
        .unwrap();
    assert_eq!(watch.id, "notice-watch");
    assert_eq!(mgr.list_watches().unwrap().len(), 1);

    let item = mgr
        .push_inbox_item(
            "watch",
            "변화 감지",
            "긴급 공지가 추가됨",
            "info",
            Some(12),
            Some("https://portal.example.com/notices".into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    assert!(!item.read);
    assert_eq!(mgr.mark_inbox_read(Some(&item.id)).unwrap(), 1);
    assert!(mgr.list_inbox().unwrap()[0].read);
}
