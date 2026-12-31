//! Whole runs against a pretend browser that keeps tabs and pages the way Chrome and the extension do:
//! a click can load another document, open a tab or close its own, and only a page that was read may be closed.
use super::{handle_rpc, now_ms, scheduler};
use crate::{
    MutexExt,
    rpc::{Envelope, ErrorCode, Retry, RpcError, parse_envelope},
    server::conn::ServerState,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::{Instant, sleep};

#[derive(Default)]
struct Page {
    url: String,
    document: u32,
    /// What it lists: "button 저장", "textbox 이름".
    shows: Vec<String>,
    /// Why the extension would stop a run here: `login_redirect`, `captcha_2fa`.
    signal: Option<&'static str>,
    signed_in: bool,
    /// The operation has read this document.
    read: bool,
}

struct Web {
    state: Arc<ServerState>,
    tabs: BTreeMap<i64, Page>,
    /// What was done: "fill 이름 김", "click 저장", "close 2".
    did: Vec<String>,
    documents: u32,
    last_tab: i64,
    /// The next answer, instead of the ordinary one.
    fails: Option<RpcError>,
    /// What the screens heard: "batch.changed".
    heard: Vec<String>,
}

impl Web {
    /// Another document in this tab.
    fn load(&mut self, tab: i64, url: &str, shows: &[&str]) {
        self.documents += 1;
        let page = Page {
            url: url.into(),
            document: self.documents,
            shows: shows.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        };
        self.tabs.insert(tab, page);
    }
    fn open(&mut self, url: &str, shows: &[&str]) -> i64 {
        self.last_tab += 1;
        self.load(self.last_tab, url, shows);
        self.last_tab
    }
    /// The same document lists something else.
    fn show(&mut self, tab: i64, shows: &[&str]) {
        let page = self.tabs.get_mut(&tab).unwrap();
        page.shows = shows.iter().map(|s| s.to_string()).collect();
    }
    fn page(&mut self, tab: i64) -> Result<&mut Page, RpcError> {
        let gone = || RpcError::new(ErrorCode::TabNotFound, Retry::Never, "No such tab");
        self.tabs.get_mut(&tab).ok_or_else(gone)
    }
}

/// What a site does when something happens in one of its tabs: "load <url>", "look", "list",
/// "click 저장", "fill 이름 김", "picture".
type Site = Box<dyn FnMut(&mut Web, i64, &str) + Send>;

fn answer(web: &mut Web, site: &mut Site, method: &str, params: &Value) -> Result<Value, RpcError> {
    let tab = params["tabId"].as_i64().unwrap_or_default();
    let mut happens = |web: &mut Web, tab: i64, what: &str| match web.fails.take() {
        Some(error) => Err(error),
        None => {
            site(web, tab, what);
            web.fails.take().map_or(Ok(()), Err)
        }
    };
    let element = |web: &mut Web| {
        let page = web.page(tab)?;
        let known = params["ref"].as_str().and_then(|r| {
            let (document, index) = r.strip_prefix('s')?.split_once("f0e")?;
            (document.parse() == Ok(page.document)).then_some(())?;
            page.shows.get(index.parse::<usize>().ok()? - 1)
        });
        let old = || RpcError::new(ErrorCode::StaleElement, Retry::Safe, "Old ref");
        let (_, name) = known.and_then(|e| e.split_once(' ')).ok_or_else(old)?;
        Ok(name.to_owned())
    };
    match method.trim_start_matches("browser.") {
        "tabs.create" => {
            let url = params["url"].as_str().unwrap();
            let tab = web.open(url, &[]);
            happens(web, tab, &format!("load {url}"))?;
            Ok(json!({"tabId": tab, "windowId": 1, "url": url}))
        }
        "tabs.get" => {
            let url = web.page(tab)?.url.clone();
            Ok(json!({"tabId": tab, "windowId": 1, "url": url, "attachable": true}))
        }
        "tabs.list" => Ok(json!({"tabs": []})),
        "tabs.close" => {
            if !web.page(tab)?.read {
                let unread = "This page was not read";
                return Err(RpcError::new(ErrorCode::StaleElement, Retry::Safe, unread));
            }
            web.tabs.remove(&tab);
            web.did.push(format!("close {tab}"));
            Ok(json!({"closed": true}))
        }
        "hitlCheck" => {
            web.page(tab)?;
            happens(web, tab, "look")?;
            let page = web.page(tab)?;
            let signal = page.signal.map(|reason| {
                json!({"reason": reason, "title": "로그인 필요", "detail": "작업 탭에서 로그인하세요."})
            });
            Ok(
                json!({"tabId": tab, "url": page.url, "documentId": format!("doc-{}", page.document),
                "signal": signal, "signedIn": page.signed_in}),
            )
        }
        "snapshot" => {
            happens(web, tab, "list")?;
            let page = web.page(tab)?;
            page.read = true;
            let elements: Vec<Value> = page.shows.iter().enumerate().map(|(i, shown)| {
                let (role, name) = shown.split_once(' ').unwrap();
                let tag = match role { "textbox" => "input", "link" => "a", other => other };
                json!({"ref": format!("s{}f0e{}", page.document, i + 1), "role": role, "name": name, "tag": tag})
            }).collect();
            let frame = json!({"frameId": 0, "documentId": format!("doc-{}", page.document),
                "elements": elements, "elementsTruncated": false, "limits": []});
            Ok(
                json!({"tabId": tab, "frames": [frame], "framesTruncated": false, "frameErrors": []}),
            )
        }
        "replayCheck" => {
            let name = element(web)?;
            let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
            let risk = match (has(&["결제"]), has(&["저장", "제출", "삭제"])) {
                (true, _) => json!("payment"),
                (_, true) => json!("submit"),
                _ => Value::Null,
            };
            Ok(json!({"targetId": name, "risk": risk, "confirmClicks": "payment"}))
        }
        "click" => {
            let name = element(web)?;
            let before: Vec<i64> = web.tabs.keys().copied().collect();
            web.did.push(format!("click {name}"));
            happens(web, tab, &format!("click {name}"))?;
            let new = web.tabs.iter().filter(|(id, _)| !before.contains(id));
            let opened: Vec<Value> = new.map(|(id, page)| {
                json!({"tabId": id, "sourceTabId": tab, "sourceFrameId": 0, "url": page.url})
            }).collect();
            for closed in before.iter().filter(|id| !web.tabs.contains_key(id)) {
                web.state.ops.remove_tab_for_client("A", *closed);
            }
            Ok(json!({"executed": true, "verified": {"domChanged": true}, "openedTabs": opened}))
        }
        "fill" => {
            let (name, text) = (element(web)?, params["text"].as_str().unwrap_or_default());
            web.did.push(format!("fill {name} {text}"));
            happens(web, tab, &format!("fill {name} {text}"))?;
            Ok(json!({"executed": true, "verified": {"matches": true}}))
        }
        "extract" => {
            happens(web, tab, "extract")?;
            let shows = web.page(tab)?.shows.join(", ");
            Ok(json!({ "text": shows }))
        }
        "navigate" => {
            let url = params["url"].as_str().unwrap();
            web.load(tab, url, &[]);
            web.did.push(format!("navigate {url}"));
            happens(web, tab, &format!("load {url}"))?;
            Ok(json!({"url": url, "verified": {"urlChanged": true}}))
        }
        "screenshot" => {
            happens(web, tab, "picture")?;
            Ok(json!({"mimeType": "image/jpeg", "base64": "AAAA"}))
        }
        other => panic!("The pretend browser does not know {other}"),
    }
}

struct World {
    state: Arc<ServerState>,
    web: Arc<Mutex<Web>>,
    _home: tempfile::TempDir,
}

impl World {
    fn new(site: impl FnMut(&mut Web, i64, &str) + Send + 'static) -> Self {
        let home = tempfile::tempdir().unwrap();
        let config = crate::config::load_or_init(home.path()).unwrap();
        let state = Arc::new(ServerState::new(home.path().into(), config));
        let web = Arc::new(Mutex::new(Web {
            state: state.clone(),
            tabs: BTreeMap::new(),
            did: vec![],
            documents: 0,
            last_tab: 0,
            fails: None,
            heard: vec![],
        }));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let conn = state.registry.register("A", tx);
        let mut site: Site = Box::new(site);
        let (browser, bridge) = (web.clone(), state.clone());
        tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                let (id, method, params) = match parse_envelope(&text) {
                    Ok(Envelope::Req {
                        id, method, params, ..
                    }) => (id, method, params),
                    Ok(Envelope::Evt { data, .. }) => {
                        let kind = data["kind"].as_str().unwrap_or_default();
                        browser.lock_or_recover().heard.push(kind.into());
                        continue;
                    }
                    _ => continue,
                };
                if method == "browser.cancel" {
                    continue;
                }
                let done = answer(&mut browser.lock_or_recover(), &mut site, &method, &params);
                let reply = match done {
                    Ok(value) => Envelope::ok(id, value),
                    Err(error) => Envelope::err(id, error),
                };
                bridge.registry.handle_response(conn, reply);
            }
        });
        Self {
            state,
            web,
            _home: home,
        }
    }
    async fn ask(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        handle_rpc(&self.state, method, &params, None).await
    }
    async fn call(&self, method: &str, params: Value) -> Value {
        self.ask(method, params).await.unwrap()
    }
    /// Steps written "click 저장", "click? 쿠키 닫기", "fill 이름 {{이름}}", "extract", "navigate /url".
    async fn playbook(&self, id: &str, steps: &[&str], more: Value) {
        let steps: Vec<Value> = steps.iter().map(|line| step(line)).collect();
        let mut playbook =
            json!({"id": id, "name": id, "startUrl": "https://app.test/", "steps": steps});
        for (key, value) in more.as_object().into_iter().flatten() {
            playbook[key] = value.clone();
        }
        self.call("playbook.save", json!({ "playbook": playbook }))
            .await;
    }
    async fn run(&self, id: &str, more: Value) -> Value {
        let mut request = json!({ "playbookId": id });
        for (key, value) in more.as_object().into_iter().flatten() {
            request[key] = value.clone();
        }
        self.call("playbook.run", request).await
    }
    fn did(&self) -> Vec<String> {
        self.web.lock_or_recover().did.clone()
    }
    fn tabs(&self) -> Vec<i64> {
        self.web.lock_or_recover().tabs.keys().copied().collect()
    }
    /// Another task, an agent outside the panel, has the browser until it lets go of it.
    fn occupy(&self) -> String {
        self.state.ops.attach(99, "A").unwrap().id
    }
    async fn schedule(&self, id: &str) -> Value {
        let all = self.call("schedule.list", json!({})).await;
        let all = all["schedules"].as_array().unwrap();
        all.iter().find(|job| job["id"] == id).unwrap().clone()
    }
    async fn watch(&self, id: &str) -> Value {
        let all = self.call("watch.list", json!({})).await;
        let all = all["watches"].as_array().unwrap();
        all.iter().find(|watch| watch["id"] == id).unwrap().clone()
    }
}

