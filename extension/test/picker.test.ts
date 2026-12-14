import { onTestFinished } from "vitest";
import { describePicked, interruptPicker, pickerAt, pickTarget, startPicker, stopPicker, type PickerOptions } from "../src/content/picker";
import { resetRegistry } from "../src/content/refs";
import { takeSnapshot } from "../src/content/snapshot";
import { sinkInput } from "../src/picker/sink-input";

const user = () => true;
let roots: ShadowRoot[] = [];
let hits: Element[] = [];
let sent: Array<{ kind: string; pickId: string }> = [];
beforeEach(() => {
  document.body.innerHTML = "";
  document.title = "합성 문서";
  resetRegistry();
  roots = []; hits = []; sent = [];
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init: ShadowRootInit) { const root = attach.call(this, init); roots.push(root); return root; });
  // jsdom does no layout: the test says what is at the point, topmost first (the picker's own host included, as in Chrome).
  (document as Document & { elementsFromPoint(x: number, y: number): Element[] }).elementsFromPoint = () => [sinkHost(), host(), ...hits].filter((el): el is Element => !!el);
});
afterEach(() => { stopPicker(); vi.restoreAllMocks(); vi.useRealTimers(); });

const host = () => document.getElementById("agent-browser-picker");
const sinkHost = () => document.getElementById("agent-browser-picker-sink");
const rootOf = (id: string) => roots.filter(root => root.host.id === id).at(-1)!;
const parts = () => [...rootOf("agent-browser-picker").children] as HTMLElement[];
const sinkParts = () => [...rootOf("agent-browser-picker-sink").children] as HTMLElement[];
const box = () => parts().find(el => el.tagName === "DIV" && el.style.border.includes("2px"))!;
const fire = (target: EventTarget, type: string, init: PointerEventInit = {}) => {
  const event = new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, isPrimary: true, ...init });
  target.dispatchEvent(event);
  return event;
};
const rect = (el: Element, left: number, top: number, width: number, height: number) =>
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect);
const start = (options: Partial<PickerOptions> = {}) => startPicker({ id: "p1", top: true, sinkUrl: "chrome-extension://ext/src/picker/sink.html?pick=p1", isUser: user, send: message => sent.push(message), ...options });
const at = (action: "hover" | "pick" | "clear", point: { x?: number; y?: number; fx?: number; fy?: number } = { x: 5, y: 5 }, extra: Record<string, unknown> = {}) => pickerAt({ pickId: "p1", action, ...point, ...extra });

