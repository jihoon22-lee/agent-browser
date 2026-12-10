import { accessibleName, composedContains, composedParent, roleOf } from "./dom";
import { findRef, resolveRef } from "./refs";
import { clipText } from "./text";
import { deliveringAgentInput } from "./user-input";
import type { PickedElement, PickReply } from "../protocol/picker";

/** The person picks an element for the side panel: the pointer outlines it, a press picks it, Esc
 * cancels. While picking, the page gets none of the person's presses; the agent's own input (synthetic
 * events, or debugger input being delivered) passes through untouched. */

const HOST_ID = "agent-browser-picker";
/** Real controls only: a focusable scroll area or a clickable row must not swallow everything inside it. */
const CONTROL = "a[href],area[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=spinbutton],[role=slider],[role=treeitem]";
/** Everything a press does. Chrome sends a disabled control pointer events but no click, so the pick is
 * taken on pointerup and the press's own trailing click is swallowed after it. */
const BLOCKED = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu", "dragstart"];
const TRAILING_MS = 1_000;
/** Past the background's own limit: a picker nobody stops (the extension restarted) ends by itself. */
const GRACE_MS = 5_000;

const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const clip = (value: string, max: number) => value.length <= max ? value : `${clipText(value, max - 1)}…`;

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
  const href = link ? clip((link as HTMLAnchorElement).href, 500) : "";
  return {
    role: clip(roleOf(el), 40), name: accessibleName(el, true, 120), text, tag: clip(el.tagName.toLowerCase(), 30),
    ...(href ? { href } : {}), ...snapshotRef(el),
    url: clip(doc.location?.href ?? "", 500), title: clip(clean(doc.title), 200),
  };
}

type Options = { id?: string; banner?: boolean; timeoutMs?: number; isUser?: (event: Event) => boolean };
let active: { id?: string; end(reply: PickReply): void } | undefined;
let lastStopped: string | undefined;

export function stopPicker(id?: string) {
  if (id !== undefined) lastStopped = id;
  if (active && (id === undefined || active.id === id)) active.end({ stopped: true });
}

export function startPicker(options: Options, done: (reply: PickReply) => void): void {
  // A stop can overtake its own start; that pick is over before it began.
  if (options.id !== undefined && options.id === lastStopped) { done({ stopped: true }); return; }
  active?.end({ stopped: true });
  const isUser = options.isUser ?? ((event: Event) => event.isTrusted && !deliveringAgentInput());
  const doc = document;
  // One fixed click-through host outside <body>. Everything that moves is inside its closed root, so
  // neither the page nor a running command's change watch sees the outline move.
  const host = doc.createElement("div");
  host.id = HOST_ID; host.setAttribute("aria-hidden", "true");
  for (const [name, value] of [["all", "initial"], ["position", "fixed"], ["inset", "0"], ["pointer-events", "none"], ["z-index", "2147483647"], ["display", "block"]])
    host.style.setProperty(name!, value!, "important");
  const root = host.attachShadow({ mode: "closed" });
  const box = doc.createElement("div"), tag = doc.createElement("div");
  box.style.cssText = "position:fixed;display:none;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,.12);border-radius:3px";
  tag.style.cssText = "position:fixed;display:none;max-width:min(320px,90vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px/18px system-ui,sans-serif;color:#fff;background:#1d4ed8;padding:0 6px;border-radius:3px";
  root.append(box, tag);
  if (options.banner) {
    const banner = doc.createElement("div");
    banner.textContent = "요소 선택 중 · Esc로 취소";
    banner.style.cssText = "position:fixed;top:8px;left:50%;transform:translateX(-50%);white-space:nowrap;font:600 13px/20px system-ui,sans-serif;color:#fff;background:rgba(17,24,39,.92);padding:6px 12px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.3)";
    root.append(banner);
  }
  doc.documentElement.append(host);

  let hovered: Element | null = null, pressed: Element | null = null, state: "picking" | "trailing" | "done" = "picking";
  let trailingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The pickable element an event is on. A frame inside this document picks in its own document; the
   * page itself (its background, or a press on its scrollbar) is not an element to pick. */
  const under = (event: Event): Element | null => {
    const first = event.composedPath()[0];
    if (!(first instanceof Element) || first === host || first.tagName === "IFRAME" || first.tagName === "FRAME") return null;
    const el = pickTarget(first);
    return el === doc.documentElement || el === doc.body ? null : el;
  };
  const draw = () => {
    if (!hovered?.isConnected) { box.style.display = tag.style.display = "none"; return; }
    const r = hovered.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    const name = accessibleName(hovered, true, 60);
    tag.textContent = clip(name ? `${roleOf(hovered)} · ${name}` : roleOf(hovered), 80);
    Object.assign(tag.style, { display: "block", left: `${Math.max(0, r.left - 2)}px`, top: `${r.top >= 24 ? r.top - 24 : r.bottom + 4}px` });
  };
  const hover = (event: Event) => { if (isUser(event)) { hovered = under(event); draw(); } };
  const leave = (event: Event) => {
    if (!isUser(event)) return;
    // Out of this document, or onto a frame that outlines in its own document.
    const to = (event as MouseEvent).relatedTarget;
    if (to === null || (to instanceof Element && (to.tagName === "IFRAME" || to.tagName === "FRAME"))) { hovered = null; draw(); }
  };
  const redraw = () => draw();
  const block = (event: Event) => {
    if (!isUser(event)) return;
    // After the pick only the rest of that press is swallowed: a new press is the page's again.
    if (state === "trailing" && event.type === "pointerdown") { release(); return; }
    event.preventDefault(); event.stopImmediatePropagation();
    if (state === "trailing") { if (event.type === "click") release(); return; }
    const button = (event as MouseEvent).button;
    if (event.type === "pointerdown") pressed = button === 0 ? under(event) : null;
    else if (event.type === "pointerup" && button === 0 && pressed) { const el = pressed; pressed = null; end({ picked: describePicked(el) }, true); }
  };
  const key = (event: KeyboardEvent) => {
    if (!isUser(event) || event.key !== "Escape") return;
    // Swallowed: the page's own dialog or menu stays as it was.
    event.preventDefault(); event.stopImmediatePropagation();
    end({ cancelled: true }, false);
  };
  const gone = () => end({ stopped: true }, false);
  const watched: [string, EventListener][] = [["pointermove", hover], ["pointerover", hover], ["pointerout", leave], ["keydown", key as EventListener], ["scroll", redraw], ["resize", redraw]];
  for (const [type, fn] of watched) window.addEventListener(type, fn, { capture: true, passive: type === "scroll" || type === "resize" });
  for (const type of BLOCKED) window.addEventListener(type, block, true);
  window.addEventListener("pagehide", gone, true);
  const deadline = setTimeout(gone, (options.timeoutMs ?? 120_000) + GRACE_MS);

  function release() {
    state = "done";
    clearTimeout(trailingTimer);
    for (const type of BLOCKED) window.removeEventListener(type, block, true);
  }
  function end(reply: PickReply, trailing: boolean) {
    if (state !== "picking") return;
    state = "trailing";
    clearTimeout(deadline);
    host.remove();
    for (const [type, fn] of watched) window.removeEventListener(type, fn, true);
    window.removeEventListener("pagehide", gone, true);
    if (trailing) trailingTimer = setTimeout(release, TRAILING_MS); else release();
    if (active === session) active = undefined;
    done(reply);
  }
  const session = { id: options.id, end: (reply: PickReply) => end(reply, false) };
  active = session;
}