fn step(line: &str) -> Value {
    let (tool, rest) = line.split_once(' ').unwrap_or((line, ""));
    let mut step = json!({"tool": tool.trim_end_matches('?'), "optional": tool.ends_with('?')});
    match (tool, rest.split_once(' ')) {
        ("navigate", _) => step["url"] = json!(rest),
        ("extract", _) => {
            step["kind"] = json!("text");
            if !rest.is_empty() {
                step["saveAs"] = json!(rest);
            }
        }
        ("fill", Some((find, text))) => {
            step["find"] = json!(find);
            step["text"] = json!(text);
        }
        _ => step["find"] = json!(rest),
    }
    step
}

#[tokio::test(start_paused = true)]
async fn a_run_goes_on_with_a_field_of_the_page_that_a_click_opened() {
    let world = World::new(|web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 신청서"]),
        "click 신청서" => web.load(
            tab,
            "https://app.test/form",
            &["textbox 이름", "button 저장"],
        ),
        _ => {}
    });
    world
        .playbook(
            "form",
            &["click 신청서", "fill 이름 김", "click 저장"],
            json!({}),
        )
        .await;
    let out = world.run("form", json!({})).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(world.did(), ["click 신청서", "fill 이름 김", "click 저장"]);
}

#[tokio::test(start_paused = true)]
async fn a_banner_that_is_not_there_does_not_hide_the_login_form() {
    let world = World::new(|web, tab, what| match what {
        "load https://app.test/" => {
            web.show(
                tab,
                &["textbox 아이디", "textbox 비밀번호", "button 로그인"],
            );
            web.tabs.get_mut(&tab).unwrap().signal = Some("login_redirect");
        }
        "click 로그인" => web.load(tab, "https://app.test/home", &["button 조회"]),
        _ => {}
    });
    world
        .playbook(
            "daily",
            &[
                "click? 쿠키 닫기",
                "fill 아이디 kim",
                "fill 비밀번호 {{비밀번호}}",
                "click 로그인",
                "click 조회",
            ],
            json!({"variables": [{"name": "비밀번호", "required": true}]}),
        )
        .await;
    let out = world
        .run(
            "daily",
            json!({"unattended": true, "variables": {"비밀번호": "s3cret"}}),
        )
        .await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(
        world.did(),
        [
            "fill 아이디 kim",
            "fill 비밀번호 s3cret",
            "click 로그인",
            "click 조회"
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_playbook_can_be_started_right_after_an_answer_was_stopped() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["button 조회"]);
        }
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    world.state.ops.begin_request("chat", "A", None).unwrap();
    world.state.ops.cancel_request("chat", "A").unwrap();
    // The stopped agent is still kept from going on by itself.
    assert!(world.state.ops.attach(1, "A").is_err());
    let out = world.run("look", json!({})).await;
    assert_eq!(out["status"], "ok", "{out}");
    let tab = out["tabId"].as_i64().unwrap();
    let out = world.run("look", json!({ "tabId": tab })).await;
    assert_eq!(out["status"], "ok", "{out}");
    // A conversation that is running keeps the browser.
    world.state.ops.begin_request("next", "A", None).unwrap();
    let refused = world
        .ask("playbook.run", json!({"playbookId": "look"}))
        .await;
    assert_eq!(refused.unwrap_err().code, ErrorCode::BrowserBusy);
}

