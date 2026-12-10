import { accessibleName, composedContains, composedParent, roleOf } from "./dom";
import { findRef, resolveRef } from "./refs";
import { clipText } from "./text";
import type { PickAtAction, PickAtReply, PickedElement, PickStartReply } from "../protocol/picker";

/** The person picks an element for the side panel.
 *
 * The top frame lays one transparent sink over the whole tab: an extension page in an iframe, in the top
 * layer. Every press, click, context menu and touch lands in that page, not in this one and not in any
 * child frame, so no page element receives it and no default action runs. A page script listening on its
 * whole window may still notice that focus moved; it never gets the press. The background asks each frame
 * what is at the pointer (picker-at): the frame that owns the element outlines it and describes it. A child
 * frame the picker cannot enter is picked as the iframe element itself. The capture-phase blockers below
 * are a second line for a press that still reaches a page (for a moment, under a page's newer top-layer
 * element). */

const HOST_ID = "agent-browser-picker";
const SINK_HOST_ID = "agent-browser-picker-sink";
/** Real controls only: a focusable scroll area or a clickable row must not swallow everything inside it. */
const CONTROL = "a[href],area[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=spinbutton],[role=slider],[role=treeitem]";
const BLOCKED = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu", "dragstart", "touchstart", "touchmove", "touchend"];
/** Past the background's own limit: a picker nobody stops (the extension restarted) ends by itself. */
const GRACE_MS = 5_000;

/** One line: page values must not start lines of their own in the attachment. */
const clean = (value: string | null | undefined) => (value ?? "").replace(/[\s\x85]+/g, " ").trim();
const clip = (value: string, max: number) => value.length <= max ? value : `${clipText(value, max - 1)}…`;
const isFrame = (el: Element) => el.tagName === "IFRAME" || el.tagName === "FRAME";

/** A child frame's place among this window's frames (window[i]). Its own document reads the same place as
 * parent[i], across origins too, so the background can tell which child frame a point is in. A frame
 * inside a shadow root has no place there: it is picked as the frame element. */
function childPlace(frame: Element): number {
  const win = (frame as HTMLIFrameElement).contentWindow;
  if (!win) return -1;
  try { for (let i = 0; i < window.length; i++) if (window[i] === win) return i; } catch { /* Gone meanwhile. */ }
  return -1;
}
/** This window's place among its parent's frames, or -1 for a top window. */
function ownPlace(): number {
  try {
    if (window.parent === window) return -1;
    for (let i = 0; i < window.parent.length; i++) if (window.parent[i] === window) return i;
  } catch { /* Detached. */ }
  return -1;
}

/** The element a press on `el` picks: an SVG part counts as its drawing, and anything inside a real
 * control as that control. */
export function pickTarget(el: Element): Element {
  const start = el instanceof SVGElement && !(el instanceof SVGSVGElement) ? el.ownerSVGElement ?? el : el;
  const doc = start.ownerDocument;
  for (let node: Element | null = start; node && node !== doc.body && node !== doc.documentElement; node = composedParent(node))
    if (node.matches(CONTROL)) return node;
  return start;
}

/** The latest snapshot's ref, only while it still resolves to this element or to one around it. */
function snapshotRef(el: Element): Pick<PickedElement, "ref" | "refExact"> {
  const ref = findRef(el);
  if (!ref) return {};
  try {
    const listed = resolveRef(ref);
    if (listed === el) return { ref, refExact: true };
    if (composedContains(listed, el)) return { ref, refExact: false };
  } catch { /* Changed since the snapshot: the agent finds it again by role, name and text. */ }
  return {};
}

export function describePicked(el: Element): PickedElement {
  const doc = el.ownerDocument;
  // What a person typed (or a password) is a value, not the element's text: never read it.
  const editable = el.matches("input,textarea,select") || (el as HTMLElement).isContentEditable === true;
  const text = editable ? "" : clip(clean((el as HTMLElement).innerText ?? el.textContent), 300);
  let link: Element | null = null;
  for (let node: Element | null = el; node && !link; node = composedParent(node)) if (node.matches("a[href],area[href]")) link = node;
  const href = link ? clip(clean((link as HTMLAnchorElement).href), 500) : "";
  // Every field is the page's to choose (a role attribute included), so each is one clean line.
  return {
    role: clip(clean(roleOf(el)), 40), name: clip(clean(accessibleName(el, true, 120)), 120), text, tag: clip(clean(el.tagName.toLowerCase()), 30),
    ...(href ? { href } : {}), ...snapshotRef(el),
    url: clip(clean(doc.location?.href ?? ""), 500), title: clip(clean(doc.title), 200),
  };
}

