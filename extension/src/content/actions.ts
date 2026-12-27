import { ariaChecked, ariaChoice, ariaLabel, ariaOptions, checkableRole, optionLabel, selectOption } from "./choices";
import { highlight } from "./highlight";
import { clipText } from "./text";
import { assertTrustedFallback, requestTrusted, trustedFrame, trustedDetails } from "./trusted";
import { ProtocolError } from "../protocol/errors";
import { frameSource } from "../protocol/overlay";
import { childPlace } from "./frame-place";
import { accessibleName, composedClosest, composedContains, composedParent, deepActiveElement, isDisabled, isInteractive, isPointerTarget, isRendered, rangeBounds, roleOf, shownNodes, shownText, walkDeep } from "./dom";
import { findRef, resolveRef, sideRefs } from "./refs";
import { waitFor, textConditions, textCount } from "./wait";
import { extract } from "./extract";
import { observePage } from "./observe";
import { INPUT_TEXT, keyOf, preparePress, pressKey } from "./keyboard";
import { cancellationError, cancelCommands, checkCancelled, withCommandCancellation, type CommandScope } from "./cancellation";

export function cancelUpTo(generation: number) { cancelCommands({ generation }); }

const DELETE_RISK_RE = /(?:\b(?:delete|remove|destroy|erase|purge|deactivate|terminate|revoke|unsubscribe|close\s+account|clear\s+all|wipe|drop)\b|영구\s*삭제|삭제|제거|탈퇴|해지|폐기|초기화|비우기|구독\s*취소|주문\s*취소)/i;
const SUBMIT_RISK_RE = /(?:\b(?:submit|pay(?:\s+now)?|purchase|buy(?:\s+now)?|place\s+order|check\s*out|confirm\s+order|complete\s+order|send|publish|post|transfer|wire|authorize|approve|commit|finalize|apply\s+now)\b|제출|결제|구매|주문|송금|이체|승인|확정|발송|전송|게시|등록\s*완료|신청\s*완료)/i;
const SAFE_SUBMIT_RE = /^(?:search|find|filter|sort|next|prev(?:ious)?|back|cancel|close|ok|검색|조회|필터|정렬|다음|이전|취소|닫기)$/i;

/** Classifies a clickable control as a high-risk delete or submit action for optional pre-confirmation. */
export function isHighRiskClick(el: Element): "delete" | "submit" | null {
  if (el instanceof HTMLInputElement && !["submit", "button", "image"].includes(el.type)) return null;
  const role = roleOf(el);
  if (role === "textbox" || role === "searchbox" || role === "checkbox" || role === "radio" || role === "switch" || role === "combobox") return null;
  const actionLike = el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement
    || (el instanceof HTMLInputElement && ["submit", "button", "image"].includes(el.type))
    || role === "button" || role === "link" || role === "menuitem";
  if (!actionLike) return null;
  if (el.getAttribute("data-destructive") === "true" || el.getAttribute("data-danger") === "true") return "delete";
  const label = (accessibleName(el) || el.getAttribute("value") || el.textContent || "").replace(/\s+/g, " ").trim();
  if (label && DELETE_RISK_RE.test(label)) return "delete";
  if (label && !SAFE_SUBMIT_RE.test(label) && SUBMIT_RISK_RE.test(label)) return "submit";
  const formAction = (el.getAttribute("formaction") ?? "").toLowerCase();
  if (formAction && /(?:delete|remove|destroy|revoke)/.test(formAction)) return "delete";
  if (formAction && /(?:checkout|pay|order|submit|purchase)/.test(formAction)) return "submit";
  if ((el instanceof HTMLInputElement && el.type === "submit")
    || (el instanceof HTMLButtonElement && el.type === "submit" && el.form !== null)) {
    if (label && SAFE_SUBMIT_RE.test(label)) return null;
    if (!el.form?.querySelector('input[type="search"],[role="searchbox"]')) return "submit";
  }
  return null;
}

type P = Record<string, unknown> & CommandScope;
const hasLayout = () => document.documentElement.getClientRects().length > 0;
const SAFE_DISMISS_NAME_RE = /^(?:닫기|close|dismiss|×|✕|✖|x|나중에|건너뛰기|skip|later|취소|cancel|아니요|no\s*thanks|괜찮습니다|오늘\s*하루\s*보지\s*않기|그만\s*보기)$/i;
const SAFE_DISMISS_HINT_RE = /(?:^|[\s_-])(?:close|dismiss|cancel|modal-close|dialog-close|btn-close)(?:$|[\s_-])/i;

function pickSuggestedDismiss(listed: Array<{ ref: string; role: string; name: string; hint?: string }>) {
  const safe = listed.filter(item => !DELETE_RISK_RE.test(item.name) && !SUBMIT_RISK_RE.test(item.name));
  const byName = safe.find(item => item.name && SAFE_DISMISS_NAME_RE.test(item.name.trim()));
  if (byName) return byName;
  const byHint = safe.find(item => item.hint && SAFE_DISMISS_HINT_RE.test(item.hint));
  if (byHint) return byHint;
  return undefined;
}

function findCoveringStickyBar(top: Element, el: Element): { bar: Element; rect: DOMRect } | null {
  const vh = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 800;
  for (let node: Element | null = top; node && node !== document.body && node !== document.documentElement; node = composedParent(node)) {
    if (composedContains(node, el)) return null;
    if (node.matches(DIALOG)) return null;
    const pos = getComputedStyle(node).position;
    if (pos !== "fixed" && pos !== "sticky") continue;
    const rect = node.getBoundingClientRect();
    if (rect.height > 0 && rect.height < vh * 0.4) return { bar: node, rect };
    return null;
  }
  return null;
}

function scrollPastStickyBar(el: Element, barRect: DOMRect): boolean {
  const vh = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 800;
  const elRect = el.getBoundingClientRect();
  let dy = 0;
  if (barRect.top <= 16 && barRect.bottom > elRect.top) {
    dy = -(Math.ceil(barRect.bottom - elRect.top) + 16);
  } else if (barRect.bottom >= vh - 16 && barRect.top < elRect.bottom) {
    dy = Math.ceil(elRect.bottom - barRect.top) + 16;
  }
  if (!dy) return false;
  // Prefer scrolling a scrollable ancestor container when present, otherwise window.
  let container: Element | null = composedParent(el);
  while (container && container !== document.body && container !== document.documentElement) {
    const cs = getComputedStyle(container);
    if (/(?:auto|scroll)/.test(cs.overflowY) && container.scrollHeight > container.clientHeight) {
      const prev = container.scrollTop;
      container.scrollTop += dy;
      if (container.scrollTop !== prev) return true;
    }
    container = composedParent(container);
  }
  if (typeof window.scrollBy === "function") {
    window.scrollBy(0, dy);
    return true;
  }
  return false;
}
function clickPoint(el:Element) {
  // Inline links can wrap into disjoint rectangles; their union's center may
  // be whitespace. Choose an actual visible fragment for hit testing and input.
  const r=[...el.getClientRects()].find(r=>r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight)
    ?? el.getBoundingClientRect();
  return {clientX:(Math.max(0,r.left)+Math.min(innerWidth,r.left+r.width))/2,
    clientY:(Math.max(0,r.top)+Math.min(innerHeight,r.top+r.height))/2};
}

type Point = { clientX: number; clientY: number };