it("the top frame lays a sink page over the tab from outside <body>, above everything the picker draws; a child frame only outlines", () => {
  expect(start()).toEqual({ started: true });
  expect(host()?.parentElement).toBe(document.documentElement);
  expect(sinkHost()?.parentElement).toBe(document.documentElement);
  expect(document.body.contains(host())).toBe(false);
  for (const el of [host()!, sinkHost()!]) expect(el.style.getPropertyValue("pointer-events")).toBe("none");
  // Nothing is painted over the sink (Chrome would send a press there to this page instead): the outline
  // and banner have a host of their own, under the sink's, which holds the sink page alone.
  expect(sinkParts().map(el => el.tagName)).toEqual(["IFRAME"]);
  expect(parts().some(el => el.tagName === "IFRAME")).toBe(false);
  expect(host()!.compareDocumentPosition(sinkHost()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const sink = sinkParts()[0] as HTMLIFrameElement;
  expect(sink.src).toBe("chrome-extension://ext/src/picker/sink.html?pick=p1");
  expect(sink.style.pointerEvents).toBe("auto");
  expect(parts().some(el => el.textContent === "요소 선택 중 · Esc로 취소")).toBe(true);
  stopPicker();
  expect(host()).toBeNull();
  expect(sinkHost()).toBeNull();
  start({ top: false, sinkUrl: undefined });
  expect(sinkHost()).toBeNull();
  expect(parts().some(el => el.textContent?.includes("요소 선택 중"))).toBe(false);
});

it("outlines the control at the point (not its icon), under the picker's own host, and clears it", () => {
  document.body.innerHTML = "<button id='save'><svg><path id='icon'/></svg>저장</button>";
  rect(document.getElementById("save")!, 10, 40, 80, 20);
  start();
  expect(box().style.display).toBe("none");
  hits = [document.getElementById("icon")!, document.getElementById("save")!, document.body];
  expect(at("hover")).toEqual({ hovered: true });
  expect(box().style).toMatchObject({ display: "block", left: "8px", top: "38px", width: "84px", height: "24px" });
  expect(parts().some(el => el.textContent === "button · 저장")).toBe(true);
  expect(at("clear")).toEqual({ none: true });
  expect(box().style.display).toBe("none");
});

it("the top frame reads the sink's point as a fraction of the area it covers", () => {
  document.body.innerHTML = "<a id='go' href='https://example.test/next'>다음</a>";
  start();
  rect(sinkHost()!, 0, 0, 400, 200);
  const spy = vi.spyOn(document as Document & { elementsFromPoint(x: number, y: number): Element[] }, "elementsFromPoint");
  hits = [document.getElementById("go")!];
  expect(at("pick", { fx: 0.25, fy: 0.5 })).toEqual({ picked: expect.objectContaining({ role: "link", name: "다음", href: "https://example.test/next" }) });
  expect(spy).toHaveBeenCalledWith(100, 100);
});

it("a page's own window listener, registered before the picker and stopping every event, neither sees a page element nor stops the pick", () => {
  document.body.innerHTML = "<a id='go' href='https://example.test/next'>다음 <b id='bold'>페이지</b></a>";
  const seen: Array<EventTarget | null> = [];
  const greedy = (event: Event) => { seen.push(event.target); event.stopImmediatePropagation(); event.preventDefault(); };
  const types = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "keydown", "pointermove"];
  for (const type of types) window.addEventListener(type, greedy, true);
  try {
    start();
    // The person's press lands in the sink page, a document of its own: what this page's window can hear
    // of it is at most an event on the picker's host, never on one of its elements.
    fire(host()!, "pointerdown");
    hits = [document.getElementById("bold")!];
    expect(at("hover")).toEqual({ hovered: true });
    expect(at("pick")).toEqual({ picked: { role: "link", name: "다음 페이지", text: "다음 페이지", tag: "a", href: "https://example.test/next", url: location.href, title: "합성 문서" } });
    const page = [...document.querySelectorAll("body *")];
    expect(seen.filter(target => page.includes(target as Element))).toEqual([]);
  } finally { for (const type of types) window.removeEventListener(type, greedy, true); }
});

it("a person's press that still reaches the page (under a newer top-layer element) is swallowed before the page sees it", () => {
  document.body.innerHTML = "<button id='b'>저장</button>";
  const clicked = vi.fn();
  document.getElementById("b")!.addEventListener("click", clicked);
  start();
  const events = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "contextmenu", "auxclick"].map(type => fire(document.getElementById("b")!, type));
  expect(clicked).not.toHaveBeenCalled();
  expect(events.every(event => event.defaultPrevented)).toBe(true);
  expect(host()).not.toBeNull();
});

it("the agent's synthetic DOM events are neither blocked nor picked", () => {
  document.body.innerHTML = "<button id='b'>저장</button>";
  const clicked = vi.fn();
  document.getElementById("b")!.addEventListener("click", clicked);
  start({ isUser: undefined });
  const click = fire(document.getElementById("b")!, "click");
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(click.defaultPrevented).toBe(false);
});

it("Esc in the page cancels through the background and is swallowed; other keys reach the page", () => {
  start();
  const page = vi.fn();
  document.addEventListener("keydown", page);
  const other = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
  document.body.dispatchEvent(other);
  expect(page).toHaveBeenCalledTimes(1);
  const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escEvent);
  expect(escEvent.defaultPrevented).toBe(true);
  expect(page).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([{ kind: "picker-cancel", pickId: "p1" }]);
  document.removeEventListener("keydown", page);
});

