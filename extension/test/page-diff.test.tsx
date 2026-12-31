import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  clearAllBaselines,
  deleteBaseline,
  diffPageSnapshots,
  loadBaselines,
  saveBaseline,
  toggleBaselinePersistence,
  type PageBaseline,
} from "../src/background/page-diff";
import { PageDiffPanel } from "../src/sidepanel/PageDiffPanel";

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

function makeMemoryStorage() {
  const session: Record<string, unknown> = {};
  const local: Record<string, unknown> = {};
  const wrap = (bag: Record<string, unknown>) => ({
    get: vi.fn(async (key: string) => ({ [key]: bag[key] })),
    set: vi.fn(async (obj: Record<string, unknown>) => { Object.assign(bag, obj); }),
    remove: vi.fn(async (key: string) => { delete bag[key]; }),
  });
  return { session: wrap(session), local: wrap(local), rawSession: session, rawLocal: local };
}

describe("Local page snapshot diff engine and storage lifecycle", () => {
  it("computes added/removed text lines and table rows deterministically", () => {
    const before: PageBaseline = {
      id: "b1",
      tabId: 10,
      url: "https://shop.test/items",
      title: "재고 현황",
      capturedAt: 1000,
      persistent: false,
      lines: ["재고 현황", "상품 A: 10개", "상품 B: 5개"],
      tables: [{ columns: ["상품", "가격"], rows: [["A", "10,000"], ["B", "20,000"]] }],
    };
    const after: PageBaseline = {
      id: "b2",
      tabId: 10,
      url: "https://shop.test/items",
      title: "재고 현황",
      capturedAt: 2000,
      persistent: false,
      lines: ["재고 현황", "상품 A: 8개", "상품 B: 5개", "상품 C: 3개"],
      tables: [{ columns: ["상품", "가격"], rows: [["A", "9,000"], ["B", "20,000"], ["C", "15,000"]] }],
    };

    const diff = diffPageSnapshots(before, after);
    expect(diff.addedLines).toContain("상품 A: 8개");
    expect(diff.addedLines).toContain("상품 C: 3개");
    expect(diff.removedLines).toContain("상품 A: 10개");
    expect(diff.tableChanges.some(r => r[0] === "추가" && r.includes("9,000"))).toBe(true);
    expect(diff.tableChanges.some(r => r[0] === "삭제" && r.includes("10,000"))).toBe(true);
    expect(diff.patch).toContain("+ 상품 A: 8개");
    expect(diff.patch).toContain("- 상품 A: 10개");
  });

  it("stores baselines in session storage by default and moves them to local storage only when pinned", async () => {
    const storage = makeMemoryStorage();
    const snap: PageBaseline = {
      id: "snap-1",
      tabId: 3,
      url: "https://example.test",
      title: "테스트",
      capturedAt: 1000,
      persistent: false,
      lines: ["hello"],
      tables: [],
    };

    await saveBaseline(snap, storage);
    expect(storage.session.set).toHaveBeenCalled();
    expect(storage.local.set).not.toHaveBeenCalled();

    let list = await loadBaselines(storage);
    expect(list).toHaveLength(1);
    expect(list[0]!.persistent).toBe(false);

    await toggleBaselinePersistence("snap-1", storage);
    expect(storage.local.set).toHaveBeenCalled();
    list = await loadBaselines(storage);
    expect(list).toHaveLength(1);
    expect(list[0]!.persistent).toBe(true);

    await deleteBaseline("snap-1", storage);
    expect(await loadBaselines(storage)).toHaveLength(0);

    await saveBaseline(snap, storage);
    await clearAllBaselines(storage);
    expect(await loadBaselines(storage)).toHaveLength(0);
  });

  it("renders PageDiffPanel, captures baseline, compares against live page, and sends diff to chat", async () => {
    const storage = makeMemoryStorage();
    let call = 0;
    const sendMessage = vi.fn(async () => {
      call++;
      return {
        ok: true,
        result: {
          tabId: 7,
          url: "https://example.test/status",
          title: "상태 페이지",
          lines: call === 1 ? ["서비스: 정상", "버전: 1.0"] : ["서비스: 점검", "버전: 1.1"],
          tables: [],
        },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage }, storage });
    const onAnalyze = vi.fn(), onWatch = vi.fn();

    await act(async () => root.render(createElement(PageDiffPanel, { onAnalyzeDiff: onAnalyze, onWatch })));
    const summary = host.querySelector("summary")!;
    await act(async () => {
      const details = host.querySelector<HTMLDetailsElement>("details")!;
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(summary.textContent).toContain("페이지 전·후 비교");

    const captureBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "지금 화면 기억하기")!;
    await act(async () => captureBtn.click());
    expect(host.textContent).toContain("상태 페이지");

    const compareBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("현재 화면과 비교"))!;
    await act(async () => compareBtn.click());
    expect(host.textContent).toContain("서비스: 점검");

    const askBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("에이전트에게 분석"))!;
    await act(async () => askBtn.click());
    expect(onAnalyze).toHaveBeenCalledWith(expect.stringContaining("서비스: 점검"));

    const watchBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "바뀌면 알림 받기")!;
    await act(async () => watchBtn.click());
    expect(onWatch).toHaveBeenCalledWith({ url: "https://example.test/status", title: "상태 페이지" });
  });
});
