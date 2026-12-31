// @vitest-environment node
import { browserCalls, lastWork, nameFrom, turnWork } from "../src/sidepanel/turn-work";
import { answer, call, failed, page, read, says, script } from "./turn-fixture";

const board = page("https://demo.test/board?page=2", "게시판");
const brief = (calls: ReturnType<typeof browserCalls>) => calls.map(({ tool, input, done }) => [tool, input.find ?? input.ref ?? input.url ?? input.kind, done]);

describe("the browser calls of an answer", () => {
  it("are the same whether made one by one, as a batch or from a script", () => {
    const steps = [{ tool: "browser_fill", arguments: { find: "검색어", text: "휴가" } }, { tool: "click", find: "조회" }, { tool: "extract", args: { kind: "table" } }];
    const expected = [["fill", "검색어", true], ["click", "조회", true], ["extract", "table", true]];
    expect(brief(browserCalls([answer(call("fill", { find: "검색어", text: "휴가" }), call("click", { find: "조회" }), says("찾았습니다."), call("extract", { kind: "table" }))]))).toEqual(expected);
    expect(brief(browserCalls([answer(call("batch", { steps }, { data: { steps: steps.map(({ tool }, i) => ({ step: i + 1, tool, ok: true, executed: "yes" })) } }))]))).toEqual(expected);
    expect(brief(browserCalls([answer(script(["batch", { steps }]))]))).toEqual(expected);
    expect(brief(browserCalls([answer(script(["fill", { find: "검색어", text: "휴가" }], ["click", { find: "조회" }]), script(["extract", { kind: "table" }]))]))).toEqual(expected);
  });

  it("tell what was really done from what failed, stopped or is not known", () => {
    const calls = browserCalls([answer(
      failed("click", { find: "없는 버튼" }), failed("click", { find: "저장" }, "EXECUTION_UNKNOWN"),
      call("click", { find: "보내기" }, { ok: false, error: { code: "TIMEOUT", message: "waitFor" } }),
      call("batch", { steps: [{ tool: "click", find: "하나" }, { tool: "click", find: "둘" }, { tool: "click", find: "셋" }] },
        { ok: false, data: { steps: [{ ok: true, executed: "yes" }, { ok: false, executed: "no", error: { code: "ELEMENT_NOT_FOUND" } }] } }),
      script(["click", { find: "넷" }, "error"], ["click", { find: "다섯" }]),
    ), { info: { id: "a", role: "assistant" }, parts: [{ type: "tool", tool: "browser_browser_click", state: { status: "error", input: { find: "여섯" }, error: { message: "aborted" } } }, { type: "tool", tool: "bash", state: { status: "completed", input: { command: "ls" } } }] }]);
    expect(brief(calls)).toEqual([["click", "없는 버튼", false], ["click", "저장", false], ["click", "보내기", true], ["click", "하나", true], ["click", "둘", false], ["click", "셋", false], ["click", "넷", false], ["click", "다섯", true], ["click", "여섯", false]]);
  });
});

describe("what an answer did", () => {
  it("knows the pages it began and ended on", () => {
    const list = { url: "https://demo.test/list", title: "목록" };
    expect(turnWork([answer(call("tabs", { action: "attach", tabId: 7 }, { data: { snapshot: board } })), answer(call("click", { find: "목록" }, { data: { snapshot: page(list.url, list.title) } }), call("tabs", { action: "release" }, { data: { released: true } }))]))
      .toEqual({ acts: true, first: { url: "https://demo.test/board?page=2", title: "게시판" }, last: list });
    expect(turnWork([answer(call("navigate", { url: list.url }, { verified: list }))])).toEqual({ acts: true, first: list, last: list });
    expect(turnWork([answer(call("batch", { steps: [{ tool: "click", find: "목록" }, { tool: "extract", kind: "text" }] }, { data: { steps: [{ ok: true }, { ok: true }], snapshot: page(list.url, list.title) } }))])?.last).toEqual(list);
    // A link may open its page in another tab, which the work then goes on in.
    const opened = (adopted: boolean) => call("click", { find: "문서" }, { data: { openedTabs: [{ tabId: 8, url: "about:blank", pendingUrl: list.url, title: "", adopted }], tab: board } });
    expect([true, false].map(adopted => turnWork([answer(opened(adopted))])?.last?.url)).toEqual([list.url, board.url]);
    // A script keeps its results; the address it opened is all there is.
    expect(turnWork([answer(script(["navigate", { url: list.url }], ["snapshot", {}]))])).toEqual({ acts: true, first: { url: list.url, title: "" }, last: { url: list.url, title: "" } });
  });

  it("tells reading the open page from doing, and is nothing without a page", () => {
    expect(turnWork([answer(call("tabs", { action: "attach", tabId: 7 }, { data: { snapshot: board } }), read(board.url, board.title), call("extract", { kind: "text" }), call("click", { find: "메뉴", mode: "hover" }))])?.acts).toBe(false);
    expect([{ url: board.url }, {}].map(where => turnWork([answer(call("tabs", { action: "new", ...where }, { data: { snapshot: board } }))])?.acts)).toEqual([true, false]);
    expect(turnWork([answer(call("press", { key: "Enter" }))])).toEqual({ acts: true });
    for (const parts of [[says("안녕하세요")], [call("tabs", { action: "list" }, { data: { tabs: [board] } })], [call("bookmarks", { query: "공지" }), call("downloads", { action: "list" })], [failed("click", { find: "조회" })]])
      expect(turnWork([answer(...parts)])).toBeUndefined();
  });
});

it("offers what the newest finished answer leads to, not one that is still being written", () => {
  const turn = (key: string, messages: ReturnType<typeof answer>[], user = false) => ({ key, user, messages, retryText: `${key} 요청` });
  const done = answer(call("navigate", { url: board.url }, { verified: board })), talk = answer(says("천만에요")), ask = answer(says("고마워요"));
  const open = { ...done, info: { ...done.info, time: { created: 1 } } }, broken = { ...done, info: { ...done.info, error: { name: "MessageAbortedError" } } };
  expect(lastWork([turn("a", [ask], true), turn("b", [done])], false)).toEqual({ key: "b", request: "b 요청", messages: [done], acts: true });
  // Between two steps of an answer its last message is complete, too.
  expect(lastWork([turn("a", [ask], true), turn("b", [done])], true)).toBeUndefined();
  expect(lastWork([turn("b", [done]), turn("c", [ask], true), turn("d", [open])], false)?.key).toBe("b");
  expect(lastWork([turn("b", [done]), turn("c", [ask], true), turn("d", [broken])], false)?.key).toBe("b");
  expect(lastWork([turn("b", [done]), turn("c", [ask], true), turn("d", [talk])], false)?.key).toBe("b");
  expect(lastWork([turn("c", [ask], true), turn("d", [talk])], false)).toBeUndefined();
});

it("names something after a request's first line", () => {
  expect(nameFrom("\n  사내 공지에서 이번 주 글만 정리해 주세요  \n표로 만들어 주세요")).toBe("사내 공지에서 이번 주 글만 정리해 주세요");
  expect(nameFrom("가".repeat(60))).toBe("가".repeat(39) + "…");
});
