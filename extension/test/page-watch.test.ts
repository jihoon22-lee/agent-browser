import { describe, expect, it } from "vitest";
import { evaluateWatchCondition, type WatchCondition } from "../src/background/page-watch";
import type { PageBaseline } from "../src/background/page-diff";

const base = (overrides: Partial<PageBaseline>): PageBaseline => ({
  id: "b1",
  tabId: 1,
  url: "https://portal.example.com/notices",
  title: "사내 공지",
  capturedAt: 1_000,
  persistent: true,
  lines: ["사내 공지", "미결재 건수: 3건", "정상 운영 중"],
  tables: [{ columns: ["번호", "제목"], rows: [["101", "점검 안내"]] }],
  ...overrides,
});

describe("Zero-LLM page watch condition evaluator", () => {
  it("does not trigger when page content is unchanged", () => {
    const before = base({});
    const after = base({ capturedAt: 2_000 });
    const res = evaluateWatchCondition(before, after, { kind: "any_change" });
    expect(res.triggered).toBe(false);
  });

  it("triggers on keyword_added and table_row_added without calling any LLM", () => {
    const before = base({});
    const after = base({
      lines: ["사내 공지", "미결재 건수: 5건", "긴급 배포 공지 등록"],
      tables: [
        {
          columns: ["번호", "제목"],
          rows: [
            ["101", "점검 안내"],
            ["102", "긴급 배포 공지"],
          ],
        },
      ],
    });
    const kw = evaluateWatchCondition(before, after, { kind: "keyword_added", keyword: "긴급" });
    expect(kw.triggered).toBe(true);
    expect(kw.summary).toContain("긴급");

    const row = evaluateWatchCondition(before, after, { kind: "table_row_added" });
    expect(row.triggered).toBe(true);
    expect(row.diff.tableChanges.some(r => r[0] === "추가")).toBe(true);
  });

  it("evaluates numeric threshold changes on labeled metrics", () => {
    const before = base({ lines: ["대기 티켓: 4건"] });
    const after = base({ lines: ["대기 티켓: 12건"] });
    const cond: WatchCondition = {
      kind: "number_threshold",
      label: "대기 티켓",
      operator: ">=",
      threshold: 10,
    };
    const hit = evaluateWatchCondition(before, after, cond);
    expect(hit.triggered).toBe(true);
    expect(hit.matchedNumber).toBe(12);

    const miss = evaluateWatchCondition(before, base({ lines: ["대기 티켓: 7건"] }), cond);
    expect(miss.triggered).toBe(false);
  });
});

import { vi, afterEach } from "vitest";
import { cacheWatchDefinitions, loadCachedWatches, loadWatchBaseline, pruneWatchBaselines, saveWatchBaseline, syncWatchAlarms, WATCH_ALARM_PREFIX } from "../src/background/page-watch";

afterEach(()=>vi.unstubAllGlobals());

it("migrates old baselines, updates one watch without rewriting others, and removes deleted data", async()=>{
  const data:Record<string,any>={pageWatchBaselines:{old:base({id:"old"}),deleted:base({id:"deleted"})}};
  const set=vi.fn(async (items:Record<string,unknown>)=>{Object.assign(data,items);});
  const get=vi.fn(async (key?:string|string[])=>Object.fromEntries((typeof key==="string"?[key]:key??Object.keys(data)).map(k=>[k,data[k]])));
  const remove=vi.fn(async (key:string|string[])=>{for(const k of [key].flat())delete data[k];});
  const clear=vi.fn(),create=vi.fn();
  vi.stubGlobal("chrome",{storage:{local:{get,set,remove,getKeys:async()=>Object.keys(data),getBytesInUse:async()=>0}},alarms:{getAll:async()=>[
    {name:WATCH_ALARM_PREFIX+"old",periodInMinutes:15},{name:WATCH_ALARM_PREFIX+"deleted"},{name:"other"}],clear,create}});
  const active={id:"old",name:"w",enabled:true,url:"https://example.test",intervalMinutes:15};
  const defs=[active,{...active,id:"second",intervalMinutes:5},{...active,id:"inactive",enabled:false}];
  expect((await loadWatchBaseline("old"))?.id).toBe("old");
  await syncWatchAlarms(defs);
  expect(await loadCachedWatches()).toEqual(defs);
  expect(create).toHaveBeenCalledExactlyOnceWith(WATCH_ALARM_PREFIX+"second",{periodInMinutes:5});
  expect(clear).toHaveBeenCalledExactlyOnceWith(WATCH_ALARM_PREFIX+"deleted");
  expect(await loadWatchBaseline("deleted")).toBeNull();
  expect(data.pageWatchBaselines).toBeUndefined();
  set.mockClear();
  await Promise.all([saveWatchBaseline("second",base({id:"second"})),saveWatchBaseline("old",base({id:"old",title:"update"}))]);
  expect(set.mock.calls.every(([obj])=>Object.keys(obj).length===1)).toBe(true);
  expect(Object.keys(set.mock.calls[0]![0])[0]).not.toBe(Object.keys(set.mock.calls[1]![0])[0]);
  expect((await loadWatchBaseline("old"))?.title).toBe("update");
  await pruneWatchBaselines(new Set(["old"]));
  expect(await loadWatchBaseline("second")).toBeNull();
  await cacheWatchDefinitions([]);
  expect(await loadCachedWatches()).toEqual([]);
});

