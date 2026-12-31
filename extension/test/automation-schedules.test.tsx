import { act } from "react";
import { AutomationHub } from "../src/sidepanel/AutomationHub";
import { browser, button, calls, changed, check, click, field, host, local, methods, params, pick, render, serve, setField, text } from "./automation-fixture";

const now = Date.now(), offset = -new Date().getTimezoneOffset();
const variables = [
  { name: "부서", label: "부서", defaultValue: "", required: true, sensitive: false },
  { name: "메모", label: "메모", defaultValue: "없음", required: false, sensitive: false },
  { name: "비밀번호", label: "비밀번호", defaultValue: "", required: true, sensitive: true },
];
const choices = [{ id: "notice", name: "사내 공지 확인", variables: [] }, { id: "expense", name: "경비 정산 입력", variables }];
const daily = { id: "daily", name: "아침 공지", enabled: true, trigger: { type: "cron", expr: "0 9 * * 1-5", tzOffsetMinutes: 300 }, missedPolicy: "run_once", sessionIsolation: "dedicated", profileId: "work", playbookId: "expense", prompt: "결과를 요약해 주세요", variables: { 부서: "개발" }, allowUnattendedWrite: true, nextDueAt: now + 864e5, lastRunAt: now - 1000, lastStatus: "partial_failure", lastSummary: "에이전트에게 지시를 전달하지 못했습니다.", runCount: 3, dedicatedSessionId: "ses", createdAt: 1, updatedAt: 2 };
const off = { ...daily, id: "off", name: "멈춘 예약", enabled: false, nextDueAt: undefined, lastStatus: "", lastRunAt: undefined, lastSummary: "", runCount: 0 };
const inbox = { id: "inbox", name: "결재함", enabled: true, url: "https://demo.test/inbox", intervalMinutes: 30, condition: { kind: "number_threshold", label: "대기", operator: "<=", threshold: 7 }, playbookId: "expense", prompt: "알려 주세요", variables: { 부서: "총무" }, allowUnattendedWrite: true, sessionIsolation: "per_run", lastStatus: "changed", lastSummary: "‘대기’ 9 → 7", lastChangedAt: now - 1000, triggerCount: 2, recentEvents: ["change-1"], createdAt: 1, updatedAt: 2 };
const lists = (more = {}) => serve({
  "schedule.list": { schedules: [daily, off], choices }, "watch.list": { watches: [inbox] }, "profile.list": { profiles: [{ id: "work", name: "업무 PC" }, { id: "home", name: "집" }] },
  "schedule.save": ({ schedule }: any) => ({ schedule: { ...schedule, id: schedule.id || "new", nextDueAt: now + 864e5 } }), "watch.save": ({ watch }: any) => ({ watch: { ...watch, id: watch.id || "new" } }), ...more,
});
const show = async () => {
  await render(<AutomationHub connected visible unread={0} onDraftToChat={vi.fn()} onSendPromptToChat={vi.fn()} />);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent === "예약·감시")!.click());
};
const rows = (section: string) => [...host.querySelectorAll(`[aria-label="${section}"] li`)].map(li => li.textContent ?? "");
const open = (section: string, index = 0) => act(async () => host.querySelectorAll<HTMLButtonElement>(`[aria-label="${section}"] .hub-text`)[index]!.click());
const alert = () => host.querySelector('[role="alert"]')?.textContent;

it("lists what is planned and how it went, with no form in the way", async () => {
  lists();
  local.pageWatchChecked = { inbox: { at: now, summary: "변화 없음" } };
  await show();
  expect(host.querySelector("input, select, textarea")).toBeNull();
  expect(rows("예약")[0]).toMatch(/^아침 공지평일 09:00 · 다음 내일 \d\d:\d\d후속 작업 실패 · (오늘|어제) \d\d:\d\d · 에이전트에게 지시를 전달하지 못했습니다\./);
  expect(rows("예약")[1]).toBe("멈춘 예약평일 09:00 · 멈춤아직 실행 안 함");
  expect(rows("페이지 감시")[0]).toMatch(/^결재함‘대기’ 숫자가 7 이하이면 · 30분마다마지막 확인 (오늘|어제) \d\d:\d\d · 변화 없음/);
});

