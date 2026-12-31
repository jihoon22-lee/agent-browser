import { act } from "react";
import { AutomationHub } from "../src/sidepanel/AutomationHub";
import { useAttentionCount } from "../src/sidepanel/automation-events";
import { browser, button, calls, changed, check, click, field, focused, host, methods, opened, params, pick, render, serve, setField, tell, text, updated } from "./automation-fixture";

const drafted = vi.fn(), sent = vi.fn();
const hub = (props = {}) => <AutomationHub connected visible unread={0} onDraftToChat={drafted} onSendPromptToChat={sent} {...props} />;
const now = Date.now(), minutes = (n: number) => now - n * 60_000;
const tab = async (label: string) => {
  const el = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(item => item.textContent?.startsWith(label));
  expect(el, `tab ${label}`).toBeDefined();
  await act(async () => el!.click());
};
const rows = () => [...host.querySelectorAll(".hub-list > li")].map(li => li.textContent ?? "");

const notice = { id: "notice", name: "사내 공지 확인", description: "새 공지를 모읍니다", startUrl: "https://demo.test/", urlPatterns: ["https://demo.test/*"], variables: [], steps: [
  { id: "s1", tool: "navigate", url: "https://demo.test/", highRisk: false }, { id: "s2", tool: "click", find: "이번 주", highRisk: false },
], markdown: "직접 쓴 안내", allowUnattendedWrite: false, createdAt: 5, updatedAt: 6 };
const expense = { ...notice, id: "expense", name: "경비 정산 입력", variables: [
  { name: "부서", label: "부서", defaultValue: "", required: true, sensitive: false },
  { name: "메모", label: "메모", defaultValue: "없음", required: false, sensitive: false },
  { name: "비밀번호", label: "비밀번호", defaultValue: "", required: true, sensitive: true },
] };
const audit = (more = {}) => ({ id: "a1", source: "playbook", title: "사내 공지 확인", playbookId: "notice", status: "ok", startedAt: minutes(5) - 4000, finishedAt: minutes(5), stepCount: 3, summary: "'사내 공지 확인' 3단계를 마쳤습니다.", ...more });
const stop = (more = {}) => ({ id: "h1", reason: "login_redirect", title: "'사내 공지 확인' — 로그인 화면 감지", detail: "Chrome 탭에서 직접 로그인한 뒤 계속하세요.", tabId: 17, playbookId: "notice", resumeStep: 1, createdAt: minutes(3), resolved: false, ...more });
const daily = { id: "daily", name: "아침 공지", enabled: true, trigger: { type: "cron", expr: "0 9 * * 1-5", tzOffsetMinutes: 540 }, missedPolicy: "skip", sessionIsolation: "per_run", playbookId: "notice", prompt: "", variables: {}, allowUnattendedWrite: false, nextDueAt: now + 864e5, lastRunAt: minutes(60), lastStatus: "ok", lastSummary: "", runCount: 3, createdAt: 1, updatedAt: 2 };
const watch = { id: "watch", name: "결재함", enabled: true, url: "https://demo.test/inbox", intervalMinutes: 15, condition: { kind: "keyword_added", keyword: "긴급" }, prompt: "", variables: {}, allowUnattendedWrite: false, sessionIsolation: "per_run", lastStatus: "", lastSummary: "", triggerCount: 0, createdAt: 1, updatedAt: 2 };
const table = { id: "table", name: "거래처 표", status: "paused", playbookId: "notice", currentRow: 1, updatedAt: 2, total: 3, succeeded: 1, failed: 0, paused: 0, needsReview: 0, revision: 1 };
const choices = [notice, expense].map(({ id, name, variables }) => ({ id, name, variables }));
const ok = { status: "ok", completedSteps: 3, totalSteps: 3, auditId: "a1", summary: "'사내 공지 확인' 3단계를 마쳤습니다." };
const broken = { status: "needs_self_heal", completedSteps: 1, totalSteps: 3, tabId: 53, auditId: "a2", summary: "2단계에서 실패했습니다. No enabled element is named \"이번 주\" was found and nothing ran. Use a ref from browser_snapshot.", selfHeal: { playbookId: "notice", prompt: "진단 요청", snapshot: { title: "fixture" } } };

