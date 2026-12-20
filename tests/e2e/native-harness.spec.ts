import {test,expect} from "@playwright/test";
import {startWorld} from "./harness";
import {setupHarness,startTurn,type Harness} from "./native-harness";

for(const name of (process.env.AB_HARNESSES??"pi,omp,opencode").split(",")){
  for(const os of (process.env.AB_PLATFORMS??"windows,wsl").split(",")){
    test(name+" on "+os+" uses the panel's Chrome tab",async()=>{
      expect(process.platform).toBe("win32");
      const world=await startWorld();
      let h:Harness|undefined;
      try{
        h=await setupHarness(world,name,os==="wsl");
        const page=await world.open("quality.html");
        const id=await world.tabId(page);
        const turn=await startTurn(h,page,"Read the page.");
        const attached=await turn.call("browser_tabs",{action:"attach"});
        expect(attached.ok,JSON.stringify(attached.error)).toBeTruthy();
        const snap=await turn.call("browser_snapshot",{operationId:attached.operationId});
        expect(snap.ok,JSON.stringify(snap.error)).toBeTruthy();
        expect(snap.data.tabId).toBe(id);
        const field=snap.data.frames.flatMap((f:any)=>f.elements).find((e:any)=>e.name==="Name");
        const fill=await turn.call("browser_fill",{operationId:attached.operationId,ref:field.ref,text:"실제 하네스"});
        expect(fill.ok,JSON.stringify(fill.error)).toBeTruthy();
        await expect(page.locator("#name")).toHaveValue("실제 하네스");
        await turn.finish("브라우저 입력 확인 완료");
      } catch(e) {
        if(h)console.warn((await h.panel.locator("body").innerText()).slice(0,700));
        throw e;
      } finally {await h?.close();await world.stop();}
    });
  }
}

// Use the exact solvers and goal checks used for MCP-only conformance.
// Tool arguments depend on the previous replies received by the real harness.
import { getTask,TASK_IDS } from "../agent/tasks/index.mjs";
import { Solver,solutions } from "./task-solvers";
if(process.env.AB_SEEDS){
  for(const name of (process.env.AB_HARNESSES??"pi,omp,opencode").split(",")){
    for(const os of (process.env.AB_PLATFORMS??"windows,wsl").split(",")){
      test(name+" "+os+" panel task goals", async()=>{
        expect(process.platform).toBe("win32");
        const world=await startWorld();
        let h:Harness|undefined;
        const scores=[];
        try{
          h=await setupHarness(world,name,os==="wsl");
          for(const seed of process.env.AB_SEEDS!.split(",").map(Number)){
            for(const id of process.env.AB_CASES?.split(",")??TASK_IDS){
              const task=getTask(id), params=task.params(seed);
              await fetch(world.fixture.base+"/__reset?seed="+seed,{method:"POST"});
              const before=new Set(world.context.pages());
              const page=await world.open(task.startPage);
              const tabId=await world.tabId(page);
              const turn=await startTurn(h,page,task.prompt({fixtureUrl:world.fixture.base,tabId,params}));
              const solver=new Solver(world,turn.call);
              await solver.attach(tabId);
              const text=await solutions[id].solve(solver,params);
              await solver.release();
              await turn.finish(text);
              const result=task.score({fixtureLog:await world.log(),finalText:text,initialTabId:tabId,fixtureUrl:world.fixture.base,params,
                finalTabs:await world.mcp.call("browser_tabs",{action:"list"})});
              expect(Object.values(result.checks).every(Boolean),JSON.stringify(result.checks)).toBe(true);
              const score={name,os,id,seed,calls:solver.count,steps:solver.count+1,firstMs:Math.round(turn.firstMs),
                trips:turn.roundTrips.map(Math.round),checks:result.checks};
              scores.push(score);
              console.log("NATIVE_GOAL "+JSON.stringify(score));
              if(name!=="opencode"){
                const sessionId=await h.panel.evaluate(async p=>(await (globalThis as any).chrome.storage.local.get(p))[p],"recentSession:"+h.profileId);
                const scope={profileId:h.profileId,instance:h.info.instance};
                await expect.poll(async()=> (await world.admin("agent.state",scope)).sessions[sessionId]?.type).toBe("idle");
                await world.admin("agent.remove",{...scope,sessionId});
              }
              for(const p of world.context.pages())if(!before.has(p))await p.close();
            }
          }
          expect(scores.length).toBe(process.env.AB_SEEDS!.split(",").length*(process.env.AB_CASES?.split(",")??TASK_IDS).length);
        }catch(e){
          if(h)console.warn((await h.panel.locator("body").innerText()).slice(0,700));
          throw e;
        }finally{await h?.close();await world.stop();}
      });
    }
  }
}

