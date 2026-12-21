import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildTurnSegments, isShortNarration } from "../src/sidepanel/activity-grouping";
import { AssistantTurnView } from "../src/sidepanel/TurnActivityGroup";
import type { UiMessage } from "../src/sidepanel/workbench-state";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const toolPart = (id: string, tool: string, state: Record<string, unknown>) => ({
  id,
  type: "tool",
  tool,
  state,
});

describe("isShortNarration", () => {
  it("accepts 1-2 line plain text progress updates and rejects structured or long text", () => {
    expect(isShortNarration("페이지를 먼저 읽어보겠습니다.")).toBe(true);
    expect(isShortNarration("검색어를 입력합니다.\n잠시만 기다려 주세요.")).toBe(true);
    expect(isShortNarration("### 요약\n결과입니다.")).toBe(false);
    expect(isShortNarration("- 항목 1\n- 항목 2")).toBe(false);
    expect(isShortNarration("| A | B |\n| --- | --- |\n| 1 | 2 |")).toBe(false);
    expect(isShortNarration("```a2ui\n{}\n```")).toBe(false);
    expect(isShortNarration("첫째 줄\n둘째 줄\n셋째 줄")).toBe(false);
    expect(isShortNarration("가".repeat(220))).toBe(false);
  });
});

describe("buildTurnSegments", () => {
  it("groups consecutive tools, reasoning, and short narrations across multiple assistant messages while splitting on structured reports", () => {
    const messages: UiMessage[] = [
      {
        info: { id: "m1", role: "assistant", agent: "OpenCode", time: { created: 1000 } },
        parts: [
          { id: "r1", type: "reasoning", text: "먼저 페이지를 읽어야 합니다.", time: { start: 1000, end: 1300 } },
          { id: "n1", type: "text", text: "페이지를 확인해 보겠습니다." },
          toolPart("t1", "browser_browser_snapshot", { status: "completed", time: { start: 1300, end: 1800 }, input: { url: "https://example.test" }, output: "{}" }),
        ],
      },
      {
        info: { id: "m2", role: "assistant", agent: "OpenCode", time: { created: 1800 } },
        parts: [
          { id: "n2", type: "text", text: "검색 버튼을 눌러보겠습니다." },
          toolPart("t2", "browser_browser_click", { status: "completed", time: { start: 1800, end: 2400 }, input: { find: "검색" }, output: "{}" }),
          { id: "mid", type: "text", text: "### 중간 정리\n- 1차 검색 완료\n- 추가 상세 페이지 확인 필요" },
          toolPart("t3", "browser_browser_extract", {
            status: "completed",
            time: { start: 2500, end: 3100 },
            input: { kind: "table" },
            output: JSON.stringify({ ok: true, tool: "browser_extract", data: { header: ["이름"], rows: [["A"]] } }),
          }),
          toolPart("t4", "browser_browser_screenshot", {
            status: "completed",
            time: { start: 3100, end: 3500 },
            input: {},
            output: JSON.stringify({ ok: true, tool: "browser_screenshot" }),
            attachments: [{ id: "img1", type: "file", filename: "shot.png", url: "data:image/png;base64,AA==" }],
          }),
          { id: "final", type: "text", text: "최종 답변입니다." },
        ],
      },
    ];

    const segments = buildTurnSegments(messages);
    expect(segments.map(s => s.kind)).toEqual(["activity-group", "part", "activity-group", "part"]);

    const firstGroup = segments[0]!;
    expect(firstGroup.kind).toBe("activity-group");
    if (firstGroup.kind === "activity-group") {
      expect(firstGroup.items.map(i => i.part.id)).toEqual(["r1", "n1", "t1", "n2", "t2"]);
      expect(firstGroup.summary.toolCount).toBe(2);
      expect(firstGroup.summary.reasoningCount).toBe(1);
      expect(firstGroup.summary.narrationCount).toBe(2);
      expect(firstGroup.summary.unrecoveredError).toBe(false);
    }

    const secondGroup = segments[2]!;
    expect(secondGroup.kind).toBe("activity-group");
    if (secondGroup.kind === "activity-group") {
      expect(secondGroup.summary.toolCount).toBe(2);
      expect(secondGroup.summary.tableCount).toBe(1);
      expect(secondGroup.summary.screenshotCount).toBe(1);
    }
  });

  it("avoids double-folding a lone single tool call with no reasoning or narration", () => {
    const messages: UiMessage[] = [
      {
        info: { id: "m1", role: "assistant" },
        parts: [
          toolPart("t1", "browser_browser_snapshot", { status: "completed", input: {}, output: "{}" }),
          { id: "txt", type: "text", text: "읽었습니다." },
        ],
      },
    ];

    const segments = buildTurnSegments(messages);
    expect(segments.map(s => s.kind)).toEqual(["single-tool", "part"]);
  });
});