// A declarative src can be absent or left behind after a navigation. Correlate
// only the last failed hit, in this document, without keeping detached DOM alive.
let frameHitId = 0;
let frameHit: { error: WeakRef<ProtocolError>; frame: WeakRef<HTMLIFrameElement>; point: Point; place: number } | undefined;
export function frameHitFor(error: unknown): number | undefined {
  return frameHit && error instanceof ProtocolError && frameHit.error.deref() === error ? frameHitId : undefined;
}
export function clearFrameHit() { frameHit = undefined; }
export function coveringFramePlace(id: number): number {
  if (!frameHit || id !== frameHitId) return -1;
  const frame = frameHit.frame.deref();
  if (!frame?.isConnected || topAt(frameHit.point) !== frame || childPlace(frame) !== frameHit.place) return -1;
  return frameHit.place;
}
/** Several points per visible fragment: a badge or sticky bar over the center must not block the click. */
function candidatePoints(el: Element): Point[] {
  const rects = [...el.getClientRects()].filter(r => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight);
  const points: Point[] = [];
  for (const r of rects.length ? rects : [el.getBoundingClientRect()]) {
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.left + r.width), top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.top + r.height);
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]] as const) {
      points.push({ clientX: left + (right - left) * fx, clientY: top + (bottom - top) * fy });
    }
  }
  return points;
}
export function topAt({ clientX: x, clientY: y }: Point): Element | null {
  let top = document.elementFromPoint(x, y);
  // Document hit testing retargets shadow children to their host. Descend each
  // open root so an overlay inside that same root still blocks the click.
  const visited = new Set<Element>();
  while (top?.shadowRoot && !visited.has(top)) {
    visited.add(top);
    const inner: Element | null = top.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === top) break;
    top = inner;
  }
  // Bare text slotted into a shadow tree is hit-tested as its host, while the pointer event goes to the
  // slot that shows it (a web-component button's label): the hit is that slot.
  if (top?.shadowRoot) {
    for (const node of top.childNodes) {
      const slot = node instanceof Text ? node.assignedSlot : null;
      if (!slot) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      if ([...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return slot;
    }
  }
  return top;
}
export function reaches(top: Element | null, el: Element): boolean {
  let hit: Element | null = top;
  while (hit && hit !== el) hit = composedParent(hit);
  if (hit) return ownHit(top, el);
  // A visually hidden native control is commonly covered by its own styled label (including inside shadow roots).
  const label = top ? composedClosest(top, "label") as HTMLLabelElement | null : null;
  return !!label && ownHit(top, label) && "labels" in el && [...((el as HTMLInputElement).labels ?? [])].includes(label);
}

/** Whether a hit inside `el` lands on `el` itself rather than on a separate control nested in it (a
 * favourite button in a link card). That control has its own ref; clicking it instead would press
 * something the agent did not name. */
function ownHit(top: Element | null, el: Element): boolean {
  for (let hit = top; hit && hit !== el; hit = composedParent(hit)) if (isInteractive(hit)) return false;
  return true;
}
const inViewport = (point: Point) => point.clientX >= 0 && point.clientY >= 0 && point.clientX < innerWidth && point.clientY < innerHeight;
/** A reachable point of the element in viewport coordinates, scrolling it into view when needed.
 * With `allowScroll` false the page is left where it is: the caller holds coordinates of another
 * element that a scroll would invalidate. */
function assertInteractable(el: Element, allowScroll = true, nativePointer = false): Point | undefined {
  if (!isRendered(el, { checkLayout: hasLayout() }) || isDisabled(el)) {
    throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", `${accessibleName(el) || el.tagName} is hidden or disabled.`);
  }
  if (!hasLayout()) return undefined;
  // Preserve an already usable position instead of recentering every field/button.
  const pick = (points: Point[], visible: (point: Point) => boolean) => {
    let synthetic: Point | undefined;
    for (const point of points) {
      if (!visible(point)) continue;
      const hit = topAt(point);
      if (reaches(hit, el)) return point;
      // DOM dispatch can target the named parent directly. A native pointer
      // cannot: the independent child under these coordinates would be hit.
      if (!nativePointer && hit && composedContains(el, hit)) synthetic ??= point;
    }
    return synthetic;
  };
  const labelPoints = (): Point[] => {
    if (!("labels" in el)) return [];
    const labels = [...((el as HTMLInputElement).labels ?? [])].filter(l => isRendered(l, { checkLayout: true }));
    return labels.flatMap(l => candidatePoints(l));
  };
  const usable = pick(candidatePoints(el), inViewport) ?? pick(labelPoints(), inViewport);
  if (usable) return usable;
  if (!allowScroll) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", `${accessibleName(el) || el.tagName} cannot be reached without scrolling the page again.`);
  // "instant" defeats CSS smooth scrolling, so hit testing uses the new position.
  (el as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  let points = candidatePoints(el);
  const scrolled = pick(points, () => true) ?? pick(labelPoints(), () => true);
  if (scrolled) return scrolled;
  // "nearest" stops at the viewport edge, which a fixed header or footer may cover: try the middle once.
  (el as HTMLElement).scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  points = candidatePoints(el);
  const centred = pick(points, () => true) ?? pick(labelPoints(), () => true);
  if (centred) return centred;
  // Sticky/fixed top or bottom bar compensation: nudge scroll by bar height and re-check before failing.
  const firstHit = points[0] ? topAt(points[0]) : null;
  if (firstHit) {
    const sticky = findCoveringStickyBar(firstHit, el);
    if (sticky && scrollPastStickyBar(el, sticky.rect)) {
      points = candidatePoints(el);
      const uncovered = pick(points, inViewport) ?? pick(labelPoints(), inViewport);
      if (uncovered) return uncovered;
    }
  }
  for (const point of points) {
    const top = topAt(point);
    if (!top) continue;
    const coveringRef = findRef(top);
    // What covers a target is most often a consent banner or a dialog. Its own controls are what
    // gets it out of the way, and a snapshot may list them far from the target or past its limit.
    const { layer, controls } = coveringLayer(top, el);
    const refs = sideRefs(controls);
    const text = clipText(shownText(layer), 200);
    const listed = refs.map((ref, at) => { const name = clipText(accessibleName(controls[at]!), 80); return { ref, role: controlRole(controls[at]!), name, ...(name ? {} : { hint: controlHint(controls[at]!) }) }; });
    const suggestedDismiss = pickSuggestedDismiss(listed);
    const target = {ref:findRef(el),role:controlRole(el),name:accessibleName(el)};
    const iframeEl = top instanceof HTMLIFrameElement ? top : layer instanceof HTMLIFrameElement ? layer : null;
    const rect = iframeEl?.getBoundingClientRect();
    const iframeMeta = iframeEl && rect ? {
      iframeSrc: !iframeEl.hasAttribute("srcdoc") && iframeEl.getAttribute("src")?.trim() ? frameSource(iframeEl.src) : undefined,
      iframeRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      ...(iframeEl.title ? { iframeTitle: clipText(iframeEl.title, 80) } : {}),
    } : {};
    const dismissHint = suggestedDismiss
      ? `Top dismiss candidate: ref="${suggestedDismiss.ref}" ("${suggestedDismiss.name || suggestedDismiss.hint || suggestedDismiss.role}"). `
      : "";
    const next = listed.length
      ? `${dismissHint}Inspect details.coveredBy.controls. Use a dismiss ref only if authorized; don't assume consent. Then snapshot to verify the target.`
      : iframeEl
        ? "Covering element is an iframe. Check details.coveredBy.controls or child frames in browser_snapshot for dismiss controls."
        : "Inspect the layer and viewport in a fresh snapshot before acting.";
    const error = new ProtocolError("ELEMENT_NOT_INTERACTABLE", `Target is covered by another element. ${next}`, "never",
      { target, recovery:listed.length ? "inspect-controls" : "inspect-viewport",
        ...(suggestedDismiss ? { suggestedDismiss: { ref: suggestedDismiss.ref, role: suggestedDismiss.role, name: suggestedDismiss.name } } : {}),
        coveredBy: { tag: top.tagName.toLowerCase(), name: accessibleName(top), ...(coveringRef ? { ref: coveringRef } : {}), ...iframeMeta, ...(text ? { text } : {}), ...(listed.length ? { controls: listed } : {}) } });
    if (top instanceof HTMLIFrameElement && !listed.length) {
      frameHitId++;
      frameHit = { error: new WeakRef(error), frame: new WeakRef(top), point, place: childPlace(top) };
    }
    throw error;
  }
  // Nothing is hit outside the viewport: the element could not be scrolled into it (fixed or
  // clipped off screen). A visually hidden native control is used through its label instead.
  const labelled = "labels" in el && ((el as HTMLInputElement).labels?.length ?? 0) > 0;
  if (points[0] && !inViewport(points[0]) && !labelled)
    throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", `${accessibleName(el) || el.tagName} is outside the viewport and cannot be scrolled into view.`);
  return points[0];
}

/** Candidate controls must be accessible at their current position, without moving the page. */
function reachableHere(control: Element): boolean {
  return candidatePoints(control).some(point => inViewport(point) && reaches(topAt(point), control));
}

export function reachableOverlayRef(ref: string): boolean {
  try {
    const control = resolveRef(ref);
    return !isDisabled(control) && reachableHere(control);
  } catch { return false; }
}

const COVER_CONTROLS = 8;
/** A control of a covering layer is anything the snapshot would list: a real control, or the outermost pointer-cursor region. */
const controlRole = (node: Element) => isInteractive(node) ? roleOf(node) : "clickable";
/** What tells an unnamed control apart: a close mark is often a bare icon whose id or class is all the page says about it. */
const controlHint = (node: Element) => clipText(`${node.id} ${node.getAttribute("class") ?? ""}`.replace(/\s+/g, " ").trim(), 60);
const DIALOG = "dialog, [role=dialog], [role=alertdialog], [aria-modal=true]";
const shownChildren = (node: Element) => shownNodes(node).filter((child): child is Element => child instanceof Element);
/** The layer `top` belongs to and the controls a user would answer it with. The layer is the nearest
 * ancestor of the covering element that is a dialog or stays fixed over the page; failing that, the
 * nearest one holding a control. It never reaches an ancestor of the covered target. A dialog or fixed
 * layer with no control is a backdrop, and then the layer is the dialog or banner laid over it from beside it.
 * Named buttons and clickable regions come first, then unnamed ones (a bare close mark), then links and fields:
 * closing and accepting are buttons far more often than links. */
function coveringLayer(top: Element, el: Element): { layer: Element; controls: Element[] } {
  const holdsTarget = (node: Element) => { for (let at: Element | null = el; at; at = composedParent(at)) if (at === node) return true; return false; };
  // An unnamed control is told by its id or class alone, which says nothing for a non-interactive
  // backdrop wrapping the covering element: only exclude non-interactive wrappers of `top`.
  const wrapsTop = (node: Element) => { for (let at: Element | null = top; at; at = composedParent(at)) if (at === node) return true; return false; };
  const usable = (node: Element) => (isInteractive(node) || isPointerTarget(node)) && !isDisabled(node) && isRendered(node, { checkLayout: true })
    && (!!accessibleName(node) || (!!controlHint(node) && (isInteractive(node) || !wrapsTop(node))));
  const controlsOf = (node: Element) => {
    const found: Element[] = [];
    const visit = (at: Element) => {
      const start = found.length;
      for (const child of shownChildren(at)) visit(child);
      // A delegated click handler can make a whole dialog look like one
      // button named after all its children. Offer the individual controls.
      if (found.length === start && usable(at)) found.push(at);
    };
    visit(node);
    return found;
  };
  const isPopoverOpen = (node: Element) => {
    if (!node.hasAttribute("popover")) return false;
    try { return node.matches(":popover-open"); } catch { return isRendered(node, { checkLayout: true }); }
  };
  // Find the overlay layer first in one fast style walk before scanning descendants.
  let layer: Element = top, overlay = false;
  const ancestors: Element[] = [];
  for (let node: Element | null = top; node && !holdsTarget(node); node = composedParent(node)) {
    ancestors.push(node);
    const style = getComputedStyle(node);
    const position = style.position;
    const zIndex = Number.parseInt(style.zIndex) || 0;
    const isAbsoluteBackdrop = position === "absolute" && zIndex > 0 && (() => {
      if (!hasLayout()) return true;
      const r = node.getBoundingClientRect();
      return r.width >= innerWidth * 0.45 && r.height >= innerHeight * 0.35;
    })();
    if (node.matches(DIALOG) || isPopoverOpen(node) || position === "fixed" || position === "sticky" || isAbsoluteBackdrop) {
      layer = node; overlay = true; break;
    }
  }
  let controls = controlsOf(layer);
  if (!overlay && !controls.length) {
    for (const node of ancestors) {
      if (node === layer) continue;
      const found = controlsOf(node);
      if (found.length) { layer = node; controls = found; break; }
    }
  }
  if (overlay && !controls.length) {
    // Portaled React/MUI/OneTrust modals often wrap the backdrop in a dedicated single-child div
    // before the sibling dialog under document.body. Walk through single-child wrappers up to body.
    let backdrop = layer;
    let parent = composedParent(backdrop);
    while (parent && parent !== document.body && !holdsTarget(parent) && shownChildren(parent).length <= 1) {
      backdrop = parent;
      parent = composedParent(backdrop);
    }
    if (parent) {
      const depth = (node: Element) => Number.parseInt(getComputedStyle(node).zIndex) || 0;
      const over = shownChildren(parent).filter(other => other !== backdrop && !holdsTarget(other) && controlsOf(other).length
        && (other.matches(DIALOG) || isPopoverOpen(other) || getComputedStyle(other).position !== "static")
        && (depth(other) > depth(backdrop) || (depth(other) === depth(backdrop) && !!(backdrop.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING))));
      const beside = over.find(other => other.matches(DIALOG) || isPopoverOpen(other) || !!other.querySelector(DIALOG)) ?? over.at(-1);
      if (beside) { layer = beside; controls = controlsOf(beside); }
    }
  }
  const rank = (control: Element) => { const role = controlRole(control); return (role === "button" ? 0 : role === "clickable" ? 1 : 4) + (accessibleName(control) ? 0 : 2); };
  const ranked = controls.map((control, at) => ({ control, at, rank: rank(control) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at);
  // Another overlay may cover the layer's own buttons. Check the same hit
  // points as an actual pointer without scrolling, focusing or clicking.
  // Apply the limit after filtering so a usable control isn't crowded out.
  const reachable: Element[] = [];
  for (const {control} of ranked) {
    if (!reachableHere(control)) continue;
    reachable.push(control);
    if (reachable.length === COVER_CONTROLS) break;
  }
  return { layer, controls: reachable };
}

/** What a click can change without a DOM mutation: a checkbox or radio toggled through its `checked`
 * property (directly or through its label), a select's value, or a text field taking the caret.
 * Focus landing on a clicked button is a by-product, not an effect. */
/** The checked state of a checkbox, radio or switch that `el` is or labels; nothing for any other element. */
function toggleState(el: Element): { checked?: boolean } {
  if (!el.isConnected) return {};
  const control = el instanceof HTMLInputElement ? el : el instanceof HTMLLabelElement ? el.control : (composedClosest(el, "label") as HTMLLabelElement | null)?.control ?? null;
  if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) return { checked: control.checked };
  const aria = el.getAttribute("aria-checked");
  return aria === "true" || aria === "false" ? { checked: aria === "true" } : {};
}

function quietState(el: Element): unknown[] {
  const controls: Element[] = [el, ...Array.from(el.querySelectorAll("input,select")).slice(0, 20)];
  const labelled = el instanceof HTMLLabelElement ? el.control : (composedClosest(el, "label") as HTMLLabelElement | null)?.control;
  if (labelled) controls.push(labelled);
  const active = deepActiveElement(document);
  const typing = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !["button", "submit", "reset", "checkbox", "radio", "image", "file", "color", "range"].includes(active.type)) || (active as HTMLElement | null)?.isContentEditable;
  return [typing ? active : null, ...controls.map(control => control instanceof HTMLInputElement ? `${control.checked}|${control.value}` : control instanceof HTMLSelectElement ? control.value : "")];
}

/** Focus the nearest focusable ancestor, as a real pointer press does before mouseup and click. */
function focusFromPointer(el: Element) {
  commitTypedUnless(el);
  for (let node: Element | null = el; node; node = composedParent(node)) {
    if (!(node instanceof HTMLElement) || node.tabIndex < 0 || isDisabled(node)) continue;
    if (activeIn(node) !== node) node.focus({ preventScroll: true });
    return;
  }
}
const activeIn = (el: Element) => (el.getRootNode() as Document | ShadowRoot).activeElement;

// Visible text is an observed response. Keep a short navigation window for
// that case alone. No-effect clicks, busy pages and explicit waits keep their budgets.
const VISIBLE_TEXT_WINDOW_MS = 65;

type Changes = Promise<{ urlChanged: boolean; domChanged: boolean }> & { delivered(): void; cancel(): void; observedMs(): number };
/** Watches the page from now until `ms` after the input was delivered. DOM input is delivered at
 * once. Trusted input makes a round trip through the debugger first: with `inTransit` the window
 * is counted from `delivered()`, so a slow round trip cannot use it up before the page reacts. */
function observeChanges(ms: number, signal: AbortSignal, inTransit = false, earlyText = false): Changes {
  const startUrl = location.href;
  let mutated = false, delivered = () => {}, cancel = () => {};
  let deliveredAt: number | undefined, observed = 0;
  const changes = new Promise<{ urlChanged: boolean; domChanged: boolean }>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined, early: ReturnType<typeof setTimeout> | undefined, finished = false;
    let sawEarlyTextAt: number | undefined;
    const mo = observePage(records => {
      mutated = true;
      // Attribute changes alone (focus styles, aria-busy) often precede a result.
      // Shorten only the first window after visible text is delivered, never
      // while an explicit condition is set. Keep observing attribute-only mutations
      // so text arriving in a later microtask/frame still triggers early exit.
      if (!ms || !earlyText) { mo.disconnect(); return; }
      if (document.querySelector('[aria-busy="true"]')) return;
      const hasText = (node: Node) => {
        const owner = node instanceof Element ? node : node.parentElement;
        return owner && node.isConnected && !owner.closest("style,script,template,noscript") &&
          isRendered(owner, {checkLayout:false}) && !!node.textContent?.trim();
      };
      if (records.some(record => record.type === "characterData" ? hasText(record.target)
        : record.type === "childList" && Array.from(record.addedNodes).some(hasText))) {
        mo.disconnect();
        if (timer !== undefined) {
          if (!early) early = setTimeout(finish, VISIBLE_TEXT_WINDOW_MS);
        } else if (sawEarlyTextAt === undefined) {
          sawEarlyTextAt = Date.now();
        }
      }
    });
    const done = () => { finished = true; mo.disconnect(); clearTimeout(timer); clearTimeout(early); signal.removeEventListener("abort", abort); };
    const finish = () => {
      if (finished) return;
      if (!mutated) mutated = mo.refresh();
      observed = deliveredAt !== undefined ? Math.max(0, Date.now() - deliveredAt) : 0;
      done();
      resolve({ urlChanged: location.href !== startUrl, domChanged: mutated });
    };
    const abort = () => { done(); reject(cancellationError(true)); };
    cancel = () => { if (!finished) { done(); resolve({ urlChanged: location.href !== startUrl, domChanged: mutated }); } };
    delivered = () => {
      if (finished || timer !== undefined) return;
      deliveredAt = Date.now();
      if (sawEarlyTextAt !== undefined && ms > 0 && earlyText && !document.querySelector('[aria-busy="true"]')) {
        const remaining = Math.max(0, VISIBLE_TEXT_WINDOW_MS - (deliveredAt - sawEarlyTextAt));
        timer = setTimeout(finish, Math.min(ms, remaining));
      } else {
        timer = setTimeout(finish, ms);
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort(); else if (!inTransit) delivered();
  });
  return Object.assign(changes, { delivered: () => delivered(), cancel: () => cancel(), observedMs: () => observed });
}

function verificationValue(value: string) {
  return { value: clipText(value, 512), ...(value.length > 512 ? { valueTruncated: true } : {}) };
}

const EDITOR_BLOCK = "p,div,li,h1,h2,h3,h4,h5,h6,pre,blockquote,tr";
/** An editor's text with its line structure: innerText in a browser, a block walk without layout. */
function editorText(host: HTMLElement): string {
  if (typeof host.innerText === "string") return host.innerText;
  let text = "";
  const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue ?? "";
    else if ((node as Element).tagName === "BR" || ((node as Element).matches(EDITOR_BLOCK) && text && !text.endsWith("\n"))) text += "\n";
  }
  return text;
}
/** Lines as a person reads them: editors add blank lines between paragraphs, NBSP and zero-width spaces. */
const stripZeroWidth = (value: string) => value.replace(/[\u200b\ufeff]/g, "");
const shownLines = (value: string) => stripZeroWidth(value).replace(/\r\n?/g, "\n").split("\n").map(line => line.replace(/\u00a0/g, " ").trimEnd()).filter(Boolean).join("\n");
const CJK_IME_RE = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u4E00-\u9FFF\u3040-\u30FF]/;
const DATE_FORMAT_HINTS: Record<string, string> = {
  date: "YYYY-MM-DD",
  time: "HH:MM",
  "datetime-local": "YYYY-MM-DDTHH:MM",
  month: "YYYY-MM",
  week: "YYYY-Www",
};

