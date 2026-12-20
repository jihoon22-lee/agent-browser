//! `browser_batch` and `find` against a fake browser that answers each command.
use super::*;
use crate::rpc::{Envelope, parse_envelope};
use crate::server::router::{SEPARATE_TURN, call_tool, call_tool_as};
use std::sync::Arc;

type Answer = Option<(Duration, Result<Value, RpcError>)>;
fn now(value: Value) -> Answer {
    Some((Duration::ZERO, Ok(value)))
}
fn fails(code: ErrorCode, message: &str) -> Answer {
    Some((
        Duration::ZERO,
        Err(RpcError::new(code, Retry::Safe, message)),
    ))
}

/// A page as one snapshot lists it, one element array per frame.
fn listed(frames: Value) -> Value {
    let frames: Vec<Value> = frames.as_array().unwrap().iter().enumerate().map(|(id, elements)| json!({"frameId": id, "elements": elements, "elementsTruncated": false, "limits": []})).collect();
    json!({"tabId": 1, "frames": frames, "framesTruncated": false, "frameErrors": []})
}
fn form() -> Value {
    listed(json!([[
        {"ref":"s1f0e1","role":"textbox","name":"이름","tag":"input"},
        {"ref":"s1f0e2","role":"checkbox","name":"약관 동의","tag":"input"},
        {"ref":"s1f0e3","role":"combobox","name":"크기","tag":"select"},
        {"ref":"s1f0e4","role":"button","name":"저장","tag":"button"},
        {"ref":"s1f0e5","role":"link","name":"다음","tag":"a"},
        {"ref":"s1f0e6","role":"button","name":"삭제","tag":"button","context":"A-1"},
        {"ref":"s1f0e7","role":"button","name":"삭제","tag":"button","context":"A-2"},
    ], [
        {"ref":"s1f1e1","role":"textbox","name":"카드 번호","tag":"input"},
    ]]))
}
/// The batch's own element listing, as opposed to a snapshot step or the attached snapshot.
fn is_listing(method: &str, params: &Value) -> bool {
    method == "browser.snapshot" && params["maxChars"] == 200
}

struct Run {
    outcome: ToolOutcome,
    sent: Vec<(String, Value)>,
    state: Arc<ServerState>,
    op: String,
}

/// Runs one call against a fake browser that answers each command as `answer` says (None: never).
async fn drive(
    call: impl FnOnce(Arc<ServerState>, String) -> tokio::task::JoinHandle<ToolOutcome>,
    mut answer: impl FnMut(&ServerState, &str, &str, &Value) -> Answer,
) -> Run {
    let home = tempfile::tempdir().unwrap();
    let state = Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap().id;
    let mut task = call(state.clone(), op.clone());
    let mut sent = vec![];
    let outcome = loop {
        tokio::select! {
            done = &mut task => break done.unwrap(),
            Some(text) = rx.recv() => {
                let Ok(Envelope::Req { id, method, params, .. }) = parse_envelope(&text) else { continue };
                if method == "browser.cancel" { continue; }
                sent.push((method.clone(), params.clone()));
                let Some((delay, result)) = answer(&state, &op, &method, &params) else { continue };
                let reply = match result { Ok(value) => Envelope::ok(id, value), Err(error) => Envelope::err(id, error) };
                if delay.is_zero() { state.registry.handle_response(conn, reply); } else {
                    let state = state.clone();
                    tokio::spawn(async move { tokio::time::sleep(delay).await; state.registry.handle_response(conn, reply); });
                }
            }
        }
    };
    Run {
        outcome,
        sent,
        state,
        op,
    }
}
async fn batch(
    steps: Value,
    answer: impl FnMut(&ServerState, &str, &str, &Value) -> Answer,
) -> Run {
    drive(
        move |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_batch",
                    json!({"operationId": op, "steps": steps}),
                )
                .await
            })
        },
        answer,
    )
    .await
}
async fn batch_within(
    steps: Value,
    limits: Limits,
    answer: impl FnMut(&ServerState, &str, &str, &Value) -> Answer,
) -> Run {
    drive(
        move |state, op| {
            tokio::spawn(async move {
                run_batch_within(
                    &state,
                    &Caller::default(),
                    &json!({"operationId": op, "steps": steps}),
                    limits,
                )
                .await
            })
        },
        answer,
    )
    .await
}
fn methods(run: &Run) -> Vec<&str> {
    run.sent.iter().map(|(method, _)| method.as_str()).collect()
}

