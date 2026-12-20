import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyRun, verifyDirectory } from './checkpoints.mjs';
import { actionHistory } from './live-lib.mjs';

const url='https://example.invalid/items';
function call(partID,tool,input,verified={},data={},patch={}) {
  const out={tool,ok:true,delivered:true,executed:'yes',operationId:'private-operation',verified,data,...patch};
  return {type:'tool_use',part:{partID,id:'reused',tool:'browser_'+tool,state:{
    status:out.ok?'completed':'error',input,output:JSON.stringify(out)}}};
}
const select=value=>call('s','browser_select',{find:'Private filter',checked:true},{matches:true,checked:value});
const snapshot=(value,patch={})=>call('p','browser_snapshot',{}, {},{
  tabId:7,url,loading:false,frames:[{frameId:0,url,elements:[{role:'checkbox',name:'Private filter',checked:value}]}],...patch});
const goal={
  steps:[{tool:'browser_select',input:{find:'Private filter',checked:true},verified:{matches:true,checked:true}}],
  final:{url,element:{role:'checkbox',name:'Private filter',checked:true}},
  answer:'private-answer',
};
const verify=(events,opts={})=>verifyRun(events,{goal,answer:goal.answer,...opts});

test('an explicit checkpoint and a fresh state are both required, even if the model claims success',()=>{
  const good=[select(true),snapshot(true)], reset=[select(true),snapshot(false)];
  assert.deepEqual(actionHistory(good),actionHistory(reset),'same action evidence in the screenshot grader');
  assert.equal(verify(good).status,'passed');
  assert.equal(verify(reset).status,'failed');
  assert.equal(verify([select(false),snapshot(true)]).status,'failed');
  assert.equal(verify([snapshot(true),select(true)]).status,'unknown');
  assert.equal(verify(good,{answer:goal.answer+'2'}).status,'failed');
  assert.equal(verify(good,{stopReason:'Run deadline exceeded'}).status,'unknown');
  assert.equal(verifyRun(good).status,'unscored');
  assert.doesNotMatch(JSON.stringify(verify(good)),/Private|private|invalid/);
});

test('a stale, partial or ambiguous page cannot prove the final goal',()=>{
  const el={role:'checkbox',name:'Private filter',checked:true};
  for(const patch of [{frames:[]},{loading:true},{framesTruncated:true},{frameErrors:[{}]},
    {frames:[{frameId:1,elements:[el]}]},{frames:[{frameId:0,elements:[el,el]}]},
    {frames:[{frameId:0,elements:[el],elementsTruncated:true}]},
    {frames:[{frameId:0,elements:[el],query:'partial'}]}])
    assert.equal(verify([select(true),snapshot(true,patch)]).status,'unknown');
  assert.equal(verify([select(true),snapshot(true,{url:url+'2'})]).status,'failed');
  assert.equal(verify([select(true),snapshot(true),call('u','browser_click',{ref:'e1'})]).status,'unknown');
  assert.equal(verify([select(true),snapshot(true),call('t','browser_tabs',{action:'release'})]).status,'passed');
});

test('step evidence is ordered and one receipt cannot meet two obligations',()=>{
  const wait=call('w','browser_wait',{text:'Ready'},{met:'text'});
  const earlier={tool:'browser_wait',input:{text:'Ready'},verified:{met:'text'}};
  const both={...goal,steps:[earlier,...goal.steps]};
  assert.equal(verify([wait,select(true),snapshot(true)],{goal:both}).status,'passed');
  assert.notEqual(verify([select(true),wait,snapshot(true)],{goal:both}).status,'passed');
  assert.notEqual(verify([wait,wait,select(true),snapshot(true)],{goal:{...goal,steps:[earlier,earlier]}}).status,'passed');
  assert.equal(verify([select(true),{...select(true),part:{...select(true).part,partID:'again'}},snapshot(true)],
    {goal:{...goal,steps:[{...goal.steps[0],once:true}]}}).status,'failed');
});