function nativeSet(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
}

/** `typing` types text of up to this many characters key by key; longer text is set in one step. */
const TYPE_MAX = 200;
/** Text inputs whose value may hold any prefix of the text while it is being typed. */
const TYPED_TYPES = new Set(["text", "search", "tel", "url", "password", "email"]);
type TextField = HTMLInputElement | HTMLTextAreaElement;
/** A typed field's `change` is owed until focus leaves it or Enter is pressed in it, as with a person's typing. */
let owed: { el: TextField; from: string; off(): void } | undefined;
/** Clears any pending typed-change listener on pagehide/BFCache without firing change. */
export function resetTyped() {
  if (!owed) return;
  owed.off();
  owed = undefined;
}
function commitTyped() {
  const typed = owed;
  if (!typed) return;
  owed = undefined; typed.off();
  if (typed.el.isConnected && typed.el.value !== typed.from) typed.el.dispatchEvent(new Event("change", { bubbles: true }));
}
/** A page that is not focused gets no blur event, so each focus move this script makes also commits. */
function commitTypedUnless(el: Element | null) { if (owed && owed.el !== el) commitTyped(); }
/** Before and after each action: focus that has already left the typed field. */
function settleTyped() { if (owed && deepActiveElement(owed.el.ownerDocument) !== owed.el) commitTyped(); }
function oweChange(el: TextField, from: string) {
  // Typed again before focus left: still one change, measured from the value focus found.
  if (owed?.el === el) { from = owed.from; owed.off(); owed = undefined; } else commitTyped();
  const blur = () => commitTyped();
  const enter = (event: Event) => { if ((event as KeyboardEvent).key === "Enter" && el instanceof HTMLInputElement) commitTyped(); };
  el.addEventListener("blur", blur, true); el.addEventListener("keydown", enter, true);
  owed = { el, from, off: () => { el.removeEventListener("blur", blur, true); el.removeEventListener("keydown", enter, true); } };
}
/** The US-layout keys that type the ASCII symbols: legacy number, the characters (the second is typed with Shift), `code`. */
const SYMBOL_KEYS: [number, string, string][] = [[186, ";:", "Semicolon"], [187, "=+", "Equal"], [188, ",<", "Comma"], [189, "-_", "Minus"], [190, ".>", "Period"],
  [191, "/?", "Slash"], [192, "`~", "Backquote"], [219, "[{", "BracketLeft"], [220, "\\|", "Backslash"], [221, "]}", "BracketRight"], [222, "'\"", "Quote"],
  ...Array.from(")!@#$%^&*(", (shifted, digit): [number, string, string] => [48 + digit, `${digit}${shifted}`, `Digit${digit}`])];
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;
/** The key a typed character comes from: its `code` and its keydown/keyup `keyCode`. "" and 0 for a
 * character no US-layout key types. */
