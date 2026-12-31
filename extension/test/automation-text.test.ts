// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { batchFacts, conditionText, explain, fixRequest, newsText, outcome, planOf, runText, sourceText, stepText, stopText, took, triggerOf, triggerText, when } from "../src/sidepanel/automation/text";
import type { BatchSummary, HandoffPause, Playbook } from "../src/sidepanel/automation-types";

const HANGUL = /[가-힣]/;

it("tells a time the way a person would, by the day it falls on", () => {
  const now = new Date(2026, 11, 31, 14, 0).getTime();
  const at = (y: number, m: number, d: number, h: number, min: number) => when(new Date(y, m - 1, d, h, min).getTime(), now);
  expect(at(2026, 12, 31, 7, 51)).toBe("오늘 07:51");
  expect(at(2026, 12, 30, 23, 59)).toBe("어제 23:59");
  expect(at(2027, 1, 1, 9, 0)).toBe("내일 09:00");
  expect(at(2027, 1, 5, 9, 0)).toBe("1월 5일 09:00");
  expect(at(2026, 12, 3, 9, 5)).toBe("12월 3일 09:05");
  expect(at(2032, 5, 1, 12, 0)).toBe("2032년 5월 1일 12:00");
});

it("tells how long a run took", () => {
  expect([took(400), took(4200), took(80_000), took(3_720_000)]).toEqual(["1초", "4초", "1분 20초", "1시간 2분"]);
});

it("has a word for every state a run, a schedule or a watch can be left in", () => {
  const states = ["ok", "running", "dispatched", "changed", "paused_handoff", "partial_failure", "needs_self_heal", "execution_unknown", "failed", "skipped", "cancelled"];
  for (const state of states) expect(outcome(state).text, state).toMatch(HANGUL);
  expect(new Set(states.map(state => outcome(state).text)).size).toBe(states.length);
  expect(outcome("ok")).toEqual({ text: "성공", tone: "ok" });
  expect(outcome("paused_handoff")).toEqual({ text: "확인 필요", tone: "bad" });
  expect(outcome("")).toEqual({ text: "아직 실행 안 함", tone: "" });
  // A state a newer Bridge adds is not shown as its code.
  expect(outcome("brand_new_state").text).toMatch(HANGUL);
  expect(["schedule", "watch", "batch", "qa", "handoff"].map(sourceText)).toEqual(["예약", "페이지 감시", "표로 실행", "화면 점검", "이어서 실행"]);
  expect([sourceText("playbook"), sourceText("something")]).toEqual(["", ""]);
});

it("takes a piece of news apart into its name and what happened", () => {
  expect(newsText("페이지 변화 감지: 새 결재: 본사")).toEqual({ name: "새 결재: 본사", what: "페이지 변화 감지" });
  expect(newsText("예약 실행: 아침 공지")).toEqual({ name: "아침 공지", what: "예약 실행" });
  expect(newsText("예약 실패: 아침 공지")).toEqual({ name: "아침 공지", what: "예약 실패" });
  expect(newsText("놓친 예약 건너뜀: 아침 공지")).toEqual({ name: "아침 공지", what: "놓친 예약 건너뜀" });
  expect(newsText("실행 결과 확인 필요 · 아침 공지")).toEqual({ name: "아침 공지", what: "실행 결과 확인 필요" });
  // A title of another shape is shown as it is.
  expect(newsText("'결재함 확인' — 로그인 필요")).toEqual({ name: "'결재함 확인' — 로그인 필요" });
});

it("says which run waits, why, and what the button will do", () => {
  const pause = (reason: HandoffPause["reason"], title: string, more = {}) => stopText({ id: "h", reason, title, detail: "자세한 설명", createdAt: 1, resolved: false, ...more });
  expect(pause("login_redirect", "'그룹웨어 '주간' 조회' — 로그인 화면 감지")).toEqual({ name: "그룹웨어 '주간' 조회", why: "로그인 화면에서 멈췄습니다", go: "로그인했어요, 계속", detail: undefined });
  // A password that was held back is not something the button explains.
  expect(pause("login_redirect", "'조회' — 다른 사이트의 로그인 화면").detail).toBe("자세한 설명");
  expect(pause("captcha2fa", "'조회' — CAPTCHA 또는 2단계 인증 감지")).toMatchObject({ go: "확인했어요, 계속", detail: undefined });
  // Going on here does the step itself, so the button says that it allows it.
  expect(pause("unapproved_write", "'경비' — 3단계 실행 확인 필요", { approveStep: true })).toMatchObject({ name: "경비", go: "허용하고 계속", detail: "자세한 설명" });
  expect(pause("payment", "'경비' — 4단계 결제·송금 확인 필요", { approveStep: true }).go).toBe("허용하고 계속");
  expect(pause("payment", "'경비' — 결제 · 주문 확정 단계 감지").go).toBe("확인했어요, 계속");
  expect(pause("repeated_failure", "브라우저 상태 확인")).toEqual({ name: "브라우저 상태 확인", why: "확인이 필요합니다", go: "확인했어요", detail: "자세한 설명" });
});

