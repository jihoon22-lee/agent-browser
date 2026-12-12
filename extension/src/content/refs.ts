import { accessibleName, composedParent, roleOf, type NameCache } from "./dom";
import { ProtocolError } from "../protocol/errors";
import { recordRoot, observeRecord, recordObservation, type RecordObservation } from './record-context';

const REF_RE = /^s([0-9a-z]+)f(\d+)e(\d+)$/;
export const snapshotToken = (id: number) => id.toString(36);
const KEEP = 5;
/** One element a snapshot counted, as it then looked (`print`). `ref`, `role` and `name` are set when a
 * snapshot listed it: the ref the model holds for it, which may come from an older snapshot. */
export type BaselineEntry = { node: WeakRef<Element>; print: number; ref?: string; role?: string; name?: string };
/** The whole frame at one snapshot, so a later `since` can tell what changed. `text` is null when too large to keep. */
export type Baseline = { entries: BaselineEntry[]; text: string | null };
const recordKey = (root: Element | null) => JSON.stringify([root?.getAttribute('data-id'),root?.getAttribute('data-key')]);
type RefScope = 'record' | 'target' | 'dispatch';
const formOf = (el: Element) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLButtonElement ? el.form : null;

export class RefTable {
  private els: { node: WeakRef<Element>; parent: WeakRef<Node> | null; form: WeakRef<HTMLFormElement> | null; identity: string; ownIdentity: string; record: WeakRef<Element> | null; recordIdentity: string; keyedIdentity: string; recordKey: string; shown?: boolean }[] = [];
  // Identity, not array position, protects recycled list rows. Editable values are
  // deliberately excluded so fill/select do not invalidate their own controls.
  private identity(el: Element, names?: NameCache, own = false): string {
    const form = formOf(el);
    // `own` is the control's authored identity: its naming attributes, not text computed from a
    // label or labelledby element, which the page may update as feedback to the input itself.
    return JSON.stringify([roleOf(el), own ? ['aria-label', 'aria-labelledby', 'placeholder', 'title', 'id'].map(name => el.getAttribute(name)) : accessibleName(el, true, Infinity, names),
      // Native fill changes value, not authored default text. A changed default
      // signals that a reused textarea now belongs to another record.
      el instanceof HTMLTextAreaElement ? el.defaultValue : null,
      el instanceof HTMLAnchorElement ? el.href : el.getAttribute('href'),
      el.getAttribute('target'), el.getAttribute('type'), el.getAttribute('formaction'),
      el.getAttribute('data-id'), el.getAttribute('data-key'), el.getAttribute('name'),
      el.getAttribute('formmethod'), el.getAttribute('formtarget'),
      form ? [form.id, form.action, form.method, form.target] : null]);
  }
  /** Kept only while the table is one of the latest: what a `since` compares against. */
  baseline?: Baseline;
  /** Older tables whose refs this snapshot reported as still valid (unchanged elements in a diff).
   * They stay resolvable while this table is kept, however many diffs follow. */
  carried = new Set<RefTable>();
  /** `offset`: how many of the frame's elements the snapshot skipped (`elementOffset`). A ref's number is
   * the element's place in the list the snapshot pages through, so the page after e40 starts at e41. */
  constructor(public snapshotId: number, public frameId: number, public offset = 0) {}
  /** The first and last ref numbers this table gave out (`to < from` when it gave none). */
  get listed() { return { from: this.offset + 1, to: this.offset + this.els.length }; }
  /** Set by a snapshot taken without `query` or `since`: the `elementOffset` that reads on from the part
   * it printed, or null when it printed the list to its end. Unset for a filtered snapshot, whose
   * positions mean nothing to a snapshot taken without the filter. */
  nextOffset?: number | null;
  /** Forgets the entries numbered after `count`: the snapshot cut them for size and never printed them. */
  keep(count: number) { if (count < this.els.length) this.els.length = count; }
  add(el: Element, records = new Map<Element,RecordObservation>(), names?: NameCache): string {
    const root = recordRoot(el);
    const form = formOf(el);
    const observation = root ? recordObservation(root,records) : undefined;
    this.els.push({ node: new WeakRef(el), parent: el.parentNode ? new WeakRef(el.parentNode) : null, form: form ? new WeakRef(form) : null, identity: this.identity(el,names), ownIdentity: this.identity(el,names,true), record: root ? new WeakRef(root) : null, recordIdentity: observation?.identity ?? '', keyedIdentity: observation?.keyedIdentity ?? '', recordKey: recordKey(root) });
    return `s${snapshotToken(this.snapshotId)}f${this.frameId}e${this.offset + this.els.length}`;
  }
  /** Binds a ref that has no record of its own to the ancestor its snapshot `context` was read from.
   * Very large ancestors are left unbound: their text changes for reasons unrelated to the control. */
  bindContext(ref: string, root: Element, records = new Map<Element,RecordObservation>()) {
    const parsed = RefTable.parse(ref), entry = parsed ? this.els[parsed.index - 1 - this.offset] : undefined;
    if (!entry || entry.record || (root.textContent ?? '').length > 2000) return;
    const observation = recordObservation(root, records);
    Object.assign(entry, { record: new WeakRef(root), recordIdentity: observation.identity, keyedIdentity: observation.keyedIdentity, recordKey: recordKey(root), shown: true });
  }
  get(index: number, allowChanged = false, scope: RefScope = 'record'): Element | undefined {
    const entry = this.els[index - 1 - this.offset], el = entry?.node.deref();
    if (!el || allowChanged) return el;
    if ((entry!.form && !entry!.form.deref()) || (entry!.form?.deref() ?? null) !== formOf(el)) return undefined;
    const original = entry!.record?.deref() ?? null;
    if(entry!.record && !original)return undefined;
    // After an input the control is judged by itself (element, authored attributes, record key
    // below); every other scope also binds its full accessible name.
    if(scope === 'target' ? entry!.ownIdentity !== this.identity(el,undefined,true) : entry!.identity !== this.identity(el))return undefined;
    // Unchanged text, or an authored key with the same key and link destinations. Without a key,
    // changed row text is indistinguishable from a recycled record.
    const sameRecord = (root: Element) => {
      const observation = observeRecord(root);
      const keyed = !!(root.getAttribute('data-id')?.trim() || root.getAttribute('data-key')?.trim());
      return entry!.recordIdentity === observation.identity || (keyed && entry!.keyedIdentity === observation.keyedIdentity);
    };
    if(scope !== 'record') {
      // Text changes may create/remove the heuristic small-card classification.
      // Verify structural membership in the original record, not that heuristic again.
      let ancestor:Element|null=el;
      while(ancestor && ancestor!==original)ancestor=composedParent(ancestor);
      if (el.parentNode !== (entry!.parent?.deref() ?? null) || ancestor !== original || entry!.recordKey !== recordKey(original)) return undefined;
      if (scope === 'dispatch' && original) {
        // A post-input value check may tolerate feedback. Authorizing another
        // event is stricter: without a stable authored key, changed row text is
        // indistinguishable from recycling the record. Destinations always bind.
        if (!sameRecord(original)) return undefined;
      }
      return el;
    }
    // The first resolve gives a keyed record the same allowance: a countdown or price in a row
    // with an authored key must not leave every ref in it permanently stale.
    if (entry!.shown) {
      // Bound to the ancestor the snapshot's context came from, which no markup rule finds again.
      let ancestor: Element | null = el;
      while (ancestor && ancestor !== original) ancestor = composedParent(ancestor);
      return ancestor === original && sameRecord(original!) ? el : undefined;
    }
    const root = recordRoot(el);
    return root === original && (!root || sameRecord(root)) ? el : undefined;
  }
  find(el: Element): string | undefined {
    for (let i = 0; i < this.els.length; i++) {
      if (this.els[i]?.node.deref() === el) return `s${snapshotToken(this.snapshotId)}f${this.frameId}e${this.offset + i + 1}`;
    }
    return undefined;
  }
  static parse(ref: string) {
    const m = REF_RE.exec(ref);
    return m ? { snapshotId: parseInt(m[1]!, 36), frameId: Number(m[2]), index: Number(m[3]) } : null;
  }
}

