import { test, expect } from "@playwright/test";
import { startWorld } from "./harness";
import { distribution } from "./metrics-report.mjs";
import { waitForResponsiveFrames, soakSamples } from "./soak-readiness";

const { calls, recoveries } = soakSamples(process.env);
test(`large pages, completion latency, ${calls} uninterrupted reads and ${recoveries} worker recoveries`, async () => {
  const world = await startWorld();
  const checked = async (name:string, args:Record<string,unknown>) => {
    const start = performance.now();
    const reply = await world.mcp.call(name,args);
    const ms = performance.now()-start;
    if (!reply.ok) throw Error(name+" failed at "+Math.round(ms)+"ms: "+(reply.error?.code ?? "unknown")+" "+reply.error?.message);
    return {ms,reply};
  };
  try {
    const page = await world.open("quality.html");
    const operationId = await world.attach(page);
    const rendered = process.env.AB_SOAK_RENDERED === "1";
    const waitForFrames = () => waitForResponsiveFrames(() =>
      page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))));
    const samples = async (fn:(n:number)=>Promise<number>) => {
      await fn(1);
      const values:number[] = [];
      for (let i=2;i<=51;i++) values.push(await fn(i));
      return distribution(values);
    };
    const completion = await samples(async n => {
      const {reply:before} = await checked("browser_snapshot",{operationId});
      const ref = before.data.frames[0].elements.find((e:{name:string})=>e.name==="Change")?.ref;
      expect(ref).toBeTruthy();
      const text = "Changed "+n;
      const {reply,ms} = await checked("browser_click",{operationId,ref,waitFor:{text,timeoutMs:3000}});
      expect(reply.verified?.expectationMet).toBe(true);
      expect(await page.locator("#changed").textContent()).toBe(text);
      return ms;
    });
    console.log("Completion",completion);
    const layout = await page.evaluate(async () => {
      const start = performance.now();
      document.getElementById("main")!.innerHTML = Array.from({length:10000},(_,i)=>
        '<div><span>Record '+i+'</span><button>Action '+i+'</button></div>').join("");
      // The experiment measures an already rendered page. Keep initial DOM construction and layout separate.
      await document.fonts.ready;
      document.documentElement.getBoundingClientRect();
      return Math.round(performance.now()-start);
    });
    console.log("Layout",layout);
    const afterLayout = rendered ? await waitForFrames() : undefined;
    if (rendered) console.log("After layout", afterLayout);
    const snapshot = await samples(async()=> (await checked("browser_snapshot",{operationId})).ms);
    console.log("Snapshot",snapshot);
    const miss = await samples(async()=> (await checked("browser_snapshot",{operationId,query:"missing-record"})).ms);
    console.log("Query",miss);
    await page.reload();
    const afterReload = rendered ? await waitForFrames() : undefined;
    if (rendered) console.log("After reload", afterReload);
    await checked("browser_snapshot",{operationId});
    const before = world.relay.disconnects, started = performance.now();
    let failed = 0;
    for(let i=1;i<=calls;i++) {
      const reply = i%10 === 0 ? await world.mcp.call("browser_snapshot",{operationId})
        : await world.mcp.call("browser_tabs",{action:"list"});
      if(!reply.ok) failed++;
    }
    const steady = {calls,failed,ms:Math.round(performance.now()-started),disconnects:world.relay.disconnects-before};
    console.log("Steady",steady);
    await checked("browser_tabs",{action:"release",operationId});
    const recovery:number[] = [];
    for(let i=0;i<recoveries;i++) {
      const start = performance.now();
      await world.restartWorker();
      await checked("browser_tabs",{action:"list"});
      recovery.push(performance.now()-start);
    }
    const results = {platform:process.platform,browser:world.runtime.browserVersion,layout,completion,snapshot,miss,steady,recovery:distribution(recovery),
      ...(rendered ? { afterLayout, afterReload } : {})};
    console.log("SOAK "+JSON.stringify(results));
    expect(steady.failed).toBe(0);
    expect(steady.disconnects).toBe(0);
    expect(results.recovery?.n).toBe(recoveries);
  } finally { await world.stop(); }
});