#[tokio::test]
async fn a_form_filled_by_name_reads_the_page_once() {
    let run = batch(
        json!([
            {"tool":"fill","find":"이름","text":"홍길동"},
            {"tool":"select","find":"약관 동의","checked":true},
            {"tool":"select","find":"크기","option":"보통"},
            {"tool":"fill","find":"카드 번호","text":"1234"},
            {"tool":"click","find":"저장"},
        ]),
        |_, _, method, params| match method {
            "browser.snapshot" if is_listing(method, params) => now(form()),
            "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"saved"})),
            "browser.click" => now(json!({"executed":true,"verified":{"domChanged":true}})),
            _ => now(json!({"executed":true,"verified":{}})),
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        [
            "browser.snapshot",
            "browser.fill",
            "browser.select",
            "browser.select",
            "browser.fill",
            "browser.click",
            "browser.snapshot"
        ]
    );
    let refs: Vec<&Value> = run.sent[1..6]
        .iter()
        .map(|(_, params)| &params["ref"])
        .collect();
    assert_eq!(
        refs,
        ["s1f0e1", "s1f0e2", "s1f0e3", "s1f1e1", "s1f0e4"],
        "the matching element, in whichever frame"
    );
    assert!(
        run.sent
            .iter()
            .all(|(_, params)| params.get("find").is_none()),
        "find never reaches the browser"
    );
    assert_eq!(
        run.outcome.data["steps"][3]["resolved"],
        json!({"ref":"s1f1e1","role":"textbox","name":"카드 번호"})
    );
    assert_eq!(
        run.outcome.data["snapshot"]["text"], "saved",
        "the click changed the page"
    );
    assert_eq!(
        run.outcome.verified,
        json!({"completed":5,"total":5,"pageChanged":true})
    );
    let last = run.state.timeline.entries().into_iter().last().unwrap();
    assert!(
        last.summary
            .contains("steps=5 (fill,select,select,fill,click)"),
        "{}",
        last.summary
    );
}

#[tokio::test]
async fn an_ambiguous_name_runs_nothing_and_offers_candidates() {
    let run = batch(
        json!([{"tool":"click","find":"삭제"},{"tool":"click","find":"저장"}]),
        |_, _, _, _| now(form()),
    )
    .await;
    assert!(!run.outcome.ok);
    let error = run.outcome.error.as_ref().unwrap();
    assert_eq!(
        (error.code, error.retry, run.outcome.executed),
        (ErrorCode::ElementNotFound, Retry::Safe, Executed::No)
    );
    assert_eq!(
        error.details["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["context"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["A-1", "A-2"]
    );
    assert_eq!(
        methods(&run),
        ["browser.snapshot"],
        "nothing clicked, and nothing changed to snapshot"
    );
    assert_eq!(run.outcome.verified["completed"], 1);
}

#[tokio::test]
async fn a_resolved_ref_gone_stale_is_resolved_again_and_tried_once_more() {
    let mut clicks = 0;
    let run = batch(
        json!([{"tool":"click","find":"저장"}]),
        move |_, _, method, _| match method {
            "browser.snapshot" => now(form()),
            _ => {
                clicks += 1;
                if clicks == 1 {
                    fails(ErrorCode::StaleElement, "stale")
                } else {
                    now(json!({"executed":true,"verified":{}}))
                }
            }
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        [
            "browser.snapshot",
            "browser.click",
            "browser.snapshot",
            "browser.click"
        ]
    );
    let twice = batch(
        json!([{"tool":"click","find":"저장"}]),
        |_, _, method, _| {
            if method == "browser.click" {
                fails(ErrorCode::StaleElement, "stale")
            } else {
                now(form())
            }
        },
    )
    .await;
    assert_eq!(
        methods(&twice),
        [
            "browser.snapshot",
            "browser.click",
            "browser.snapshot",
            "browser.click",
            "browser.snapshot"
        ],
        "one retry, then the stale result with a snapshot"
    );
    assert!(!twice.outcome.ok && twice.outcome.data["snapshot"].is_object());
}

#[tokio::test]
async fn a_cut_listing_falls_back_to_a_query_for_the_name() {
    let run = batch(
        json!([{"tool":"click","find":"마지막 버튼"}]),
        |_, _, method, params| match method {
            "browser.snapshot" if params["query"].is_string() => now(listed(
                json!([[{"ref":"s2f0e1","role":"button","name":"마지막 버튼","tag":"button"}]]),
            )),
            "browser.snapshot" => {
                let mut page = form();
                page["frames"][0]["elementsTruncated"] = json!(true);
                now(page)
            }
            _ => now(json!({"executed":true,"verified":{}})),
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        ["browser.snapshot", "browser.snapshot", "browser.click"]
    );
    assert_eq!(run.sent[1].1["query"], "마지막 버튼");
    assert_eq!(run.sent[2].1["ref"], "s2f0e1");
}

#[tokio::test]
async fn a_kept_listing_is_read_again_when_it_does_not_name_the_target() {
    // Choosing an option may reveal a field the first listing did not have.
    let mut reads = 0;
    let run = batch(json!([{"tool":"select","find":"크기","option":"직접 입력"},{"tool":"fill","find":"직접 입력 크기","text":"42"}]), move |_, _, method, _| match method {
        "browser.snapshot" => {
            reads += 1;
            let mut page = form();
            if reads > 1 { page["frames"][0]["elements"].as_array_mut().unwrap().push(json!({"ref":"s3f0e9","role":"textbox","name":"직접 입력 크기","tag":"input"})); }
            now(page)
        }
        _ => now(json!({"executed":true,"verified":{}})),
    }).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        [
            "browser.snapshot",
            "browser.select",
            "browser.snapshot",
            "browser.fill"
        ]
    );
    assert_eq!(run.sent[3].1["ref"], "s3f0e9");
}

#[tokio::test]
async fn a_flow_goes_on_across_a_page_change_with_named_targets_and_reads() {
    let run = batch(
        json!([
            {"tool":"click","find":"다음"},
            {"tool":"wait","text":"2쪽"},
            {"tool":"extract","kind":"text"},
            {"tool":"click","find":"저장"},
        ]),
        |_, _, method, params| match method {
            "browser.snapshot" if is_listing(method, params) => now(form()),
            "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"page 2"})),
            "browser.click" => now(json!({"executed":true,"verified":{"urlChanged":true}})),
            "browser.wait" => now(json!({"matched":"text"})),
            "browser.extract" => now(json!({"text":"2쪽 본문"})),
            other => panic!("{other}"),
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        [
            "browser.snapshot",
            "browser.click",
            "browser.wait",
            "browser.extract",
            "browser.snapshot",
            "browser.click",
            "browser.snapshot"
        ],
        "the listing is read again on the new page"
    );
    let steps = &run.outcome.data["steps"];
    assert_eq!(steps[1]["data"], json!({"matched":"text"}));
    assert_eq!(steps[2]["data"]["text"], "2쪽 본문");
    assert!(
        steps[0].get("data").is_none() && steps[3].get("data").is_none(),
        "an action's answer is in verified"
    );
    assert_eq!(run.outcome.data["snapshot"]["text"], "page 2");
}

#[tokio::test]
async fn a_ref_after_a_page_change_stops_the_batch_with_the_new_page() {
    let run = batch(json!([{"tool":"click","find":"다음"},{"tool":"fill","find":"이름","text":"a"},{"tool":"click","ref":"s1f0e4"},{"tool":"click","find":"저장"}]), |_, _, method, params| match method {
        "browser.snapshot" if is_listing(method, params) => now(form()),
        "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"page 2"})),
        "browser.click" => now(json!({"executed":true,"verified":{"urlChanged":true}})),
        _ => now(json!({"executed":true,"verified":{}})),
    }).await;
    assert!(run.outcome.ok);
    assert_eq!(
        methods(&run),
        [
            "browser.snapshot",
            "browser.click",
            "browser.snapshot",
            "browser.fill",
            "browser.snapshot"
        ]
    );
    assert_eq!(
        run.outcome.verified,
        json!({"completed":2,"total":4,"pageChanged":true,"stopped":"pageChanged"})
    );
    assert!(
        run.outcome.data["note"]
            .as_str()
            .unwrap()
            .contains("Steps 3-4 did not run"),
        "{}",
        run.outcome.data["note"]
    );
    assert_eq!(run.outcome.data["snapshot"]["text"], "page 2");
    // Other ways to name an element seen before the batch stop it too.
    for step in [
        json!({"tool":"scroll","direction":"down","ref":"s1f0e1"}),
        json!({"tool":"wait","refGone":"s1f0e1"}),
        json!({"tool":"extract","kind":"table","ref":"s1f0e1"}),
    ] {
        let run = batch(
            json!([{"tool":"navigate","url":"https://example.test/2"}, step]),
            |_, _, method, _| {
                if method == "browser.navigate" {
                    now(json!({"url":"https://example.test/2"}))
                } else {
                    now(json!({"tabId":1,"frames":[]}))
                }
            },
        )
        .await;
        assert_eq!(methods(&run), ["browser.navigate", "browser.snapshot"]);
        assert_eq!(run.outcome.verified["stopped"], "pageChanged");
    }
}

#[tokio::test]
async fn a_snapshot_step_after_the_last_change_is_the_one_snapshot() {
    let run = batch(
        json!([{"tool":"navigate","url":"https://example.test/2"},{"tool":"snapshot"}]),
        |_, _, method, _| match method {
            "browser.navigate" => now(json!({"url":"https://example.test/2"})),
            _ => now(json!({"tabId":1,"frames":[],"text":"read by the step"})),
        },
    )
    .await;
    assert!(run.outcome.ok);
    assert_eq!(
        methods(&run),
        ["browser.navigate", "browser.snapshot"],
        "no second snapshot"
    );
    assert_eq!(
        (
            run.sent[1].1["maxChars"].as_u64(),
            run.sent[1].1["maxElements"].as_u64()
        ),
        (Some(1500), Some(40)),
        "{}",
        run.sent[1].1
    );
    assert_eq!(
        run.outcome.data["steps"][0]["data"]["url"],
        "https://example.test/2"
    );
    assert_eq!(
        run.outcome.data["steps"][1]["data"]["text"],
        "read by the step"
    );
    assert!(
        run.outcome.data.get("snapshot").is_none() && run.outcome.data.get("text").is_none(),
        "a read's data is not copied to the top"
    );
    let sized = batch(
        json!([{"tool":"snapshot","maxChars":5000}]),
        |_, _, _, _| now(json!({"tabId":1,"frames":[]})),
    )
    .await;
    assert!(sized.sent[0].1["maxChars"] == 5000 && sized.sent[0].1.get("maxElements").is_none());
    let unchanged = batch(
        json!([{"tool":"fill","ref":"s1f0e1","text":"a"},{"tool":"scroll","direction":"down"}]),
        |_, _, _, _| now(json!({"executed":true,"verified":{}})),
    )
    .await;
    assert_eq!(
        methods(&unchanged),
        ["browser.fill", "browser.scroll"],
        "nothing changed: no snapshot"
    );
    assert_eq!(unchanged.outcome.verified["pageChanged"], false);
}

#[tokio::test]
async fn step_data_past_the_output_limit_is_left_out_and_the_batch_stops() {
    let big = "가".repeat(7_000); // 21 KB as UTF-8
    let run = batch(json!([{"tool":"extract","kind":"text"},{"tool":"extract","kind":"text"},{"tool":"click","ref":"s1f0e4"}]), move |_, _, _, _| now(json!({"text": big}))).await;
    assert!(run.outcome.ok);
    assert_eq!(methods(&run), ["browser.extract", "browser.extract"]);
    assert_eq!(run.outcome.verified["stopped"], "outputLimit");
    assert_eq!(run.outcome.data["steps"][1]["data"]["omitted"], true);
    assert!(
        run.outcome.data["steps"][1]["data"]["bytes"]
            .as_u64()
            .unwrap()
            > 20_000
    );
    assert!(
        run.outcome.data["note"]
            .as_str()
            .unwrap()
            .contains("own call")
    );
    let value = serde_json::to_value(&run.outcome).unwrap();
    assert_eq!(
        crate::mcp::bounded_text("browser_batch", &value).0,
        value.to_string(),
        "the batch result reaches the model as it is"
    );
}

#[tokio::test]
async fn the_largest_result_fits_the_mcp_text_limit() {
    // Step data just under the limit, then an attached snapshot at its size: 1500 characters and 40 elements.
    let attached = json!({"tabId":1,"frames":[{"text":{"content":"나".repeat(1_500)}, "elements": (0..40).map(|i| json!({"ref":format!("s9f0e{i}"),"role":"button","name":"버".repeat(20),"tag":"button","context":"맥".repeat(20)})).collect::<Vec<_>>()}]});
    let big = "가".repeat(8_400);
    let run = batch(json!([{"tool":"navigate","url":"https://example.test/"},{"tool":"extract","kind":"text"},{"tool":"click","find":"저장"}]), move |_, _, method, params| match method {
        "browser.extract" => now(json!({"text": big})),
        "browser.navigate" => now(json!({"url":"https://example.test/"})),
        "browser.snapshot" if is_listing(method, params) => now(form()),
        "browser.snapshot" => now(attached.clone()),
        _ => now(json!({"executed":true,"verified":{}})),
    }).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    let value = serde_json::to_value(&run.outcome).unwrap();
    assert!(
        value.to_string().len() <= crate::mcp::MAX_TOOL_TEXT_BYTES,
        "{} bytes",
        value.to_string().len()
    );
    assert_eq!(
        crate::mcp::bounded_text("browser_batch", &value).0,
        value.to_string()
    );
    assert!(
        run.outcome.data["snapshot"].is_object(),
        "{}",
        run.outcome.data["snapshotError"]
    );
    // A snapshot far larger (many frames) gives way to the steps' results.
    let huge = json!({"tabId":1,"frames":[{"text":{"content":"나".repeat(9_000)}}]});
    let big = "가".repeat(8_400);
    let run = batch(
        json!([{"tool":"navigate","url":"https://example.test/"},{"tool":"extract","kind":"text"}]),
        move |_, _, method, _| match method {
            "browser.extract" => now(json!({"text": big})),
            "browser.navigate" => now(json!({"url":"https://example.test/"})),
            _ => now(huge.clone()),
        },
    )
    .await;
    let value = serde_json::to_value(&run.outcome).unwrap();
    assert!(value.to_string().len() <= crate::mcp::MAX_TOOL_TEXT_BYTES);
    assert_eq!(
        crate::mcp::bounded_text("browser_batch", &value).0,
        value.to_string()
    );
    assert!(
        value["data"]["snapshot"].is_null() && value["data"]["snapshotError"]["tooLarge"] == true
    );
    assert_eq!(
        value["data"]["steps"][1]["data"]["text"]
            .as_str()
            .map(str::len),
        Some(25_200)
    );
}

#[tokio::test]
async fn no_step_starts_after_the_start_limit() {
    let limits = Limits {
        start_by: Duration::from_millis(50),
        budget: Duration::from_secs(5),
    };
    let run = batch_within(
        json!([{"tool":"scroll","direction":"down"},{"tool":"scroll","direction":"down"}]),
        limits,
        |_, _, _, _| {
            Some((
                Duration::from_millis(120),
                Ok(json!({"executed":true,"verified":{}})),
            ))
        },
    )
    .await;
    assert!(run.outcome.ok);
    assert_eq!(methods(&run), ["browser.scroll"]);
    assert_eq!(run.outcome.verified["stopped"], "time");
}

#[tokio::test]
async fn a_step_past_the_budget_is_stopped_and_may_have_run() {
    let limits = Limits {
        start_by: Duration::from_secs(10),
        budget: Duration::from_millis(200),
    };
    // A tab that never reports back: browser_tabs keeps its own wait, the batch does not.
    let started = std::time::Instant::now();
    let run = batch_within(
        json!([{"tool":"tabs","action":"new","url":"https://example.test/"}]),
        limits,
        |_, _, _, _| None,
    )
    .await;
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        (
            run.outcome.executed,
            run.outcome.error.as_ref().map(|e| e.code)
        ),
        (Executed::Unknown, Some(ErrorCode::ExecutionUnknown))
    );
    let waited = batch_within(
        json!([{"tool":"wait","text":"Ready","timeoutMs":30000}]),
        Limits {
            start_by: Duration::from_secs(10),
            budget: Duration::from_secs(5),
        },
        |_, _, _, _| now(json!({"matched":"text"})),
    )
    .await;
    assert!(
        waited.sent[0].1["timeoutMs"].as_u64().unwrap() <= 1500,
        "a wait gets what is left: {}",
        waited.sent[0].1
    );
}

#[test]
fn the_batch_and_its_snapshot_answer_inside_the_mcp_reply_window() {
    assert!(LIMITS.budget + OVERRUN + FOLLOW_UP_TIMEOUT < crate::mcp::client::REPLY_WAIT);
    // A tab step keeps its own wait; one starting at the last moment still answers in time.
    assert!(
        LIMITS.start_by + super::super::NAVIGATE_TIMEOUT + FOLLOW_UP_TIMEOUT
            < crate::mcp::client::REPLY_WAIT
    );
    const {
        assert!(
            STEP_DATA_BYTES + 10_000 <= crate::mcp::MAX_TOOL_TEXT_BYTES,
            "room for the steps' own fields and the attached snapshot"
        )
    };
}

#[tokio::test]
async fn release_ends_a_batch_only_as_its_last_step() {
    let early = batch(
        json!([{"tool":"tabs","action":"release"},{"tool":"snapshot"}]),
        |_, _, _, _| None,
    )
    .await;
    assert!(
        early
            .outcome
            .error
            .as_ref()
            .unwrap()
            .message
            .contains("last step")
    );
    assert!(early.sent.is_empty(), "nothing ran");
    let run = batch(json!([{"tool":"tabs","action":"list"}]), |_, _, _, _| None).await;
    assert_eq!(
        run.outcome.error.as_ref().unwrap().code,
        ErrorCode::InvalidParams
    );
    // An attach written as a step is a switch inside the batch's operation, to the tab it is on
    // unless the step names another.
    let run = batch(
        json!([{"tool":"tabs","action":"attach"},{"tool":"snapshot"}]),
        |_, _, method, _| match method {
            "browser.snapshot" => now(form()),
            "browser.tabs.get" => {
                now(json!({"tabId":1,"windowId":1,"url":"https://example.test/","attachable":true}))
            }
            _ => now(json!({"executed":true})),
        },
    )
    .await;
    assert!(
        run.outcome.ok,
        "{:?} sent {:?}",
        run.outcome.error, run.sent
    );
    let run = batch(
        json!([{"tool":"click","find":"저장"},{"tool":"tabs","action":"release"}]),
        |_, _, method, _| match method {
            "browser.snapshot" => now(form()),
            _ => now(json!({"executed":true,"verified":{"domChanged":true}})),
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        ["browser.snapshot", "browser.click"],
        "no snapshot of a released operation"
    );
    assert_eq!(run.outcome.data["released"], true);
    assert!(run.state.ops.check_active(&run.op).is_err());
}

#[tokio::test]
async fn a_close_step_is_never_offered_for_confirmation_and_stops_the_batch() {
    let run = drive(|state, op| tokio::spawn(async move {
        call_tool_as(&state, &Caller { elicit: true, ..Default::default() }, "browser_batch", json!({"operationId": op, "steps": [{"tool":"tabs","action":"close"},{"tool":"click","find":"저장"}]})).await
    }), |_, _, method, params| {
        assert!(params.get("mayConfirm").is_none() && params.get("userConfirmed").is_none(), "{method}: {params}");
        Some((Duration::ZERO, Err(RpcError::new(ErrorCode::ElementNotInteractable, Retry::Never, "This tab has edited input."))))
    }).await;
    assert!(!run.outcome.ok && run.outcome.confirmation.is_none());
    assert_eq!(methods(&run), ["browser.tabs.close"], "no later step ran");
    assert_eq!(run.outcome.executed, Executed::No);
}

#[tokio::test]
async fn a_page_the_user_handled_stops_the_batch_until_the_model_looks() {
    let run = batch(
        json!([{"tool":"click","ref":"s1f0e4"},{"tool":"click","find":"저장"}]),
        |state, op, method, _| match method {
            "browser.click" => {
                state.ops.pause(op, "A").unwrap();
                state.ops.resume(op, "A").unwrap();
                now(json!({"executed":true,"verified":{}}))
            }
            _ => now(json!({"tabId":1,"frames":[],"text":"as the user left it"})),
        },
    )
    .await;
    assert!(run.outcome.ok);
    assert_eq!(methods(&run), ["browser.click", "browser.snapshot"]);
    assert_eq!(run.outcome.verified["stopped"], "observe");
    assert_eq!(run.outcome.data["snapshot"]["text"], "as the user left it");
    assert!(
        !run.state
            .ops
            .check_active(&run.op)
            .unwrap()
            .needs_observation,
        "the attached snapshot is the look"
    );
}

/// The page needs the model's look, as after the user handed the browser back.
fn hand_back(state: &ServerState, op: &str) {
    state.ops.pause(op, "A").unwrap();
    state.ops.resume(op, "A").unwrap();
}
fn gate_set(run: &Run) -> bool {
    run.state
        .ops
        .check_active(&run.op)
        .unwrap()
        .needs_observation
}

#[tokio::test]
async fn a_snapshot_step_is_not_the_look_that_lets_a_later_step_write() {
    let run = drive(|state, op| tokio::spawn(async move {
        hand_back(&state, &op);
        call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"snapshot"},{"tool":"click","ref":"s1f0e4"}]})).await
    }), |_, _, method, _| match method { "browser.click" => now(json!({"executed":true,"verified":{}})), _ => now(json!({"tabId":1,"frames":[],"text":"page"})) }).await;
    assert_eq!(
        methods(&run),
        ["browser.snapshot", "browser.snapshot"],
        "the click never ran; the attached snapshot is what the model sees"
    );
    assert_eq!(run.outcome.verified["stopped"], "observe");
    assert!(run.outcome.data["snapshot"].is_object());
    assert!(
        !gate_set(&run),
        "the delivered attached snapshot is the look"
    );
}

