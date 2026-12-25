import { diffPageSnapshots, type PageBaseline, type PageDiffResult } from "./page-diff";

export type WatchCondition =
  | { kind: "any_change" }
  | { kind: "keyword_added"; keyword: string }
  | { kind: "keyword_removed"; keyword: string }
  | { kind: "table_row_added" }
  | {
      kind: "number_threshold";
      label: string;
      operator: ">" | ">=" | "<" | "<=" | "!=";
      threshold: number;
    };

export type WatchEvaluation = {
  triggered: boolean;
  summary: string;
  diff: PageDiffResult;
  matchedNumber?: number;
};

export const WATCH_ALARM_PREFIX = "page-watch:";
const WATCH_BASELINES_KEY = "pageWatchBaselines";
const WATCH_DEFINITIONS_KEY = "pageWatchDefinitions";
let baselineWriteChain: Promise<void> = Promise.resolve();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractLabeledNumber(lines: string[], label: string): number | null {
  const needle = label.trim();
  if (!needle) return null;
  const re = new RegExp(`${escapeRegExp(needle)}[^0-9\\-]*(-?[0-9][0-9,]*(?:\\.[0-9]+)?)`, "i");
  for (const line of lines) {
    const match = re.exec(line);
    if (match?.[1]) {
      const n = Number(match[1].replace(/,/g, ""));
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function compareThreshold(
  value: number,
  operator: ">" | ">=" | "<" | "<=" | "!=",
  threshold: number,
): boolean {
  switch (operator) {
    case ">": return value > threshold;
    case ">=": return value >= threshold;
    case "<": return value < threshold;
    case "<=": return value <= threshold;
    case "!=": return value !== threshold;
  }
}

/**
 * Pure local Zero-LLM page change & condition evaluator reusing `diffPageSnapshots`.
 * Triggers notifications or wakes a harness agent ONLY when an actual change meets the rule.
 */
export function evaluateWatchCondition(
  before: Pick<PageBaseline, "lines" | "tables" | "title" | "url">,
  after: Pick<PageBaseline, "lines" | "tables" | "title" | "url">,
  condition: WatchCondition,
): WatchEvaluation {
  const diff = diffPageSnapshots(before, after);
  if (diff.unchanged) {
    return { triggered: false, summary: "변화 없음", diff };
  }

  switch (condition.kind) {
    case "any_change":
      return {
        triggered: true,
        summary: `본문 +${diff.addedLines.length}/-${diff.removedLines.length}줄 · 표 변경 ${diff.tableChanges.length}건`,
        diff,
      };
    case "keyword_added": {
      const kw = condition.keyword.trim().toLowerCase();
      if (!kw) return { triggered: false, summary: "키워드 미지정", diff };
      const hitLine = diff.addedLines.find(line => line.toLowerCase().includes(kw));
      const hitRow = diff.tableChanges.find(
        row => row[0] === "추가" && row.join(" ").toLowerCase().includes(kw),
      );
      if (hitLine || hitRow) {
        return {
          triggered: true,
          summary: `키워드 '${condition.keyword}' 출현: ${(hitLine ?? hitRow?.slice(1).join(" | ") ?? "").slice(0, 120)}`,
          diff,
        };
      }
      return { triggered: false, summary: "지정 키워드 추가 없음", diff };
    }
    case "keyword_removed": {
      const kw = condition.keyword.trim().toLowerCase();
      if (!kw) return { triggered: false, summary: "키워드 미지정", diff };
      const hitLine = diff.removedLines.find(line => line.toLowerCase().includes(kw));
      const hitRow = diff.tableChanges.find(
        row => row[0] === "삭제" && row.join(" ").toLowerCase().includes(kw),
      );
      if (hitLine || hitRow) {
        return {
          triggered: true,
          summary: `키워드 '${condition.keyword}' 사라짐`,
          diff,
        };
      }
      return { triggered: false, summary: "지정 키워드 삭제 없음", diff };
    }
    case "table_row_added": {
      const added = diff.tableChanges.filter(row => row[0] === "추가");
      if (added.length > 0) {
        return {
          triggered: true,
          summary: `표에 새 행 ${added.length}건 추가됨`,
          diff,
        };
      }
      return { triggered: false, summary: "새 표 행 없음", diff };
    }
    case "number_threshold": {
      const afterNum = extractLabeledNumber(after.lines, condition.label);
      const beforeNum = extractLabeledNumber(before.lines, condition.label);
      if (afterNum === null) {
        return { triggered: false, summary: `'${condition.label}' 수치 없음`, diff };
      }
      if (afterNum !== beforeNum && compareThreshold(afterNum, condition.operator, condition.threshold)) {
        return {
          triggered: true,
          summary: `'${condition.label}' 수치 ${beforeNum ?? "?"} → ${afterNum} (조건 ${condition.operator} ${condition.threshold})`,
          diff,
          matchedNumber: afterNum,
        };
      }
      return {
        triggered: false,
        summary: `'${condition.label}' 수치 ${afterNum} (조건 미충족)`,
        diff,
        matchedNumber: afterNum,
      };
    }
  }
}

export type StoredWatch = {
  id: string;
  name: string;
  enabled: boolean;
  url: string;
  intervalMinutes: number;
  condition?: WatchCondition;
};

export async function syncWatchAlarms(watches: StoredWatch[]): Promise<void> {
  await cacheWatchDefinitions(watches);
  await pruneWatchBaselines(new Set(watches.map(w => w.id)));
  if (typeof chrome === "undefined" || !chrome.alarms) return;
  const existing = await chrome.alarms.getAll();
  const existingMap = new Map(existing.map(a => [a.name, a]));
  const wanted = new Map<string, StoredWatch>();
  for (const w of watches) {
    if (w.enabled) wanted.set(`${WATCH_ALARM_PREFIX}${w.id}`, w);
  }
  for (const alarm of existing) {
    if (alarm.name.startsWith(WATCH_ALARM_PREFIX) && !wanted.has(alarm.name)) {
      await chrome.alarms.clear(alarm.name);
    }
  }
  for (const [name, w] of wanted) {
    const period = Math.max(1, Math.min(1440, Math.round(w.intervalMinutes || 15)));
    const prev = existingMap.get(name);
    // Avoid unconditionally re-creating alarms on every SW wake-up/reconnect (which resets scheduledTime and starves watches).
    if (prev && prev.periodInMinutes === period) continue;
    await chrome.alarms.create(name, { periodInMinutes: period });
  }
}

export async function cacheWatchDefinitions(watches: StoredWatch[]): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [WATCH_DEFINITIONS_KEY]: watches }).catch(() => {});
}

