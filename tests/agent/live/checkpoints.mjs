// Offline verification. Requested arguments, narrative text and image scores cannot
// stand in for the browser's observed state. Reports expose counts only.
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { extractCalls, TOOL_NAMES } from '../runner-lib.mjs';
import { finalAnswer } from './live-lib.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CONDITIONS = ['text','textGone','urlIncludes','element','elementGone','newText','value','option','checked','refGone'];
const empty = () => ({passed:0,failed:0,unknown:0,skipped:0});
const counts = () => ({fill:empty(),select:empty(),wait:empty()});
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const has = (o,k) => Object.hasOwn(o??{},k) && o[k]!=null;
const subset = (o,spec) => Object.entries(spec).every(([key,value]) => has(o,key) && isDeepStrictEqual(o[key],value));
const nonempty = s => typeof s==='string' && s.trim().length>0;
const keys = (o,allowed) => object(o) && Object.keys(o).every(k=>allowed.includes(k));
const uncertain = out => !out || out.executed==='unknown' || out.delivered===false || out.error?.code==='EXECUTION_UNKNOWN';

function validateGoal(goal) {
  const invalid = () => { throw Error('Invalid goal specification'); };
  if (!keys(goal,['steps','final','answer']) || !keys(goal.final,['url','element']) || !nonempty(goal.final.url)) invalid();
  if (!URL.canParse(goal.final.url) || !['http:','https:'].includes(new URL(goal.final.url).protocol)) invalid();
  if (Object.hasOwn(goal,'answer') && !nonempty(goal.answer)) invalid();
  if (Object.hasOwn(goal.final,'element')) {
    const el=goal.final.element;
    if (!keys(el,['role','name','value','checked']) || !nonempty(el.role) || !nonempty(el.name)) invalid();
    if (Object.hasOwn(el,'checked') && typeof el.checked!=='boolean') invalid();
    if (Object.hasOwn(el,'value') && typeof el.value!=='string') invalid();
  }
  if (Object.hasOwn(goal,'steps') && !Array.isArray(goal.steps)) invalid();
  for (const s of goal.steps??[]) {
    if (!keys(s,['tool','input','verified','once']) || !TOOL_NAMES.includes(s.tool) || !object(s.input)
        || !Object.keys(s.input).length || !keys(s.verified,['checked','matches','label','value','url','met','expectationMet','closed'])
        || !Object.keys(s.verified).length || (Object.hasOwn(s,'once') && typeof s.once!=='boolean')) invalid();
    for (const [k,v] of Object.entries(s.verified)) {
      if (['value','label','url','met'].includes(k) ? typeof v!=='string' : typeof v!=='boolean') invalid();
      if (['matches','expectationMet'].includes(k) && !v) invalid();
    }
  }
}

function batchInput(raw) {
  // Same precedence and aliases as bridge/src/server/router/batch.rs.
  const input={...raw?.args,...raw?.arguments,...raw};
  let tool=String(raw?.tool??'').replace(/^browser_/,'');
  if (tool==='type') tool='fill';
  if (tool==='check'||tool==='uncheck') {
    input.checked=tool==='check';
    tool='select';
  }
  return {tool:'browser_'+tool,input};
}

function* receipts(calls) {
  for (const call of calls) {
    const {name:tool,input,outcome}=call;
    if (!TOOL_NAMES.includes(tool)) continue;
    const out=outcome?.tool===tool ? outcome : null;
    if (tool!=='browser_batch' || !Array.isArray(input.steps)) {
      yield {tool,input,out,ok:call.success && !!out && !out.error};
      continue;
    }
    // A batch can report success on an early stop or include a failing last step.
    // Never fill in an unreported tail from the planned inputs.
    const rows=out?.data?.steps;
    const aligned=Array.isArray(rows) && out.delivered!==false && rows.length<=input.steps.length
      && (!has(out.verified,'completed') || out.verified.completed===rows.length)
      && (!has(out.verified,'total') || out.verified.total===input.steps.length)
      && rows.every((r,i)=>r?.step===i+1 && r.tool===batchInput(input.steps[i]).tool);
    for (const [i,raw] of input.steps.entries()) {
      const step=aligned?rows[i]:null;
      yield {...batchInput(raw),out:step,ok:step?.ok===true && !step.error,skipped:aligned && !step};
    }
  }
}

