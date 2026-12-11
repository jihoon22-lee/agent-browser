import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { startWorld, ROOT } from './harness';
import { getTask } from '../agent/tasks/index.mjs';
const exec=promisify(execFile);

test('goal-only model evaluation on an isolated browser',async()=>{
  // The model and a permitted provider id travel by environment only; the runner scrubs them from its output.
  const model=process.env.AB_MODEL??process.env.AB_METRICS_MODEL,opencode=process.env.AB_OPENCODE;
  if(!model||!opencode)throw new Error('Explicit AB_MODEL=<provider>/<model> (opencode/<verified-free-id>, or the permitted provider with AB_PERMITTED_PROVIDER) and AB_OPENCODE are required. The runner verifies price and isolation before any LLM request.');
  const runs=Number(process.env.AB_MODEL_RUNS??3),timeoutMs=Number(process.env.AB_MODEL_TIMEOUT_MS??180000),codemode=process.env.AB_CODEMODE,taskMode=process.env.AB_TASK_MODE??'goal';
  if(!Number.isInteger(runs)||runs<1||runs>20||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>900000)throw new Error('Invalid model run count/timeout');
  if(codemode!==undefined&&!['on','off'].includes(codemode))throw new Error('AB_CODEMODE must be on or off');
  // AB_TASK selects an outcome-graded task (tests/agent/tasks); unset keeps the search/detail task mode.
  const task=process.env.AB_TASK?getTask(process.env.AB_TASK):undefined;
  test.setTimeout(runs*(timeoutMs+300000)+120000);
  const world=await startWorld();
  try{
    const environment={platform:world.runtime.platform,nodeVersion:world.runtime.nodeVersion,browserVersion:world.runtime.browserVersion,headless:world.runtime.headless};
    console.log('MODEL RUNTIME '+JSON.stringify(environment));
    const page=await world.open(task?task.startPage:'search.html');
    // The Bridge keeps only its latest 200 timeline entries; poll during the runs so long tasks keep every entry.
    const seen=new Map<string,any>();let newest=-Infinity,gap=false;
    const poll=async()=>{try{
      const entries:any[]=(await world.admin('status.get')).timeline??[];
      if(entries.length>=200&&newest>-Infinity&&entries[0].atMs>newest)gap=true;
      for(const entry of entries)seen.set(JSON.stringify(entry),entry);
      if(entries.length)newest=Math.max(newest,entries.at(-1).atMs);
    }catch{}};
    const poller=setInterval(poll,1000);
    let stdout='',failed=false;
    try{
      const result=await exec(process.execPath,[join(ROOT,'tests/agent/run-agent.mjs'),String(runs),'--opencode',opencode,'--exe',world.config.bridgeExe,'--bridge-home',world.bridge.home,'--bridge-port',String(world.bridge.port),'--fixture-url',world.fixture.base,'--tab-id',String(await world.tabId(page)),...(task?['--task',task.id]:['--task-mode',taskMode]),'--timeout-ms',String(timeoutMs),...(codemode?['--codemode',codemode]:[]),...(process.env.AB_GLOBAL_CONFIG?['--global-config',process.env.AB_GLOBAL_CONFIG]:[]),...(process.env.AB_PAID_BUDGET?['--paid-budget',process.env.AB_PAID_BUDGET]:[])],{cwd:ROOT,maxBuffer:2*1024*1024,windowsHide:true,env:{...process.env,AB_MODEL:model}});
      stdout=result.stdout;
    }catch(error){stdout=String((error as any).stdout??'');failed=true;console.log('Model evaluation stopped: '+String((error as any).stderr??'').slice(0,1000));}
    finally{clearInterval(poller);await poll();}
    const path=stdout.match(/^Evidence directory: (.+)$/m)?.[1];
    if(path)console.log('Evidence directory: '+path);
    if(path){
      await writeFile(join(path,'environment.json'),JSON.stringify(environment,null,2)+'\n');
      console.log('MODEL METRICS '+join(path,'report.html'));
      const metrics=await readFile(join(path,'metrics.json'),'utf8').then(JSON.parse).catch(()=>null);
      if(metrics)console.log(JSON.stringify(metrics));
      // Bridge-side count of the model's browser calls: timeline entries inside each OpenCode run window.
      // The runner's own preflight, tab listing and cleanup calls happen outside those windows.
      const summary=await readFile(join(path,'summary.json'),'utf8').then(JSON.parse).catch(()=>null);
      const timeline:any[]=[...seen.values()].sort((a,b)=>a.atMs-b.atMs);
      const bridge=(summary?.runs??[]).filter((run:any)=>run.window).map((run:any)=>{
        const entries=timeline.filter(entry=>entry.atMs>=run.window.startMs&&entry.atMs<=run.window.endMs);
        const byTool:Record<string,number>={};for(const entry of entries)byTool[entry.tool]=(byTool[entry.tool]??0)+1;
        return {index:run.index,total:entries.length,ok:entries.filter(entry=>entry.outcome==='ok').length,failed:entries.filter(entry=>entry.outcome!=='ok').length,byTool,runnerCount:run.metrics?.browserCalls??null};
      });
      // complete:false means entries were dropped between polls, so per-run totals are lower bounds.
      await writeFile(join(path,'bridge-timeline.json'),JSON.stringify({retained:timeline.length,complete:!gap,runs:bridge},null,2)+'\n',{mode:0o600});
      console.log('BRIDGE TIMELINE '+JSON.stringify(bridge));
    }
    expect(failed,'Model evaluation failed or was blocked. See the isolated evidence; no paid fallback was used.').toBe(false);
  }finally{await world.stop();}
});
