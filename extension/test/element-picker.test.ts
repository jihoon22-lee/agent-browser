import { elementPicker, servePicker, type PickEvents } from "../src/background/element-picker";
import type { FrameInfo } from "../src/background/chrome-api";
import type { PickAtReply, PickedElement } from "../src/protocol/picker";

const RUNTIME = "ext";
const SINK = `chrome-extension://${RUNTIME}/src/picker/sink.html?pick=`;
const frame = (frameId: number, documentId: string, url = `https://site.test/${documentId}`, parentFrameId = frameId === 0 ? -1 : 0): FrameInfo => ({ frameId, documentId, url, parentFrameId });
const element: PickedElement = { role: "button", name: "저장", text: "저장", tag: "button", url: "https://site.test/d5", title: "자식" };

type At = (documentId: string, msg: any) => PickAtReply | undefined;
function fakeTab(initial: FrameInfo[]) {
  let frames = initial, closed = false;
  const sent: { documentId: string; msg: any }[] = [];
  const blocked = new Set<string>(), busy = new Set<string>(), gone = new Set<string>();
  let at: At = () => ({ none: true });
  const api = {
    sendToFrame: vi.fn(async (_tabId: number, target: FrameInfo, msg: any) => {
      sent.push({ documentId: target.documentId, msg });
      if (gone.has(target.documentId)) throw new Error("Could not establish connection. Receiving end does not exist.");
      if (msg.kind === "picker-start") return busy.has(target.documentId) ? { busy: true } : { started: true };
      if (msg.kind === "picker-at") return at(target.documentId, msg);
      return { ok: true };
    }),
  };
  const frames$ = {
    list: vi.fn(async () => { if (closed) throw new Error("No tab"); return frames; }),
    inject: vi.fn(async (_tabId: number, target: FrameInfo) => { if (blocked.has(target.documentId)) throw new Error("Cannot access"); return target; }),
  };
  const of = (kind: string) => sent.filter(item => item.msg.kind === kind);
  return {
    api, frames: frames$, sent, blocked, busy, gone, of,
    started: () => of("picker-start").map(item => item.documentId), stopped: () => of("picker-stop").map(item => item.documentId),
    answer: (fn: At) => { at = fn; }, setFrames: (next: FrameInfo[]) => { frames = next; }, close: () => { closed = true; },
  };
}
function events() {
  const listeners = { activated: new Set<(info: { tabId: number; windowId: number }) => void>(), removed: new Set<(tabId: number) => void>(), committed: new Set<(info: { tabId: number; frameId: number }) => void>() };
  const event = <T extends unknown[]>(set: Set<(...args: T) => void>) => ({ addListener: (fn: (...args: T) => void) => set.add(fn), removeListener: (fn: (...args: T) => void) => set.delete(fn) });
  const hub: PickEvents = { activated: event(listeners.activated as any), removed: event(listeners.removed as any), committed: event(listeners.committed as any) };
  return { hub, listeners };
}
const sink = (pickId: string, tabId = 1) => ({ id: RUNTIME, url: `${SINK}${pickId}`, tab: { id: tabId } });
const content = (tabId = 1) => ({ id: RUNTIME, url: "https://site.test/d0", tab: { id: tabId } });
const pickIdOf = (tab: ReturnType<typeof fakeTab>) => tab.of("picker-start")[0]!.msg.pickId as string;

afterEach(() => { vi.useRealTimers(); });

it("starts in every frame it can reach, the sink on top only, and never in the sink's own frame", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5"), frame(7, "d7"), frame(9, "sink", `${SINK}x`)]);
  tab.blocked.add("d7");
  const picker = elementPicker(tab.api, tab.frames, {});
  void picker.pickElement(1, undefined, 60_000);
  await vi.waitFor(() => expect(tab.started()).toEqual(["d0", "d5"]));
  const starts = tab.of("picker-start");
  expect(starts.map(item => item.msg.top)).toEqual([true, false]);
  expect(new Set(starts.map(item => item.msg.pickId)).size).toBe(1);
  expect(starts[0]!.msg.timeoutMs).toBe(60_000);
  expect(tab.frames.inject.mock.calls.map(call => call[1].documentId)).not.toContain("sink");
  picker.cancelPick();
});