#[tokio::test]
async fn a_delivered_snapshot_step_is_the_look_once_the_batch_answers() {
    let run = drive(|state, op| tokio::spawn(async move {
        hand_back(&state, &op);
        call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"extract","kind":"text"},{"tool":"snapshot"}]})).await
    }), |_, _, _, _| now(json!({"tabId":1,"frames":[],"text":"page"}))).await;
    assert!(run.outcome.ok);
    assert_eq!(methods(&run), ["browser.extract", "browser.snapshot"]);
    assert_eq!(
        run.outcome.verified["completed"], 2,
        "reads go on while the gate is set: {}",
        run.outcome.verified
    );
    assert!(
        run.outcome.data.get("snapshot").is_none(),
        "no attached snapshot: the step's is the one"
    );
    assert!(
        !gate_set(&run),
        "the model receives that snapshot in this result"
    );
}

#[tokio::test]
async fn a_snapshot_left_out_for_size_leaves_the_gate_set() {
    // A snapshot step whose data is replaced at the output limit.
    let big = "가".repeat(7_000);
    let run = drive(|state, op| tokio::spawn(async move {
        hand_back(&state, &op);
        call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"extract","kind":"text"},{"tool":"snapshot"}]})).await
    }), move |_, _, _, _| now(json!({"tabId":1,"frames":[],"text": big}))).await;
    assert_eq!(run.outcome.verified["stopped"], "outputLimit");
    assert_eq!(run.outcome.data["steps"][1]["data"]["omitted"], true);
    assert!(gate_set(&run), "the model never saw that snapshot");
    // An attached snapshot dropped because it did not fit beside the step results.
    let step = "가".repeat(8_400);
    let run = drive(|state, op| tokio::spawn(async move {
        hand_back(&state, &op);
        call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"extract","kind":"text"},{"tool":"click","ref":"s1f0e4"}]})).await
    }), move |_, _, method, _| match method {
        "browser.extract" => now(json!({"text": step})),
        _ => now(json!({"tabId":1,"frames":[{"text":{"content":"나".repeat(9_000)}}]})),
    }).await;
    assert_eq!(methods(&run), ["browser.extract", "browser.snapshot"]);
    assert!(
        run.outcome.data["snapshot"].is_null()
            && run.outcome.data["snapshotError"]["tooLarge"] == true
    );
    assert!(gate_set(&run), "a dropped snapshot is not the look");
}

