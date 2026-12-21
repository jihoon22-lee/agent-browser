import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildContextMenuItems, handleContextMenuClick } from "../src/background/context-menus";
import { extractMultiTabContext, formatMultiTabAttachment } from "../src/background/multi-tab";
import { MultiTabPicker } from "../src/sidepanel/MultiTabPicker";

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

describe("Chrome context menus", () => {
  it("registers HTTP(S) context menu actions and stores pending handoff on click", async () => {
    const items = buildContextMenuItems();
    expect(items.some(i => i.id === "ab-ask-page")).toBe(true);
    expect(items.some(i => i.id === "ab-ask-selection")).toBe(true);
    expect(items.some(i => i.id === "ab-add-compare")).toBe(true);

    const setSession = vi.fn(async () => {});
    const openPanel = vi.fn(async () => {});
    const sendMessage = vi.fn(async () => {});
    const executeScript = vi.fn(async () => [{ result: { title: "테스트 문서", url: "https://example.test/doc", text: "선택한 문장입니다.", length: 11 } }]);

    const action = await handleContextMenuClick(
      { menuItemId: "ab-ask-selection", selectionText: "선택한 문장입니다.", pageUrl: "https://example.test/doc" },
      { id: 12, windowId: 1, title: "테스트 문서", url: "https://example.test/doc" },
      { openPanel, executeScript, setSession, sendMessage },
    );

    expect(action?.kind).toBe("ask-selection");
    expect(openPanel).toHaveBeenCalledWith(1);
    expect(setSession).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "context-menu-action" }));
  });

  it("ignores restricted chrome:// URLs", async () => {
    const setSession = vi.fn(async () => {});
    const action = await handleContextMenuClick(
      { menuItemId: "ab-ask-page", pageUrl: "chrome://extensions" },
      { id: 5, windowId: 1, title: "확장", url: "chrome://extensions" },
      { openPanel: vi.fn(async () => {}), executeScript: vi.fn(async () => []), setSession, sendMessage: vi.fn(async () => {}) },
    );
    expect(action).toBeNull();
    expect(setSession).not.toHaveBeenCalled();
  });
});

describe("Multi-tab batch attach & compare", () => {
  it("enforces bounded total character budget across tabs and skips restricted pages", async () => {
    const tabs: Record<number, { id: number; title: string; url: string }> = {
      1: { id: 1, title: "상품 A", url: "https://shop.test/a" },
      2: { id: 2, title: "상품 B", url: "https://shop.test/b" },
      3: { id: 3, title: "설정", url: "chrome://settings" },
    };
    const result = await extractMultiTabContext([1, 2, 3], {
      getTab: async id => tabs[id],
      readTabText: async id => ({
        title: tabs[id]!.title,
        url: tabs[id]!.url,
        text: `본문-${id}-`.repeat(5000),
      }),
      totalBudget: 2000,
    });

    expect(result.items).toHaveLength(2);
    expect(result.skippedCount).toBe(1);
    expect(result.items[0]!.text.length).toBeLessThanOrEqual(1000);
    expect(result.items[0]!.truncated).toBe(true);

    const formatted = formatMultiTabAttachment(result.items);
    expect(formatted).toContain("탭 #1");
    expect(formatted).toContain("https://shop.test/a");
    expect(formatted).toContain("상품 B");
  });

  it("lets users check multiple open tabs and attach or compare them", async () => {
    const onAttach = vi.fn();
    const onCompare = vi.fn();
    const sendMessage = vi.fn(async (msg: { kind: string }) => {
      if (msg.kind === "multi-tab-list") {
        return {
          ok: true,
          result: {
            tabs: [
              { id: 10, title: "문서 A", url: "https://a.test" },
              { id: 11, title: "문서 B", url: "https://b.test" },
            ],
          },
        };
      }
      return { ok: true, result: { items: [{ tabId: 10, title: "문서 A", url: "https://a.test", text: "내용 A", truncated: false, length: 4 }, { tabId: 11, title: "문서 B", url: "https://b.test", text: "내용 B", truncated: false, length: 4 }], skippedCount: 0 } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await act(async () =>
      root.render(createElement(MultiTabPicker, { open: true, onClose: vi.fn(), onAttach, onCompare })),
    );

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(checkboxes).toHaveLength(2);
    await act(async () => checkboxes[0]!.click());
    await act(async () => checkboxes[1]!.click());

    const compareBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("비교표"))!;
    await act(async () => compareBtn.click());
    expect(onCompare).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ tabId: 10 }), expect.objectContaining({ tabId: 11 })]), 0);
  });
});
