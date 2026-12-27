import { ProtocolError } from "../protocol/errors";
import { composedClosest, composedParent, walkDeep } from "./dom";
import { pageText, renderedText, sliceText, utf8Bytes } from "./snapshot";
import { resolveRefForRead } from "./refs";
import { clipText } from "./text";

export const EXTRACT_BYTES = 28_000;
function boundedSlice(full: string, offset: number, maxChars: number) {
  let slice = sliceText(full, offset, maxChars);
  while (utf8Bytes(JSON.stringify(slice)) > EXTRACT_BYTES && slice.returnedChars > 1) slice = sliceText(full, offset, Math.floor(slice.returnedChars * 0.8));
  return slice;
}

/** What a person reads in the cell: <br> and blocks separate words, script and undisplayed text are left out.
 * A cell without child elements has nothing to separate or hide. */
const cellText = (c: Element) => c.firstElementChild ? renderedText(c, { limit: Infinity, skipUndisplayed: true }) : (c.textContent ?? "").replace(/\s+/g, " ").trim();

/** Hard bound on the structural work of one pass over a table (rows, cells and grid slots visited), so a hostile
 * page cannot hang the content script. One extraction call makes at most two passes. */
const TABLE_WORK_LIMIT = 2_000_000;
type Budget = { left: number };
/** Which cell covers each column of one logical row. Only references; text is read for returned rows only. */
type RowSlots = Array<Element | undefined>;
const tableTooLarge = () => new ProtocolError("INVALID_PARAMS", "This table is too large for structured extraction. Extract page text instead.");
function spend(budget: Budget, work: number) {
  budget.left -= work;
  if (budget.left < 0) throw tableTooLarge();
}

/** Streams the logical rows of an HTML table, expanding rowspan/colspan with only the spans still open from rows
 * above. A rowspan never crosses its row group (rowspan=0 lasts to the group's end). */
function* htmlTableRows(table: HTMLTableElement, budget: Budget): Generator<RowSlots> {
  const source = table.rows;
  let open: Array<{ cell: Element; rows: number } | undefined> = [];
  let group: Element | null | undefined;
  for (let r = 0; r < source.length; r++) {
    const tr = source[r]!;
    if (tr.parentElement !== group) { group = tr.parentElement; open = []; }
    spend(budget, 1 + open.length);
    const slots: RowSlots = [], next: typeof open = [];
    open.forEach((span, column) => {
      if (!span) return;
      slots[column] = span.cell;
      if (span.rows > 1) next[column] = { cell: span.cell, rows: span.rows - 1 };
    });
    let column = 0;
    for (const cell of tr.cells) {
      const width = Math.max(1, cell.colSpan);
      const height = cell.rowSpan === 0 ? Infinity : Math.max(1, cell.rowSpan);
      for (;;) {
        spend(budget, width);
        let free = true;
        for (let dx = 0; dx < width && free; dx++) free = slots[column + dx] === undefined;
        if (free) break;
        column++;
      }
      for (let dx = 0; dx < width; dx++) {
        slots[column + dx] = cell;
        if (height > 1) next[column + dx] = { cell, rows: height - 1 };
      }
      column += width;
    }
    open = next;
    yield slots;
  }
}

function htmlTableHasHeader(table: HTMLTableElement) {
  const first = table.rows[0];
  return !!first?.cells.length && ([...first.cells].every(cell => cell.tagName === "TH") || first.parentElement?.tagName === "THEAD");
}

function tableGrid(table: HTMLTableElement) {
  const grid: RowSlots[] = [];
  let colCount = 0;
  for (const slots of htmlTableRows(table, { left: TABLE_WORK_LIMIT })) { grid.push(slots); colCount = Math.max(colCount, slots.length); }
  if (grid.length * colCount > 100000) throw new ProtocolError("INVALID_PARAMS", "This sparse table is too large for structured extraction. Extract page text instead.");
  const texts = new Map<Element, string>();
  const normalized = grid.map(slots => rowTexts(slots, colCount, texts));
  const header = htmlTableHasHeader(table) ? normalized.shift()! : null;
  return { header, rows: normalized, rowCount: normalized.length, colCount };
}

