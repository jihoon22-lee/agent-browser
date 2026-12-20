import { test, expect, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, relative } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { startWorld, ROOT } from './harness';
import { tabIdOf } from './live-pages';
import { classifyVisit } from '../agent/live/probe-lib.mjs';
const exec=promisify(execFile);
declare const chrome:any;

// One live Online-Mind2Web task (tests/agent/live/run-live.mjs starts one Playwright invocation per task).
// The task comes by file path; its text never appears on a command line. The harness itself only opens the
// start URL and takes screenshots: it never clicks or types on the live site.
const MAX_SHOTS=40;

test('one live Online-Mind2Web task on an isolated browser',async()=>{
  const model=process.env.AB_MODEL,opencode=process.env.AB_OPENCODE,taskFile=process.env.AB_LIVE_TASK_FILE,out=process.env.AB_LIVE_RESULT_DIR;
  if(!model||!opencode||!process.env.AB_PERMITTED_PROVIDER)throw new Error('AB_MODEL, AB_PERMITTED_PROVIDER and AB_OPENCODE are required; live tasks run only on the permitted model.');
  if(!taskFile||!out)throw new Error('AB_LIVE_TASK_FILE and AB_LIVE_RESULT_DIR are set by tests/agent/live/run-live.mjs');
  const timeoutMs=Number(process.env.AB_MODEL_TIMEOUT_MS??600000),codemode=process.env.AB_CODEMODE;
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>900000)throw new Error('Invalid AB_MODEL_TIMEOUT_MS');
  if(codemode!==undefined&&!['on','off'].includes(codemode))throw new Error('AB_CODEMODE must be on or off');
  const task=JSON.parse(await readFile(taskFile,'utf8'));
  test.setTimeout(timeoutMs+300000);
  // Belt and braces: the runner scrubs its own output; these two values never belong in our files either.
  const secrets=[model,model.slice(model.indexOf('/')+1)].filter(v=>v.length>1).sort((a,b)=>b.length-a.length);
  const redact=(text:string)=>secrets.reduce((s,v)=>s.split(v).join('[model]'),text);
  const trajectory=join(out,'trajectory');
  const metricsOnly=process.env.AB_LIVE_METRICS_ONLY==='1';
  if(!metricsOnly)await mkdir(trajectory,{recursive:true,mode:0o700});
  const base={metricsOnly,taskId:task.taskId,level:task.level,website:task.website,task:task.task};
  const save=(value:object)=>writeFile(join(out,'result.json'),redact(JSON.stringify(value,null,2))+'\n',{mode:0o600});

  const world=await startWorld();
  try{
    const started=performance.now();
    const page=await world.context.newPage();
    let status:number|null=null;
    // Cheap blocked-during-run evidence: a 403/429 main document, or a bot check named in a captured page's title or text.
    let blockedDuringRun:{reason:string;atMs:number}|null=null;
    const blocked=(reason:string)=>{blockedDuringRun??={reason,atMs:Date.now()};};
    world.context.on('response',response=>{try{
      const frame=response.frame();
      if(response.request().isNavigationRequest()&&frame===frame.page().mainFrame()&&[403,429].includes(response.status()))blocked('HTTP '+response.status()+' from '+new URL(response.url()).host);
    }catch{}});
    try{status=(await page.goto(task.website,{timeout:30_000,waitUntil:'domcontentloaded'}))?.status()??null;}
    catch(error){
      // Did not load at all: no model call.
      const reason=String((error as Error).message).split('\n')[0].slice(0,300);
      await save({...base,actions:[],answer:'',notExecutable:reason,metrics:null,stopReason:null,evidenceDir:null});
      console.log('LIVE NOT EXECUTABLE '+reason);
      return;
    }
    const pageIds=new WeakMap<Page,string>();
    const tabId=await tabIdOf(world,page,pageIds)??await world.tabId(page);

    // Screenshots: after each new browser tool entry in the Bridge timeline, of the tab its operation is on.
    let shots=0,previous:Buffer|null=null,lastTab:number|null=tabId;
    const opTabs=new Map<string,number>();
    const pageFor=async(tab:number|null)=>{
      const pages=world.context.pages().filter(p=>p!==world.adminPage&&!p.isClosed()&&!p.url().startsWith('chrome-extension://'));
      if(tab!==null)for(const p of pages)if(await tabIdOf(world,p,pageIds)===tab)return {page:p,resolved:true};
      // Unresolved: the most recently active tab of the context, else the newest page.
      try{
        const active=await world.adminPage.evaluate(()=>chrome.tabs.query({active:true}).then((tabs:any[])=>tabs.filter(t=>!String(t.url).startsWith('chrome-extension://')).sort((a,b)=>(b.lastAccessed??0)-(a.lastAccessed??0))[0]?.id??null));
        if(active!==null)for(const p of pages)if(await tabIdOf(world,p,pageIds)===active)return {page:p,resolved:false};
      }catch{}
      return {page:pages.at(-1)??null,resolved:false};
    };
    const shotLog:any[]=[];
    const capture=async(reason:string,limit=MAX_SHOTS-1)=>{
      if(shots>=limit)return;
      const {page:p,resolved}=await pageFor(lastTab);
      if(!p)return;
      try{
        const image=metricsOnly?null:await p.screenshot({type:'jpeg',quality:60,caret:'initial',timeout:5_000});
        // Same rule as the probe: a marker in the title or a strong one in the text (no status: only the page itself).
        const seen=classifyVisit({title:await p.title().catch(()=>''),text:await p.evaluate(()=>(document.body?.innerText??'').slice(0,5000)).catch(()=>'')});
        if(seen.verdict==='blocked')blocked((seen.reason??'')+' ('+new URL(p.url()).host+')');
        if(!image||(previous&&image.equals(previous)))return;
        previous=image;shots++;
        const file=String(shots).padStart(3,'0')+'.jpg';
        await writeFile(join(trajectory,file),image,{mode:0o600});
        shotLog.push({file,reason,tab:lastTab,resolved,atMs:Date.now()});
      }catch{}
    };
    await capture('start');
    const seen=new Set<string>();let newest=-Infinity,gap=false;const timeline:any[]=[];
    const poll=async()=>{
      let fresh:any[]=[];
      try{
        const status=await world.admin('status.get');
        for(const op of status.operations??[])if(op?.id&&Number.isInteger(op.currentTab))opTabs.set(op.id,op.currentTab);
        const entries:any[]=status.timeline??[];
        if(entries.length>=200&&newest>-Infinity&&entries[0].atMs>newest)gap=true;
        for(const entry of entries){const key=JSON.stringify(entry);if(!seen.has(key)){seen.add(key);timeline.push(entry);fresh.push(entry);}}
        if(entries.length)newest=Math.max(newest,entries.at(-1).atMs);
      }catch{}
      fresh=fresh.filter(entry=>String(entry.tool).startsWith('browser_'));
      if(!fresh.length)return;
      const last=fresh.at(-1);
      lastTab=(last.operationId&&opTabs.get(last.operationId))??lastTab;
      await capture(last.tool);
    };
    // Serialised polling: one poll (and its capture) at a time.
    let polling=true;
    const loop=(async()=>{while(polling){await poll();await new Promise(r=>setTimeout(r,500));}})();

    let stdout='',stderr='';
    try{
      const result=await exec(process.execPath,[join(ROOT,'tests/agent/run-agent.mjs'),'1','--opencode',opencode,'--exe',world.config.bridgeExe,'--bridge-home',world.bridge.home,'--bridge-port',String(world.bridge.port),'--live-task',taskFile,'--tab-id',String(tabId),'--timeout-ms',String(timeoutMs),...(codemode?['--codemode',codemode]:[]),...(process.env.AB_GLOBAL_CONFIG?['--global-config',process.env.AB_GLOBAL_CONFIG]:[])],{cwd:ROOT,maxBuffer:8*1024*1024,windowsHide:true,env:process.env});
      stdout=result.stdout;stderr=result.stderr;
    }catch(error){stdout=String((error as any).stdout??'');stderr=String((error as any).stderr??'');}
    finally{polling=false;await loop;await poll();}
    await capture('end',MAX_SHOTS);

    const evidence=stdout.match(/^Evidence directory: (.+)$/m)?.[1]?.trim()??null;
    const summary=evidence?await readFile(join(evidence,'summary.json'),'utf8').then(JSON.parse).catch(()=>null):null;
    const run=summary?.runs?.[0];
    const window=run?.window;
    const inside=window?timeline.filter(entry=>entry.atMs>=window.startMs&&entry.atMs<=window.endMs):[];
    const t=run?.metrics?.tokens;
    const metrics={modelSteps:run?.metrics?.modelSteps??null,bridgeCalls:window&&!gap?inside.length:null,
      tokens:t&&[t.input,t.output,t.reasoning].every(Number.isFinite)?t.input+t.output+t.reasoning:null,cacheRead:t?.cacheRead??null,
      elapsedSec:Number.isFinite(run?.metrics?.elapsedMs)?Math.round(run.metrics.elapsedMs/100)/10:Math.round((performance.now()-started)/100)/10};
    const stopReason=run?.stopReason??(run?null:'The runner did not start the model run: '+stderr.trim().split('\n').slice(-2).join(' ').slice(0,300));
    await save({...base,actions:run?.actions??[],answer:run?.answer??'',...(status&&status>=400?{httpStatus:status}:{}),metrics,stopReason,evidenceDir:evidence?relative(ROOT,evidence):null,screenshots:shotLog,...(blockedDuringRun?{blockedDuringRun}:{})});
    console.log('LIVE RESULT '+JSON.stringify({taskId:task.taskId,shots,stopReason:stopReason?redact(stopReason).slice(0,200):null,modelSteps:metrics.modelSteps,bridgeCalls:metrics.bridgeCalls}));
    expect(run,'the runner recorded the run').toBeTruthy();
  }finally{await world.stop();}
});