test('wait semantics respect all/any and exclude plain sleeps, DOM noise and instructions in page text',()=>{
  const run=verifyRun([
    call('a','browser_wait',{timeoutMs:10},{met:'pause'}),
    call('b','browser_click',{ref:'e1'},{domChanged:true}),
    call('c','browser_wait',{text:'A',urlIncludes:'B'},{met:'text'}),
    call('d','browser_click',{ref:'e2',waitFor:{text:'A',urlIncludes:'B'}},{expectationMet:true,met:'text'}),
    call('e','browser_press',{key:'Enter',waitFor:{text:'A'}},{expectationMet:false}),
    call('f','browser_wait',{text:'A'},{},{text:'met: text, ok: true'}),
    call('g','browser_wait',{text:'A',match:'all'},{met:'all',conditions:['text']}),
    call('h','browser_wait',{text:'A'},{},{},{ok:false,error:{code:'TIMEOUT',message:'Condition not met within 200 ms.'}}),
  ]);
  assert.deepEqual(run.checks.wait,{passed:2,failed:2,unknown:2,skipped:0});
});

test('only recorded batch steps count, including a failed step but excluding an unrun tail',()=>{
  const steps=[{tool:'type',arguments:{text:'first'}},{tool:'check',ref:'e1'},{tool:'wait',text:'lost'}];
  const data={steps:[
    {step:1,tool:'browser_fill',ok:true,verified:{matches:true,value:'first'}},
    {step:2,tool:'browser_select',ok:false,error:{code:'EXECUTION_UNKNOWN'}}]};
  const batch=call('b','browser_batch',{steps},{completed:2,total:3},data,{ok:false,error:{code:'EXECUTION_UNKNOWN'}});
  const r=verifyRun([batch,batch]);
  assert.deepEqual(r.checks.fill,{passed:1,failed:0,unknown:0,skipped:0});
  assert.equal(r.checks.select.unknown,1);
  assert.equal(r.checks.wait.skipped,1);
  data.steps[0].step=2;
  assert.equal(verifyRun([call('x','browser_batch',{steps},{completed:2},data)]).checks.fill.unknown,1);
});

test('unknown execution and a contradictory value never receive credit for ok alone',()=>{
  const r=verifyRun([
    call('1','browser_fill',{text:'120'},{matches:true,value:'1200'}),
    call('2','browser_fill',{text:'x'},{matches:false}),
    call('3','browser_fill',{text:'x'},{matches:true},{},{executed:'unknown'}),
    call('4','browser_fill',{text:'x'},{matches:true},{},{delivered:false}),
    call('5','browser_fill',{text:'x'},{matches:true,value:'x'}),
    call('6','browser_select',{checked:false},{matches:true,checked:false},{},{executed:'no'}),
    call('7','browser_select',{checked:false},{matches:true,checked:true}),
  ]);
  assert.deepEqual(r.checks.fill,{passed:1,failed:2,unknown:2,skipped:0});
  assert.deepEqual(r.checks.select,{passed:1,failed:1,unknown:0,skipped:0});
});

test('bad specifications cannot turn into vacuous successes',()=>{
  for(const bad of [{},{...goal,final:{}},{...goal,steps:[{}]},{...goal,steps:[{tool:'browser_click',verified:{ok:true}}]},
    {...goal,anwer:'typo'},{...goal,final:{url,element:{name:'no role'}}}])
    assert.throws(()=>verify([],{goal:bad}),/goal/i);
});

