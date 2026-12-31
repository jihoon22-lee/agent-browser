import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { attachDomRecorder, buildPlaybookDraftFromEvents, type RecordedEvent } from "../src/content/recorder";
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
