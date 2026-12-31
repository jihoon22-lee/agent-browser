import { createServer } from "node:http";
import { listenLocal } from "../fixtures/loopback.mjs";
import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

let world: World;
const samples = Number(process.env.AB_APPROVAL_SAMPLES || 1);
if (!Number.isSafeInteger(samples) || samples < 1 || samples > 100) throw Error("AB_APPROVAL_SAMPLES must be 1..100");
test.beforeAll(async () => {
  world = await startWorld();
  // The question's setting is in the options, among those for work.
  await world.adminPage.evaluate(() => { location.hash = "#work"; });
  console.log("A141", process.platform, world.runtime.browserProduct, world.runtime.browserVersion, "samples", samples);
});
test.afterAll(async () => { await world?.stop(); });
test.beforeEach(() => { test.setTimeout(90_000 + 12_000 * samples); });
const admin = (method: string, params: Record<string,unknown> = {}) => world.admin(method, params);
const toggle = (enabled: boolean) => world.adminPage.getByRole("radiogroup", { name: "누르기 전에 물어보기" }).getByRole("radio", { name: enabled ? "제출·삭제도" : "결제·송금·주문 확정만" }).check();
const click = (find: string) => ({tool:"click", find});
const hits = (p: Page) => p.evaluate(() => (window as any).clicked as string[]);
const resume = (id: string) => admin("handoff.resume", {id});
const closeHandoff = (id: string) => admin("handoff.resolve", {id, review:true});
async function scenario(id: string, html: string, steps: unknown[], path?: string) {
  const page = await world.open("quality.html?" + id);
  await page.evaluate(({html, path}) => {
    document.body.innerHTML = html;
    (window as any).clicked = [];
    document.body.addEventListener("click", e => {
      e.preventDefault();
      (window as any).clicked.push((e.target as HTMLElement).innerText);
    });
    if (path) history.replaceState({}, "", path);
  }, {html, path});
  const tabId = await world.tabId(page);
  await admin("playbook.save", {playbook:{id,name:id,startUrl:page.url(),steps}});
  const run = (unattended = true) => admin("playbook.run", {playbookId:id, tabId, unattended});
  const batch = async (allowUnattendedWrite = false) => {
    const job = await admin("batch.create", { name:id, playbookId:id, allowUnattendedWrite,
      data:{columns:["tag"], rows:[{tag:"synthetic"}]} });
    return admin("batch.runNext", {id:job.batch.id, tabId});
  };
  return {page, tabId, run, batch};
}

test("A141 lookup pages and help require no confirmations", async () => {
  const {page,run} = await scenario("history", '<p>인증번호가 도착하지 않는 경우</p><a href="/orders">주문 내역</a><button>다음 페이지</button>',
    [{tool:"snapshot"},click("주문 내역"),click("다음 페이지"),click("다음 페이지")], "/payment/history");
  try {
    for (const ask of [false,true]) {
      await toggle(ask);
      expect((await run()).status).toBe("ok");
    }
    expect(await hits(page)).toEqual(["주문 내역","다음 페이지","다음 페이지","주문 내역","다음 페이지","다음 페이지"]);
  } finally { await toggle(false); await page.close(); }
});

test("A141 an approval runs only the exact step once, including inbox and batch state", async () => {
  const {page,batch} = await scenario("submit-once", "<button>준비</button><button>제출</button>", [click("준비"),click("제출")]);
  try {
    await toggle(true);
    for (let i=0; i<samples; i++) {
      const first=await batch(i%2===1);
      expect(first.outcome.status).toBe("paused_handoff");
      const id=first.outcome.handoff.id;
      expect((await hits(page)).length).toBe(2*i+1);
      const results=await Promise.allSettled([resume(id),resume(id)]);
      const ok=results.filter(r=>r.status==="fulfilled");
      expect(ok).toHaveLength(1);
      expect(ok[0].value.status).toBe("ok");
      await expect(resume(id)).rejects.toThrow();
      expect((await admin("batch.get",{id:first.batch.id})).batch.rows[0].status).toBe("succeeded");
      expect((await admin("handoff.list")).handoffs.filter((h:any)=>!h.resolved&&h.id===id)).toHaveLength(0);
      expect((await hits(page)).slice(-2)).toEqual(["준비","제출"]);
      expect((await hits(page)).length).toBe(2*i+2);
      await admin("batch.delete",{id:first.batch.id});
    }
  } finally { await toggle(false); await page.close(); }
});