it("asks each point down the frames: the frame that owns the element outlines it, the old outline clears, and a press picks there", async () => {
  // Frames 5 and 6 are the top's first and second frames; frame 8 is inside frame 5.
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5"), frame(6, "d6"), frame(8, "d8", undefined, 5)]);
  const picker = elementPicker(tab.api, tab.frames, {});
  const result = picker.pickElement(1);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(4));
  const pickId = pickIdOf(tab);
  // The top frame says the point is in its second frame; of its child frames, frame 6 is the one in that place.
  const place: Record<string, number> = { d5: 0, d6: 1, d8: 0 };
  tab.answer((documentId, msg) => {
    if (msg.index !== undefined && place[documentId] !== msg.index) return { elsewhere: true };
    if (documentId === "d0") return msg.fx < 0.5 ? { hovered: true } : { child: 1, x: 12, y: 34 };
    return msg.action === "pick" ? { picked: element } : { hovered: true };
  });
  expect(await picker.pickerMessage({ kind: "picker-input", pickId, type: "move", fx: 0.2, fy: 0.5 }, sink(pickId), RUNTIME)).toBe(true);
  await picker.pickerMessage({ kind: "picker-input", pickId, type: "move", fx: 0.8, fy: 0.5 }, sink(pickId), RUNTIME);
  const asked = tab.of("picker-at");
  expect(asked.filter(item => item.documentId === "d6").at(-1)).toMatchObject({ msg: { action: "hover", x: 12, y: 34, index: 1 } });
  // Only the top's own child frames are asked; a grandchild never is.
  expect(asked.some(item => item.documentId === "d8")).toBe(false);
  expect(asked.some(item => item.documentId === "d0" && item.msg.action === "clear")).toBe(true);
  await picker.pickerMessage({ kind: "picker-input", pickId, type: "press", fx: 0.8, fy: 0.5 }, sink(pickId), RUNTIME);
  expect(await result).toEqual({ status: "picked", element, frameId: 6 });
  expect(tab.stopped()).toEqual(expect.arrayContaining(["d0", "d5", "d6", "d8"]));
});

it("a child frame it could not enter, or one that went away, is picked as its frame element in the parent", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5"), frame(7, "d7")]);
  tab.blocked.add("d7");
  const picker = elementPicker(tab.api, tab.frames, {});
  const result = picker.pickElement(1);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(2));
  const pickId = pickIdOf(tab);
  const place: Record<string, number> = { d5: 0, d7: 1 };
  tab.answer((documentId, msg) => {
    if (msg.index !== undefined && place[documentId] !== msg.index) return { elsewhere: true };
    return documentId === "d0" ? (msg.descend === false ? { picked: { ...element, tag: "iframe" } } : { child: msg.fx < 0.5 ? 1 : 0, x: 1, y: 1 }) : { picked: element };
  });
  tab.gone.add("d5");
  await picker.pickerMessage({ kind: "picker-input", pickId, type: "press", fx: 0.8, fy: 0.5 }, sink(pickId), RUNTIME);
  expect(await result).toEqual({ status: "picked", element: { ...element, tag: "iframe" }, frameId: 0 });
  // The unenterable frame 7 was never sent a press.
  expect(tab.of("picker-at").some(item => item.documentId === "d7")).toBe(false);
});

it("only the sink page of this pick, in this tab, is heard; Esc there or in a frame cancels", async () => {
  const tab = fakeTab([frame(0, "d0")]);
  const picker = elementPicker(tab.api, tab.frames, {});
  const result = picker.pickElement(1);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(1));
  const pickId = pickIdOf(tab);
  tab.answer(() => ({ picked: element }));
  const press = { kind: "picker-input", pickId, type: "press", fx: 0.5, fy: 0.5 };
  expect(await picker.pickerMessage({ ...press, pickId: "guess" }, sink("guess"), RUNTIME)).toBe(false);
  expect(await picker.pickerMessage(press, sink(pickId, 2), RUNTIME)).toBe(false);
  expect(await picker.pickerMessage(press, content(), RUNTIME)).toBe(false);
  expect(await picker.pickerMessage(press, { ...sink(pickId), id: "other" }, RUNTIME)).toBe(false);
  expect(await picker.pickerMessage({ kind: "picker-cancel", pickId }, sink(pickId), RUNTIME)).toBe(false);
  expect(tab.of("picker-at")).toHaveLength(0);
  expect(await picker.pickerMessage({ kind: "picker-cancel", pickId }, content(), RUNTIME)).toBe(true);
  expect(await result).toEqual({ status: "cancelled" });
  const again = picker.pickElement(1);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(2));
  const second = tab.of("picker-start")[1]!.msg.pickId;
  await picker.pickerMessage({ kind: "picker-input", pickId: second, type: "cancel" }, sink(second), RUNTIME);
  expect(await again).toEqual({ status: "cancelled" });
});

