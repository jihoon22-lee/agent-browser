import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRounds, describeRounds, stopKind } from './paired.mjs';

const row=(taskId,won,patch={})=>({taskId,level:taskId==='private-a'?'easy':'hard',status:won?'success':'failure',
  blocked:false,metrics:{tokens:won?15:35,modelSteps:won?1:3,bridgeCalls:2,elapsedSec:1},...patch});
const a=row('private-a',true), b=row('private-b',false);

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