#[tokio::test]
async fn a_tab_restored_by_a_close_step_is_shown_before_anything_writes_on_it() {
    let run = drive(|state, op| tokio::spawn(async move {
        state.ops.add_tab(&op, 2).unwrap(); state.ops.switch_tab(&op, 2).unwrap();
        call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"tabs","action":"close"},{"tool":"snapshot"},{"tool":"click","find":"저장"}]})).await
    }), |_, _, method, params| match method {
        "browser.tabs.close" => now(json!({"closed":true})),
        "browser.snapshot" => now(json!({"tabId": params["tabId"], "frames":[], "text":"restored"})),
        other => panic!("{other} must not run"),
    }).await;
    assert_eq!(
        methods(&run),
        ["browser.tabs.close", "browser.snapshot", "browser.snapshot"],
        "close, the snapshot step, the attached snapshot; no listing, no click"
    );
    assert_eq!(run.outcome.verified["stopped"], "observe");
    assert_eq!(run.state.ops.check_active(&run.op).unwrap().current_tab, 1);
}

#[tokio::test]
async fn the_find_listing_is_never_the_look() {
    // The user takes the browser while the listing is read: the write it resolved must not run.
    let run = batch(
        json!([{"tool":"click","find":"저장"}]),
        |state, op, method, params| match method {
            "browser.snapshot" if is_listing(method, params) => {
                hand_back(state, op);
                now(form())
            }
            "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"attached"})),
            other => panic!("{other} must not run"),
        },
    )
    .await;
    assert_eq!(
        run.outcome.error.as_ref().map(|e| e.code),
        Some(ErrorCode::StaleElement)
    );
    assert_eq!(
        methods(&run),
        ["browser.snapshot", "browser.snapshot"],
        "listing, then the attached snapshot"
    );
    assert!(!gate_set(&run), "only the attached snapshot lifted it");
}