/** An action-local binding also protects keyboard calls that use the focused
 * element without a published ref. It never enters or evicts the snapshot registry. */
export function bindTarget(el: Element): () => void {
  const doc = el.ownerDocument;
  if (el === doc.body || el === doc.documentElement) {
    // A page-level shortcut has no record target; its own handler may update
    // the page text. Bind the document/root, not the whole page's accessible name.
    return () => {
      if (!el.isConnected || el.ownerDocument !== doc || (el !== doc.body && el !== doc.documentElement))
        throw new ProtocolError('STALE_ELEMENT', 'The keyboard document changed. Take a new browser_snapshot.');
    };
  }
  const table = new RefTable(0, 0);
  table.add(el);
  return () => {
    if (!el.isConnected || table.get(1, false, 'dispatch') !== el)
      throw new ProtocolError('STALE_ELEMENT', 'The input target changed. Take a new browser_snapshot.');
  };
}

let tables: RefTable[] = [];
/** Tables for refs given out apart from a snapshot's list (`sideRefs`). They are kept on their own, so
 * giving such refs out never evicts a snapshot the model still holds refs from. */
let sideTables: RefTable[] = [];
/** A result that tells of elements (a covering layer's controls, what an input brought up) uses one. */
const SIDE_KEEP = 8;
/** Side refs are numbered from here, far past any position in a frame's element list. */
const SIDE_FROM = 1_000_000, SIDE_STEP = 100;
let sideCount = 0;
export function resetRegistry() { tables = []; sideTables = []; }
/** Refs for elements the model was not shown by a snapshot but is now told about. They carry the
 * id of this frame's latest snapshot, which the background has bound to the operation, tab and
 * document, so they are checked exactly as that snapshot's own refs are. None before a first snapshot. */