it("runs, stops, restarts and deletes from the row, asking only before it deletes", async () => {
  lists({ "schedule.runNow": { summary: "'경비 정산 입력' 3단계를 마쳤습니다." }, "watch-check-now": { triggered: false, summary: "변화 없음" } });
  await show();
  await click("아침 공지 실행");
  expect(params("schedule.runNow")).toEqual({ id: "daily" });
  expect(host.querySelector('[role="status"]')!.textContent).toContain("3단계를 마쳤습니다");
  await pick("아침 공지 메뉴", "멈추기");
  expect(params("schedule.toggle")).toEqual({ id: "daily", enabled: false });
  await pick("멈춘 예약 메뉴", "다시 켜기");
  expect(params("schedule.toggle")).toEqual({ id: "off", enabled: true });
  await pick("아침 공지 메뉴", "삭제");
  expect(methods()).not.toContain("schedule.delete");
  await click("삭제 확인");
  expect(params("schedule.delete")).toEqual({ id: "daily" });

  await click("결재함 지금 확인");
  expect(calls.find(call => call.kind === "watch-check-now")!.watch).toEqual(inbox);
  expect(host.querySelector('[role="status"]')!.textContent).toContain("변화 없음");
  await pick("결재함 메뉴", "멈추기");
  expect(params("watch.save")).toEqual({ watch: { ...inbox, enabled: false } });
  await pick("결재함 메뉴", "삭제", true);
  expect(params("watch.delete")).toEqual({ id: "inbox" });
});

it("leads to the conversation in the environment where it was held", async () => {
  const held = { dedicatedSessionId: "ses-9", dedicatedProfileId: "home" }, asked = vi.fn();
  lists({ "schedule.list": { schedules: [{ ...daily, ...held }], choices }, "watch.list": { watches: [{ ...inbox, ...held, dedicatedProfileId: undefined, profileId: "work" }] } });
  await render(<AutomationHub connected visible unread={0} onDraftToChat={vi.fn()} onSendPromptToChat={vi.fn()} onOpenSession={asked} />);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent === "예약·감시")!.click());
  await pick("아침 공지 메뉴", "대화 열기");
  expect(asked).toHaveBeenLastCalledWith("ses-9", "home");
  await pick("결재함 메뉴", "대화 열기");
  expect(asked).toHaveBeenLastCalledWith("ses-9", "work");
});

it("says that the playbook is gone, and asks for another instead of running nothing", async () => {
  lists({ "schedule.list": { schedules: [off], choices: [choices[0]] }, "watch.list": { watches: [inbox] } });
  await show();
  expect(rows("예약")[0]).toContain("평일 09:00 · 실행할 플레이북 없음");
  expect(rows("페이지 감시")[0]).toContain("30분마다 · 실행할 플레이북 없음");
  expect(button("멈춘 예약 실행")).toBeUndefined();
  await click("멈춘 예약 메뉴");
  const menu = host.querySelector(".session-menu-popover")!.textContent!;
  expect(menu).toContain("삭제");
  expect(menu).not.toMatch(/다시 켜기|플레이북 보기/);
  await open("예약");
  await click("저장");
  expect(alert()).toContain("실행할 플레이북을 고르세요.");
  await setField("할 일", "notice");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "off", playbookId: "notice" });
});

it("turns a one-time schedule whose time has passed on again once it gets a new time, and not before", async () => {
  const once = { ...off, id: "once", name: "한 번 점검", trigger: { type: "at", atMs: now - 6e4 }, playbookId: "notice", variables: {}, prompt: "", profileId: undefined, lastStatus: "ok", lastRunAt: now - 6e4, runCount: 1 };
  // It was skipped while Chrome was off, or paused until its time had passed: there is nothing left to turn on either.
  lists({ "schedule.list": { schedules: [once, { ...once, id: "late", name: "놓친 점검", lastStatus: "skipped", runCount: 0 }, { ...once, id: "later", name: "멈춘 점검", trigger: { type: "at", atMs: now + 864e5 }, runCount: 1 }], choices },
    "schedule.save": ({ schedule }: any) => ({ schedule: { ...schedule, nextDueAt: schedule.enabled ? now + 864e5 : undefined } }) });
  await show();
  const states = rows("예약").map(row => /끝남|멈춤/.exec(row)?.[0]);
  expect(states).toEqual(["끝남", "끝남", "멈춤"]);
  await click("놓친 점검 메뉴");
  expect(host.querySelector(".session-menu-popover")!.textContent).not.toContain("다시 켜기");
  await click("놓친 점검 메뉴");
  await click("멈춘 점검 메뉴");
  expect(host.querySelector(".session-menu-popover")!.textContent).toContain("다시 켜기");
  await click("멈춘 점검 메뉴");
  await open("예약");
  await setField("이름", "다시 점검");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "once", enabled: false, trigger: once.trigger });
  expect(host.querySelector('[role="status"]')!.textContent).toContain("이미 지난 시각이라 실행하지 않습니다. 다시 실행하려면 날짜와 시각을 새로 고르세요.");
  await open("예약");
  await setField("날짜와 시각", "2032-05-01T12:00");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "once", enabled: true, trigger: { type: "at", atMs: new Date(2032, 4, 1, 12).getTime() } });
  expect(host.querySelector('[role="status"]')!.textContent).toContain("다음 실행은");
});

