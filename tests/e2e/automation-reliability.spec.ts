import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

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
  expect((await admin("handoff.list")).handoffs.find((h:any)=>h.id===pending.handoff.id).resolved).toBe(false);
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
  expect(Buffer.byteLength(JSON.stringify(step))).toBeLessThan(8000);
  expect((await admin("batch.get",{id})).batch.rows).toHaveLength(5000);
  await world.restartBridge();
  expect((await admin("batch.get",{id,offset:0,limit:1})).batch.rows[0].status).toBe("succeeded");
  await admin("batch.delete",{id});
  await p.close();
});
