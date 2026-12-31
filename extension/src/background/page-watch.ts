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

const BOUNDS = { ">": "초과", ">=": "이상", "<": "미만", "<=": "이하" };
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
  // A changed row names what happened to it and its table before its cells.
  const cut = (text: string) => text.replace(/\s+/g, " ").slice(0, 120), rowText = (row?: string[]) => (row ?? []).slice(2).join(" | ");

  switch (condition.kind) {
    case "any_change": {
      const counts = ([["새 글", diff.addedLines.length, "줄"], ["지워진 글", diff.removedLines.length, "줄"], ["표에서 바뀐 행", diff.tableChanges.length, "개"]] as const)
        .filter(([, n]) => n).map(([what, n, unit]) => `${what} ${n}${unit}`).join(", ");
      const first = diff.addedLines[0];
      return { triggered: true, summary: counts + (first ? ` · ‘${cut(first)}’` : ""), diff };
    }
    case "keyword_added": {
      const kw = condition.keyword.trim().toLowerCase();
      if (!kw) return { triggered: false, summary: "찾을 문구가 정해지지 않았습니다.", diff };
      const hitLine = diff.addedLines.find(line => line.toLowerCase().includes(kw));
      const hitRow = diff.tableChanges.find(
        row => row[0] === "추가" && row.join(" ").toLowerCase().includes(kw),
      );
      if (hitLine || hitRow) {
        return {
          triggered: true,
          summary: `‘${condition.keyword}’ 문구가 나타났습니다: ${cut(hitLine ?? rowText(hitRow))}`,
          diff,
        };
      }
      return { triggered: false, summary: `‘${condition.keyword}’ 문구는 새로 나타나지 않았습니다.`, diff };
    }
    case "keyword_removed": {
      const kw = condition.keyword.trim().toLowerCase();
      if (!kw) return { triggered: false, summary: "찾을 문구가 정해지지 않았습니다.", diff };
      const hitLine = diff.removedLines.find(line => line.toLowerCase().includes(kw));
      const hitRow = diff.tableChanges.find(
        row => row[0] === "삭제" && row.join(" ").toLowerCase().includes(kw),
      );
      if (hitLine || hitRow) {
        return {
          triggered: true,
          summary: `‘${condition.keyword}’ 문구가 사라졌습니다.`,
          diff,
        };
      }
      return { triggered: false, summary: `‘${condition.keyword}’ 문구는 사라지지 않았습니다.`, diff };
    }
    case "table_row_added": {
      const added = diff.tableChanges.filter(row => row[0] === "추가");
      if (added.length > 0) {
        return {
          triggered: true,
          summary: `표에 새 행 ${added.length}개가 생겼습니다: ${cut(rowText(added[0]))}`,
          diff,
        };
      }
      return { triggered: false, summary: "표에 새 행은 없습니다.", diff };
    }
    case "number_threshold": {
      const afterNum = extractLabeledNumber(after.lines, condition.label);
      const beforeNum = extractLabeledNumber(before.lines, condition.label);
      if (afterNum === null) {
        return { triggered: false, summary: `‘${condition.label}’ 숫자를 찾지 못했습니다.`, diff };
      }
      if (afterNum !== beforeNum && compareThreshold(afterNum, condition.operator, condition.threshold)) {
        return {
          triggered: true,
          summary: beforeNum === null ? `‘${condition.label}’ 숫자가 ${afterNum}입니다.` : `‘${condition.label}’ 숫자가 ${beforeNum}에서 ${afterNum}로 바뀌었습니다.`,
          diff,
          matchedNumber: afterNum,
        };
      }
      return {
        triggered: false,
        summary: `‘${condition.label}’ 숫자는 ${afterNum}입니다.${condition.operator === "!=" ? "" : ` 아직 ${condition.threshold} ${BOUNDS[condition.operator]}이 아닙니다.`}`,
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

const WATCH_CHECKED_KEY = "pageWatchChecked";
const WATCH_PREFIX = "pageWatchBaseline:";
const keyFor = (id: string) => WATCH_PREFIX + id;
// Reserve space for settings, pairing, drafts and other extension records.
const WATCH_MAX_BYTES = 1024 * 1024;
const LOCAL_BUDGET = 8 * WATCH_MAX_BYTES;

/** The look a later one is compared with: which address was asked for, and whether the page asked for a login even then. */
type WatchBaseline = PageBaseline & { watchUrl?: string; asksLogin?: boolean };

export async function loadWatchBaseline(watchId: string): Promise<WatchBaseline | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  const key = keyFor(watchId);
  const data = await chrome.storage.local.get(key);
  if (data[key]) return data[key] as WatchBaseline;
  const legacy = await chrome.storage.local.get(WATCH_BASELINES_KEY);
  return (legacy[WATCH_BASELINES_KEY] as Record<string, PageBaseline> | undefined)?.[watchId] ?? null;
}

export function saveWatchBaseline(watchId: string, baseline: WatchBaseline): Promise<void> {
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
    const checked = Object.entries(((await store.get(WATCH_CHECKED_KEY))[WATCH_CHECKED_KEY] ?? {}) as Checks), kept = checked.filter(([id]) => validIds.has(id));
    if (kept.length < checked.length) await store.set({ [WATCH_CHECKED_KEY]: Object.fromEntries(kept) });
    const old = (await store.get(WATCH_BASELINES_KEY))[WATCH_BASELINES_KEY] as Record<string, PageBaseline> | undefined;
    if (!old) return;
    const replacements = Object.entries(old).filter(([id]) => validIds.has(id) && !keys.includes(keyFor(id)));
    // Replace the old map in one storage operation. A quota error preserves the old baseline.
    await store.set({[WATCH_BASELINES_KEY]: {}, ...Object.fromEntries(replacements.map(([id,v]) => [keyFor(id),v]))});
    await store.remove(WATCH_BASELINES_KEY);
  });
  return baselineWriteChain;
}