beforeEach(() => { drafted.mockClear(); sent.mockClear(); });

describe("what is loaded, and when", () => {
  it("reads only the lists the view shows, and only those that are not there yet", async () => {
    await render(hub({ visible: false }));
    expect(methods()).toEqual([]);
    await render(hub());
    expect(methods().sort()).toEqual(["audit.list", "batch.list", "handoff.list", "playbook.list", "schedule.list", "watch.list"]);
    expect(params("audit.list")).toEqual({ summary: true });
    expect(params("batch.list")).toEqual({ summary: true });
    calls.length = 0;
    await tab("예약·감시");
    expect(methods()).toEqual(["profile.list"]);
    calls.length = 0;
    await tab("기록");
    expect(methods().sort()).toEqual(["audit.list", "inbox.list"]);
    calls.length = 0;
    await render(hub({ visible: false }));
    await changed("schedule.ran", "playbook.saved");
    expect(methods()).toEqual([]);
  });

  it("follows changes by itself, reading a burst once and leaving other lists alone", async () => {
    await render(hub());
    expect(button("새로 고침")).toBeUndefined();
    calls.length = 0;
    await changed("audit.saved", "audit.saved", "handoff.paused", "sitenote.saved");
    expect(methods().sort()).toEqual(["audit.list", "handoff.list"]);
    calls.length = 0;
    await changed("audit.failed");
    expect(text()).toContain("실행 기록을 남기지 못했습니다");
  });

  it("does not call a list empty before it has been read, and offers another try when it cannot be", async () => {
    let answer!: (value: unknown) => void;
    serve({ "playbook.list": () => new Promise(resolve => { answer = resolve; }) });
    await render(hub());
    expect(text()).not.toContain("저장한 플레이북이 없습니다");
    await act(async () => answer({ playbooks: [] }));
    expect(text()).toContain("저장한 플레이북이 없습니다");

    serve({ "batch.list": () => { throw Error("Store file is unreadable"); } });
    await tab("표로 실행");
    await changed("batch.changed");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("목록을 불러오지 못했습니다");
    expect(host.querySelector('[role="alert"]')!.textContent).not.toMatch(/^Store/);
    serve({ "batch.list": { batches: [table] } });
    await click("다시 시도");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(rows()[0]).toContain("거래처 표");
  });

  it("drops an answer or a failure that belongs to a view the user has left", async () => {
    let fail!: (error: Error) => void;
    serve({ "inbox.list": () => new Promise((_, reject) => { fail = reject; }), "sitenote.list": { notes: [] } });
    await render(hub());
    await tab("기록");
    await tab("사이트");
    await act(async () => fail(Error("이전 화면의 오류")));
    expect(text()).not.toContain("이전 화면의 오류");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("explains what to do while the Bridge is away", async () => {
    await render(hub({ connected: false }));
    expect(text()).toContain("Bridge에 연결되면");
    expect(host.querySelector('[role="tab"]')).toBeNull();
    expect(methods()).toEqual([]);
  });

  it("counts news and waiting runs for the panel's own tab without loading any list", async () => {
    const Count = ({ connected = true }) => { const { unread, pending } = useAttentionCount(connected); return <p>{unread}+{pending}</p>; };
    serve({ "inbox.list": { unread: 2, pending: 1 } });
    await render(<Count />);
    expect(calls).toEqual([{ kind: "bridge", method: "inbox.list", params: { summary: true } }]);
    expect(text()).toBe("2+1");
    calls.length = 0;
    await changed(...Array(20).fill("schedule.ran"), "playbook.saved");
    expect(methods()).toEqual(["inbox.list"]);
    await render(<Count connected={false} />);
    expect(text()).toBe("0+0");
  });
});

describe("what another part of the panel asks for", () => {
  it("opens over the list it belongs to, with a word on what was done", async () => {
    serve({ "schedule.list": { schedules: [], choices }, "playbook.list": { playbooks: [notice] }, "schedule.save": { schedule: { ...daily, nextDueAt: undefined } } });
    const asks = { id: 1, page: { name: "schedule", preset: { name: "공지 정리", prompt: "공지를 정리해 주세요", trigger: { type: "cron", expr: "0 9 * * *", tzOffsetMinutes: 540 } } } } as const;
    await render(hub({ request: asks }));
    expect(host.querySelector("h2")!.textContent).toBe("새 예약");
    expect([field("이름").value, field("언제").value, field("할 일").value, field("지시").value]).toEqual(["공지 정리", "daily", ":prompt", "공지를 정리해 주세요"]);
    await click("저장");
    expect(host.querySelector('[aria-selected="true"]')!.textContent).toContain("예약·감시");

    await tab("사이트");
    const draft = { ...notice, id: "", name: "문서 정리", steps: [...notice.steps, { id: "s3", tool: "click", find: "", highRisk: false }] };
    await render(hub({ request: { id: 2, page: { name: "draft", draft }, message: { text: "3단계의 항목 이름을 알 수 없어 비워 두었습니다." } } }));
    expect(host.querySelector("h2")!.textContent).toBe("새 플레이북");
    expect(text()).toContain("3단계의 항목 이름을 알 수 없어 비워 두었습니다.");
    // The same request again is not a new one.
    await click("취소");
    await render(hub({ request: { id: 2, page: { name: "draft", draft } } }));
    expect(host.querySelector('[aria-selected="true"]')!.textContent).toBe("플레이북");
  });

  it("does not save a step that does not say what it is about", async () => {
    const draft = { ...notice, id: "", name: "문서 정리", steps: [notice.steps[1], { id: "s2", tool: "fill", find: "", text: "{{값}}", highRisk: false }] };
    serve({ "playbook.save": ({ playbook }: any) => ({ playbook }) });
    await render(hub({ request: { id: 3, page: { name: "draft", draft } } }));
    expect(field("입력할 칸").value).toBe("");
    await click("접기");
    await click("저장");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("2단계의 ‘입력할 칸’을 적으세요.");
    expect(params("playbook.save")).toBeUndefined();
    await setField("입력할 칸", "제목");
    await click("저장");
    expect(params("playbook.save")!.playbook.steps[1]).toMatchObject({ find: "제목", text: "{{값}}" });
  });
});

it("does not ask for what an earlier step reads", async () => {
  const steps = [{ id: "s1", tool: "extract", kind: "text", saveAs: "코드", highRisk: false }, { id: "s2", tool: "fill", find: "코드", text: "{{steps.코드}}", highRisk: false }];
  serve({ "playbook.list": { playbooks: [{ ...notice, steps }] }, "playbook.save": ({ playbook }: any) => ({ playbook }) });
  await render(hub());
  await pick("사내 공지 확인 메뉴", "수정");
  expect(host.querySelector("fieldset")).toBeNull();
  await click("저장");
  expect(params("playbook.save")!.playbook.variables).toEqual([]);
});

describe("a run that waits for the user", () => {
  it("is one card on every list, saying which run, why, and since when", async () => {
    serve({ "playbook.list": { playbooks: [notice] }, "handoff.list": { handoffs: [stop(), stop({ id: "old", resolved: true })] } });
    await render(hub());
    for (const label of ["플레이북", "예약·감시", "표로 실행", "기록", "사이트"]) {
      await tab(label);
      const cards = host.querySelectorAll(".hub-ask");
      expect(cards, label).toHaveLength(1);
      expect(cards[0]!.textContent).toContain("사내 공지 확인");
      expect(cards[0]!.textContent).toMatch(/로그인 화면에서 멈췄습니다 · (오늘|어제) \d\d:\d\d/);
    }
  });

  it("goes on after the login, and tells what came of it", async () => {
    let waiting = [stop()];
    serve({ "handoff.list": () => ({ handoffs: waiting }), "handoff.resume": () => { waiting = []; return ok; } });
    await render(hub());
    await click("로그인했어요, 계속");
    // The page may still hold keys back from an input that was cut off.
    expect(calls.findIndex(call => call.kind === "input-recovery-clear" && call.tabId === 17)).toBeLessThan(calls.findIndex(call => call.method === "handoff.resume"));
    expect(params("handoff.resume")).toEqual({ id: "h1" });
    expect(updated).toHaveBeenCalledWith(17, { active: true });
    expect(focused).toHaveBeenCalledWith(9, { focused: true });
    expect(host.querySelector(".hub-ask")).toBeNull();
    expect(host.querySelector('[role="status"]')!.textContent).toContain("3단계를 마쳤습니다");
    await click("기록 보기");
    expect(opened).toHaveBeenLastCalledWith({ url: "chrome-extension://fixture/src/canvas/index.html?mode=audit&auditId=a1" });
  });

  it("says that a table goes on with its other rows, and shows the page that runs it", async () => {
    let waiting = [stop({ batchId: "table" })];
    serve({ "handoff.list": () => ({ handoffs: waiting }), "handoff.resume": () => { waiting = []; return ok; } });
    await render(hub());
    await click("로그인했어요, 계속");
    expect(host.querySelector('[role="status"]')!.textContent).toContain("이 행을 마쳤습니다.표를 실행하던 탭이 열려 있으면 남은 행도 이어서 합니다.");
    // The tab that runs the table is the one to look at; a second one could only watch.
    browser.open = [{ id: 40, windowId: 3, url: "chrome-extension://fixture/src/canvas/index.html?mode=batch&batchId=table" }];
    opened.mockClear();
    await click("표 열기");
    expect(opened).not.toHaveBeenCalled();
    expect(updated).toHaveBeenLastCalledWith(40, { active: true });
    expect(focused).toHaveBeenLastCalledWith(3, { focused: true });
    browser.open = [];
    await click("표 열기");
    expect(opened).toHaveBeenLastCalledWith({ url: "chrome-extension://fixture/src/canvas/index.html?mode=batch&batchId=table" });
  });

  it("shows its tab, also in another window, and says so when the tab is gone", async () => {
    serve({ "handoff.list": { handoffs: [stop()] } });
    await render(hub());
    await click("탭 열기");
    expect(focused).toHaveBeenLastCalledWith(9, { focused: true });
    browser.tabs.clear();
    await click("탭 열기");
    expect(text()).toContain("탭이 닫혀 있습니다");
  });

  it("can be given up, and points at the table whose row it was", async () => {
    serve({ "handoff.list": { handoffs: [stop({ batchId: "table" })] } });
    await render(hub());
    await click("그만두기");
    expect(params("handoff.resolve")).toEqual({ id: "h1", review: true });
    await click("표 열기");
    expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=batch&batchId=table") });
  });

  it("does not offer to go on where the last attempt was cut off", async () => {
    serve({ "handoff.list": { handoffs: [stop({ resuming: true })] } });
    await render(hub());
    expect(button("로그인했어요, 계속")).toBeUndefined();
    expect(text()).toContain("중간에 끊겼습니다");
    await click("그만두기");
    expect(params("handoff.resolve")).toEqual({ id: "h1", review: true });
  });

  it("only takes note of a pause that no playbook can continue", async () => {
    serve({ "handoff.list": { handoffs: [stop({ title: "화면 확인", playbookId: undefined, resumeStep: undefined })] } });
    await render(hub());
    await click("확인했어요");
    expect(params("handoff.resolve")).toEqual({ id: "h1" });
    expect(methods()).not.toContain("handoff.resume");
  });

  it("keeps the reason of a refused attempt while the lists follow the change", async () => {
    serve({ "handoff.list": { handoffs: [stop()] }, "handoff.resume": () => { throw Error("문서가 변경됐습니다."); } });
    await render(hub());
    await click("로그인했어요, 계속");
    await changed("handoff.updated");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("문서가 변경됐습니다.");
    await click("알림 닫기");
    expect(text()).not.toContain("문서가 변경됐습니다.");
  });

  it("folds a long line of cards, and shows a playbook only its own", async () => {
    serve({ "playbook.list": { playbooks: [notice, expense] }, "handoff.list": { handoffs: [1, 2, 3, 4].map(n => stop({ id: "h" + n, playbookId: n === 4 ? "expense" : "notice", title: `'일 ${n}' — 로그인 필요` })) } });
    await render(hub());
    expect(host.querySelectorAll(".hub-ask")).toHaveLength(2);
    await click("외 2건 보기");
    expect(host.querySelectorAll(".hub-ask")).toHaveLength(4);
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".hub-list .hub-text")[1]!.click());
    expect([...host.querySelectorAll(".hub-ask strong")].map(el => el.textContent)).toEqual(["일 4"]);
  });
});

