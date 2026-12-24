import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  canvasStorageKey,
  collectSessionSurfaces,
  extractA2uiFences,
  openCanvasSurface,
} from "../src/sidepanel/a2ui/surface-store";
import { CanvasApp } from "../src/canvas/canvas";
import { AGENT_BROWSER_CATALOG_ID } from "../src/sidepanel/a2ui/action";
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

describe("surface-store multi-turn merging and canvas sync", () => {
  it("merges multi-turn updateDataModel and updateComponents targeting the same surfaceId", () => {
    const turn1 = [
      "요약입니다.",
      "```a2ui",
      JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "compare_dash",
          catalogId: AGENT_BROWSER_CATALOG_ID,
          components: [{ id: "root", component: "Text", text: { "@path": "/status" } }],
          dataModel: { status: "1차 수집 중" },
        },
      }),
      "```",
    ].join("\n");

    const turn2 = [
      "갱신했습니다.",
      "```a2ui",
      JSON.stringify({
        version: "1.0",
        updateDataModel: {
          surfaceId: "compare_dash",
          path: "/status",
          value: "2차 비교 완료",
        },
      }),
      "```",
    ].join("\n");

    expect(extractA2uiFences(turn1)).toHaveLength(1);
    const messages: UiMessage[] = [
      { info: { id: "m1", role: "assistant" }, parts: [{ id: "p1", type: "text", text: turn1 }] },
      { info: { id: "m2", role: "assistant" }, parts: [{ id: "p2", type: "text", text: turn2 }] },
    ];

    const surfaces = collectSessionSurfaces(messages);
    const merged = surfaces.get("compare_dash");
    expect(merged).toBeDefined();
    expect(merged!.sources).toHaveLength(2);
    expect(merged!.mergedSource).toContain("1차 수집 중");
    expect(merged!.mergedSource).toContain("2차 비교 완료");
    expect(merged!.updateOnlyMessageIds.has("m2")).toBe(true);
  });

  it("writes surface snapshot to session storage, opens canvas tab, live-updates on storage change, and relays actions", async () => {
    const store: Record<string, unknown> = {};
    const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
    const createTab = vi.fn(async () => ({ id: 99 }));
    const sendMessage = vi.fn(async () => ({ ok: true }));

    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (p: string) => `chrome-extension://test/${p}`,
        sendMessage,
      },
      tabs: { create: createTab },
      storage: {
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: store[k], newValue: v };
              store[k] = v;
            }
            for (const fn of listeners) fn(changes, "session");
          }),
        },
        onChanged: {
          addListener: (fn: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void) => listeners.push(fn),
          removeListener: (fn: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void) => {
            const idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          },
        },
      },
    });

    const initial = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "live_board",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["t1", "f1"] },
          { id: "t1", component: "Text", text: "초기 캔버스 내용" },
          { id: "f1", component: "FollowUpChips", prompts: ["캔버스에서 실행"] },
        ],
      },
    });

    const canvasId = await openCanvasSurface({
      sessionId: "ses-1",
      surfaceId: "live_board",
      title: "비교 대시보드",
      source: initial,
    });
    expect(createTab).toHaveBeenCalledWith({
      url: `chrome-extension://test/src/canvas/index.html?id=${encodeURIComponent(canvasId)}`,
    });

    await act(async () => root.render(createElement(CanvasApp, { canvasId })));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(host.textContent).toContain("초기 캔버스 내용");

    // Live update from a subsequent turn updates canvas in place
    const updated = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "live_board",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["t1", "f1"] },
          { id: "t1", component: "Text", text: "실시간 갱신된 캔버스" },
          { id: "f1", component: "FollowUpChips", prompts: ["캔버스에서 실행"] },
        ],
      },
    });
    await act(async () => {
      await chrome.storage.session.set({
        [canvasStorageKey(canvasId)]: {
          sessionId: "ses-1",
          surfaceId: "live_board",
          title: "비교 대시보드",
          source: updated,
          updatedAt: Date.now(),
        },
      });
    });
    expect(host.textContent).toContain("실시간 갱신된 캔버스");

    // Clicking a FollowUpChip in the popped-out canvas relays the action back to the session
    const chip = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("캔버스에서 실행"))!;
    await act(async () => chip.click());
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      kind: "canvas-action",
      sessionId: "ses-1",
      actionKind: "send",
      text: "캔버스에서 실행",
    }));
  });
});

it("reuses unchanged parsed card blocks and updates changed text even when the part ID stays the same",()=>{
  const block=(n:number)=>"~~~a2ui\n"+JSON.stringify({updateDataModel:{surfaceId:"s",path:"/n",value:n}})+"\n~~~";
  const part={id:"p",type:"text",text:block(1)};
  const messages=[{info:{role:"assistant",id:"m"},parts:[part]}] as UiMessage[];
  const parse=vi.spyOn(JSON,"parse");
  try{
    const first=collectSessionSurfaces(messages).get("s")!;
    parse.mockClear();
    expect(collectSessionSurfaces(messages).get("s")!.mergedSource).toBe(first.mergedSource);
    expect(parse).not.toHaveBeenCalled();
    part.text=block(2);
    expect(collectSessionSurfaces(messages).get("s")!.mergedSource).toContain('"value":2');
  }finally{parse.mockRestore();}
});