#[tokio::test]
async fn a_single_call_reads_only_what_mentions_the_name_and_says_what_it_clicked() {
    let run = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_click",
                    json!({"operationId": op, "find": "저장"}),
                )
                .await
            })
        },
        |_, _, method, _| match method {
            "browser.snapshot" => now(form()),
            _ => now(json!({"executed":true,"verified":{}})),
        },
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(methods(&run), ["browser.snapshot", "browser.click"]);
    assert_eq!(run.sent[0].1["query"], "저장");
    assert!(
        run.sent[1].1["ref"] == "s1f0e4" && run.sent[1].1.get("find").is_none(),
        "{}",
        run.sent[1].1
    );
    assert_eq!(
        run.outcome.data["resolved"],
        json!({"ref":"s1f0e4","role":"button","name":"저장"})
    );
    let last = run.state.timeline.entries().into_iter().last().unwrap();
    assert!(
        last.summary.contains("find(2 chars)") && !last.summary.contains("저장"),
        "{}",
        last.summary
    );
}

/// The read for a single call lists only what mentions the name; when nothing does, the closest names
/// come from one unfiltered read. Nothing is clicked.
#[tokio::test]
async fn a_single_call_whose_name_matches_nothing_offers_the_closest_names() {
    let call = |state: Arc<ServerState>, op: String| {
        tokio::spawn(async move {
            call_tool(
                &state,
                "browser_click",
                json!({"operationId": op, "find": "저장 버튼"}),
            )
            .await
        })
    };
    let run = drive(call, |_, _, method, params| match method {
        "browser.snapshot" if params["query"].is_string() => now(listed(json!([[]]))),
        "browser.snapshot" => now(form()),
        other => panic!("{other} must not run"),
    })
    .await;
    let error = run.outcome.error.as_ref().unwrap();
    assert_eq!(
        (error.code, run.outcome.executed),
        (ErrorCode::ElementNotFound, Executed::No)
    );
    assert_eq!(methods(&run), ["browser.snapshot", "browser.snapshot"]);
    assert!(run.sent[1].1.get("query").is_none());
    assert_eq!(
        error.details["candidates"],
        json!([{"ref":"s1f0e4","role":"button","name":"저장"}])
    );
    assert!(
        error
            .message
            .ends_with("Closest names are in details.candidates."),
        "{}",
        error.message
    );
    // The unfiltered read failing leaves today's refusal.
    let failed = drive(call, |_, _, method, params| match method {
        "browser.snapshot" if params["query"].is_string() => now(listed(json!([[]]))),
        "browser.snapshot" => fails(ErrorCode::Timeout, "slow"),
        other => panic!("{other} must not run"),
    })
    .await;
    let error = failed.outcome.error.as_ref().unwrap();
    assert_eq!(
        (error.code, error.details["candidates"].clone()),
        (ErrorCode::ElementNotFound, json!([]))
    );
    // A batch whose listing was cut re-reads by query; the closest names still come from its full listing.
    let cut = batch(
        json!([{"tool":"click","find":"저장 버튼"}]),
        |_, _, method, params| match method {
            "browser.snapshot" if params["query"].is_string() => now(listed(json!([[]]))),
            "browser.snapshot" if is_listing(method, params) => {
                let mut page = form();
                page["frames"][0]["elementsTruncated"] = json!(true);
                now(page)
            }
            "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"page"})),
            other => panic!("{other} must not run"),
        },
    )
    .await;
    assert_eq!(
        cut.outcome.error.as_ref().unwrap().details["candidates"],
        json!([{"ref":"s1f0e4","role":"button","name":"저장"}])
    );
}

#[tokio::test]
async fn a_name_on_a_page_the_user_handled_is_not_read_for_the_model() {
    let run = drive(
        |state, op| {
            tokio::spawn(async move {
                state.ops.pause(&op, "A").unwrap();
                state.ops.resume(&op, "A").unwrap();
                call_tool(
                    &state,
                    "browser_click",
                    json!({"operationId": op, "find": "저장"}),
                )
                .await
            })
        },
        |_, _, _, _| now(json!({"tabId":1,"frames":[],"text":"attached"})),
    )
    .await;
    assert_eq!(
        run.outcome.error.as_ref().map(|e| e.code),
        Some(ErrorCode::StaleElement)
    );
    assert_eq!(
        methods(&run),
        ["browser.snapshot"],
        "only the attached snapshot, which the model sees"
    );
    assert_eq!(run.sent[0].1["maxChars"], 1500);
    assert_eq!(run.outcome.data["snapshot"]["text"], "attached");
}

/// The click ran; its waitFor conditions did not come true.
fn unmet() -> Answer {
    Some((
        Duration::ZERO,
        Err(RpcError::new(
            ErrorCode::Timeout,
            Retry::Never,
            "The requested page conditions were not met.",
        )
        .with_details(json!({"executed":true,"expectationMet":false}))),
    ))
}

#[tokio::test]
async fn a_click_whose_wait_was_not_met_shows_the_page_it_left() {
    let run = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_click",
                    json!({"operationId": op, "ref": "s1f0e4", "waitFor": {"text": "저장됨"}}),
                )
                .await
            })
        },
        |_, _, method, _| match method {
            "browser.click" => unmet(),
            _ => now(json!({"tabId":1,"frames":[],"text":"이름을 입력하세요"})),
        },
    )
    .await;
    assert_eq!(
        (run.outcome.ok, run.outcome.executed),
        (false, Executed::Yes)
    );
    assert_eq!(run.outcome.error.as_ref().unwrap().code, ErrorCode::Timeout);
    assert_eq!(
        methods(&run),
        ["browser.click", "browser.snapshot"],
        "the model sees why without another call"
    );
    assert_eq!(run.outcome.data["snapshot"]["text"], "이름을 입력하세요");
    // A wait of its own that timed out changed nothing: no snapshot rides on it.
    let waited = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_wait",
                    json!({"operationId": op, "text": "저장됨"}),
                )
                .await
            })
        },
        |_, _, _, _| {
            Some((
                Duration::ZERO,
                Err(RpcError::new(ErrorCode::Timeout, Retry::Safe, "not met")
                    .with_details(json!({"executed":false,"expectationMet":false}))),
            ))
        },
    )
    .await;
    assert_eq!(methods(&waited), ["browser.wait"]);
}