describe("playbooks", () => {
  it("say how the last run went, when the next one is, and which table is under way", async () => {
    serve({
      "playbook.list": { playbooks: [notice, expense] }, "audit.list": { runs: [audit(), audit({ id: "a0", status: "failed" })] },
      "schedule.list": { schedules: [daily, { ...daily, id: "off", enabled: false, nextDueAt: now }], choices }, "batch.list": { batches: [table] },
    });
    await render(hub());
    expect(rows()[0]).toMatch(/^사내 공지 확인성공 · (오늘|어제) \d\d:\d\d · 다음 내일 \d\d:\d\d · 표 3행 중 1행 처리$/);
    expect(rows()[1]).toBe("경비 정산 입력입력값 3개 · 최근 실행 없음");
    // A run that was given up no longer asks for anything.
    serve({ "playbook.list": { playbooks: [notice] }, "audit.list": { runs: [audit({ status: "paused_handoff" })] }, "handoff.list": { handoffs: [] } });
    await changed("audit.saved", "handoff.resolved");
    expect(rows()[0]).toContain("그만둠");
    serve({ "handoff.list": { handoffs: [stop()] } });
    await changed("handoff.paused");
    expect(rows()[0]).toContain("확인 필요");
  });

  it("run at once, and lead a failure to the chat with the page it stopped at", async () => {
    let finish!: (value: unknown) => void;
    serve({ "playbook.list": { playbooks: [notice] }, "playbook.run": () => new Promise(resolve => { finish = resolve; }) });
    await render(hub());
    await click("사내 공지 확인 실행");
    expect(params("playbook.run")).toEqual({ playbookId: "notice", unattended: false, variables: {} });
    expect(rows()[0]).toContain("실행 중");
    expect(button("사내 공지 확인 실행")!.disabled).toBe(true);
    await act(async () => finish(broken));
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("2단계에서 실패했습니다. ‘이번 주’ 항목을 찾지 못했습니다.");
    expect(sent).not.toHaveBeenCalled();
    await click("대화에서 고치기");
    expect(sent).toHaveBeenCalledWith("진단 요청\n작업 탭 ID: 53");
    await click("사내 공지 확인 실행");
    await act(async () => finish({ ...ok, status: "paused_handoff", handoff: stop() }));
    // The card above the list tells this; saying it twice would not help.
    expect(host.querySelector('[role="alert"], [role="status"]')).toBeNull();
  });

  it("ask for the values they need, and let a password wait for the login page", async () => {
    serve({ "playbook.list": { playbooks: [expense] }, "playbook.run": ok });
    await render(hub());
    await click("경비 정산 입력 실행");
    expect(params("playbook.run")).toBeUndefined();
    expect((field("메모") as HTMLInputElement).value).toBe("없음");
    expect((field("비밀번호") as HTMLInputElement).type).toBe("password");
    await click("실행");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("‘부서’ 값을 입력하세요.");
    await setField("부서", "개발");
    await click("실행");
    expect(params("playbook.run")).toEqual({ playbookId: "expense", unattended: false, variables: { 부서: "개발", 메모: "없음" } });
    expect(rows()).toHaveLength(1);
  });

  it("show what they do, what runs them, and how they went", async () => {
    serve({
      "playbook.list": { playbooks: [notice] }, "audit.list": { runs: [audit(), audit({ id: "a0", source: "schedule", status: "failed", summary: "2단계에서 실패했습니다. No enabled element is named \"이번 주\" was found and nothing ran. Use a ref from browser_snapshot." }), audit({ id: "x", playbookId: "other" })] },
      "schedule.list": { schedules: [daily], choices }, "watch.list": { watches: [] }, "batch.list": { batches: [] },
    });
    await render(hub());
    await act(async () => host.querySelector<HTMLButtonElement>(".hub-list .hub-text")!.click());
    expect(host.querySelector("h2")!.textContent).toBe("사내 공지 확인");
    expect(host.querySelector('[role="tab"]')).toBeNull();
    expect(text()).toContain("새 공지를 모읍니다");
    expect(text()).toMatch(/예약평일 09:00 · 다음 내일 \d\d:\d\d/);
    expect(text()).toContain("페이지가 바뀌면 실행설정 안 함");
    expect(text()).toContain("단계 2개");
    expect(text()).toContain("demo.test 열기");
    expect(text()).toContain("‘이번 주’ 누르기");
    const records = host.querySelectorAll("[aria-label='최근 기록'] li");
    expect(records).toHaveLength(2);
    expect(records[0]!.textContent).toMatch(/3단계 · 4초/);
    expect(records[1]!.textContent).toContain("예약");
    await act(async () => records[1]!.querySelector("button")!.click());
    expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("auditId=a0") });
    await act(async () => [...host.querySelectorAll("button")].find(el => el.textContent?.startsWith("표로 여러 번 실행"))!.click());
    expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=batch&playbookId=notice") });
    await click("대화에서 고치기");
    expect(drafted).toHaveBeenCalledWith(expect.stringContaining("2. ‘이번 주’ 누르기"));
    await click("플레이북");
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(5);
  });

  it("say what else is affected before they are deleted or put back", async () => {
    const tables = [{ ...table, playbookId: "notice", status: "paused" }, { ...table, id: "done", playbookId: "notice", status: "completed" }];
    serve({ "playbook.list": { playbooks: [notice] }, "schedule.list": { schedules: [daily], choices }, "batch.list": { batches: tables }, "watch.list": { watches: [{ ...watch, playbookId: "notice" }] }, "playbook.rollback": { playbook: notice, revisionCount: 1 } });
    await render(hub());
    await pick("사내 공지 확인 메뉴", "삭제");
    expect(host.querySelector(".session-menu-popover")!.textContent).toContain("이 플레이북을 실행하는 예약 1개와 표 작업 1개는 멈추고, 페이지 감시 1개는 알림만 보냅니다.");
    expect(params("playbook.delete")).toBeUndefined();
    await click("취소");
    await click("사내 공지 확인 메뉴");
    await pick("사내 공지 확인 메뉴", "이전 버전으로 되돌리기", true);
    expect(params("playbook.rollback")).toEqual({ playbookId: "notice" });
    expect(host.querySelector('[role="status"]')!.textContent).toContain("이전 버전으로 되돌렸습니다");
    await pick("사내 공지 확인 메뉴", "삭제", true);
    expect(params("playbook.delete")).toEqual({ id: "notice" });
  });

  it("go out as a SKILL.md file and come back from one", async () => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const url = URL;
    vi.stubGlobal("URL", class extends url { static override createObjectURL = vi.fn(() => "blob:fixture"); static override revokeObjectURL = vi.fn(); });
    serve({ "playbook.list": { playbooks: [notice] }, "playbook.exportSkill": { markdown: "text", filename: "notice.SKILL.md" }, "playbook.importSkill": { playbook: notice } });
    try {
      await render(hub());
      await pick("사내 공지 확인 메뉴", "SKILL.md로 내보내기");
      expect(download).toHaveBeenCalledOnce();
      await pick("새로 만들기", "SKILL.md 가져오기");
      await click("가져오기");
      expect(params("playbook.importSkill")).toBeUndefined();
      await setField("SKILL.md 내용", "skill");
      await click("가져오기");
      expect(params("playbook.importSkill")).toEqual({ markdown: "skill" });
      expect(host.querySelector("h2")!.textContent).toBe("사내 공지 확인");
      expect(text()).toContain("플레이북으로 가져왔습니다.");
      expect(text()).not.toContain("번호를 붙였습니다");
      await click("플레이북");
      serve({ "playbook.list": { playbooks: [notice, { ...notice, id: "notice-2", name: "사내 공지 확인 (2)" }] }, "playbook.importSkill": { renamed: true, playbook: { ...notice, id: "notice-2" } } });
      await pick("새로 만들기", "SKILL.md 가져오기");
      await setField("SKILL.md 내용", "skill");
      await click("가져오기");
      expect(host.querySelector("h2")!.textContent).toBe("사내 공지 확인 (2)");
      expect(text()).toContain("이미 있는 플레이북은 그대로 두고, 가져온 것의 이름에 번호를 붙였습니다.");
    } finally { download.mockRestore(); }
  });
});