it("sums a table job up in its state and the rows that matter", () => {
  const job = (more: Partial<BatchSummary>) => batchFacts({ id: "b", name: "표", status: "idle", playbookId: "p", currentRow: 0, updatedAt: 0, total: 3, succeeded: 0, failed: 0, paused: 0, needsReview: 0, revision: 0, ...more });
  expect(job({})).toEqual({ state: "시작 전", tone: "", facts: ["3행 중 0행 처리"] });
  expect(job({ status: "completed", succeeded: 3 })).toEqual({ state: "마침", tone: "ok", facts: ["3행 중 3행 처리"] });
  expect(job({ status: "paused", succeeded: 1, failed: 1, paused: 1 })).toEqual({ state: "멈춤", tone: "bad", facts: ["3행 중 2행 처리", "실패 1행", "확인 필요 1행"] });
  expect(job({ status: "brand_new" }).state).toMatch(HANGUL);
});

it("hands a playbook to the chat with its steps, and leaves the end for the user", () => {
  const text = fixRequest({ id: "notice", name: "사내 공지", startUrl: "https://demo.test/", variables: [], steps: [{ id: "1", tool: "navigate", url: "https://demo.test/", highRisk: false }, { id: "2", tool: "click", find: "이번 주", highRisk: false }] } as unknown as Playbook);
  // Which playbook the answer is about, so that what it shows can go back into it.
  expect(text).toContain("‘사내 공지’ 플레이북(notice)");
  expect(text).toContain("시작 페이지: https://demo.test/");
  expect(text).toContain("2. ‘이번 주’ 누르기");
  expect(text.endsWith("이렇게 고쳐 주세요: ")).toBe(true);
});

describe("when a schedule runs", () => {
  const cron = (expr: string) => ({ type: "cron" as const, expr, tzOffsetMinutes: 540 });
  it.each([
    [cron("0 9 * * *"), "매일 09:00", "daily"],
    [cron("30 8 * * 1-5"), "평일 08:30", "weekdays"],
    [cron("30 8 * * 1,2,3,4,5"), "평일 08:30", "weekdays"],
    [cron("0 18 * * 5,1"), "매주 월·금 18:00", "weekly"],
    [cron("0 10 * * 7"), "매주 일 10:00", "weekly"],
    [cron("0 9 25 * *"), "매월 25일 09:00", "monthly"],
    [cron("*/10 9-18 * * 1-5"), "직접 정한 일정 (*/10 9-18 * * 1-5)", "cron"],
    [cron("0 9 1 1 *"), "직접 정한 일정 (0 9 1 1 *)", "cron"],
    [{ type: "every" as const, minutes: 30 }, "30분마다", "every"],
    [{ type: "every" as const, minutes: 120 }, "2시간마다", "every"],
    [{ type: "every" as const, minutes: 1440 }, "하루마다", "every"],
  ])("reads %j", (trigger, text, kind) => {
    expect(triggerText(trigger)).toBe(text);
    expect(planOf(trigger).kind).toBe(kind);
  });

  it("writes a choice in the form back as the same schedule", () => {
    const offset = -new Date().getTimezoneOffset();
    for (const expr of ["0 9 * * *", "30 8 * * 1-5", "0 18 * * 1,5", "0 9 25 * *", "*/10 9-18 * * 1-5"]) {
      expect(triggerOf(planOf(cron(expr)))).toEqual({ type: "cron", expr, tzOffsetMinutes: offset });
    }
    expect(triggerOf(planOf({ type: "every", minutes: 45 }))).toEqual({ type: "every", minutes: 45 });
    const atMs = new Date(2032, 4, 1, 12, 0).getTime();
    expect(planOf({ type: "at", atMs })).toMatchObject({ kind: "once", at: "2032-05-01T12:00" });
    expect(triggerOf(planOf({ type: "at", atMs }))).toEqual({ type: "at", atMs });
    expect(triggerText({ type: "at", atMs }, new Date(2032, 4, 1, 8, 0).getTime())).toBe("오늘 12:00 한 번");
    // A new schedule starts from the most common one.
    expect(triggerText(triggerOf(planOf()))).toBe("평일 09:00");
  });
});

