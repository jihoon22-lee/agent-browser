import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { deriveLivePhase, LiveActivityDock } from "../src/sidepanel/LiveActivityDock";

let host: HTMLDivElement, root: Root;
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

describe("deriveLivePhase", () => {
  it("returns idle when session is idle and operation is not paused", () => {
    expect(deriveLivePhase([], { type: "idle" }, null).kind).toBe("idle");
  });

  it("identifies active running tool with hint and completed count", () => {
    const messages = [
      { info: { id: "u1", role: "user", time: { created: 100 } }, parts: [{ type: "text", text: "검색해줘" }] },
      {
        info: { id: "a1", role: "assistant", time: { created: 200 } },
        parts: [
          { type: "tool", tool: "browser_browser_snapshot", state: { status: "completed", input: { url: "https://a.test" } } },
          { type: "tool", tool: "browser_browser_fill", state: { status: "running", input: { text: "노트북" } } },
        ],
      },
    ];
    const phase = deriveLivePhase(messages, { type: "busy" }, null);
    expect(phase.kind).toBe("tool");
    expect(phase.label).toContain("텍스트 입력");
    expect(phase.detail).toBe("노트북");
    expect(phase.completedTools).toBe(1);
    expect(phase.toolCount).toBe(2);
  });

  it("shows a find target as the element's quoted name, not the typed text", () => {
    const messages = [{ info: { id: "a1", role: "assistant", time: { created: 200 } }, parts: [
      { type: "tool", tool: "browser_browser_fill", state: { status: "running", input: { find: "검색어", text: "노트북" } } },
    ] }];
    expect(deriveLivePhase(messages, { type: "busy" }, null).detail).toBe('"검색어"');
  });

  it("extracts latest reasoning preview when model is thinking", () => {
    const messages = [
      {
        info: { id: "a1", role: "assistant", time: { created: 200 } },
        parts: [{ type: "reasoning", text: "첫 줄\n표의 가격 열을 비교해야 함" }],
      },
    ];
    const phase = deriveLivePhase(messages, { type: "busy" }, null);
    expect(phase.kind).toBe("thinking");
    expect(phase.detail).toContain("표의 가격 열을 비교해야 함");
  });

  it("handles retry and paused handoff states", () => {
    const retry = deriveLivePhase([], { type: "retry", attempt: 2, message: "rate limit" }, null);
    expect(retry.kind).toBe("retry");
    expect(retry.label).toContain("2회");

    const paused = deriveLivePhase([], { type: "idle" }, { id: "op1", tabs: [5], currentTab: 5, state: "active", paused: true });
    expect(paused.kind).toBe("paused");
  });
});

