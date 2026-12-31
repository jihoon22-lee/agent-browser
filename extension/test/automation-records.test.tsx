import { act } from "react";
import { AutomationHub } from "../src/sidepanel/AutomationHub";
import { reportHtml, reportMarkdown } from "../src/sidepanel/automation/site-report";
import { browser, button, calls, changed, click, field, host, methods, opened, params, pick, render, serve, setField, text, turn, updated } from "./automation-fixture";

const now = Date.now(), minutes = (n: number) => now - n * 60_000;
const drafted = vi.fn(), asked = vi.fn();
const show = async (tab: string) => {
  await render(<AutomationHub connected visible unread={2} onDraftToChat={drafted} onSendPromptToChat={vi.fn()} onOpenSession={asked} />);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent?.startsWith(tab))!.click());
};
const rows = () => [...host.querySelectorAll(".hub-list > li")];
beforeEach(() => { drafted.mockClear(); asked.mockClear(); });

const run = (more = {}) => ({ id: "a1", source: "schedule", title: "사내 공지 확인", playbookId: "notice", status: "ok", startedAt: minutes(9) - 5000, finishedAt: minutes(9), stepCount: 3, summary: "'사내 공지 확인' 3단계를 마쳤습니다.", ...more });
const news = (more = {}) => ({ id: "i1", kind: "schedule", title: "예약 완료: 아침 공지", summary: "'사내 공지 확인' 3단계를 마쳤습니다.", severity: "ok", createdAt: minutes(9), read: false, auditId: "a1", playbookId: "notice", ...more });

it("tells each run once, newest first, whether it came as news, as a record, or both", async () => {
  serve({
    "inbox.list": { items: [news({ sessionId: "ses-1" }), news({ id: "i2", kind: "watch", title: "페이지 변화 감지: 결재함", summary: "‘긴급’ 문구가 나타났습니다: 긴급 결재", auditId: undefined, playbookId: undefined, createdAt: minutes(2), tabId: 17, read: true })] },
    "audit.list": { runs: [run(), run({ id: "a0", source: "batch", batchId: "table", status: "failed", finishedAt: minutes(30), summary: "2단계에서 실패했습니다. No enabled element is named \"이번 주\" was found and nothing ran. Use a ref from browser_snapshot." })] },
  });
  await show("기록");
  expect(rows().map(row => row.querySelector("strong")!.textContent)).toEqual(["결재함", "사내 공지 확인", "사내 공지 확인"]);
  expect(rows()[0]!.textContent).toMatch(/페이지 변화 감지 · (오늘|어제) \d\d:\d\d‘긴급’ 문구가 나타났습니다: 긴급 결재/);
  expect(rows()[1]!.textContent).toMatch(/성공 · (오늘|어제) \d\d:\d\d · 예약 · 3단계 · 5초/);
  expect(rows()[2]!.textContent).toContain("2단계에서 실패했습니다. ‘이번 주’ 항목을 찾지 못했습니다.");
  // Seen by opening the list; what was new stays marked while it is on screen.
  expect(params("inbox.markRead")).toEqual({});
  expect(rows().map(row => row.classList.contains("hub-new"))).toEqual([false, true, false]);
  serve({ "inbox.list": { items: [news({ read: true, sessionId: "ses-1" })] }, "audit.list": { runs: [run()] } });
  await changed("inbox.read");
  expect(rows()[0]!.classList.contains("hub-new")).toBe(true);
  expect(methods().filter(method => method === "inbox.markRead")).toHaveLength(1);
});

