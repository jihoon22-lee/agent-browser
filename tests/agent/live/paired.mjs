// Compare repeated runs without writing task names, identifiers, page text or unfiltered errors.
// --base and --candidate are repeated in round order. --holdout is optional.
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEVELS, seededRandom } from './tasks.mjs';
import { LIVE_METRICS, stats, liveEntry } from './live-lib.mjs';
import { CATEGORIES, summarizeArm } from './failed-calls.mjs';

const pct = (k,n) => n ? Math.round(k/n*10000)/100 : null;
const wins = rows => rows.filter(r=>r.status==='success').length;
const judged = r => ['success','failure'].includes(r.status);
const recorded = r => !['missing','notExecutable'].includes(r.status) && !['provider','runner'].includes(r.stop);
export function stopKind(reason) {
  if (!reason) return null;
  if (/^Run deadline exceeded/.test(reason)) return 'timeout';
  if (/^(Model\/API |Model quota\/|Model access denied|Zen free-tier access denied)/.test(reason)) return 'provider';
  if (/^The runner did not start the model run/.test(reason)) return 'runner';
  return 'other';
}

function index(rows) {
  const byId = new Map();
  for (const row of rows) {
    if (!row.taskId || byId.has(row.taskId) || !LEVELS.includes(row.level)) throw Error('Invalid or duplicate task in a round');
    byId.set(row.taskId,row);
  }
  if (!byId.size) throw Error('Empty round');
  return byId;
}
function sameTasks(a,b) {
  if (a.size!==b.size || [...a].some(([key,r])=>r.level!==b.get(key)?.level)) throw Error('Different task sets or levels');
}

function group(rounds) {
  const rows = rounds.flat(), byId = new Map();
  for (const row of rows) byId.set(row.taskId,(byId.get(row.taskId) ?? 0)+Number(row.status==='success'));
  const consistency = Array(rounds.length+1).fill(0);
  for (const k of byId.values()) consistency[k]++;
  const count = fn=>rows.filter(fn).length;
  return {
    n:rows.length, won:wins(rows), ratePct:pct(wins(rows),rows.length), byRound:rounds.map(wins), consistency,
    judged:count(judged), blocked:count(r=>r.blocked), notExecutable:count(r=>r.status==='notExecutable'),
    missing:count(r=>r.status==='missing'), unjudged:count(r=>!judged(r) && !['missing','notExecutable'].includes(r.status)),
    provider:count(r=>r.stop==='provider'), timeout:count(r=>r.stop==='timeout'), runner:count(r=>r.stop==='runner'),
    otherStops:count(r=>r.stop==='other'),
    metrics:Object.fromEntries(LIVE_METRICS.map(k=>[k,stats(rows.map(r=>r.metrics?.[k]))])),
  };
}
export function describeRounds(rounds) {
  const first=index(rounds[0]);
  for(const round of rounds.slice(1)) sameTasks(first,index(round));
  return {all:group(rounds),...Object.fromEntries(LEVELS.map(level=>[level,group(rounds.map(rows=>rows.filter(r=>r.level===level)))]))};
}

/** Resample whole tasks, retaining all the valid paired observations of each sampled task.
 * Ratio of wins to eligible pairs: a task with two usable rounds contributes twice, not three times. */
function interval(clusters) {
  if (!clusters.length) return null;
  const rng = seededRandom(94), samples = [];
  for (let draw=0;draw<10000;draw++) {
    let delta=0,n=0;
    for(let i=0;i<clusters.length;i++) {
      const task=clusters[Math.floor(rng()*clusters.length)];
      delta+=task.delta;
      n+=task.n;
    }
    samples.push(pct(delta,n));
  }
  samples.sort((a,b)=>a-b);
  return [samples[249],samples[9749]];
}

/** Descriptive costs use only pairs with both readings. The median of the
 * per-attempt differences is not, in general, the difference of the medians. */
function pairedMetrics(pairs) {
  // Elapsed times have tenths of a second precision; an even sample may use half a tick.
  const median=values=>{
    const value=stats(values).median;
    return value===null ? null : Math.round(value*100)/100;
  };
  return Object.fromEntries(LIVE_METRICS.map(key=>{
    const rows=pairs.map(([a,b])=>[a.metrics?.[key],b.metrics?.[key]])
      .filter(values=>values.every(Number.isFinite));
    const deltas=rows.map(([a,b])=>b-a);
    return [key,{n:rows.length,baseMedian:median(rows.map(r=>r[0])),candidateMedian:median(rows.map(r=>r[1])),
      medianDelta:median(deltas),lower:deltas.filter(v=>v<0).length,equal:deltas.filter(v=>v===0).length,
      higher:deltas.filter(v=>v>0).length}];
  }));
}