it("says what a watch waits for", () => {
  expect(conditionText({ kind: "any_change" })).toBe("내용이 바뀌면");
  expect(conditionText({})).toBe("내용이 바뀌면");
  expect(conditionText({ kind: "keyword_added", keyword: "긴급" })).toBe("‘긴급’ 문구가 나타나면");
  expect(conditionText({ kind: "keyword_removed", keyword: "품절" })).toBe("‘품절’ 문구가 사라지면");
  expect(conditionText({ kind: "table_row_added" })).toBe("표에 새 행이 생기면");
  const number = (operator: string) => conditionText({ kind: "number_threshold", label: "대기", operator, threshold: 10 });
  expect([">", ">=", "<", "<=", "!="].map(number)).toEqual([
    "‘대기’ 숫자가 10보다 크면", "‘대기’ 숫자가 10 이상이면", "‘대기’ 숫자가 10보다 작으면", "‘대기’ 숫자가 10 이하이면", "‘대기’ 숫자가 10이 아니면",
  ]);
});

it("puts every step into words instead of tool names", () => {
  const variables = [{ name: "q", label: "검색어", defaultValue: "", required: true, sensitive: false }];
  const say = (step: Record<string, unknown>) => stepText({ id: "s", highRisk: false, tool: "click", ...step } as never, variables);
  expect(say({ tool: "navigate", url: "https://intra.test/board/" })).toBe("intra.test/board 열기");
  expect(say({ find: "이번 주" })).toBe("‘이번 주’ 누르기");
  expect(say({ tool: "browser_click", find: "행", mode: "double" })).toBe("‘행’ 두 번 누르기");
  expect(say({ find: "행", mode: "right" })).toBe("‘행’ 오른쪽 버튼으로 누르기");
  expect(say({ find: "보고서", mode: "hover" })).toBe("‘보고서’에 마우스 올리기");
  expect(say({ tool: "fill", find: "검색어", text: "{{q}}" })).toBe("‘검색어’ 입력하기");
  expect(say({ tool: "fill", find: "찾기", text: "{{ q }} 2027" })).toBe("‘찾기’에 ‘[검색어] 2027’ 입력하기");
  expect(say({ tool: "fill", find: "메모", text: "" })).toBe("‘메모’ 비우기");
  expect(say({ tool: "select", find: "부서", option: "개발" })).toBe("‘부서’에서 ‘개발’ 고르기");
  expect(say({ tool: "select", find: "동의", checked: true })).toBe("‘동의’ 켜기");
  expect(say({ tool: "select", find: "동의", checked: false })).toBe("‘동의’ 끄기");
  expect(say({ tool: "press", key: "Enter" })).toBe("Enter 키 누르기");
  expect(say({ tool: "scroll", direction: "down" })).toBe("아래로 스크롤하기");
  expect(say({ tool: "wait", text: "완료" })).toBe("‘완료’ 문구가 나올 때까지 기다리기");
  expect(say({ tool: "wait", waitFor: { element: "저장" } })).toBe("‘저장’ 항목이 나올 때까지 기다리기");
  expect(say({ tool: "wait" })).toBe("화면이 준비될 때까지 기다리기");
  expect(say({ tool: "extract", kind: "table" })).toBe("표 읽기");
  expect(say({ tool: "extract", kind: "text", saveAs: "code" })).toBe("본문 읽기");
  expect(say({ tool: "snapshot" })).toBe("화면 확인하기");
  // A step from a newer Bridge or an imported skill still reads as a sentence.
  expect(say({ tool: "mystery", find: "무엇" })).toMatch(HANGUL);
});