#[tokio::test]
async fn a_batch_that_acted_and_then_failed_shows_the_page_it_left() {
    let steps = json!([{"tool":"fill","ref":"s1f0e1","text":"홍길동"},{"tool":"click","ref":"s1f0e4","waitFor":{"text":"저장됨"}},{"tool":"extract","kind":"text"}]);
    let run = batch(steps, |_, _, method, _| match method {
        "browser.click" => unmet(),
        "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"약관에 동의하세요"})),
        _ => now(json!({"executed":true,"verified":{}})),
    })
    .await;
    assert_eq!(
        (run.outcome.ok, run.outcome.executed),
        (false, Executed::Yes)
    );
    assert_eq!(
        methods(&run),
        ["browser.fill", "browser.click", "browser.snapshot"]
    );
    assert_eq!(run.outcome.data["snapshot"]["text"], "약관에 동의하세요");
    assert_eq!(run.outcome.verified["completed"], 2);
    // A wait step that timed out after the batch wrote: the page is shown too.
    let waited = batch(
        json!([{"tool":"click","ref":"s1f0e4"},{"tool":"wait","text":"저장됨"}]),
        |_, _, method, _| match method {
            "browser.wait" => Some((
                Duration::ZERO,
                Err(RpcError::new(ErrorCode::Timeout, Retry::Safe, "not met")
                    .with_details(json!({"executed":false,"expectationMet":false}))),
            )),
            "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"그대로"})),
            _ => now(json!({"executed":true,"verified":{}})),
        },
    )
    .await;
    assert_eq!(
        methods(&waited),
        ["browser.click", "browser.wait", "browser.snapshot"]
    );
    assert_eq!(waited.outcome.data["snapshot"]["text"], "그대로");
    // Nothing ran: the page is as the model last saw it.
    let first = batch(
        json!([{"tool":"wait","text":"저장됨"},{"tool":"click","ref":"s1f0e4"}]),
        |_, _, _, _| {
            Some((
                Duration::ZERO,
                Err(RpcError::new(ErrorCode::Timeout, Retry::Safe, "not met")),
            ))
        },
    )
    .await;
    assert_eq!(methods(&first), ["browser.wait"]);
}

#[tokio::test]
async fn a_click_stopped_during_its_wait_reads_nothing_more() {
    let stopped = || {
        Some((
            Duration::ZERO,
            Err(RpcError::new(
                ErrorCode::Cancelled,
                Retry::Never,
                "Stopped after the action, before its expected page state was confirmed.",
            )
            .with_details(json!({"executed":true,"expectationMet":false}))),
        ))
    };
    let run = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_click",
                    json!({"operationId": op, "ref": "s1f0e4", "waitFor": {"text": "저장됨"}}),
                )
                .await
            })
        },
        move |_, _, _, _| stopped(),
    )
    .await;
    assert_eq!(
        run.outcome.error.as_ref().unwrap().code,
        ErrorCode::Cancelled
    );
    assert_eq!(methods(&run), ["browser.click"]);
    assert!(
        run.outcome.data.get("snapshot").is_none()
            && run.outcome.data.get("snapshotError").is_none(),
        "{}",
        run.outcome.data
    );
    let batched = batch(json!([{"tool":"fill","ref":"s1f0e1","text":"x"},{"tool":"click","ref":"s1f0e4","waitFor":{"text":"저장됨"}}]), move |_, _, method, _| match method {
        "browser.click" => stopped(),
        _ => now(json!({"executed":true,"verified":{}})),
    }).await;
    assert_eq!(methods(&batched), ["browser.fill", "browser.click"]);
    assert!(
        batched.outcome.data.get("snapshot").is_none()
            && batched.outcome.data.get("snapshotError").is_none(),
        "{}",
        batched.outcome.data
    );
}

#[tokio::test]
async fn a_page_with_several_fields_comes_with_the_advice_to_batch_them() {
    let click = |page: Value| async move {
        drive(
            |state, op| {
                tokio::spawn(async move {
                    call_tool(
                        &state,
                        "browser_click",
                        json!({"operationId": op, "ref": "s1f0e5"}),
                    )
                    .await
                })
            },
            move |_, _, method, _| {
                if method == "browser.click" {
                    now(json!({"executed":true,"verified":{"urlChanged":true}}))
                } else {
                    now(page.clone())
                }
            },
        )
        .await
    };
    let onto_a_form = click(form()).await;
    let hint = onto_a_form.outcome.data["hint"]
        .as_str()
        .unwrap_or_else(|| panic!("{}", onto_a_form.outcome.data));
    assert!(
        hint.contains("4 form fields") && hint.contains("ONE browser_batch"),
        "{hint}"
    );
    let onto_a_list = click(listed(json!([[{"ref":"s2f0e1","role":"searchbox","name":"검색","tag":"input"},{"ref":"s2f0e2","role":"link","name":"다음","tag":"a"}]]))).await;
    assert!(
        onto_a_list.outcome.data.get("hint").is_none(),
        "one field needs no batch"
    );
    // A batch that ends on a form says so too.
    let batched = batch(
        json!([{"tool":"click","ref":"s1f0e5"}]),
        |_, _, method, _| {
            if method == "browser.click" {
                now(json!({"executed":true,"verified":{"urlChanged":true}}))
            } else {
                now(form())
            }
        },
    )
    .await;
    assert!(
        batched.outcome.data["hint"]
            .as_str()
            .is_some_and(|hint| hint.contains("ONE browser_batch")),
        "{}",
        batched.outcome.data
    );
}

#[tokio::test]
async fn a_batch_reads_the_step_names_models_reach_for() {
    let run = batch(json!([{"tool":"check","ref":"s1f0e2"},{"tool":"uncheck","ref":"s1f0e2"},{"tool":"type","ref":"s1f0e1","text":"홍길동"}]), |_, _, _, _| now(json!({"executed":true,"verified":{}}))).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        ["browser.select", "browser.select", "browser.fill"]
    );
    assert_eq!(
        (&run.sent[0].1["checked"], &run.sent[1].1["checked"]),
        (&json!(true), &json!(false))
    );
    let unknown = batch(json!([{"tool":"hover","ref":"s1f0e2"}]), |_, _, _, _| {
        now(json!({}))
    })
    .await;
    assert_eq!(
        unknown.outcome.error.as_ref().unwrap().code,
        ErrorCode::InvalidParams
    );
}

#[tokio::test]
async fn a_batch_reads_full_tool_names_as_step_names() {
    let run = batch(json!([{"tool":"browser_fill","ref":"s1f0e1","text":"홍길동"},{"tool":"browser_check","ref":"s1f0e2"},{"tool":"browser_browser_click","ref":"s1f0e4"}]), |_, _, _, _| now(json!({"executed":true,"verified":{}}))).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        ["browser.fill", "browser.select", "browser.click"],
        "also the name OpenCode shows the model, server prefix included"
    );
    let unknown = batch(
        json!([{"tool":"browser_hover","ref":"s1f0e2"}]),
        |_, _, _, _| now(json!({})),
    )
    .await;
    assert!(
        unknown
            .outcome
            .error
            .as_ref()
            .unwrap()
            .message
            .contains("`browser_hover`"),
        "the refusal names what it could not read"
    );
}

/// Models also write a step the way a tool call is written, with its arguments in their own object.
#[tokio::test]
async fn a_batch_reads_a_step_whose_arguments_are_nested() {
    let run = batch(json!([{"tool":"browser_fill","arguments":{"ref":"s1f0e1","text":"홍길동"}},{"tool":"click","args":{"ref":"s1f0e4"}}]), |_, _, _, _| now(json!({"executed":true,"verified":{}}))).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(methods(&run), ["browser.fill", "browser.click"]);
    // A step's own keys win over the nested ones.
    let both = batch(
        json!([{"tool":"fill","ref":"s1f0e1","text":"직접","arguments":{"text":"안쪽"}}]),
        |_, _, _, _| now(json!({"executed":true,"verified":{}})),
    )
    .await;
    assert!(both.outcome.ok, "{:?}", both.outcome.error);
    assert_eq!(both.sent[0].1["text"], "직접");
}