it("says that the environment is gone instead of naming another one", async () => {
  lists({ "schedule.list": { schedules: [{ ...daily, profileId: "sold" }], choices } });
  await show();
  await open("예약");
  const environment = field("실행 환경") as HTMLSelectElement;
  expect([...environment.options].map(option => option.text)).toEqual(["기본 환경", "업무 PC", "집", "없는 환경"]);
  expect(environment.value).toBe("sold");
  await click("저장");
  expect(alert()).toContain("실행 환경을 고르세요.");
  await setField("실행 환경", "home");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "daily", profileId: "home" });
});

it.each([
  ["매일", async () => setField("시각", "08:30"), { type: "cron", expr: "30 8 * * *", tzOffsetMinutes: offset }],
  ["평일", async () => {}, { type: "cron", expr: "0 9 * * 1-5", tzOffsetMinutes: offset }],
  ["매주", async () => { await click("금"); await setField("시각", "18:00"); }, { type: "cron", expr: "0 18 * * 1,5", tzOffsetMinutes: offset }],
  ["매월", async () => setField("날짜", "25"), { type: "cron", expr: "0 9 25 * *", tzOffsetMinutes: offset }],
  ["일정한 간격", async () => setField("간격(분)", "45"), { type: "every", minutes: 45 }],
  ["한 번만", async () => setField("날짜와 시각", "2032-05-01T12:00"), { type: "at", atMs: new Date(2032, 4, 1, 12).getTime() }],
  ["직접 입력", async () => setField("분 시 일 월 요일", "*/10 9-18 * * 1-5"), { type: "cron", expr: "*/10 9-18 * * 1-5", tzOffsetMinutes: offset }],
])("plans %s", async (kind, set, trigger) => {
  lists();
  await show();
  await pick("새로 만들기", "예약");
  await setField("이름", "점검");
  await setField("언제", [...(field("언제") as HTMLSelectElement).options].find(option => option.textContent === kind)!.value);
  await set();
  await setField("할 일", "notice");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "", name: "점검", enabled: true, trigger, playbookId: "notice", prompt: "", variables: {}, allowUnattendedWrite: false, missedPolicy: "skip", sessionIsolation: "per_run" });
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/다음 실행은 내일 \d\d:\d\d/);
  expect(host.querySelector("select")).toBeNull();
});

it("gives a scheduled playbook its values, and says which ones it will not keep", async () => {
  lists();
  await show();
  await pick("새로 만들기", "예약");
  await click("저장");
  expect(alert()).toContain("이름을 입력하세요");
  await setField("이름", "경비");
  await setField("할 일", "expense");
  expect(text()).toContain("비밀번호는 저장하지 않습니다");
  await click("저장");
  expect(alert()).toContain("‘부서’ 값을 입력하세요.");
  await setField("부서", "개발");
  await check("확인 없이 제출·저장까지 실행");
  await setField("끝난 뒤 맡길 일", "요약해 주세요");
  await setField("실행 환경", "home");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ playbookId: "expense", variables: { 부서: "개발" }, allowUnattendedWrite: true, prompt: "요약해 주세요", profileId: "home" });
});

it("hands a scheduled instruction to an agent when no playbook is chosen", async () => {
  lists();
  await show();
  await pick("새로 만들기", "예약");
  await setField("이름", "요약");
  await setField("할 일", ":prompt");
  await click("저장");
  expect(alert()).toContain("지시를 적으세요");
  await setField("지시", "어제 메일을 요약해 주세요");
  await setField("놓친 예약", "run_once");
  await setField("대화", "dedicated");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ prompt: "어제 메일을 요약해 주세요", missedPolicy: "run_once", sessionIsolation: "dedicated" });
  expect(params("schedule.save")!.schedule.playbookId).toBeUndefined();
});

