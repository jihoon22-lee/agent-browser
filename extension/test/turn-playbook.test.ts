// @vitest-environment node
import { fixRequest } from "../src/sidepanel/automation/text";
import type { Playbook, PlaybookStep } from "../src/sidepanel/automation-types";
import { applyTurn, namedPlaybook, playbookOf, scheduleOf, watchOf } from "../src/sidepanel/turn-playbook";
import type { Data, UiMessage } from "../src/sidepanel/workbench-state";
import { answer, call, failed, page, read, script } from "./turn-fixture";

const HOME = "https://demo.test/portal?menu=1", LIST = "https://demo.test/list?dept=1&year=2026";
const form = [
  { role: "textbox", name: "부서", value: "" }, { role: "combobox", name: "연도", tag: "select", value: "2025", options: ["2025", "2026"] },
  { role: "checkbox", name: "내 문서만", checked: false }, { role: "textbox", name: "암호" }, { role: "button", name: "조회", tag: "button" },
];
const rows = [1, 2, 3].map(n => ({ role: "link", name: "열기", tag: "a", context: `${n} 문서 ${n} 열기` }));
const make = (request: string, ...parts: Data[]) => playbookOf(request, [answer(...parts)], []);
const brief = (steps: PlaybookStep[]) => steps.map(({ id, highRisk, ...step }) => JSON.parse(JSON.stringify(step)));
const READ = { tool: "extract", kind: "text" };