/// One field per model turn is the costly habit: the second such call is told about the batch.
/// Calls a model sent together (they overlap, or arrive within moments) are not that habit.
#[tokio::test]
async fn a_second_field_filled_a_turn_later_is_told_to_batch() {
    let home = tempfile::tempdir().unwrap();
    let state = Arc::new(ServerState::new(
        home.path().into(),
        crate::config::load_or_init(home.path()).unwrap(),
    ));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let conn = state.registry.register("A", tx);
    let op = state.ops.attach(1, "A").unwrap().id;
    let answering = state.clone();
    tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            let Ok(Envelope::Req { id, .. }) = parse_envelope(&text) else {
                continue;
            };
            answering.registry.handle_response(
                conn,
                Envelope::ok(id, json!({"executed":true,"verified":{}})),
            );
        }
    });
    let fill = |r: &'static str| {
        call_tool(
            &state,
            "browser_fill",
            json!({"operationId": op, "ref": r, "text": "x"}),
        )
    };
    let (first, together) = tokio::join!(fill("s1f0e1"), fill("s1f0e2"));
    assert!(first.ok && together.ok);
    assert!(
        first.data.get("hint").is_none() && together.data.get("hint").is_none(),
        "sent together: {} {}",
        first.data,
        together.data
    );
    tokio::time::sleep(SEPARATE_TURN + Duration::from_millis(100)).await;
    let later = fill("s1f0e3").await;
    assert!(
        later.data["hint"]
            .as_str()
            .is_some_and(|hint| hint.contains("ONE browser_batch")),
        "{}",
        later.data
    );
    tokio::time::sleep(SEPARATE_TURN + Duration::from_millis(100)).await;
    let in_a_batch = call_tool(&state, "browser_batch", json!({"operationId": op, "steps": [{"tool":"fill","ref":"s1f0e1","text":"y"},{"tool":"fill","ref":"s1f0e2","text":"y"}]})).await;
    assert!(
        in_a_batch.ok && !in_a_batch.data.to_string().contains("hint"),
        "{}",
        in_a_batch.data
    );
}

/// Arguments whose meaning is plain are read, not refused: each refusal is a model turn.
#[tokio::test]
async fn arguments_a_model_plainly_meant_are_read_as_meant() {
    let ok =
        |_: &ServerState, _: &str, _: &str, _: &Value| now(json!({"executed":true,"verified":{}}));
    let run = batch(
        json!([
            {"tool":"select","ref":"s1f0e3","label":"보통"},
            {"tool":"fill","ref":"s1f0e1","value":"홍길동"},
            {"tool":"fill","ref":"s1f0e1","find":"이름","text":"홍길동"},
            {"tool":"click","ref":"s1f0e4","waitFor":{"textGone":"","timeoutMs":5000}},
        ]),
        ok,
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        methods(&run),
        [
            "browser.select",
            "browser.fill",
            "browser.fill",
            "browser.click"
        ],
        "a ref beside find needs no listing"
    );
    assert_eq!(run.sent[0].1["option"], "보통");
    assert_eq!(run.sent[1].1["text"], "홍길동");
    assert_eq!(run.sent[2].1["ref"], "s1f0e1");
    assert!(
        run.sent[3].1.get("waitFor").is_none(),
        "a waitFor with no condition waits for nothing: {}",
        run.sent[3].1
    );
    let single = drive(|state, op| tokio::spawn(async move {
        call_tool(&state, "browser_click", json!({"operationId": op, "ref": "s1f0e4", "find": "저장", "waitFor": {"timeoutMs": 8000}})).await
    }), ok).await;
    assert!(single.outcome.ok, "{:?}", single.outcome.error);
    assert!(single.sent[0].1.get("waitFor").is_none() && single.sent[0].1["ref"] == "s1f0e4");
    // A real condition stays.
    let kept = drive(|state, op| tokio::spawn(async move {
        call_tool(&state, "browser_click", json!({"operationId": op, "ref": "s1f0e4", "waitFor": {"text": "저장됨", "textGone": ""}})).await
    }), ok).await;
    assert_eq!(kept.sent[0].1["waitFor"], json!({"text":"저장됨"}));
}

/// A waitFor written as a list holding one object, or as `[condition, text]`, is read as that object.
#[tokio::test]
async fn a_wait_for_written_as_a_list_is_read_as_its_one_condition() {
    let ok =
        |_: &ServerState, _: &str, _: &str, _: &Value| now(json!({"executed":true,"verified":{}}));
    let run = batch(
        json!([
            {"tool":"click","ref":"s1f0e4","waitFor":[{"text":"Select a date","timeoutMs":10000}]},
            {"tool":"press","key":"Enter","waitFor":["urlIncludes","search"]},
            {"tool":"click","ref":"s1f0e4","waitFor":[{"textGone":""}]},
        ]),
        ok,
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        run.sent[0].1["waitFor"],
        json!({"text":"Select a date","timeoutMs":10000})
    );
    assert_eq!(run.sent[1].1["waitFor"], json!({"urlIncludes":"search"}));
    assert!(
        run.sent[2].1.get("waitFor").is_none(),
        "an empty condition inside the list is still no condition"
    );
    let single = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_click",
                    json!({"operationId": op, "ref": "s1f0e4", "waitFor": ["textGone", "Loading"]}),
                )
                .await
            })
        },
        ok,
    )
    .await;
    assert!(single.outcome.ok, "{:?}", single.outcome.error);
    assert_eq!(single.sent[0].1["waitFor"], json!({"textGone":"Loading"}));
    // Any other list keeps its refusal: what it means is not plain.
    for wait in [
        json!([{"text":"a"},{"text":"b"}]),
        json!(["refGone", "s1f0e1"]),
        json!(["text", "a", "b"]),
        json!(["text", 3]),
        json!([]),
    ] {
        let refused = batch(
            json!([{"tool":"click","ref":"s1f0e4","waitFor":wait.clone()}]),
            ok,
        )
        .await;
        assert!(
            refused
                .outcome
                .error
                .as_ref()
                .is_some_and(|e| e.message.contains("must be an object")),
            "{wait}: {:?}",
            refused.outcome.error
        );
        assert!(refused.sent.is_empty());
    }
}

/// A scroll whose ref is a word (`region`, `main-content`) rather than a snapshot ref scrolls the page, and says so.
#[tokio::test]
async fn a_scroll_whose_ref_is_no_element_ref_scrolls_the_page() {
    let scrolled = |_: &ServerState, _: &str, method: &str, _: &Value| match method {
        "browser.click" => now(json!({"executed":true,"verified":{"domChanged":true}})),
        "browser.snapshot" => now(json!({"tabId":1,"frames":[],"text":"page"})),
        _ => now(json!({"executed":true,"verified":{"moved":true,"target":"document"}})),
    };
    let single = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_scroll",
                    json!({"operationId": op, "direction": "down", "ref": "region"}),
                )
                .await
            })
        },
        scrolled,
    )
    .await;
    assert!(single.outcome.ok, "{:?}", single.outcome.error);
    assert_eq!(methods(&single), ["browser.scroll"]);
    assert!(
        single.sent[0].1.get("ref").is_none(),
        "{}",
        single.sent[0].1
    );
    assert_eq!(
        single.outcome.data["note"],
        "`ref` was not an element ref, so the page was scrolled"
    );
    // In a batch it is no ref from before a page change either, so the batch goes on.
    let run = batch(json!([{"tool":"click","ref":"s1f0e4"},{"tool":"scroll","direction":"down","ref":"main-content"}]), scrolled).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(&methods(&run)[..2], ["browser.click", "browser.scroll"]);
    assert!(run.sent[1].1.get("ref").is_none());
    assert_eq!(
        run.outcome.data["steps"][1]["data"]["note"],
        "`ref` was not an element ref, so the page was scrolled"
    );
    // An element ref is used as given, whether or not the page still has it.
    for r in ["s1f0e9", "s4h2kxf12e3", "sef0e1"] {
        let kept = drive(
            |state, op| {
                tokio::spawn(async move {
                    call_tool(
                        &state,
                        "browser_scroll",
                        json!({"operationId": op, "direction": "down", "ref": r}),
                    )
                    .await
                })
            },
            |_, _, _, _| {
                fails(
                    ErrorCode::StaleElement,
                    "The element belongs to an old document. Take a new snapshot.",
                )
            },
        )
        .await;
        assert_eq!(kept.sent[0].1["ref"], r);
        assert_eq!(
            kept.outcome.error.as_ref().map(|e| e.code),
            Some(ErrorCode::StaleElement)
        );
        assert!(kept.outcome.data.get("note").is_none());
    }
}

