import { sessionActivity, maskedDiagnosticBundle, formatDiagnosticMarkdown } from "../src/sidepanel/browser-activity";
import { tableReport, tablesToCsv, tablesToMarkdown } from "../src/sidepanel/table-export";
import { savePlan } from "../src/sidepanel/save-as";
import type { UiMessage } from "../src/sidepanel/workbench-state";

function makeToolMsg(id: string, sessionID: string, tool: string, outcome: Record<string, unknown>, start = 1000, end = 1250): UiMessage {
  return {
    info: { id, sessionID, role: "assistant" },
    parts: [{
      id: `${id}:p`,
      callID: `call-${id}`,
      sessionID,
      type: "tool",
      tool,
      state: {
        status: outcome.ok === false ? "error" : "completed",
        output: JSON.stringify(outcome),
        time: { start, end },
      },
    }],
  };
}

describe("F3 local diagnostics & masked export, F4 multi-tab table export, save-as reserved commands", () => {
  it("F3 aggregates per-tool timing/failure bottlenecks and redacts sensitive fields in exports", () => {
    const messages: UiMessage[] = [
      makeToolMsg("m1", "ses_secret_1234567890", "browser_click", {
        ok: false,
        tool: "browser_click",
        operationId: "op-1",
        error: {
          code: "ELEMENT_NOT_INTERACTABLE",
          message: "covered at https://private.corp/secret?token=sk-12345",
          details: { coveredBy: { tag: "iframe", iframeSrc: "https://consent.test/x" } },
        },
      }, 1000, 1400),
      makeToolMsg("m2", "ses_secret_1234567890", "browser_snapshot", {
        ok: true,
        tool: "browser_snapshot",
        operationId: "op-1",
        data: { tabId: 1 },
      }, 1500, 1620),
    ];
    const act = sessionActivity(messages, "ses_secret_1234567890");
    expect(act.calls).toBe(2);
    expect(act.failed).toBe(1);
    expect(act.causes["가림(오버레이)"]).toBe(1);
    expect(act.byTool.browser_click).toMatchObject({ calls: 1, failed: 1, totalMs: 400, measured: 1 });
    expect(act.byTool.browser_snapshot).toMatchObject({ calls: 1, failed: 0, totalMs: 120, measured: 1 });

    const bundle = maskedDiagnosticBundle(act, {
      sessionId: "ses_secret_1234567890",
      apiVersion: "v2",
      tokens: 12345,
      wholeSession: true,
      exportedAt: "2026-12-18T00:00:00Z",
    });
    const serialized = JSON.stringify(bundle);
    expect(bundle.redacted).toBe(true);
    expect(serialized).not.toContain("ses_secret_1234567890");
    expect(serialized).not.toContain("private.corp");
    expect(serialized).not.toContain("sk-12345");
    expect(bundle.summary.failRatePct).toBe(50);

    const md = formatDiagnosticMarkdown(act, {
      sessionId: "ses_secret_1234567890",
      apiVersion: "v2",
      tokens: 12345,
      wholeSession: true,
      exportedAt: "2026-12-18T00:00:00Z",
    });
    expect(md).toContain("가림(오버레이)");
    expect(md).toContain("browser_click");
    expect(md).not.toContain("ses_secret_1234567890");
  });

  it("F4 collects multi-tab tables, neutralizes CSV formula injection, and formats GFM Markdown", () => {
    const messages: UiMessage[] = [
      makeToolMsg("t1", "ses1", "browser_extract", {
        ok: true,
        tool: "browser_extract",
        operationId: "op-multi",
        data: {
          tabId: 10,
          title: "매출 요약",
          headers: ["품목", "금액"],
          rows: [["노트북, 16인치", "=SUM(A1:A2)"], ["키보드 | 한글", "120,000"]],
        },
      }),
      makeToolMsg("t2", "ses1", "browser_extract", {
        ok: true,
        tool: "browser_extract",
        operationId: "op-multi",
        data: {
          tabId: 11,
          title: "재고",
          headers: ["코드", "수량"],
          rows: [["SKU-1", "5"]],
        },
      }),
    ];
    const {tables, operationTabs:tabs} = tableReport(messages, "ses1",
      { id: "op-multi", clientId: "c1", currentTab: 11, tabs: [10, 11], state: "running", generation: 1 } as any);
    expect(tables).toHaveLength(2);
    expect(tables[0]!.tabId).toBe(10);
    expect(tables[1]!.tabId).toBe(11);
    expect(tabs).toEqual([
      { tabId: 10, current: false, calls: 1, tables: 1 },
      { tabId: 11, current: true, calls: 1, tables: 1 },
    ]);

    const csv = tablesToCsv(tables);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"노트북, 16인치"');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("Tab 10");
    expect(csv).toContain("Tab 11");

    const md = tablesToMarkdown(tables);
    expect(md).toContain("### 표 1 (탭 10) — 매출 요약");
    expect(md).toContain("키보드 \\| 한글");
    expect(md).toContain("### 표 2 (탭 11) — 재고");
  });

  it("savePlan blocks all 6 built-in composer commands for command kind", () => {
    for (const reserved of ["compact", "new", "sessions", "models", "skills", "commands"]) {
      expect(() => savePlan({ kind: "command", name: reserved, description: "desc", content: "body" }, "/work")).toThrow();
    }
    expect(savePlan({ kind: "command", name: "weekly-check", description: "desc", content: "body" }, "/work").relative)
      .toBe(".opencode/command/weekly-check.md");
  });
});