/// The first page opens a form in a tab of its own; the form closes itself once it is saved.
fn popup(closes: bool) -> impl FnMut(&mut Web, i64, &str) + Send {
    move |web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 양식 열기", "button 목록"]),
        "click 양식 열기" => {
            web.open("https://app.test/form", &["textbox 이름", "button 저장"]);
        }
        "click 저장" if closes => {
            web.tabs.remove(&tab);
        }
        _ => {}
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_follows_a_new_tab_and_comes_back_when_it_closes() {
    let world = World::new(popup(true));
    world
        .playbook(
            "apply",
            &[
                "click 양식 열기",
                "fill 이름 김",
                "click 저장",
                "click 목록",
            ],
            json!({}),
        )
        .await;
    let out = world
        .run(
            "apply",
            json!({"unattended": true, "allowUnattendedWrite": true}),
        )
        .await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(
        world.did(),
        [
            "click 양식 열기",
            "fill 이름 김",
            "click 저장",
            "click 목록"
        ]
    );
    assert_eq!(out["tabId"], 1);
}

#[tokio::test(start_paused = true)]
async fn a_step_of_the_first_tab_is_found_there_while_the_new_one_stays_open() {
    let world = World::new(popup(false));
    world
        .playbook("apply", &["click 양식 열기", "click 목록"], json!({}))
        .await;
    let out = world.run("apply", json!({"unattended": true})).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(world.did(), ["click 양식 열기", "click 목록"]);
    // A run the user started leaves its tabs to them.
    assert_eq!(world.tabs(), [1, 2]);
    // What neither tab has is missing where the run went last.
    world
        .playbook("apply", &["click 양식 열기", "click 없는 버튼"], json!({}))
        .await;
    let out = world.run("apply", json!({"unattended": true})).await;
    assert_eq!(out["status"], "needs_self_heal", "{out}");
    assert_eq!(out["selfHeal"]["errorCode"], "ELEMENT_NOT_FOUND");
    assert_eq!(out["tabId"], 4);
}

#[tokio::test(start_paused = true)]
async fn a_schedule_leaves_no_tab_behind() {
    let world = World::new(popup(false));
    world
        .playbook(
            "apply",
            &["click 양식 열기", "fill 이름 김", "click 저장"],
            json!({}),
        )
        .await;
    let job = json!({"id": "daily", "name": "daily", "playbookId": "apply", "allowUnattendedWrite": true,
        "trigger": {"type": "every", "minutes": 60}});
    world
        .call("schedule.save", json!({ "schedule": job }))
        .await;
    let out = world.call("schedule.runNow", json!({"id": "daily"})).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert!(
        !out["summary"].as_str().unwrap().contains("닫지 못했습니다"),
        "{out}"
    );
    assert_eq!(world.tabs(), Vec::<i64>::new());
}

#[tokio::test(start_paused = true)]
async fn every_row_of_a_table_begins_in_the_tab_of_the_table() {
    let world = World::new(popup(false));
    world
        .playbook(
            "apply",
            &["click 양식 열기", "fill 이름 {{이름}}", "click 저장"],
            json!({"variables": [{"name": "이름", "required": true}]}),
        )
        .await;
    let table = json!({"name": "명단", "playbookId": "apply", "allowUnattendedWrite": true,
        "data": {"columns": ["이름"], "rows": [{"이름": "김"}, {"이름": "이"}]}});
    let id = world.call("batch.create", table).await["batch"]["id"].clone();
    for name in ["김", "이"] {
        let out = world.call("batch.runNext", json!({ "id": id })).await;
        assert_eq!(out["outcome"]["status"], "ok", "{out}");
        assert!(
            world.did().contains(&format!("fill 이름 {name}")),
            "{:?}",
            world.did()
        );
        assert_eq!(out["batch"]["tabId"], 1, "{out}");
        assert_eq!(world.tabs(), [1]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_that_waited_in_a_new_tab_still_knows_the_first_one() {
    let world = World::new(|web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 주문서", "button 목록"]),
        "click 주문서" => {
            web.open("https://app.test/pay", &["button 결제하기"]);
        }
        _ => {}
    });
    world
        .playbook(
            "order",
            &["click 주문서", "click 결제하기", "click 목록"],
            json!({}),
        )
        .await;
    let job = json!({"id": "daily", "name": "daily", "playbookId": "order", "allowUnattendedWrite": true,
        "trigger": {"type": "every", "minutes": 60}});
    world
        .call("schedule.save", json!({ "schedule": job }))
        .await;
    let out = world.call("schedule.runNow", json!({"id": "daily"})).await;
    assert_eq!(out["status"], "paused_handoff", "{out}");
    // The user is sent to the page that asks.
    assert_eq!(out["handoff"]["tabId"], 2, "{out}");
    let id = out["handoff"]["id"].clone();
    let out = world.call("handoff.resume", json!({ "id": id })).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(
        world.did()[..3],
        ["click 주문서", "click 결제하기", "click 목록"]
    );
    assert_eq!(world.tabs(), Vec::<i64>::new());
}

#[tokio::test(start_paused = true)]
async fn an_empty_cell_is_a_value_and_not_the_default() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["textbox 이름", "textbox 메모", "textbox 부서"]);
        }
    });
    world
        .playbook(
            "form",
            &[
                "fill 이름 {{이름}}",
                "fill 메모 {{메모}}",
                "fill 부서 {{부서}}",
            ],
            json!({"variables": [
                {"name": "이름", "required": true},
                {"name": "메모", "defaultValue": "없음"},
                {"name": "부서", "defaultValue": "총무"},
            ]}),
        )
        .await;
    // The table has a column of the same name as a value that was left at its default.
    let table = json!({"name": "명단", "playbookId": "form", "columnMap": {"이름": "이름", "메모": "비고", "부서": ""},
        "data": {"columns": ["이름", "비고", "부서"], "rows": [
            {"이름": "김", "비고": "", "부서": "영업"}, {"이름": "", "비고": "a", "부서": "영업"}]}});
    let id = world.call("batch.create", table).await["batch"]["id"].clone();
    let out = world.call("batch.runNext", json!({ "id": id })).await;
    assert_eq!(out["outcome"]["status"], "ok", "{out}");
    assert_eq!(
        world.did(),
        ["fill 이름 김", "fill 메모 ", "fill 부서 총무"]
    );
    // Without a required value the row fails before anything is typed.
    let out = world.call("batch.runNext", json!({ "id": id })).await;
    assert_eq!(
        out["batch"]["failed"].as_u64().or(Some(1)),
        Some(1),
        "{out}"
    );
    assert!(out["error"].as_str().unwrap().contains("이름"), "{out}");
    assert_eq!(world.did().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_run_the_user_stops_is_over() {
    let stops = |web: &mut Web| {
        let id = web.state.ops.current().unwrap().id;
        web.state.abort_browser(Some(&id));
    };
    let world = World::new(move |web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 결제하기", "button 저장"]),
        "click 저장" => stops(web),
        _ => {}
    });
    world
        .playbook(
            "order",
            &["click 결제하기", "click 저장", "click 저장"],
            json!({}),
        )
        .await;
    let job = json!({"id": "daily", "name": "daily", "playbookId": "order", "allowUnattendedWrite": true,
        "trigger": {"type": "every", "minutes": 60}});
    world
        .call("schedule.save", json!({ "schedule": job }))
        .await;
    let out = world.call("schedule.runNow", json!({"id": "daily"})).await;
    let id = out["handoff"]["id"].clone();
    let stopped = world.ask("handoff.resume", json!({ "id": id })).await;
    assert_eq!(stopped.unwrap_err().code, ErrorCode::Cancelled);
    // Going on from the payment would pay a second time.
    let pauses = world.call("handoff.list", json!({})).await;
    assert_eq!(pauses["handoffs"][0]["resolved"], true, "{pauses}");
    assert_eq!(pauses["handoffs"][0]["resuming"], false, "{pauses}");
    assert_eq!(world.schedule("daily").await["lastStatus"], "cancelled");
    let inbox = world.call("inbox.list", json!({})).await;
    assert_eq!(inbox["items"][0]["title"], "예약 중지: daily", "{inbox}");
    assert_eq!(inbox["items"][0]["severity"], "info", "{inbox}");
    let said = inbox["items"][0]["summary"].as_str().unwrap();
    assert!(said.starts_with("실행을 멈췄습니다."), "{inbox}");
}

