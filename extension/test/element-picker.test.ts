import { elementPicker, servePicker } from "../src/background/element-picker";
import type { FrameInfo } from "../src/background/chrome-api";
import type { PickedElement } from "../src/protocol/picker";

const frame = (frameId: number, documentId: string): FrameInfo => ({ frameId, documentId, url: `https://site.test/${documentId}` });
const element: PickedElement = { role: "button", name: "저장", text: "저장", tag: "button", url: "https://site.test/d5", title: "자식" };

function fakeTab(initial: FrameInfo[]) {
  let frames = initial, closed = false;
  const answer = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  const sent: { documentId: string; msg: any }[] = [];
  const blocked = new Set<string>();
  const api = {
    sendToFrame: vi.fn((_tabId: number, target: FrameInfo, msg: any) => {
      sent.push({ documentId: target.documentId, msg });
      if (msg.kind === "picker-start") return new Promise((resolve, reject) => { answer.set(target.documentId, { resolve, reject }); });
      return Promise.resolve({ ok: true });
    }),
  };
  const frames$ = {
    list: vi.fn(async () => { if (closed) throw new Error("No tab"); return frames; }),
    inject: vi.fn(async (_tabId: number, target: FrameInfo) => { if (blocked.has(target.documentId)) throw new Error("Cannot access"); return target; }),
  };
  const started = () => sent.filter(item => item.msg.kind === "picker-start").map(item => item.documentId);
  const stopped = () => sent.filter(item => item.msg.kind === "picker-stop").map(item => item.documentId);
  return { api, frames: frames$, sent, answer, blocked, started, stopped, setFrames: (next: FrameInfo[]) => { frames = next; }, close: () => { closed = true; } };
}

afterEach(() => { vi.useRealTimers(); });

it("starts in every frame it can reach (banner on top only); the first pick wins and stops every frame", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5"), frame(7, "d7")]);
  tab.blocked.add("d7");
  const picker = elementPicker(tab.api, tab.frames);
  const result = picker.pickElement(1, undefined, 60_000);
  await vi.waitFor(() => expect(tab.started()).toEqual(["d0", "d5"]));
  const starts = tab.sent.filter(item => item.msg.kind === "picker-start");
  expect(starts.map(item => item.msg.banner)).toEqual([true, false]);
  expect(new Set(starts.map(item => item.msg.pickId)).size).toBe(1);
  expect(starts[0]!.msg.timeoutMs).toBe(60_000);
  tab.answer.get("d5")!.resolve({ picked: element });
  expect(await result).toEqual({ status: "picked", element, frameId: 5 });
  expect(tab.stopped()).toEqual(expect.arrayContaining(["d0", "d5"]));
  expect(tab.sent.filter(item => item.msg.kind === "picker-stop").every(item => item.msg.pickId === starts[0]!.msg.pickId)).toBe(true);
});

it("Esc in any frame cancels the pick for all of them; a frame that goes away leaves the others picking", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5"), frame(6, "d6")]);
  const result = elementPicker(tab.api, tab.frames).pickElement(1);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(3));
  tab.answer.get("d6")!.reject(new Error("The message port closed before a response was received."));
  tab.answer.get("d0")!.resolve({ stopped: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  tab.answer.get("d5")!.resolve({ cancelled: true });
  expect(await result).toEqual({ status: "cancelled" });
  expect(tab.stopped()).toEqual(expect.arrayContaining(["d0", "d5", "d6"]));
});

it("the panel's abort, a newer pick and cancelPick each end a pick as cancelled", async () => {
  const tab = fakeTab([frame(0, "d0")]);
  const picker = elementPicker(tab.api, tab.frames);
  const controller = new AbortController();
  const first = picker.pickElement(1, controller.signal);
  controller.abort();
  expect(await first).toEqual({ status: "cancelled" });
  const older = picker.pickElement(1), newer = picker.pickElement(2);
  expect(await older).toEqual({ status: "cancelled" });
  picker.cancelPick();
  expect(await newer).toEqual({ status: "cancelled" });
  const aborted = new AbortController(); aborted.abort();
  expect(await picker.pickElement(1, aborted.signal)).toEqual({ status: "cancelled" });
});

it("ends on its time limit, when the top document changes, and when the tab closes", async () => {
  vi.useFakeTimers();
  const tab = fakeTab([frame(0, "d0")]);
  const picker = elementPicker(tab.api, tab.frames);
  const timed = picker.pickElement(1, undefined, 30_000);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await timed).toEqual({ status: "timeout" });
  const navigated = picker.pickElement(1);
  await vi.advanceTimersByTimeAsync(0);
  tab.setFrames([frame(0, "d0-next")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await navigated).toEqual({ status: "navigated" });
  tab.setFrames([frame(0, "d1")]);
  const closed = picker.pickElement(1);
  await vi.advanceTimersByTimeAsync(0);
  tab.close();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await closed).toEqual({ status: "closed" });
});