export function sideRefs(els: Element[]): string[] {
  const table = els.length ? sideTable() : undefined;
  if (!table) return [];
  const refs = els.slice(0, SIDE_STEP).map(el => table.add(el));
  keepSide(table);
  return refs;
}
/** How many refs one side table can give out. */
export const SIDE_REFS = SIDE_STEP;
/** A table for side refs, not yet resolvable: `keepSide` publishes it once it holds a ref, so a look
 * that found nothing to tell about does not push out refs given earlier. None before a first snapshot. */
export function sideTable(): RefTable | undefined {
  const latest = tables.at(-1);
  return latest && new RefTable(latest.snapshotId, latest.frameId, SIDE_FROM + (sideCount++ % 1000) * SIDE_STEP);
}
export function keepSide(table: RefTable) {
  sideTables.push(table);
  while (sideTables.length > SIDE_KEEP) sideTables.shift();
}
/** Publishes a snapshot's table. A snapshot registers only when done, so reading it cannot evict the
 * table it is compared with. Older tables leave the registry; their baselines are no longer needed. */
export function registerTable(t: RefTable): RefTable {
  tables.push(t);
  while (tables.length > KEEP) { const old = tables.shift()!; old.baseline = undefined; }
  return t;
}
export function newTable(snapshotId: number, frameId: number): RefTable {
  return registerTable(new RefTable(snapshotId, frameId));
}
/** A table still in the registry, or one a kept table carries forward. */
function findTable(snapshotId: number, frameId: number): RefTable | undefined {
  const match = (t: RefTable) => t.snapshotId === snapshotId && t.frameId === frameId;
  return tables.find(match) ?? tables.flatMap(t => [...t.carried]).find(match);
}
/** The frame as one of the latest snapshots saw it, for `since`; undefined once it left the registry. */
export function baselineOf(snapshotId: number, frameId: number): Baseline | undefined {
  return tables.find(t => t.snapshotId === snapshotId && t.frameId === frameId)?.baseline;
}
export function tableOfRef(ref: string): RefTable | undefined {
  const p = RefTable.parse(ref);
  return p ? findTable(p.snapshotId, p.frameId) : undefined;
}
export function refResolves(ref: string): boolean {
  try { resolveRef(ref); return true; } catch { return false; }
}
export function findRef(el: Element): string | undefined {
  const latest = tables.at(-1);
  if (!latest) return undefined;
  for (let node: Element | null = el; node; node = composedParent(node)) {
    const found = latest.find(node);
    if (found) return found;
  }
  return undefined;
}
export function resolveRef(ref: string, allowDetached = false, scope: RefScope = 'record'): Element {
  const p = RefTable.parse(ref);
  if (!p) throw new ProtocolError("ELEMENT_NOT_FOUND", `"${ref}" is not an element ref. Use a ref like s3f0e12 from browser_snapshot.`);
  const side = sideTables.find(side => side.snapshotId === p.snapshotId && side.frameId === p.frameId && p.index >= side.listed.from && p.index <= side.listed.to);
  // A side ref whose table is no longer kept was listed once, by a result and not by the snapshot it is
  // numbered after: it is stale, not a number counted on past that snapshot's list.
  if (!side && p.index > SIDE_FROM) throw new ProtocolError("STALE_ELEMENT", `Element ref ${ref} came with an earlier result and is no longer kept. Take a new browser_snapshot.`, "never", { ref });
  const t = side ?? findTable(p.snapshotId, p.frameId);
  if (t && (p.index < t.listed.from || p.index > t.listed.to)) {
    // A number the snapshot never printed, usually one counted on past the end of a cut list. Another
    // snapshot of the same part would not print it either. Where a plain list has a part that could hold
    // it, say which; an uncut or filtered list has none, and the answer must not point at one.
    const { from, to } = t.listed, more = t.nextOffset;
    const elementOffset = more === undefined || more === null && p.index > to || p.index < 1 ? undefined : p.index > to ? more! : p.index - 1;
    const printed = to >= from ? `e${from} to e${to}${more === null ? ", up to the end of the list," : ""}` : "no elements";
    const next = elementOffset === undefined ? "Use a ref a snapshot printed." : `Read that part of the list with browser_snapshot elementOffset=${elementOffset}, then use a ref it prints.`;
    throw new ProtocolError("STALE_ELEMENT", `Ref ${ref} was never listed: that snapshot printed ${printed} for this frame, and a ref cannot be made by counting on. ${next}`, "never", { ref, unlisted: true, ...(elementOffset === undefined ? {} : { elementOffset }) });
  }
  const el = t?.get(p.index, allowDetached, scope);
  if (!t || !el || (!allowDetached && !el.isConnected)) {
    throw new ProtocolError("STALE_ELEMENT", `Element ref ${ref} is no longer in the page. Take a new browser_snapshot.`, "never", { ref });
  }
  return el;
}