describe("a playbook from an answer", () => {
  it("repeats what was done, by the names the page had, with typed text as values to change", () => {
    const { draft, left, blank } = make("총무팀의 2026년 문서를 찾아 주세요",
      call("tabs", { action: "attach", tabId: 7 }, { data: { snapshot: page(HOME, "포털", form) } }),
      call("fill", { ref: "s1f0e1", text: "총무" }, { verified: { matches: true, value: "총무" } }),
      call("select", { find: "연도", option: "2026" }, { data: { resolved: { name: "연도", role: "combobox" } } }),
      call("batch", { steps: [{ tool: "select", arguments: { find: "내 문서만", checked: true } }, { tool: "click", arguments: { find: "조회", waitFor: { urlIncludes: "/list" } } }, { tool: "extract", arguments: { kind: "table" } }] },
        { data: { steps: [{ ok: true, resolved: { name: "내 문서만", role: "checkbox" } }, { ok: true, resolved: { name: "조회", role: "button" } }, { ok: true, executed: "no" }], snapshot: page(LIST, "목록") } }),
      call("tabs", { action: "release" }, { executed: "no" }));
    expect(draft).toMatchObject({ id: "", name: "총무팀의 2026년 문서를 찾아 주세요", description: "", startUrl: HOME, urlPatterns: ["https://demo.test/portal*"], allowUnattendedWrite: false });
    expect(brief(draft.steps)).toEqual([
      { tool: "fill", find: "부서", role: "textbox", text: "{{부서}}" },
      { tool: "select", find: "연도", role: "combobox", option: "2026" },
      { tool: "select", find: "내 문서만", role: "checkbox", checked: true },
      { tool: "click", find: "조회", role: "button", waitFor: { urlIncludes: "/list" } },
      { tool: "extract", kind: "table" },
    ]);
    expect(draft.variables).toEqual([{ name: "부서", label: "부서", defaultValue: "총무", required: true, sensitive: false }]);
    expect(draft.markdown).toContain("5. 표 읽기");
    expect(new Set(draft.steps.map(step => step.id)).size).toBe(5);
    expect({ left, blank }).toEqual({ left: [], blank: [] });
  });

  it("tells a row's button by its row, and reads at the end what the answer was about", () => {
    const { draft } = make("2번 문서를 열어 주세요", read(LIST, "목록", [...rows, { role: "button", name: "인쇄", tag: "button", context: "아래" }]), call("click", { ref: "s1f0e2" }), call("click", { ref: "s1f0e4" }));
    expect(draft.startUrl).toBe(LIST);
    expect(brief(draft.steps)).toEqual([{ tool: "click", find: "열기", role: "link", context: "2 문서 2 열기" }, { tool: "click", find: "인쇄", role: "button" }, READ]);
  });

  it("knows a ref from an earlier answer, and leaves open what it cannot name", () => {
    const { draft, blank } = playbookOf("눌러 주세요", [answer(call("click", { ref: "s1f0e5" }), call("click", { ref: "s9f0e9" }), call("press", { key: "Enter", ref: "s9f0e9" }))], [answer(read(HOME, "포털", form))]);
    expect(brief(draft.steps)).toEqual([{ tool: "click", find: "조회", role: "button" }, { tool: "click", find: "" }, { tool: "press", key: "Enter" }, READ]);
    expect(blank).toEqual([2]);
  });

  it("starts where the work started and goes to later pages by their addresses", () => {
    const at = (url: string, title = "") => ({ data: { snapshot: page(url, title) } });
    const { draft } = make("모아 주세요",
      call("tabs", { action: "new", url: "https://demo.test/" }, at("https://demo.test/")),
      call("navigate", { url: HOME }, at(HOME)), call("click", { find: "문서함" }, at(LIST)),
      call("navigate", { url: LIST }, at(LIST)), // already there
      call("extract", { kind: "table" }), call("extract", { kind: "table", offset: 50 }),
      call("navigate", { url: "https://demo.test/a" }, at("https://demo.test/a")), call("navigate", { url: "https://demo.test/b?token=abc&id=3" }, at("https://demo.test/b;jsessionid=77?token=abc&id=3")),
      call("extract", { kind: "text" }), call("navigate", { action: "reload" }, at("https://demo.test/b?id=3")), call("navigate", { action: "back" }, at("https://demo.test/a")), call("extract", { kind: "text" }));
    expect(draft.startUrl).toBe(HOME);
    expect(brief(draft.steps)).toEqual([
      { tool: "click", find: "문서함" }, { tool: "extract", kind: "table" }, { tool: "navigate", url: "https://demo.test/b?id=3" }, READ, { tool: "navigate", url: "https://demo.test/a" }, READ,
    ]);
  });

  it("goes along with a link that opened another tab, and back by address once that tab was closed", () => {
    const opens = (n: number) => ({ data: { openedTabs: [{ tabId: n, url: "", pendingUrl: `https://demo.test/doc?id=${n}`, adopted: true }], currentTab: n } }), doc = (n: number) => page(`https://demo.test/doc?id=${n}`, `문서 ${n}`);
    const { draft } = make("모아 주세요", read(LIST, "목록", rows), call("click", { ref: "s1f0e1" }, opens(1)), call("tabs", { action: "switch", tabId: 1 }, { data: { snapshot: doc(1) } }), call("extract", { kind: "text" }),
      call("tabs", { action: "close" }), read(LIST, "목록", rows, 2), call("click", { ref: "s2f0e2" }, opens(2)), call("extract", { kind: "text" }));
    const row = (n: number) => ({ tool: "click", find: "열기", role: "link", context: `${n} 문서 ${n} 열기` });
    expect(brief(draft.steps)).toEqual([row(1), READ, { tool: "navigate", url: LIST }, row(2), READ]);
    // The same tab again is no new place.
    expect(brief(make("눌러 주세요", read(LIST, "목록"), call("click", { find: "인쇄" }), call("tabs", { action: "attach" }, { data: { snapshot: page(LIST, "목록") } }), call("click", { find: "저장" })).draft.steps)).toEqual([{ tool: "click", find: "인쇄" }, { tool: "click", find: "저장" }, READ]);
  });

  it("never keeps a password", () => {
    const { draft } = make("로그인해 주세요", read(HOME, "포털", form),
      call("fill", { ref: "s1f0e4", text: "hunter2" }, { verified: { matches: true, trusted: false } }),
      call("fill", { find: "PIN 번호", text: "1234" }, { verified: { matches: true, value: "1234" } }));
    expect(draft.variables).toEqual([
      { name: "암호", label: "암호", defaultValue: "", required: true, sensitive: true }, { name: "PIN_번호", label: "PIN 번호", defaultValue: "", required: true, sensitive: true },
    ]);
    expect(JSON.stringify(draft)).not.toMatch(/hunter2|1234/);
    // A script tells nothing of its results; the page it had read before shows every field's text but a password's.
    const typed = (find: string, text: string) => playbookOf("로그인해 주세요", [answer(script(["fill", { find, text }]))], [answer(read(HOME, "포털", [{ role: "textbox", name: "열쇠" }, { role: "textbox", name: "암호화폐", value: "" }]))]).draft.variables[0]!;
    expect([typed("열쇠", "hunter2"), typed("비번", "hunter2"), typed("암호화폐", "비트코인")].map(v => [v.defaultValue, v.sensitive])).toEqual([["", true], ["", true], ["비트코인", false]]);
  });

  it("keeps out of an address what is only good for one visit", () => {
    const start = (query: string) => make("읽어 주세요", read(`https://demo.test/a${query}`, "A")).draft.startUrl.slice("https://demo.test/a".length);
    expect(start("?code=005930&menu=2")).toBe("?code=005930&menu=2");
    expect(start("?code=abc&state=xyz&menu=2")).toBe("?menu=2");
    expect(start("?ticket=ST-1&id=3&X-Amz-Signature=ff&PHPSESSID=9&SAMLResponse=abc&apiKey=1")).toBe("?id=3");
    expect(start("#tab=2")).toBe("#tab=2");
    expect(start("?id=3#code=abc&state=xyz")).toBe("?id=3");
  });

  it("takes what a page says as it is, never as the place of a value", () => {
    const { draft } = make("읽어 주세요", read("https://demo.test/a?q={{비밀번호}}#{{비밀번호}}", "A", [{ role: "link", name: "{{비밀번호}}", tag: "a" }]), call("click", { ref: "s1f0e1" }), call("select", { find: "{{비밀번호}}", option: "{{비밀번호}}" }));
    expect(JSON.stringify([draft.startUrl, draft.steps])).not.toContain("{{");
  });

  it("keeps the last of several tries at one field, and only what really happened", () => {
    const { draft } = make("찾아 주세요", read(HOME, "포털", form),
      call("fill", { ref: "s1f0e1", text: "총" }), call("fill", { find: "부서", text: "총무" }), failed("click", { find: "검색" }), failed("click", { find: "보내기" }, "EXECUTION_UNKNOWN"),
      call("click", { find: "다음" }), call("click", { find: "다음" }), call("fill", { find: "부서", text: "" }), call("fill", { find: "부서 이름", text: "가".repeat(400) }));
    expect(brief(draft.steps)).toEqual([
      { tool: "fill", find: "부서", text: "{{부서}}" }, { tool: "click", find: "다음" }, { tool: "click", find: "다음" }, { tool: "fill", find: "부서", text: "" }, { tool: "fill", find: "부서 이름", text: "{{부서_이름}}" }, READ,
    ]);
    // A value too long to keep is asked for.
    expect(draft.variables.map(v => v.defaultValue)).toEqual(["총무", ""]);
  });

  it("marks what submits, and tells what no playbook can repeat", () => {
    const { draft, left } = make("올려 주세요", call("upload", { ref: "s1f0e1", file: "a.pdf" }), call("pointer", { mode: "click", x: 1, y: 2 }), call("click", { ref: "s1f0e1", mode: "drag", toRef: "s1f0e2" }),
      call("press", { key: "a", modifiers: ["Control"] }), call("downloads", { action: "savePdf" }), call("click", { find: "결재 요청 제출" }), call("click", { find: "메뉴", mode: "hover" }));
    expect(draft.steps.map(({ tool, find, mode, highRisk }) => [tool, find, mode, highRisk])).toEqual([["click", "결재 요청 제출", undefined, true], ["click", "메뉴", "hover", false], ["extract", undefined, undefined, false]]);
    expect(left).toEqual(["파일 올리기", "화면 좌표 조작", "끌어서 놓기", "키 입력", "PDF로 저장"]);
  });

  it("waits and scrolls only before it reads, and never for what differs next time", () => {
    const waits = (...parts: Data[]) => brief(make("읽어 주세요", ...parts, call("extract", { kind: "table" })).draft.steps).slice(0, -1);
    expect(waits(call("click", { find: "조회", waitFor: { text: "조회 결과" } }))).toEqual([{ tool: "click", find: "조회", waitFor: { text: "조회 결과" } }]);
    expect(waits(call("click", { find: "조회", waitFor: { text: "총 12건" } }))).toEqual([{ tool: "click", find: "조회" }]);
    expect(waits(call("click", { find: "조회", waitFor: { text: "조회 결과" } }), call("click", { find: "펼치기" }))).toEqual([{ tool: "click", find: "조회" }, { tool: "click", find: "펼치기" }]);
    expect(waits(call("click", { find: "조회" }), call("wait", { text: "조회 결과", timeoutMs: 9000 }))).toEqual([{ tool: "click", find: "조회", waitFor: { text: "조회 결과", timeoutMs: 9000 } }]);
    expect(waits(call("wait", { settle: true }), call("scroll", { direction: "bottom" }), call("screenshot"))).toEqual([{ tool: "scroll", direction: "bottom" }]);
    expect(waits(call("scroll", { direction: "down" }), call("click", { find: "펼치기" }))).toEqual([{ tool: "click", find: "펼치기" }]);
  });

  it("works from a script's calls alone", () => {
    const { draft } = playbookOf("표를 읽어 주세요", [answer(script(["tabs", { action: "new", url: HOME }], ["batch", { steps: [{ tool: "fill", find: "부서", text: "총무" }, { tool: "press", key: "Enter" }] }], ["extract", { kind: "table" }]))], []);
    expect(draft.startUrl).toBe(HOME);
    expect(brief(draft.steps)).toEqual([{ tool: "fill", find: "부서", text: "{{부서}}" }, { tool: "press", key: "Enter" }, { tool: "extract", kind: "table" }]);
  });

  it("stops at a playbook's length and says so", () => {
    const made = make("눌러 주세요", ...Array.from({ length: 120 }, (_, i) => call("click", { find: `단추 ${i}` })));
    expect([made.draft.steps.length, made.cut]).toEqual([100, true]);
    const long = make("부서별로 정리해 주세요. ".repeat(10), call("click", { find: "조회" })).draft;
    expect(long.name).toHaveLength(40);
    expect(long.description).toBe("부서별로 정리해 주세요. ".repeat(10).trim());
  });
});