function typedKey(ch: string): { code: string; number: number } {
  if (ch === "\n") return { code: "Enter", number: 13 };
  if (ch === " ") return { code: "Space", number: 32 };
  if (/^[a-z]$/i.test(ch)) return { code: `Key${ch.toUpperCase()}`, number: ch.toUpperCase().charCodeAt(0) };
  const key = SYMBOL_KEYS.find(([, chars]) => chars.includes(ch));
  return key ? { code: key[2], number: key[0] } : { code: "", number: 0 };
}
/** Types `text` into an emptied field one character at a time: keydown, keypress, beforeinput, the
 * value, input, keyup. A key the page cancels, or one past maxLength, adds nothing, as in a browser.
 * These are DOM events (isTrusted false). `change` is left owed (see oweChange). */
function typeText(el: TextField, text: string, p: P, signal: AbortSignal) {
  // Between keys the field is judged as after any input ('target': the same element, authored identity
  // and record), not by its record's text: a counter or suggestion that follows each key is the page
  // answering the typing, not the field being recycled.
  const still = () => {
    checkCancelled(p, signal);
    try { resolveRef(String(p.ref), false, 'target'); }
    catch (error) {
      throw new ProtocolError('EXECUTION_UNKNOWN', 'Part of the text was typed, but the field changed before the rest. Inspect the page before continuing.', 'unsafe', { cause: error instanceof ProtocolError ? error.code : 'INTERNAL' });
    }
    return !el.readOnly && !isDisabled(el) && el.isConnected;
  };
  if (el.value !== "") {
    nativeSet(el, "");
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
  }
  const single = el instanceof HTMLInputElement;
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    // Enter in a single-line field would submit its form; the field holds no line break either way.
    if (single && ch === "\n") continue;
    if (!still()) return;
    // keydown/keyup carry the key's number and keypress the character's, as a keyboard's do: pages
    // that filter keys still read keyCode, which and charCode.
    const from = typedKey(ch);
    const legacy = (type: string) => { const n = type === "keypress" ? (ch === "\n" ? 13 : ch.codePointAt(0)!) : from.number; return { keyCode: n, which: n, charCode: type === "keypress" ? n : 0 }; };
    const key = (type: string) => el.dispatchEvent(new KeyboardEvent(type, {
      key: ch === "\n" ? "Enter" : ch, code: from.code, shiftKey: SHIFTED.test(ch), ...legacy(type), bubbles: true, cancelable: true, composed: true }));
    const line = ch === "\n", inputType = line ? "insertLineBreak" : "insertText", data = line ? null : ch;
    const isImeChar = !line && CJK_IME_RE.test(ch);
    const fits = el.maxLength < 0 || el.value.length + ch.length <= el.maxLength;
    if (isImeChar) {
      const compEvent = (type: string) =>
        typeof CompositionEvent !== "undefined"
          ? new CompositionEvent(type, { bubbles: true, cancelable: type === "compositionstart", composed: true, data: ch })
          : new Event(type, { bubbles: true, cancelable: type === "compositionstart", composed: true });
      const started = el.dispatchEvent(compEvent("compositionstart")) && still();
      if (started && fits) {
        el.dispatchEvent(compEvent("compositionupdate"));
        const accepted = el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, cancelable: true, inputType: "insertCompositionText", data: ch })) && still();
        if (accepted) {
          nativeSet(el, el.value + ch);
          el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertCompositionText", data: ch }));
        }
        if (still()) el.dispatchEvent(compEvent("compositionend"));
      }
      continue;
    }
    const pressed = key("keydown") && still() && key("keypress") && still();
    if (pressed && fits && el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, cancelable: true, inputType, data })) && still()) {
      nativeSet(el, el.value + ch);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType, data }));
    }
    if (still()) key("keyup");
  }
}

function focusForFill(el: HTMLElement, p: P, signal: AbortSignal) {
  commitTypedUnless(el);
  el.focus();
  checkCancelled(p, signal);
  // Focus handlers can recycle a record or make the field unavailable before
  // the value setter runs. Post-input verification would be too late.
  resolveRef(String(p.ref), false, 'dispatch');
  assertInteractable(el);
}

/** Let queued application updates and a visible render run before confirming a value. A hidden
 * tab must not depend on rAF firing. This is a bounded value observation, not server acknowledgement. */
async function afterInput(ref: string, signal: AbortSignal) {
  await new Promise<void>((resolve,reject) => {
    let frame = 0;
    const done = () => { clearTimeout(timer); if(frame)cancelAnimationFrame(frame); signal.removeEventListener('abort',abort); resolve(); };
    const abort = () => { clearTimeout(timer); if(frame)cancelAnimationFrame(frame); signal.removeEventListener('abort',abort); reject(cancellationError(true)); };
    const visible = hasLayout() && document.visibilityState === 'visible' && typeof requestAnimationFrame === 'function';
    const timer = setTimeout(done,visible ? 40 : 0);
    if(visible)frame=requestAnimationFrame(()=>setTimeout(done,0));
    signal.addEventListener('abort',abort,{once:true}); if(signal.aborted)abort();
  });
  // Handlers can update ordinary validation/price text in the same record. The
  // dispatched control must remain connected with the same identity and record key,
  // but this post-input value check does not authorize a new write through an old ref.
  try { resolveRef(ref,false,'target'); }
  catch { throw new ProtocolError('EXECUTION_UNKNOWN','The input was delivered, but its target changed before the value could be confirmed. Inspect the page before continuing.','unsafe'); }
}