it("leads from a record to its screens, chat, tab, table and playbook", async () => {
  serve({
    "inbox.list": { items: [news({ sessionId: "ses-1", profileId: "work", tabId: 17 })] },
    "audit.list": { runs: [run(), run({ id: "a0", batchId: "table", finishedAt: minutes(30) })] },
    "playbook.list": { playbooks: [{ id: "notice", name: "사내 공지 확인", description: "", startUrl: "", urlPatterns: [], variables: [], steps: [], markdown: "" }] },
  });
  await show("기록");
  await act(async () => rows()[0]!.querySelector<HTMLButtonElement>(".hub-text")!.click());
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=audit&auditId=a1") });
  await click("사내 공지 확인 메뉴");
  await click("대화 열기");
  expect(asked).toHaveBeenCalledWith("ses-1", "work");
  await click("사내 공지 확인 메뉴");
  await click("탭 열기");
  expect(updated).toHaveBeenLastCalledWith(17, { active: true });
  await click("사내 공지 확인 메뉴", 1);
  await click("표 열기");
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("batchId=table") });
  await click("사내 공지 확인 메뉴", 1);
  await click("플레이북 보기");
  expect(host.querySelector("h2")!.textContent).toBe("사내 공지 확인");
  await click("기록");
  expect(rows()).toHaveLength(2);
});

it("shows the latest records first and more on request", async () => {
  serve({ "audit.list": { runs: Array.from({ length: 34 }, (_, i) => run({ id: "a" + i, finishedAt: minutes(i) })) } });
  await show("기록");
  expect(rows()).toHaveLength(30);
  await click("4건 더 보기");
  expect(rows()).toHaveLength(34);
});

it("lists table jobs with what is left of them, and starts a new one in a full tab", async () => {
  const job = { id: "job", name: "거래처", status: "paused", playbookId: "notice", currentRow: 3, updatedAt: 1, total: 5000, succeeded: 18, failed: 2, paused: 0, needsReview: 1, revision: 4 };
  serve({ "batch.list": { batches: [job] } });
  await show("표로 실행");
  expect(rows()[0]!.textContent).toContain("멈춤 · 5,000행 중 20행 처리 · 실패 2행 · 확인 필요 1행");
  await click("새로 만들기");
  expect(opened).toHaveBeenLastCalledWith({ url: "chrome-extension://fixture/src/canvas/index.html?mode=batch" });
  await act(async () => rows()[0]!.querySelector<HTMLButtonElement>(".hub-text")!.click());
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=batch&batchId=job") });
  await pick("거래처 메뉴", "삭제");
  expect(methods()).not.toContain("batch.delete");
  await click("삭제 확인");
  expect(params("batch.delete")).toEqual({ id: "job" });
  serve({ "batch.list": { batches: [] } });
  await changed("batch.changed");
  expect(text()).toContain("표의 행마다");
});