#[tokio::test(start_paused = true)]
async fn a_table_waits_while_the_browser_is_in_use() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["textbox 이름"]);
        }
    });
    world
        .playbook(
            "form",
            &["fill 이름 {{이름}}"],
            json!({"variables": [{"name": "이름"}]}),
        )
        .await;
    let table = json!({"name": "명단", "playbookId": "form",
        "data": {"columns": ["이름"], "rows": [{"이름": "김"}]}});
    let id = world.call("batch.create", table).await["batch"]["id"].clone();
    let other = world.occupy();
    let out = world.call("batch.runNext", json!({ "id": id })).await;
    assert_eq!(
        (&out["busy"], &out["done"]),
        (&json!(true), &json!(false)),
        "{out}"
    );
    let row = world.call("batch.get", json!({ "id": id })).await["batch"]["rows"][0].clone();
    assert_eq!(
        (&row["status"], &row["attempts"]),
        (&json!("pending"), &json!(0)),
        "{row}"
    );
    world.state.ops.release(&other).unwrap();
    let out = world.call("batch.runNext", json!({ "id": id })).await;
    assert_eq!(out["outcome"]["status"], "ok", "{out}");
}

#[tokio::test(start_paused = true)]
async fn a_change_that_comes_while_the_browser_is_in_use_is_followed_up_later() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["button 조회"]);
        }
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    let watch = json!({"id": "notice", "name": "notice", "url": "https://app.test/notice", "playbookId": "look"});
    world.call("watch.save", json!({ "watch": watch })).await;
    let other = world.occupy();
    let change = json!({"id": "notice", "eventId": "e1", "summary": "공지 1건 추가"});
    let out = world.call("watch.reportChange", change).await;
    assert!(
        out["inboxItem"]["summary"]
            .as_str()
            .unwrap()
            .contains("공지 1건 추가"),
        "{out}"
    );
    assert_eq!(world.watch("notice").await["lastStatus"], "changed");
    assert_eq!(world.did(), Vec::<String>::new());
    scheduler::tick_once(&world.state).await;
    assert_eq!(world.did(), Vec::<String>::new());
    world.state.ops.release(&other).unwrap();
    scheduler::tick_once(&world.state).await;
    assert_eq!(world.did()[0], "click 조회");
    let saved = world.watch("notice").await;
    assert_eq!(saved["lastStatus"], "ok", "{saved}");
    assert!(
        saved["lastSummary"]
            .as_str()
            .unwrap()
            .contains("공지 1건 추가"),
        "{saved}"
    );
    // Once is enough.
    scheduler::tick_once(&world.state).await;
    assert_eq!(
        world
            .did()
            .iter()
            .filter(|did| *did == "click 조회")
            .count(),
        1
    );

    // Nothing is left to follow up once the watch does something else.
    let other = world.occupy();
    let change = json!({"id": "notice", "eventId": "e2", "summary": "공지 2건 추가"});
    world.call("watch.reportChange", change).await;
    let mut off = watch.clone();
    off["enabled"] = json!(false);
    world.call("watch.save", json!({ "watch": off })).await;
    world.state.ops.release(&other).unwrap();
    scheduler::tick_once(&world.state).await;
    assert_eq!(
        world
            .did()
            .iter()
            .filter(|did| *did == "click 조회")
            .count(),
        1
    );
}