function waitResult(step,request,names) {
  const {out,ok,tool}=step;
  if (step.skipped) return 'skipped';
  if (uncertain(out)) return 'unknown';
  const v=out.verified??{};
  if (v.expectationMet===false || out.error?.details?.expectationMet===false ||
      (out.error?.code==='TIMEOUT' && /condition(s were)? not met/i.test(out.error.message))) return 'failed';
  if (!ok || (tool!=='browser_wait' && v.expectationMet!==true)) return 'unknown';
  const all=(request.match??(tool==='browser_wait'?'any':'all'))==='all';
  const met=Array.isArray(v.conditions)?v.conditions:[v.met];
  if (v.met==='all' && !Array.isArray(v.conditions)) return 'passed';
  return (all?names.every(k=>met.includes(k)):names.some(k=>met.includes(k)))?'passed':'unknown';
}

function fieldResult(step) {
  if (step.skipped) return 'skipped';
  if (uncertain(step.out)) return 'unknown';
  const v=step.out.verified??{}, input=step.input;
  if (v.matches===false) return 'failed';
  if (!step.ok || v.matches!==true) return 'unknown';
  if (step.tool==='browser_select' && typeof input.checked==='boolean') {
    if (typeof v.checked!=='boolean') return 'unknown';
    if (input.checked!==v.checked) return 'failed';
  }
  if (step.tool==='browser_fill' && typeof input.text==='string' && typeof v.value==='string'
      && !v.valueTruncated && input.text.replaceAll('\r\n','\n')!==v.value.replaceAll('\r\n','\n')) return 'failed';
  return 'passed';
}

function tally(step,checks) {
  const {tool,input}=step;
  if (tool==='browser_fill'||tool==='browser_select') checks[tool.slice(8)][fieldResult(step)]++;
  const request=tool==='browser_wait'?input:input.waitFor;
  const names=CONDITIONS.filter(k=>has(request,k));
  if (names.length) checks.wait[waitResult(step,request,names)]++;
}

function finalState(calls,goal) {
  // Only a fresh observation after the last possible mutation is admissible.
  for (let i=calls.length-1;i>=0;i--) {
    const c=calls[i];
    if (c.name==='browser_tabs' && ['release','list','windows'].includes(c.input.action)) continue;
    const data=c.outcome?.data;
    const p=data?.snapshot??(c.name==='browser_snapshot'?data:null);
    if (!p && ['browser_extract','browser_screenshot','browser_wait'].includes(c.name)) continue;
    if (!c.success || uncertain(c.outcome) || c.outcome.error || !p || !nonempty(p.url) || p.loading) return 'unknown';
    if (p.url!==goal.url) return 'failed';
    if (!goal.element) return 'passed';
    if (!Array.isArray(p.frames)||p.framesTruncated||p.frameErrors?.length) return 'unknown';
    const top=p.frames.filter(f=>f?.frameId===0);
    const frame=top[0];
    if (top.length!==1 || frame.elementsTruncated || frame.elementsOffset || frame.query ||
        (frame.url && frame.url!==p.url) || !Array.isArray(frame.elements) ||
        (has(frame,'elementsTotal') && frame.elementsTotal!==frame.elements.length)) return 'unknown';
    const {role,name,...state}=goal.element;
    const found=frame.elements.filter(el=>el?.role===role && el.name===name);
    if (found.length!==1 || found[0].nameTruncated || Object.keys(state).some(k=>!has(found[0],k) || found[0][k+'Truncated'])) return 'unknown';
    return subset(found[0],state)?'passed':'failed';
  }
  return 'unknown';
}

function prove(steps,calls,{goal,answer,stopReason,notExecutable}) {
  if (stopReason || notExecutable) return 'unknown';
  if (goal===undefined) return 'unscored';
  validateGoal(goal);
  if (new Set(calls.map(c=>c.outcome?.operationId).filter(nonempty)).size>1) return 'unknown';
  let next=0;
  for (const required of goal.steps??[]) {
    const attempts=steps.filter(s=>!s.skipped && s.tool===required.tool && subset(s.input,required.input));
    if (required.once && attempts.filter(s=>s.ok && !uncertain(s.out)).length>1) return 'failed';
    if (required.once && attempts.some(s=>uncertain(s.out))) return 'unknown';
    let mismatch=false,matched=false;
    for (;next<steps.length;next++) {
      const s=steps[next];
      if (s.skipped || s.tool!==required.tool || !subset(s.input,required.input) || !s.ok || uncertain(s.out)) continue;
      const v=s.out.verified;
      if (!v || Object.keys(required.verified).some(k=>!has(v,k) || v[k+'Truncated'])) continue;
      if (s.tool==='browser_fill'||s.tool==='browser_select') {
        const value=fieldResult(s);
        if (value!=='passed') {mismatch ||= value==='failed';continue;}
      }
      if (subset(v,required.verified) && v.matches!==false && v.expectationMet!==false) {
        matched=true;
        next++;
        break;
      }
      mismatch=true;
    }
    if (!matched) return mismatch?'failed':'unknown';
  }
  if (goal.answer!==undefined && answer?.trim()!==goal.answer.trim()) return 'failed';
  return finalState(calls,goal.final);
}

