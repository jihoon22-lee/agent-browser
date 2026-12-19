import { runAction, reaches } from "../src/content/actions";
import { RefTable, resetRegistry } from "../src/content/refs";
import { takeSnapshot } from "../src/content/snapshot";
import { createHandlers } from "../src/background/handlers";
import { memorySessionStore } from "../src/background/dedupe";
import type { ChromeApi, FrameInfo } from "../src/background/chrome-api";
import type { Req } from "../src/protocol/envelope";

function rect(x: number, y: number, w: number, h: number): DOMRect {
  return { x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h, toJSON: () => ({}) } as DOMRect;
}

function setBox(el: Element, r: DOMRect) {
  (el as HTMLElement).getBoundingClientRect = () => r;
  (el as HTMLElement).getClientRects = () => [r] as unknown as DOMRectList;
}

beforeEach(() => {
  document.body.innerHTML = "";
  resetRegistry();
  setBox(document.documentElement, rect(0, 0, 1280, 720));
});
afterEach(() => vi.restoreAllMocks());

describe("F1 occlusion recovery and iframe overlay auto-mapping", () => {
  it("reaches() finds a <label> across an open shadow root via composedClosest", () => {
    document.body.innerHTML = '<label for="agree"><span id="host"></span></label><input id="agree" type="checkbox">';
    const host = document.getElementById("host")!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = '<svg><rect></rect></svg>';
    const innerRect = shadow.querySelector("rect")!;
    const input = document.getElementById("agree")!;
    expect(reaches(innerRect, input)).toBe(true);
  });

  it("redirects hit-testing for a visually hidden sr-only input to its visible label", async () => {
    document.body.innerHTML = '<div id="wrap"><input id="cb" type="checkbox"><label for="cb" id="lbl">Accept terms</label></div>';
    const wrap = document.getElementById("wrap")!;
    const cb = document.getElementById("cb") as HTMLInputElement;
    const lbl = document.getElementById("lbl")!;
    setBox(wrap, rect(0, 0, 200, 40));
    setBox(cb, rect(0, 0, 1, 1));
    setBox(lbl, rect(10, 10, 120, 24));
    cb.scrollIntoView = () => {};
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x, y) => {
      if (x >= 10 && x <= 130 && y >= 10 && y <= 34) return lbl;
      return wrap;
    };
    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 2000, offset: 0, checkLayout: true });
    const ref = snap.elements.find(e => e.name === "Accept terms")!.ref;
    const clicked = vi.fn();
    cb.addEventListener("click", clicked);
    await expect(runAction("click", { ref, waitFor: { text: "ok" } })).resolves.toMatchObject({ executed: true });
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("finds dialog dismiss controls across a portaled single-child backdrop wrapper", async () => {
    document.body.innerHTML = `
      <button id="target">Submit</button>
      <div id="portal-backdrop"><div id="backdrop" style="position:fixed;z-index:10"></div></div>
      <div id="portal-dialog" role="dialog" style="position:fixed;z-index:20"><button id="close-btn">Dismiss</button></div>
    `;
    const target = document.getElementById("target")!;
    const backdrop = document.getElementById("backdrop")!;
    const closeBtn = document.getElementById("close-btn")!;
    const dialog = document.getElementById("portal-dialog")!;
    const portalBackdrop = document.getElementById("portal-backdrop")!;
    setBox(target, rect(100, 100, 100, 40));
    setBox(portalBackdrop, rect(0, 0, 1280, 720));
    setBox(backdrop, rect(0, 0, 1280, 720));
    setBox(dialog, rect(300, 200, 400, 200));
    setBox(closeBtn, rect(320, 220, 100, 36));
    target.scrollIntoView = () => {};
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x, y) => {
      if (x >= 320 && x <= 420 && y >= 220 && y <= 256) return closeBtn;
      return backdrop;
    };
    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 2000, offset: 0, checkLayout: true });
    const ref = snap.elements.find(e => e.name === "Submit")!.ref;
    const err = await runAction("click", { ref }).then(() => null, e => e);
    expect(err?.code).toBe("ELEMENT_NOT_INTERACTABLE");
    expect(err?.details?.recovery).toBe("inspect-controls");
    expect(err?.details?.coveredBy?.controls?.[0]?.name).toBe("Dismiss");
  });

  it("finds dismiss controls inside position:absolute zIndex>0 popups", async () => {
    document.body.innerHTML = `
      <button id="target">Order</button>
      <div id="popup" style="position:absolute;z-index:50">
        <div id="banner-text">Promo</div>
        <button id="close-popup">Close promo</button>
      </div>
    `;
    const target = document.getElementById("target")!;
    const popup = document.getElementById("popup")!;
    const bannerText = document.getElementById("banner-text")!;
    const closePopup = document.getElementById("close-popup")!;
    setBox(target, rect(100, 100, 100, 40));
    setBox(popup, rect(50, 50, 300, 200));
    setBox(bannerText, rect(60, 60, 200, 100));
    setBox(closePopup, rect(260, 60, 80, 32));
    target.scrollIntoView = () => {};
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x, y) => {
      if (x >= 260 && x <= 340 && y >= 60 && y <= 92) return closePopup;
      return bannerText;
    };
    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 2000, offset: 0, checkLayout: true });
    const ref = snap.elements.find(e => e.name === "Order")!.ref;
    const err = await runAction("click", { ref }).then(() => null, e => e);
    expect(err?.code).toBe("ELEMENT_NOT_INTERACTABLE");
    expect(err?.details?.coveredBy?.controls?.[0]?.name).toBe("Close promo");
  });

  it("F1 background handler maps a covering iframe to its child frame dismiss controls", async () => {
    const frames: FrameInfo[] = [
      { frameId: 0, documentId: "doc-top", url: "https://shop.test/" },
      { frameId: 7, parentFrameId: 0, documentId: "doc-consent", url: "https://consent.test/banner" },
    ];
    const tab = { id: 1, windowId: 10, active: true, url: "https://shop.test/", title: "Shop", status: "complete" } as chrome.tabs.Tab;
    const api: ChromeApi = {
      tabsQuery: async () => [tab],
      tabsGet: async () => ({ ...tab }),
      tabsCreate: async () => tab,
      tabsUpdate: async () => tab,
      tabsReload: async () => {},
      tabsGoBack: async () => {},
      tabsGoForward: async () => {},
      tabsRemove: async () => {},
      captureVisibleTab: async () => "",
      listFrames: async () => frames.map(f => ({ ...f })),
      inject: async (_id, frame) => frame,
      sendToFrame: async (_tabId, frame, msg: any) => {
        if (msg.kind === "ping") return { ok: true, pong: true };
        if (msg.kind === "input-state") return { document: frame.documentId, epoch: 0 };
        if (msg.method === "snapshot" && frame.frameId === 0) {
          return { ok: true, result: { frameId: 0, elements: [{ ref: `s${msg.params.snapshotId.toString(36)}f0e1`, role: "button", name: "Buy" }], elementsTotal: 1, text: { content: "Shop", totalChars: 4 } } };
        }
        if (msg.method === "click" && frame.frameId === 0) {
          return {
            ok: false,
            error: {
              code: "ELEMENT_NOT_INTERACTABLE",
              message: "Target is covered by another element.",
              retry: "never",
              details: {
                target: { ref: "s1f0e1", role: "button", name: "Buy" },
                recovery: "inspect-viewport",
                coveredBy: { tag: "iframe", name: "", iframeSrc: "https://consent.test/banner" },
              },
            },
          };
        }
        if (msg.method === "snapshot" && frame.frameId === 7) {
          return {
            ok: true,
            result: {
              frameId: 7,
              elements: [
                { ref: `s${msg.params.snapshotId.toString(36)}f7e1`, role: "button", name: "Reject all" },
                { ref: `s${msg.params.snapshotId.toString(36)}f7e2`, role: "button", name: "Accept all" },
              ],
              elementsTotal: 2,
              text: { content: "Cookies", totalChars: 7 },
            },
          };
        }
        return { ok: true, result: {} };
      },
      onTabUpdated: () => () => {},
      onTabActivated: () => () => {},
      onTabRemoved: () => () => {},
      onCreatedNavigationTarget: () => () => {},
    };
    const store = memorySessionStore();
    const h = createHandlers(api, store);
    const req = (method: string, params: Record<string, unknown>, id: string): Req => ({
      v: 1, type: "req", id, method, params: { operationId: "op-f1", generation: 1, tabId: 1, ...params },
    });
    const snapRes: any = await h(req("browser.snapshot", {}, "snap-1"));
    const topRef = snapRes.frames[0].elements[0].ref as string;
    const err = await h(req("browser.click", { ref: topRef }, "click-1")).then(() => null, e => e);
    expect(err?.code).toBe("ELEMENT_NOT_INTERACTABLE");
    expect(err?.details?.recovery).toBe("inspect-controls");
    expect(err?.details?.coveredBy?.controls).toHaveLength(2);
    expect(err?.details?.coveredBy?.controls[0]).toMatchObject({ role: "button", name: "Reject all", frameId: 7 });
    // The returned child frame ref must be usable in this operation.
    const childRef = err?.details?.coveredBy?.controls[0]?.ref as string;
    const snapId = RefTable.parse(childRef)!.snapshotId;
    expect(await store.binding(snapId, 7)).toMatchObject({ frameId: 7, documentId: "doc-consent", operationId: "op-f1" });

    const blocked = (id: string) => h(req("browser.click", { ref: topRef }, id)).then(() => null, e => e);
    frames[1]!.url = "https://consent.test/banner-other";
    expect((await blocked("wrong-path")).details.coveredBy.controls).toBeUndefined();
    frames[1]!.url = "https://consent.test/banner";
    frames[1]!.parentFrameId = 6;
    expect((await blocked("nested")).details.coveredBy.controls).toBeUndefined();
    frames[1]!.parentFrameId = 0;
    frames.push({ ...frames[1]!, documentId:"duplicate", frameId:8 });
    expect((await blocked("ambiguous")).details.coveredBy.controls).toBeUndefined();
    frames.pop();
    const send = api.sendToFrame;
    api.sendToFrame = async (id, target, msg) => {
      const response = await send(id, target, msg);
      if (target.frameId === 7) frames[1]!.documentId = "new-doc";
      return response;
    };
    expect((await blocked("reloaded")).details.coveredBy.controls).toBeUndefined();
  });
});