describe("a schedule and a watch from an answer", () => {
  const turn = [answer(call("tabs", { action: "attach" }, { data: { snapshot: page(HOME + "&token=abc", "포털") } }), call("click", { find: "문서함" }, { data: { snapshot: page(LIST, "목록") } }))];
  it("ask for the same again from the page it began on", () => {
    const { name, prompt, trigger } = scheduleOf("새 문서를 정리해 주세요", turn);
    expect({ name, prompt }).toEqual({ name: "새 문서를 정리해 주세요", prompt: `새 문서를 정리해 주세요\n\n시작할 페이지: ${HOME}` });
    expect(trigger).toEqual({ type: "cron", expr: "0 9 * * *", tzOffsetMinutes: -new Date().getTimezoneOffset() });
    expect(scheduleOf(`${HOME} 정리해 주세요`, turn).prompt).toBe(`${HOME} 정리해 주세요`);
    expect(scheduleOf("정리해 주세요", [answer(call("press", { key: "Enter" }))]).prompt).toBe("정리해 주세요");
  });
  it("look at the page it ended on", () => {
    expect(watchOf(turn)).toEqual({ url: LIST, name: "목록" });
    expect(watchOf([answer(call("press", { key: "Enter" }))])).toEqual({});
  });
});

// --- Back into the playbook an answer was asked to repair ---------------------------------------