/** Text of the first `columns` slots; a spanning cell's text is read once per call. */
function rowTexts(slots: RowSlots, columns: number, texts: Map<Element, string>) {
  return Array.from({ length: columns }, (_, column) => {
    const cell = slots[column];
    if (!cell) return "";
    let text = texts.get(cell);
    if (text === undefined) texts.set(cell, text = cellText(cell));
    return text;
  });
}

function queryDeepAll(root: Element, selector: string, budget: Budget): Element[] {
  const out: Element[] = [];
  const visit = (scope: Element | ShadowRoot) => {
    for (const child of Array.from(scope.children)) {
      spend(budget, 1);
      if (child.matches(selector)) out.push(child);
      if (child.shadowRoot) visit(child.shadowRoot);
      visit(child);
    }
  };
  if (root.shadowRoot) visit(root.shadowRoot);
  visit(root);
  return out;
}

/** Streams the non-empty rows of an ARIA table or grid as their cell elements. */
function* ariaTableRows(container: Element, budget: Budget): Generator<RowSlots> {
  // Every element visited while looking for rows and cells counts against the budget.
  const closest = (el: Element, selector: string) => {
    for (let node = composedParent(el); node; node = composedParent(node)) {
      spend(budget, 1);
      if (node.matches(selector)) return node;
    }
    return null;
  };
  const rowEls = queryDeepAll(container, '[role="row"]', budget).filter(r => closest(r, '[role="table"],[role="grid"],table') === container);
  for (const rowEl of rowEls) {
    const cells = queryDeepAll(rowEl, '[role="columnheader"],[role="rowheader"],[role="cell"],[role="gridcell"]', budget).filter(c => closest(c, '[role="row"]') === rowEl);
    spend(budget, 1);
    if (cells.length) yield cells;
  }
}

function markdownTable(header: string[] | null, rows: string[][], columns: number) {
  if (!columns) return "";
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  const head = header ?? Array.from({ length: columns }, (_, i) => `열${i + 1}`);
  return [`| ${head.map(esc).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.map(esc).join(" | ")} |`)].join("\n");
}

export function tableToRows(table: HTMLTableElement) {
  const result = tableGrid(table);
  return { ...result, markdown: markdownTable(result.header, result.rows, result.colCount) };
}

/** Returns one bounded page of rows. A structural pass measures the table; a second pass reads text only for the
 * header and the returned rows. Neither pass keeps more than the open spans and the page. */