describe("a playbook made by showing it", () => {
  const recorded = [
    { kind: "fill", name: "부서", value: "관리", url: "https://demo.test" },
    { kind: "click", name: "제출", url: "https://demo.test" },
    { kind: "fill", name: "비고", value: "미사용", url: "https://demo.test" },
  ];

  it("counts the steps while the user works, then lets them check, name and save it", async () => {
    let saved: any;
    serve({
      "recorder-stop": { events: recorded, overflow: true },
      "playbook.save": ({ playbook }: any) => { saved = playbook; return { playbook }; },
      "playbook.list": () => ({ playbooks: saved ? [saved] : [{ ...notice, id: "demo" }] }),
    });
    await render(hub());
    await pick("새로 만들기", "녹화로 만들기");
    expect(calls.some(call => call.kind === "recorder-start")).toBe(true);
    await tell({ kind: "recorder-updated", state: { active: true, count: 3, overflow: true } });
    expect(host.querySelector(".hub-recording")!.textContent).toContain("3단계");
    await tab("사이트");
    await click("녹화 중지");
    expect(text()).toContain("처음 200단계");
    const steps = () => [...host.querySelectorAll(".hub-steps > li")].map(li => li.querySelector(".hub-text > span")!.textContent);
    expect(steps()).toEqual(["‘부서’ 입력하기", "‘제출’ 누르기", "‘비고’ 입력하기"]);
    await pick("1단계 메뉴", "아래로");
    expect(steps()[0]).toBe("‘제출’ 누르기");
    await pick("2단계 메뉴", "위로");
    await pick("3단계 메뉴", "삭제");
    expect(text()).not.toContain("비고");
    await setField("이름", "");
    await click("저장");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("이름을 입력하세요");
    await setField("이름", "Demo");
    await setField("설명", "테스트");
    await setField("부서", "개발");
    await check("확인 없이 제출·저장까지 실행");
    await pick("2단계 메뉴", "수정");
    await setField("누를 항목", "신청");
    await click("저장");
    expect(saved).toMatchObject({ id: "demo-2", name: "Demo", description: "테스트", allowUnattendedWrite: true, urlPatterns: ["https://demo.test/*"], variables: [{ name: "부서", defaultValue: "개발" }] });
    expect(saved.steps[1]).toMatchObject({ tool: "click", find: "신청" });
    // What it can be used for next is on the page that opens.
    expect(host.querySelector("h2")!.textContent).toBe("Demo");
    expect(text()).toContain("표로 여러 번 실행");
  });

  it("offers to stop the recording that is running, not to begin another", async () => {
    serve({ "recorder-status": { active: true, events: [{}, {}] }, "recorder-stop": { events: recorded }, "playbook.list": { playbooks: [notice] } });
    await render(hub());
    await click("새로 만들기");
    const entries = [...host.querySelectorAll(".session-menu-popover button")].map(item => item.textContent);
    expect(entries[0]).toMatch(/^녹화 중지/);
    expect(entries.join()).not.toContain("녹화로 만들기");
    await click("새로 만들기");
    await pick("새로 만들기", "녹화 중지");
    expect(calls.some(call => call.kind === "recorder-start")).toBe(false);
    expect(host.querySelectorAll(".hub-steps > li")).toHaveLength(3);
  });

  it("shows how far a recording is that another window has begun", async () => {
    serve({ "recorder-start": { active: true, events: [{}, {}] }, "playbook.list": { playbooks: [notice] } });
    await render(hub());
    await pick("새로 만들기", "녹화로 만들기");
    expect(host.querySelector(".hub-recording")!.textContent).toContain("2단계");
  });

  it("says why nothing was recorded instead of opening an empty form", async () => {
    serve({ "recorder-status": { active: true, events: [{}] }, "recorder-stop": { events: [] } });
    await render(hub());
    expect(host.querySelector(".hub-recording")!.textContent).toContain("1단계");
    await click("녹화 중지");
    expect(text()).toContain("녹화된 동작이 없습니다");
    expect(host.querySelector(".hub-steps")).toBeNull();
    serve({ "recorder-start": () => { throw Error("일반 웹페이지(http, https)에서만 녹화할 수 있습니다. 작업할 페이지를 연 뒤 다시 하세요."); } });
    await pick("새로 만들기", "녹화로 만들기");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("일반 웹페이지(http, https)에서만");
    await tell({ kind: "recorder-error", message: "녹화 경고" });
    expect(text()).toContain("녹화 경고");
  });

  it("looks for its steps on the page in front, lets one be skipped, and says why it could not be saved", async () => {
    const steps = [{ id: "s1", tool: "fill", find: "검색어", text: "{{검색어}}", highRisk: false }, { id: "s2", tool: "click", find: "제출", highRisk: true }, { id: "s3", tool: "press", key: "Enter", highRisk: false }];
    serve({ "playbook.list": { playbooks: [{ ...notice, steps, variables: [{ name: "검색어", label: "검색어", defaultValue: "", required: true, sensitive: false }] }] }, "playbook.save": () => { throw Error("Store item limit reached (200)"); } });
    const look = vi.fn(async () => ({ elements: [{ name: "검색어 " }] }) as unknown);
    Object.assign(chrome.tabs, { sendMessage: look });
    await render(hub());
    await pick("사내 공지 확인 메뉴", "수정");
    await click("지금 화면에서 확인");
    expect(text()).toContain("항목 2개 중 1개가 지금 화면에 있습니다. 나머지는");
    look.mockRejectedValueOnce(Error("no receiver"));
    await click("지금 화면에서 확인");
    expect(text()).toContain("지금 보는 페이지를 읽지 못했습니다");
    expect(text()).toContain("혼자 실행될 때는 여기서 확인을 기다립니다");
    await pick("2단계 메뉴", "없으면 건너뛰기");
    expect(text()).toContain("없으면 건너뜁니다");
    await pick("2단계 메뉴", "꼭 실행하기");
    expect(text()).not.toContain("없으면 건너뜁니다");
    await click("저장");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("200개까지 저장할 수 있습니다");
    for (let left = 3; left; left--) await pick("1단계 메뉴", "삭제");
    await click("저장");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("단계를 모두 지웠습니다");
    await click("취소");
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(5);
  });

  it("keeps everything the form does not show when only the name changes", async () => {
    const full = { ...notice, id: "full", riskRules: 1, steps: [
      { id: "w", tool: "wait", waitFor: { text: "완료" }, highRisk: false }, { id: "x", tool: "extract", kind: "table", saveAs: "표", repeatNext: { nextFind: "다음", maxPages: 3 }, highRisk: false },
      { id: "s", tool: "scroll", direction: "down", highRisk: false }, { id: "f", tool: "fill", find: "부서", text: "{{부서}}", note: "메모", highRisk: false },
    ], variables: [{ name: "부서", label: "부서 이름", defaultValue: "개발", required: false, sensitive: false }, { name: "안 쓰는 값", label: "", defaultValue: "", required: false, sensitive: false }] };
    serve({ "playbook.list": { playbooks: [full] }, "playbook.save": ({ playbook }: any) => ({ playbook }) });
    await render(hub());
    await pick("사내 공지 확인 메뉴", "수정");
    await setField("이름", "새 이름");
    await click("저장");
    expect(params("playbook.save")!.playbook).toEqual({ ...full, name: "새 이름" });
    // Deleting its last step takes a value with it, and the written steps follow the new ones.
    await click("수정");
    await pick("4단계 메뉴", "삭제");
    await click("저장");
    const { variables, steps, markdown } = params("playbook.save")!.playbook;
    expect(variables.map((v: any) => v.name)).toEqual(["안 쓰는 값"]);
    expect(steps).toHaveLength(3);
    expect(markdown).not.toBe("직접 쓴 안내");
  });
});