/** The element at a point of this document, through open shadow roots, under everything the picker drew. */
function hitAt(x: number, y: number, own: Element[]): Element | null {
  const list = (document.elementsFromPoint?.(x, y) ?? []).filter(el => !own.includes(el));
  let el: Element | null = list[0] ?? null;
  const seen = new Set<Element>();
  while (el?.shadowRoot && !seen.has(el)) {
    seen.add(el);
    const root: ShadowRoot = el.shadowRoot;
    const inner = root.elementsFromPoint(x, y).find(candidate => !own.includes(candidate) && candidate !== el && root.contains(candidate));
    if (!inner) break;
    el = inner;
  }
  return el;
}

/** Where a frame's own viewport starts, in this document's viewport. */
function contentOrigin(frame: Element) {
  const r = frame.getBoundingClientRect(), style = getComputedStyle(frame);
  return { left: r.left + frame.clientLeft + (parseFloat(style.paddingLeft) || 0), top: r.top + frame.clientTop + (parseFloat(style.paddingTop) || 0) };
}

/** The open modal dialog the page shows last: everything outside it is inert, so the sink goes inside it. */
function topModal(opened: HTMLDialogElement[]): HTMLDialogElement | undefined {
  const modal = (dialog: HTMLDialogElement) => { try { return dialog.open && dialog.isConnected && dialog.matches(":modal"); } catch { return false; } };
  for (let i = opened.length - 1; i >= 0; i--) if (modal(opened[i]!)) return opened[i];
  let last: HTMLDialogElement | undefined;
  const walk = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll("*")) {
      if (el instanceof HTMLDialogElement && modal(el)) last = el;
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return last;
}

export type PickerOptions = {
  id: string;
  /** The top frame lays the sink and shows the banner; a child frame only outlines. */
  top: boolean;
  timeoutMs?: number;
  /** The sink page's URL (with this pick's id). */
  sinkUrl?: string;
  /** Whether the agent's own input is being delivered in this frame: no pick starts then. */
  busy?: () => boolean;
  /** A person's input, as opposed to the agent's DOM events. */
  isUser?: (event: Event) => boolean;
  /** To the background: Esc in this page, or the agent's input starting here. */
  send?: (message: { kind: "picker-cancel" | "picker-interrupt"; pickId: string }) => void;
};

type Session = { id: string; at(message: { action: PickAtAction; x?: number; y?: number; fx?: number; fy?: number; descend?: boolean }): PickAtReply; end(): void; interrupt(): void };
let active: Session | undefined;
let lastStopped: string | undefined;

const defaultSend: NonNullable<PickerOptions["send"]> = message => { try { void chrome.runtime.sendMessage(message).catch(() => {}); } catch { /* The extension went away. */ } };

export function stopPicker(id?: string) {
  if (id !== undefined) lastStopped = id;
  if (active && (id === undefined || active.id === id)) active.end();
}

/** The agent's input starts in this frame: the pick ends here and the background ends it everywhere. */
export function interruptPicker() { active?.interrupt(); }

/** The background's question for this frame's pick. */
export function pickerAt(message: { pickId?: unknown; action?: unknown; x?: unknown; y?: unknown; fx?: unknown; fy?: unknown; descend?: unknown; index?: unknown }): PickAtReply {
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
  // The background asks every child frame of a parent; only the one in the place the parent saw answers.
  const index = number(message.index);
  if (index !== undefined && index !== ownPlace()) return { elsewhere: true };
  if (!active || String(message.pickId) !== active.id) return { none: true };
  const action = message.action === "pick" || message.action === "clear" ? message.action : "hover";
  return active.at({ action, x: number(message.x), y: number(message.y), fx: number(message.fx), fy: number(message.fy), descend: message.descend !== false });
}

