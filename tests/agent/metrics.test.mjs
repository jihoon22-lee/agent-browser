import test from 'node:test';
import assert from 'node:assert/strict';
import { collectModelMetrics, scoreGoalRun, renderModelHtml } from './metrics.mjs';
import { extractCalls, observedCodeMode } from './runner-lib.mjs';
import { fetchOfficialPricing } from './pricing.mjs';
const tool=(id,name,input,data)=>({type:'tool_use',part:{callID:id,tool:'browser_'+name,state:{status:'completed',input,time:{start:100,end:140},output:JSON.stringify({ok:true,tool:name,data})}}});
const step={type:'step_finish',part:{id:'step-1',tokens:{input:10,output:5,reasoning:2,cache:{read:20,write:3}}}};
test('model metrics deduplicate tool/step events and sum cache/reasoning once',()=>{
  const call=tool('c1','browser_snapshot',{private:'NEVER_EXPORT'},{});
  const r=collectModelMetrics([call,call,step,step],200);
  assert.equal(r.toolCalls,1);assert.equal(r.modelSteps,1);assert.equal(r.toolDurationMs,40);
  assert.deepEqual(r.tokens,{input:10,output:5,reasoning:2,cacheRead:20,cacheWrite:3,total:null});
  assert.equal(collectModelMetrics([{...step,part:{...step.part,tokens:{...step.part.tokens,total:35}}}],200).tokens.total,35);
  assert.equal(r.elapsedMs,200);assert(!JSON.stringify(r).includes('NEVER_EXPORT'));
});
test('missing usage, missing tool times and partial runs never become zero-cost successes',()=>{
  const call=tool('c1','browser_snapshot',{},{});delete call.part.state.time;
  const r=collectModelMetrics([call,{type:'step_finish',part:{id:'s'}}],null);
  assert.equal(r.tokens,null);assert.equal(r.toolDurationMs,null);assert.equal(r.elapsedMs,null);
  assert.equal(collectModelMetrics([],null).modelSteps,null);
});
const text='에이전트 브라우저 / 12,000원 / a | b, c';
const finalTabs={data:{tabs:[{tabId:1,url:'http://127.0.0.1:8790/search.html'},{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1'}]}};
const args={fixtureUrl:'http://127.0.0.1:8790',initialTabId:1,finalTabs,fixtureLog:{events:[{type:'search',body:{q:'query',category:'도서'}}]},query:'query',category:'도서',exitCode:0,preflight:{initialized:true,toolsListed:true,browserConnected:true}};
test('goal scoring accepts link-newTab and attached snapshots without imposing a tool recipe',()=>{
  const events=[tool('open','browser_click',{newTab:true},{snapshot:{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1',text}}),tool('return','browser_tabs',{action:'switch'},{tab:{tabId:1}}),tool('release','browser_tabs',{action:'release'},{released:true}),{type:'text',part:{text}}];
  assert.equal(scoreGoalRun({...args,events}).model.success,true);
  assert.equal(scoreGoalRun({...args,events,finalTabs:{data:{tabs:[finalTabs.data.tabs[0]]}}}).model.success,false);
  assert.equal(scoreGoalRun({...args,events:[{type:'text',part:{text}}]}).model.success,false);
});
test('goal scoring accepts a confirmed detail-tab close and wrapped MCP results',()=>{
  const opened=tool('open','browser_click',{newTab:true},{snapshot:{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1',text}});
  opened.part.state.output=JSON.stringify({content:[{type:'text',text:opened.part.state.output}]});
  const closed=tool('close','browser_tabs',{action:'close'},{tabId:2,currentTab:1});
  closed.part.state.output=JSON.stringify({...JSON.parse(closed.part.state.output),verified:{closed:true}});
  const events=[opened,closed,tool('release','browser_tabs',{action:'release'},{released:true}),{type:'text',part:{text}}];
  assert.equal(scoreGoalRun({...args,events,finalTabs:{data:{tabs:[finalTabs.data.tabs[0]]}}}).model.success,true);
  assert.equal(collectModelMetrics([opened],100).failedTools,0);
});
// Synthetic OpenCode v2 events, shaped after 2.4.5/2.5.1 `run --format json` output.
const v2Part=(partID,callID,toolName,state)=>({type:'tool_use',sessionID:'ses_synthetic',part:{partID,id:callID,type:'tool',tool:toolName,state:{time:{start:100,end:160},...state}}});
const out=(name,data,ok=true)=>JSON.stringify(ok?{ok,tool:name,delivered:true,executed:'no',data}:{ok,tool:name,error:{code:'TAB_NOT_FOUND'}});
const repair=name=>`<tool-repair>\n${name} is a Code Mode tool, so this ran inside execute as tools.browser.x(input). Call it there next time.\n</tool-repair>\n`;
test('native v2 tool events are keyed by part id, and repaired Code Mode calls still parse',()=>{
  const events=[
    v2Part('prt_1','call_0','browser_browser_tabs',{status:'completed',input:{action:'list'},output:out('browser_tabs',{tabs:[]})}),
    // A provider that reuses call ids must not collapse two different calls.
    v2Part('prt_2','call_0','browser_browser_snapshot',{status:'completed',input:{tabId:1},output:out('browser_snapshot',{tabId:1})}),
    v2Part('prt_2','call_0','browser_browser_snapshot',{status:'completed',input:{tabId:1},output:out('browser_snapshot',{tabId:1})}),
    v2Part('prt_3','call_1','browser_browser_snapshot',{status:'error',input:{tabId:99},error:repair('browser_browser_snapshot')+out('browser_snapshot',null,false)}),
    v2Part('prt_4','call_2','browser_browser_tabs',{status:'completed',input:{action:'list'},output:repair('browser_browser_tabs')+out('browser_tabs',{tabs:[]})}),
  ];
  const calls=extractCalls(events);
  assert.deepEqual(calls.map(c=>[c.name,c.source,c.success]),[['browser_tabs','native',true],['browser_snapshot','native',true],['browser_snapshot','repaired',false],['browser_tabs','repaired',true]]);
  assert.equal(calls[2].outcome.error.code,'TAB_NOT_FOUND');
  const m=collectModelMetrics(events,500);
  assert.equal(m.toolCalls,4);assert.equal(m.browserCalls,4);assert.equal(m.failedTools,1);assert.equal(m.explicitSnapshots,2);
  const refused=v2Part('prt_s','call_s','shell',{status:'error',input:{command:'id'},error:'No tool named "shell" is currently available.'});
  assert.deepEqual([collectModelMetrics([...events,refused],1).toolCalls,collectModelMetrics([...events,refused],1).browserCalls],[5,4]);assert.equal(m.codeModeCalls,0);assert.equal(m.toolDurationMs,240);
  assert.equal(observedCodeMode(events.slice(0,2)),'off');assert.equal(observedCodeMode(events),'mixed');
});
test('Code Mode calls are counted from execute metadata, with returned results matched in order',()=>{
  const code='const t=await tools.browser.browser_tabs({action:"list"});const s=await tools.browser.browser_snapshot({tabId:2});return {t,s};';
  const execute=v2Part('prt_x','call_9','execute',{status:'completed',input:{code},
    output:JSON.stringify({t:JSON.parse(out('browser_tabs',{tabs:[{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1'}]})),s:JSON.parse(out('browser_snapshot',{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1',text}))}),
    metadata:{metadata:{toolCalls:[{tool:'browser.browser_tabs',status:'completed',input:{action:'list'}},{tool:'browser.browser_snapshot',status:'completed',input:{tabId:2}},{tool:'browser.browser_click',status:'error',input:{ref:'e1'}},{tool:'browser.browser_wait',status:'interrupted',input:{}}],truncated:false}}});
  const calls=extractCalls([execute,execute]);
  assert.deepEqual(calls.map(c=>[c.name,c.status,c.success,c.source]),[['browser_tabs','completed',true,'codemode'],['browser_snapshot','completed',true,'codemode'],['browser_click','error',false,'codemode'],['browser_wait','interrupted',false,'codemode']]);
  assert.equal(calls[1].outcome.data.tabId,2);assert.equal(calls[2].outcome,null);
  const m=collectModelMetrics([execute],1000);
  assert.equal(m.toolCalls,4);assert.equal(m.browserCalls,4);assert.equal(m.failedTools,2);assert.equal(m.codeModeCalls,4);assert.equal(m.executeCalls,1);assert.equal(m.unreturnedResults,2);assert.equal(m.explicitSnapshots,1);assert.equal(m.toolDurationMs,60);
  assert.equal(observedCodeMode([execute]),'on');
  // A script that returns only a derived string still counts its calls, but supplies no result data.
  const opaque=structuredClone(execute);opaque.part.state.output='"done"';
  assert.deepEqual(extractCalls([opaque]).map(c=>c.outcome),[null,null,null,null]);
  assert.equal(collectModelMetrics([opaque],1).toolCalls,4);
  // A denied execute in native mode is not Code Mode and adds no browser call.
  const denied=v2Part('prt_d','call_d','execute',{status:'error',input:{code},error:'No tool named "execute" is currently available.'});
  assert.equal(observedCodeMode([denied]),'unknown');assert.equal(extractCalls([denied]).length,0);assert.equal(collectModelMetrics([denied],1).executeCalls,1);
});
test('goal scoring works from Code Mode results the script returned, and stays strict without them',()=>{
  const execute=(id,calls,output)=>v2Part(id,id,'execute',{status:'completed',input:{code:'synthetic'},output:JSON.stringify(output),metadata:{metadata:{toolCalls:calls.map(([tool,input])=>({tool:'browser.'+tool,status:'completed',input}))}}});
  const events=[
    execute('e1',[['browser_click',{newTab:true}]],[JSON.parse(out('browser_click',{snapshot:{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1',text}}))]),
    execute('e2',[['browser_tabs',{action:'switch'}],['browser_tabs',{action:'release'}]],[JSON.parse(out('browser_tabs',{tab:{tabId:1}})),JSON.parse(out('browser_tabs',{released:true}))]),
    {type:'text',part:{text}}];
  assert.equal(scoreGoalRun({...args,events}).model.success,true);
  const hidden=structuredClone(events);hidden[0].part.state.output='"opened"';
  const scored=scoreGoalRun({...args,events:hidden});
  assert.equal(scored.model.checks.tableRead,false);assert.equal(scored.tools.success,true);
});
test('the Bridge-started Code Mode server agentbrowser is counted and scored like browser',()=>{
  // Values, not errors: a refused call is `completed` with ok:false, and an attached snapshot arrives as page.
  const execute=(id,calls,output)=>v2Part(id,id,'execute',{status:'completed',input:{code:'synthetic'},output:JSON.stringify(output),metadata:{metadata:{toolCalls:calls.map(([tool,input])=>({tool:'agentbrowser.'+tool,status:'completed',input}))}}});
  const refused={ok:false,tool:'browser_click',executed:'no',error:{code:'ELEMENT_NOT_FOUND'}};
  const events=[
    execute('e1',[['browser_click',{newTab:true}],['browser_click',{find:'없음'}]],[{ok:true,tool:'browser_click',delivered:true,executed:'yes',data:{},page:{tabId:2,url:'http://127.0.0.1:8790/detail.html?id=1',text}},refused]),
    execute('e2',[['browser_tabs',{action:'switch'}],['browser_tabs',{action:'release'}]],[JSON.parse(out('browser_tabs',{tab:{tabId:1}})),JSON.parse(out('browser_tabs',{released:true}))]),
    {type:'text',part:{text}}];
  const calls=extractCalls(events);
  assert.deepEqual(calls.map(c=>[c.name,c.source,c.success]),[['browser_click','codemode',true],['browser_click','codemode',false],['browser_tabs','codemode',true],['browser_tabs','codemode',true]]);
  const m=collectModelMetrics(events,1);
  assert.equal(m.codeModeCalls,4);assert.equal(m.executeCalls,2);assert.equal(m.failedTools,1);
  assert.equal(observedCodeMode(events),'on');
  assert.equal(scoreGoalRun({...args,events}).model.success,true,'page counts as the page the call read');
  const native={type:'tool_use',part:{callID:'n1',tool:'agentbrowser_browser_snapshot',state:{status:'completed',input:{},output:out('browser_snapshot',{tabId:1})}}};
  assert.deepEqual(extractCalls([native]).map(c=>[c.name,c.source,c.success]),[['browser_snapshot','native',true]]);
});
test('HTML model report escapes labels and contains only metrics supplied to it',()=>{
  const html=renderModelHtml({model:'<script>x</script>',taskMode:'goal',runs:[{index:1,success:false,metrics:collectModelMetrics([],10)}]});
  assert(!html.includes('<script>'));assert(html.includes('미측정'));assert(html.includes('&lt;script&gt;'));
});
test('official pricing follows only same-origin documentation redirects',async()=>{
  const urls=[];
  const response=await fetchOfficialPricing(async(url)=>{urls.push(url);return urls.length===1?new Response(null,{status:302,headers:{location:'/v2/docs/console/models/'}}):new Response('official prices');});
  assert.equal(await response.text(),'official prices');assert.equal(urls.length,2);
  await assert.rejects(fetchOfficialPricing(async()=>new Response(null,{status:302,headers:{location:'https://example.test/prices'}})),/official/);
});