it("ends when the person switches to another tab of that window, the tab closes or its top document commits a navigation", async () => {
  const tab = fakeTab([frame(0, "d0")]);
  const { hub, listeners } = events();
  const picker = elementPicker(tab.api, tab.frames, hub);
  const switched = picker.pickElement(1, undefined, undefined, 10);
  await vi.waitFor(() => expect(tab.started()).toHaveLength(1));
  for (const fn of listeners.activated) fn({ tabId: 3, windowId: 11 });
  for (const fn of listeners.activated) fn({ tabId: 1, windowId: 10 });
  for (const fn of listeners.committed) fn({ tabId: 1, frameId: 4 });
  for (const fn of listeners.activated) fn({ tabId: 2, windowId: 10 });
  expect(await switched).toEqual({ status: "switched" });
  expect(listeners.activated.size).toBe(0);
  const closed = picker.pickElement(1, undefined, undefined, 10);
  for (const fn of listeners.removed) fn(1);
  expect(await closed).toEqual({ status: "closed" });
  const navigated = picker.pickElement(1, undefined, undefined, 10);
  for (const fn of listeners.committed) fn({ tabId: 1, frameId: 0 });
  expect(await navigated).toEqual({ status: "navigated" });
});

it("never starts while the agent's input is being delivered in that tab, and the agent's input ends a running pick before it is sent", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5")]);
  const picker = elementPicker(tab.api, tab.frames, {});
  const done = await picker.beginAgentInput(1);
  expect(await picker.pickElement(1)).toEqual({ status: "busy" });
  done();
  // A frame where the agent's input is running says so too.
  tab.busy.add("d0");
  expect(await picker.pickElement(1)).toEqual({ status: "busy" });
  tab.busy.clear();
  const running = picker.pickElement(1);
  const picks = () => new Set(tab.of("picker-start").map(item => item.msg.pickId)).size;
  await vi.waitFor(() => expect(picks()).toBe(2));
  const stopsBefore = tab.stopped().length;
  const finished = await picker.beginAgentInput(1);
  expect(await running).toEqual({ status: "interrupted" });
  expect(tab.stopped().length).toBeGreaterThan(stopsBefore);
  finished();
  // Its own frames can say the agent's input started there.
  const next = picker.pickElement(1);
  await vi.waitFor(() => expect(picks()).toBe(3));
  const pickId = tab.of("picker-start").at(-1)!.msg.pickId;
  await picker.pickerMessage({ kind: "picker-interrupt", pickId }, content(), RUNTIME);
  expect(await next).toEqual({ status: "interrupted" });
});

it("the panel's abort, a newer pick and cancelPick each end a pick as cancelled", async () => {
  const tab = fakeTab([frame(0, "d0")]);
  const picker = elementPicker(tab.api, tab.frames, {});
  const aborted = new AbortController();
  const first = picker.pickElement(1, aborted.signal);
  aborted.abort();
  expect(await first).toEqual({ status: "cancelled" });
  const older = picker.pickElement(1), newer = picker.pickElement(1);
  expect(await older).toEqual({ status: "cancelled" });
  picker.cancelPick();
  expect(await newer).toEqual({ status: "cancelled" });
});

it("ends on its time limit, when the top document changes, and when the tab closes", async () => {
  vi.useFakeTimers();
  const tab = fakeTab([frame(0, "d0")]);
  const picker = elementPicker(tab.api, tab.frames, {});
  const timed = picker.pickElement(1, undefined, 5_000);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await timed).toEqual({ status: "timeout" });
  const navigated = picker.pickElement(1);
  await vi.advanceTimersByTimeAsync(10);
  tab.setFrames([frame(0, "d0b")]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await navigated).toEqual({ status: "navigated" });
  const closed = picker.pickElement(1);
  tab.close();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await closed).toEqual({ status: "closed" });
});

it("a top document that cannot take the picker ends the pick as unavailable", async () => {
  const tab = fakeTab([frame(0, "d0"), frame(5, "d5")]);
  tab.blocked.add("d0");
  expect(await elementPicker(tab.api, tab.frames, {}).pickElement(1)).toEqual({ status: "unavailable" });
});