export function verifyRun(events,options={}) {
  const calls=extractCalls(events);
  const steps=[...receipts(calls)],checks=counts();
  for (const step of steps) tally(step,checks);
  const incomplete=events.some(e=>e.type==='error'||e.error);
  return {status:incomplete?'unknown':prove(steps,calls,options),checks};
}

async function json(path) {
  try {return JSON.parse(await readFile(path,'utf8'));}
  catch (error) {if (error.code==='ENOENT') return null;throw Error('Invalid measurement record');}
}

export function validateGoals(tasks,goals) {
  if (!Array.isArray(tasks) || !object(goals)) throw Error('Invalid task plan or goals');
  const ids=new Set(tasks.map(t=>t.taskId));
  if (ids.size!==tasks.length || Object.keys(goals).some(k=>!ids.has(k))) throw Error('Duplicate or unmatched goal');
  for (const goal of Object.values(goals)) validateGoal(goal);
}

export async function verifyDirectory(dir,{root=ROOT,goals}={}) {
  const plan=await json(join(dir,'run.json'));
  if (plan?.goals!==undefined && goals!==undefined && !isDeepStrictEqual(plan.goals,goals))
    throw Error('Saved goals differ from the requested goals');
  if (goals===undefined) goals=plan?.goals===undefined?{}:plan.goals;
  validateGoals(plan?.tasks,goals);
  const home=await realpath(root);
  const allowed=root===ROOT?join(home,'tests/agent/results'):home;
  const tasks={passed:0,failed:0,unknown:0,unscored:0,missing:0},checks=counts();
  for (const {taskId,level} of plan.tasks) {
    if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw Error('Invalid task identifier');
    const result=await json(join(dir,taskId,'result.json'));
    if (!result) {tasks.missing++;continue;}
    if (result.taskId!==taskId || result.level!==level) throw Error('Mismatched result');
    if (!result.evidenceDir) {tasks.unknown++;continue;}
    const path=resolve(home,result.evidenceDir,'run-1.jsonl');
    if (!path.startsWith(allowed+sep)) throw Error('Unexpected evidence location');
    let events,summary;
    try {
      const file=await realpath(path);
      const summaryFile=await realpath(resolve(home,result.evidenceDir,'summary.json'));
      if (!file.startsWith(allowed+sep) || !summaryFile.startsWith(allowed+sep)) throw Error('Unexpected evidence location');
      summary=await json(summaryFile);
      events=(await readFile(file,'utf8')).split('\n').filter(s=>s.trim()).map(s=>JSON.parse(s));
    } catch(error) {
      if (error.code==='ENOENT'||error instanceof SyntaxError) {tasks.unknown++;continue;}
      throw Error('Could not read evidence');
    }
    const run=summary?.runs?.[0];
    if (summary?.liveTask!==taskId || run?.liveTask!==taskId || summary.runs.length!==1) throw Error('Mismatched evidence');
    const inconsistent=run.answer!==result.answer || finalAnswer(events)!==result.answer ||
      (run.exitCode!=null && run.exitCode!==0) || run.signal;
    const r=verifyRun(events,{goal:Object.hasOwn(goals,taskId)?goals[taskId]:undefined,
      answer:result.answer,stopReason:result.stopReason||run.stopReason||inconsistent,notExecutable:result.notExecutable});
    tasks[r.status]++;
    for (const [name,values] of Object.entries(r.checks)) for (const [k,v] of Object.entries(values)) checks[name][k]+=v;
  }
  return {criteria:plan.goals?'saved':Object.keys(goals).length?'retrospective':'none',tasks,checks};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {values}=parseArgs({options:{run:{type:'string'},goals:{type:'string'}}});
  if (!values.run) throw Error('Usage: node tests/agent/live/checkpoints.mjs --run <directory> [--goals <json>]');
  const goals=values.goals?await json(values.goals):undefined;
  console.log(JSON.stringify(await verifyDirectory(values.run,{goals}),null,2));
}
