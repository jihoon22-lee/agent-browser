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
        dedicated_profile_id: None,
        run_count: 0,
        created_at: base,
        updated_at: base,
    };

    // Disconnected Chrome -> zero executions.
    let mut jobs = vec![
        make_job("skip-job", MissedPolicy::Skip, base),
        make_job("run-job", MissedPolicy::RunOnce, base),
    ];
    let waiting = jobs.clone();
    let now = base + 600_000;
    let offline_actions = evaluate_due_schedules(&mut jobs, now, None);
    assert!(offline_actions.is_empty());

    // Reconnected 10 minutes late -> Skip skips, RunOnce runs once as late.
    let online_actions = evaluate_due_schedules(&mut jobs, now, Some(now));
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
    assert!(jobs[0].next_due_at.unwrap() > now);

    // Chrome was there when they were due and they only waited for their turn: nothing was missed.
    let mut jobs = waiting;
    let late = |id: &str| ScheduleAction::Run {
        job_id: id.into(),
        late: true,
    };
    assert_eq!(
        evaluate_due_schedules(&mut jobs, now, Some(base - 60_000)),
        [late("skip-job"), late("run-job")]
    );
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
            variables: BTreeMap::new(),
            allow_unattended_write: false,
            session_isolation: SessionIsolation::Dedicated,
            last_checked_at: None,
            last_changed_at: None,
            last_status: String::new(),
            last_summary: String::new(),
            recent_events: vec![],
            dedicated_session_id: None,
            dedicated_profile_id: None,
            pending_change: None,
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

#[test]
fn a_run_that_waits_for_the_user_counts_once() {
    use agent_browser_bridge::automation::handoff::{HandoffPause, HandoffReason};
    let dir = tempfile::tempdir().unwrap();
    let mgr = AutomationManager::new(dir.path().to_path_buf());
    let notify = |handoff: Option<String>| {
        mgr.push_inbox_item(
            "schedule", "알림", "내용", "warn", None, None, None, handoff, None, None,
        )
        .unwrap()
    };
    let pause = mgr
        .record_handoff(HandoffPause {
            reason: HandoffReason::LoginRedirect,
            ..serde_json::from_value(json!({
                "id": "wait-1", "reason": "login_redirect", "title": "로그인", "detail": "", "createdAt": 1
            }))
            .unwrap()
        })
        .unwrap();
    notify(Some(pause.id.clone()));
    notify(None);
    // The pause itself says that it waits; its line in the records is no second thing to do.
    assert_eq!(mgr.attention().unwrap(), (1, 1));
    mgr.resolve_handoff(&pause.id).unwrap();
    assert_eq!(mgr.attention().unwrap(), (1, 0));
    mgr.mark_inbox_read(None).unwrap();
    assert_eq!(mgr.attention().unwrap(), (0, 0));
}

#[test]
fn schedule_trigger_camel_case_wire_format_and_cron_hardening() {
    use agent_browser_bridge::automation::cron::{ScheduleTrigger, next_due_ms, validate_trigger};

    // CamelCase wire format sent by Extension must deserialize `atMs` and `tzOffsetMinutes`.
    let at_val: ScheduleTrigger =
        serde_json::from_value(json!({"type": "at", "atMs": 1_800_000_000_000u64})).unwrap();
    assert_eq!(
        at_val,
        ScheduleTrigger::At {
            at_ms: 1_800_000_000_000
        }
    );

    let cron_val: ScheduleTrigger = serde_json::from_value(json!({
        "type": "cron",
        "expr": "0 9 * * 1-5",
        "tzOffsetMinutes": 540
    }))
    .unwrap();
    assert_eq!(
        cron_val,
        ScheduleTrigger::Cron {
            expr: "0 9 * * 1-5".into(),
            tz_offset_minutes: 540
        }
    );
    // 2026-12-23T23:59:00Z = 2026-12-24 08:59 KST (Thursday) -> next 09:00 KST is 2026-12-24T00:00:00Z!
    let just_before_kst_9am: u64 = 1_798_070_340_000;
    let due = next_due_ms(&cron_val, just_before_kst_9am)
        .unwrap()
        .unwrap();
    assert_eq!(due, 1_798_070_400_000);

    // Huge step must fail validation instead of panicking/wrapping on overflow.
    assert!(
        validate_trigger(&ScheduleTrigger::Cron {
            expr: "1-2/18446744073709551615 * * * *".into(),
            tz_offset_minutes: 0
        })
        .is_err()
    );

    // Impossible date Feb 31 must fail validation instead of spinning 527,040 iterations.
    assert!(
        validate_trigger(&ScheduleTrigger::Cron {
            expr: "0 9 31 2 *".into(),
            tz_offset_minutes: 0
        })
        .is_err()
    );

    // N/S step syntax (5/15 -> 5, 20, 35, 50).
    let step_trig = ScheduleTrigger::Cron {
        expr: "5/15 * * * *".into(),
        tz_offset_minutes: 0,
    };
    let at_min_6 = 1_798_070_400_000 + 6 * 60_000;
    let next_step = next_due_ms(&step_trig, at_min_6).unwrap().unwrap();
    assert_eq!(next_step, 1_798_070_400_000 + 20 * 60_000);

    // Leap-year Feb 29 resolves within 8 years (2026 -> 2028-02-29 09:00 UTC).
    let feb29 = ScheduleTrigger::Cron {
        expr: "0 9 29 2 *".into(),
        tz_offset_minutes: 0,
    };
    let due_feb29 = next_due_ms(&feb29, 1_798_070_400_000).unwrap();
    assert!(
        due_feb29.is_some(),
        "Feb 29 schedule must resolve in next leap year"
    );
}