export function startPicker(options: PickerOptions): PickStartReply | { stopped: true } {
  // A stop can overtake its own start; that pick is over before it began.
  if (options.id === lastStopped) return { stopped: true };
  if (options.busy?.()) return { busy: true };
  active?.end();
  const isUser = options.isUser ?? ((event: Event) => event.isTrusted);
  const send = options.send ?? defaultSend;
  const doc = document;
  // Fixed hosts outside <body>. Everything that moves is inside their closed roots, so neither the page
  // nor a running command's change watch sees the outline move. The sink page has a host of its own, shown
  // last, so nothing the picker draws is ever over it.
  const makeHost = (id: string) => {
    const el = doc.createElement("div");
    el.id = id; el.setAttribute("aria-hidden", "true");
    const style: [string, string][] = [["all", "initial"], ["position", "fixed"], ["inset", "0"], ["width", "auto"], ["height", "auto"], ["margin", "0"], ["padding", "0"], ["border", "0"], ["background", "transparent"], ["overflow", "visible"], ["max-width", "none"], ["max-height", "none"], ["pointer-events", "none"], ["z-index", "2147483647"], ["display", "block"], ["color-scheme", "normal"]];
    for (const [name, value] of style) el.style.setProperty(name, value, "important");
    return { el, root: el.attachShadow({ mode: "closed" }) };
  };
  const { el: host, root } = makeHost(HOST_ID);
  const hosts: HTMLElement[] = [host];
  if (options.top && options.sinkUrl) {
    const sinkHost = makeHost(SINK_HOST_ID);
    const sink = doc.createElement("iframe");
    sink.src = options.sinkUrl;
    sink.setAttribute("aria-hidden", "true"); sink.tabIndex = -1;
    sink.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;margin:0;padding:0;background:transparent;color-scheme:normal;pointer-events:auto;display:block";
    sinkHost.root.append(sink);
    hosts.push(sinkHost.el);
  }
  // The area the sink covers: the top frame's points come as fractions of it.
  const area = hosts[hosts.length - 1]!;
  const box = doc.createElement("div"), tag = doc.createElement("div");
  box.style.cssText = "position:fixed;display:none;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,.12);border-radius:3px;pointer-events:none";
  tag.style.cssText = "position:fixed;display:none;max-width:min(320px,90vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px/18px system-ui,sans-serif;color:#fff;background:#1d4ed8;padding:0 6px;border-radius:3px;pointer-events:none";
  root.append(box, tag);
  if (options.top) {
    const banner = doc.createElement("div");
    banner.textContent = "요소 선택 중 · Esc로 취소";
    banner.style.cssText = "position:fixed;top:8px;left:50%;transform:translateX(-50%);white-space:nowrap;font:600 13px/20px system-ui,sans-serif;color:#fff;background:rgba(17,24,39,.92);padding:6px 12px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:none";
    root.append(banner);
  }

  // In the top layer, above the page's dialogs, popovers and fullscreen element; inside the page's open modal
  // dialog when there is one, since everything outside it is inert. A page element that enters the top layer
  // later puts the hosts back on top, the sink's last.
  const popover = typeof (host as HTMLElement & { showPopover?: unknown }).showPopover === "function";
  if (popover) for (const el of hosts) el.setAttribute("popover", "manual");
  const opened: HTMLDialogElement[] = [];
  let raising = false;
  const raise = () => {
    if (raising) return;
    raising = true;
    try {
      const into: Element = topModal(opened) ?? doc.documentElement;
      for (const el of hosts) {
        if (el.parentNode !== into) {
          // Moved, not removed and added again, where Chrome can (133+): the sink page keeps running.
          const move = (into as Element & { moveBefore?: (node: Node, child: Node | null) => void }).moveBefore;
          if (el.parentNode && typeof move === "function") { try { move.call(into, el, null); } catch { into.append(el); } }
          else into.append(el);
        }
        if (popover) {
          try { if (el.matches(":popover-open")) el.hidePopover(); } catch { /* Not shown yet. */ }
          try { el.showPopover(); } catch { /* Disconnected meanwhile. */ }
        }
      }
    } finally { raising = false; }
  };
  const observer = new MutationObserver(records => {
    let changed = false;
    for (const record of records) {
      const target = record.target;
      if (!(target instanceof HTMLDialogElement)) continue;
      changed = true;
      const index = opened.indexOf(target);
      if (index >= 0) opened.splice(index, 1);
      if (target.open) opened.push(target);
    }
    if (changed) raise();
  });
  const onTopLayer = (event: Event) => { if (!hosts.includes(event.target as HTMLElement)) raise(); };

  let hovered: Element | null = null, finished = false;
  const draw = () => {
    if (!hovered?.isConnected) { box.style.display = tag.style.display = "none"; return; }
    const r = hovered.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    const name = clean(accessibleName(hovered, true, 60));
    tag.textContent = clip(name ? `${clean(roleOf(hovered))} · ${name}` : clean(roleOf(hovered)), 80);
    Object.assign(tag.style, { display: "block", left: `${Math.max(0, r.left - 2)}px`, top: `${r.top >= 24 ? r.top - 24 : r.bottom + 4}px` });
  };
  const hover = (el: Element | null) => { hovered = el; draw(); };
  const redraw = () => draw();
  // Second line: a person's press that reached this document is the page's no more.
  const block = (event: Event) => {
    if (!isUser(event)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (options.top) raise();
  };
  const key = (event: KeyboardEvent) => {
    if (!isUser(event) || event.key !== "Escape") return;
    // Swallowed: the page's own dialog or menu stays as it was.
    event.preventDefault(); event.stopImmediatePropagation();
    send({ kind: "picker-cancel", pickId: options.id });
  };
  const gone = () => end();
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [window, "keydown", key as EventListener, { capture: true }],
    [window, "scroll", redraw, { capture: true, passive: true }],
    [window, "resize", redraw, { capture: true, passive: true }],
    [window, "pagehide", gone, { capture: true }],
    ...BLOCKED.map(type => [window, type, block, { capture: true, passive: false }] as [EventTarget, string, EventListener, AddEventListenerOptions]),
    ...(options.top ? [[window, "toggle", onTopLayer, { capture: true }], [doc, "fullscreenchange", onTopLayer, { capture: true }]] as [EventTarget, string, EventListener, AddEventListenerOptions][] : []),
  ];
  for (const [target, type, fn, opts] of listeners) target.addEventListener(type, fn, opts);
  for (const el of hosts) doc.documentElement.append(el);
  raise();
  if (options.top) observer.observe(doc, { subtree: true, attributes: true, attributeFilter: ["open"] });
  const deadline = setTimeout(gone, (options.timeoutMs ?? 120_000) + GRACE_MS);

  function end() {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    observer.disconnect();
    for (const [target, type, fn, opts] of listeners) target.removeEventListener(type, fn, opts);
    for (const el of hosts) {
      try { if (popover && el.matches(":popover-open")) el.hidePopover(); } catch { /* Gone with its document. */ }
      el.remove();
    }
    if (active === session) active = undefined;
  }
  function at(message: { action: PickAtAction; x?: number; y?: number; fx?: number; fy?: number; descend?: boolean }): PickAtReply {
    if (message.action === "clear") { hover(null); return { none: true }; }
    let x = message.x, y = message.y;
    // The top frame gets the point as a fraction of the sink, which covers its viewport.
    if (message.fx !== undefined && message.fy !== undefined) {
      const r = area.getBoundingClientRect();
      const width = r.width || doc.documentElement.clientWidth, height = r.height || doc.documentElement.clientHeight;
      x = r.left + message.fx * width; y = r.top + message.fy * height;
    }
    if (x === undefined || y === undefined) { hover(null); return { none: true }; }
    const hit = hitAt(x, y, hosts);
    if (!hit) { hover(null); return { none: true }; }
    if (isFrame(hit) && message.descend !== false) {
      const place = childPlace(hit);
      if (place >= 0) {
        // That frame outlines and describes its own element; this one shows nothing meanwhile.
        hover(null);
        const origin = contentOrigin(hit);
        return { child: place, x: x - origin.left, y: y - origin.top };
      }
    }
    // A frame that cannot be entered is picked as the frame element itself.
    const el = isFrame(hit) ? hit : pickTarget(hit);
    // The page itself (its background) is not an element to pick.
    if (el === doc.documentElement || el === doc.body) { hover(null); return { none: true }; }
    if (message.action === "hover") { hover(el); return { hovered: true }; }
    return { picked: describePicked(el) };
  }
  const session: Session = { id: options.id, at, end, interrupt: () => { end(); send({ kind: "picker-interrupt", pickId: options.id }); } };
  active = session;
  return { started: true };
}