it("a frame that appears later, or a child's next document, gets the picker too", async () => {
  vi.useFakeTimers();
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5")]);
  const result = elementPicker(tab.api, tab.frames).pickElement(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(tab.started()).toEqual(["d0", "d5"]);
  tab.setFrames([frame(0, "d0"), frame(5, "d5-next"), frame(9, "d9")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tab.started()).toEqual(["d0", "d5", "d5-next", "d9"]);
  tab.answer.get("d9")!.resolve({ picked: element });
  expect(await result).toEqual({ status: "picked", element, frameId: 9 });
});

it("a top document that cannot take the picker ends the pick as unavailable", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5")]);
  tab.blocked.add("d0");
  expect(await elementPicker(tab.api, tab.frames).pickElement(1)).toEqual({ status: "unavailable" });
  expect(tab.stopped()).toContain("d5");
});

describe("servePicker", () => {
  function setup(tab: chrome.tabs.Tab | undefined, outcome: Promise<any> = Promise.resolve({ status: "picked", element, frameId: 0 })) {
    let connect!: (port: any) => void;
    const runtime = { id: "ext", onConnect: { addListener: (fn: (port: any) => void) => { connect = fn; } } };
    const tabFor = vi.fn(async () => tab), pick = vi.fn((_tabId: number, _signal: AbortSignal) => outcome);
    servePicker(runtime as any, { tabFor, pick });
    const open = (name: string, url: string) => {
      let message!: (msg: unknown) => void, disconnected!: () => void;
      const port = {
        name, sender: { id: "ext", url }, postMessage: vi.fn(), disconnect: vi.fn(),
        onMessage: { addListener: (fn: typeof message) => { message = fn; } },
        onDisconnect: { addListener: (fn: typeof disconnected) => { disconnected = fn; } },
      };
      connect(port);
      return { port, send: (msg: unknown) => message?.(msg), drop: () => disconnected?.() };
    };
    return { open, tabFor, pick };
  }
  const panelUrl = "chrome-extension://ext/src/sidepanel/index.html";

  it("serves only this extension's pages and the picker port", async () => {
    const { open, pick } = setup({ id: 4, url: "https://site.test/" } as chrome.tabs.Tab);
    const page = open("element-picker", "https://site.test/");
    expect(page.port.disconnect).toHaveBeenCalled();
    page.send({ kind: "start" });
    const other = open("something-else", panelUrl);
    other.send({ kind: "start" });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(pick).not.toHaveBeenCalled();
  });

  it("picks in the tab 현재 탭 reads and answers once with the tab", async () => {
    const { open, tabFor, pick } = setup({ id: 4, url: "https://site.test/", title: "사이트" } as chrome.tabs.Tab);
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start", tabId: 4, operationId: "op-1" });
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(panel.port.postMessage).toHaveBeenCalledTimes(1));
    expect(tabFor).toHaveBeenCalledWith(4, "op-1");
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick.mock.calls[0]![0]).toBe(4);
    expect(panel.port.postMessage).toHaveBeenCalledWith({ ok: true, result: { status: "picked", element, frameId: 0, tabId: 4, tabTitle: "사이트", tabUrl: "https://site.test/" } });
  });

  it("refuses a page that is not ordinary HTTP(S)", async () => {
    const { open, pick } = setup({ id: 4, url: "chrome://settings/" } as chrome.tabs.Tab);
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(panel.port.postMessage).toHaveBeenCalledWith({ ok: false, error: { message: "일반 HTTP(S) 페이지에서만 요소를 선택할 수 있습니다." } }));
    expect(pick).not.toHaveBeenCalled();
  });

  it("a panel that disconnects (closed, or cancelled) aborts the pick and gets no reply", async () => {
    let finish!: (value: unknown) => void;
    const { open, pick } = setup({ id: 4, url: "https://site.test/" } as chrome.tabs.Tab, new Promise(resolve => { finish = resolve; }));
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(pick).toHaveBeenCalled());
    const signal = pick.mock.calls[0]![1];
    expect(signal.aborted).toBe(false);
    panel.drop();
    expect(signal.aborted).toBe(true);
    finish({ status: "cancelled" });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(panel.port.postMessage).not.toHaveBeenCalled();
  });
});