#[tokio::test(start_paused = true)]
async fn a_page_that_loads_once_more_after_its_check_is_read_again() {
    let (mut looked, mut reloaded) = (false, false);
    let world = World::new(move |web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 조회"]),
        "look" => looked = true,
        "list" if looked && !reloaded => {
            reloaded = true;
            web.load(tab, "https://app.test/", &["button 조회"]);
        }
        _ => {}
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    let out = world.run("look", json!({"unattended": true})).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(world.did(), ["click 조회"]);
}

#[tokio::test(start_paused = true)]
async fn what_a_run_has_read_is_still_there_after_a_pause() {
    let world = World::new(|web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 결제하기"]),
        "click 결제하기" => web.load(tab, "https://app.test/memo", &["textbox 메모"]),
        _ => {}
    });
    world
        .playbook(
            "order",
            &["extract 번호", "click 결제하기", "fill 메모 {{steps.번호}}"],
            json!({}),
        )
        .await;
    let out = world
        .run(
            "order",
            json!({"unattended": true, "allowUnattendedWrite": true}),
        )
        .await;
    assert_eq!(out["status"], "paused_handoff", "{out}");
    // Kept for the run alone: the question does not carry around what a page wrote.
    let listed = world.call("handoff.list", json!({})).await;
    for shown in [&out["handoff"], &listed["handoffs"][0]] {
        assert!(!shown.to_string().contains("button 결제하기"), "{shown}");
    }
    let id = out["handoff"]["id"].clone();
    let out = world.call("handoff.resume", json!({ "id": id })).await;
    assert_eq!(out["status"], "ok", "{out}");
    assert_eq!(world.did(), ["click 결제하기", "fill 메모 button 결제하기"]);
}