export function compareRounds(base,candidate,holdout) {
  if (!base.length || base.length!==candidate.length) throw Error('Need the same number of rounds in both arms');
  const report={base:describeRounds(base),candidate:describeRounds(candidate)};
  const fixed=index(base[0]), clusters=new Map();
  const observations=[],pairs=[];
  let both=0,onlyBase=0,onlyCandidate=0;
  for (const [i,rows] of base.entries()) {
    const other = index(candidate[i]);
    sameTasks(fixed,other);
    for (const row of rows) {
      const comparison=other.get(row.taskId);
      if (!recorded(row) || !recorded(comparison)) continue;
      observations.push([row,comparison]);
      if (!judged(row) || !judged(comparison)) continue;
      const a=row.status==='success', b=comparison.status==='success';
      pairs.push([row,comparison]);
      if (a && b) both++;
      else if (a) onlyBase++;
      else if (b) onlyCandidate++;
      const task = clusters.get(row.taskId) ?? {n:0,delta:0};
      task.n++; task.delta+=Number(b)-Number(a); clusters.set(row.taskId,task);
    }
  }
  const n=pairs.length;
  report.paired={n,tasks:clusters.size,excluded:report.base.all.n-n,
    base:both+onlyBase,candidate:both+onlyCandidate,onlyBase,onlyCandidate,both,
    differencePp:pct(onlyCandidate-onlyBase,n),ci95Pp:interval([...clusters.values()])};
  report.pairedMetrics={
    recorded:pairedMetrics(observations),
    eligible:pairedMetrics(pairs),
    bothSucceeded:pairedMetrics(pairs.filter(([a,b])=>a.status==='success' && b.status==='success')),
  };
  if (holdout) {
    if (holdout.some(r=>fixed.has(r.taskId))) throw Error('Overlapping holdout tasks');
    report.holdout=describeRounds([holdout]);
  }
  return report;
}

async function json(file) {
  try { return JSON.parse(await readFile(file,'utf8')); }
  catch(error) { if(error.code==='ENOENT') return null; throw error; }
}

/** Use totals across all rounds. One task can have multiple covered clicks. */
export function toolRates({ calls, failed, unmetButOk, byCategory, coveredWithControls, coveredNextUsesControl }) {
  return {
    failurePct: pct(failed + unmetButOk, calls),
    coveredPct: pct(byCategory.covered, calls),
    controlsOfferedPct: pct(coveredWithControls, byCategory.covered),
    recoveryPct: pct(coveredNextUsesControl, coveredWithControls),
  };
}

async function readArm(dirs) {
  const rounds=[], tools={tasks:0,tasksWithoutRecord:0,calls:0,failed:0,unmetButOk:0,
    coveredAttempts:0,coveredConsecutive:0,coveredWithControls:0,coveredNextUsesControl:0,
    coveredControlFailed:0,coveredControlCovered:0};
  let coveredMaxPerAttempt=0;
  const byCategory=Object.fromEntries(CATEGORIES.map(k=>[k,0]));
  for(const dir of dirs) {
    const plan=await json(join(dir,'run.json'));
    if (!Array.isArray(plan?.tasks)) throw Error('Invalid run directory');
    const rows=[];
    for(const {taskId,level} of plan.tasks) {
      if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) throw Error('Invalid id');
      const result = await json(join(dir,taskId,'result.json'));
      if (!result) { rows.push({taskId,level,status:'missing'}); continue; }
      if (result.taskId!==taskId || result.level!==level) throw Error('Result does not match its plan');
      const verdict = await json(join(dir,taskId,'judge.json'));
      const entry=liveEntry(result,verdict);
      rows.push({...entry,stop:stopKind(result.stopReason)});
    }
    rounds.push(rows);
    const summary=await summarizeArm(dir);
    for(const k of Object.keys(tools)) tools[k]+=summary[k];
    coveredMaxPerAttempt=Math.max(coveredMaxPerAttempt,summary.coveredMaxPerAttempt);
    for(const k of CATEGORIES) byCategory[k]+=summary.byCategory[k];
  }
  const totals = { ...tools, coveredMaxPerAttempt, byCategory };
  return { rounds, tools: { ...totals, ...toolRates(totals) } };
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const arm={type:'string',multiple:true,default:[]};
  const {values}=parseArgs({options:{base:arm,candidate:arm,holdout:{type:'string'}}});
  const base=await readArm(values.base), candidate=await readArm(values.candidate);
  const holdout=values.holdout ? await readArm([values.holdout]) : null;
  const report=compareRounds(base.rounds,candidate.rounds,holdout?.rounds[0]);
  report.base.tools=base.tools;
  report.candidate.tools=candidate.tools;
  if (holdout) report.holdout.tools=holdout.tools;
  console.log(JSON.stringify(report,null,2));
}