function tablePage(table: Element, maxChars: number, offset: number) {
  const walk = (budget: Budget) => table instanceof HTMLTableElement ? htmlTableRows(table, budget) : ariaTableRows(table, budget);
  let total = 0, colCount = 0, headerSlots: RowSlots | undefined;
  for (const slots of walk({ left: TABLE_WORK_LIMIT })) {
    if (total === 0) headerSlots = slots;
    total++;
    colCount = Math.max(colCount, slots.length);
  }
  const hasHeader = table instanceof HTMLTableElement ? htmlTableHasHeader(table) : !!headerSlots?.every(cell => cell?.getAttribute("role") === "columnheader");
  const full = { rowCount: hasHeader ? total - 1 : total, colCount }, limits = new Set<string>(), texts = new Map<Element, string>();
  const columns = Math.min(full.colCount, Math.max(1, Math.floor((Math.min(maxChars, EXTRACT_BYTES) - 80) / 24)));
  if (columns < full.colCount) limits.add("table-columns-truncated");
  const header = hasHeader && headerSlots ? rowTexts(headerSlots, columns, texts) : null;
  const rows: string[][] = [];
  const payload = (candidate: string[][]) => ({ header, rows: candidate, markdown: markdownTable(header, candidate, columns) });
  const fits = (candidate: string[][]) => { const text = JSON.stringify(payload(candidate)); return text.length <= maxChars && utf8Bytes(text) <= EXTRACT_BYTES; };
  const shorten = (candidate: string[][]) => {
    const groups = [...(header ? [header] : []), ...candidate];
    let longest: { row: string[]; index: number; length: number } | undefined;
    for (const row of groups) row.forEach((value, index) => { if (value.length > (longest?.length ?? 0)) longest = { row, index, length: value.length }; });
    if (!longest) return false;
    // clipText preserves a whole first code point even for a one-unit slice.
    // Shrinking a cell must instead make strict progress on every pass.
    const shorter = clipText(longest.row[longest.index]!, Math.floor(longest.length / 2));
    longest.row[longest.index] = shorter.length < longest.length ? shorter : "";
    limits.add("table-cells-truncated");
    return true;
  };
  // Reserve room for at least one data row even when the heading is enormous.
  while ((JSON.stringify(payload([])).length > maxChars / 2 || !fits([])) && shorten([])) { /* bounded header */ }
  const escMd = (s: string) => s.replace(/\|/g, "\\|");
  const baseText = JSON.stringify(payload([]));
  let estChars = baseText.length, estBytes = utf8Bytes(baseText);
  let index = hasHeader ? -1 : 0;
  for (const slots of walk({ left: TABLE_WORK_LIMIT })) {
    if (index++ < offset) continue;
    const row = rowTexts(slots, columns, texts);
    const rowJson = JSON.stringify(row);
    const mdLine = columns ? `\n| ${row.map(escMd).join(" | ")} |` : "";
    const mdJson = mdLine ? JSON.stringify(mdLine).slice(1, -1) : "";
    const deltaChars = (rows.length ? 1 : 0) + rowJson.length + mdJson.length;
    const deltaBytes = (rows.length ? 1 : 0) + utf8Bytes(rowJson) + utf8Bytes(mdJson);
    if (estChars + deltaChars <= maxChars && estBytes + deltaBytes <= EXTRACT_BYTES) {
      rows.push(row);
      estChars += deltaChars;
      estBytes += deltaBytes;
      continue;
    }
    const candidate = [...rows, row];
    if (fits(candidate)) {
      rows.push(row);
      const exact = JSON.stringify(payload(rows));
      estChars = exact.length;
      estBytes = utf8Bytes(exact);
      continue;
    }
    if (rows.length) break;
    while (!fits(candidate) && shorten(candidate)) { /* a giant first row still advances the cursor */ }
    if (!fits(candidate)) throw tableTooLarge();
    rows.push(row);
    break;
  }
  const next = offset + rows.length, nextOffset = next < full.rowCount ? next : null;
  return { ...payload(rows), rowCount: full.rowCount, colCount: full.colCount, offset, nextOffset,
    rowsTotal: full.rowCount, rowsReturned: rows.length, columnsReturned: columns,
    truncated: nextOffset !== null || limits.size > 0, limits: [...limits] };
}

function findFirstTable(): Element | null {
  const light = document.querySelector('table,[role="table"],[role="grid"]');
  if (light) return light;
  let found: Element | null = null;
  walkDeep(document, (el) => {
    if (!found && el.matches('table,[role="table"],[role="grid"]')) found = el;
  });
  return found;
}