const step = (id: string, tool: string, more: Partial<PlaybookStep>): PlaybookStep => ({ id, tool, highRisk: false, ...more });
const saved: Playbook = {
  id: "docs", name: "문서 찾기", description: "", startUrl: HOME, urlPatterns: [], markdown: "", allowUnattendedWrite: false, createdAt: 1, updatedAt: 2,
  variables: [{ name: "팀", label: "부서", defaultValue: "총무", required: true, sensitive: false }],
  steps: [
    step("a", "fill", { find: "부서", role: "textbox", text: "{{팀}}" }), step("b", "click", { find: "조회", role: "button" }),
    step("c", "extract", { kind: "table", saveAs: "표" }), step("d", "click", { find: "내려받기", role: "button", context: "아래" }),
  ],
};
const REPAIR = "‘문서 찾기’ 플레이북(docs)의 2단계가 실행 중에 멈췄습니다.\n단계: click \"조회\"\n오류: ELEMENT_NOT_FOUND \"no\"";
const repaired = (...parts: Data[]) => applyTurn(saved, { step: 1 }, [answer(call("tabs", { action: "attach" }, { data: { snapshot: page(HOME, "포털") } }), ...parts)], []);
const ids = (steps: PlaybookStep[]) => steps.map(({ id, tool, find }) => saved.steps.some(old => old.id === id) ? id : `${tool} ${find}`);

describe("the playbook a request is about", () => {
  it("is found with the step that stopped", () => {
    expect(namedPlaybook(REPAIR)).toEqual({ id: "docs", name: "문서 찾기", step: 1 });
    expect(namedPlaybook(fixRequest(saved) + "제목 대신 본문에서 찾게 해 주세요")).toEqual({ id: "docs", name: "문서 찾기" });
    for (const other of ["플레이북을 만들어 주세요", "‘문서 찾기’ 작업을 해 주세요.", "이걸 보세요: ‘문서 찾기’ 플레이북(docs)의 2단계"]) expect(namedPlaybook(other)).toBeUndefined();
  });
});

