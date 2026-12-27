import { takeSnapshot, takeSnapshotAsync } from "../src/content/snapshot";
import { createPointerMatcher } from "../src/content/dom";
import { resetRegistry } from "../src/content/refs";
import { createHandlers } from "../src/background/handlers";
import { memorySessionStore } from "../src/background/dedupe";
import type { ChromeApi, FrameInfo } from "../src/background/chrome-api";
import type { Req } from "../src/protocol/envelope";

const opts = { snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false };

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  resetRegistry();
});

describe("P1 snapshot scopes and boilerplate collapsing", () => {
  it("scope='dialog' scopes snapshot to the topmost open modal and falls back when none is open", () => {
    document.body.innerHTML = `
      <main><button>배경 버튼</button><p>배경 본문</p></main>
      <div role="dialog" aria-modal="true" aria-label="결제 확인">
        <h2>결제 확인</h2>
        <button>확인</button>
        <button>닫기</button>
      </div>`;
    const modal = takeSnapshot({ ...opts, scope: "dialog" });
    expect(modal.scope).toBe("dialog");
    expect(modal.elements.map(e => e.name)).toEqual(["확인", "닫기"]);
    expect(modal.text.content).toContain("결제 확인");
    expect(modal.text.content).not.toContain("배경 본문");

    document.querySelector('[role="dialog"]')!.remove();
    const fallback = takeSnapshot({ ...opts, snapshotId: 2, scope: "dialog" });
    expect(fallback.scope).toBe("full");
    expect(fallback.scopeHint).toMatch(/dialog/i);
    expect(fallback.elements.map(e => e.name)).toContain("배경 버튼");
  });

  it("scope='viewport' keeps controls near the viewport and reports skipped count", () => {
    document.body.innerHTML = `<button id="top">상단</button><button id="mid">중앙</button><button id="far">하단 멀리</button>`;
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    vi.spyOn(document.getElementById("top")!, "getBoundingClientRect").mockReturnValue({ top: 50, bottom: 90, left: 0, right: 100, width: 100, height: 40, x: 0, y: 50, toJSON: () => ({}) } as DOMRect);
    vi.spyOn(document.getElementById("mid")!, "getBoundingClientRect").mockReturnValue({ top: 1200, bottom: 1240, left: 0, right: 100, width: 100, height: 40, x: 0, y: 1200, toJSON: () => ({}) } as DOMRect);
    vi.spyOn(document.getElementById("far")!, "getBoundingClientRect").mockReturnValue({ top: 4000, bottom: 4040, left: 0, right: 100, width: 100, height: 40, x: 0, y: 4000, toJSON: () => ({}) } as DOMRect);

    const snap = takeSnapshot({ ...opts, scope: "viewport" });
    expect(snap.scope).toBe("viewport");
    expect(snap.elements.map(e => e.name)).toEqual(["상단", "중앙"]);
    expect(snap.scopeHint).toMatch(/1/);
  });

  it("collapses repetitive nav/footer link groups (>= 12 links) in landmark/auto/collapseNav mode", () => {
    const navLinks = Array.from({ length: 15 }, (_, i) => `<a href="/n${i}">메뉴 ${i}</a>`).join("");
    const footerLinks = Array.from({ length: 14 }, (_, i) => `<a href="/f${i}">약관 ${i}</a>`).join("");
    document.body.innerHTML = `
      <nav aria-label="주 메뉴">${navLinks}</nav>
      <main><button>핵심 실행</button></main>
      <footer aria-label="하단 링크">${footerLinks}</footer>`;

    const compact = takeSnapshot({ ...opts, scope: "landmark" });
    expect(compact.elements.map(e => e.name)).toEqual(["핵심 실행"]);
    expect(compact.collapsedSections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "navigation", count: 15 }),
        expect.objectContaining({ role: "contentinfo", count: 14 }),
      ]),
    );

    const full = takeSnapshot({ ...opts, snapshotId: 2, scope: "full" });
    expect(full.elementsTotal).toBe(30);
    expect(full.collapsedSections).toBeUndefined();
  });

  it("scope='auto' prioritizes an active modal over background controls", () => {
    document.body.innerHTML = `
      <main><button>배경</button></main>
      <dialog open><p>알림</p><button>확인</button></dialog>`;
    const auto = takeSnapshot({ ...opts, scope: "auto" });
    expect(auto.scope).toBe("dialog");
    expect(auto.elements.map(e => e.name)).toEqual(["확인"]);
  });
});

describe("P1 large DOM non-reflow fast path and pointer matcher", () => {
  it("avoids body.innerText forced reflow on large light-DOM snapshots and query misses", { timeout: 15000 }, async () => {
    document.body.innerHTML = Array.from({ length: 500 }, (_, i) => `<div><span>Record ${i}</span><button>Action ${i}</button></div>`).join("");
    const innerTextSpy = vi.fn(() => "SHOULD_NOT_BE_CALLED");
    Object.defineProperty(document.body, "innerText", { get: innerTextSpy, configurable: true });

    const snap = await takeSnapshotAsync({ ...opts, snapshotId: 10 });
    expect(snap.elementsTotal).toBe(500);
    expect(snap.elements).toHaveLength(150);
    expect(snap.text.content).toContain("Record 0");
    expect(innerTextSpy).not.toHaveBeenCalled();

    const miss = await takeSnapshotAsync({ ...opts, snapshotId: 11, query: "missing-record" });
    expect(miss.elements).toEqual([]);
    expect(miss.limits).toContain("query-no-match");
    expect(innerTextSpy).not.toHaveBeenCalled();
  });

  it("createPointerMatcher skips getComputedStyle on plain leaves while detecting CSS and inline pointer targets", () => {
    const style = document.createElement("style");
    style.textContent = `.card { cursor: pointer; }`;
    document.head.append(style);
    document.body.innerHTML = `<div class="card">카드</div><div style="cursor:pointer">인라인</div><span>일반 텍스트</span>`;
    const [card, inlineEl, plain] = [
      document.querySelector(".card")!,
      document.querySelector('[style]')!,
      document.querySelector("span")!,
    ];

    const gcs = vi.spyOn(window, "getComputedStyle");
    const matcher = createPointerMatcher(document);
    expect(matcher(plain, false)).toBe(false);
    // Plain unattributed span with non-matching selector never calls getComputedStyle
    expect(gcs).not.toHaveBeenCalledWith(plain);
    expect(matcher(card, false)).toBe(true);
    expect(matcher(inlineEl, false)).toBe(true);
  });
});