function findScrollContainer(el: Element): Element | null {
  for (let node: Element | null = el; node && node !== document.documentElement; node = composedParent(node)) {
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
    const scrollable = (cs && /(?:auto|scroll)/.test(cs.overflowY)) || (node.scrollHeight > node.clientHeight && node.clientHeight > 0);
    if (scrollable && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement;
}

async function extractVirtualTable(table: Element, maxChars: number, offset: number, maxScrolls: number, signal?: AbortSignal) {
  const scroller = findScrollContainer(table);
  const initialTop = scroller ? scroller.scrollTop : 0;
  const seen = new Set<string>();
  const collected: string[][] = [];
  let header: string[] | null = null;
  let colCount = 0;
  let scrolls = 0;
  let reachedEnd = false;
  let emptyStreak = 0;
  const capture = () => {
    const page = tablePage(table, Math.max(maxChars, 16_000), 0);
    if (!header && page.header) header = page.header;
    colCount = Math.max(colCount, page.colCount);
    let added = 0;
    for (const row of page.rows) {
      const key = JSON.stringify(row);
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(row);
      added++;
    }
    return added;
  };
  try {
    capture();
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const step = Math.max(80, Math.floor(scroller.clientHeight * 0.75));
      for (let i = 0; i < maxScrolls; i++) {
        if (signal?.aborted) break;
        const prev = scroller.scrollTop;
        scroller.scrollTop = prev + step;
        await new Promise(r => setTimeout(r, 25));
        if (scroller.scrollTop === prev) { reachedEnd = true; break; }
        scrolls++;
        const added = capture();
        if (added === 0) {
          emptyStreak++;
          if (emptyStreak >= 2) { reachedEnd = true; break; }
        } else {
          emptyStreak = 0;
        }
        if (collected.length >= 1000) break;
      }
    } else {
      reachedEnd = true;
    }
  } finally {
    if (scroller) scroller.scrollTop = initialTop;
  }
  const columns = Math.min(colCount, Math.max(1, Math.floor((Math.min(maxChars, EXTRACT_BYTES) - 80) / 24)));
  const sliced: string[][] = [];
  const basePayload = (rows: string[][]) => ({ header, rows, markdown: markdownTable(header, rows, columns) });
  for (let i = offset; i < collected.length; i++) {
    const candidate = [...sliced, collected[i]!.slice(0, columns)];
    const raw = JSON.stringify(basePayload(candidate));
    if (sliced.length && (raw.length > maxChars || utf8Bytes(raw) > EXTRACT_BYTES)) break;
    sliced.push(collected[i]!.slice(0, columns));
  }
  const next = offset + sliced.length;
  const nextOffset = next < collected.length ? next : null;
  return {
    ...basePayload(sliced),
    rowCount: collected.length,
    colCount,
    offset,
    nextOffset,
    rowsTotal: collected.length,
    rowsReturned: sliced.length,
    columnsReturned: columns,
    truncated: nextOffset !== null,
    limits: [],
    virtualScroll: { scrolls, reachedEnd },
  };
}

export async function extract(p: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const maxChars = Math.max(200, Math.min(50000, Number(p.maxChars ?? 8000))), offset = Math.max(0, Math.floor(Number(p.offset ?? 0)));
  switch (p.kind) {
    case "text": return { executed: false, verified: {}, text: boundedSlice(pageText(document), offset, maxChars) };
    case "selection": {
      const s = getSelection()?.toString() ?? "";
      if (!s) throw new ProtocolError("ELEMENT_NOT_FOUND", "No text is selected in the page.");
      return { executed: false, verified: {}, text: boundedSlice(s, offset, maxChars) };
    }
    case "table": {
      const el = p.ref ? resolveRefForRead(String(p.ref)) : findFirstTable();
      const table = el instanceof HTMLTableElement ? el : composedClosest(el, 'table,[role="table"],[role="grid"]');
      if (!table) throw new ProtocolError("ELEMENT_NOT_FOUND", "No table found. Use browser_snapshot to find one, or extract text.");
      if (p.virtualScroll === true) {
        const maxScrolls = Math.max(1, Math.min(30, Math.floor(Number(p.maxScrolls ?? 15))));
        return { executed: false, verified: {}, ...(await extractVirtualTable(table, maxChars, offset, maxScrolls, signal)) };
      }
      return { executed: false, verified: {}, ...tablePage(table, maxChars, offset) };
    }
    default: throw new ProtocolError("INVALID_PARAMS", "kind must be text, selection or table");
  }
}
