import { takeSnapshot } from "../src/content/snapshot";
import { runAction } from "../src/content/actions";
import { extract } from "../src/content/extract";
import { waitFor } from "../src/content/wait";
import { resetRegistry, resolveRefForRead } from "../src/content/refs";
import { createSomOverlay } from "../src/content/som-overlay";

const snapOpts = { snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false };

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  resetRegistry();
});

describe("P2 occluded recovery: sticky scroll compensation & structured suggestedDismiss", () => {
  it("exposes top-level details.suggestedDismiss and inline candidate hint when covered by a modal", async () => {
    document.body.innerHTML = `
      <button id="target">상품 구매</button>
      <div id="modal" role="dialog" aria-modal="true" style="position:fixed;inset:0;z-index:100">
        <p>이벤트 안내</p>
        <button id="buy">혜택 받기</button>
        <button id="close">닫기</button>
      </div>`;
    const target = document.getElementById("target")!;
    const modal = document.getElementById("modal")!;
    const buy = document.getElementById("buy")!;
    const close = document.getElementById("close")!;
    const r = (top: number, left = 10, width = 100, height = 40) =>
      ({ top, left, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(document.documentElement, "getClientRects").mockReturnValue([r(0, 0, 1000, 800)] as unknown as DOMRectList);
    vi.spyOn(target, "getClientRects").mockReturnValue([r(100)] as unknown as DOMRectList);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(r(100));
    vi.spyOn(modal, "getClientRects").mockReturnValue([r(0, 0, 1000, 800)] as unknown as DOMRectList);
    vi.spyOn(modal, "getBoundingClientRect").mockReturnValue(r(0, 0, 1000, 800));
    vi.spyOn(buy, "getClientRects").mockReturnValue([r(200, 10)] as unknown as DOMRectList);
    vi.spyOn(buy, "getBoundingClientRect").mockReturnValue(r(200, 10));
    vi.spyOn(close, "getClientRects").mockReturnValue([r(200, 140)] as unknown as DOMRectList);
    vi.spyOn(close, "getBoundingClientRect").mockReturnValue(r(200, 140));
    (target as any).scrollIntoView = vi.fn();
    document.elementFromPoint = vi.fn((x: number, y: number) => {
      if (y >= 200 && y <= 240 && x >= 140 && x <= 240) return close;
      if (y >= 200 && y <= 240 && x >= 10 && x <= 110) return buy;
      return modal;
    });

    const snap = takeSnapshot(snapOpts);
    const ref = snap.elements.find(e => e.name === "상품 구매")!.ref;
    await expect(runAction("click", { ref })).rejects.toMatchObject({
      code: "ELEMENT_NOT_INTERACTABLE",
      message: expect.stringMatching(/닫기/),
      details: expect.objectContaining({
        suggestedDismiss: expect.objectContaining({ name: "닫기", role: "button", ref: expect.any(String) }),
      }),
    });
  });

  it("scrolls past a sticky header bar to uncover the target element", async () => {
    document.body.innerHTML = `
      <header id="sticky" style="position:fixed;top:0;left:0;width:1000px;height:80px;z-index:50">상단 헤더</header>
      <button id="target">저장하기</button>`;
    const sticky = document.getElementById("sticky")!;
    const target = document.getElementById("target")!;
    let scrolledY = 0;
    const r = (top: number, height = 40, width = 100) =>
      ({ top, left: 10, right: 10 + width, bottom: top + height, width, height, x: 10, y: top, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(document.documentElement, "getClientRects").mockReturnValue([r(0, 800, 1000)] as unknown as DOMRectList);
    vi.spyOn(sticky, "getClientRects").mockReturnValue([r(0, 80, 1000)] as unknown as DOMRectList);
    vi.spyOn(sticky, "getBoundingClientRect").mockReturnValue(r(0, 80, 1000));
    vi.spyOn(target, "getClientRects").mockImplementation(() => [r(30 + scrolledY)] as unknown as DOMRectList);
    vi.spyOn(target, "getBoundingClientRect").mockImplementation(() => r(30 + scrolledY));
    (target as any).scrollIntoView = vi.fn();
    window.scrollBy = vi.fn((_x: any, y?: any) => {
      const dy = typeof _x === "object" ? (_x.top ?? 0) : Number(y ?? 0);
      scrolledY -= dy; // scrolling up moves target lower in viewport
    }) as any;
    document.elementFromPoint = vi.fn((_x: number, y: number) => (y < 80 ? sticky : target));

    let clicked = 0;
    target.addEventListener("click", () => { clicked++; });
    const snap = takeSnapshot(snapOpts);
    const ref = snap.elements.find(e => e.name === "저장하기")!.ref;
    const res = await runAction("click", { ref });
    expect(res.executed).toBe(true);
    expect(clicked).toBe(1);
    expect(window.scrollBy).toHaveBeenCalled();
  });
});

describe("P2 rich editors, Korean IME, async combobox, date hint", () => {
  it("normalizes zero-width spaces and NBSP in ProseMirror/TipTap rich editor fill verification", async () => {
    document.body.innerHTML = `<div class="ProseMirror" contenteditable="true" role="textbox" aria-label="본문"><p>기존</p></div>`;
    const ed = document.querySelector(".ProseMirror") as HTMLElement;
    (ed as any).isContentEditable = true;
    document.execCommand = vi.fn((cmd: string, _ui?: boolean, val?: string) => {
      if (cmd === "insertText") {
        ed.innerHTML = `<p>${val}\u200b</p>`;
        return true;
      }
      return cmd === "selectAll";
    });
    const snap = takeSnapshot(snapOpts);
    const ref = snap.elements[0]!.ref;
    const res: any = await runAction("fill", { ref, text: "새 본문 내용" });
    expect(res.verified.matches).toBe(true);
  });

  it("dispatches composition events for Hangul characters when typing=true", async () => {
    document.body.innerHTML = `<input aria-label="이름">`;
    const input = document.querySelector("input")!;
    const events: string[] = [];
    for (const type of ["compositionstart", "compositionupdate", "compositionend", "input"]) {
      input.addEventListener(type, () => events.push(type));
    }
    const snap = takeSnapshot(snapOpts);
    const res: any = await runAction("fill", { ref: snap.elements[0]!.ref, text: "가나", typing: true });
    expect(res.verified.matches).toBe(true);
    expect(input.value).toBe("가나");
    expect(events).toContain("compositionstart");
    expect(events).toContain("compositionend");
  });

  it("waits beyond 200ms for async combobox options up to 1500ms", async () => {
    document.body.innerHTML = `<input role="combobox" aria-label="도시" aria-expanded="false" aria-controls="city-list"><ul id="city-list" role="listbox"></ul>`;
    const combo = document.querySelector("input")!;
    const list = document.getElementById("city-list")!;
    combo.addEventListener("click", () => {
      combo.setAttribute("aria-expanded", "true");
      setTimeout(() => {
        list.innerHTML = `<li role="option" aria-selected="false">서울특별시</li>`;
        list.querySelector("li")!.addEventListener("click", function () {
          this.setAttribute("aria-selected", "true");
          combo.value = "서울특별시";
        });
      }, 320);
    });
    const snap = takeSnapshot(snapOpts);
    const res: any = await runAction("select", { ref: snap.elements[0]!.ref, option: "서울특별시" });
    expect(res.verified.matches).toBe(true);
    expect(combo.value).toBe("서울특별시");
  });
});

describe("P2 virtual scroll table, wait settle & observedDelta, read-only stale rebind, SoM overlay", () => {
  it("extracts deduplicated rows across scroll steps when virtualScroll=true", async () => {
    document.body.innerHTML = `
      <div id="scroller" style="height:200px;overflow-y:auto">
        <div role="grid" aria-label="가상표">
          <div role="row"><div role="columnheader">ID</div><div role="columnheader">이름</div></div>
          <div id="body"></div>
        </div>
      </div>`;
    const scroller = document.getElementById("scroller")!;
    const body = document.getElementById("body")!;
    const allRows = Array.from({ length: 12 }, (_, i) => [`R-${i + 1}`, `항목 ${i + 1}`]);
    let scrollTopVal = 0;
    const renderWindow = () => {
      const start = Math.min(allRows.length - 4, Math.floor(scrollTopVal / 50));
      body.innerHTML = allRows.slice(start, start + 4).map(([id, name]) =>
        `<div role="row"><div role="gridcell">${id}</div><div role="gridcell">${name}</div></div>`,
      ).join("");
    };
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
    Object.defineProperty(scroller, "scrollHeight", { value: 600, configurable: true });
    Object.defineProperty(scroller, "scrollTop", {
      get: () => scrollTopVal,
      set: (v: number) => { scrollTopVal = Math.max(0, Math.min(400, v)); renderWindow(); },
      configurable: true,
    });
    renderWindow();

    const res: any = await extract({ kind: "table", virtualScroll: true, maxScrolls: 10 });
    expect(res.header).toEqual(["ID", "이름"]);
    expect(res.rows).toHaveLength(12);
    expect(res.rows[0]).toEqual(["R-1", "항목 1"]);
    expect(res.rows[11]).toEqual(["R-12", "항목 12"]);
    expect(res.virtualScroll.scrolls).toBeGreaterThan(0);
    expect(scrollTopVal).toBe(0); // restored original scroll position
  });

  it("waitFor supports settle=true and includes details.observedDelta on timeout", async () => {
    document.body.innerHTML = `<p id="msg">로딩 중</p>`;
    const settled = await waitFor({ settle: true, settleQuietMs: 60, timeoutMs: 1000 });
    expect(settled.verified).toMatchObject({ met: "settle" });

    await expect(waitFor({ text: "결제 완료", timeoutMs: 80 })).rejects.toMatchObject({
      code: "TIMEOUT",
      details: expect.objectContaining({
        observedDelta: expect.objectContaining({ textExcerpt: expect.stringContaining("로딩 중") }),
      }),
    });
  });

  it("resolveRefForRead safely rebinds a disconnected node when exactly one unique match exists", () => {
    document.body.innerHTML = `<table id="t" aria-label="주문표"><tr><td>A</td></tr></table>`;
    const snap = takeSnapshot(snapOpts);
    const ref = snap.elements.find(e => e.role === "table")!.ref;
    document.body.innerHTML = `<table id="t2" aria-label="주문표"><tr><td>A</td></tr></table>`;
    const rebound = resolveRefForRead(ref);
    expect(rebound.id).toBe("t2");
  });

  it("createSomOverlay renders numbered markers in a closed shadow root and removes them cleanly", () => {
    document.body.innerHTML = `<button id="b1">저장</button><button id="b2">취소</button>`;
    const b1 = document.getElementById("b1")!;
    const b2 = document.getElementById("b2")!;
    vi.spyOn(b1, "getBoundingClientRect").mockReturnValue({ left: 20, top: 30, right: 120, bottom: 70, width: 100, height: 40, x: 20, y: 30, toJSON: () => ({}) } as DOMRect);
    vi.spyOn(b2, "getBoundingClientRect").mockReturnValue({ left: 150, top: 30, right: 250, bottom: 70, width: 100, height: 40, x: 150, y: 30, toJSON: () => ({}) } as DOMRect);
    vi.spyOn(b1, "getClientRects").mockReturnValue([{ left: 20, top: 30, right: 120, bottom: 70, width: 100, height: 40 }] as unknown as DOMRectList);
    vi.spyOn(b2, "getClientRects").mockReturnValue([{ left: 150, top: 30, right: 250, bottom: 70, width: 100, height: 40 }] as unknown as DOMRectList);
    const overlay = createSomOverlay(document);
    expect(overlay.marks).toHaveLength(2);
    expect(overlay.marks[0]).toMatchObject({ mark: 1, x: 70, y: 50, name: "저장" });
    expect(document.getElementById("agent-browser-som-overlay")).not.toBeNull();
    overlay.remove();
    expect(document.getElementById("agent-browser-som-overlay")).toBeNull();
  });
});
