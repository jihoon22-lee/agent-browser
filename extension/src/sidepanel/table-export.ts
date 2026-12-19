import { reportedOutcome } from "./browser-activity";
import type { Operation } from "./status-store";
import type { Data, UiMessage } from "./workbench-state";

export type ExtractedTable = {
  id: string;
  tabId?: number;
  title?: string;
  truncated?: boolean;
  headers: string[];
  rows: string[][];
};

export type OperationTabSummary = {
  tabId: number;
  current: boolean;
  calls: number;
  tables: number;
};

const MAX_EXPORT_TABLES = 40;
const MAX_EXPORT_ROWS = 5000;

function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\r\n?|\n/g, " ").trim();
}

function parseTable(t: Data, id: string, tabId?: number): ExtractedTable | undefined {
  if (!Array.isArray(t?.rows)) return;
  // The Bridge emits a singular header. Older imported summaries may use headers.
  const header = t.header ?? t.headers;
  const headers = Array.isArray(header) ? header.map(normalizeCell) : [];
  const rows = (t.rows as unknown[]).slice(0, MAX_EXPORT_ROWS).filter(Array.isArray)
    .map(row => row.map(normalizeCell));
  if (!headers.length && !rows.length) return;
  const title = typeof t.caption === "string" ? t.caption : typeof t.title === "string" ? t.title : "";
  return {
    id, tabId, headers, rows, title: normalizeCell(title) || undefined,
    truncated: t.truncated === true || t.offset > 0 || t.rows.length > rows.length,
  };
}

function tabOf(result: Data): number | undefined {
  const d = result.data;
  return [d?.tabId, d?.tab?.tabId, d?.page?.tabId, d?.snapshot?.tabId, result.verified?.tabId]
    .find(id => Number.isInteger(id) && id >= 0);
}

/** Parse the loaded conversation once. A batch counts once on each identified tab.
 * Tab counters are scoped to the active operation, exports to the conversation. */
export function tableReport(messages: UiMessage[], sessionId: string, operation?: Operation | null) {
  const tables: ExtractedTable[] = [];
  const tabs = new Map<number, OperationTabSummary>();
  for (const tabId of operation?.tabs ?? []) {
    tabs.set(tabId, {tabId, current: operation?.currentTab === tabId && !operation.currentTabClosed, calls:0, tables:0});
  }
  let omittedTables = 0;
  if (sessionId) for (const {info, parts} of messages) {
    if (info.sessionID !== sessionId || info.role !== "assistant") continue;
    const calls = new Map<string, Data>();
    for (const [i,part] of parts.entries()) {
      if (part.type !== "tool" || (part.sessionID && part.sessionID !== sessionId)) continue;
      if (!/^(?:(?:agent)?browser_)?browser_[a-z]+$/.test(part.tool ?? "")) continue;
      calls.set(String(part.callID ?? part.id ?? i),part);
    }
    for (const [id,part] of calls) {
      if (!part.state) continue;
      const result = reportedOutcome(part.state);
      if (!result) continue;
      const own = operation && result.operationId === operation.id;
      const touched = new Set<OperationTabSummary>();
      const entries: Data[] = result.tool === "browser_batch" && Array.isArray(result.data?.steps) ? result.data.steps : [result];
      for (const [i,entry] of entries.entries()) {
        if (!entry || typeof entry !== "object") continue;
        const tabId = tabOf(entry);
        const tab = own && tabId !== undefined ? tabs.get(tabId) : undefined;
        if (tab) touched.add(tab);
        if (!entry.ok || entry.tool !== "browser_extract" || !entry.data) continue;
        const pages: Data[] = Array.isArray(entry.data.tables) ? entry.data.tables : [entry.data];
        for (const [pageIndex,page] of pages.entries()) {
          if (!Array.isArray(page?.rows)) continue;
          if (tab) tab.tables++;
          if (tables.length >= MAX_EXPORT_TABLES) { omittedTables++; continue; }
          const table = parseTable(page, `${info.id}:${id}:${i}:${pageIndex}`, tabId);
          if (table) tables.push(table);
        }
      }
      for (const tab of touched) tab.calls++;
    }
  }
  return {tables, operationTabs: [...tabs.values()], omittedTables};
}

/** RFC 4180 CSV cell encoding with spreadsheet formula-injection neutralization. */
function csvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Exports one or more extracted tables as UTF-8 BOM CSV (Excel-friendly for Korean text). */
export function tablesToCsv(tables: ExtractedTable[]): string {
  const sections: string[] = [];
  for (const [index, table] of tables.entries()) {
    const lines: string[] = [];
    if (tables.length > 1) {
      const label = [
        `# Table ${index + 1}`,
        table.tabId !== undefined ? `Tab ${table.tabId}` : "",
        table.title ?? "",
      ].filter(Boolean).join(" - ");
      lines.push(csvCell(label));
    }
    if (table.headers.length) lines.push(table.headers.map(csvCell).join(","));
    for (const row of table.rows) lines.push(row.map(csvCell).join(","));
    sections.push(lines.join("\r\n"));
  }
  return "\uFEFF" + sections.join("\r\n\r\n") + (sections.length ? "\r\n" : "");
}

function mdCell(raw: string): string {
  return raw.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("\\", "\\\\").replaceAll("|", "\\|");
}

/** Exports one or more extracted tables as GitHub Flavored Markdown. */
export function tablesToMarkdown(tables: ExtractedTable[]): string {
  const blocks: string[] = [];
  for (const [index, table] of tables.entries()) {
    const colCount = Math.max(table.headers.length, ...table.rows.map(r => r.length), 0);
    if (!colCount) continue;
    const pad = (row: string[]) => Array.from({ length: colCount }, (_, i) => mdCell(row[i] ?? ""));
    const header = table.headers.length ? pad(table.headers) : Array.from({ length: colCount }, (_, i) => `열 ${i + 1}`);
    const sep = Array.from({ length: colCount }, () => "---");
    const heading = [
      `### 표 ${index + 1}`,
      table.tabId !== undefined ? `(탭 ${table.tabId})` : "",
      table.title ? `— ${mdCell(table.title)}` : "",
    ].filter(Boolean).join(" ");
    const lines = [
      heading,
      "",
      `| ${header.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...table.rows.map(row => `| ${pad(row).join(" | ")} |`),
    ];
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n") + (blocks.length ? "\n" : "");
}