test("A141 resolve the live control, reject replacements and document changes", async () => {
  const {page,run} = await scenario("replaced","<button>승인</button>",[click("승인")]);
  try {
    const paused = await run();
    await page.locator("button").evaluate(el => el.replaceWith(el.cloneNode(true)));
    await expect(resume(paused.handoff.id)).rejects.toThrow();
    expect(await hits(page)).toHaveLength(0);
    await closeHandoff(paused.handoff.id);
    for(let i=0;i<samples;i++){
      await page.evaluate(()=>{ document.body.innerHTML="<button>승인</button>"; (window as any).clicked=[]; document.querySelector("button")!.onclick=()=>{(window as any).clicked.push("unexpected")}; });
      const offer=await run();
      expect(offer.status).toBe("paused_handoff");
      await page.reload();
      await page.evaluate(()=>{document.body.innerHTML="<button>승인</button>"; (window as any).clicked=[];document.querySelector("button")!.onclick=()=>{(window as any).clicked.push("unexpected")};});
      await expect(resume(offer.handoff.id)).rejects.toThrow();
      expect(await hits(page)).toHaveLength(0);
      await closeHandoff(offer.handoff.id);
    }
  } finally { await page.close(); }
});

test("A141 resuming authenticated rows retains only their own grant", async () => {
  const {page,batch}=await scenario("auth-row","<button>제출</button>",[click("제출")]);
  try {
    for (let i=0; i<=samples; i++) {
      await page.evaluate(()=>{ const field = document.createElement("input"); field.autocomplete="one-time-code"; document.body.append(field); });
      const first=await batch(i<samples);
      expect(first.outcome.status).toBe("paused_handoff");
      expect(await hits(page)).toHaveLength(i);
      await page.locator("input").evaluate(el=>el.remove());
      const out=await resume(first.outcome.handoff.id);
      if (i<samples) {
        expect(out.status).toBe("ok");
        expect(await hits(page)).toHaveLength(i+1);
      } else {
        expect(out.status).toBe("paused_handoff");
        await closeHandoff(out.handoff.id);
        expect(await hits(page)).toHaveLength(i);
      }
      await admin("batch.delete",{id:first.batch.id});
    }
  } finally { await page.close(); }
});

test("A141 payment is tied to live actors, never to a read or a prior grant", async () => {
  const {page,batch}=await scenario("checkout",'<button>다음 페이지</button><form method="post" action="/checkout"><button>진행</button></form><button>송금</button>',
    [{tool:"snapshot"},click("다음 페이지"),click("진행"),click("송금")],"/checkout");
  try {
    const first=(await batch(true)).outcome;
    expect(first.handoff.resumeStep).toBe(2);
    expect(await hits(page)).toEqual(["다음 페이지"]);
    const second=await resume(first.handoff.id);
    expect(second.handoff.resumeStep).toBe(3);
    expect(await hits(page)).toEqual(["다음 페이지","진행"]);
    expect((await resume(second.handoff.id)).status).toBe("ok");
    expect(await hits(page)).toEqual(["다음 페이지","진행","송금"]);
  } finally { await page.close(); }
});