export async function runAction(method: string, p: P, signal?: AbortSignal): Promise<Record<string, unknown>> {
  return withCommandCancellation(p, async (activeSignal) => {
    settleTyped();
    try {
      const needle = (p.waitFor as {newText?:string} | undefined)?.newText;
      const beforeTextCount = typeof needle === "string" ? textCount(needle) : undefined;
      const result = await executeAction(method,p,activeSignal);
      return beforeTextCount === undefined ? result : {...result,beforeTextCount};
    } finally { settleTyped(); }
  }, signal);
}

/** Drag ref onto toRef: trusted mouse input when allowed and the source is not an HTML5 drag source,
 * otherwise pointer events followed, for HTML5 sources, by a drag sequence sharing one DataTransfer. */
async function dragOnto(el: Element, target: Element, p: P, signal: AbortSignal): Promise<Record<string, unknown>> {
  const source = el.closest('[draggable=true], a[href]:not([draggable=false]), img:not([draggable=false])');
  const html5 = source !== null;
  const viaDebugger = p.trusted === true && (trustedFrame() || p.trustedFrames === true) && !html5;
  assertInteractable(el, true, viaDebugger);
  const to = assertInteractable(target, true, viaDebugger) ?? clickPoint(target);
  // Bringing the target into view may have moved the source: read its position again, without
  // scrolling. Two ends that cannot be on screen together fail here, before any input.
  const from = assertInteractable(el, false, viaDebugger) ?? clickPoint(el);
  const unmark = highlight(el);
  const changes = observeChanges(p.waitFor ? 0 : 500, signal, viaDebugger);
  void changes.then(unmark, unmark);
  void changes.catch(() => {});
  let trustedReason: string | undefined;
  if (viaDebugger) {
    const answer = await requestTrusted(String(p.requestId ?? ""), "drag", {ref:p.ref,toRef:p.toRef, x: from.clientX, y: from.clientY, toX: to.clientX, toY: to.clientY }).finally(changes.delivered);
    if (answer.ok) return { executed: true, verified: { ...await changes, mode: "drag", trusted: true, ...trustedDetails(answer), ...(answer.dialog ? { dialog: answer.dialog } : {}) } };
    assertTrustedFallback(answer, p, signal);
    trustedReason = answer.reason;
  }
  checkCancelled(p, signal);
  const pointer = (on: Element, type: string, at: Point, down: boolean) =>
    on.dispatchEvent(new (type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent)(type, {
      ...at, bubbles: true, cancelable: true, composed: true, button: 0, buttons: down ? 1 : 0, detail: type.endsWith("move") ? 0 : 1,
      pointerId: 1, pointerType: 'mouse', isPrimary: true, pressure: down ? 0.5 : 0 }));
  const middle = { clientX: (from.clientX + to.clientX) / 2, clientY: (from.clientY + to.clientY) / 2 };
  pointer(el, "pointerdown", from, true); pointer(el, "mousedown", from, true);
  pointer(el, "pointermove", middle, true); pointer(el, "mousemove", middle, true);
  pointer(target, "pointermove", to, true); pointer(target, "mousemove", to, true);
  pointer(target, "pointerup", to, false); pointer(target, "mouseup", to, false);
  let dropped = false;
  if (html5) {
    const dataTransfer = typeof DataTransfer !== "undefined" ? new DataTransfer() : null;
    const drag = (on: Element, type: string, at: Point) => {
      const init = { ...at, bubbles: true, cancelable: true, composed: true, dataTransfer };
      const event = typeof DragEvent !== "undefined" ? new DragEvent(type, init) : Object.assign(new MouseEvent(type, init), { dataTransfer });
      return on.dispatchEvent(event);
    };
    // A cancelled dragstart means the page refused the drag; do not drop.
    if (drag(source!, "dragstart", from)) {
      drag(target, "dragenter", to);
      dropped = !drag(target, "dragover", to);
      if (dropped) drag(target, "drop", to);
      drag(source!, "dragend", to);
    }
  }
  return { executed: true, verified: { ...await changes, mode: "drag", ...(html5 ? { dropped } : {}), ...(trustedReason ? { trusted: false, trustedReason } : {}) } };
}