describe("a site", () => {
  const note = { id: "n1", origin: "https://demo.test", urlPattern: "https://demo.test/projects/*", title: "필터", notes: "오른쪽", approvedByUser: true, createdAt: 1, updatedAt: 2 };

  it("has notes the user can read, change and delete", async () => {
    serve({ "sitenote.list": { notes: [note] }, "sitenote.save": ({ note }: any) => ({ note }) });
    await show("사이트");
    expect(rows()[0]!.textContent).toContain("demo.test/projects/*");
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () => rows()[0]!.querySelector<HTMLButtonElement>(".hub-text")!.click());
    await setField("제목", "필터 위치");
    await click("저장");
    expect(params("sitenote.save")).toEqual({ note: { ...note, title: "필터 위치" } });
    await pick("필터 메뉴", "삭제", true);
    expect(params("sitenote.delete")).toEqual({ id: "n1" });
  });

  it("gets a note for the page the user looks at, as far as they want it to reach", async () => {
    serve({ "sitenote.list": { notes: [] }, "sitenote.save": ({ note }: any) => ({ note }) });
    await show("사이트");
    await click("새로 만들기");
    expect(text()).toContain("demo.test");
    await click("저장");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("제목");
    await setField("제목", "검색");
    await setField("메모", "검색 버튼을 누르세요");
    await click("저장");
    const { id, ...first } = params("sitenote.save")!.note;
    expect(id).toMatch(/^sn-/);
    expect(first).toEqual({ origin: "https://demo.test", title: "검색", notes: "검색 버튼을 누르세요", approvedByUser: true });
    await click("새로 만들기");
    await setField("어디에", "below");
    await setField("제목", "게시판");
    await setField("메모", "아래로");
    await click("저장");
    expect(params("sitenote.save")!.note.urlPattern).toBe("https://demo.test/board*");
    browser.active = { id: 5, windowId: 1, url: "chrome://settings", title: "설정" };
    await click("새로 만들기");
    await setField("주소", "https://other.test/a/*");
    await setField("제목", "직접");
    await setField("메모", "입력");
    await click("저장");
    expect(params("sitenote.save")!.note).toMatchObject({ origin: "https://other.test", urlPattern: "https://other.test/a/*" });
    browser.active = { id: 5, windowId: 1, url: "https://demo.test/board?page=2", title: "게시판" };
  });

  it("can be checked for errors with a playbook that needs values", async () => {
    const summary = { attached: true, tabId: 8, errors: [], failedRequests: [], totalConsole: 0, totalNetwork: 0, title: "QA", url: "https://demo.test" };
    const pb = { id: "p", name: "입력 확인", variables: [{ name: "부서", label: "부서", defaultValue: "", required: true, sensitive: false }], steps: [{ id: "s1", tool: "browser_click", find: "조회" }], urlPatterns: [], description: "", markdown: "" };
    serve({ "playbook.list": { playbooks: [pb] }, "debug-summary": summary, "qa-before-reload": summary, "qa-after-capture": summary, "playbook.run": { status: "ok", summary: "마쳤습니다." } });
    await show("사이트");
    await setField("새로 고친 뒤 실행할 플레이북", "p");
    await click("화면 점검");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("‘부서’ 값을 입력하세요.");
    await setField("부서", "개발");
    await click("화면 점검");
    expect(params("playbook.run")).toMatchObject({ playbookId: "p", tabId: 8, variables: { 부서: "개발" } });
    expect(text()).toContain("문제 없음");
    await click("오류 기록을 대화에 넣기");
    expect(drafted).toHaveBeenCalledOnce();
    expect(calls.some(call => call.kind === "debug-summary")).toBe(true);
    expect(button("새로 고침")).toBeUndefined();
    expect(field("새로 고친 뒤 실행할 플레이북")).toBeTruthy();
  });

  describe("check", () => {
    const seen = { attached: true, tabId: 8, errors: [], failedRequests: [], totalConsole: 0, totalNetwork: 0, title: "QA", url: "https://demo.test" };
    const shot = "data:image/png;base64,YQ==";
    const verdict = () => host.querySelector("[aria-label='화면 점검'] [role='status']")?.textContent;

    it("hands over what the page has reported by now, not what it had when the list was opened", async () => {
      const failing = (...texts: string[]) => ({ ...seen, errors: texts.map(text => ({ level: "error", text, at: "t" })) });
      serve({ "debug-summary": failing("처음 오류") });
      await show("사이트");
      expect(text()).toContain("지금까지 콘솔 오류 1건");
      serve({ "debug-summary": failing("처음 오류", "다음 오류") });
      await turn();
      expect(text()).toContain("지금까지 콘솔 오류 2건");
      serve({ "debug-summary": failing("처음 오류", "다음 오류", "방금 오류") });
      await click("오류 기록을 대화에 넣기");
      expect(drafted).toHaveBeenLastCalledWith(expect.stringContaining("방금 오류"));
      expect(text()).toContain("지금까지 콘솔 오류 3건");
      // A page that cannot be read any more still leaves what was seen of it.
      serve({ "debug-summary": () => { throw Error("No tab"); } });
      await click("오류 기록을 대화에 넣기");
      expect(drafted).toHaveBeenCalledTimes(2);
    });

    it("never calls a page fine when what it reported could not be read", async () => {
      serve({ "debug-summary": seen, "qa-before-reload": seen, "qa-after-capture": seen });
      await show("사이트");
      await click("화면 점검");
      expect(verdict()).toBe("문제 없음");
      for (const after of [() => { throw Error("수집 실패"); }, { ...seen, tabId: 9 }, { ...seen, complete: false }, { tabId: 8 }]) {
        serve({ "qa-before-reload": seen, "qa-after-capture": after });
        await click("화면 점검");
        expect(verdict()).toBeUndefined();
        expect(host.querySelector('[role="alert"]')).toBeTruthy();
      }
      // The debugger was off for a part of it.
      serve({ "qa-before-reload": seen, "qa-after-capture": { ...seen, attached: false } });
      await click("화면 점검");
      expect(verdict()).toMatch(/^확인하지 못함/);
      serve({ "qa-before-reload": { ...seen, tabId: undefined } });
      await click("화면 점검");
      expect(verdict()).toBeUndefined();
      expect(host.querySelector('[role="alert"]')!.textContent).toContain("점검할 탭을 확인하지 못했습니다");
    });

    it("shows what went wrong after the reload, and lets the user keep it or hand it over", async () => {
      const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}), url = URL;
      vi.stubGlobal("URL", class extends url { static override createObjectURL = vi.fn(() => "blob:fixture"); static override revokeObjectURL = vi.fn(); });
      const after = { ...seen, afterImg: shot, errors: [{ level: "error", text: "TypeError", at: "t", url: "app.js", line: 2 }], failedRequests: [{ method: "GET", url: "https://demo.test/api", status: 503, type: "Fetch" }] };
      serve({ "playbook.list": { playbooks: [{ id: "p", name: "입력 확인", variables: [], steps: [{ id: "s1", tool: "browser_click" }], urlPatterns: [] }, { id: "prose", name: "글", variables: [], steps: [], urlPatterns: [] }] },
        "debug-summary": { ...seen, attached: false }, "qa-before-reload": { ...seen, sinceMs: 100, beforeImg: shot }, "qa-after-capture": after, "playbook.run": { status: "ok", summary: "재생 완료" } });
      await show("사이트");
      expect(text()).toContain("정밀 조작을 켜면");
      const choice = field("새로 고친 뒤 실행할 플레이북") as HTMLSelectElement;
      expect([...choice.options].map(option => option.text)).toEqual(["없음", "입력 확인"]);
      await setField("새로 고친 뒤 실행할 플레이북", "p");
      await click("화면 점검");
      expect(verdict()).toContain("문제 있음: 오류 1건, 실패한 요청 1건");
      expect(verdict()).toContain("입력 확인 · 재생 완료");
      expect(calls.find(call => call.kind === "qa-after-capture")).toMatchObject({ tabId: 8, sinceMs: 100 });
      expect(host.querySelectorAll("[aria-label='화면 점검'] img").length).toBeGreaterThan(1);
      await click("보고서 저장");
      expect(link).toHaveBeenCalledOnce();
      await click("오류 기록을 대화에 넣기");
      expect(drafted).toHaveBeenLastCalledWith(expect.stringMatching(/TypeError.*503/s));
      // The same page with a playbook that did not get through is not fine either.
      serve({ "qa-before-reload": seen, "qa-after-capture": seen, "playbook.run": { status: "needs_self_heal", summary: "2단계에서 실패했습니다. 조회 실패" } });
      await click("화면 점검");
      expect(verdict()).toContain("문제 있음: 플레이북을 끝내지 못함입력 확인 · 2단계에서 실패했습니다.");
      link.mockRestore();
    });

    it("writes a report that carries no markup from the page", () => {
      const result = { title: "<script>bad()</script>", url: "https://demo.test/orders", before: 'data:image/png;base64," onerror="alert(1)', after: "data:image/png;base64,AAAA", attached: true,
        errors: [{ level: "error", text: "TypeError: <script>alert(1)</script>", at: "t" }], failedRequests: [{ method: "POST", url: "https://demo.test/api/save", status: 500 as const, type: "Fetch" }] };
      const html = reportHtml(result);
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("onerror=");
      expect(html).toContain("data:image/png;base64,AAAA");
      expect(reportMarkdown(result)).toContain("`POST` https://demo.test/api/save → **500** (Fetch)");
      const unseen = reportMarkdown({ ...result, attached: false, errors: [], failedRequests: [] });
      expect(unseen).toContain("확인하지 못함");
      expect(unseen).not.toContain("문제 없음");
    });
  });
});