describe("AssistantTurnView", () => {
  it("shows live active preview while running, auto-collapses when done, preserves user toggle, and auto-expands unrecovered errors", async () => {
    const runningMessages: UiMessage[] = [
      {
        info: { id: "m1", role: "assistant", agent: "OpenCode", time: { created: 1000 } },
        parts: [
          toolPart("t1", "browser_browser_snapshot", { status: "completed", time: { start: 1000, end: 1500 }, input: { url: "https://example.test" }, output: "{}" }),
          toolPart("t2", "browser_browser_click", { status: "running", time: { start: 1500 }, input: { find: "다음" } }),
        ],
      },
    ];

    await act(async () =>
      root.render(
        createElement(AssistantTurnView, {
          messages: runningMessages,
          isStreaming: true,
          onFork: vi.fn(),
          onRevert: vi.fn(),
        }),
      ),
    );

    const toggleBtn = host.querySelector<HTMLButtonElement>(".activity-group-toggle")!;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".activity-group-live-preview")?.textContent).toContain("클릭");
    expect(host.querySelector(".activity-group-body")).toBeNull();

    // User manually expands while running -> stays expanded after completion
    await act(async () => toggleBtn.click());
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".activity-group-body")).not.toBeNull();

    const completedMessages: UiMessage[] = [
      {
        info: { id: "m1", role: "assistant", agent: "OpenCode", time: { created: 1000, completed: 2500 } },
        parts: [
          toolPart("t1", "browser_browser_snapshot", { status: "completed", time: { start: 1000, end: 1500 }, input: { url: "https://example.test" }, output: "{}" }),
          toolPart("t2", "browser_browser_click", { status: "completed", time: { start: 1500, end: 2100 }, input: { find: "다음" }, output: "{}" }),
          { id: "ans", type: "text", text: "완료했습니다." },
        ],
      },
    ];

    await act(async () =>
      root.render(
        createElement(AssistantTurnView, {
          messages: completedMessages,
          isStreaming: false,
          onFork: vi.fn(),
          onRevert: vi.fn(),
        }),
      ),
    );
    expect(host.querySelector<HTMLButtonElement>(".activity-group-toggle")!.getAttribute("aria-expanded")).toBe("true");

    // Fresh completed turn without user toggle collapses automatically
    await act(async () =>
      root.render(
        createElement(AssistantTurnView, {
          key: "fresh",
          messages: [
            {
              info: { id: "m2", role: "assistant", agent: "OpenCode", time: { created: 3000, completed: 4200 } },
              parts: [
                toolPart("t10", "browser_browser_snapshot", { status: "completed", time: { start: 3000, end: 3400 }, input: {}, output: "{}" }),
                toolPart("t11", "browser_browser_click", { status: "completed", time: { start: 3400, end: 3900 }, input: { find: "확인" }, output: "{}" }),
                { id: "ans2", type: "text", text: "끝났습니다." },
              ],
            },
          ],
          isStreaming: false,
          onFork: vi.fn(),
          onRevert: vi.fn(),
        }),
      ),
    );
    expect(host.querySelector<HTMLButtonElement>(".activity-group-toggle")!.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".activity-group-live-preview")).toBeNull();
    expect(host.textContent).toContain("끝났습니다.");

    // Unrecovered error auto-expands
    await act(async () =>
      root.render(
        createElement(AssistantTurnView, {
          key: "err",
          messages: [
            {
              info: { id: "m3", role: "assistant", agent: "OpenCode" },
              parts: [
                toolPart("t20", "browser_browser_snapshot", { status: "completed", input: {}, output: "{}" }),
                toolPart("t21", "browser_browser_click", { status: "error", error: "STALE_ELEMENT", input: { ref: "e1" } }),
              ],
            },
          ],
          isStreaming: false,
          onFork: vi.fn(),
          onRevert: vi.fn(),
        }),
      ),
    );
    expect(host.querySelector<HTMLButtonElement>(".activity-group-toggle")!.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".activity-group-body")).not.toBeNull();
  });
});