async function executeAction(method: string, p: P, signal: AbortSignal): Promise<Record<string, unknown>> {
  switch (method) {
    case "link": {
      const el=resolveRef(String(p.ref));
      if (!(el instanceof HTMLAnchorElement) || !el.hasAttribute('href') || el.hasAttribute('download'))
        throw new ProtocolError('ELEMENT_NOT_INTERACTABLE','newTab requires a normal anchor without download; JavaScript buttons are not guessed.');
      if (!['http:','https:'].includes(new URL(el.href).protocol)) throw new ProtocolError('UNSUPPORTED_PAGE','Only HTTP(S) links can open in a new tab.');
      return {url:el.href};
    }
    case "close-check": {
      // Preserve edited controls even on sites that forgot beforeunload. A custom
      // editor cannot be certified clean, so leave it open as well.
      const controls: Element[] = [];
      walkDeep(document, el => { if (el.matches('input,textarea,select,[contenteditable]')) controls.push(el); });
      const dirty = controls.some(el => {
        if (el instanceof HTMLInputElement) {
          if (['hidden', 'submit', 'button', 'reset', 'image'].includes(el.type)) return false;
          if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
          if (el.type === 'file') return (el.files?.length ?? 0) > 0;
          // Let the browser normalize the authored value with the same type and
          // constraints, without copying the live input's dirty value flag.
          const baseline = document.createElement('input');
          for (const attr of el.attributes) baseline.setAttribute(attr.name, attr.value);
          baseline.value = el.getAttribute('value') ?? '';
          return el.value !== baseline.value;
        }
        if (el instanceof HTMLTextAreaElement) return el.value !== el.defaultValue;
        if (el instanceof HTMLSelectElement) {
          const options = Array.from(el.options);
          if (el.multiple) return options.some(o => o.selected !== o.defaultSelected);
          let index = options.map(o => o.defaultSelected).lastIndexOf(true);
          if (index < 0 && el.size <= 1) index = options.findIndex(o => !o.disabled && !o.closest('optgroup[disabled]'));
          return el.selectedIndex !== index;
        }
        return (el as HTMLElement).isContentEditable;
      });
      // Marked, so the background can tell edited input (the user may still confirm closing)
      // from a frame that could not be checked at all (never closed).
      if (dirty) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'Edited form controls or an editable region may contain unsaved data; preserve this tab.', 'never', {unsavedInput: true});
      return {executed: false};
    }
    case "click": {
      const el = resolveRef(String(p.ref));
      const mode = String(p.mode ?? "click");
      if (mode === "drag") return dragOnto(el, resolveRef(String(p.toRef)), p, signal);
      if (!["click", "double", "right", "hover"].includes(mode)) throw new ProtocolError("INVALID_PARAMS", `Unsupported click mode ${mode}.`);
      const modeNote = mode === "click" ? {} : { mode };
      const viaDebugger = p.trusted === true && (trustedFrame() || p.trustedFrames === true);
      const point = assertInteractable(el, true, viaDebugger) ?? clickPoint(el);
      const confirmed = p.userConfirmed as {kind?: unknown; ref?: unknown; risk?: unknown; url?: unknown; name?: unknown} | undefined;
      if (p.confirmHighRisk === true || confirmed?.kind === "highRiskClick") {
        const risk = mode === "click" || mode === "double" ? isHighRiskClick(el) : null;
        const name = risk ? accessibleName(el) : "";
        if (confirmed?.kind === "highRiskClick") {
          // A client may accept much later. Revalidate even if the setting has since changed.
          if (mode !== "click" || !risk || confirmed.risk !== risk || confirmed.ref !== p.ref
            || confirmed.url !== location.href || confirmed.name !== name || !p.confirmHighRisk)
            throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The confirmed target or page changed. Inspect it again.", "never", { executed: false });
        } else if (risk) {
          const details: Record<string, unknown> = { highRisk: risk, executed: false };
          if (mode === "click" && p.mayConfirm === true)
            details.confirm = {kind: "highRiskClick", risk, name, ref: String(p.ref), url: location.href};
          throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", `High-risk ${risk} click requires user confirmation before proceeding.`, "never", details);
        }
      }
      const unmark = highlight(el);
      const quietBefore = quietState(el);
      const changes = observeChanges(p.waitFor ? 0 : 500, signal, viaDebugger, mode === "click");
      void changes.then(unmark, unmark);
      const outcome = async () => {
        const seen = await changes;
        const quiet = quietState(el).every((value, index) => value === quietBefore[index]);
        // A toggle changes no markup: say which state the click left, so the model need not read the page again.
        const left = { ...seen, ...toggleState(el) };
        const verified = !p.waitFor && quiet && seen && seen.domChanged === false && seen.urlChanged === false ? { ...left, noEffect: true } : left;
        return { verified, quietChanged: !quiet };
      };
      const meta = (quietChanged: boolean) => ({
        ...(changes.observedMs() > 0 ? { observedMs: changes.observedMs() } : {}),
        ...(quietChanged ? { quietChanged: true } : {}),
      });
      let trustedReason: string | undefined;
      if (viaDebugger) {
        const answer = await requestTrusted(String(p.requestId ?? ""), "click", { ref:p.ref, x: point.clientX, y: point.clientY, ...modeNote }).finally(changes.delivered);
        if (answer.ok) {
          const { verified, quietChanged } = await outcome();
          return { executed: true, ...meta(quietChanged), verified: { ...verified, ...modeNote, trusted: true, ...trustedDetails(answer), ...(answer.dialog ? { dialog: answer.dialog } : {}) } };
        }
        assertTrustedFallback(answer, p, signal);
        if (!answer.ok) trustedReason = answer.reason;
      }
      // Cancellation may arrive while the background decides whether it can
      // deliver trusted input. Never revive that command as synthetic input.
      checkCancelled(p, signal);
      const base={...point,bubbles:true,cancelable:true,composed:true,button:0,detail:1};
      // A rejected pre-click check must not leave an unhandled observation when
      // the command is cancelled. The observer itself is bounded to 500ms.
      void changes.catch(() => {});
      // A real pointer event targets the deepest element under the pointer and bubbles to the ref.
      // Pages listen on that inner element (a span in a labelled wrapper) or read event.target (a td).
      // Never into a separate control nested in the ref: that is another ref.
      const under = (at: Point = point): Element => { const top = hasLayout() ? topAt(at) : null; return top && top !== el && composedContains(el, top) && ownHit(top, el) ? top : el; };
      const pointer = (type: string, init: Record<string, unknown>) =>
        under().dispatchEvent(new (type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent)(type, {...base,pointerId:1,pointerType:'mouse',isPrimary:true,...init}));
      if (mode === "hover") {
        // enter events do not bubble: like a pointer arriving from outside, enter each ancestor, outermost first.
        const chain: Element[] = [];
        for (let node: Element | null = el; node; node = composedParent(node)) chain.unshift(node);
        for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
          if (!type.endsWith("enter")) { pointer(type, { buttons: 0, detail: 0 }); continue; }
          for (const node of chain) node.dispatchEvent(new (type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent)(type, {...base,buttons:0,detail:0,bubbles:false,pointerId:1,pointerType:'mouse',isPrimary:true}));
        }
        const { verified, quietChanged } = await outcome();
        return { executed: true, ...meta(quietChanged), verified: { ...verified, ...modeNote, ...(trustedReason ? { trusted: false, trustedReason } : {}) } };
      }
      const button = mode === "right" ? 2 : 0;
      const checkTarget = (): Point => {
        try {
          resolveRef(String(p.ref), false, 'dispatch');
          return assertInteractable(el) ?? clickPoint(el);
        } catch (error) {
          throw new ProtocolError('EXECUTION_UNKNOWN',
            'Pointer events were delivered, but the target changed before the next event. Inspect the page before continuing.',
            'unsafe', { cause: error instanceof ProtocolError ? error.code : 'INTERNAL' });
        }
      };
      const press = (detail: number) => {
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
          const down=type.endsWith('down');
          const accepted = pointer(type, { button, buttons: down ? (button === 2 ? 2 : 1) : 0, pressure: down ? 0.5 : 0, detail });
          // Menus often finish their action synchronously on press. Do not send the
          // rest of the gesture to the control that has appeared underneath.
          if (mode === "click" && down && (!el.isConnected || !isRendered(el, { checkLayout: hasLayout() }))) return type;
          // The browser moves focus as mousedown's default action; a page that cancels it keeps its focus.
          if (type === "mousedown" && accepted) focusFromPointer(el);
          checkTarget();
        }
      };
      const endedAt = press(1);
      if (endedAt) {
        const observed = await changes;
        return { executed: true, ...meta(true), verified: { ...observed, endedAt, clickSkipped: true } };
      }
      const finalPoint = checkTarget();
      // Retain native activation and viewport coordinates after the final check.
      // This is still untrusted input.
      if (mode === "right") {
        under(finalPoint).dispatchEvent(new MouseEvent('contextmenu',{...base,...finalPoint,button:2,buttons:0}));
      } else {
        under(finalPoint).dispatchEvent(new MouseEvent('click',{...base,...finalPoint,buttons:0}));
        if (mode === "double") {
          checkTarget();
          press(2);
          let again = checkTarget();
          under(again).dispatchEvent(new MouseEvent('click',{...base,...again,buttons:0,detail:2}));
          again = checkTarget();
          under(again).dispatchEvent(new MouseEvent('dblclick',{...base,...again,buttons:0,detail:2}));
        }
      }
      const { verified, quietChanged } = await outcome();
      return { executed: true, ...meta(quietChanged), verified: { ...verified, ...modeNote, ...(trustedReason ? { trusted: false, trustedReason } : {}) } };
    }
    case "fill": {
      const el = resolveRef(String(p.ref));
      assertInteractable(el);
      const text = String(p.text ?? "");
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el instanceof HTMLInputElement && el.type === 'file') throw new ProtocolError('ELEMENT_NOT_INTERACTABLE','File upload is not supported by browser_fill; it cannot read a local path or choose a file.');
        if (el instanceof HTMLInputElement && el.type === 'range') {
          // A slider has no text to replace, but it holds one number: set it the way a drag would end.
          const want = text.trim(), bounds = rangeBounds(el);
          if (want === '' || !Number.isFinite(Number(want))) throw new ProtocolError('INVALID_PARAMS', `A slider takes a number from ${bounds.min} to ${bounds.max}.`);
          focusForFill(el, p, signal);
          nativeSet(el, want);
          el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          await afterInput(String(p.ref),signal);
          const matches = Number(el.value) === Number(want);
          return { executed: true, verified: { value: el.value, matches, ...(matches ? {} : bounds) } };
        }
        if (el instanceof HTMLInputElement && !INPUT_TEXT.has(el.type)) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', el.type === 'checkbox' || el.type === 'radio' ? 'browser_fill only replaces text. Use browser_select with checked for this control.' : 'browser_fill only replaces text. Use browser_click for buttons.');
        if (el.readOnly) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The field is read-only.");
        focusForFill(el, p, signal);
        if (el.readOnly) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The field became read-only during focus.");
        let usedTrusted=false, trustedResult:ReturnType<typeof trustedDetails>={};
        if(p.trusted===true && p.trustedFrames===true && (el instanceof HTMLTextAreaElement || ['text','search','tel','url','password'].includes(el.type))) {
          el.select();
          const answer=await requestTrusted(String(p.requestId??''),'text',{ref:p.ref,text});
          if(answer.ok){usedTrusted=true;trustedResult=trustedDetails(answer);}else assertTrustedFallback(answer,p,signal);
        }
        // typing: the keys one by one, for fields that listen to them (suggestions, masks, per-key validation).
        const typedReason = p.typing !== true ? undefined : usedTrusted ? "trusted" : el instanceof HTMLInputElement && !TYPED_TYPES.has(el.type) ? "type" : [...text].length > TYPE_MAX ? "length" : "";
        const from = el.value;
        if (typedReason === "") { typeText(el, text, p, signal); oweChange(el, from); }
        else if(!usedTrusted){
        // This fill sends its own change: one owed from earlier typing in the field is covered by it.
        if (owed?.el === el) { owed.off(); owed = undefined; }
        nativeSet(el, text);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: text }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        await afterInput(String(p.ref),signal);
        const value = el.value;
        const isPassword = el instanceof HTMLInputElement && el.type === "password";
        const typed = typedReason === undefined ? {} : typedReason === "" ? { typed: true } : { typed: false, typedReason };
        // A typed textarea holds its line breaks as \n, however the text wrote them.
        const matches = value === text || (typedReason === "" && value === text.replace(/\r\n?/g, "\n"));
        const formatHint = !matches && el instanceof HTMLInputElement && text.trim() && value === "" ? DATE_FORMAT_HINTS[el.type] : undefined;
        return { executed: true, verified: isPassword ? { matches, trusted:usedTrusted,...trustedResult,...typed } : { ...verificationValue(value), matches, ...(formatHint ? { formatHint } : {}), trusted:usedTrusted,...trustedResult,...typed } };
      }
      if ((el as HTMLElement).isContentEditable) {
        const host = el as HTMLElement, doc = host.ownerDocument;
        focusForFill(host, p, signal);
        if (!host.isContentEditable) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'The editor became read-only during focus.');
        // ProseMirror/TipTap/Lexical/Slate/Quill/CKEditor keep internal selection synced best with execCommand("selectAll") first.
        const isManagedEditor = host.matches('.ProseMirror, [data-lexical-editor], [data-slate-editor], .ql-editor, .ck-editor__editable, .monaco-editor')
          || !!host.closest('.ProseMirror, [data-lexical-editor], [data-slate-editor], .ql-editor, .ck-editor__editable, .monaco-editor');
        const selectedAll = isManagedEditor && typeof doc.execCommand === "function" && doc.execCommand("selectAll", false, "");
        if (!selectedAll) {
          const range = doc.createRange(); range.selectNodeContents(host);
          const selection = doc.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
        }
        // Editors such as ProseMirror, Draft or Slate update their own model from insertText.
        let usedTrusted=false, trustedResult:ReturnType<typeof trustedDetails>={};
        if(p.trusted===true&&p.trustedFrames===true){const answer=await requestTrusted(String(p.requestId??''),'text',{ref:p.ref,text});if(answer.ok){usedTrusted=true;trustedResult=trustedDetails(answer);}else assertTrustedFallback(answer,p,signal);}
        const inserted = usedTrusted || (typeof doc.execCommand === "function" && (text === "" ? doc.execCommand("delete", false) : doc.execCommand("insertText", false, text)));
        if (!inserted) {
          host.textContent = text;
          host.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: text }));
        }
        await afterInput(String(p.ref),signal);
        // An editor renders each line as its own block and may append NBSP or zero-width placeholders.
        const multiline = /[\r\n]/.test(text);
        const rawValue = multiline ? editorText(host) : host.textContent ?? "";
        const cleanValue = stripZeroWidth(rawValue).replace(/\u00a0/g, " ");
        const cleanExpected = stripZeroWidth(text).replace(/\u00a0/g, " ");
        const matches = rawValue === text || host.textContent === text || cleanValue === cleanExpected || shownLines(rawValue) === shownLines(text);
        return { executed: true, verified: { ...verificationValue(cleanValue), matches, method: inserted ? "insertText" : "replace", trusted:usedTrusted,...trustedResult, ...(p.typing === true ? { typed: false, typedReason: "editor" } : {}) } };
      }
      throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "browser_fill only works on text inputs, textareas and editable areas.");
    }
    case "select": {
      const el = resolveRef(String(p.ref));
      assertInteractable(el);
      commitTypedUnless(el);
      // A deferred change runs arbitrary page handlers synchronously.
      checkCancelled(p, signal);
      resolveRef(String(p.ref), false, "dispatch");
      assertInteractable(el);
      if (el instanceof HTMLSelectElement) {
        // Without this, a call that forgot `option` selected the empty placeholder and reported a match.
        if (p.option === undefined || p.option === null) throw new ProtocolError("INVALID_PARAMS", "browser_select on a <select> needs option (its value or visible label).");
        const opt = selectOption(el, String(p.option));
        const original = {multiple:el.multiple, value:opt.value, label:optionLabel(opt)};
        if (opt.disabled || (opt.parentElement instanceof HTMLOptGroupElement && opt.parentElement.disabled)) {
          throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The requested option is disabled.");
        }
        // Select or deselect the option itself: assigning value would pick the first option sharing that
        // value, and would clear the other choices of a multiple select.
        const selectWant = el.multiple && typeof p.checked === "boolean" ? p.checked : true;
        if (el.multiple) opt.selected = selectWant; else el.selectedIndex = opt.index;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        await afterInput(String(p.ref),signal);
        if (opt.closest("select") !== el || el.multiple !== original.multiple ||
            opt.value !== original.value || optionLabel(opt) !== original.label)
          throw new ProtocolError("EXECUTION_UNKNOWN", "The page changed the option after selection. Check the current selection before continuing.", "unsafe");
        const matches = [...el.selectedOptions].includes(opt) === selectWant;
        const shown = el.multiple && matches && selectWant ? opt : el.selectedOptions[0];
        const label = shown ? optionLabel(shown) : "";
        const selectedLabels = el.multiple ? [...el.selectedOptions].slice(0, 20).map(o => clipText(optionLabel(o), 128)) : undefined;
        return { executed: true, verified: { ...verificationValue(shown?.value ?? el.value), matches, label: clipText(label, 512), ...(label.length > 512 ? { labelTruncated: true } : {}), ...(selectedLabels ? { selected: selectedLabels, ...(el.selectedOptions.length > 20 ? { selectedTruncated: true } : {}) } : {}) } };
      }
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
        const want = p.checked ?? true;
        if (typeof want !== "boolean") throw new ProtocolError("INVALID_PARAMS", "checked must be a boolean.");
        if (el.type === "radio" && el.checked && !want) throw new ProtocolError("INVALID_PARAMS", "A selected radio cannot be cleared by clicking it. Select another radio in the group.");
        const changed = el.checked !== want;
        if (changed) el.click();
        if (changed) await afterInput(String(p.ref),signal);
        if (el.checked !== want) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The page did not accept the requested checked state.", "never", { executed: changed, checked: el.checked });
        return { executed: changed, verified: { checked: el.checked, matches: true } };
      }
      const role = roleOf(el);
      if (checkableRole(role)) {
        const want = p.checked ?? true;
        if (typeof want !== "boolean") throw new ProtocolError("INVALID_PARAMS", "checked must be a boolean.");
        const before = ariaChecked(el);
        if (before === undefined || !(el instanceof HTMLElement))
          throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The current checked state cannot be determined.");
        if ((role === "radio" || role === "menuitemradio") && before && !want)
          throw new ProtocolError("INVALID_PARAMS", "Select another radio in this group instead.");
        if (before !== want) {
          el.click();
          await afterInput(String(p.ref), signal);
        }
        const checked = ariaChecked(el);
        if (checked !== want) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE",
          "The page did not accept the requested checked state.", "never", {executed: true, checked});
        return {executed: before !== want, verified: {checked, matches: true, role}};
      }
      if (role === "listbox" || role === "combobox") {
        if (typeof p.option !== "string" || !p.option.trim())
          throw new ProtocolError("INVALID_PARAMS", "Choose an option by its label or data-value.");
        let options = ariaOptions(el, true);
        const opened = !options.length && role === "combobox" && el.getAttribute("aria-expanded") !== "true";
        if (opened) {
          if (!(el instanceof HTMLElement)) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "Cannot open this widget.");
          el.click();
          // Allow an async search popup to appear (up to ~1.5s), exiting immediately when ready.
          const waitUntil = Date.now() + 1500;
          for (let i = 0; i < 24; i++) {
            if (i) await new Promise(resolve => setTimeout(resolve, i <= 5 ? 40 : 75));
            await afterInput(String(p.ref), signal);
            options = ariaOptions(el, true);
            if (options.length || Date.now() >= waitUntil) break;
          }
        }
        if (!options.length) throw new ProtocolError("ELEMENT_NOT_INTERACTABLE",
          "No visible options belong to this widget. Inspect the open menu.", "never", {executed: opened});
        const chosen = ariaChoice(options, p.option, opened);
        const label = ariaLabel(chosen), value = chosen.getAttribute("data-value");
        if (!(chosen instanceof HTMLElement) || isDisabled(chosen) || isDisabled(el))
          throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "The requested option is disabled.", "never", {executed: opened});
        const selected = chosen.getAttribute("aria-selected") === "true";
        const want = p.checked !== false;
        if (!want && el.getAttribute("aria-multiselectable") !== "true")
          throw new ProtocolError("INVALID_PARAMS", "Only a multi-select listbox can deselect an option.", "never", {executed: opened});
        if (want !== selected) {
          checkCancelled(p, signal);
          assertInteractable(chosen);
          if (ariaChoice(ariaOptions(el, true), p.option, opened) !== chosen || ariaLabel(chosen) !== label || chosen.getAttribute("data-value") !== value)
            throw new ProtocolError("STALE_ELEMENT", "The requested option changed.", "never", {executed: opened});
          chosen.click();
          await afterInput(String(p.ref), signal);
        }
        const stillOwned = chosen.isConnected && ariaOptions(el, false).includes(chosen)
          && ariaLabel(chosen) === label && chosen.getAttribute("data-value") === value;
        // A listbox's accessible name often contains every option. An input value or
        // a selected option is direct evidence, a substring of that name is not.
        const matches = stillOwned && chosen.getAttribute("aria-selected") === String(want)
          || (want && el instanceof HTMLInputElement && el.type !== "password" && (el.value === label || el.value === value));
        return { executed: opened || want !== selected, verified: { label: clipText(label,512), matches, role } };
      }
      throw new ProtocolError("ELEMENT_NOT_INTERACTABLE", "browser_select works on select, checkbox, radio, switch, listbox and combobox elements.");
    }
    case "press": {
      // A key on another element acts on what the typed field holds: its owed change goes first. A page
      // that is not focused gets no blur when this press moves focus.
      if (p.ref) commitTypedUnless(resolveRef(String(p.ref)));
      if (p.trusted === true && (trustedFrame() || p.trustedFrames === true)) {
        // The same checks as a DOM key press run first: a real key must not reach another element.
        preparePress(p, assertInteractable);
        const changes = observeChanges(p.waitFor ? 0 : 500, signal, true);
        void changes.catch(() => {});
        const { key, modifiers } = keyOf(p);
        const answer = await requestTrusted(String(p.requestId ?? ""), "key", {ref:p.ref, key, ...(modifiers.length ? { modifiers } : {}) }).finally(changes.delivered);
        // The browser itself performs the key's default action; nothing is emulated here.
        if (answer.ok) {
          const seen = await changes;
          return { executed: true, ...(changes.observedMs() > 0 ? { observedMs: changes.observedMs() } : {}), verified: { key, ...(modifiers.length ? { modifiers } : {}), trusted: true, ...trustedDetails(answer), ...seen, ...(answer.dialog ? { dialog: answer.dialog } : {}) } };
        }
        // Do not wait 500ms on an undispatched fallback before running the synthetic press.
        changes.cancel();
        assertTrustedFallback(answer, p, signal);
        const fallbackChanges = observeChanges(p.waitFor ? 0 : 500, signal);
        void fallbackChanges.catch(() => {});
        const fallback = pressKey(p, assertInteractable) as { executed: boolean; verified: Record<string, unknown> };
        const seen = await fallbackChanges;
        return { ...fallback, ...(fallbackChanges.observedMs() > 0 ? { observedMs: fallbackChanges.observedMs() } : {}), verified: { ...fallback.verified, ...seen, trusted: false, trustedReason: answer.ok ? "" : answer.reason } };
      }
      const changes = observeChanges(p.waitFor ? 0 : 500, signal);
      void changes.catch(() => {});
      const result = pressKey(p, assertInteractable) as { executed: boolean; verified: Record<string, unknown> };
      const seen = await changes;
      return { ...result, ...(changes.observedMs() > 0 ? { observedMs: changes.observedMs() } : {}), verified: { ...result.verified, ...seen } };
    }
    case "upload": return upload(p, signal);
    case "scroll": return scroll(p);
    case "wait": return waitFor(p, signal);
    case "conditions": return {conditions:textConditions(p)};
    case "extract": return extract(p, signal);
    default: throw new ProtocolError("INVALID_PARAMS", `Unknown action ${method}`);
  }
}