it("exports real single and partial batch table pages exactly once and only for the current conversation", () => {
  const first = makeToolMsg("m1","s","browser_extract", {ok:true, tool:"browser_extract",operationId:"active",
    data:{tabId:2, header:["항목","값"], rows:[["상품","B"],["가격","18000"]], truncated:true}});
  first.parts.push({...first.parts[0]!});
  first.parts.push({...first.parts[0]!,callID:"outside",sessionID:"other"});
  const partial = makeToolMsg("m2","s","browser_batch", {ok:false,tool:"browser_batch",operationId:"active",data:{steps:[
    {ok:true,tool:"browser_extract",data:{tabId:3,header:["합계"],rows:[["12"]]}},
    {ok:false,tool:"browser_extract",data:{tabId:3,header:["wrong"],rows:[["wrong"]]}}
  ]}});
  const all = [first, partial, makeToolMsg("m3","s","browser_extract",{ok:true,tool:"browser_extract",operationId:"old",data:{tabId:2,header:["Earlier"],rows:[["previous"]]}})];
  const {tables, operationTabs} = tableReport(all,"s",{id:"active",currentTab:3,tabs:[2,3]} as any);
  expect(tables.map(t=>t.headers)).toEqual([["항목","값"],["합계"],["Earlier"]]);
  expect(tables[0]).toMatchObject({truncated:true});
  expect(tablesToCsv(tables)).toContain("항목,값\r\n상품,B");
  expect(operationTabs).toEqual([
    {tabId:2,current:false,calls:1,tables:1},{tabId:3,current:true,calls:1,tables:1},
  ]);
});

it("includes every table in one tool result and escapes markup and command-like values", () => {
  const {tables} = tableReport([makeToolMsg("m","s","browser_extract",{ok:true,tool:"browser_extract",data:{tables:[
    {title:"A\nB",header:["<b>"],rows:[["   =1+1"],["item\rorder"]]},
    {title:"C",header:["Name"],rows:[["<img src=x>"]]}
  ]}})],"s");
  expect(tables).toHaveLength(2);
  expect(tablesToCsv(tables)).toContain("'=1+1");
  expect(tablesToMarkdown(tables)).toContain("&lt;img src=x&gt;");
  expect(tablesToMarkdown(tables)).not.toMatch(/<b>|item\rorder|A\nB/);
});

it("reports nearest-rank latency percentiles, filters unknown sessions and keeps credentials out", () => {
  const messages = [1,2,3,4,500].map((ms,i) => makeToolMsg("c"+i,"secret-session","browser_click",
    {ok:true, tool:"browser_click",data:{text:"do not copy page data"}}, 1000, 1000+ms));
  messages.push(makeToolMsg("w","secret-session","browser_wait",{ok:true, tool:"browser_wait"}, 10, 410));
  messages.push(makeToolMsg("missing","secret-session","browser_wait",{ok:true, tool:"browser_wait"}, 30, 10));
  const a = sessionActivity(messages,"secret-session");
  const opts = {sessionId:"secret-session",apiVersion:"v2",wholeSession:false};
  const bundle = maskedDiagnosticBundle(a,opts);
  expect(bundle.summary.latency).toEqual({
    calls:{measured:6,p50Ms:3,p95Ms:500},waits:{measured:1,p50Ms:400,p95Ms:400},
  });
  expect(bundle.byTool.find(t=>t.tool==="browser_click")).toMatchObject({p50Ms:3,p95Ms:500});
  expect(JSON.stringify(bundle)).not.toMatch(/secret|do not copy/);
  expect(formatDiagnosticMarkdown(a,opts)).toContain("p95");
  expect(maskedDiagnosticBundle(sessionActivity([],"s"),opts).summary.latency.waits).toEqual({measured:0,p50Ms:null,p95Ms:null});
});