describe("what the Bridge says in English", () => {
  const samples: Array<[string, string, string]> = [
    ["batch.rs", "Path must stay strictly inside a configured profile working directory", "작업 폴더"],
    ["batch.rs", "Configure a harness profile working directory before using local file handoff", "작업 폴더"],
    ["batch.rs", "Credential directories are not accessible", "폴더"],
    ["batch.rs", "Selected path is not a regular file", "파일"],
    ["batch.rs", "The file must be valid UTF-8, UTF-16 or Windows Korean text", "UTF-8"],
    ["batch.rs", "CSV exceeds 5,000 rows limit", "5,000행"],
    ["batch.rs", "Spreadsheet exceeds 10 MiB limit", "10MB"],
    ["batch.rs", "Unclosed quoted field in delimited input", "따옴표"],
    ["batch.rs", "Corrupt spreadsheet archive central directory", "엑셀 파일"],
    ["batch_store.rs", "Batch job not found", "표 작업"],
    ["batch_store.rs", "A row of this batch is already running.", "실행 중"],
    ["mod.rs", "No previous playbook revision to restore", "이전 버전"],
    ["mod.rs", "Another Chrome profile is currently selected for automation. Switch browser selection in the Browser tab first.", "브라우저 탭"],
    ["mod.rs", "Playbook not found", "플레이북"],
    ["mod.rs", "Schedule not found", "예약"],
    ["replay.rs", "Failed to open background tab for playbook", "탭"],
    ["site_notes.rs", "urlPattern must share the same origin as the site note", "사이트"],
    ["site_notes.rs", "origin must be a valid http:// or https:// origin", "주소"],
    ["site_notes.rs", "site note body is required", "내용"],
    ["playbook.rs", "playbook name is required", "이름"],
    ["scheduler.rs", "schedule name is required", "이름"],
    ["scheduler.rs", "schedule requires either a playbookId or a prompt", "플레이북"],
    ["scheduler.rs", "watch url must start with http:// or https://", "주소"],
    ["cron.rs", "cron expression must have 5 fields: minute hour day month weekday", "다섯 칸"],
    ["cron.rs", "cron expression names a calendar date that never occurs (e.g. Feb 31)", "날짜"],
  ];
  it.each(samples)("%s: %s", (file, message, korean) => {
    const source = readFileSync(join(__dirname, "..", "..", "bridge/src/automation", file), "utf8").replace(/\\\n\s*/g, "");
    expect(source).toContain(message);
    const said = explain(message);
    expect(said.text).toContain(korean);
    // Names of formats and products are the only Latin words left.
    expect(said.text.replace(/UTF-8|CSV|TSV|JSON|XLSX|Chrome|https?:\/\//g, "")).not.toMatch(/[A-Za-z]{3,}/);
    expect(said.original).toBe(message);
  });

  it("names what was missing", () => {
    expect(explain("Missing required playbook variable: 부서").text).toBe("‘부서’ 값을 입력하세요.");
    expect(explain("Sheet not found: 2월").text).toContain("‘2월’");
    expect(explain("Unsupported batch file format '.docx'; use .csv, .tsv, .json, or .xlsx").text).toContain("CSV");
    expect(explain("Store item limit reached (500); delete old entries before creating new ones").text).toContain("500");
  });

  it("passes the user's own language through and never leaves a bare English sentence", () => {
    expect(explain("이 예약은 이미 실행 중입니다.")).toEqual({ text: "이 예약은 이미 실행 중입니다." });
    expect(explain("Bridge is not connected").text).toContain("Bridge에 연결되어 있지 않습니다");
    expect(explain("something nobody has seen before")).toEqual({ text: "처리하지 못했습니다.", original: "something nobody has seen before" });
  });

  it("explains the reason inside a run's summary, which starts in Korean", () => {
    expect(runText('3단계에서 실패했습니다. No enabled element named "이번 주" was found after 5000 ms.')).toBe("3단계에서 실패했습니다. ‘이번 주’ 항목을 찾지 못했습니다.");
    expect(runText("'공지' 3단계를 마쳤습니다.")).toBe("'공지' 3단계를 마쳤습니다.");
    expect(runText("2단계 실행 결과를 직접 확인하세요. The tab was closed")).toMatch(/^2단계 실행 결과를 직접 확인하세요\. [가-힣]/);
    expect(runText("")).toBe("");
  });
});