it("rejects oversized watch data and retains the last usable snapshot",async()=>{
  const set=vi.fn();
  vi.stubGlobal("chrome",{storage:{local:{get:async()=>({}),getBytesInUse:async()=>0,set}}});
  await expect(saveWatchBaseline("a",base({lines:["가".repeat(500000)]}))).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
});

it("compares removed text and table-only changes and ignores empty conditions", () => {
  const before = base({});
  const without = base({ lines: ["사내 공지"], tables: [] });
  const check = (cond: WatchCondition) => evaluateWatchCondition(before, without, cond).triggered;
  expect(check({ kind: "keyword_removed", keyword: "운영" })).toBe(true);
  expect(check({ kind: "keyword_removed", keyword: "점검" })).toBe(true);
  expect(check({ kind: "keyword_removed", keyword: "다른 값" })).toBe(false);
  expect(check({ kind: "keyword_removed", keyword: "  " })).toBe(false);
  expect(check({ kind: "keyword_added", keyword: "  " })).toBe(false);
  expect(check({ kind: "keyword_added", keyword: "부재" })).toBe(false);
  expect(evaluateWatchCondition(without, before, { kind: "keyword_added", keyword: "점검" }).triggered).toBe(true);
  expect(check({ kind: "table_row_added" })).toBe(false);
  expect(check({ kind: "any_change" })).toBe(true);
});

it("evaluates negative amounts, separators, literal labels and missing metrics", () => {
  const after = base({ lines: ["건수 [1] -1,200.5"] });
  const changed = (operator: ">" | ">=" | "<" | "<=" | "!=", threshold: number, label = "건수 [1]") =>
    evaluateWatchCondition(base({}), after, { kind: "number_threshold", label, operator, threshold }).triggered;
  expect(changed(">", -1300)).toBe(true);
  expect(changed("<", -1000)).toBe(true);
  expect(changed("<=", -1200.5)).toBe(true);
  expect(changed("!=", -1200.5)).toBe(false);
  expect(changed("!=", 0, "기타")).toBe(false);
  expect(changed(">=", 0, "")).toBe(false);
});

it("recovers on a later write after quota rejection and behaves predictably without storage", async () => {
  const usage = vi.fn(async (k: unknown) => k === null ? 8 * 1024 * 1024 : 0);
  const set = vi.fn(async () => {});
  vi.stubGlobal("chrome", { storage: { local: { getBytesInUse: usage, set, get: vi.fn(async()=>{throw Error("offline");}) } } });
  await expect(saveWatchBaseline("a", base({}))).rejects.toThrow("저장 공간");
  usage.mockResolvedValue(0);
  await saveWatchBaseline("a", base({}));
  expect(set).toHaveBeenCalledOnce();
  expect(await loadCachedWatches()).toEqual([]);
  vi.stubGlobal("chrome", undefined);
  expect(await loadCachedWatches()).toEqual([]);
  expect(await loadWatchBaseline("a")).toBeNull();
  await pruneWatchBaselines(new Set());
  await cacheWatchDefinitions([]);
  await saveWatchBaseline("a", base({}));
  await syncWatchAlarms([]);
});