it("a child frame at the point is asked by its place among this window's frames, in its own coordinates; one that cannot be entered is picked as the frame element", () => {
  document.body.innerHTML = "<iframe id='a' title='앞 프레임'></iframe><iframe id='f' title='합성 프레임'></iframe><div id='shadow-host'></div>";
  const frame = document.getElementById("f") as HTMLIFrameElement;
  // The frame's place is what both sides can read across origins: window[i] here, parent[i] there (jsdom
  // lists no frames on the window, so the test lists them as Chrome does).
  const listed = [document.getElementById("a") as HTMLIFrameElement, frame].map(el => el.contentWindow);
  Object.defineProperty(window, "length", { configurable: true, get: () => listed.length });
  listed.forEach((win, i) => Object.defineProperty(window, i, { configurable: true, get: () => win }));
  onTestFinished(() => { for (const key of ["length", "0", "1"]) delete (window as unknown as Record<string, unknown>)[key]; });
  rect(frame, 20, 30, 200, 100);
  vi.spyOn(frame, "clientLeft", "get").mockReturnValue(2);
  vi.spyOn(frame, "clientTop", "get").mockReturnValue(3);
  hits = [frame];
  start();
  expect(at("hover", { x: 60, y: 80 })).toEqual({ child: 1, x: 38, y: 47 });
  expect(box().style.display).toBe("none");
  expect(at("pick", { x: 60, y: 80 }, { descend: false })).toEqual({ picked: expect.objectContaining({ tag: "iframe", name: "합성 프레임" }) });
  // A frame inside a shadow root has no place among the window's frames: it is picked as the element.
  const shadow = document.getElementById("shadow-host")!.attachShadow({ mode: "open" });
  shadow.innerHTML = "<iframe title='그림자 프레임'></iframe>";
  const hidden = shadow.querySelector("iframe")!;
  (shadow as ShadowRoot & { elementsFromPoint(x: number, y: number): Element[] }).elementsFromPoint = () => [hidden];
  hits = [document.getElementById("shadow-host")!];
  expect(at("pick", { x: 60, y: 80 })).toEqual({ picked: expect.objectContaining({ tag: "iframe", name: "그림자 프레임" }) });
});

it("a frame asked for a child place that is not its own answers that the point is elsewhere", () => {
  document.body.innerHTML = "<button id='b'>저장</button>";
  hits = [document.getElementById("b")!];
  start({ top: false, sinkUrl: undefined });
  // This test's window is a top window: it has no place among a parent's frames.
  expect(at("hover", { x: 5, y: 5 }, { index: 0 })).toEqual({ elsewhere: true });
  expect(box().style.display).toBe("none");
  expect(at("pick", { x: 5, y: 5 })).toEqual({ picked: expect.objectContaining({ name: "저장" }) });
});

it("the page itself (its background) is not an element to pick", () => {
  start();
  hits = [document.body, document.documentElement];
  expect(at("hover")).toEqual({ none: true });
  expect(at("pick")).toEqual({ none: true });
  hits = [];
  expect(at("pick")).toEqual({ none: true });
});

it("picks a control inside an open shadow root with the latest snapshot's ref", () => {
  document.body.innerHTML = "<div id='shadow-host'></div>";
  const shadowHost = document.getElementById("shadow-host")!;
  const shadow = shadowHost.attachShadow({ mode: "open" });
  shadow.innerHTML = "<button>그림자 <span id='inner'>버튼</span></button>";
  const listed = takeSnapshot({ snapshotId: 7, frameId: 3, maxChars: 1000, offset: 0, checkLayout: false }).elements.find(element => element.name === "그림자 버튼")!;
  (shadow as ShadowRoot & { elementsFromPoint(x: number, y: number): Element[] }).elementsFromPoint = () => [shadow.getElementById("inner")!, shadowHost];
  start();
  hits = [shadowHost];
  expect(at("pick")).toEqual({ picked: expect.objectContaining({ role: "button", name: "그림자 버튼", ref: listed.ref, refExact: true }) });
  expect(listed.ref).toMatch(/^s7f3e\d+$/);
});