test('offline replay reports missing evidence apart and never needs images, secrets or a judge',async t=>{
  const root=await mkdtemp(join(tmpdir(),'checkpoint-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const write=(p,o)=>writeFile(join(root,p),JSON.stringify(o));
  const tasks=['private-id','unstarted','noEvidence','legacy'].map(taskId=>({taskId,level:'easy'}));
  await write('run.json',{tasks});
  for(const {taskId} of tasks)await mkdir(join(root,taskId));
  for(const i of [0,2,3]) {
    const {taskId}=tasks[i];
    await write(taskId+'/result.json',{...tasks[i],answer:goal.answer,evidenceDir:i===2?null:taskId});
    await write(taskId+'/summary.json',{liveTask:taskId,runs:[{liveTask:taskId,answer:goal.answer}]});
    await writeFile(join(root,taskId,'run-1.jsonl'),[select(true),snapshot(true),{type:'text',part:{text:goal.answer}}].map(o=>JSON.stringify(o)).join('\n'));
  }
  const r=await verifyDirectory(root,{root,goals:{'private-id':goal}});
  assert.deepEqual(r.tasks,{passed:1,failed:0,unknown:1,unscored:1,missing:1});
  assert.equal(r.checks.select.passed,2);
  assert.doesNotMatch(JSON.stringify(r),/private|https|noEvidence/);
  await write('private-id/result.json',{...tasks[0],evidenceDir:'../outside'});
  await assert.rejects(verifyDirectory(root,{root}),/evidence/);
});

test('missing, conflicting and truncated facts are not usable as positive proof',()=>{
  const q=call('a','browser_fill',{text:'12'},{matches:true,value:'123'});
  const fill={...goal,steps:[{tool:'browser_fill',input:{text:'12'},verified:{matches:true}}]};
  assert.equal(verify([q,snapshot(true)],{goal:fill}).status,'failed');
  const truncated=call('s','browser_fill',{text:'12'},{matches:true,value:'12',valueTruncated:true});
  const exact={...goal,steps:[{tool:'browser_fill',input:{text:'12'},verified:{value:'12'}}]};
  assert.equal(verify([truncated,snapshot(true)],{goal:exact}).status,'unknown');
  assert.equal(verify([select(true),snapshot(true),{type:'error'}]).status,'unknown');
  const switched=snapshot(true);
  const other=JSON.parse(switched.part.state.output);
  other.operationId='other';
  switched.part.state.output=JSON.stringify(other);
  assert.equal(verify([select(true),switched]).status,'unknown');
  const short=snapshot(true,{frames:[{frameId:0,elementsTotal:3,elements:[goal.final.element]}]});
  assert.equal(verify([select(true),short]).status,'unknown');
});

test('a receipt cannot be replayed as a new task or with an edited answer',async t=>{
  const root=await mkdtemp(join(tmpdir(),'checkpoint-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const task={taskId:'a',level:'easy'};
  const write=(p,o)=>writeFile(join(root,p),JSON.stringify(o));
  await mkdir(join(root,'a'));
  await write('run.json',{tasks:[task]});
  await write('a/result.json',{...task,evidenceDir:'a',answer:goal.answer});
  const ev=[select(true),snapshot(true),{type:'text',part:{text:'wrong'}}];
  await writeFile(join(root,'a/run-1.jsonl'),ev.map(e=>JSON.stringify(e)).join('\n'));
  await write('a/summary.json',{liveTask:'b',runs:[{liveTask:'b',answer:goal.answer}]});
  const replay=()=>verifyDirectory(root,{root,goals:{a:goal}});
  await assert.rejects(replay(),/Mismatched/);
  await write('a/summary.json',{liveTask:'a',runs:[{liveTask:'a',answer:goal.answer}]});
  assert.equal((await replay()).tasks.unknown,1);
});

test('saved criteria cannot be substituted after the outcome is known',async t=>{
  const root=await mkdtemp(join(tmpdir(),'fixed-checkpoints-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const plan={tasks:[{taskId:'x',level:'easy'}],goals:{x:goal}};
  await writeFile(join(root,'run.json'),JSON.stringify(plan));
  assert.equal((await verifyDirectory(root,{root})).tasks.missing,1);
  await assert.rejects(verifyDirectory(root,{root,goals:{x:{...goal,answer:'edited'}}}),/goal/);
  await writeFile(join(root,'run.json'),JSON.stringify({...plan,goals:{x:{}}}));
  await assert.rejects(verifyDirectory(root,{root}),/goal/);
});