/** The file input a ref stands for: itself, its label's control, the only one inside it, or the only one in its form. */
function fileInputFor(el: Element): HTMLInputElement | null {
  const file = (x: unknown): x is HTMLInputElement => x instanceof HTMLInputElement && x.type === 'file';
  if (el instanceof HTMLInputElement) return file(el) ? el : null;
  if (el instanceof HTMLLabelElement) return file(el.control) ? el.control : null;
  const inside = [...el.querySelectorAll('input[type=file]')];
  if (inside.length) return inside.length === 1 ? inside[0] as HTMLInputElement : null;
  const label = composedClosest(el, 'label') as HTMLLabelElement | null;
  if (label && file(label.control)) return label.control;
  const form = el.closest('form') ?? ((el as HTMLButtonElement).form ?? null);
  const inForm = form ? [...form.querySelectorAll('input[type=file]')] : [];
  return inForm.length === 1 ? inForm[0] as HTMLInputElement : null;
}
function accepts(input: HTMLInputElement, name: string, mime: string) {
  const tokens = input.accept.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  const lower = name.toLowerCase(), type = mime.split(';')[0]!.trim().toLowerCase();
  return !tokens.length || tokens.some(t => t === '*/*' || (t.startsWith('.') ? lower.endsWith(t) : t.endsWith('/*') ? type.startsWith(t.slice(0, -1)) : t === type));
}
/** Puts one attached file (bytes from the background, never a local path) into the input and fires its events. */
async function upload(p: P, signal: AbortSignal) {
  const el = resolveRef(String(p.ref));
  assertInteractable(el);
  const input = fileInputFor(el);
  if (!input) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'No single file input belongs to this ref. Use the file input, its label, or a button in a form with one file input.');
  if (input.disabled) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'The file input is disabled.');
  const name = String(p.name), mime = String(p.mime ?? '');
  if (!accepts(input, name, mime)) throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', `This file input accepts ${clipText(input.accept, 120)}; ${name} does not match.`);
  const dataUrl = String(p.dataUrl), comma = dataUrl.indexOf(','), body = dataUrl.slice(comma + 1);
  const bytes = dataUrl.slice(0, comma).endsWith(';base64') ? Uint8Array.from(atob(body), c => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(body));
  const file = new File([bytes], name, { type: mime });
  // A change handler may draw a preview or submit; report it like a click so a snapshot follows.
  const changes = observeChanges(500, signal);
  void changes.catch(() => {});
  const transfer = new DataTransfer();
  // A multiple input keeps what it already holds; a single one is replaced.
  if (input.multiple) for (const kept of Array.from(input.files ?? [])) transfer.items.add(kept);
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const files = Array.from(input.files ?? []).map(f => f.name);
  return { executed: true, verified: { files, size: file.size, ...await changes } };
}