// --- One look at a watched page ------------------------------------------------------------------

export type WatchPage = Pick<PageBaseline, "url" | "title" | "lines" | "tables"> & { asksLogin: boolean };
/** What a look came to. `changed`: it found a change and the Bridge knows; `asksLogin`: a login page stood in the way. */
export type WatchResult = { summary: string; changed?: true; asksLogin?: true };
type Checks = Record<string, WatchResult & { at: number }>;

const place = (url: string) => { try { const { hostname, pathname } = new URL(url); return { host: hostname.replace(/^www\./, ""), path: pathname }; } catch { return { host: url, path: "" }; } };
/** Words of a login page's address, as in /member/loginForm.do or /accounts/sign-in. */
const LOGIN_WORDS = /(?:log|sign)(?:in|on)\b|\blog(?:in|on)|\b(?:log|sign) (?:in|on)\b|\b(?:sso|saml|adfs|o?auth(?!ors?\b))/i;
/** Whether a login page stands in for the watched one. A public page may well have a login box of its own. */
function loginInTheWay(watch: StoredWatch, before: WatchBaseline | null, page: WatchPage): boolean {
  if (!page.asksLogin) return false;
  // A look at the address the watch had before says nothing about this one.
  const last = (before?.watchUrl ?? watch.url) === watch.url ? before : null;
  if (last?.asksLogin !== undefined) return !last.asksLogin;
  const from = place(last?.url ?? watch.url), to = place(page.url);
  // Kept by mistake, a login page is replaced after the login. A page never kept would never be watched.
  return to.host !== from.host || (to.path !== from.path && LOGIN_WORDS.test(to.path.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-z]+/gi, " ")));
}

/** Compares the page with the last look at it. `report` tells the Bridge of a change and answers with what to say about it, or null when it could not. */
export async function compareWatch(watch: StoredWatch, page: WatchPage, report: (event: string, summary: string) => Promise<string | null>): Promise<WatchResult> {
  const before = await loadWatchBaseline(watch.id);
  if (loginInTheWay(watch, before, page)) return { asksLogin: true, summary: "로그인이 풀려 페이지를 확인하지 못했습니다. 로그인해 두면 다음 확인 때 이어서 비교합니다." };
  const keep = () => saveWatchBaseline(watch.id, { ...page, id: watch.id, tabId: 0, capturedAt: Date.now(), persistent: true, watchUrl: watch.url });
  // Another address, or the same page after a login, says nothing about what is new.
  if (!before || (before.watchUrl ?? watch.url) !== watch.url || (before.asksLogin && !page.asksLogin)) {
    await keep();
    return { summary: "지금 화면을 기준으로 저장했습니다. 다음 확인부터 비교합니다." };
  }
  const { triggered, summary } = evaluateWatchCondition(before, page, watch.condition ?? { kind: "any_change" });
  if (!triggered) { await keep(); return { summary }; }
  // Until the Bridge has heard of it the old look stays, so the next check finds the same change under the same name.
  const told = await report(`change-${before.capturedAt}`, summary);
  if (told === null) return { summary: "변화를 찾았지만 Bridge에 전하지 못했습니다. 다음 확인 때 다시 알립니다." };
  await keep();
  return { changed: true, summary: told };
}

/** Keeps when a page was last looked at and what came of it, for the list of watches. Answers with the look before. */
export async function rememberCheck(watchId: string, result: WatchResult): Promise<Checks[string] | undefined> {
  let last: Checks[string] | undefined;
  baselineWriteChain = baselineWriteChain.catch(() => {}).then(async () => {
    const store = chrome.storage.local, checks = ((await store.get(WATCH_CHECKED_KEY))[WATCH_CHECKED_KEY] ?? {}) as Checks;
    last = checks[watchId];
    await store.set({ [WATCH_CHECKED_KEY]: { ...checks, [watchId]: { ...result, at: Date.now() } } });
  });
  await baselineWriteChain;
  return last;
}
