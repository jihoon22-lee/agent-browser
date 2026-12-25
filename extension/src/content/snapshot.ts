import { ariaChecked, checkableRole, optionLabel } from "./choices";
import { accessibleName, composedClosest, composedParent, createStyleCache, deepActiveElement, isInteractive, isPointerTarget, isRendered, rangeBounds, roleOf, walkDeep, type NameCache } from "./dom";
import { baselineOf, refResolves, registerTable, RefTable, tableOfRef, type BaselineEntry } from "./refs";
import { clipText, safeRange, safeSlice } from "./text";
import { recordRoot, recordObservation, type RecordObservation } from './record-context';

export type SnapElement = { ref: string; role: string; name: string; tag: string; value?: string; min?: string; max?: string; step?: string; checked?: boolean; disabled?: boolean; options?: string[]; href?: string; opensNewTab?: boolean; inShadow?: boolean; state?: string[]; context?: string; change?: "added" | "changed" };
export type TextSlice = { content: string; totalChars: number; offset: number; returnedChars: number; truncated: boolean; nextOffset: number | null };
/** What changed since an earlier snapshot of this document. Counts cover the whole frame; `removed`
 * names up to 20 removed elements that snapshot listed, by the ref the model holds. */
export type FrameDiff = { since: number; added: number; changed: number; unchanged: number; removed: Array<{ ref: string; role: string; name: string }>; removedTotal: number };
/** `carried` (for the extension, not the model) names the earlier snapshots whose refs a diff reported as still valid. */
export type FrameSnapshot = { frameId: number; url: string; title: string; text: TextSlice; elements: SnapElement[]; elementsTruncated: boolean; elementsTotal: number; elementsOffset: number; elementsNextOffset: number | null; limits: string[]; query?: string; diff?: FrameDiff; carried?: number[] };

/** Lines added or removed between two page texts, as "+ line" and "- line". Lines both texts share
 * are left out, even if they moved: the result is bounded by what changed, not by the page. */
export function diffLines(before: string, after: string): string {
  const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
  const counts = (list: string[]) => { const map = new Map<string, number>(); for (const line of list) map.set(line, (map.get(line) ?? 0) + 1); return map; };
  const a = lines(before), b = lines(after);
  const unmatched = (list: string[], other: Map<string, number>) => list.filter(line => {
    const left = other.get(line) ?? 0;
    if (left > 0) { other.set(line, left - 1); return false; }
    return true;
  });
  const removed = unmatched(a, counts(b)), added = unmatched(b, counts(a));
  return [...removed.map(line => `- ${line}`), ...added.map(line => `+ ${line}`)].join("\n");
}

/** FNV-1a, fed piece by piece: a baseline keeps a number per element, not its text, and building it
 * allocates no strings. */
const FNV_SEED = 0x811c9dc5;
const mixCode = (h: number, code: number) => Math.imul(h ^ code, 0x01000193);
function mix(h: number, text: string): number {
  for (let i = 0; i < text.length; i++) h = mixCode(h, text.charCodeAt(i));
  return mixCode(h, 0xffff);
}
/** The first `limit` characters of an element's text, runs of whitespace counted as one: text nodes are
 * read only until there are enough, so a large table or card costs no more than a button. */
function mixLeadingText(h: number, el: Element, limit: number): number {
  let count = 0, space = false, walker: TreeWalker | undefined;
  const first = el.firstChild;
  if (!first) return h;
  let node: Node | null = !first.nextSibling && first.nodeType === Node.TEXT_NODE ? first
    : (walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)).nextNode();
  for (; node && count < limit; node = walker ? walker.nextNode() : null) {
    const text = (node as Text).data;
    for (let i = 0; i < text.length && count < limit; i++) {
      const code = text.charCodeAt(i), blank = code <= 32 || code === 0xa0;
      if (blank && space) continue;
      space = blank; count++;
      h = mixCode(h, blank ? 32 : code);
    }
  }
  return h;
}
const PRINTED_ATTRIBUTES = new Set(["role", "aria-label", "aria-labelledby", "title", "placeholder", "alt", "href", "target", "type", "aria-expanded", "aria-selected",
  "aria-pressed", "aria-checked", "aria-current", "aria-required", "aria-readonly", "aria-invalid", "aria-valuetext", "aria-valuenow", "aria-disabled", "readonly", "required", "min", "max", "step"]);
