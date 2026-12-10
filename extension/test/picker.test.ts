import { describePicked, pickTarget, startPicker, stopPicker } from "../src/content/picker";
import { resetRegistry } from "../src/content/refs";
import { takeSnapshot } from "../src/content/snapshot";
import type { PickReply } from "../src/protocol/picker";

const user = () => true;
let roots: ShadowRoot[] = [];
beforeEach(() => {
  document.body.innerHTML = "";
  document.title = "합성 문서";
  resetRegistry();
  roots = [];
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init: ShadowRootInit) { const root = attach.call(this, init); roots.push(root); return root; });
});
afterEach(() => { stopPicker(); vi.restoreAllMocks(); vi.useRealTimers(); });

const host = () => document.getElementById("agent-browser-picker");
const overlay = () => roots.find(root => root.host.id === "agent-browser-picker")!;
const fire = (target: EventTarget, type: string, init: PointerEventInit = {}) => {
  const event = new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, isPrimary: true, ...init });
  target.dispatchEvent(event);
  return event;
};
/** One press as Chrome delivers it: pointer, mouse and click events on the same target. */
const press = (target: EventTarget) => ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].map(type => fire(target, type));
const rect = (el: Element, left: number, top: number, width: number, height: number) =>
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect);
const pick = (options: Parameters<typeof startPicker>[0] = {}) => {
  const done = vi.fn<(reply: PickReply) => void>();
  startPicker({ isUser: user, ...options }, done);
  return done;
};

it("outlines the control under the pointer (not its icon) from outside <body>, and hides it when the pointer leaves", () => {
  document.body.innerHTML = "<button id='save'><svg><path id='icon'/></svg>저장</button>";
  rect(document.getElementById("save")!, 10, 40, 80, 20);
  pick({ banner: true });
  expect(host()?.parentElement).toBe(document.documentElement);
  expect(document.body.contains(host())).toBe(false);
  const [box, tag, banner] = [...overlay().children] as HTMLElement[];
  expect(box!.style.display).toBe("none");
  expect(banner!.textContent).toBe("요소 선택 중 · Esc로 취소");
  fire(document.getElementById("icon")!, "pointermove");
  expect(box!.style).toMatchObject({ display: "block", left: "8px", top: "38px", width: "84px", height: "24px" });
  expect(tag!.textContent).toBe("button · 저장");
  fire(document.getElementById("save")!, "pointerout", { relatedTarget: null });
  expect(box!.style.display).toBe("none");
});

it("a press picks the control and the page sees none of it; a link does not navigate", () => {
  document.body.innerHTML = "<a id='go' href='https://example.test/next'>다음 <b id='bold'>페이지</b></a>";
  // The page routes its own link (as a single-page app does), so jsdom never navigates.
  const seen = vi.fn((event: Event) => event.preventDefault());
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) document.getElementById("go")!.addEventListener(type, seen);
  const done = pick();
  const events = press(document.getElementById("bold")!);
  expect(done).toHaveBeenCalledWith({ picked: { role: "link", name: "다음 페이지", text: "다음 페이지", tag: "a", href: "https://example.test/next", url: location.href, title: "합성 문서" } });
  expect(seen).not.toHaveBeenCalled();
  expect(events.every(event => event.defaultPrevented)).toBe(true);
  expect(host()).toBeNull();
  // The press that picked ended with its click; the next one is the page's again.
  press(document.getElementById("bold")!);
  expect(seen).toHaveBeenCalledTimes(5);
});

it("a press on a disabled control still picks it, and the next press is the page's at once", () => {
  vi.useFakeTimers();
  document.body.innerHTML = "<button id='off' disabled>보내기</button><button id='on'>다른 버튼</button>";
  const clicked = vi.fn();
  document.getElementById("on")!.addEventListener("click", clicked);
  const done = pick();
  // Chrome sends a disabled control its pointer events but no click.
  fire(document.getElementById("off")!, "pointerdown");
  fire(document.getElementById("off")!, "pointerup");
  expect(done).toHaveBeenCalledWith({ picked: expect.objectContaining({ role: "button", name: "보내기" }) });
  const next = press(document.getElementById("on")!);
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(next.some(event => event.defaultPrevented)).toBe(false);
});

it("swallows a click that trails the picking press later (a touch tap's click), but not past a second", () => {
  vi.useFakeTimers();
  document.body.innerHTML = "<a id='go' href='https://example.test/next'>다음</a>";
  const clicked = vi.fn();
  document.getElementById("go")!.addEventListener("click", clicked);
  pick();
  fire(document.getElementById("go")!, "pointerdown", { pointerType: "touch" });
  fire(document.getElementById("go")!, "pointerup", { pointerType: "touch" });
  vi.advanceTimersByTime(300);
  const trailing = fire(document.getElementById("go")!, "click");
  expect(trailing.defaultPrevented).toBe(true);
  expect(clicked).not.toHaveBeenCalled();
  pick();
  fire(document.getElementById("go")!, "pointerdown");
  fire(document.getElementById("go")!, "pointerup");
  vi.advanceTimersByTime(1_000);
  fire(document.getElementById("go")!, "click");
  expect(clicked).toHaveBeenCalledTimes(1);
});