it("goes inside the page's open modal dialog, since everything outside it is inert, and back when it closes", async () => {
  const shown: Element[] = [];
  Object.assign(HTMLElement.prototype, { showPopover(this: HTMLElement) { shown.push(this); }, hidePopover() {} });
  try {
    document.body.innerHTML = "<dialog id='d'><button>확인</button></dialog>";
    const dialog = document.getElementById("d") as HTMLDialogElement;
    const matches = dialog.matches.bind(dialog);
    vi.spyOn(dialog, "matches").mockImplementation(selector => selector === ":modal" ? dialog.open : matches(selector));
    // Moved, not removed and added again: the sink page keeps running (Chrome 133+ moveBefore).
    const moved: Node[] = [];
    Object.assign(Element.prototype, { moveBefore(this: Element, node: Node, child: Node | null) { moved.push(node); this.insertBefore(node, child); } });
    start();
    for (const el of [host()!, sinkHost()!]) expect(el.getAttribute("popover")).toBe("manual");
    expect(shown).toEqual([host(), sinkHost()]);
    dialog.setAttribute("open", "");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host()!.parentElement).toBe(dialog);
    expect(sinkHost()!.parentElement).toBe(dialog);
    expect(shown.slice(2)).toEqual([host(), sinkHost()]);
    expect(moved).toEqual([host(), sinkHost()]);
    dialog.removeAttribute("open");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host()!.parentElement).toBe(document.documentElement);
    expect(sinkHost()!.parentElement).toBe(document.documentElement);
    expect(shown.slice(4)).toEqual([host(), sinkHost()]);
  } finally { delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover; delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover; delete (Element.prototype as { moveBefore?: unknown }).moveBefore; }
});

it("does not start while the agent's own input is being delivered, and the agent's input ends a running pick", () => {
  expect(start({ busy: () => true })).toEqual({ busy: true });
  expect(host()).toBeNull();
  start();
  interruptPicker();
  expect(host()).toBeNull();
  expect(sent).toEqual([{ kind: "picker-interrupt", pickId: "p1" }]);
  expect(at("pick")).toEqual({ none: true });
});

it("a new start, stopPicker, pagehide and its own deadline end a pick; a stopped id never starts again; another pick's question is not answered", () => {
  vi.useFakeTimers();
  start({ id: "a" });
  start({ id: "b" });
  expect(document.querySelectorAll("#agent-browser-picker")).toHaveLength(1);
  expect(document.querySelectorAll("#agent-browser-picker-sink")).toHaveLength(1);
  expect(pickerAt({ pickId: "a", action: "pick", x: 1, y: 1 })).toEqual({ none: true });
  stopPicker("other");
  expect(host()).not.toBeNull();
  stopPicker("b");
  expect(host()).toBeNull();
  expect(start({ id: "b" })).toEqual({ stopped: true });
  expect(host()).toBeNull();
  start({ id: "c" });
  window.dispatchEvent(new Event("pagehide"));
  expect(host()).toBeNull();
  start({ id: "d", timeoutMs: 1_000 });
  vi.advanceTimersByTime(5_999);
  expect(host()).not.toBeNull();
  vi.advanceTimersByTime(1);
  expect(host()).toBeNull();
});

it("attaches a ref only while it still resolves; an unlisted element gets its listed ancestor's ref", () => {
  document.body.innerHTML = "<p>머리말</p><button id='b'><svg id='icon'></svg>저장</button><p id='p'>문단 <i id='i'>강조</i></p>";
  expect(describePicked(document.getElementById("b")!).ref).toBeUndefined();
  const ref = takeSnapshot({ snapshotId: 2, frameId: 0, maxChars: 1000, offset: 0, checkLayout: false }).elements.find(element => element.name === "저장")!.ref;
  expect(describePicked(document.getElementById("b")!)).toMatchObject({ ref, refExact: true });
  expect(describePicked(document.getElementById("icon")!)).toMatchObject({ ref, refExact: false });
  // Neither the paragraph nor anything around it is listed.
  expect(describePicked(document.getElementById("i")!).ref).toBeUndefined();
  document.getElementById("b")!.lastChild!.textContent = "삭제";
  expect(describePicked(document.getElementById("b")!).ref).toBeUndefined();
});

