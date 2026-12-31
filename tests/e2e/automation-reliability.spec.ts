import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

let world: World;
test.beforeAll(async () => { world = await startWorld(); });
test.afterAll(async () => { await world?.stop(); });

const admin = (method: string, params: Record<string, unknown> = {}) => world.admin(method, params);
const save = (id: string, steps: unknown[]) => admin("playbook.save", {
  playbook: { id, name: id, startUrl: world.fixture.base + "/quality.html", steps },
});
const create = async (playbookId: string, count = 1) => (await admin("batch.create", {
  name: "test", playbookId,
  data: { columns: ["tag", "note"], rows: Array.from({ length: count }, (_, i) => ({tag: "id-" + i, note: "fixture row " + i})) },
})).batch.id;
const fill = [{tool:"snapshot"}, {tool:"fill",find:"Name",text:"Alpha"}];

for (const fault of ["cancel","restart"] as const) {
  test("A122 batch " + fault + " stops before next fill and cannot silently replay it", async () => {
    const samples = Number(process.env[fault === "cancel" ? "AB_BATCH_CANCEL_SAMPLES" : "AB_BATCH_RESTART_SAMPLES"] || 1);
    test.setTimeout(90000 + samples * 15000);
    const page = await world.open("quality.html");
    const tabId = await world.tabId(page);
    await save(fault, fill);
    for(let i=0;i<samples;i++) {
      const id = await create(fault);
      const cmd = world.relay.nextCommand("browser.snapshot");
      world.relay.holdReplies("browser.snapshot");
      const result = admin("batch.runNext", {id,tabId}).catch(()=>null);
      try {
        const read = await cmd;
        await world.relay.waitHeld(read.id!);
        if (fault === "cancel") {
          expect((await admin("batch.control",{id,action:"cancel"})).batch.status).toBe("cancelled");
          if (i === 0) await expect(admin("batch.control",{id,action:"retryFailed"})).rejects.toThrow();
          // The cancel can close the pending request. Any late reply must remain harmless.
          world.relay.releaseHeld(read.id!);
        } else {
          await world.restartBridge();
        }
      } finally {
        world.relay.clearHolds();
        await result;
      }
      expect(await page.locator("#name").inputValue()).toBe("");
      const job = (await admin("batch.get",{id})).batch;
      if(fault==="restart") {
        expect(job.status).toBe("paused");
        expect(job.rows[0].status).toBe("needs_review");
        expect((await admin("batch.runNext",{id,tabId})).batch.rows[0].attempts).toBe(1);
        await admin("batch.control",{id,action:"reviewSkip",rowIndex:0});
        expect((await admin("batch.get",{id})).batch.rows[0].status).toBe("skipped");
      } else {
        expect(job.status).toBe("cancelled");
        expect(job.rows[0].status).not.toBe("succeeded");
      }
      await admin("batch.delete",{id});
    }
    await page.close();
  });
}