/// A wait that names no condition is a pause of that long (the extension caps it), as a step and a call.
#[tokio::test]
async fn a_wait_with_only_a_time_is_a_pause() {
    let paused = |_: &ServerState, _: &str, _: &str, params: &Value| {
        now(json!({"executed":false,"verified":{"waitedMs":params["timeoutMs"]}}))
    };
    let run = batch(
        json!([{"tool":"wait","timeoutMs":3000},{"tool":"wait"}]),
        paused,
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(methods(&run), ["browser.wait", "browser.wait"]);
    assert_eq!(run.sent[0].1["timeoutMs"], 3000);
    assert_eq!(
        run.sent[1].1["timeoutMs"], 1000,
        "no condition and no time: one second, not a condition wait's five"
    );
    let single = drive(
        |state, op| {
            tokio::spawn(async move {
                call_tool(
                    &state,
                    "browser_wait",
                    json!({"operationId": op, "timeoutMs": 3000}),
                )
                .await
            })
        },
        paused,
    )
    .await;
    assert!(single.outcome.ok, "{:?}", single.outcome.error);
    assert_eq!(methods(&single), ["browser.wait"]);
}

/// `typing` is a declared argument of browser_fill: it reaches the extension from a single call and
/// from a batch step (also one written as `type`), and is absent unless the caller gave it.
#[tokio::test]
async fn a_fill_passes_typing_on_to_the_extension() {
    let filled = |_: &ServerState, _: &str, method: &str, _: &Value| match method {
        "browser.snapshot" => {
            now(json!({"tabId":1,"frames":[{"frameId":0,"elements":[],"elementsTotal":0}]}))
        }
        _ => now(json!({"executed":true,"verified":{"value":"서울","matches":true,"typed":true}})),
    };
    let single = |args: Value| {
        move |state: Arc<ServerState>, op: String| {
            tokio::spawn(async move {
                let mut args = args;
                args["operationId"] = json!(op);
                call_tool(&state, "browser_fill", args).await
            })
        }
    };
    let run = drive(
        single(json!({"ref":"s1f0e1","text":"서울","typing":true})),
        filled,
    )
    .await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    assert_eq!(
        (&run.sent[0].0[..], &run.sent[0].1["typing"]),
        ("browser.fill", &json!(true))
    );
    assert_eq!(run.outcome.verified["typed"], true);
    let run = drive(single(json!({"ref":"s1f0e1","text":"서울"})), filled).await;
    assert!(run.sent[0].1.get("typing").is_none(), "{}", run.sent[0].1);
    let run = batch(json!([{"tool":"fill","ref":"s1f0e1","text":"서울","typing":true},{"tool":"type","ref":"s1f0e2","text":"부산"}]), filled).await;
    assert!(run.outcome.ok, "{:?}", run.outcome.error);
    let fills: Vec<&Value> = run
        .sent
        .iter()
        .filter(|(method, _)| method == "browser.fill")
        .map(|(_, params)| params)
        .collect();
    assert_eq!(fills.len(), 2);
    assert_eq!(fills[0]["typing"], true);
    assert!(
        fills[1].get("typing").is_none(),
        "a `type` step is a fill; typing stays the caller's choice: {}",
        fills[1]
    );
}

#[tokio::test]
async fn verification_mismatch_stops_before_next_write_and_preserves_actual_state() {
    for change in [
        json!({"tool":"fill","ref":"s1f0e1","text":"new"}),
        json!({"tool":"select","ref":"s1f0e3","option":"new"}),
    ] {
        let run = batch(
            json!([change, {"tool":"click","ref":"s1f0e4"}]),
            |_, _, method, _| match method {
                "browser.snapshot" => now(form()),
                _ => now(json!({"executed":true,"verified":{"matches":false,"value":"before"}})),
            },
        )
        .await;
        assert!(!methods(&run).contains(&"browser.click"));
        assert!(!run.outcome.ok);
        assert_eq!(run.outcome.error.as_ref().unwrap().retry, Retry::Never);
        assert_eq!(run.outcome.executed, Executed::Yes);
        assert_eq!(run.outcome.verified["stopped"], "verificationMismatch");
        assert_eq!(run.outcome.verified["completed"], 1);
        assert_eq!(run.outcome.data["steps"][0]["verified"]["value"], "before");
        assert!(run.outcome.data["snapshot"].is_object());
    }
}

#[tokio::test]
async fn verification_requires_a_complete_search_even_for_one_exact_name() {
    for single in [true, false] {
        let run = drive(
            move |state, op| {
                tokio::spawn(async move {
                    if single {
                        call_tool(
                            &state,
                            "browser_click",
                            json!({"operationId":op,"find":"저장"}),
                        )
                        .await
                    } else {
                        call_tool(
                            &state,
                            "browser_batch",
                            json!({"operationId":op,"steps":[{"tool":"click","find":"저장"}]}),
                        )
                        .await
                    }
                })
            },
            |_, _, method, _| {
                if method == "browser.snapshot" {
                    let mut data = form();
                    data["framesTruncated"] = json!(true);
                    now(data)
                } else {
                    now(json!({"executed":true}))
                }
            },
        )
        .await;
        assert!(methods(&run).iter().all(|m| *m == "browser.snapshot"));
        assert_eq!(methods(&run).len(), if single { 1 } else { 2 });
        assert_eq!(run.outcome.executed, Executed::No);
        let error = run.outcome.error.unwrap();
        assert_eq!(error.code, ErrorCode::ElementNotFound);
        assert_eq!(error.details["candidates"][0]["name"], "저장");
    }
}

#[tokio::test]
async fn verification_reports_no_write_if_checked_state_already_matched() {
    let run = batch(
        json!([{"tool":"select","ref":"s1f0e3","checked":true}]),
        |_, _, _, _| now(json!({"executed":false,"verified":{"checked":true,"matches":true}})),
    )
    .await;
    assert!(run.outcome.ok);
    assert_eq!(run.outcome.executed, Executed::No);
    assert_eq!(run.outcome.data["steps"][0]["executed"], "no");
    assert_eq!(run.outcome.data["steps"][0]["verified"]["matches"], true);
}

#[tokio::test]
async fn an_extracted_table_uses_the_tab_at_dispatch() {
    let run = batch(
        json!([{"tool":"extract","kind":"table"}]),
        |_, _, method, _| {
            if method == "browser.extract" {
                now(json!({"tabId":999,"header":["Name"],"rows":[["sample"]]}))
            } else {
                now(json!({"tabId":1,"frames":[]}))
            }
        },
    )
    .await;
    assert!(run.outcome.ok);
    assert_eq!(run.outcome.data["steps"][0]["data"]["tabId"], 1);
}