it("Esc cancels and swallows the key; other keys and later clicks reach the page", () => {
  document.body.innerHTML = "<button id='b'>확인</button>";
  const keys = vi.fn(), clicked = vi.fn();
  document.addEventListener("keydown", keys);
  document.getElementById("b")!.addEventListener("click", clicked);
  const done = pick({ banner: true });
  const other = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
  document.body.dispatchEvent(other);
  expect(other.defaultPrevented).toBe(false);
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(keys).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledWith({ cancelled: true });
  expect(host()).toBeNull();
  press(document.getElementById("b")!);
  expect(clicked).toHaveBeenCalledTimes(1);
  document.removeEventListener("keydown", keys);
});

it("picks a control inside an open shadow root with the latest snapshot's ref", () => {
  document.body.innerHTML = "<div id='shadow-host'></div>";
  const shadow = document.getElementById("shadow-host")!.attachShadow({ mode: "open" });
  shadow.innerHTML = "<button>그림자 <span id='inner'>버튼</span></button>";
  const listed = takeSnapshot({ snapshotId: 7, frameId: 3, maxChars: 1000, offset: 0, checkLayout: false }).elements.find(element => element.name === "그림자 버튼")!;
  const done = pick();
  press(shadow.getElementById("inner")!);
  expect(done).toHaveBeenCalledWith({ picked: expect.objectContaining({ role: "button", name: "그림자 버튼", ref: listed.ref, refExact: true }) });
  expect(listed.ref).toMatch(/^s7f3e\d+$/);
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

it("the page itself is not picked: its background or scrollbar neither outlines nor ends the pick", () => {
  document.body.innerHTML = "<button id='b'>위</button>";
  rect(document.getElementById("b")!, 0, 0, 10, 10);
  const done = pick();
  const box = overlay().children[0] as HTMLElement;
  fire(document.getElementById("b")!, "pointermove");
  fire(document.body, "pointermove");
  expect(box.style.display).toBe("none");
  press(document.documentElement);
  press(document.body);
  expect(done).not.toHaveBeenCalled();
  press(document.getElementById("b")!);
  expect(done).toHaveBeenCalledWith({ picked: expect.objectContaining({ name: "위" }) });
});

it("an iframe is left to its own document: hovering hides the outline and a press picks nothing", () => {
  document.body.innerHTML = "<button id='b'>위</button><iframe id='f'></iframe>";
  rect(document.getElementById("b")!, 0, 0, 10, 10);
  const done = pick();
  const box = overlay().children[0] as HTMLElement;
  fire(document.getElementById("b")!, "pointermove");
  expect(box.style.display).toBe("block");
  fire(document.getElementById("f")!, "pointermove");
  expect(box.style.display).toBe("none");
  press(document.getElementById("f")!);
  expect(done).not.toHaveBeenCalled();
  expect(host()).not.toBeNull();
});

it("a synthetic event (the agent's DOM input) is neither blocked nor picked", () => {
  document.body.innerHTML = "<button id='b'>저장</button>";
  const clicked = vi.fn();
  document.getElementById("b")!.addEventListener("click", clicked);
  const done = vi.fn();
  startPicker({}, done);
  const [, , , , click] = press(document.getElementById("b")!);
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(click!.defaultPrevented).toBe(false);
  expect(done).not.toHaveBeenCalled();
});

it("a new start, stopPicker, pagehide and its own deadline end a pick; a stopped id never starts again", () => {
  vi.useFakeTimers();
  const first = pick({ id: "a" }), second = pick({ id: "b" });
  expect(first).toHaveBeenCalledWith({ stopped: true });
  expect(document.querySelectorAll("#agent-browser-picker")).toHaveLength(1);
  stopPicker("other");
  expect(second).not.toHaveBeenCalled();
  stopPicker("b");
  expect(second).toHaveBeenCalledWith({ stopped: true });
  expect(host()).toBeNull();
  const late = pick({ id: "b" });
  expect(late).toHaveBeenCalledWith({ stopped: true });
  expect(host()).toBeNull();
  const hidden = pick({ id: "c" });
  window.dispatchEvent(new Event("pagehide"));
  expect(hidden).toHaveBeenCalledWith({ stopped: true });
  const forgotten = pick({ id: "d", timeoutMs: 1_000 });
  vi.advanceTimersByTime(5_999);
  expect(forgotten).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(forgotten).toHaveBeenCalledWith({ stopped: true });
  expect(host()).toBeNull();
});