test("A141 manual replay draws one confirmation instead of suggesting AI repair", async () => {
  const {page,run}=await scenario("manual-confirm",'<button data-danger="true">실행</button>',[click("실행")]);
  try {
    await toggle(true);
    const out=await run(false);
    expect(out.status).toBe("paused_handoff");
    expect(out.selfHeal).toBeUndefined();
    expect((await resume(out.handoff.id)).status).toBe("ok");
    expect(await hits(page)).toEqual(["실행"]);
  } finally { await toggle(false); await page.close(); }
});

test("A141 a stopped MCP batch points to only the unexecuted click", async () => {
  const {page}=await scenario("mcp-submission", "<button>준비</button><button>제출</button>", [{tool:"snapshot"}]);
  const operationId=await world.attach(page);
  try {
    await toggle(true);
    const out=await world.mcp.call("browser_batch",{operationId,steps:[click("준비"),click("제출"),click("준비")]});
    expect(out.ok).toBe(false);
    expect(out.data.steps).toMatchObject([{ok:true,executed:"yes"},{ok:false,executed:"no"}]);
    expect(out.data.note).toContain("browser_click");
    expect(out.data.note).toContain("step 2");
    expect(await hits(page)).toEqual(["준비"]);
  } finally {
    await toggle(false);
    await world.mcp.call("browser_tabs",{action:"release",operationId});
    await page.close();
  }
});

test("A141 cancelling or deleting a paused batch retires the approval",async()=>{
  const {page,batch}=await scenario("retire","<button>제출</button>",[click("제출")]);
  try {
    for (const action of ["cancel","delete"]) {
      const first=await batch();
      const id=first.batch.id;
      if(action==="cancel") await admin("batch.control",{id,action});
      else await admin("batch.delete",{id});
      expect((await admin("handoff.list")).handoffs.some((h:any)=>h.id===first.outcome.handoff.id && !h.resolved)).toBe(false);
      await expect(resume(first.outcome.handoff.id)).rejects.toThrow();
      expect(await hits(page)).toHaveLength(0);
    }
  } finally {await page.close();}
});

test("A141 close untouched temporary tabs and report a protected editor",async()=>{
  const server=createServer((req,res)=>{
    const markup = req.url==="/draft" ? '<div contenteditable="true">작성 중</div>' :
      '<div hidden contenteditable="true"></div><div contenteditable="true"><p><br></p></div>';
    res.writeHead(200,{"Content-Type":"text/html; charset=UTF-8"});
    res.end('<!doctype html><title>공지</title><main>공지 목록</main>'+markup);
  });
  const port=await listenLocal(server);
  try {
    const url="http://127.0.0.1:"+port;
    for(const id of ["empty","draft"]){
      await admin("playbook.save",{playbook:{id,name:id,startUrl:url+"/"+id,steps:[{tool:"snapshot"}]}});
      for(let i=0;i<(id==="empty"?samples:1);i++){
        const out=await admin("playbook.run",{playbookId:id,unattended:true,closeTabOnDone:true});
        expect(out.status).toBe("ok");
        expect(JSON.stringify(out.extracted)).toContain("공지 목록");
        const tabs=await world.adminPage.evaluate(async base=>{
          const ext=(globalThis as any).chrome;
          return (await ext.tabs.query({})).filter((tab:any)=>tab.url?.startsWith(base)).map((tab:any)=>tab.id);
        },url+"/");
        if(id==="empty"){
          expect(tabs).toEqual([]);
          expect(out.tabId).toBeUndefined();
        }else{
          expect(out.tabId).toBeTruthy();
          expect(tabs).toEqual([out.tabId]);
          expect(out.summary).toMatch(/탭은 닫지 못했습니다: .*편집/);
        }
      }
    }
  } finally { server.closeAllConnections();server.close(); }
});

test("A141 emptying a previously edited rich text field still protects the tab",async()=>{
  const {page}=await scenario("edited","<div contenteditable='true'></div>",[{tool:"snapshot"}]);
  const operationId=await world.attach(page);
  try {
    await page.locator("[contenteditable]").fill("초안");
    await page.locator("[contenteditable]").fill("");
    const closing=world.mcp.call("browser_tabs",{action:"close",operationId});
    await world.answer(false);
    expect((await closing).ok).toBe(false);
    expect(page.isClosed()).toBe(false);
  } finally {
    await world.mcp.call("browser_tabs",{action:"release",operationId});
    await page.close();
  }
});

