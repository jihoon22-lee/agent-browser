import { accessibleName, composedClosest, composedContains, composedParent, createStyleCache, deepActiveElement, isDisabled, isInteractive, isPointerTarget, isRendered, rangeBounds, roleOf, walkDeep, type NameCache, type StyleCache } from "./dom";
import { baselineOf, keepSide, refResolves, registerTable, RefTable, SIDE_REFS, sideTable, tableOfRef, type BaselineEntry } from "./refs";
import { clipText, safeRange, safeSlice } from "./text";
import { recordText, recordObservation, type RecordObservation } from './record-context';
import { nextChange, pageQuiet } from "./observe";

export type SnapElement = { ref: string; role: string; name: string; tag: string; value?: string; min?: string; max?: string; step?: string; checked?: boolean; disabled?: boolean; options?: string[]; href?: string; inShadow?: boolean; state?: string[]; context?: string; change?: "added" | "changed" };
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
  "aria-pressed", "aria-checked", "aria-current", "aria-required", "aria-readonly", "aria-invalid", "aria-valuetext", "aria-valuenow", "aria-disabled", "readonly", "required"]);
/** What a snapshot would show of an element, cheaply: its own label, value, checked and states. A
 * label elsewhere (aria-labelledby, <label for>) is not read; a ref bound to it goes stale instead.
 * Only the attributes the element has are read; their order does not matter. */
