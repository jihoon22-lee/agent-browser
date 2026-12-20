import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRounds, describeRounds, stopKind, toolRates } from './paired.mjs';

const row=(taskId,won,patch={})=>({taskId,level:taskId==='private-a'?'easy':'hard',status:won?'success':'failure',
  blocked:false,metrics:{tokens:won?15:35,modelSteps:won?1:3,bridgeCalls:2,elapsedSec:1},...patch});
const a=row('private-a',true), b=row('private-b',false);

test('paired measurements need no image verdict and do not imply task success',()=>{
  const raw=(item,steps,patch={})=>({...item,status:'unjudged',metrics:{modelSteps:steps},...patch});
  const base=[[raw(a,10),raw(b,6)],[raw(a,5),raw(b,3)]];
  const next=[[raw(b,9,{stop:'timeout'}),raw(a,8,{status:'error'})],
    [raw(a,1,{stop:'provider'}),raw(b,2,{status:'missing'})]];
  const report=compareRounds(base,next);
  assert.deepEqual(report.pairedMetrics.recorded.modelSteps,
    {n:2,baseMedian:8,candidateMedian:8.5,medianDelta:0.5,lower:1,equal:0,higher:1});
  assert.equal(report.paired.n,0);
  assert.equal(report.pairedMetrics.eligible.modelSteps.n,0);
  assert.equal(report.pairedMetrics.recorded.tokens.n,0);
  assert.equal(report.candidate.all.judged,0);
  for(const status of ['notExecutable','missing']){
    assert.equal(compareRounds([[{...a,status}]],[[a]]).pairedMetrics.recorded.tokens.n,0);
  }
  assert.equal(compareRounds([[{...a,stop:'runner'}]],[[a]]).pairedMetrics.recorded.tokens.n,0);
});

test('pairs by task and round; excludes provider interruptions, never timeouts or a blocked verdict',()=>{
  const base=[[a,b],[a,{...b,stop:'timeout',blocked:true}]];
  const next=[[{...b,status:'success'},{...a,status:'failure',stop:'provider'}],[a,b]];
  const result=compareRounds(base,next);
  assert.equal(result.paired.n,3);
  assert.equal(result.paired.base,1);
  assert.equal(result.paired.candidate,2);
  assert.equal(result.paired.onlyCandidate,1);
  assert.equal(result.paired.differencePp,33.33);
  assert.deepEqual(result.paired.ci95Pp,[0,50]);
  assert.equal(result.base.all.blocked,1);
  assert.equal(result.base.all.timeout,1);
  assert.equal(result.candidate.all.provider,1);
  assert.deepEqual(result.candidate.all.consistency,[0,2,0]);
  assert.equal(result.candidate.all.won,2);
  assert.equal(result.candidate.easy.won,1);
  assert.equal(result.candidate.all.metrics.tokens.median,25);
  assert.doesNotMatch(JSON.stringify(result),/private-/);
  assert.deepEqual(result,compareRounds(base,next));
});

test('missing results and site failures never disappear from the planned denominator',()=>{
  const data=describeRounds([[a,{...b,status:"notExecutable",metrics:null}],[{...a,status:"missing",metrics:null},{...b,status:"error"}]]);
  assert.equal(data.all.n,4);
  assert.equal(data.all.won,1);
  assert.equal(data.all.ratePct,25);
  assert.equal(data.all.missing,1);
  assert.equal(data.all.notExecutable,1);
  assert.equal(data.all.unjudged,1);
  assert.equal(data.all.metrics.tokens.n,2);
  assert.equal(data.medium.ratePct,null);
  assert.equal(compareRounds([[a]],[[{...a,stop:'provider'}]]).paired.ci95Pp,null);
});

test('round identity and disjoint holdout are required',()=>{
  assert.throws(()=>compareRounds([[a],[a]],[[a]]));
  assert.throws(()=>compareRounds([[a]],[[b]]));
  assert.throws(()=>compareRounds([[a]],[[{...a,level:'hard'}]]));
  assert.throws(()=>compareRounds([[a,a]],[[a,b]]));
  assert.throws(()=>compareRounds([[a]],[[a]],[a]));
  assert.equal(compareRounds([[a]],[[a]],[b]).holdout.all.n,1);
});

test('only documented stop categories can exclude a provider failure',()=>{
  assert.equal(stopKind('Run deadline exceeded'),'timeout');
  assert.equal(stopKind('Model/API request failed (HTTP 503); further runs stopped'),'provider');
  assert.equal(stopKind('Model quota/rate limit or billing error'),'provider');
  assert.equal(stopKind('The runner did not start the model run: network'),'runner');
  assert.equal(stopKind('OpenCode reported an error; further runs stopped'),'other');
  assert.equal(stopKind(null),null);
});

test('compares cost only on matching finite observations and separates shared successes',()=>{
  const sample=(id,status,elapsedSec,tokens,stop)=>({taskId:'private-'+id,level:'easy',status,stop,metrics:{elapsedSec,tokens}});
  const success=(id,seconds,tokens,stop)=>sample(id,'success',seconds,tokens,stop);
  const base=[success(1,4.1,200),success(2,7.3,190),success(3,25,190),success(4,80,700),
    success(5,110,500),success(6,90,0),success(7,40,null),success(8,18,60)];
  const next=[success(3,8,190),success(1,5.1,130),success(2,13.3,null),sample(4,'failure',60,500,'timeout'),
    success(5,11,180,'provider'),success(6,null,50),sample(7,'error',42,80),success(8,70,100,'runner')];
  const report=compareRounds([base],[next]);
  assert.equal(report.paired.n,5);
  assert.equal(report.paired.both,4);
  const {eligible,bothSucceeded}=report.pairedMetrics;
  assert.deepEqual(bothSucceeded.elapsedSec,{n:3,baseMedian:7.3,candidateMedian:8,medianDelta:1,lower:1,equal:0,higher:2});
  assert.deepEqual(bothSucceeded.tokens,{n:3,baseMedian:190,candidateMedian:130,medianDelta:0,lower:1,equal:1,higher:1});
  assert.deepEqual(eligible.elapsedSec,{n:4,baseMedian:16.15,candidateMedian:10.65,medianDelta:-8,lower:2,equal:0,higher:2});
  assert.deepEqual(eligible.modelSteps,{n:0,baseMedian:null,candidateMedian:null,medianDelta:null,lower:0,equal:0,higher:0});
  assert.deepEqual(compareRounds([base],[[...next].reverse()]).pairedMetrics,report.pairedMetrics);
  assert.doesNotMatch(JSON.stringify(report),/private-/);
});

test('occlusion per call, offers per occlusion and subsequent use per offer have separate denominators', () => {
  const arm = { calls: 300, failed: 25, unmetButOk: 2, byCategory: { covered: 7 },
    coveredAttempts: 2, coveredWithControls: 6, coveredNextUsesControl: 3 };
  assert.deepEqual(toolRates(arm), {
    failurePct: 9, coveredPct: 2.33, controlsOfferedPct: 85.71, recoveryPct: 50,
  });
  assert.deepEqual(toolRates({ ...arm, calls: 0, failed: 0, unmetButOk: 0, byCategory: { covered: 0 },
    coveredAttempts: 0, coveredWithControls: 0, coveredNextUsesControl: 0 }), {
    failurePct: null, coveredPct: null, controlsOfferedPct: null, recoveryPct: null,
  });
  const noOffers = toolRates({ ...arm, coveredWithControls: 0, coveredNextUsesControl: 0 });
  assert.equal(noOffers.controlsOfferedPct, 0);
  assert.equal(noOffers.recoveryPct, null);
});