for (const name of (process.env.AB_HARNESSES??"pi,omp").split(",").filter(n=>n!=="opencode")){
  for(const os of (process.env.AB_PLATFORMS??"windows,wsl").split(",")){
    test(name+" "+os+" browser decisions and history",async()=>{
      const world=await startWorld();
      let h:Harness|undefined;
      try{
        h=await setupHarness(world,name,os==="wsl");
        const {panel,profileId,info}=h;
        const scope={profileId,instance:info.instance};
        const site=await world.open("quality.html");
        await world.adminPage.evaluate(()=>(globalThis as any).chrome.storage.local.set({confirmHighRisk:true,trustedInput:true,advancedBrowser:true}));
        await site.evaluate(()=>{
          document.body.innerHTML='<button type="button" onclick="document.body.dataset.hits=String(1+Number(document.body.dataset.hits||0))">Delete draft</button>';
        });
        const turn=await startTurn(h,site,"Check before deletion.");
        const {operationId}=await turn.call("browser_tabs",{action:"attach"});
        expect(operationId).toBeTruthy();
        const sessions=await world.admin("agent.sessions",scope);
        expect(sessions.length).toBe(1);
        const sessionId=sessions[0].id;
        const card=panel.getByRole("article",{name:"브라우저 작업 확인"});
        const count=async()=>Number(await site.getAttribute("body","data-hits")??"0");
        for(const decision of ["no","yes","stale"]){
          const result=turn.call("browser_click",{operationId,find:"Delete draft",waitFor:{element:"Delete draft"}});
          result.catch(()=>{});
          await expect(card).toBeVisible({timeout:8000});
          await expect(card).toContainText("Delete draft");
          const pending=await world.admin("agent.state",scope);
          const questionId=pending.questions[0].id;
          expect(pending.questions[0].sessionID).toBe(sessionId);
          if(decision==="stale")await site.locator("button").evaluate(el=>el.replaceWith(el.cloneNode(true)));
          await card.getByRole("button",{name:decision==="no"?"거부":"진행 허용"}).click();
          await expect(card).toHaveCount(0);
          const r=await result;
          expect(r.ok,JSON.stringify(r.error)).toBe(decision==="yes");
          await expect(world.admin("agent.reply",{...scope,sessionId,questionId,answer:{confirm:true}})).rejects.toThrow();
          expect(await count()).toBe(decision==="no"?0:1);
        }
        await turn.finish("승인 결과를 확인했습니다");
        await panel.close();
        await world.admin("agent.rename",{...scope,sessionId,title:"검증 대화"});
        await world.admin("runtime.stop",{profileId});
        await expect(world.admin("agent.sessions",scope)).rejects.toThrow();
        const fresh=await world.admin("runtime.ensure",{profileId});
        expect(fresh.state,fresh.error).toBe("ready");
        const next={profileId,instance:fresh.instance,sessionId};
        expect((await world.admin("agent.sessions",next)).map((s:any)=>s.title)).toEqual(["검증 대화"]);
        const history=await world.admin("agent.messages",next);
        expect(history[0].parts[0].text).toContain("Check before deletion.");
        expect(history[0].parts[0].text).not.toContain("<agentbrowser");
        expect(history[1].parts.filter((p:any)=>p.type==="tool"&&p.tool==="browser_click")).toHaveLength(3);
        expect(history[1].parts.at(-1).text).toContain("승인 결과를 확인했습니다");
        expect(await count()).toBe(1);
        await world.admin("agent.remove",next);
        expect(await world.admin("agent.sessions",next)).toEqual([]);
      }catch(e){
        if(h&&!h.panel.isClosed())console.warn((await h.panel.locator("body").innerText()).slice(-700));
        throw e;
      }finally{await h?.close();await world.stop();}
    });
  }
}
