export type PageSnapshotTable = {
  columns: string[];
  rows: string[][];
};

export type PageBaseline = {
  id: string;
  tabId: number;
  url: string;
  title: string;
  capturedAt: number;
  persistent: boolean;
  lines: string[];
  tables: PageSnapshotTable[];
};

export type PageDiffResult = {
  addedLines: string[];
  removedLines: string[];
  tableChanges: string[][];
  patch: string;
  unchanged: boolean;
};

export type DiffStorageLike = {
  session: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
  local: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
};

const SESSION_KEY = "pageDiffBaselines:session";
const LOCAL_KEY = "pageDiffBaselines:local";
const MAX_SESSION_ITEMS = 20;
const MAX_LOCAL_ITEMS = 15;
const MAX_LINES = 400;
const MAX_TABLES = 10;
const MAX_TABLE_ROWS = 80;

function defaultStorage(): DiffStorageLike | null {
  if (typeof chrome === "undefined" || !chrome.storage?.session || !chrome.storage?.local) return null;
  return { session: chrome.storage.session, local: chrome.storage.local };
}

function sanitizeBaseline(raw: PageBaseline): PageBaseline {
  return {
    id: String(raw.id),
    tabId: Number(raw.tabId) || 0,
    url: String(raw.url ?? "").slice(0, 2000),
    title: String(raw.title ?? "").slice(0, 240),
    capturedAt: Number(raw.capturedAt) || Date.now(),
    persistent: raw.persistent === true,
    lines: (Array.isArray(raw.lines) ? raw.lines : [])
      .map(l => String(l ?? "").trim())
      .filter(Boolean)
      .slice(0, MAX_LINES),
    tables: (Array.isArray(raw.tables) ? raw.tables : [])
      .slice(0, MAX_TABLES)
      .map(t => ({
        columns: (Array.isArray(t?.columns) ? t.columns : []).slice(0, 20).map(c => String(c ?? "").slice(0, 120)),
        rows: (Array.isArray(t?.rows) ? t.rows : [])
          .slice(0, MAX_TABLE_ROWS)
          .map(r => (Array.isArray(r) ? r.slice(0, 20).map(c => String(c ?? "").slice(0, 200)) : [])),
      })),
  };
}

async function readList(area: DiffStorageLike["session"], key: string, persistent: boolean): Promise<PageBaseline[]> {
  try {
    const data = await area.get(key);
    const arr = data[key];
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is PageBaseline => !!x && typeof x === "object").map(x => ({ ...sanitizeBaseline(x), persistent }));
  } catch {
    return [];
  }
}

export async function loadBaselines(storage = defaultStorage()): Promise<PageBaseline[]> {
  if (!storage) return [];
  const [sessionList, localList] = await Promise.all([
    readList(storage.session, SESSION_KEY, false),
    readList(storage.local, LOCAL_KEY, true),
  ]);
  const byId = new Map<string, PageBaseline>();
  for (const item of sessionList) byId.set(item.id, item);
  for (const item of localList) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => b.capturedAt - a.capturedAt);
}

export async function saveBaseline(baseline: PageBaseline, storage = defaultStorage()): Promise<PageBaseline[]> {
  if (!storage) return [];
  const clean = sanitizeBaseline(baseline);
  if (clean.persistent) {
    const existing = await readList(storage.local, LOCAL_KEY, true);
    const next = [clean, ...existing.filter(item => item.id !== clean.id)].slice(0, MAX_LOCAL_ITEMS);
    await storage.local.set({ [LOCAL_KEY]: next });
  } else {
    const existing = await readList(storage.session, SESSION_KEY, false);
    const next = [clean, ...existing.filter(item => item.id !== clean.id)].slice(0, MAX_SESSION_ITEMS);
    await storage.session.set({ [SESSION_KEY]: next });
  }
  return loadBaselines(storage);
}