export async function loadCachedWatches(): Promise<StoredWatch[]> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return [];
  const data = await chrome.storage.local.get(WATCH_DEFINITIONS_KEY).catch(() => ({} as Record<string, unknown>));
  return Array.isArray(data[WATCH_DEFINITIONS_KEY]) ? (data[WATCH_DEFINITIONS_KEY] as StoredWatch[]) : [];
}

const WATCH_PREFIX = "pageWatchBaseline:";
const keyFor = (id: string) => WATCH_PREFIX + id;
// Reserve space for settings, pairing, drafts and other extension records.
const WATCH_MAX_BYTES = 1024 * 1024;
const LOCAL_BUDGET = 8 * WATCH_MAX_BYTES;

export async function loadWatchBaseline(watchId: string): Promise<PageBaseline | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  const key = keyFor(watchId);
  const data = await chrome.storage.local.get(key);
  if (data[key]) return data[key] as PageBaseline;
  const legacy = await chrome.storage.local.get(WATCH_BASELINES_KEY);
  return (legacy[WATCH_BASELINES_KEY] as Record<string, PageBaseline> | undefined)?.[watchId] ?? null;
}

export function saveWatchBaseline(watchId: string, baseline: PageBaseline): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return Promise.resolve();
  baselineWriteChain = baselineWriteChain.catch(() => {}).then(async () => {
    const store = chrome.storage.local;
    const key = keyFor(watchId);
    const bytes = new TextEncoder().encode(JSON.stringify(baseline)).length + key.length;
    if (bytes > WATCH_MAX_BYTES) throw Error("감시 기준이 1 MiB를 초과했습니다. 이전 기준을 유지합니다.");
    const [used, prior] = await Promise.all([store.getBytesInUse(null), store.getBytesInUse(key)]);
    if (used - prior + bytes > LOCAL_BUDGET) throw Error("감시 저장 공간이 부족합니다. 사용하지 않는 감시를 삭제하세요.");
    await store.set({[key]: baseline});
  });
  return baselineWriteChain;
}

export function pruneWatchBaselines(validIds: Set<string>): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return Promise.resolve();
  baselineWriteChain = baselineWriteChain.catch(() => {}).then(async () => {
    const store = chrome.storage.local;
    const keys = typeof store.getKeys === "function" ? await store.getKeys() : Object.keys(await store.get(null));
    const remove = keys.filter(k => k.startsWith(WATCH_PREFIX) && !validIds.has(k.slice(WATCH_PREFIX.length)));
    if (remove.length) await store.remove(remove);
    const old = (await store.get(WATCH_BASELINES_KEY))[WATCH_BASELINES_KEY] as Record<string, PageBaseline> | undefined;
    if (!old) return;
    const replacements = Object.entries(old).filter(([id]) => validIds.has(id) && !keys.includes(keyFor(id)));
    // Replace the old map in one storage operation. A quota error preserves the old baseline.
    await store.set({[WATCH_BASELINES_KEY]: {}, ...Object.fromEntries(replacements.map(([id,v]) => [keyFor(id),v]))});
    await store.remove(WATCH_BASELINES_KEY);
  });
  return baselineWriteChain;
}