describe("P1 auto-delta in snapshot handler and event-driven lateNavigation", () => {
  it("auto-diffs consecutive scope='auto' snapshots on the same document unless full=true", async () => {
    const tab = { id: 1, windowId: 10, active: true, url: "https://example.test/app", title: "App", status: "complete" } as chrome.tabs.Tab;
    const frames: FrameInfo[] = [{ frameId: 0, documentId: "doc1", url: tab.url! }];
    const sent: Array<Record<string, unknown>> = [];
    const api = {
      tabsGet: async () => ({ ...tab }),
      listFrames: async () => frames.map(f => ({ ...f })),
      inject: async (_: number, frame: FrameInfo) => frame,
      sendToFrame: async (_: number, _frame: FrameInfo, msg: { params: Record<string, unknown> }) => {
        sent.push(msg.params);
        const since = typeof msg.params.since === "number" ? msg.params.since : undefined;
        return {
          ok: true,
          result: {
            frameId: 0,
            elements: [],
            elementsTotal: 0,
            text: { content: "" },
            limits: [],
            ...(since !== undefined ? { diff: { since, added: 1, changed: 0, unchanged: 10, removed: [], removedTotal: 0 } } : {}),
          },
        };
      },
      onTabUpdated: () => () => {},
      onTabActivated: () => () => {},
      onTabRemoved: () => () => {},
      onCreatedNavigationTarget: () => () => {},
    } as unknown as ChromeApi;

    const h = createHandlers(api, memorySessionStore());
    const mk = (params: Record<string, unknown> = {}): Req => ({
      v: 1, type: "req", id: crypto.randomUUID(), method: "browser.snapshot",
      params: { operationId: "op-1", generation: 1, tabId: 1, ...params },
    });

    const first: any = await h(mk({ scope: "auto" }));
    expect(sent[0]?.since).toBeUndefined();

    const second: any = await h(mk({ scope: "auto" }));
    expect(sent[1]?.since).toBe(first.snapshotId);
    expect(second.autoDelta).toBe(true);

    const forcedFull: any = await h(mk({ scope: "auto", full: true }));
    expect(sent[2]?.since).toBeUndefined();
    expect(forcedFull.autoDelta).toBeUndefined();
  });

  it("wakes lateNavigation immediately via onTabUpdated without waiting for the 100ms poll tick", async () => {
    const tab = { id: 1, windowId: 10, active: true, url: "https://example.test/start", title: "Start", status: "complete" } as chrome.tabs.Tab;
    const frames: FrameInfo[] = [{ frameId: 0, documentId: "doc1", url: tab.url! }];
    const listeners: Array<(id: number, info: { url?: string; status?: string }, t: chrome.tabs.Tab) => void> = [];
    const api = {
      tabsGet: async () => ({ ...tab }),
      listFrames: async () => frames.map(f => ({ ...f })),
      inject: async (_: number, frame: FrameInfo) => frame,
      sendToFrame: async (_: number, _frame: FrameInfo, msg: any) => {
        if (msg.kind === "input-state") return { document: "doc1", epoch: 1 };
        if (msg.method === "snapshot") {
          const sid = Number(msg.params.snapshotId).toString(36);
          return { ok: true, result: { frameId: 0, elements: [{ ref: `s${sid}f0e1`, role: "button", name: "Go", tag: "button" }], text: { content: "" }, limits: [] } };
        }
        return { ok: true, result: { executed: true, observedMs: 500, verified: { urlChanged: false, domChanged: false } } };
      },
      onTabUpdated: (fn: any) => { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
      onTabActivated: () => () => {},
      onTabRemoved: () => () => {},
      onCreatedNavigationTarget: () => () => {},
    } as unknown as ChromeApi;

    vi.useFakeTimers();
    try {
      const h = createHandlers(api, memorySessionStore());
      const snap: any = await h({ v: 1, type: "req", id: "s1", method: "browser.snapshot", params: { operationId: "op-1", generation: 1, tabId: 1 } });
      const ref = snap.frames[0].elements[0].ref;
      let resolved: any;
      const pending = h({ v: 1, type: "req", id: "c1", method: "browser.click", params: { operationId: "op-1", generation: 1, tabId: 1, ref } }).then(r => { resolved = r; });
      await vi.advanceTimersByTimeAsync(15);
      tab.pendingUrl = "https://example.test/next";
      for (const fn of [...listeners]) fn(1, { status: "loading" }, { ...tab });
      await vi.advanceTimersByTimeAsync(5);
      expect(resolved?.verified).toMatchObject({ navigated: true, lateNavigation: true });
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
