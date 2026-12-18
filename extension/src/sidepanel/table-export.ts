import { reportedOutcome } from "./browser-activity";
import type { Operation } from "./status-store";
import type { Data, UiMessage } from "./workbench-state";

export type ExtractedTable = {
  id: string;
  tabId?: number;
  title?: string;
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
  return String(value).replace(/\r?\n/g, " ").trim();
}

function parseTableData(data: Data, id: string, tabId?: number): ExtractedTable | null {
  if (!data || typeof data !== "object") return null;
  const rawTables: Data[] = Array.isArray(data.tables) ? data.tables : (Array.isArray(data.rows) ? [data] : []);
  for (const t of rawTables) {
    if (!t || typeof t !== "object" || !Array.isArray(t.rows)) continue;
    const headers = Array.isArray(t.headers) ? t.headers.map(normalizeCell) : [];
    const rows = (t.rows as unknown[])
      .slice(0, MAX_EXPORT_ROWS)
      .filter(Array.isArray)
      .map(row => (row as unknown[]).map(normalizeCell));
    if (!headers.length && !rows.length) continue;
    return {
      id,
      ...(typeof tabId === "number" ? { tabId } : {}),
      ...(typeof t.caption === "string" && t.caption.trim() ? { title: t.caption.trim() } : typeof t.title === "string" && t.title.trim() ? { title: t.title.trim() } : {}),
      headers,
      rows,
    };
  }
  return null;
}

/** Collects extracted tables across all browser_extract / browser_batch results in this session. */
export function extractSessionTables(messages: UiMessage[], sessionId: string): ExtractedTable[] {
  if (!sessionId) return [];
  const out: ExtractedTable[] = [];
  for (const { info, parts } of messages) {
    if (info.sessionID !== sessionId || info.role !== "assistant") continue;
    for (const [i, part] of parts.entries()) {
      if (part.type !== "tool" || !part.state) continue;
      const outcome = reportedOutcome(part.state);
      if (!outcome || outcome.ok !== true) continue;
      const entries: Data[] = outcome.tool === "browser_batch" && Array.isArray(outcome.data?.steps)
        ? outcome.data.steps
        : [outcome];
      for (const [stepIndex, entry] of entries.entries()) {
        if (!entry || entry.ok !== true || entry.tool !== "browser_extract") continue;
        const tabId = typeof entry.data?.tabId === "number" ? entry.data.tabId
          : typeof outcome.data?.tabId === "number" ? outcome.data.tabId : undefined;
        const parsed = parseTableData(entry.data, `${info.id}:${part.callID ?? i}:${stepIndex}`, tabId);
        if (parsed) {
          out.push(parsed);
          if (out.length >= MAX_EXPORT_TABLES) return out;
        }
      }
    }
  }
  return out;
}

/** Summarizes connected tabs of the active operation along with per-tab tool calls and extracted tables. */
export function collectOperationTabs(
  operation: Operation | null | undefined,
  messages: UiMessage[],
  sessionId: string,
  tables: ExtractedTable[],
): OperationTabSummary[] {
  if (!operation || !Array.isArray(operation.tabs) || !operation.tabs.length) return [];
  const callCounts = new Map<number, number>();
  for (const { info, parts } of messages) {
    if (info.sessionID !== sessionId || info.role !== "assistant") continue;
    for (const part of parts) {
      if (part.type !== "tool" || !part.state) continue;
      const outcome = reportedOutcome(part.state);
      if (!outcome || outcome.operationId !== operation.id) continue;
      const tabId = typeof outcome.data?.tabId === "number"
        ? outcome.data.tabId
        : typeof outcome.data?.page?.tabId === "number"
          ? outcome.data.page.tabId
          : typeof outcome.verified?.tabId === "number"
            ? outcome.verified.tabId
            : undefined;
      if (typeof tabId === "number") callCounts.set(tabId, (callCounts.get(tabId) ?? 0) + 1);
    }
  }
  const tableCounts = new Map<number, number>();
  for (const table of tables) {
    if (typeof table.tabId === "number") tableCounts.set(table.tabId, (tableCounts.get(table.tabId) ?? 0) + 1);
  }
  return operation.tabs.map(tabId => ({
    tabId,
    current: operation.currentTab === tabId && !operation.currentTabClosed,
    calls: callCounts.get(tabId) ?? 0,
    tables: tableCounts.get(tabId) ?? 0,
  }));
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
  return raw.replaceAll("\\", "\\\\").replaceAll("|", "\\|");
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
      table.title ? `— ${table.title}` : "",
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