function fingerprint(el: Element, pointer: boolean, focused: Element | null, disabled: boolean): number {
  // The tag is not hashed: a baseline compares the same element, whose tag cannot change.
  let h = mixCode(FNV_SEED, (pointer ? 1 : 0) | (el === focused ? 2 : 0) | (disabled ? 4 : 0));
  if (el instanceof HTMLInputElement) h = mix(h, el.type === "password" ? "" : el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
  else if (el instanceof HTMLTextAreaElement) h = mix(h, el.value);
  else if (el instanceof HTMLSelectElement) { for (const option of el.selectedOptions) h = mix(h, option.value); h = mixCode(h, el.options.length); }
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
  const body = doc.body;
  if (!body) return "";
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
    for (const host of root.querySelectorAll("*")) {
      if (!host.shadowRoot || !isRendered(host, { checkLayout: false })) continue;
      const chunks = [...host.shadowRoot.childNodes].map(plain).filter((text) => normalize(text));
      // Some renderers include shadow text in an ancestor's innerText. Compare
      // only against ancestors, so identical independent shadow roots stay distinct.
      for (const chunk of chunks) if (!ancestors().includes(` ${normalize(chunk)} `)) parts.push(chunk);
      shadows(host.shadowRoot, `${ancestorText}\n${chunks.join("\n")}`);
    }
  }
  shadows(doc, base);
  return parts.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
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

/** The largest ancestor that holds this control but none of its look-alikes: the row or card,
 * whatever markup the site uses. */
function contextRoot(el: Element, lookAlikes: Element[]): Element | null {
  let best: Element | null = null;
  for (let parent = composedParent(el); parent && parent !== el.ownerDocument.body; parent = composedParent(parent)) {
    const ancestor = parent;
    if (lookAlikes.some(other => other !== el && composedContains(ancestor, other))) break;
    best = ancestor;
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
function rowText(el: Element, rows: Map<Element, string>, records: Map<Element,RecordObservation>, query: string, inShadow: boolean): string {
  const row = composedClosest(el, "tr,li,[role=row],[role=listitem],article");
  const candidate = row ?? composedParent(el);
  if (!candidate || candidate === el.ownerDocument.body || candidate === el.ownerDocument.documentElement) return "";
  let text = rows.get(candidate);
  if (text === undefined) {
    // A necessary (not sufficient) match test avoids a tree walk for unrelated cards.
    // Remove whitespace on both sides because block/cell boundaries insert spaces.
    // Omitted nodes or open shadow roots make light-DOM textContent incomplete, so bypass the shortcut then.
    const compact = (value: string) => value.toLowerCase().replace(/\s/g,'');
    const hasShadow = inShadow || Boolean(candidate.shadowRoot);
    if (!hasShadow && !compact(candidate.textContent ?? '').includes(compact(query)) && !candidate.querySelector(SKIP)) {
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

/** A subtree that shows nothing: no element in it is counted. */
const hiddenSubtree = (cache: StyleCache) => (el: Element) => {
  if ((el as HTMLElement).hidden) return true;
  let cs = cache.style.get(el);
  if (!cs) { cs = getComputedStyle(el); cache.style.set(el, cs); }
  return cs.display === "none";
};
/** What a snapshot counts an element as, or undefined when it does not count it. */
function counted(el: Element, checkLayout: boolean, cache: StyleCache): { pointer: boolean } | undefined {
  const interactive = isInteractive(el);
  const isTable = el.tagName === "TABLE" || el.matches('[role="table"],[role="grid"]');
  const pointer = !interactive && !isTable && isPointerTarget(el, cache);
  return (interactive || isTable || pointer) && isRendered(el, { checkLayout, cache }) ? { pointer } : undefined;
}

/** The frame just before one input (a fill or select the Bridge will ask about): every element a
 * snapshot would then have counted. An `appeared` read lists what the page shows now and did not show
 * then. Marks are kept by the id the Bridge gave the input, so a read is answered from its own input's
 * mark whatever else ran in between, and reading a mark again gives the same answer. */
type Mark = { at: number; had: WeakSet<Element>; checkLayout: boolean; expects: boolean };
const marks = new Map<number, Mark>();
const MARKS_KEPT = 4;
/** The read follows its input within seconds; what appeared long after is not that input's doing. */
const MARK_MS = 10_000;
/** A field that says it has a popup of choices: its suggestions usually come after a pause and a request. */
const announcesChoices = (el: Element) => el.getAttribute("role") === "combobox" || el.hasAttribute("aria-controls") || el.hasAttribute("aria-owns") || el.hasAttribute("aria-expanded")
  || (el.getAttribute("aria-autocomplete") ?? "none") !== "none" || (el.getAttribute("aria-haspopup") ?? "false") !== "false";
export function markPage(id: number, checkLayout: boolean, field?: Element) {
  const had = new WeakSet<Element>(), cache = createStyleCache();
  walkDeep(document, el => { if (counted(el, checkLayout, cache)) had.add(el); }, false, hiddenSubtree(cache));
  marks.delete(id);
  marks.set(id, { at: Date.now(), had, checkLayout, expects: !!field && announcesChoices(field) });
  for (const old of marks.keys()) { if (marks.size <= MARKS_KEPT) break; marks.delete(old); }
}
export const hasMark = (id: unknown) => typeof id === "number" && marks.has(id);
export function clearMarks() { marks.clear(); }

/** The longest an `appeared` read waits, whatever it was asked for. */
const APPEARED_MAX_MS = 3000;
/** How long after its input a field that announces choices is given to show the first one. */
const EXPECT_MS = 1200;
/** What the input marked `appeared` brought onto the page. The page is read once it has stopped
 * changing since that input (within `waitMs`); a page the input did not change is read as soon as a
 * quiet window has passed since the input. A field that announces choices and has shown none yet is
 * given `EXPECT_MS` from its input for the first one. `still` throws when the command was stopped. */
export async function readAppeared(o: { appeared: number; frameId: number; maxElements?: number; waitMs?: number }, signal?: AbortSignal, still: () => void = () => {}): Promise<FrameSnapshot> {
  const read = () => takeSnapshot({ snapshotId: 0, frameId: o.frameId, maxChars: 1, offset: 0, checkLayout: true, ...(o.maxElements === undefined ? {} : { maxElements: o.maxElements }), appeared: o.appeared });
  const mark = marks.get(o.appeared);
  if (!mark) return read();
  const until = Date.now() + Math.max(0, Math.min(Number(o.waitMs) || 0, APPEARED_MAX_MS));
  for (;;) {
    await pageQuiet(until - Date.now(), signal);
    still();
    const result = read(), expectUntil = Math.min(until, mark.at + EXPECT_MS);
    if (result.elementsTotal > 0 || !mark.expects || Date.now() >= expectUntil) return result;
    if (!(await nextChange(expectUntil - Date.now(), signal))) { still(); return result; }
  }
}

export function takeSnapshot(o: { snapshotId: number; frameId: number; maxChars: number; offset: number; checkLayout: boolean; maxElements?: number; elementOffset?: number; query?: string; since?: number; appeared?: number }): FrameSnapshot {
  // `appeared` (a mark's id) lists only the elements that are on the page now and were not when that
  // input began (`markPage`), with no page text. Their refs are side refs: this read is no snapshot of
  // the page, so it must not push out one the model still holds refs from. Without that mark, with one
  // too old, or in a frame with no snapshot yet to number refs after, it lists nothing.
  const listing = o.appeared !== undefined, known = listing ? marks.get(o.appeared!) : undefined;
  const marked = known && Date.now() - known.at <= MARK_MS ? known : undefined;
  const side = marked ? sideTable() : undefined;
  if (listing && !side) return {
    frameId: o.frameId, url: clipText(location.href, 2048), title: clipText(document.title, 256), text: sliceText("", 0, 0),
    elements: [], elementsTruncated: false, elementsTotal: 0, elementsOffset: 0, elementsNextOffset: null, limits: [],
  };
  const checkLayout = marked ? marked.checkLayout : o.checkLayout;
  // `since` names an earlier snapshot of this frame: only what changed since then is listed.
  const base = !side && typeof o.since === "number" ? baselineOf(o.since, o.frameId) : undefined;
  const query = !side && !base && o.query ? clipText(fold(o.query), 80) : "";
  const rows = new Map<Element, string>();
  const records = new Map<Element, RecordObservation>();
  const names: NameCache = new WeakMap();
  const styleCache = createStyleCache();
  const max = Math.max(1, Math.min(o.maxElements ?? 150, side ? SIDE_REFS : 150));
  const offset = side ? 0 : Math.max(0, Math.floor(o.elementOffset ?? 0));
  // Registered when done, so the snapshot it is compared with cannot be evicted while reading.
  const table = side ?? new RefTable(o.snapshotId, o.frameId, offset);
  const elements: SnapElement[] = [];
  const nodes: Element[] = [];
  const limits = new Set<string>();
  if (!side && typeof o.since === "number" && !base) limits.add("since-unavailable");
  const clip = (value: string, size: number) => {
    if (value.length > size) { limits.add("element-fields-truncated"); return clipText(value, size); }
    return value;
  };
  const page = side ? "" : pageText(document);
  if (base && base.text === null) limits.add("since-text-unavailable");
  // A query keeps only the lines that mention it, so a long page costs only what was asked for.
  // A diff keeps only the lines added or removed since the earlier snapshot.
  const fullText = base ? (base.text === null ? page : diffLines(base.text, page))
    : query ? page.split("\n").filter(line => fold(line).includes(query)).map(line => aroundMatch(line, query)).join("\n")
    : page;
  // Every element this snapshot counts, whatever page of them it returns, for a later `since`.
  // `shown` holds the entries of the listed elements, in the order of `nodes`.
  const entries: BaselineEntry[] = [], shown: BaselineEntry[] = [];
  const before = base ? new Map(base.entries.flatMap(entry => { const node = entry.node.deref(); return node ? [[node, entry] as const] : []; })) : undefined;
  const seen = new Set<BaselineEntry>(), carried = new Set<string>();
  const counts = { added: 0, changed: 0, unchanged: 0 };
  const focused = deepActiveElement(document);
  // isDisabled for a fingerprint, with its inert/aria-disabled walk done once per ancestor for the whole snapshot.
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
  while (JSON.stringify(text).length > MAX_SNAPSHOT_CHARS / 2 || utf8Bytes(JSON.stringify(text)) > MAX_SNAPSHOT_BYTES / 2) {
    Object.assign(text, sliceText(fullText, o.offset, Math.max(1, Math.floor(text.returnedChars * .8))));
    limits.add("snapshot-size-limited");
  }
  const result: FrameSnapshot = {
    frameId: o.frameId, url: clip(location.href, 2048), title: clip(document.title, 256), text,
    elements, elementsTruncated: false, elementsTotal: 0, elementsOffset: offset, elementsNextOffset: null, limits: [],
  };
  let budgetFull = false;
  let usedChars = JSON.stringify(result).length, usedBytes = utf8Bytes(JSON.stringify(result));
  // A PDF or image tab is a viewer around content the DOM does not hold.
  if (document.contentType && !/^text\/|html|xml/i.test(document.contentType)) limits.add("document-content-not-readable");
  walkDeep(document, (el, inShadow) => {
    if (el.tagName === "CANVAS") limits.add("canvas-content-not-readable");
    if ((el.tagName === "EMBED" || el.tagName === "OBJECT") && /pdf/i.test(el.getAttribute("type") ?? "")) limits.add("embedded-content-not-readable");
    const kind = counted(el, checkLayout, styleCache);
    if (!kind || marked?.had.has(el)) return;
    const { pointer } = kind;
    const entry: BaselineEntry = { node: new WeakRef(el), print: fingerprint(el, pointer, focused, el.matches(":disabled") || disabledAbove(el)) };
    if (entries.length < BASELINE_ELEMENTS) entries.push(entry);
    let change: SnapElement["change"];
    if (before) {
      const was = before.get(el);
      if (was) seen.add(was);
      // Unchanged means it looks the same and the ref the model holds for it still resolves. An element
      // that snapshot counted but did not list (past a limit or offset, outside a query, cut for size)
      // has no ref: the model has not seen it, so it is added.
      if (was?.ref && was.print === entry.print && refResolves(was.ref)) {
        Object.assign(entry, { ref: was.ref, role: was.role, name: was.name });
        carried.add(was.ref);
        counts.unchanged++;
        return;
      }
      change = was?.ref ? "changed" : "added";
      if (was && !was.ref) limits.add("since-unshown-added");
      counts[change]++;
    }
    // Match only what a snapshot would show: a password value must not become a search oracle.
    let name: string | undefined;
    if (query) {
      const matches = (field: unknown) => typeof field === "string" && fold(field).includes(query);
      name = accessibleName(el,false,80,names);
      const shownValue = el instanceof HTMLInputElement && el.type === "password" ? ""
        : el instanceof HTMLSelectElement ? [...el.selectedOptions].map(op => op.text).join(" ") || el.value
        : (el as HTMLInputElement).value;
      if (!(matches(name) || matches(shownValue) || matches((el as HTMLAnchorElement).href) || matches(rowText(el, rows, records, query, inShadow)))) return;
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
      e.value = clip(el.multiple ? [...el.selectedOptions].map(op => op.text).join(", ") : (el.selectedOptions[0]?.text ?? ""), 512);
      if (el.options.length > 20) limits.add("element-fields-truncated");
      e.options = [...el.options].slice(0, 20).map(op => clip(op.text, 128));
      while (JSON.stringify(e.options).length > 2048) { e.options.pop(); limits.add("element-fields-truncated"); }
    }
    const ariaChecked = el.getAttribute("aria-checked");
    if (!(el instanceof HTMLInputElement) && (ariaChecked === "true" || ariaChecked === "false")) e.checked = ariaChecked === "true";
    if (!(el instanceof HTMLInputElement) && RANGE_ROLES.has(roleOf(el))) {
      const value = el.getAttribute("aria-valuetext") ?? el.getAttribute("aria-valuenow");
      if (value) e.value = clip(value, 80);
    }
    const state = stateOf(el);
    if (state.length) e.state = state;
    if (isDisabled(el)) e.disabled = true;
    if (el instanceof HTMLAnchorElement) e.href = clip(el.href, 2048);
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
    e.ref = table.add(el, records, names);
    Object.assign(entry, { ref: e.ref, role: e.role, name: e.name });
    elements.push(e); nodes.push(el); shown.push(entry);
  }, false, hiddenSubtree(styleCache));
  if (base && before) {
    const removed = base.entries.filter(entry => entry.ref && !seen.has(entry));
    result.diff = { since: o.since!, ...counts, removedTotal: removed.length,
      removed: removed.slice(0, REMOVED_LISTED).map(entry => ({ ref: entry.ref!, role: entry.role ?? "", name: entry.name ?? "" })) };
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
  elements.forEach((e, i) => {
    const group = groups.get(key(e))!;
    let context = recordText(nodes[i]!,records);
    if (!context && group.length > 1) {
      const root = contextRoot(nodes[i]!, group);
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
    // Refs cut here were never shown: a later diff must not treat them as known.
    for (const entry of shown.slice(lo)) Object.assign(entry, { ref: undefined, role: undefined, name: undefined });
    elements.length = lo;
    nodes.length = lo;
    shown.length = lo;
    table.keep(lo);
    limits.add("snapshot-size-limited");
  }
  const next = offset + elements.length;
  result.elementsTruncated = next < result.elementsTotal;
  result.elementsNextOffset = result.elementsTruncated ? next : null;
  result.limits = [...limits];
  if (side) { if (elements.length) keepSide(side); return result; }
  if (!query && !base) table.nextOffset = result.elementsNextOffset;
  if (entries.length < BASELINE_ELEMENTS) table.baseline = { entries, text: page.length <= BASELINE_TEXT ? page : null };
  registerTable(table);
  return result;
}