/** What a snapshot would show of an element, cheaply: its own label, value, checked and states. A
 * label elsewhere (aria-labelledby, <label for>) is not read; a ref bound to it goes stale instead.
 * Only the attributes the element has are read; their order does not matter. */
function fingerprint(el: Element, pointer: boolean, focused: Element | null, disabled: boolean): number {
  // The tag is not hashed: a baseline compares the same element, whose tag cannot change.
  let h = mixCode(FNV_SEED, (pointer ? 1 : 0) | (el === focused ? 2 : 0) | (disabled ? 4 : 0));
  if (el instanceof HTMLInputElement) h = mix(h, el.type === "password" ? "" : el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
  else if (el instanceof HTMLTextAreaElement) h = mix(h, el.value);
  else if (el instanceof HTMLSelectElement) {
    for (const option of el.selectedOptions) h = mix(mix(h, option.value), optionLabel(option));
    h = mixCode(h, el.options.length);
    // A change to an unselected label is visible in the displayed list too.
    for (let i = 0; i < Math.min(20, el.options.length); i++) h = mix(h, optionLabel(el.options[i]!));
  }
  let attributes = 0;
  if (el.hasAttributes()) {
    const list = el.attributes;
    for (let i = 0; i < list.length; i++) {
      const attribute = list[i]!;
      if (PRINTED_ATTRIBUTES.has(attribute.name)) attributes = (attributes + mix(mix(FNV_SEED, attribute.name), attribute.value)) | 0;
    }
  }
  h = mixCode(h, attributes);
  return mixLeadingText(h, el, 160) >>> 0;
}
/** Elements and text kept per snapshot for `since`. A larger page is read in full instead. */
const BASELINE_ELEMENTS = 10_000, BASELINE_TEXT = 1_000_000;
const REMOVED_LISTED = 20;

export function sliceText(full: string, offset: number, maxChars: number): TextSlice {
  // The reported offset and nextOffset are the positions actually cut, so pages join into the original.
  const { start, end } = safeRange(full, offset, offset + maxChars);
  const content = full.slice(start, end);
  return { content, totalChars: full.length, offset: start, returnedChars: content.length, truncated: end < full.length, nextOffset: end < full.length ? end : null };
}

export function pageText(doc: Document): string {
  return readPage(doc).text;
}

function readPage(doc: Document, checkShadows = true) {
  const body = doc.body;
  let hasShadow = false;
  if (!body) return { text: "", hasShadow };
  const plain = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element) || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(node.tagName) || !isRendered(node, { checkLayout: false })) return "";
    // Native innerText preserves rendered whitespace. jsdom has no innerText.
    return (node as HTMLElement).innerText ?? [...node.childNodes].map(plain).join("");
  };
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  const base = plain(body), parts = [base];
  function shadows(root: Document | ShadowRoot, ancestorText: string) {
    // Normalized once per root, and only if it holds a shadow host: not once per chunk per host.
    let padded: string | undefined;
    const ancestors = () => padded ??= ` ${normalize(ancestorText)} `;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const host = node as Element;
      if (!host.shadowRoot) continue;
      hasShadow = true;
      if (!isRendered(host, { checkLayout: false })) continue;
      const chunks = [...host.shadowRoot.childNodes].map(plain).filter((text) => normalize(text));
      // Some renderers include shadow text in an ancestor's innerText. Compare
      // only against ancestors, so identical independent shadow roots stay distinct.
      for (const chunk of chunks) if (!ancestors().includes(` ${normalize(chunk)} `)) parts.push(chunk);
      shadows(host.shadowRoot, `${ancestorText}\n${chunks.join("\n")}`);
    }
  }
  if (checkShadows) shadows(doc, base);
  return { text: parts.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), hasShadow };
}

export const MAX_SNAPSHOT_CHARS = 32768;
/** OpenCode drops a one-line tool result above its output limit, so budgets are UTF-8 bytes, not characters. */
export const MAX_SNAPSHOT_BYTES = 24_000;
const encoder = new TextEncoder();
export const utf8Bytes = (value: string) => encoder.encode(value).length;

