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

import { vi, afterEach, beforeEach } from "vitest";
import { cacheWatchDefinitions, compareWatch, loadCachedWatches, loadWatchBaseline, pruneWatchBaselines, rememberCheck, saveWatchBaseline, syncWatchAlarms, WATCH_ALARM_PREFIX, type StoredWatch, type WatchPage } from "../src/background/page-watch";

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

it("says what it found in the user's words", () => {
  const before = base({ lines: ["사내 공지", "대기 티켓: 7건"] });
  const after = base({ lines: ["사내 공지", "대기 티켓: 12건", "긴급 배포 공지"], tables: [{ columns: ["번호", "제목"], rows: [["101", "점검 안내"], ["102", "긴급 배포"]] }] });
  const says = (condition: WatchCondition, now = after) => evaluateWatchCondition(before, now, condition).summary;
  expect(says({ kind: "any_change" })).toBe("새 글 2줄, 지워진 글 1줄, 표에서 바뀐 행 1개 · ‘대기 티켓: 12건’");
  expect(says({ kind: "any_change" }, base({ lines: ["사내 공지"] }))).toBe("지워진 글 1줄");
  expect(says({ kind: "any_change" }, before)).toBe("변화 없음");
  expect(says({ kind: "keyword_added", keyword: "긴급" })).toBe("‘긴급’ 문구가 나타났습니다: 긴급 배포 공지");
  expect(says({ kind: "keyword_added", keyword: "완료" })).toBe("‘완료’ 문구는 새로 나타나지 않았습니다.");
  expect(says({ kind: "keyword_removed", keyword: "7건" })).toBe("‘7건’ 문구가 사라졌습니다.");
  expect(says({ kind: "keyword_removed", keyword: "공지" })).toBe("‘공지’ 문구는 사라지지 않았습니다.");
  expect(says({ kind: "keyword_added", keyword: " " })).toBe("찾을 문구가 정해지지 않았습니다.");
  expect(says({ kind: "table_row_added" })).toBe("표에 새 행 1개가 생겼습니다: 102 | 긴급 배포");
  expect(says({ kind: "table_row_added" }, base({ lines: ["다른 글"] }))).toBe("표에 새 행은 없습니다.");
  const tickets = (operator: ">=" | "!=", threshold: number, label = "대기 티켓") => says({ kind: "number_threshold", label, operator, threshold });
  expect(tickets(">=", 10)).toBe("‘대기 티켓’ 숫자가 7에서 12로 바뀌었습니다.");
  expect(tickets(">=", 20)).toBe("‘대기 티켓’ 숫자는 12입니다. 아직 20 이상이 아닙니다.");
  expect(tickets("!=", 12)).toBe("‘대기 티켓’ 숫자는 12입니다.");
  expect(tickets(">=", 1, "재고")).toBe("‘재고’ 숫자를 찾지 못했습니다.");
});