describe("LiveActivityDock", () => {
  it("renders nothing when idle with no todos", async () => {
    await act(async () => root.render(createElement(LiveActivityDock, { messages: [], sessionStatus: { type: "idle" }, operation: null, todos: [] })));
    expect(host.querySelector(".live-dock")).toBeNull();
  });

  it("renders live tool phase, tab jump button, and expandable inline todos", async () => {
    const onFocusTab = vi.fn();
    const messages = [
      {
        info: { id: "a1", role: "assistant", time: { created: Date.now() - 3000 } },
        parts: [{ type: "tool", tool: "browser_browser_click", state: { status: "running", input: { ref: "e12" } } }],
      },
    ];
    const todos = [
      { content: "검색어 입력", status: "completed", priority: "high" },
      { content: "상세 표 추출", status: "in_progress", priority: "high" },
      { content: "결과 요약", status: "pending", priority: "medium" },
    ];
    await act(async () =>
      root.render(
        createElement(LiveActivityDock, {
          messages,
          sessionStatus: { type: "busy" },
          operation: { id: "op1", tabs: [42], currentTab: 42, state: "active" },
          todos,
          onFocusTab,
        }),
      ),
    );
    expect(host.textContent).toContain("클릭 실행 중");
    expect(host.textContent).toContain("할 일 1/3");
    expect(host.textContent).toContain("상세 표 추출");

    const tabBtn = host.querySelector<HTMLButtonElement>(".live-tab-jump")!;
    await act(async () => tabBtn.click());
    expect(onFocusTab).toHaveBeenCalledWith(42);

    const toggle = host.querySelector<HTMLButtonElement>(".live-todos-toggle")!;
    expect(host.querySelector(".live-todos-list")).toBeNull();
    await act(async () => toggle.click());
    expect(host.querySelectorAll(".live-todos-list > li")).toHaveLength(3);
  });

  it("resets todosOpen on sessionId change and tracks elapsed time during waiting", async () => {
    vi.useFakeTimers();
    try {
      const todos = [{ content: "할 일 1", status: "in_progress" }];
      await act(async () =>
        root.render(createElement(LiveActivityDock, { sessionId: "s1", messages: [], sessionStatus: { type: "busy" }, operation: null, todos })),
      );
      expect(host.querySelector(".live-elapsed")?.textContent).toBe("0초");

      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(host.querySelector(".live-elapsed")?.textContent).toBe("2초");

      // Expand todos in s1, then switch to s2 -> todosOpen must collapse.
      await act(async () => host.querySelector<HTMLButtonElement>(".live-todos-toggle")!.click());
      expect(host.querySelector(".live-todos-list")).not.toBeNull();
      await act(async () =>
        root.render(createElement(LiveActivityDock, { sessionId: "s2", messages: [], sessionStatus: { type: "busy" }, operation: null, todos })),
      );
      expect(host.querySelector(".live-todos-list")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders v2 tool-preparing, tool progress + background button, compacting, inbox chips, and background jobs", async () => {
    const onBackground = vi.fn();
    const onToggleInboxDelivery = vi.fn();
    const onCancelInbox = vi.fn();
    const onOpenChildSession = vi.fn();
    const onCancelJob = vi.fn();

    // 1. tool-preparing (tool.input.delta streaming)
    const prepPhase = deriveLivePhase(
      [{
        info: { id: "a1", role: "assistant", time: { created: 1000, firstToken: 1400 } },
        parts: [{ type: "tool", tool: "browser_open", state: { status: "pending", streaming: true, raw: '{"url":"https://ex.test' } }],
      }],
      { type: "busy" },
      null,
    );
    expect(prepPhase.kind).toBe("tool-preparing");
    expect(prepPhase.ttftMs).toBe(400);

    // 2. compacting live phase
    const compactPhase = deriveLivePhase([], { type: "idle" }, null, { status: "running", text: "요약 첫 줄\n핵심 맥락 정리" });
    expect(compactPhase.kind).toBe("compacting");
    expect(compactPhase.detail).toContain("핵심 맥락 정리");

    // 3. v2 running tool with progress + inbox + background jobs (todos hidden on v2)
    const messages = [{
      info: { id: "a2", role: "assistant", time: { created: 1000, firstToken: 1250 } },
      parts: [{
        type: "tool",
        tool: "browser_batch",
        state: { status: "running", input: {}, progress: { percent: 60, message: "3/5 단계 진행 중" } },
      }],
    }];
    const inbox = [{ id: "inb_1", sessionID: "s1", type: "user", text: "추가 필터 적용해줘", delivery: "steer" }];
    const jobs = [
      { id: "job_1", sessionID: "s1", kind: "shell", status: "running", title: "테스트 실행" },
      { id: "job_2", sessionID: "s1", kind: "subagent", status: "running", title: "하위 탐색", childSessionID: "ses_child" },
    ];
    await act(async () =>
      root.render(
        createElement(LiveActivityDock, {
          sessionId: "s1",
          apiVersion: "v2",
          messages,
          sessionStatus: { type: "busy" },
          operation: null,
          todos: [],
          inbox,
          jobs,
          onBackground,
          onToggleInboxDelivery,
          onCancelInbox,
          onOpenChildSession,
          onCancelJob,
        }),
      ),
    );

    expect(host.textContent).toContain("60%");
    expect(host.textContent).toContain("3/5 단계 진행 중");
    expect(host.textContent).toContain("첫 토큰 250ms");
    expect(host.querySelector(".live-todos")).toBeNull();
    expect(host.textContent).toContain("대기 중인 지시 1건");
    expect(host.textContent).toContain("백그라운드 작업 2건");

    await act(async () => host.querySelector<HTMLButtonElement>(".live-bg-btn")!.click());
    expect(onBackground).toHaveBeenCalledTimes(1);

    await act(async () => host.querySelector<HTMLButtonElement>(".inbox-chip .chip-action")!.click());
    expect(onToggleInboxDelivery).toHaveBeenCalledWith(inbox[0]);

    await act(async () => host.querySelector<HTMLButtonElement>(".inbox-chip [aria-label^='대기 지시 취소']")!.click());
    expect(onCancelInbox).toHaveBeenCalledWith(inbox[0]);

    await act(async () => host.querySelector<HTMLButtonElement>(".job-link")!.click());
    expect(onOpenChildSession).toHaveBeenCalledWith("ses_child");

    await act(async () => host.querySelector<HTMLButtonElement>(".job-chip [aria-label^='백그라운드 작업 취소']")!.click());
    expect(onCancelJob).toHaveBeenCalledWith("job_1");
  });

  it("ignores v1 placeholder created: 0 timestamps when computing startedAt", () => {
    const phase = deriveLivePhase(
      [
        { info: { id: "u1", role: "user", time: { created: 5000 } }, parts: [{ type: "text", text: "hi" }] },
        { info: { id: "a1", role: "assistant", time: { created: 0 } }, parts: [{ type: "text", text: "hello" }] },
        { info: { id: "a2", role: "assistant", time: { created: 5100 } }, parts: [{ type: "text", text: "world" }] },
      ],
      { type: "busy" },
      null,
    );
    expect(phase.startedAt).toBe(5100);
  });

  it.each([
    ["browser_browser_tabs", { action: "release" }, "탭 관리 실행 중", "작업 마침"],
    ["browser_browser_navigate", { action: "back" }, "페이지 이동 실행 중", "뒤로"],
    ["browser_browser_navigate", { url: "https://a.test/" }, "페이지 이동 실행 중", "https://a.test/"],
    ["browser_browser_batch", { steps: [] }, "여러 단계 실행 중", undefined],
    ["custom_lookup", { query: "이름" }, "custom_lookup 실행 중", "이름"],
  ])("names %s %o while it runs", (tool, input, label, detail) => {
    const messages = [
      { info: { id: "u1", role: "user", time: { created: 100 } }, parts: [{ type: "text", text: "합성 과제" }] },
      { info: { id: "a1", role: "assistant", time: { created: 200 } }, parts: [{ type: "tool", tool, state: { status: "running", input } }] },
    ];
    const phase = deriveLivePhase(messages, { type: "busy" }, null);
    expect([phase.label, phase.detail]).toEqual([label, detail]);
  });

  it("says code is running during execute and names the browser call the script is on", () => {
    const toolCalls = [
      { tool: "agentbrowser.browser_tabs", status: "completed", input: { action: "attach" } },
      { tool: "agentbrowser.browser_fill", status: "running", input: { find: "Synthetic field", text: "synthetic" } },
    ];
    const messages = [
      { info: { id: "u1", role: "user", time: { created: 100 } }, parts: [{ type: "text", text: "합성 과제" }] },
      { info: { id: "a1", role: "assistant", time: { created: 200 } }, parts: [{ type: "tool", tool: "execute", state: { status: "running", input: { code: "…" }, metadata: { toolCalls } } }] },
    ];
    const phase = deriveLivePhase(messages, { type: "busy" }, null);
    expect(phase.kind).toBe("tool");
    expect(phase.label).toBe("코드 실행 중");
    expect(phase.detail).toBe("텍스트 입력 · \"Synthetic field\"");
    expect(phase.toolCount).toBe(2);
    expect(phase.completedTools).toBe(1);
  });
});