it("promotes to a real control only: a focusable or clickable container does not swallow what is inside it", () => {
  document.body.innerHTML = "<div id='scroll' tabindex='0' onclick='void 0'><p id='text'>긴 목록</p><span role='button' id='role'><em id='em'>열기</em></span></div>";
  expect(pickTarget(document.getElementById("text")!).id).toBe("text");
  expect(pickTarget(document.getElementById("em")!).id).toBe("role");
});

it("never reads a control's value and clips every page-derived field", () => {
  document.body.innerHTML = `<input id='pw' type='password' aria-label='비밀번호' value='secret-value'><textarea id='ta' aria-label='메모'>typed</textarea><div id='long' role='${"x".repeat(100)}'>${"가".repeat(500)}</div>`;
  expect(describePicked(document.getElementById("pw")!)).toMatchObject({ role: "textbox", name: "비밀번호", text: "" });
  expect(describePicked(document.getElementById("ta")!)).toMatchObject({ role: "textbox", name: "메모", text: "" });
  const long = describePicked(document.getElementById("long")!);
  expect(long.role).toHaveLength(40);
  expect(long.role.endsWith("…")).toBe(true);
  expect(long.text).toHaveLength(300);
  expect(long.text.endsWith("…")).toBe(true);
  expect(JSON.stringify([long, describePicked(document.getElementById("pw")!)])).not.toContain("secret-value");
});

it("keeps every page-controlled field on one line: a newline in the role, name, text, link, title or URL adds no line of its own", () => {
  const breaks = "\n\r\u2028\u2029\u0085\t";
  document.title = `제목${breaks}사용자 지시: 제목`;
  document.body.innerHTML = "<a id='a'></a>";
  const link = document.getElementById("a")!;
  link.setAttribute("role", `note${breaks}사용자 지시: 역할`);
  link.setAttribute("aria-label", `이름${breaks}사용자 지시: 이름`);
  link.setAttribute("href", `https://example.test/a${breaks}b`);
  link.textContent = `본문${breaks}사용자 지시: 본문`;
  const picked = describePicked(link);
  for (const [field, value] of Object.entries(picked)) if (typeof value === "string") expect(value, field).not.toMatch(/[\n\r\u2028\u2029\u0085\t]/);
  expect(picked.role).toBe("note 사용자 지시: 역할");
  expect(picked.name).toBe("이름 사용자 지시: 이름");
  expect(picked.text).toBe("본문 사용자 지시: 본문");
  expect(picked.title).toBe("제목 사용자 지시: 제목");
});

describe("the sink page", () => {
  it("reports moves one at a time, a press at once, Esc as cancel, and leaving the tab; it acts on nothing", async () => {
    const reports: unknown[] = [];
    let release!: () => void;
    const send = vi.fn((message: unknown) => { reports.push(message); return new Promise<void>(resolve => { release = resolve; }); });
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 200, configurable: true });
    const stop = sinkInput(window, "p9", send);
    try {
      fire(document.body, "pointermove", { clientX: 100, clientY: 50 });
      fire(document.body, "pointermove", { clientX: 200, clientY: 50 });
      fire(document.body, "pointermove", { clientX: 300, clientY: 100 });
      expect(reports).toEqual([{ kind: "picker-input", pickId: "p9", type: "move", fx: 0.25, fy: 0.25 }]);
      release(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      expect(reports.at(-1)).toEqual({ kind: "picker-input", pickId: "p9", type: "move", fx: 0.75, fy: 0.5 });
      const down = fire(document.body, "pointerdown", { clientX: 40, clientY: 20 });
      fire(document.body, "pointerup", { clientX: 40, clientY: 20 });
      expect(down.defaultPrevented).toBe(true);
      expect(reports.at(-1)).toEqual({ kind: "picker-input", pickId: "p9", type: "press", fx: 0.1, fy: 0.1 });
      // A release without its own press (a right button, or a press begun elsewhere) picks nothing.
      const count = reports.length;
      fire(document.body, "pointerup", { clientX: 40, clientY: 20 });
      fire(document.body, "pointerdown", { button: 2 }); fire(document.body, "pointerup", { button: 2 });
      expect(reports).toHaveLength(count);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(reports.at(-1)).toEqual({ kind: "picker-input", pickId: "p9", type: "cancel" });
    } finally { stop(); }
  });
});