test("A141 pagination checks each real next control before clicking it",async()=>{
  const step={tool:"snapshot",repeatNext:{nextFind:"다음 페이지",maxPages:3}};
  const {page,run}=await scenario("repeat-check",'<button>다음 페이지</button>',[step],"/payment/history");
  try {
    await toggle(true);
    const out=await run();
    expect(out.status).toBe("ok");
    expect(out.extracted).toHaveLength(3);
    expect(await hits(page)).toEqual(["다음 페이지","다음 페이지"]);
    await toggle(false);
    await page.evaluate(()=>{
      document.body.innerHTML='<form method="post" action="/payment/confirm"><button>다음 페이지</button></form>';
      (window as any).clicked=[];
    });
    const first=await run();
    expect(first.status).toBe("paused_handoff");
    expect(first.handoff.reason).toBe("payment");
    expect(await hits(page)).toHaveLength(0);
    const second=await resume(first.handoff.id);
    expect(second.status).toBe("paused_handoff");
    expect(second.handoff.reason).toBe("payment");
    expect(await hits(page)).toHaveLength(1);
    expect((await resume(second.handoff.id)).status).toBe("ok");
    expect(await hits(page)).toHaveLength(2);
  } finally {await toggle(false);await page.close();}
});

test("A141 a retired approval cannot be retried after the document is replaced",async()=>{
  const {page,batch}=await scenario("expired-doc",'<button>제출</button>',[click("제출")]);
  try {
    const {outcome,batch:job}=await batch();
    await page.reload();
    await expect(resume(outcome.handoff.id)).rejects.toThrow();
    expect((await admin("handoff.list")).handoffs.some((h:any)=>h.id===outcome.handoff.id&&!h.resolved)).toBe(false);
    const stored=(await admin("batch.get",{id:job.id})).batch;
    expect(stored.rows[0].status).toBe("needs_review");
    expect(stored.pendingHandoffId).toBeFalsy();
    await admin("batch.delete",{id:job.id});
  } finally {await page.close();}
});

test("A141 a later step failing to resolve variables cannot reopen a consumed approval",async()=>{
  const {page,batch}=await scenario("post-input-error",'<button>제출</button><input aria-label="이름">',[
    {...click("없는 안내문"),optional:true,saveAs:"missing"}, click("제출"),
    {tool:"fill",find:"이름",text:"{{steps.missing}}"},
  ]);
  try {
    const first=await batch();
    const id=first.outcome.handoff.id;
    await resume(id).catch(()=>null);
    expect(await hits(page)).toEqual(["제출"]);
    expect((await admin("handoff.list")).handoffs.some((h:any)=>h.id===id&&!h.resolved)).toBe(false);
    await expect(resume(id)).rejects.toThrow();
    expect((await admin("batch.get",{id:first.batch.id})).batch.rows[0].status).toBe("needs_review");
    expect(await hits(page)).toEqual(["제출"]);
    await admin("batch.delete",{id:first.batch.id});
  } finally {await page.close();}
});

