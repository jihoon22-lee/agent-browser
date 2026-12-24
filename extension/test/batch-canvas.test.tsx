import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { BatchRunnerView } from "../src/canvas/BatchRunnerView";

let root: Root;
let host: HTMLElement;
let calls: Array<{method:string; params:Record<string,any>}>;
let batch: Record<string,any>;
let handle: (method:string,params:Record<string,any>)=>unknown;
const button = (text:string) => [...host.querySelectorAll("button")].find(b=>b.textContent?.includes(text))!;
const click = async(text:string) => act(async()=>{button(text).click();});
const render = async(id?:string) => act(async()=>root.render(<BatchRunnerView batchId={id}/>));
const set = async(el: HTMLInputElement | HTMLSelectElement, v:string)=>act(async()=>{
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")!.set!.call(el,v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement?"change":"input",{bubbles:true}));
});
const playbook = {id:"pb",name:"Demo",steps:[],variables:[{name:"tag",label:"tag"}]};
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host = document.createElement("div");document.body.append(host);
  root = createRoot(host);
  calls=[];
  batch={id:"j",name:"Large",total:5000,succeeded:0,failed:0,needsReview:0,paused:0,status:"idle",revision:1,columns:["tag"]};
  handle = (method,params) => {
    if(method==="playbook.list") return {playbooks:[playbook]};
    if(method==="batch.list") return {batches:[batch]};
    if(method==="batch.get") {
      const rows=Array.from({length:params.limit??5000},(_,i)=>({index:(params.offset??0)+i,values:{tag:"item-"+((params.offset??0)+i)},status:"pending"}));
      return {batch:{...batch,rows}};
    }
    return {batch};
  };
  vi.stubGlobal("chrome",{runtime:{sendMessage:async({method,params}:any)=>{calls.push({method,params});return {ok:true,result:await handle(method,params)};},getURL:(s:string)=>s},tabs:{create:vi.fn()}});
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});

it("requests summaries, pages and deltas, and never paints every input row",async()=>{
  await render("j");
  expect(calls.find(c=>c.method==="batch.list")?.params.summary).toBe(true);
  expect(host.querySelectorAll("tbody tr").length).toBeLessThanOrEqual(50);
  expect(host.textContent).toContain("item-0");
  await click("다음");
  expect(host.textContent).toContain("item-50");
  await click("이전");
  const base=handle;
  handle=(m,p)=>m==="batch.runNext"?{batch:{...batch,succeeded:1,revision:2},row:{index:0,status:"succeeded",auditId:"aud"},done:true}:base(m,p);
  await click("순차 실행");
  expect(calls.find(c=>c.method==="batch.runNext")?.params.delta).toBe(true);
  expect(host.textContent).toContain("성공 1");
  expect(host.textContent).toContain("item-0");
  await click("감사 보기");
  expect(chrome.tabs.create).toHaveBeenCalled();
  await click("중단");
  expect(calls.some(c=>c.params.action==="cancel")).toBe(true);
});

it("allows review only for interrupted rows, separate from failed retries",async()=>{
  batch.needsReview=1;batch.failed=1;batch.status="paused";
  const base=handle;
  handle=(m,p)=>m==="batch.get"?{batch:{...batch,rows:[{index:0,values:{tag:"a"},status:"needs_review",error:"확인 필요"}]}}:base(m,p);
  await render("j");
  expect(button("순차 실행").disabled).toBe(true);
  await click("건너뛰기");
  expect(calls.some(c=>c.params.action==="reviewSkip"&&c.params.rowIndex===0)).toBe(true);
  await click("미실행 확인");
  expect(calls.some(c=>c.params.action==="reviewRetry")).toBe(true);
  await click("실패 행 재시도");
  expect(calls.some(c=>c.params.action==="retryFailed")).toBe(true);
});

it("maps local data, creates a batch, and clears stale input on parse failure",async()=>{
  const base=handle;
  handle=(m,p)=>m==="batch.parseFile"?{data:{rows:[{tag:"alpha"}],columns:["tag"]}}:base(m,p);
  await render();
  const [path,sheet]=host.querySelectorAll<HTMLInputElement>(".batch-path-row input");
  await set(path!,"test.xlsx");await set(sheet!,"first");
  await click("경로 불러오기");
  expect(host.textContent).toContain("1행");
  await set(host.querySelector<HTMLSelectElement>(".batch-map-list select")!,"tag");
  await click("배치 작업 생성");
  expect(calls.find(c=>c.method==="batch.create")?.params.columnMap).toEqual({tag:"tag"});
  await set(host.querySelector("select")!,"");
  handle=(m,p)=>{if(m==="batch.parseFile")throw Error("invalid input");return base(m,p);};
  await click("경로 불러오기");
  expect(host.textContent).toContain("invalid input");
  expect(button("배치 작업 생성")).toBeUndefined();
});

