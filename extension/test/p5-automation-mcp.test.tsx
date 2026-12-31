import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { attachDomRecorder, buildPlaybookDraftFromEvents, type RecordedEvent } from "../src/content/recorder";
import { extractSelfHealPatchCandidate, SelfHealPatchCard } from "../src/sidepanel/self-heal-patch";
import { RecorderReviewModal } from "../src/sidepanel/RecorderReviewModal";
import { buildMcpSnippets, McpSnippets } from "../src/options/McpSnippets";
import { initialPanelState, reduceStatus } from "../src/sidepanel/status-store";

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

describe("P5 Recorder 2.0 (Shadow DOM, iframe, hover menu, auto waitFor)", () => {
  it("captures hover menu triggers, open Shadow DOM targets, and auto-suggests waitFor on URL transitions", () => {
    document.body.innerHTML = `
      <nav>
        <button id="menu-trigger" aria-haspopup="menu">보고서 메뉴</button>
        <div role="menu"><button id="menu-item" role="menuitem">월간 요약</button></div>
      </nav>
      <div id="shadow-host"></div>
    `;
    const shadow = document.getElementById("shadow-host")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<button id="s-btn">그림자 버튼</button>`;

    const events: RecordedEvent[] = [];
    const detach = attachDomRecorder(window, ev => events.push(ev));
    try {
      const trigger = document.getElementById("menu-trigger")!;
      trigger.dispatchEvent(new Event("pointerover", { bubbles: true }));
      const item = document.getElementById("menu-item")!;
      item.click();
      shadow.getElementById("s-btn")!.click();
    } finally {
      detach();
    }

    expect(events.some(e => e.kind === "hover" && e.name === "보고서 메뉴")).toBe(true);
    expect(events.some(e => e.kind === "click" && e.name === "월간 요약")).toBe(true);
    expect(events.some(e => e.kind === "click" && e.name === "그림자 버튼")).toBe(true);

    const draft = buildPlaybookDraftFromEvents("메뉴 이동", [
      { at: 1000, kind: "hover", url: "https://erp.example.test/home", name: "보고서 메뉴", role: "button" },
      { at: 1100, kind: "click", url: "https://erp.example.test/home", name: "월간 요약", role: "menuitem" },
      { at: 1800, kind: "click", url: "https://erp.example.test/reports/monthly", name: "CSV 내보내기", role: "button" },
    ]);
    expect(draft.steps[0]).toMatchObject({ tool: "click", mode: "hover", find: "보고서 메뉴" });
    expect(draft.steps[1]?.waitFor).toEqual({ urlIncludes: "/reports/monthly", timeoutMs: 8000 });
  });
});

describe("P5 Self-Heal 1-click patch proposal and rollback UI", () => {
  it("extracts a patched step from the winning recovery tool call and applies/rolls back via Bridge RPC", async () => {
    const proposal = extractSelfHealPatchCandidate(
      {
        playbookId: "erp-1",
        playbookName: "결재 처리",
        failedStepIndex: 1,
        failedStep: { id: "step-2", tool: "click", find: "승인하기", highRisk: true },
        errorCode: "ELEMENT_NOT_FOUND",
        errorMessage: "not found",
        snapshot: {},
        prompt: "recover",
      },
      [
        { tool: "browser_snapshot", input: {}, ok: true },
        { tool: "browser_click", input: { find: "결재 승인 (신규)" }, ok: true },
      ],
    );
    expect(proposal).not.toBeNull();
    expect(proposal!.afterStep.find).toBe("결재 승인 (신규)");

    const sendMessage = vi.fn(async (msg: { method?: string }) => {
      if (msg.method === "playbook.applyPatch") {
        return { ok: true, result: { playbook: { id: "erp-1", name: "결재 처리", steps: [] }, revisionId: "rev-1", revisionCount: 1 } };
      }
      if (msg.method === "playbook.rollback") {
        return { ok: true, result: { playbook: { id: "erp-1", name: "결재 처리", steps: [] }, revisionCount: 0 } };
      }
      return { ok: false };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await act(async () => root.render(createElement(SelfHealPatchCard, { proposal: proposal!, onDismiss: vi.fn() })));
    expect(host.textContent).toContain("결재 승인 (신규)");
    const applyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("이 수정 저장"))!;
    await act(async () => applyBtn.click());
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ method: "playbook.applyPatch" }));

    const rollbackBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("직전 버전으로 되돌리기"))!;
    await act(async () => rollbackBtn.click());
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ method: "playbook.rollback" }));
  });

  it("handles option/url changes, returns null when unchanged, and surfaces RPC errors", async () => {
    const unchanged = extractSelfHealPatchCandidate(
      {
        playbookId: "pb-2",
        playbookName: "옵션 선택",
        failedStepIndex: 0,
        failedStep: { id: "s1", tool: "select", option: "A", highRisk: false },
        errorCode: "NOT_FOUND",
        errorMessage: "err",
        snapshot: {},
        prompt: "p",
      },
      [{ tool: "browser_select", input: { option: "A" }, ok: true }],
    );
    expect(unchanged).toBeNull();

    const optProposal = extractSelfHealPatchCandidate(
      {
        playbookId: "pb-2",
        playbookName: "옵션 선택",
        failedStepIndex: 0,
        failedStep: { id: "s1", tool: "select", option: "A", url: "https://a.test/1", highRisk: false },
        errorCode: "NOT_FOUND",
        errorMessage: "err",
        snapshot: {},
        prompt: "p",
      },
      [
        { tool: "browser_select", input: { option: "B", url: "https://a.test/2" }, ok: false },
        { tool: "browser_select", input: { option: "C", url: "https://a.test/3" }, ok: true },
      ],
    );
    expect(optProposal?.afterStep.option).toBe("C");
    expect(optProposal?.afterStep.url).toBe("https://a.test/3");

    const sendMessage = vi.fn(async () => ({ ok: false, error: { message: "patch rejected" } }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    await act(async () => root.render(createElement(SelfHealPatchCard, { proposal: optProposal!, onDismiss: vi.fn() })));
    const applyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("이 수정 저장"))!;
    await act(async () => applyBtn.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("patch rejected");
  });
});

describe("P5 RecorderReviewModal dry-run, optional step toggle, reorder, delete, and save", () => {
  it("runs pre-save dry-run against active tab snapshot, edits steps/vars, and saves playbook", async () => {
    const sendMessage = vi.fn(async (msg: { method?: string }) => {
      if (msg.method === "playbook.save") {
        return { ok: true, result: { playbook: { id: "rec-1", name: "결재 녹화", steps: [] } } };
      }
      return { ok: false, error: { message: "save failed" } };
    });
    const tabSendMessage = vi.fn(async () => ({
      elements: [{ name: "검색어" }, { name: "결재 제출" }],
    }));
    vi.stubGlobal("chrome", {
      runtime: { sendMessage },
      tabs: {
        query: vi.fn(async () => [{ id: 101 }]),
        sendMessage: tabSendMessage,
      },
    });
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    const initialDraft = {
      id: "rec-1",
      name: "결재 녹화",
      description: "설명",
      startUrl: "https://erp.example.test/list",
      urlPatterns: ["https://erp.example.test/*"],
      variables: [
        { name: "query", label: "검색어", defaultValue: "초기값", required: false, sensitive: false },
        { name: "secret_pin", label: "PIN", defaultValue: "1234", required: true, sensitive: true },
      ],
      steps: [
        { id: "s1", tool: "fill" as const, find: "검색어", text: "{{query}}", highRisk: false, waitFor: { urlIncludes: "/list", timeoutMs: 8000 } },
        { id: "s2", tool: "click" as const, mode: "hover" as const, find: "결재 제출", highRisk: true, optional: false },
        { id: "s3", tool: "select" as const, find: "부서", option: "{{secret_pin}}", highRisk: false },
      ],
      markdown: "",
      allowUnattendedWrite: false,
    };

    await act(async () => root.render(createElement(RecorderReviewModal, { initialDraft, onSaved, onCancel })));

    // Dry-run matches 2 of 3 targets on active tab
    const dryBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("저장 전 드라이런"))!;
    await act(async () => dryBtn.click());
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toContain("대상 2/3개 즉시 일치");
    expect(status?.textContent).toContain("확인받도록 표시한 단계 1건");
    expect(status?.textContent).toContain("waitFor");

    // Toggle optional on step 2, move step 2 up, delete step 3
    const optBtns = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(b => b.textContent === "선택");
    await act(async () => optBtns[1]!.click());
    expect(host.textContent).toContain("필수로");

    const upBtns = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="위로 이동"]')];
    await act(async () => upBtns[1]!.click());

    const delBtns = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="단계 삭제"]')];
    await act(async () => delBtns[2]!.click());

    // Save playbook
    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("플레이북 저장"))!;
    await act(async () => saveBtn.click());
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ method: "playbook.save" }));
  });

  it("validates blank playbook name and handles empty dry-run and save errors", async () => {
    const sendMessage = vi.fn(async () => ({ ok: false, error: { message: "disk full" } }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const initialDraft = {
      id: "",
      name: "",
      description: "",
      startUrl: "",
      urlPatterns: [],
      variables: [],
      steps: [],
      markdown: "",
      allowUnattendedWrite: false,
    };
    await act(async () => root.render(createElement(RecorderReviewModal, { initialDraft, onSaved: vi.fn(), onCancel: vi.fn() })));

    const dryBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("저장 전 드라이런"))!;
    await act(async () => dryBtn.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("실행할 유효 단계가 없습니다");

    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("플레이북 저장"))!;
    await act(async () => saveBtn.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("플레이북 이름을 입력하세요");
  });
});

describe("P5 MCP CLI snippets and mcpClients status store", () => {
  it("generates valid snippets for all 6 MCP clients using the real bridge path", async () => {
    const exe = "D:\\Tools\\AgentBrowser\\browser-bridge.exe";
    const snippets = buildMcpSnippets(exe);
    expect(snippets.map(s => s.id)).toEqual([
      "claude-code",
      "claude-desktop",
      "codex-cli",
      "gemini-cli",
      "cursor",
      "windsurf",
    ]);
    for (const item of snippets) {
      if (item.format === "json") {
        const parsed = JSON.parse(item.snippet);
        expect(parsed.mcpServers["agent-browser"].command).toBe(exe);
        expect(parsed.mcpServers["agent-browser"].args).toEqual(["mcp"]);
      } else {
        expect(item.snippet).toContain("browser-bridge.exe");
      }
    }

    await act(async () => root.render(createElement(McpSnippets, { bridgeExecutable: exe })));
    expect(host.textContent).toContain("Claude Code");
    expect(host.textContent).toContain("Codex CLI");
    expect(host.textContent).toContain("Microsoft Edge");
    const tab = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => el.textContent === name)!;
    await act(async () => tab("Cursor").click());
    expect(tab("Cursor").getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain(".cursor/mcp.json");
  });

  it("stores mcpClients from status.changed events", () => {
    const state = reduceStatus(initialPanelState, {
      kind: "bridge-event",
      event: "status.changed",
      data: { operation: null, browsers: [], timeline: [], mcpClients: ["claude-code", "codex"] },
    });
    expect(state.mcpClients).toEqual(["claude-code", "codex"]);
  });
});
