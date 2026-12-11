import { test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { startWorld } from './harness';
import { challengesIn } from '../agent/live/probe-lib.mjs';

// Model-free reachability of live task start pages in the same isolated browser the runs use (fresh profile,
// extension loaded). One visit per site, sequential, with a pause. It only opens the URL and reads the title and
// whether the page names a bot check: no clicks, no typing, no workaround for a challenge. Started by
// `node tests/agent/live/run-live.mjs --probe`.
const PAUSE_MS=2_000;

test('reachability of live task start pages',async()=>{
  const listFile=process.env.AB_PROBE_LIST,out=process.env.AB_PROBE_OUT;
  if(!listFile||!out)throw new Error('AB_PROBE_LIST and AB_PROBE_OUT are set by tests/agent/live/run-live.mjs --probe');
  const list:Array<{taskId:string;website:string}>=JSON.parse(await readFile(listFile,'utf8'));
  // Hosts visited by an earlier probe (--reuse) are not visited again.
  const visited:Record<string,any>=process.env.AB_PROBE_VISITED?JSON.parse(await readFile(process.env.AB_PROBE_VISITED,'utf8')):{};
  test.setTimeout(list.length*60_000+120_000);
  const world=await startWorld();
  const visits:Record<string,any>={},bySite=new Map<string,any>(Object.values(visited).filter((v:any)=>!v.sharedWith).map((v:any)=>[v.host,v]));
  try{
    for(const task of list){
      const site=new URL(task.website).host;
      // One visit per site: later tasks on the same start host share the first verdict.
      if(bySite.has(site)){visits[task.taskId]={...bySite.get(site),sharedWith:bySite.get(site).taskId};continue;}
      const page=await world.context.newPage();
      const visit:any={taskId:task.taskId,host:site,atMs:Date.now()};
      try{
        const response=await page.goto(task.website,{timeout:30_000,waitUntil:'domcontentloaded'});
        visit.status=response?.status()??null;
        await page.waitForLoadState('load',{timeout:10_000}).catch(()=>{});
        // Challenge pages often render after load.
        await page.waitForTimeout(3_000);
        visit.finalHost=new URL(page.url()).host;
        visit.title=(await page.title()).replace(/\s+/g,' ').trim().slice(0,160);
        // Only the matched marker leaves the page, never its text.
        visit.markers=challengesIn(await page.evaluate(()=>(document.body?.innerText??'').slice(0,5000)).catch(()=>''));
      }catch(error){visit.error=String((error as Error).message).split('\n')[0].slice(0,200);}
      await page.close().catch(()=>{});
      await world.context.clearCookies().catch(()=>{});
      visits[task.taskId]=visit;bySite.set(site,visit);
      await writeFile(out,JSON.stringify(visits,null,2)+'\n',{mode:0o600});
      console.log('PROBE '+JSON.stringify({taskId:task.taskId,host:site,status:visit.status??null,error:visit.error?'yes':undefined,markers:visit.markers?.length?visit.markers:undefined}));
      await new Promise(r=>setTimeout(r,PAUSE_MS));
    }
  }finally{
    await writeFile(out,JSON.stringify(visits,null,2)+'\n',{mode:0o600});
    await world.stop();
  }
});