test("A141 active login, CAPTCHA and OTP need direct handling, while a hidden form does not",async()=>{
  const {page,run}=await scenario("active-challenge",'<button>목록 열기</button>',[click("목록 열기")]);
  try {
    for(const body of [
      '<form><input type="password"><button>로그인</button></form>',
      '<form><input autocomplete="username"><button>로그인</button></form>',
      '<div class="h-captcha" data-sitekey="fixture">직접 확인</div>',
      '<input autocomplete="one-time-code">',
    ]) {
      await page.evaluate(body=>document.body.insertAdjacentHTML("afterbegin",body),body);
      const out=await run();
      expect(out.status).toBe("paused_handoff");
      expect(["login_redirect","captcha2fa"]).toContain(out.handoff.reason);
      expect(out.handoff.approveStep).toBe(false);
      await expect(resume(out.handoff.id)).rejects.toThrow();
      expect(await hits(page)).toHaveLength(0);
      await closeHandoff(out.handoff.id);
      await page.evaluate(()=>document.body.firstElementChild!.remove());
    }
    await page.evaluate(()=>document.body.insertAdjacentHTML("afterbegin",'<p>2단계 인증 도움말</p><form hidden><input type="password"><input name="otp"></form>'));
    expect((await run()).status).toBe("ok");
    expect(await hits(page)).toEqual(["목록 열기"]);
  } finally {await page.close();}
});

test("A141 record, save and replay ordinary defaults without recording protected fields",async()=>{
  const labels=["Shipping address","Shopping list","Grouping"];
  const page=await world.open("quality.html?record");
  const tabId=await world.tabId(page);
  const send=(kind:string)=>world.adminPage.evaluate(msg=>(globalThis as any).chrome.runtime.sendMessage(msg),{kind,tabId});
  const panel=await world.context.newPage();
  try {
    await panel.goto("chrome-extension://"+world.extensionId+"/"+world.manifest.side_panel.default_path);
    await panel.getByRole("tab",{name:/^자동화/}).click();
    await expect(panel.getByRole("button",{name:"새로 만들기"})).toBeVisible();
    await page.evaluate(labels=>{
      document.body.innerHTML=labels.map(name=>'<label>'+name+'<input></label>').join("");
    },labels);
    await page.bringToFront();
    expect((await send("recorder-start")).ok).toBe(true);
    for(const [i,name] of labels.entries()) await page.getByLabel(name).fill("example-"+i);
    await expect.poll(async()=>(await send("recorder-status")).result.events.length).toBeGreaterThanOrEqual(2);
    await expect(panel.getByText(/녹화 중 · [1-9]단계/)).toBeVisible();
    await panel.getByRole("button",{name:"녹화 중지"}).click();
    await panel.getByLabel("이름",{exact:true}).fill("Default fields");
    await panel.getByRole("button",{name:"저장",exact:true}).click();
    // What it can be used for next is on the page that opens.
    await expect(panel.getByRole("heading",{name:"Default fields"})).toBeVisible();
    await expect(panel.getByRole("button",{name:/^표로 여러 번 실행/})).toBeVisible();
    const saved=(await admin("playbook.list")).playbooks.find((p:any)=>p.name==="Default fields");
    expect(saved.variables.map((v:any)=>v.defaultValue)).toEqual(["example-0","example-1","example-2"]);
    await page.evaluate(()=>document.querySelectorAll("input").forEach(el=>el.value=""));
    expect((await admin("playbook.run",{tabId,playbookId:saved.id,unattended:true})).status).toBe("ok");
    for(const [i,name] of labels.entries()) await expect(page.getByLabel(name)).toHaveValue("example-"+i);
    await page.evaluate(()=>{
      document.body.innerHTML='<input aria-label="PIN"><input aria-label="Code" autocomplete="one-time-code"><input aria-label="Card" autocomplete="cc-number"><input type="password" aria-label="Login"><input aria-label="Private" style="-webkit-text-security:disc">';
    });
    expect((await send("recorder-start")).ok).toBe(true);
    for(const el of await page.locator("input").all()) await el.fill("synthetic-private");
    await expect.poll(async()=>(await send("recorder-status")).result.events.length).toBeGreaterThanOrEqual(4);
    const events=(await send("recorder-stop")).result.events;
    expect(events).toHaveLength(5);
    expect(events.every((e:any)=>e.sensitive&&e.value==="")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("synthetic-private");
  } finally {
    await send("recorder-stop").catch(()=>{});
    await panel.close();
    await page.close();
  }
});