describe("servePicker", () => {
  function setup(tab: chrome.tabs.Tab | undefined, outcome: Promise<any> = Promise.resolve({ status: "picked", element, frameId: 0 })) {
    let connect!: (port: any) => void, onMessage!: (message: any, sender: any, sendResponse: (response?: unknown) => void) => boolean | void;
    const runtime = { id: RUNTIME, onConnect: { addListener: (fn: (port: any) => void) => { connect = fn; } }, onMessage: { addListener: (fn: typeof onMessage) => { onMessage = fn; } } };
    const activeTab = vi.fn(async (_windowId: number | undefined) => tab), pick = vi.fn((_tabId: number, _windowId: number | undefined, _signal: AbortSignal) => outcome);
    const message = vi.fn(async () => true);
    servePicker(runtime as any, { activeTab, pick, message });
    const open = (name: string, url: string) => {
      let send!: (msg: unknown) => void, disconnected!: () => void;
      const port = {
        name, sender: { id: RUNTIME, url }, postMessage: vi.fn(), disconnect: vi.fn(),
        onMessage: { addListener: (fn: typeof send) => { send = fn; } },
        onDisconnect: { addListener: (fn: typeof disconnected) => { disconnected = fn; } },
      };
      connect(port);
      return { port, send: (msg: unknown) => send?.(msg), drop: () => disconnected?.() };
    };
    return { open, activeTab, pick, message, onMessage: (...args: Parameters<typeof onMessage>) => onMessage(...args) };
  }
  const panelUrl = `chrome-extension://${RUNTIME}/src/sidepanel/index.html`;

  it("serves only this extension's pages (not the sink) and the picker port", async () => {
    const { open, pick } = setup({ id: 4, url: "https://site.test/" } as chrome.tabs.Tab);
    const page = open("element-picker", "https://site.test/");
    expect(page.port.disconnect).toHaveBeenCalled();
    page.send({ kind: "start" });
    const fromSink = open("element-picker", `${SINK}x`);
    expect(fromSink.port.disconnect).toHaveBeenCalled();
    const other = open("something-else", panelUrl);
    other.send({ kind: "start" });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(pick).not.toHaveBeenCalled();
  });

  it("picks in the active tab of the panel's window and answers once with the tab", async () => {
    const { open, activeTab, pick } = setup({ id: 4, windowId: 10, url: "https://site.test/", title: "사이트" } as chrome.tabs.Tab);
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start", windowId: 10, tabId: 99, operationId: "op-1" });
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(panel.port.postMessage).toHaveBeenCalledTimes(1));
    expect(activeTab).toHaveBeenCalledWith(10);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick.mock.calls[0]!.slice(0, 2)).toEqual([4, 10]);
    expect(panel.port.postMessage).toHaveBeenCalledWith({ ok: true, result: { status: "picked", element, frameId: 0, tabId: 4, tabTitle: "사이트", tabUrl: "https://site.test/" } });
  });

  it("refuses a page that is not ordinary HTTP(S)", async () => {
    const { open, pick } = setup({ id: 4, url: "chrome://settings/" } as chrome.tabs.Tab);
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(panel.port.postMessage).toHaveBeenCalledWith({ ok: false, error: { message: "일반 HTTP(S) 페이지에서만 요소를 선택할 수 있습니다. 고를 페이지의 탭을 연 채로 다시 시도하세요." } }));
    expect(pick).not.toHaveBeenCalled();
  });

  it("passes the picker's messages on, and nothing else", async () => {
    const { onMessage, message } = setup(undefined);
    const answered = vi.fn();
    expect(onMessage({ kind: "picker-input", pickId: "p" }, sink("p"), answered)).toBe(true);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith({ ok: true }));
    expect(onMessage({ kind: "trusted-input" }, content(), vi.fn())).toBeUndefined();
    expect(message).toHaveBeenCalledTimes(1);
  });

  it("a panel that disconnects (closed, or cancelled) aborts the pick and gets no reply", async () => {
    let finish!: (value: unknown) => void;
    const { open, pick } = setup({ id: 4, url: "https://site.test/" } as chrome.tabs.Tab, new Promise(resolve => { finish = resolve; }));
    const panel = open("element-picker", panelUrl);
    panel.send({ kind: "start" });
    await vi.waitFor(() => expect(pick).toHaveBeenCalled());
    const signal = pick.mock.calls[0]![2];
    expect(signal.aborted).toBe(false);
    panel.drop();
    expect(signal.aborted).toBe(true);
    finish({ status: "cancelled" });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(panel.port.postMessage).not.toHaveBeenCalled();
  });
});