/** Whether the element scrolls up and down. A horizontal carousel computes overflow-y:auto too and often
 * overflows by a few pixels (a hidden scroll bar); that is not a vertical scroller. The body scrolls
 * on its own only when the root's overflow is not visible; otherwise its overflow is the viewport's. */
const scrollsVertically = (el: Element) => {
  const extra = el.scrollHeight - el.clientHeight;
  if (extra <= 1) return false;
  const style = getComputedStyle(el);
  if (!/auto|scroll|overlay/.test(style.overflowY)) return false;
  if (el === document.body && getComputedStyle(document.documentElement).overflowY === "visible") return false;
  return !(/auto|scroll|overlay/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && extra < 32);
};
const scrollsHorizontally = (el: Element) => {
  const extra = el.scrollWidth - el.clientWidth;
  if (extra <= 1) return false;
  const style = getComputedStyle(el);
  if (!/auto|scroll|overlay/.test(style.overflowX)) return false;
  if (el === document.body && getComputedStyle(document.documentElement).overflowX === "visible") return false;
  return true;
};
const docCanScroll = (doc: HTMLElement, horizontal: boolean) => {
  const overflows = horizontal ? doc.scrollWidth > doc.clientWidth + 1 : doc.scrollHeight > doc.clientHeight + 1;
  if (!overflows) return false;
  const ov = horizontal ? getComputedStyle(doc).overflowX : getComputedStyle(doc).overflowY;
  return !/hidden|clip/.test(ov);
};
/** What can actually move: the ref (or its nearest scrollable ancestor), the document, or — when the
 * document itself cannot scroll, as in an app shell — the largest scrollable area on screen. */
function scrollTarget(p: P, horizontal = false): { el: HTMLElement; target: "document" | "ancestor" | "region" } {
  const doc = (document.scrollingElement ?? document.documentElement) as HTMLElement;
  const canScroll = horizontal ? scrollsHorizontally : scrollsVertically;
  const docOverflows = docCanScroll(doc, horizontal);
  if (p.ref) {
    const start = resolveRef(String(p.ref));
    if (canScroll(start)) return { el: start as HTMLElement, target: "region" };
    for (let node = composedParent(start); node && node !== document.body && node !== document.documentElement; node = composedParent(node))
      if (canScroll(node)) return { el: node as HTMLElement, target: "ancestor" };
    return { el: pageScroller(doc, horizontal), target: "document" };
  }
  if (docOverflows) return { el: doc, target: "document" };
  if (pageScroller(doc, horizontal) !== doc) return { el: document.body, target: "document" };
  let best: HTMLElement | null = null, bestArea = 0, inspected = 0;
  walkDeep(document, el => {
    if (inspected >= 5000 || !(el instanceof HTMLElement) || el === document.body || el === document.documentElement) return;
    inspected++;
    if (!canScroll(el)) return;
    const r = el.getBoundingClientRect();
    const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (area > bestArea) { best = el; bestArea = area; }
  });
  return best ? { el: best, target: "region" } : { el: doc, target: "document" };
}
/** The element that scrolls the page: the document, or the body when the root is overflow:hidden and
 * the body holds the scroll bar. */
const pageScroller = (doc: HTMLElement, horizontal = false): HTMLElement =>
  docCanScroll(doc, horizontal) || !document.body || !(horizontal ? scrollsHorizontally : scrollsVertically)(document.body) ? doc : document.body;
function scroll(p: P) {
  const horizontal = p.direction === "left" || p.direction === "right";
  const { el, target } = scrollTarget(p, horizontal);
  if (horizontal) {
    const before = el.scrollLeft, page = el.clientWidth * 0.8;
    if (p.direction === "left") el.scrollBy({ left: -page, behavior: 'instant' });
    else el.scrollBy({ left: page, behavior: 'instant' });
    return Promise.resolve({ executed: true, verified: { scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, atStart: el.scrollLeft <= 0, atEnd: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1, moved: el.scrollLeft !== before, target } });
  }
  const before = el.scrollTop;
  const page = el.clientHeight * 0.8;
  switch (p.direction) {
    case "up": el.scrollBy({ top: -page, behavior: 'instant' }); break;
    case "down": el.scrollBy({ top: page, behavior: 'instant' }); break;
    case "top": el.scrollTo({ top: 0, behavior: 'instant' }); break;
    case "bottom": el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); break;
    default: throw new ProtocolError("INVALID_PARAMS", "direction must be up, down, top, bottom, left or right");
  }
  // `moved:false` with atEnd means the end was already reached, not that more content is hidden.
  return Promise.resolve({ executed: true, verified: { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, atStart:el.scrollTop<=0, atEnd:el.scrollTop+el.clientHeight>=el.scrollHeight-1, moved: el.scrollTop !== before, target } });
}