async function upload(file: Partial<File>) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(input,"files",{ value: [file], configurable: true });
    input.dispatchEvent(new Event("change",{bubbles:true}));
  });
}

it("keeps the latest file selection and the approved sheet and mapping through creation", async () => {
  const base = handle;
  let finishOld!: (text: string) => void;
  const pending = new Promise<string>(resolve => { finishOld = resolve; });
  handle = (m,p) => m === "batch.parseInline" ? { data: { columns: ["tag","next"], rows: p.text === "old" ? [] : [{ tag: "x", next:"y" }] } } : base(m,p);
  await render();
  await upload({ name: "old.csv", size: 5, text: () => pending });
  await set(host.querySelector<HTMLInputElement>('[placeholder^="시트명"]')!, "demo");
  await upload({ name: "rows.xlsx", size: 3, arrayBuffer: async () => new Uint8Array([1,2,3]).buffer });
  expect(calls.find(r => r.method === "batch.parseInline")!.params).toMatchObject({ base64:"AQID", format:"xlsx",sheet:"demo" });
  await act(async () => finishOld("old"));
  expect(host.textContent).toContain("1행 · 2열");
  await set(host.querySelector<HTMLInputElement>(".batch-form-grid input")!, "첫 배치");
  await set(host.querySelector<HTMLSelectElement>(".batch-form-grid select")!, "pb");
  await set(host.querySelector<HTMLSelectElement>(".batch-map-list select")!, "next");
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click("배치 작업 생성");
  expect(calls.find(c => c.method==="batch.create")?.params).toMatchObject({ name:"첫 배치", summary:true, allowUnattendedWrite:true,
    data:{ rows:[{tag:"x",next:"y"}] }, columnMap:{tag:"next"} });
});

it("rejects invalid / oversized files and does not show stale rows when parsing fails", async () => {
  const base = handle;
  handle = (m,p) => m === "batch.parseInline" ? { data: { columns: ["tag"], rows: [{ tag:"a" }] } } : base(m,p);
  await render();
  await upload({ name:"x.TSV", size:3, text:async () => "tag" });
  expect(calls.find(c => c.method==="batch.parseInline")?.params).toEqual({format:"tsv",text:"tag"});
  await upload({name:"skip.doc",size:10});
  expect(host.textContent).toContain("파일만 지원");
  expect(button("배치 작업 생성")).toBeUndefined();
  await upload({name:"skip.csv",size:11*1024*1024});
  expect(host.textContent).toContain("10 MiB");
  expect(calls.filter(c=>c.method==="batch.parseInline")).toHaveLength(1);
});

it("refreshes the current page after pause and ignores a late running response", async () => {
  const base = handle;
  let finish!: (result: unknown)=>void;
  const waiting = new Promise(resolve => { finish = resolve; });
  handle = (m,p) => {
    if (m === "batch.runNext") return waiting;
    if (m === "batch.control" && p.action === "pause") Object.assign(batch,{ status:"paused", revision:3 });
    return base(m,p);
  };
  await render("j");
  await click("순차 실행");
  await click("일시정지");
  await act(async () => finish({ batch: {...batch, status:"running",revision:2}, done:false }));
  expect(calls.filter(c=>c.method==="batch.runNext")).toHaveLength(1);
  expect(host.textContent).toContain("paused");
  batch.currentRow = 102;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await click("현재 행 보기");
  expect(calls.filter(c=>c.method==="batch.get").at(-1)?.params).toMatchObject({offset:100,limit:50});
  handle = (m,p) => { if (m==="batch.runNext") throw Error("연결 끊김"); return base(m,p); };
  await click("순차 실행");
  expect(host.textContent).toContain("연결 끊김");
});