#[tokio::test(start_paused = true)]
async fn a_password_does_not_go_to_another_site_in_a_window_that_a_page_opened() {
    let own = &["click 로그인 창"][..];
    let partner = &["navigate https://partner.test/", "click 로그인 창"][..];
    for (first, window, typed) in [
        (own, "https://id.app.test/", true),
        (own, "https://other.test/", false),
        // The user has named this one in the playbook.
        (own, "https://sso.example.test/", true),
        // The playbook went to this site itself, and its window stays there.
        (partner, "https://id.partner.test/", true),
        (partner, "https://other.test/", false),
    ] {
        let world = World::new(move |web, tab, what| match what {
            "load https://app.test/" | "load https://partner.test/" => {
                web.show(tab, &["button 로그인 창", "button 조회"]);
            }
            "click 로그인 창" => {
                let form = ["textbox 아이디", "textbox 비밀번호", "button 로그인"];
                web.open(window, &form);
            }
            "click 로그인" => {
                web.tabs.remove(&tab);
            }
            _ => {}
        });
        let login = [
            "fill 아이디 kim",
            "fill 비밀번호 {{비밀번호}}",
            "click 로그인",
            "click 조회",
        ];
        let secret = json!({"variables": [{"name": "비밀번호", "required": true}],
            "urlPatterns": ["https://app.test/*", "https://login.example.test/*"]});
        world
            .playbook("daily", &[first, &login].concat(), secret)
            .await;
        let given = json!({"unattended": true, "variables": {"비밀번호": "s3cret"}});
        let out = world.run("daily", given).await;
        let filled = world
            .did()
            .iter()
            .filter(|did| did.starts_with("fill"))
            .count();
        if typed {
            assert_eq!(
                (&out["status"], filled),
                (&json!("ok"), 2),
                "{window} {out}"
            );
        } else {
            assert_eq!(out["handoff"]["reason"], "login_redirect", "{window} {out}");
            assert_eq!(filled, 0, "{window}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_schedule_that_meets_a_busy_browser_is_not_lost() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["button 조회"]);
        }
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    let job = json!({"id": "daily", "name": "daily", "playbookId": "look",
        "trigger": {"type": "every", "minutes": 60}});
    world
        .call("schedule.save", json!({ "schedule": job }))
        .await;
    // Chrome has been there all the time, but somebody used it when the schedule was due.
    let due = now_ms() - 600_000;
    let mgr = &world.state.automation;
    mgr.update_schedule_if_exists("daily", |job| job.next_due_at = Some(due))
        .unwrap();
    for at in (due - 60_000..now_ms()).step_by(15_000) {
        mgr.browser_seen(at);
    }
    let other = world.occupy();
    scheduler::tick_once(&world.state).await;
    let waiting = world.schedule("daily").await;
    assert_eq!(waiting["nextDueAt"], due, "{waiting}");
    let refused = world.ask("schedule.runNow", json!({"id": "daily"})).await;
    assert_eq!(refused.unwrap_err().code, ErrorCode::BrowserBusy);
    assert_eq!(world.schedule("daily").await["runCount"], 0);
    world.state.ops.release(&other).unwrap();
    scheduler::tick_once(&world.state).await;
    let ran = world.schedule("daily").await;
    let (status, count) = (&ran["lastStatus"], &ran["runCount"]);
    assert_eq!((status, count), (&json!("ok"), &json!(1)), "{ran}");
    let summary = ran["lastSummary"].as_str().unwrap();
    assert!(summary.contains("늦게 실행했습니다"), "{ran}");
}

#[tokio::test(start_paused = true)]
async fn a_schedule_that_was_due_while_chrome_was_away_is_a_missed_one() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["button 조회"]);
        }
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    let mgr = &world.state.automation;
    let due = now_ms() - 600_000;
    for (id, policy) in [("skips", "skip"), ("runs", "run_once")] {
        let job = json!({"id": id, "name": id, "playbookId": "look", "missedPolicy": policy,
            "trigger": {"type": "every", "minutes": 60}});
        world
            .call("schedule.save", json!({ "schedule": job }))
            .await;
        mgr.update_schedule_if_exists(id, |job| job.next_due_at = Some(due))
            .unwrap();
    }
    // It was there before, and has been back for a moment only.
    mgr.browser_seen(due - 90_000);
    scheduler::tick_once(&world.state).await;
    let skipped = world.schedule("skips").await;
    assert_eq!(
        (&skipped["lastStatus"], &skipped["runCount"]),
        (&json!("skipped"), &json!(0)),
        "{skipped}"
    );
    let ran = world.schedule("runs").await;
    assert_eq!(
        (&ran["lastStatus"], &ran["runCount"]),
        (&json!("ok"), &json!(1)),
        "{ran}"
    );
}