test("A122 one handoff approval covers exactly one step, never the next one", async () => {
  const samples = Number(process.env.AB_HANDOFF_SAMPLES || 1);
  test.setTimeout(90000+samples*8000);
  const p = await world.open("quality.html");
  const tabId = await world.tabId(p);
  const step = {tool:"click",find:"Change",highRisk:true};
  await save("once",[step,step]);
  for(let i=0;i<samples;i++) {
    const paused = await admin("playbook.run",{playbookId:"once",unattended:true,tabId});
    expect(paused.status).toBe("paused_handoff");
    const id = paused.handoff.id;
    const responses = await Promise.allSettled([admin("handoff.resume",{id}), admin("handoff.resume",{id})]);
    expect(responses.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const resumed = responses.find(r=>r.status==="fulfilled")!.value;
    expect(resumed.status).toBe("paused_handoff");
    expect(resumed.handoff.resumeStep).toBe(1);
    await expect(admin("handoff.resume",{id})).rejects.toThrow();
    expect(await p.evaluate(()=>(window as any).quality.counts.change)).toBe(i*2+1);
    expect((await admin("handoff.resume",{id:resumed.handoff.id})).status).toBe("ok");
  }
  const pending = await admin("playbook.run",{playbookId:"once",unattended:true,tabId});
  await p.reload();
  await expect(admin("handoff.resume",{id:pending.handoff.id})).rejects.toThrow();
  // A replacement document permanently retires this approval.
  expect((await admin("handoff.list")).handoffs.find((h:any)=>h.id===pending.handoff.id).resolved).toBe(true);
  await expect(admin("handoff.resume",{id:pending.handoff.id})).rejects.toThrow();
  expect(await p.evaluate(()=>(window as any).quality.counts.change??0)).toBe(0);
  await p.close();
});

test("A122 recheck after a click before filling on a changed page",async()=>{
  const p=await world.open("quality.html");
  await p.evaluate(()=>document.querySelector("#change")!.addEventListener("click",()=>{
    const input=document.createElement("input");input.autocomplete="one-time-code";
    document.body.append("Verification code",input);
  }));
  await save("check",[{tool:"click",find:"Change"},fill[1]]);
  const res=await admin("playbook.run",{playbookId:"check",unattended:true,tabId:await world.tabId(p)});
  expect(await p.locator("#name").inputValue()).toBe("");
  expect(res.status).toBe("paused_handoff");
  expect(res.handoff.resumeStep).toBe(1);
  await p.close();
});

test("A122 summary, page and incremental batch results preserve older callers",async()=>{
  const p=await world.open("quality.html");
  await save("bench",[{tool:"snapshot"}]);
  const id=await create("bench",5000);
  const list=await admin("batch.list",{summary:true});
  const summary=list.batches.find((b:any)=>b.id===id);
  expect(summary.rows).toBeUndefined();
  expect(summary.total).toBe(5000);
  expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(2000);
  const {batch:page}=await admin("batch.get",{id,offset:4990,limit:40});
  expect(page.rows).toHaveLength(10);
  expect(page.rows[0].index).toBe(4990);
  const step=await admin("batch.runNext",{id,tabId:await world.tabId(p),delta:true});
  expect(step.batch.succeeded).toBe(1);
  expect(step.batch.rows).toBeUndefined();
  expect(step.row.status).toBe("succeeded");
  expect(step.row.values).toBeUndefined();
  expect(Buffer.byteLength(JSON.stringify(step))).toBeLessThan(8000);
  expect((await admin("batch.get",{id})).batch.rows).toHaveLength(5000);
  await world.restartBridge();
  expect((await admin("batch.get",{id,offset:0,limit:1})).batch.rows[0].status).toBe("succeeded");
  await admin("batch.delete",{id});
  await p.close();
});
test("A122 schedules with equal due times run serially without missing a job",async()=>{
  const groups=Number(process.env.AB_RESERVATION_GROUPS||1);
  if (!Number.isInteger(groups) || groups < 1 || groups > 100) throw Error("AB_RESERVATION_GROUPS must be 1..100");
  test.setTimeout(90000+groups*35000);
  await save("same-time",[{tool:"snapshot"}]);
  for(let i=0;i<groups;i++){
    const begin = world.relay.commandTimings.length;
    const atMs=Date.now()+1500;
    const ids=Array.from({length:4},(_,k)=>"simultaneous-"+k);
    for(const id of ids)await admin("schedule.save",{schedule:{id,name:id,playbookId:"same-time",trigger:{type:"at",atMs}}});
    const list=async()=> (await admin("schedule.list")).schedules.filter((s:any)=>ids.includes(s.id));
    const progress = async () => (await list()).map((s: any) => ({
      id: s.id, status: s.lastStatus, attempts: s.runCount, enabled: s.enabled,
    })).sort((a: any, b: any) => a.id.localeCompare(b.id));
    const expected = ids.map(id => ({ id, status: "ok", attempts: 1, enabled: false }));
    try {
      await expect.poll(progress, {timeout:32000}).toEqual(expected);
      expect(await progress()).toEqual(expected);
    } catch (error) {
      console.log("SCHEDULE_INCOMPLETE " + JSON.stringify({group:i+1,lateMs:Date.now()-atMs,
        methods:world.relay.commands.slice(-8).map(c=>c.method), timings:world.relay.commandTimings.slice(begin),
        disconnects:world.relay.disconnects}));
      throw error;
    }
    if(groups>1)console.log("SCHEDULE " + JSON.stringify({group:i+1, lateMs:Date.now()-atMs, jobs:ids.length}));
    for(const id of ids)await admin("schedule.delete",{id});
  }
});

test("A122 expired one-time schedules are rejected, watch event retries do not dispatch twice",async()=>{
  const watch={id:"notice",name:"notice",url:world.fixture.base+"/quality.html",enabled:true,intervalMinutes:60,
    condition:{kind:"any_change"},playbookId:"nonexistent"};
  await admin("watch.save",{watch});
  const report={id:watch.id,eventId:"ev-same",summary:"synthetic"};
  const result=await admin("watch.reportChange",report);
  expect(result.inboxItem.severity).toBe("error");
  await admin("watch.reportChange",report);
  expect((await admin("watch.list")).watches[0].triggerCount).toBe(1);
  expect((await admin("inbox.list")).items.filter((i:any)=>i.kind==="watch")).toHaveLength(1);
  await expect(admin("schedule.save",{schedule:{id:"past",name:"past",playbookId:"fixture",trigger:{type:"at",atMs:Date.now()-3600000}}})).rejects.toThrow();
  await admin("watch.delete",{id:watch.id});
});

test("A122 scheduled v2 prompts use compatible IDs, honor directory and report dispatch",async()=>{
  const api=await startOpenCodeV2Fixture();
  try{
    const profileId="v2-scheduled";
    await admin("profile.save",{profile:{id:profileId,name:"scheduled",kind:"external",baseUrl:api.origin,username:api.username,password:api.password,directory:api.directory},makeDefault:true});
    const id="v2-prompt";
    await admin("schedule.save",{schedule:{id,name:id,prompt:"fixture",profileId,trigger:{type:"every",minutes:20},sessionIsolation:"dedicated"}});
    const first=await admin("schedule.runNow",{id});
    expect(first.dispatched).toBe(true);
    const sent=api.state.requests.find(r=>r.path.endsWith("/prompt"));
    expect(sent?.body.id).toMatch(/^msg_/);
    expect(sent?.query["location[directory]"]).toBe(api.directory);
    expect(api.state.requests.find(r=>r.path==="/api/session"&&r.method==="POST")?.body.location.directory).toBe(api.directory);
    expect((await admin("schedule.list")).schedules.find((j:any)=>j.id===id).lastStatus).toBe("dispatched");
    expect((await admin("schedule.runNow",{id})).sessionId).toBe(first.sessionId);
    await admin("schedule.delete",{id});
  }finally{await api.close();}
});

test("a job that keeps its conversation gets another one when that is gone or belongs to another environment", async () => {
  const work = await startOpenCodeV2Fixture(), home = await startOpenCodeV2Fixture();
  try {
    const use = (id: string, api: typeof work) => admin("profile.save", { profile: { id, name: id, kind: "external", baseUrl: api.origin, username: api.username, password: api.password, directory: api.directory }, makeDefault: true });
    const id = "morning", run = () => admin("schedule.runNow", { id }), has = (api: typeof work, session: string) => api.state.sessions.some((s: any) => s.id === session);
    await use("work", work);
    await admin("schedule.save", { schedule: { id, name: id, prompt: "fixture", trigger: { type: "every", minutes: 20 }, sessionIsolation: "dedicated" } });
    const first = await run();
    expect(first).toMatchObject({ dispatched: true, profileId: "work" });
    expect((await run()).sessionId).toBe(first.sessionId);

    // The user has deleted that conversation.
    work.state.sessions = work.state.sessions.filter((s: any) => s.id !== first.sessionId);
    const second = await run();
    expect(second.dispatched).toBe(true);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(has(work, second.sessionId)).toBe(true);

    // The job goes to the default environment, and that is another one now.
    await use("home", home);
    const third = await run();
    expect(third).toMatchObject({ dispatched: true, profileId: "home" });
    expect(has(home, third.sessionId)).toBe(true);
    const kept = { dedicatedSessionId: third.sessionId, dedicatedProfileId: "home", lastStatus: "dispatched" };
    expect((await admin("schedule.list")).schedules.find((job: any) => job.id === id)).toMatchObject(kept);
    // The record leads to the conversation in its own environment.
    expect((await admin("inbox.list")).items[0]).toMatchObject({ kind: "schedule", sessionId: third.sessionId, profileId: "home" });
    await admin("schedule.delete", { id });
  } finally { await work.close(); await home.close(); }
});

test("A122 recorded role and row context identify only the matching button",async()=>{
  const p=await world.open("quality.html");
  const tabId=await world.tabId(p);
  const replay=async(context:string,role:string)=>{
    await save("recorded",[{tool:"click",find:"Cancel",role,context}]);
    return admin("playbook.run",{playbookId:"recorded",unattended:true,tabId});
  };
  expect((await replay("B-2002","button")).status).toBe("ok");
  expect(await p.evaluate(()=>(window as any).quality.record)).toBe("B-2002");
  expect((await replay("A-1001","link")).status).not.toBe("ok");
  expect((await replay("A-100","button")).status).not.toBe("ok");
  expect(await p.evaluate(()=>(window as any).quality.counts.row)).toBe(1);
  await p.close();
});

test("a step waits for what the page shows a moment later, unless it may be skipped", async () => {
  const p = await world.open("quality.html"), tabId = await world.tabId(p);
  await p.evaluate(() => {
    document.body.innerHTML = "<button id=more>더 보기</button><p id=out></p>";
    const later = (html: string) => setTimeout(() => document.body.insertAdjacentHTML("beforeend", html), 1500);
    document.querySelector<HTMLElement>("#more")!.onclick = () => later("<label>메모<input id=memo></label>");
    document.body.addEventListener("change", () => later("<button onclick='out.textContent = memo.value'>붙이기</button>"));
  });
  await save("late", [{ tool: "click", find: "더 보기" }, { tool: "fill", find: "메모", text: "확인" }, { tool: "click", find: "붙이기", role: "button" }]);
  const run = await admin("playbook.run", { playbookId: "late", tabId });
  expect(run.status, JSON.stringify(run)).toBe("ok");
  await expect(p.locator("#out")).toHaveText("확인");

  // Recorded when a list inside its label was still named with its choices.
  await p.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<label>연도 <select id=year><option>2025</option><option>2026</option></select></label>"); });
  await save("list", [{ tool: "select", find: "연도 20252026", role: "combobox", option: "2026" }]);
  expect((await admin("playbook.run", { playbookId: "list", tabId })).status).toBe("ok");
  await expect(p.locator("#year")).toHaveValue("2026");

  const started = Date.now();
  await save("gone", [{ tool: "click", find: "공지 닫기", optional: true }, { tool: "click", find: "더 보기" }]);
  expect((await admin("playbook.run", { playbookId: "gone", tabId })).status).toBe("ok");
  expect(Date.now() - started).toBeLessThan(4000);
  await p.close();
});

test("A122 inbox counts and audit metadata omit action payloads and reflect replacements", async () => {
  const brief = await admin("inbox.list", { summary: true });
  expect(brief.items).toBeUndefined();
  // A waiting run counts once, as the pause itself.
  expect(brief.unread).toBe((await admin("inbox.list")).items.filter((x: any) => !x.read && !x.handoffId).length);
  expect(brief.pending).toBe((await admin("handoff.list")).handoffs.filter((x: any) => !x.resolved).length);
  const run = { id: "audit-compact", source: "qa", title: "Audit", status: "ok", startedAt: 0, finishedAt: 0 };
  const step = { index: 0, atMs: Date.now(), kind: "write", tool: "fill", paramsRedacted: { text: "fixture" }, thumbnailDataUrl: "data:image/png;base64," + "A".repeat(160000) };
  const read = async () => (await admin("audit.list", { summary: true })).runs.find((x: any) => x.id === run.id);
  await admin("audit.record", { run: { ...run, steps: [step] } });
  expect(await read()).toMatchObject({ title: run.title, stepCount: 1 });
  expect((await read()).steps).toBeUndefined();
  expect((await admin("audit.get", { id: run.id })).run.steps[0].thumbnailDataUrl).toBe(step.thumbnailDataUrl);
  // The lists have no refresh button: every saved run says so by itself.
  const told = world.adminPage.evaluate(id => new Promise(resolve => {
    const runtime = (globalThis as any).chrome.runtime;
    const listen = (msg: any) => { if (msg?.data?.kind === "audit.saved" && msg.data.id === id) { runtime.onMessage.removeListener(listen); resolve(msg.data.status); } };
    runtime.onMessage.addListener(listen);
  }), run.id);
  await admin("audit.record", { run: { ...run, title: "Revised", steps: [step, step] } });
  expect(await told).toBe("ok");
  expect(await read()).toMatchObject({ title: "Revised", stepCount: 2 });
  await world.restartBridge();
  expect(await read()).toMatchObject({ title: "Revised", stepCount: 2 });
});

test("A122 failed audit writes surface a warning without repeating the browser action", async () => {
  const page = await world.open("quality.html");
  const tabId = await world.tabId(page);
  await save("audit-warning", [{ tool: "click", find: "Change" }]);
  const dir = join(world.bridge.home, "data", "audit");
  await mkdir(dir, { recursive: true });
  await rename(dir, dir + "-fixture");
  try {
    await writeFile(dir, "unwritable fixture");
    const result = await admin("playbook.run", { playbookId: "audit-warning", tabId });
    expect(result.status).toBe("ok");
    expect(result.summary).toContain("실행 기록을 남기지 못했습니다");
    expect(result.auditId).toBeFalsy();
    expect(await page.evaluate(() => (window as any).quality.counts.change)).toBe(1);
  } finally {
    await rm(dir, { force: true });
    await rename(dir + "-fixture", dir);
    await page.close();
  }
});

test("A122 an abandoned batch handoff enters review without executing the step", async () => {
  const p = await world.open("quality.html");
  const tabId = await world.tabId(p);
  const pb = "review-batch";
  await save(pb, [{ tool: "click", find: "Change", highRisk: true }]);
  const id = await create(pb);
  const paused = await admin("batch.runNext", { id, tabId });
  const h = paused.outcome.handoff;
  expect(h.batchId).toBe(id);
  await p.reload();
  await expect(admin("handoff.resume", { id: h.id })).rejects.toThrow();
  await admin("handoff.resolve", { id: h.id, review: true });
  const job = (await admin("batch.get", { id })).batch;
  expect(job.rows[0].status).toBe("needs_review");
  await expect(admin("batch.control", { id, action: "resume" })).rejects.toThrow();
  await admin("batch.control", { id, action: "reviewSkip", rowIndex: 0 });
  await expect(admin("handoff.resume", { id: h.id })).rejects.toThrow();
  expect(await p.evaluate(() => (window as any).quality.counts.change ?? 0)).toBe(0);
  expect((await admin("batch.get", { id })).batch.status).toBe("completed");
  await admin("batch.delete", { id });
  await p.close();
});

test("A122 handoffs keep only variables used after the pause and recover interrupted approvals", async () => {
  const p = await world.open("quality.html");
  const tabId = await world.tabId(p);
  const pb = "resume-only-needed";
  await save(pb, [{ tool: "click", find: "Change", highRisk: true }, { tool: "fill", find: "Name", text: "{{name}}" }]);
  const variables = { name: "fixture", unused: "other column" };
  const paused = await admin("playbook.run", { playbookId: pb, variables, unattended: true, tabId });
  const id = paused.handoff.id;
  expect(paused.handoff.resumeVariables).toEqual({ name: "fixture" });
  const read = world.relay.nextCommand("browser.hitlCheck");
  world.relay.holdReplies("browser.hitlCheck");
  const result = admin("handoff.resume", { id }).catch(() => null);
  try {
    await world.relay.waitHeld((await read).id!);
    await expect(admin("handoff.resolve", { id, review: true })).rejects.toThrow();
    await world.restartBridge();
  } finally {
    world.relay.clearHolds();
    await result;
  }
  await expect(admin("handoff.resume", { id })).rejects.toThrow();
  expect((await admin("handoff.resolve", { id, review: true })).handoff.resolved).toBe(true);
  expect(await p.locator("#name").inputValue()).toBe("");
  await p.close();
});

test("A122 live recording preserves first steps and reports overflow, QA runs on the selected tab", async () => {
  const page = await world.open("quality.html");
  await page.bringToFront();
  const tabId = await world.tabId(page);
  const send = (kind: string, extras: Record<string, unknown> = {}) => world.adminPage.evaluate(
    msg => (globalThis as any).chrome.runtime.sendMessage(msg), { kind, tabId, ...extras });
  expect((await send("recorder-start")).ok).toBe(true);
  await page.evaluate(() => {
    const button = document.createElement("button");
    document.body.appendChild(button);
    for(let i=0; i<201; i++) {
      button.textContent = "Index " + i;
      button.click();
    }
  });
  await expect.poll(async () => (await send("recorder-status")).result.events.length).toBe(200);
  const recording = await send("recorder-stop");
  expect(recording.result.overflow).toBe(true);
  expect(recording.result.events[0].name).toBe("Index 0");
  expect(recording.result.events[199].name).toBe("Index 199");
  const before = await send("qa-before-reload");
  expect(before.ok).toBe(true);
  const after = await send("qa-after-capture", { sinceMs: before.result.sinceMs });
  expect(after.result.tabId).toBe(tabId);
  expect(await page.getByText("Index 0", { exact: true }).count()).toBe(0);
  await page.close();
});

test("A122 interrupted manual schedules retain their run and require review on restart", async () => {
  const id = "manual-interrupted";
  await save(id, [{ tool: "snapshot" }]);
  const schedule = { id, name: id, playbookId: id, trigger: { type: "every", minutes: 30 } };
  const job = async () => (await admin("schedule.list")).schedules.find((j: any) => j.id === id);
  await admin("schedule.save", { schedule });
  const request = world.relay.nextCommand("browser.snapshot");
  world.relay.holdReplies("browser.snapshot");
  const outcome = admin("schedule.runNow", { id }).catch(() => null);
  try {
    await world.relay.waitHeld((await request).id!);
    const started = await job();
    expect(started).toMatchObject({ lastStatus:"running", runCount:1 });
    await world.restartBridge();
  } finally {
    world.relay.clearHolds();
    await outcome;
  }
  expect(await job()).toMatchObject({ lastStatus:"execution_unknown", enabled:false, runCount:1 });
  expect((await admin("inbox.list")).items.some((i: any) => i.kind==="schedule" && i.severity==="warn" && i.title.includes(id))).toBe(true);
  await admin("schedule.save", { schedule:{ ...schedule, name:"edited", enabled:false } });
  expect(await job()).toMatchObject({ name:"edited", runCount:1, lastStatus:"execution_unknown" });
  await admin("schedule.delete", { id });
});

for (const modal of ["alert", "confirm"] as const) {
  test("A122 " + modal + " during the last mouse press leaves a batch row for review", async () => {
    // The interrupted schedule leaves its original tab open for inspection.
    // world.tabId matches by URL, so do not attach to that tab by accident.
    const page = await world.open("quality.html?interrupted-click=" + modal);
    const settings = (on: boolean) => world.adminPage.evaluate(value =>
      (globalThis as any).chrome.storage.local.set({ advancedBrowser: value, trustedInput: value }), on);
    let dialog: import("@playwright/test").Dialog | undefined;
    page.on("dialog", d => { dialog = d; });
    try {
      await settings(true);
      await page.evaluate(type => document.getElementById("change")!.addEventListener("mousedown", () => {
        document.body.dataset.interrupted = "true";
        if (type === "confirm") confirm("Synthetic interrupted click");
        else alert("Synthetic interrupted click");
      }), modal);
      const playbookId = "interrupt-click-" + modal;
      await save(playbookId, [{ tool: "click", find: "Change" }]);
      const id = await create(playbookId);
      const result = await admin("batch.runNext", { id, tabId: await world.tabId(page) });
      await dialog?.dismiss().catch(() => {});
      expect(await page.getAttribute("body", "data-interrupted")).toBe("true");
      expect(await page.evaluate(() => (window as any).quality.counts.change ?? 0)).toBe(0);
      expect(result.outcome.status).toBe("execution_unknown");
      expect(result.outcome.completedSteps).toBe(0);
      expect(result.batch.rows[0].status).toBe("needs_review");
      expect(result.batch.status).toBe("paused");
      const audit = (await admin("audit.get", { id: result.outcome.auditId })).run;
      expect(audit.status).toBe("execution_unknown");
      expect(audit.steps.at(-1).outcome).toBe("execution_unknown");
      expect((await admin("batch.runNext", { id })).batch.rows[0].attempts).toBe(1);
      await admin("batch.delete", { id });
    } finally {
      await dialog?.dismiss().catch(() => {});
      await settings(false);
      await page.close();
    }
  });
}