it("keeps everything else when a schedule only gets a new name, also what happened meanwhile", async () => {
  lists();
  await show();
  await open("예약");
  expect((field("부서") as HTMLInputElement).value).toBe("개발");
  await setField("이름", "저녁 공지");
  const ran = { ...daily, lastStatus: "ok", runCount: 4 };
  lists({ "schedule.list": { schedules: [ran, off], choices } });
  await changed("schedule.ran");
  await click("저장");
  // Not even the time zone it was made in changes with the name.
  expect(params("schedule.save")!.schedule).toEqual({ ...ran, name: "저녁 공지" });
  await open("예약", 1);
  await setField("이름", "아직 멈춤");
  await click("저장");
  expect(params("schedule.save")!.schedule).toMatchObject({ id: "off", enabled: false });
});

it("watches the page the user looks at, for what they choose", async () => {
  lists();
  await show();
  await pick("새로 만들기", "페이지 감시");
  expect([(field("페이지 주소") as HTMLInputElement).value, (field("이름") as HTMLInputElement).value]).toEqual(["https://demo.test/board?page=2", "게시판"]);
  await setField("확인 간격(분)", "8");
  await click("저장");
  expect(params("watch.save")!.watch).toMatchObject({ id: "", name: "게시판", enabled: true, url: "https://demo.test/board?page=2", intervalMinutes: 8, condition: { kind: "any_change" }, prompt: "", variables: {}, allowUnattendedWrite: false });
  expect(params("watch.save")!.watch.playbookId).toBeUndefined();

  await pick("새로 만들기", "페이지 감시");
  await setField("이럴 때", "keyword_added");
  await click("저장");
  expect(alert()).toContain("문구를 입력하세요");
  await setField("문구", "완료");
  await setField("그러면", "expense");
  await setField("부서", "총무");
  await click("저장");
  expect(params("watch.save")!.watch).toMatchObject({ condition: { kind: "keyword_added", keyword: "완료" }, playbookId: "expense", variables: { 부서: "총무" } });

  await pick("새로 만들기", "페이지 감시");
  await setField("이럴 때", "number_threshold");
  await setField("숫자 앞의 이름", "대기 티켓");
  await setField("기준", "7");
  await setField("비교", "<");
  await setField("그러면", ":prompt");
  await setField("지시", "담당자에게 알려 주세요");
  await click("저장");
  expect(params("watch.save")!.watch).toMatchObject({ condition: { kind: "number_threshold", label: "대기 티켓", operator: "<", threshold: 7 }, prompt: "담당자에게 알려 주세요" });
});

it("does not type over an address the user has already entered, and leaves it empty on a page it cannot watch", async () => {
  lists();
  browser.active = { id: 5, windowId: 1, url: "chrome://settings", title: "설정" };
  await show();
  await pick("새로 만들기", "페이지 감시");
  expect((field("페이지 주소") as HTMLInputElement).value).toBe("");
  await setField("이름", "감시");
  await click("저장");
  expect(alert()).toContain("http:// 또는 https://");
  browser.active = { id: 5, windowId: 1, url: "https://demo.test/board?page=2", title: "게시판" };
});

it("names a watch after the page in front of the user only when it is about that page", async () => {
  lists();
  const asked = async (id: number, url: string) => {
    await render(<AutomationHub connected visible unread={0} request={{ id, page: { name: "watch", preset: { url } } }} onDraftToChat={vi.fn()} onSendPromptToChat={vi.fn()} />);
    return [(field("페이지 주소") as HTMLInputElement).value, (field("이름") as HTMLInputElement).value];
  };
  expect(await asked(1, "https://demo.test/board?page=2")).toEqual(["https://demo.test/board?page=2", "게시판"]);
  expect(await asked(2, "https://demo.test/orders")).toEqual(["https://demo.test/orders", ""]);
});

it("keeps everything else when a watch only gets a new name", async () => {
  lists();
  await show();
  await open("페이지 감시");
  await setField("이름", "새 결재함");
  await click("저장");
  expect(params("watch.save")!.watch).toEqual({ ...inbox, name: "새 결재함" });
});

it("goes back without saving, and says when what was open has been deleted", async () => {
  lists();
  await show();
  await open("예약");
  await setField("이름", "버릴 이름");
  await click("취소");
  expect(methods()).not.toContain("schedule.save");
  await open("예약");
  lists({ "schedule.list": { schedules: [off], choices } });
  await changed("schedule.deleted");
  expect(text()).toContain("삭제된 항목입니다");
  await click("예약·감시");
  expect(rows("예약")).toHaveLength(1);
  expect(button("저장")).toBeUndefined();
});