describe("a repaired run", () => {
  it("changes only the step whose name has changed", () => {
    const { playbook, only } = repaired(call("click", { find: "검색" }, { data: { resolved: { name: "검색", role: "button" } } }), call("extract", { kind: "table" }), call("click", { find: "내려받기" }))!;
    expect(only).toBe(1);
    expect(playbook.steps[1]).toEqual({ ...saved.steps[1], find: "검색" });
    expect(playbook.steps.map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
    expect(playbook.steps[3]).toBe(saved.steps[3]);
  });

  it("has nothing to change when the step went through as it is", () => {
    expect(repaired(call("click", { find: "조회" }), call("click", { find: "내려받기" }), read(LIST, "목록"))).toBeUndefined();
    expect(repaired(read(HOME, "포털"))).toBeUndefined();
    expect(repaired(failed("click", { find: "검색" }))).toBeUndefined();
  });

  it("does not take a later step for the one that stopped", () => {
    // The step is no longer there and the rest went through without it: from now on it may be missing.
    const { playbook, only } = repaired(call("click", { find: "내려받기" }))!;
    expect(only).toBe(1);
    expect(playbook.steps[1]).toEqual({ ...saved.steps[1], optional: true });
    expect(playbook.steps.slice(2)).toEqual(saved.steps.slice(2));
  });

  it("puts in what had to be done besides", () => {
    const { playbook, only } = repaired(call("click", { find: "공지 닫기", waitFor: { textGone: "공지" } }), call("click", { find: "조회" }), call("click", { find: "내려받기" }), call("press", { key: "Enter" }))!;
    expect(only).toBeUndefined();
    expect(ids(playbook.steps)).toEqual(["a", "click 공지 닫기", "b", "c", "d", "press undefined"]);
  });

  it("takes another way in place of a step that no longer works", () => {
    const { playbook } = repaired(call("press", { key: "Enter" }), call("extract", { kind: "table" }))!;
    expect(ids(playbook.steps)).toEqual(["a", "press undefined", "c", "d"]);
  });

  it("changes a choice that is called something else now, but not a value to change", () => {
    const list = { ...saved, steps: [step("a", "select", { find: "상태", role: "combobox", option: "진행 중" })] };
    const chose = [answer(call("select", { find: "상태", option: "처리 중" }))];
    expect(applyTurn(list, { step: 0 }, chose, [])).toMatchObject({ only: 0, playbook: { steps: [{ id: "a", option: "처리 중" }] } });
    expect(applyTurn({ ...list, steps: [{ ...list.steps[0]!, option: "{{상태}}" }] }, { step: 0 }, chose, [])).toBeUndefined();
  });
});

describe("a playbook changed in the chat", () => {
  const changed = (...parts: Data[]) => applyTurn(saved, {}, [answer(call("tabs", { action: "new", url: HOME }, { data: { snapshot: page(HOME, "포털", form) } }), ...parts)], []);
  it("does what the answer did and keeps what is known of the steps that stay", () => {
    const { playbook, only } = changed(call("fill", { ref: "s1f0e1", text: "인사" }), call("select", { find: "연도", option: "2026" }), call("click", { find: "조회" }), call("click", { find: "내려받기" }))!;
    expect(only).toBeUndefined();
    expect(ids(playbook.steps)).toEqual(["a", "select 연도", "b", "c", "d"]);
    expect(playbook.steps[0]).toBe(saved.steps[0]);
    expect(playbook.variables).toEqual(saved.variables);
    expect(playbook).toMatchObject({ id: "docs", name: "문서 찾기", startUrl: HOME });
  });
  it("brings new values along and drops the steps that were left out", () => {
    const { playbook } = changed(call("fill", { find: "제목", text: "휴가" }), call("click", { find: "조회" }))!;
    expect(ids(playbook.steps)).toEqual(["fill 제목", "b", "c"]);
    expect(playbook.variables.map(({ name }) => name)).toEqual(["제목"]);
  });
  it("goes first to the page the answer began on, when it is another one", () => {
    const { playbook } = applyTurn(saved, {}, [answer(call("tabs", { action: "new", url: LIST }, { data: { snapshot: page(LIST, "목록") } }), call("click", { find: "내려받기" }))], [])!;
    expect(playbook.steps.map(({ tool, url, id }) => url ?? (id === "d" ? id : tool))).toEqual([LIST, "d"]);
  });
  it("is left alone by an answer that did nothing in the browser, or the same again", () => {
    const say: UiMessage[] = [answer(read(HOME, "포털"))];
    expect(applyTurn(saved, {}, say, [])).toBeUndefined();
    expect(changed(call("fill", { find: "부서", text: "인사" }), call("click", { find: "조회" }), call("click", { find: "내려받기" }))).toBeUndefined();
  });
});