#[tokio::test(start_paused = true)]
async fn chrome_is_looked_for_at_every_tick() {
    let world = World::new(|_, _, _| {});
    let (_running, shutdown) = tokio::sync::watch::channel(false);
    scheduler::spawn_scheduler_loop(world.state.clone(), shutdown);
    let reach = &world.state.automation.reach;
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    for tick in 1..=40 {
        reach.lock_or_recover().seen = 0;
        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        assert!(reach.lock_or_recover().seen > 0, "not at tick {tick}");
    }
}

#[test]
fn chrome_was_there_all_the_time_unless_nobody_saw_it_for_a_minute() {
    let home = tempfile::tempdir().unwrap();
    let mgr = super::AutomationManager::new(home.path().into());
    let start = 1_000_000;
    for at in [0, 15_000, 30_000, 85_000] {
        assert_eq!(mgr.browser_seen(start + at), start);
    }
    // The PC slept, or Chrome was closed.
    let back = start + 85_000 + 60_001;
    assert_eq!(mgr.browser_seen(back), back);
    assert_eq!(mgr.browser_seen(back + 15_000), back);
}

#[tokio::test(start_paused = true)]
async fn a_table_waits_for_a_row_that_goes_on_from_its_pause() {
    let counted = Arc::new(Mutex::new(vec![]));
    let seen = counted.clone();
    let world = World::new(move |web, tab, what| match what {
        "load https://app.test/" => web.show(tab, &["button 결제하기"]),
        "click 결제하기" => {
            let tables = web.state.automation.batches.summaries().unwrap();
            seen.lock_or_recover().push(tables[0]["paused"].clone());
        }
        _ => {}
    });
    world.playbook("pay", &["click 결제하기"], json!({})).await;
    let rows = json!({"name": "명단", "playbookId": "pay", "allowUnattendedWrite": true,
        "data": {"columns": ["이름"], "rows": [{"이름": "김"}, {"이름": "이"}]}});
    let id = world.call("batch.create", rows).await["batch"]["id"].clone();
    let out = world.call("batch.runNext", json!({ "id": id })).await;
    let pause = out["outcome"]["handoff"]["id"].clone();
    assert_eq!(out["batch"]["status"], "paused", "{out}");
    let out = world.call("handoff.resume", json!({ "id": pause })).await;
    assert_eq!(out["status"], "ok", "{out}");
    // While that row was on its way, nothing said that the next one may begin.
    assert_eq!(*counted.lock_or_recover(), [json!(1)]);
    let tables = world.call("batch.list", json!({"summary": true})).await;
    let table = &tables["batches"][0];
    assert_eq!(
        (&table["paused"], &table["succeeded"]),
        (&json!(0), &json!(1)),
        "{table}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_table_that_waits_for_the_browser_can_be_stopped() {
    let world = World::new(|_, _, _| {});
    world.playbook("look", &["click 조회"], json!({})).await;
    let rows = json!({"name": "명단", "playbookId": "look",
        "data": {"columns": ["이름"], "rows": [{"이름": "김"}]}});
    let id = world.call("batch.create", rows).await["batch"]["id"].clone();
    world.occupy();
    let next = world.call("batch.runNext", json!({ "id": id }));
    let stop = world.call("batch.control", json!({"id": id, "action": "pause"}));
    let (next, _) = tokio::join!(next, stop);
    assert_eq!(next["batch"]["status"], "paused", "{next}");
    assert_eq!(
        (&next["busy"], &next["done"]),
        (&Value::Null, &json!(false))
    );
}

#[tokio::test(start_paused = true)]
async fn a_table_lets_a_schedule_that_waits_go_first() {
    let world = World::new(|web, tab, what| {
        if what.starts_with("load") {
            web.show(tab, &["button 조회", "button 등록"]);
        }
    });
    world.playbook("look", &["click 조회"], json!({})).await;
    world.playbook("add", &["click 등록"], json!({})).await;
    let job = json!({"id": "daily", "name": "daily", "playbookId": "look",
        "trigger": {"type": "every", "minutes": 60}});
    world
        .call("schedule.save", json!({ "schedule": job }))
        .await;
    let rows = json!({"name": "명단", "playbookId": "add",
        "data": {"columns": ["이름"], "rows": [{"이름": "김"}, {"이름": "이"}, {"이름": "박"}]}});
    let id = world.call("batch.create", rows).await["batch"]["id"].clone();
    let next = async || world.call("batch.runNext", json!({ "id": id })).await;
    // A row is on its way when the schedule is due.
    let due_during_a_row = async || {
        let row = world.occupy();
        let mgr = &world.state.automation;
        mgr.update_schedule_if_exists("daily", |job| job.next_due_at = Some(now_ms() - 1000))
            .unwrap();
        scheduler::tick_once(&world.state).await;
        world.state.ops.release(&row).unwrap();
    };
    due_during_a_row().await;
    assert_eq!(next().await["busy"], true);
    scheduler::tick_once(&world.state).await;
    assert_eq!(world.did(), ["click 조회", "close 1"]);
    for _ in 0..2 {
        let out = next().await;
        assert_eq!(out["outcome"]["status"], "ok", "{out}");
    }

    // One that is switched off meanwhile holds nothing up.
    due_during_a_row().await;
    world
        .call("schedule.toggle", json!({"id": "daily", "enabled": false}))
        .await;
    scheduler::tick_once(&world.state).await;
    let out = next().await;
    assert_eq!(out["outcome"]["status"], "ok", "{out}");
}

/// Every row does this on a page whose button is there after a while, each time anew.
async fn table(rows: usize, steps: &[&str], after: Duration) -> (World, Value) {
    let mut since = Instant::now();
    let world = World::new(move |web, tab, what| match what {
        "load https://app.test/" | "click 조회" => {
            since = Instant::now();
            web.show(tab, &[]);
        }
        "list" if since.elapsed() >= after => web.show(tab, &["button 조회"]),
        _ => {}
    });
    world.playbook("look", steps, json!({})).await;
    let rows = vec![json!({"이름": "김"}); rows];
    let table = json!({"name": "명단", "playbookId": "look",
        "data": {"columns": ["이름"], "rows": rows}});
    let id = world.call("batch.create", table).await["batch"]["id"].clone();
    (world, id)
}

/// How a table stands, in the list and on its own page.
async fn standing(state: &Arc<ServerState>, id: &Value) -> Value {
    let ask = async |method, params| handle_rpc(state, method, &params, None).await.unwrap();
    let list = ask("batch.list", json!({"summary": true})).await;
    let page = ask("batch.get", json!({"id": id, "limit": 100})).await;
    let status = &page["batch"]["status"];
    assert_eq!(&list["batches"][0]["status"], status);
    status.clone()
}

#[tokio::test(start_paused = true)]
async fn a_table_whose_page_is_gone_has_stopped() {
    let (world, id) = table(3, &["click 조회"], Duration::ZERO).await;
    let next = async || {
        let out = world.call("batch.runNext", json!({ "id": id })).await;
        assert_eq!(out["outcome"]["status"], "ok", "{out}");
    };
    let later = async |seconds| {
        sleep(Duration::from_secs(seconds)).await;
        scheduler::tick_once(&world.state).await;
        standing(&world.state, &id).await
    };
    let heard = async || {
        sleep(Duration::from_millis(1)).await;
        let all = std::mem::take(&mut world.web.lock_or_recover().heard);
        all.into_iter()
            .filter(|kind| kind == "batch.changed")
            .count()
    };
    world
        .call("batch.control", json!({"id": id, "action": "resume"}))
        .await;
    next().await;
    heard().await;
    assert_eq!(later(2).await, "running");
    assert_eq!(heard().await, 0);
    // The tab crashed, or Chrome was closed: nobody was left to say so.
    assert_eq!(later(15).await, "paused");
    assert_eq!(heard().await, 1);
    assert_eq!(later(15).await, "paused");
    assert_eq!(heard().await, 0);
    // A page that was only asleep goes on where it was.
    next().await;
    assert_eq!(heard().await, 1);
    assert_eq!(later(2).await, "running");
    // Nor does anybody run it once the Bridge was started again.
    let home = world.state.home.clone();
    let config = crate::config::load_or_init(&home).unwrap();
    let restarted = Arc::new(ServerState::new(home, config));
    assert_eq!(standing(&restarted, &id).await, "paused");
    next().await;
    assert_eq!(later(15).await, "completed");
}

#[tokio::test(start_paused = true)]
async fn a_row_that_takes_long_still_runs() {
    let wait = Duration::from_millis(5500);
    let (world, id) = table(2, &["click 조회", "click 조회"], wait).await;
    let started = Instant::now();
    let row = async {
        let out = world.call("batch.runNext", json!({ "id": id })).await;
        (out, started.elapsed())
    };
    let look = async {
        sleep(Duration::from_millis(10_900)).await;
        scheduler::tick_once(&world.state).await;
        standing(&world.state, &id).await
    };
    let ((out, took), status) = tokio::join!(row, look);
    assert_eq!(out["outcome"]["status"], "ok", "{out}");
    assert!(took >= wait * 2, "{took:?}");
    assert_eq!(status, "running");
}