export async function toggleBaselinePersistence(id: string, storage = defaultStorage()): Promise<PageBaseline[]> {
  if (!storage) return [];
  const [sessionList, localList] = await Promise.all([
    readList(storage.session, SESSION_KEY, false),
    readList(storage.local, LOCAL_KEY, true),
  ]);
  const inLocal = localList.find(item => item.id === id);
  if (inLocal) {
    const nextLocal = localList.filter(item => item.id !== id);
    const moved = { ...inLocal, persistent: false };
    const nextSession = [moved, ...sessionList.filter(item => item.id !== id)].slice(0, MAX_SESSION_ITEMS);
    await Promise.all([
      storage.local.set({ [LOCAL_KEY]: nextLocal }),
      storage.session.set({ [SESSION_KEY]: nextSession }),
    ]);
    return loadBaselines(storage);
  }
  const inSession = sessionList.find(item => item.id === id);
  if (inSession) {
    const nextSession = sessionList.filter(item => item.id !== id);
    const moved = { ...inSession, persistent: true };
    const nextLocal = [moved, ...localList.filter(item => item.id !== id)].slice(0, MAX_LOCAL_ITEMS);
    await Promise.all([
      storage.session.set({ [SESSION_KEY]: nextSession }),
      storage.local.set({ [LOCAL_KEY]: nextLocal }),
    ]);
  }
  return loadBaselines(storage);
}

export async function deleteBaseline(id: string, storage = defaultStorage()): Promise<PageBaseline[]> {
  if (!storage) return [];
  const [sessionList, localList] = await Promise.all([
    readList(storage.session, SESSION_KEY, false),
    readList(storage.local, LOCAL_KEY, true),
  ]);
  const nextSession = sessionList.filter(item => item.id !== id);
  const nextLocal = localList.filter(item => item.id !== id);
  await Promise.all([
    nextSession.length !== sessionList.length ? storage.session.set({ [SESSION_KEY]: nextSession }) : Promise.resolve(),
    nextLocal.length !== localList.length ? storage.local.set({ [LOCAL_KEY]: nextLocal }) : Promise.resolve(),
  ]);
  return loadBaselines(storage);
}

export async function clearAllBaselines(storage = defaultStorage()): Promise<void> {
  if (!storage) return;
  await Promise.all([
    storage.session.remove(SESSION_KEY),
    storage.local.remove(LOCAL_KEY),
  ]);
}

function multisetDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const beforeCounts = new Map<string, number>();
  for (const line of before) beforeCounts.set(line, (beforeCounts.get(line) ?? 0) + 1);
  const afterCounts = new Map<string, number>();
  for (const line of after) afterCounts.set(line, (afterCounts.get(line) ?? 0) + 1);

  const removed: string[] = [];
  const seenRem = new Map<string, number>();
  for (const line of before) {
    const diff = (beforeCounts.get(line) ?? 0) - (afterCounts.get(line) ?? 0);
    const used = seenRem.get(line) ?? 0;
    if (diff > used) {
      removed.push(line);
      seenRem.set(line, used + 1);
    }
  }

  const added: string[] = [];
  const seenAdd = new Map<string, number>();
  for (const line of after) {
    const diff = (afterCounts.get(line) ?? 0) - (beforeCounts.get(line) ?? 0);
    const used = seenAdd.get(line) ?? 0;
    if (diff > used) {
      added.push(line);
      seenAdd.set(line, used + 1);
    }
  }

  return { added, removed };
}

export function diffPageSnapshots(before: Pick<PageBaseline, "lines" | "tables" | "title" | "url">, after: Pick<PageBaseline, "lines" | "tables" | "title" | "url">): PageDiffResult {
  const { added: addedLines, removed: removedLines } = multisetDiff(before.lines, after.lines);

  const flattenTables = (tables: PageSnapshotTable[]) =>
    tables.flatMap((t, idx) => t.rows.map(row => `표#${idx + 1} | ${row.join(" | ")}`));
  const { added: addedRows, removed: removedRows } = multisetDiff(flattenTables(before.tables), flattenTables(after.tables));

  const tableChanges: string[][] = [
    ...removedRows.slice(0, 100).map(r => ["삭제", ...r.split(" | ")]),
    ...addedRows.slice(0, 100).map(r => ["추가", ...r.split(" | ")]),
  ];

  const patchLines = [
    `--- 이전: ${before.title} (${before.url})`,
    `+++ 현재: ${after.title} (${after.url})`,
    ...removedLines.slice(0, 150).map(l => `- ${l}`),
    ...addedLines.slice(0, 150).map(l => `+ ${l}`),
  ];

  return {
    addedLines,
    removedLines,
    tableChanges,
    patch: patchLines.join("\n"),
    unchanged: addedLines.length === 0 && removedLines.length === 0 && tableChanges.length === 0,
  };
}