const RANGE_ROLES = new Set(["slider", "spinbutton", "progressbar", "scrollbar", "meter"]);
export function stateOf(el: Element): string[] {
  const states: string[] = [], aria = (name: string) => el.getAttribute(name);
  if (aria("aria-expanded") === "true") states.push("expanded"); else if (aria("aria-expanded") === "false") states.push("collapsed");
  if (aria("aria-selected") === "true") states.push("selected");
  if (aria("aria-pressed") === "true") states.push("pressed");
  if (aria("aria-checked") === "mixed") states.push("mixed");
  const current = aria("aria-current"); if (current && current !== "false") states.push("current");
  if ((el as HTMLInputElement).required || aria("aria-required") === "true") states.push("required");
  if ((el as HTMLInputElement).readOnly || aria("aria-readonly") === "true") states.push("readonly");
  if (aria("aria-invalid") === "true") states.push("invalid");
  if (deepActiveElement(el.ownerDocument) === el) states.push("focused");
  return states;
}

/** Builds an O(K * D) ancestor hit map for a look-alike group: an ancestor with count === 1 holds only
 * this control and none of its look-alikes. */
function ancestorCounts(group: Element[]): Map<Element, number> {
  const counts = new Map<Element, number>();
  for (const member of group) {
    const body = member.ownerDocument.body;
    for (let parent = composedParent(member); parent && parent !== body; parent = composedParent(parent)) {
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
  }
  return counts;
}

/** The largest ancestor that holds this control but none of its look-alikes: the row or card,
 * whatever markup the site uses. */
function contextRoot(el: Element, counts: Map<Element, number>): Element | null {
  let best: Element | null = null;
  for (let parent = composedParent(el); parent && parent !== el.ownerDocument.body; parent = composedParent(parent)) {
    if ((counts.get(parent) ?? 0) > 1) break;
    best = parent;
  }
  return best;
}
const contextText = (root: Element) => clipText(((root as HTMLElement).innerText ?? root.textContent ?? "").replace(/\s+/g, " ").trim(), 80);

const fold = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
/** The row or item a control belongs to, so "A-1002" finds the button in that row. Each row is read
 * once per snapshot. Without a row element, only a small parent counts: a large one (main, form)
 * would make every control inside it match. */
/** The words a person sees in a row: no script, style or hidden text, cells and blocks kept apart by
 * a space, and words split by inline tags (<mark>A-10</mark>02) kept together. */
const SKIP = "script,style,template,noscript,[hidden]";
const BREAK = "td,th,tr,li,div,p,br,section,article,header,footer,h1,h2,h3,h4,h5,h6,dt,dd,[role=cell],[role=gridcell],[role=row]";
export function renderedText(root: Element, o: { limit: number; skipUndisplayed: boolean } = { limit: 600, skipUndisplayed: false }): string {
  let text = "";
  const skipped = (el: Element) => el.matches(SKIP) || (o.skipUndisplayed && getComputedStyle(el).display === "none");
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    // Rejecting an element skips its whole subtree.
    acceptNode: node => node.nodeType === Node.ELEMENT_NODE && skipped(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  // A row longer than the default limit is cut at 300 characters anyway; stop reading early.
  for (let node = walker.nextNode(); node && text.length < o.limit; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue ?? "";
    else if ((node as Element).matches(BREAK)) text += " ";
  }
  return text.replace(/\s+/g, " ").trim();
}
function rowText(el: Element, rows: Map<Element, string>, records: Map<Element,RecordObservation>, compactQuery: string, inShadow: boolean, prefilter: boolean): string {
  const row = composedClosest(el, "tr,li,[role=row],[role=listitem],article");
  const candidate = row ?? composedParent(el);
  if (!candidate || candidate === el.ownerDocument.body || candidate === el.ownerDocument.documentElement) return "";
  let text = rows.get(candidate);
  if (text === undefined) {
    // A necessary (not sufficient) match test avoids a tree walk for unrelated cards.
    // Remove whitespace on both sides because block/cell boundaries insert spaces.
    // Omitted nodes or open shadow roots make light-DOM textContent incomplete, so bypass the shortcut then.
    const hasShadow = inShadow || Boolean(candidate.shadowRoot);
    if (prefilter && !(candidate.textContent ?? '').toLowerCase().replace(/\s/g,'').includes(compactQuery) && !candidate.querySelector(SKIP)) {
      rows.set(candidate,''); return '';
    }
    const full = (row || hasShadow) ? recordObservation(candidate,records).search : renderedText(candidate);
    text = row || full.length <= 300 ? clipText(full, 300) : "";
    rows.set(candidate, text);
  }
  return text;
}

/** Up to 300 characters of a matching line, centred on the first match so it is always shown. */
function aroundMatch(line: string, query: string): string {
  const collapsed = line.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 300) return collapsed;
  const at = Math.max(0, collapsed.toLowerCase().indexOf(query));
  const start = Math.max(0, Math.min(at - 100, collapsed.length - 298));
  return `${start > 0 ? "…" : ""}${safeSlice(collapsed, start, start + 298)}${start + 298 < collapsed.length ? "…" : ""}`;
}

/** Discover controls and shadow hosts together. On ordinary pages the text
 * pass then needs only body.innerText, without another full document walk. */
function snapshotControls(checkLayout: boolean, limits: Set<string>) {
  const styleCache = createStyleCache();
  const visibility = { checkVisibilityCSS: true };
  const controls: { el: Element; pointer: boolean; inShadow: boolean }[] = [];
  let encounteredShadow = false;
  // A style read for pruning is needed by the immediately following
  // pointer check. Retain only the current row while traversing a large list.
  let currentStyle: CSSStyleDeclaration | undefined;
  const skipSubtree = (el: Element) => {
    currentStyle = undefined;
    if ((el as HTMLElement).hidden) return true;
    // Leaf visibility is checked at the point of use. A leaf has no subtree to prune.
    if (!el.firstElementChild && !el.shadowRoot) {
      const tag = el.tagName;
      if (tag !== "CANVAS" && tag !== "EMBED" && tag !== "OBJECT") return false;
    }
    currentStyle = getComputedStyle(el);
    return currentStyle.display === "none";
  };
  walkDeep(document, (el, inShadow) => {
    if (!encounteredShadow && el.shadowRoot) encounteredShadow = true;
    const tag = el.tagName;
    if (tag === "CANVAS") limits.add("canvas-content-not-readable");
    if ((tag === "EMBED" || tag === "OBJECT") && /pdf/i.test(el.getAttribute("type") ?? "")) limits.add("embedded-content-not-readable");
    const interactive = isInteractive(el);
    const isTable = !interactive && (tag === "TABLE" || (el.hasAttribute("role") && el.matches('[role="table"],[role="grid"]')));
    const pointer = !interactive && !isTable && isPointerTarget(el, styleCache, currentStyle);
    if (!interactive && !isTable && !pointer) return;
    // Chrome checks both box generation and CSS visibility in one operation. Avoid
    // materializing DOMRectLists and retaining styles for every unlisted control.
    const shownInLayout = checkLayout && typeof el.checkVisibility === "function"
      ? el.checkVisibility(visibility)
      : isRendered(el, { checkLayout, cache: styleCache });
    if (!shownInLayout) return;
    controls.push({ el, inShadow, pointer });
  }, false, skipSubtree);
  return { controls, encounteredShadow };
}

export function takeSnapshot(o: { snapshotId: number; frameId: number; maxChars: number; offset: number; checkLayout: boolean; maxElements?: number; elementOffset?: number; query?: string; since?: number; includeText?: boolean }): FrameSnapshot {
  // `since` names an earlier snapshot of this frame: only what changed since then is listed.
  const base = typeof o.since === "number" ? baselineOf(o.since, o.frameId) : undefined;
  const query = !base && o.query ? clipText(fold(o.query), 80) : "";
  const compactQuery = query.replace(/\s/g, "");
  const matches = (field: unknown) => typeof field === "string" && fold(field).includes(query);
  const rows = new Map<Element, string>();
  const records = new Map<Element, RecordObservation>();
  const names: NameCache = new WeakMap();
  const max = Math.max(1, Math.min(o.maxElements ?? 150, 150));
  const offset = Math.max(0, Math.floor(o.elementOffset ?? 0));
  // Registered when done, so the snapshot it is compared with cannot be evicted while reading.
  const table = new RefTable(o.snapshotId, o.frameId, offset);
  const elements: SnapElement[] = [];
  const nodes: Element[] = [];
  const contexts: string[] = [];
  const limits = new Set<string>();
  if (typeof o.since === "number" && !base) limits.add("since-unavailable");
  const clip = (value: string, size: number) => {
    if (value.length > size) { limits.add("element-fields-truncated"); return clipText(value, size); }
    return value;
  };
  const { controls, encounteredShadow } = snapshotControls(o.checkLayout, limits);
  const skipText = o.includeText === false && !base;
  const { text: page, hasShadow } = skipText ? { text: "", hasShadow: true } : readPage(document, encounteredShadow);
  // A nested shadow host can supply a sibling's row label. A Greek sigma's case
  // also depends on word boundaries added by rendered blocks.
  const prefilter = !hasShadow && !/[ςσ]/.test(compactQuery);
  // In plain light DOM a row can only add whitespace to its textContent. Test the whole
  // document once for a miss. Nested exclusions and shadow slots can join unrelated
  // fragments, so keep their per-row checks. Labels, values and links still match.
  const searchRows = !query || !prefilter || !document.body
    || Boolean(document.body.querySelector(`:scope * :is(${SKIP})`))
    || (document.body.textContent ?? "").toLowerCase().replace(/\s/g, "").includes(compactQuery);
  // For a plain leaf button there is no other name or value if there
  // are no labels and neither the DOM nor rendered page contains the query.
  // Keep both checks: CSS can transform text and a label may live elsewhere.
  const pageMiss = !!query && prefilter && !skipText && !!page
    && !page.toLowerCase().replace(/\s/g, "").includes(compactQuery);
  const skipPlainButtons = o.checkLayout && !searchRows && pageMiss && !document.querySelector("label");
  if (base && base.text === null) limits.add("since-text-unavailable");
  // A query keeps only the lines that mention it, so a long page costs only what was asked for.
  // A diff keeps only the lines added or removed since the earlier snapshot.
  const fullText = skipText ? ""
    : base ? (base.text === null ? page : diffLines(base.text, page))
    : pageMiss ? ""
    : query ? page.split("\n").filter(line => fold(line).includes(query)).map(line => aroundMatch(line, query)).join("\n")
    : page;
  // Null marks counted but unpublished controls. Keep removal metadata only
  // for refs the model received, without retaining or dereferencing DOM nodes.
  const known = new WeakMap<Element, BaselineEntry | null>();
  const entries = new Set<BaselineEntry>(), shown: BaselineEntry[] = [];
  let visible = 0;
  const seen = new Set<BaselineEntry>(), carried = new Set<string>();
  const counts = { added: 0, changed: 0, unchanged: 0 };
  const focused = deepActiveElement(document);
  // Check disabled states for fingerprints and output, with its inert/aria-disabled walk done once per ancestor for the whole snapshot.
  const disabledMarks = new Map<Element, boolean>();
  const disabledAbove = (node: Element | null): boolean => {
    if (!node) return false;
    let marked = disabledMarks.get(node);
    if (marked === undefined) {
      marked = node.hasAttribute("inert") || node.getAttribute("aria-disabled") === "true" || disabledAbove(composedParent(node));
      disabledMarks.set(node, marked);
    }
    return marked;
  };

  const text = sliceText(fullText, o.offset, Math.min(o.maxChars, 20000));
  // JSON escaping can make a character several times larger on the wire.
  let encodedText = JSON.stringify(text);
  while (encodedText.length > MAX_SNAPSHOT_CHARS / 2 || utf8Bytes(encodedText) > MAX_SNAPSHOT_BYTES / 2) {
    Object.assign(text, sliceText(fullText, o.offset, Math.max(1, Math.floor(text.returnedChars * .8))));
    encodedText = JSON.stringify(text);
    limits.add("snapshot-size-limited");
  }
  const result: FrameSnapshot = {
    frameId: o.frameId, url: clip(location.href, 2048), title: clip(document.title, 256), text,
    elements, elementsTruncated: false, elementsTotal: 0, elementsOffset: offset, elementsNextOffset: null, limits: [],
  };
  let budgetFull = false;
  const header = JSON.stringify(result);
  let usedChars = header.length, usedBytes = utf8Bytes(header);
  // A PDF or image tab is a viewer around content the DOM does not hold.
  if (document.contentType && !/^text\/|html|xml/i.test(document.contentType)) limits.add("document-content-not-readable");
  controls.forEach(({ el, inShadow, pointer }) => {
    if (++visible < BASELINE_ELEMENTS) known.set(el, null);
    let change: SnapElement["change"], print: number | undefined;
    if (base) {
      const was = base.known.get(el);
      if (was) {
        seen.add(was);
        print = fingerprint(el, pointer, focused, el.matches(":disabled") || disabledAbove(el));
        if (was.print === print && refResolves(was.ref)) {
          known.set(el, was);
          entries.add(was);
          carried.add(was.ref);
          counts.unchanged++;
          return;
        }
      }
      change = was ? "changed" : "added";
      if (was === null) limits.add("since-unshown-added");
      counts[change]++;
    }
    // Match only what a snapshot would show: a password value must not become a search oracle.
    let name: string | undefined;
    if (query) {
      if (skipPlainButtons && !inShadow && el instanceof HTMLButtonElement
        && !el.hasAttributes() && !el.firstElementChild && !el.shadowRoot) return;
      const fullName = accessibleName(el, false, Infinity, names);
      const shownValue = el instanceof HTMLInputElement && el.type === "password" ? ""
        : el instanceof HTMLSelectElement ? [...el.selectedOptions].map(optionLabel).join(" ") || el.value
        : (el as HTMLInputElement).value;
      if (!(matches(fullName) || matches(shownValue) || matches((el as HTMLAnchorElement).href) || (searchRows && matches(rowText(el, rows, records, compactQuery, inShadow, prefilter))))) return;
      name = clip(fullName, 80);
    }
    const index = result.elementsTotal++;
    if (index < offset || elements.length >= max || budgetFull) return;
    const e: SnapElement = { ref: "", role: clip(pointer ? "clickable" : roleOf(el), 80), name: name ?? accessibleName(el,false,80,names), tag: clip(el.tagName.toLowerCase(), 80) };
    if (inShadow) e.inShadow = true;
    if (el instanceof HTMLInputElement) {
      if (el.type === "checkbox" || el.type === "radio") e.checked = el.checked;
      else if (el.type !== "password") e.value = clip(el.value, 512);
      if (el.type === "range") { const b = rangeBounds(el); e.min = clip(b.min, 40); e.max = clip(b.max, 40); if (b.step) e.step = clip(b.step, 40); }
    }
    if (el instanceof HTMLTextAreaElement) e.value = clip(el.value, 512);
    if (el instanceof HTMLSelectElement) {
      e.value = clip(el.multiple ? [...el.selectedOptions].map(optionLabel).join(", ") : (el.selectedOptions[0] ? optionLabel(el.selectedOptions[0]) : ""), 512);
      if (el.options.length > 20) limits.add("element-fields-truncated");
      e.options = Array.from({length:Math.min(20, el.options.length)}, (_, i) => clip(optionLabel(el.options[i]!), 128));
      while (JSON.stringify(e.options).length > 2048) { e.options.pop(); limits.add("element-fields-truncated"); }
    }
    if (e.checked === undefined && (el.hasAttribute("aria-checked") || checkableRole(e.role))) {
      const checked = ariaChecked(el);
      if (checked !== undefined) e.checked = checked;
    }
    if (!(el instanceof HTMLInputElement) && RANGE_ROLES.has(e.role)) {
      const value = el.getAttribute("aria-valuetext") ?? el.getAttribute("aria-valuenow");
      if (value) e.value = clip(value, 80);
    }
    const state = stateOf(el);
    if (state.length) e.state = state;
    if (el.matches(":disabled") || disabledAbove(el)) e.disabled = true;
    if (el instanceof HTMLAnchorElement) {
      e.href = clip(el.href, 2048);
      if (el.target === "_blank") e.opensNewTab = true;
    }
    if (change) e.change = change;
    // Reserve space for refs, pagination numbers and limit flags before admitting
    // another item. The cursor stays on that item when the aggregate budget fills.
    // Reserve room for the ref (~16 chars) and the separator before admitting another item.
    const encoded = JSON.stringify(e);
    const itemBytes = utf8Bytes(encoded) + 24;
    if (usedChars + encoded.length + 24 > MAX_SNAPSHOT_CHARS - 1024 || usedBytes + itemBytes > MAX_SNAPSHOT_BYTES - 1024) {
      budgetFull = true; limits.add("snapshot-size-limited"); return;
    }
    usedChars += encoded.length + 24; usedBytes += itemBytes;
    print ??= fingerprint(el, pointer, focused, !!e.disabled);
    const root = recordRoot(el);
    e.ref = table.add(el, records, names, root);
    contexts.push(root ? recordObservation(root, records).text : "");
    const entry = { print, ref: e.ref, role: e.role, name: e.name };
    known.set(el, entry);
    entries.add(entry);
    elements.push(e); nodes.push(el); shown.push(entry);
  });
  if (base) {
    const removed = base.entries.filter(entry => !seen.has(entry));
    result.diff = { since: o.since!, ...counts, removedTotal: removed.length,
      removed: removed.slice(0, REMOVED_LISTED).map(entry => ({ ref: entry.ref, role: entry.role, name: entry.name })) };
    // Refs reported as still valid stay resolvable while this snapshot is kept.
    for (const ref of carried) { const owner = tableOfRef(ref); if (owner) table.carried.add(owner); }
    if (table.carried.size) result.carried = [...table.carried].map(owner => owner.snapshotId);
  }
  // Repeated controls ("취소" per row) are indistinguishable without their row or card.
  const key = (e: SnapElement) => `${e.role}\u0000${e.name}`;
  const groups = new Map<string, Element[]>();
  elements.forEach((e, i) => {
    const k = key(e);
    let group = groups.get(k);
    if (!group) { group = []; groups.set(k, group); }
    group.push(nodes[i]!);
  });
  const groupCounts = new Map<string, Map<Element, number>>();
  elements.forEach((e, i) => {
    const groupKey = key(e);
    const group = groups.get(groupKey)!;
    let context = contexts[i]!;
    if (!context && group.length > 1) {
      let countsMap = groupCounts.get(groupKey);
      if (!countsMap) { countsMap = ancestorCounts(group); groupCounts.set(groupKey, countsMap); }
      const root = contextRoot(nodes[i]!, countsMap);
      if (root) {
        context = contextText(root);
        // What the model was shown is what the ref means: bind it to the ancestor this context came from.
        if (context && context !== e.name) table.bindContext(e.ref, root, records);
      }
    }
    if (context && context !== e.name) e.context = clip(context, 80);
  });
  if (query) { result.query = query; if (!result.elementsTotal && !fullText) limits.add("query-no-match"); }
  if (elements.length && utf8Bytes(JSON.stringify(result)) > MAX_SNAPSHOT_BYTES - 512) {
    let lo = 0, hi = elements.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const probe = { ...result, elements: elements.slice(0, mid) };
      if (utf8Bytes(JSON.stringify(probe)) <= MAX_SNAPSHOT_BYTES - 512) lo = mid; else hi = mid - 1;
    }
    // Guarantee forward pagination progress: when elements exist at this offset, keep at least the first
    // element (trimming its verbose fields if necessary) so elementsNextOffset is strictly > offset.
    if (lo === 0 && elements.length > 0) {
      const first = elements[0]!;
      delete first.context;
      delete first.options;
      if (first.href && first.href.length > 160) first.href = clip(first.href, 160);
      if (first.value && first.value.length > 120) first.value = clip(first.value, 120);
      if (first.name.length > 120) first.name = clip(first.name, 120);
      if (utf8Bytes(JSON.stringify({ ...result, elements: [first] })) > MAX_SNAPSHOT_BYTES - 512 && result.text.content.length > 256) {
        const nextLen = Math.max(256, Math.floor(result.text.content.length / 2));
        const clipped = clip(result.text.content, nextLen);
        result.text = {
          ...result.text,
          content: clipped,
          returnedChars: clipped.length,
          truncated: true,
          nextOffset: result.text.offset + clipped.length < result.text.totalChars ? result.text.offset + clipped.length : null,
        };
      }
      lo = 1;
    }
    // Refs cut here were never shown: a later diff must not treat them as known.
    for (let i = lo; i < shown.length; i++) {
      known.set(nodes[i]!, null);
      entries.delete(shown[i]!);
    }
    elements.length = lo;
    nodes.length = lo;
    shown.length = lo;
    table.keep(lo);
    limits.add("snapshot-size-limited");
  }
  const next = offset + elements.length;
  result.elementsTruncated = next < result.elementsTotal;
  result.elementsNextOffset = result.elementsTruncated ? next : null;
  if (!query && !base) table.nextOffset = result.elementsNextOffset;
  result.limits = [...limits];
  if (visible < BASELINE_ELEMENTS) table.baseline = { known, entries: [...entries], text: !skipText && page.length <= BASELINE_TEXT ? page : null };
  registerTable(table);
  return result;
}