#[test]
fn deferred_actions_reject_truncated_destinations_instructions_and_duplicate_vars() {
    use agent_browser_bridge::automation::{
        playbook::{Playbook, sanitize_playbook},
        scheduler::{sanitize_schedule, sanitize_watch},
        site_notes::{SiteNote, sanitize_site_note},
    };
    let job = |vars: serde_json::Value| {
        let input = json!({"id":"s","name":"test","trigger":{"type":"every","minutes":15},
            "variables": vars, "prompt":"fixture"});
        serde_json::from_value::<ScheduleJob>(input).unwrap()
    };
    let mut exact = job(json!({"sku": "a".repeat(1000)}));
    exact.prompt = "X".repeat(4000);
    assert_eq!(
        sanitize_schedule(exact.clone(), 1).unwrap().variables["sku"].len(),
        1000
    );
    exact.prompt.push('가');
    assert!(sanitize_schedule(exact, 1).is_err());
    for vars in [
        json!({"name":"a", " name ":"b"}),
        json!({"order":"가".repeat(334)}),
        json!({"":"a"}),
        json!({("x".repeat(65)):"a"}),
        json!(
            (0..51)
                .map(|i| (i.to_string(), "value"))
                .collect::<BTreeMap<_, _>>()
        ),
    ] {
        assert!(sanitize_schedule(job(vars), 1).is_err());
    }
    let mut bad_profile = job(json!({}));
    bad_profile.profile_id = Some("p".repeat(81));
    assert!(sanitize_schedule(bad_profile, 1).is_err());
    let long_url = format!("https://fixture.test/{}", "x".repeat(2001));
    let watch: PageWatch =
        serde_json::from_value(json!({"id":"w","name":"test","url":long_url})).unwrap();
    assert!(sanitize_watch(watch, 1).is_err());
    let pb = Playbook {
        id: "p".into(),
        name: "test".into(),
        start_url: long_url.clone(),
        ..Default::default()
    };
    assert!(sanitize_playbook(pb, 1).is_err());
    let note = SiteNote {
        id: "n".into(),
        title: "note".into(),
        notes: "sample".into(),
        origin: "https://fixture.test".into(),
        url_pattern: Some(long_url),
        approved_by_user: true,
        ..Default::default()
    };
    assert!(sanitize_site_note(note, 1).is_err());
}

#[test]
fn an_invalid_watch_condition_cannot_be_saved_as_a_working_rule() {
    use agent_browser_bridge::automation::scheduler::sanitize_watch;
    for condition in [
        json!({"kind":"keyword_added","keyword":"  "}),
        json!({"kind":"number_threshold","label":"Count","operator":">=","threshold":"oops"}),
        json!({"kind":"unknown"}),
    ] {
        let watch: PageWatch = serde_json::from_value(
            json!({"id":"w","name":"test","url":"https://fixture.test/","condition":condition}),
        )
        .unwrap();
        assert!(sanitize_watch(watch, 1).is_err());
    }
}