it("exports only the requested failed rows, then handles a removed job", async () => {
  batch.failed = 3;
  const base = handle;
  handle = (m,p) => m==="batch.exportFailedCsv" ? { csv:"tag\nrow",filename:"failed.csv" } : base(m,p);
  const link = vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
  const url = URL;
  vi.stubGlobal("URL",class extends url {
    static override createObjectURL = vi.fn(()=>"blob:fixture");
    static override revokeObjectURL = vi.fn();
  });
  try {
    await render("j");
    await click("실패 행 CSV");
    expect(link).toHaveBeenCalledOnce();
    expect(calls.find(c=>c.method==="batch.exportFailedCsv")?.params).toEqual({id:"j"});
    handle = (m,p) => { if(m==="batch.exportFailedCsv") throw Error("내보내기 실패"); return base(m,p); };
    await click("실패 행 CSV");
    expect(host.textContent).toContain("내보내기 실패");
    handle = (m,p) => m==="batch.get" ? {batch:null} : base(m,p);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(host.textContent).toContain("배치가 삭제됐습니다");
  } finally { link.mockRestore(); }
});

it("invalidates an imported preview when the local path or sheet is changed", async () => {
  const base = handle;
  handle = (method,p) => method==="batch.parseFile" ? {data:{columns:["tag"],rows:[{tag:"a"}]}} : base(method,p);
  await render();
  const [path,sheet] = host.querySelectorAll<HTMLInputElement>(".batch-path-row input");
  await click("경로 불러오기");
  expect(calls.some(c=>c.method==="batch.parseFile")).toBe(false);
  await set(path!, "first.xlsx");
  await click("경로 불러오기");
  expect(button("배치 작업 생성")).toBeDefined();
  await set(path!, "second.xlsx");
  expect(button("배치 작업 생성")).toBeUndefined();
  await click("경로 불러오기");
  await set(sheet!, "second");
  expect(button("배치 작업 생성")).toBeUndefined();
});

it("uses the playbook selected at the end of parsing and surfaces creation errors",async()=>{
  const base=handle;
  const second = { id:"new", name:"Other", variables:[{name:"other",label:"other"}], steps:[] };
  let finish!: (value: unknown)=>void;
  const pending = new Promise(resolve=>{ finish=resolve; });
  handle=(m,p)=>{
    if(m==="playbook.list")return {playbooks:[playbook,second]};
    if(m==="batch.parseFile")return pending;
    if(m==="batch.create")throw Error("저장 공간 부족");
    return base(m,p);
  };
  await render();
  await set(host.querySelector<HTMLInputElement>(".batch-path-row input")!, "first.csv");
  await click("경로 불러오기");
  await set(host.querySelector<HTMLSelectElement>(".batch-form-grid select")!, "new");
  await act(async()=>finish({data:{columns:["tag","other"],rows:[{tag:"a",other:"b"}]}}));
  await click("배치 작업 생성");
  expect(calls.find(c=>c.method==="batch.create")?.params).toMatchObject({playbookId:"new",columnMap:{other:"other"}});
  expect(host.textContent).toContain("저장 공간 부족");
});

it("brings the paused row into view and surfaces rejected controls",async()=>{
  const base=handle;
  handle=(m,p)=>{
    if(m==="batch.runNext"){
      Object.assign(batch,{status:"paused",paused:1,currentRow:123,revision:3});
      return {batch,row:{index:123,status:"paused_handoff"}};
    }
    if(m==="batch.control" && p.action==="cancel")throw Error("중단 실패");
    return base(m,p);
  };
  await render("j");
  await click("순차 실행");
  expect(host.textContent).toContain("인계");
  expect(calls.filter(c=>c.method==="batch.get").at(-1)?.params.offset).toBe(100);
  await click("중단");
  expect(host.textContent).toContain("중단 실패");
});

it("shows a read failure instead of stale progress when loading a batch", async()=>{
  handle=(method)=>{ if(method==="batch.get")throw Error("읽기 오류");return {}; };
  await render("unreadable");
  expect(host.textContent).toContain("읽기 오류");
  expect(button("순차 실행")).toBeUndefined();
});

it("prefers the exact variable key and does not guess between case-folded columns", async () => {
  const base=handle;
  handle=(m,p)=>m==="batch.parseInline"?{data:{columns:p.text==="exact"?["TAG","tag"]:["TAG","Tag"],rows:[{}]}}:base(m,p);
  await render();
  await upload({name:"a.csv",size:1,text:async()=>"exact"});
  expect(host.querySelector<HTMLSelectElement>(".batch-map-list select")?.value).toBe("tag");
  await upload({name:"b.csv",size:1,text:async()=>"ambiguous"});
  expect(host.querySelector<HTMLSelectElement>(".batch-map-list select")?.value).toBe("");
});