describe("what a look at a watched page comes to", () => {
  const watch: StoredWatch = { id: "w", name: "결재함", enabled: true, url: "https://demo.test/inbox", intervalMinutes: 15, condition: { kind: "any_change" } };
  const page = (more: Partial<WatchPage> = {}): WatchPage => ({ url: "https://demo.test/inbox", title: "결재함", lines: ["문서 1건"], tables: [], asksLogin: false, ...more });
  const login = page({ url: "https://sso.test/login", lines: ["아이디", "비밀번호"], asksLogin: true });
  const report = vi.fn(async (_event: string, summary: string): Promise<string | null> => summary);
  let data: Record<string, any>;
  beforeEach(() => {
    data = {};
    report.mockClear();
    vi.stubGlobal("chrome", { storage: { local: {
      get: async (key: string | null) => key === null ? data : { [key]: data[key] },
      set: async (items: Record<string, unknown>) => { Object.assign(data, structuredClone(items)); },
      remove: async (key: string | string[]) => { for (const k of [key].flat()) delete data[k]; },
      getBytesInUse: async () => 0,
    } } });
  });

  it("starts from the first look, and reports a change once", async () => {
    expect(await compareWatch(watch, page(), report)).toEqual({ summary: "지금 화면을 기준으로 저장했습니다. 다음 확인부터 비교합니다." });
    expect(await compareWatch(watch, page(), report)).toEqual({ summary: "변화 없음" });
    expect(await compareWatch(watch, page({ lines: ["문서 1건", "문서 2건"] }), report)).toEqual({ changed: true, summary: "새 글 1줄 · ‘문서 2건’" });
    expect(report).toHaveBeenCalledOnce();
    expect((await compareWatch(watch, page({ lines: ["문서 1건", "문서 2건"] }), report)).changed).toBeUndefined();
  });

  it("reports a change again, as the same one, when the Bridge did not hear of it", async () => {
    await compareWatch(watch, page(), report);
    report.mockResolvedValueOnce(null);
    const missed = await compareWatch(watch, page({ lines: ["문서 2건"] }), report);
    expect(missed.changed).toBeUndefined();
    expect(missed.summary).toContain("Bridge에 전하지 못했습니다");
    expect((await compareWatch(watch, page({ lines: ["문서 2건"] }), report)).changed).toBe(true);
    expect(report.mock.calls[0]![0]).toBe(report.mock.calls[1]![0]);
  });

  it("does not take a login page for a change, and goes on from where it was after the login", async () => {
    await compareWatch(watch, page(), report);
    const out = await compareWatch(watch, login, report);
    expect(out).toMatchObject({ asksLogin: true, summary: expect.stringContaining("로그인이 풀려") });
    // The same page can ask for a login without moving to another address.
    expect((await compareWatch(watch, page({ lines: ["아이디"], asksLogin: true }), report)).asksLogin).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect((await compareWatch(watch, page({ lines: ["문서 1건", "문서 2건"] }), report)).changed).toBe(true);
  });

  it("keeps no login page as the first look, but watches a public page that has a login box", async () => {
    expect((await compareWatch(watch, login, report)).asksLogin).toBe(true);
    expect(Object.keys(data)).toEqual([]);
    const boxed = (lines: string[], asksLogin = true) => page({ url: "https://demo.test/inbox?lang=ko", lines, asksLogin });
    expect((await compareWatch(watch, boxed(["새 소식"]), report)).summary).toContain("기준으로 저장했습니다");
    expect((await compareWatch(watch, boxed(["새 소식", "둘째 소식"]), report)).changed).toBe(true);
    // Logging in there changes the page, but not because of news.
    expect((await compareWatch(watch, boxed(["내 문서"], false), report)).summary).toContain("기준으로 저장했습니다");
  });

  it("starts with a page that has a login box of its own, wherever its address leads", async () => {
    for (const url of ["https://www.demo.test/inbox", "https://demo.test/", "https://demo.test/inbox/home.do", "https://demo.test/authors/blogInfo"]) {
      data = {};
      const boxed = (lines: string[]) => page({ url, lines, asksLogin: true });
      expect((await compareWatch(watch, boxed(["새 소식"]), report)).summary, url).toContain("기준으로 저장했습니다");
      expect((await compareWatch(watch, boxed(["둘째 소식"]), report)).changed, url).toBe(true);
    }
    for (const url of ["https://demo.test/member/loginForm.do", "https://demo.test/userLogin", "https://demo.test/accounts/sign-in", "https://demo.test/oauth2/authorize"]) {
      data = {};
      expect((await compareWatch(watch, page({ url, asksLogin: true }), report)).asksLogin, url).toBe(true);
      expect(Object.keys(data), url).toEqual([]);
    }
  });

  it("starts over when the watch is given another address, and leaves looks from before this version alone", async () => {
    await compareWatch(watch, page(), report);
    const moved = { ...watch, url: "https://demo.test/other" };
    // The new page may have a login box where the old one had none.
    expect((await compareWatch(moved, page({ url: moved.url, lines: ["다른 화면"], asksLogin: true }), report)).summary).toContain("기준으로 저장했습니다");
    data = { "pageWatchBaseline:w": base({ id: "w", url: watch.url, lines: ["문서 1건"], tables: [] }) };
    expect((await compareWatch(watch, page({ lines: ["문서 2건"], asksLogin: true }), report)).changed).toBe(true);
    data = { "pageWatchBaseline:w": base({ id: "w", url: watch.url, lines: ["문서 1건"], tables: [] }) };
    expect((await compareWatch(watch, login, report)).asksLogin).toBe(true);
  });

  it("remembers the last look at every page until the watch is deleted", async () => {
    expect(await rememberCheck("w", { summary: "변화 없음" })).toBeUndefined();
    await rememberCheck("v", { summary: "로그인", asksLogin: true });
    expect(await rememberCheck("v", { summary: "로그인", asksLogin: true })).toMatchObject({ asksLogin: true });
    expect(data.pageWatchChecked).toEqual({ w: { at: expect.any(Number), summary: "변화 없음" }, v: { at: expect.any(Number), summary: "로그인", asksLogin: true } });
    await pruneWatchBaselines(new Set(["v"]));
    expect(Object.keys(data.pageWatchChecked)).toEqual(["v"]);
  });
});
