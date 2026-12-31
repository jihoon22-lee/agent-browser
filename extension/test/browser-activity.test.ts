import { batchSteps, sessionActivity } from "../src/sidepanel/browser-activity";
import type { Data } from "../src/sidepanel/workbench-state";

const turn = (id:string, parts: Data[], sessionID="s") => ({info: {id,sessionID,role:"assistant"},parts});
const user = {info:{id:"u",role:"user",sessionID:"s"},parts:[]};
const part = (id:string, name:string, result:Data, state:Data={}) => ({
  id, type:"tool", tool:"browser_browser_"+name,
  state:{status:"completed",output:JSON.stringify({ok:true,tool:"browser_"+name,operationId:"op",...result}),...state}
});
const failure = {ok:false,executed:"unknown",error:{code:"EXECUTION_UNKNOWN",message:"do not store user data"}};
const mixed = {
  ...failure, verified:{total:4,completed:3}, data:{steps:[
    {step:1,tool:"browser_fill",ok:true,executed:"yes",verified:{value:"do not store user data",matches:true}},
    {step:2,tool:"browser_press",ok:true,executed:"yes",verified:{domChanged:true}},
    {step:3,tool:"browser_click",...failure},
  ]},
};

it("distinguishes a confirmed field, a delivered key, an uncertain click and a skipped step", () => {
  expect(batchSteps(mixed,4)).toEqual(["verified","reported","unknown","skipped"]);
  expect(batchSteps({ok:false,error:{code:"INVALID_PARAMS"}},2)).toEqual(["skipped","skipped"]);
  expect(batchSteps(null,2)).toEqual(["pending","pending"]);
  const activity = sessionActivity([turn("t",[part("p","batch",mixed)])],"s");
  expect(activity).toMatchObject({calls:1,failed:1,unknown:1,verified:1,
    issue:{label:"클릭",step:3,unknown:true,code:"EXECUTION_UNKNOWN",last:{label:"텍스트 입력",step:1}}});
  expect(JSON.stringify(activity)).not.toContain("do not store user data");
});

it("counts loaded browser calls once in this session and reports only measured time", () => {
  const wait = part("p","wait",{verified:{met:"element"}},{time:{start:100,end:325}});
  const run = turn("one",[
    part("p","wait",{}, {status:"running"}), wait,
    part("f","fill",{verified:{matches:false}},{time:{start:75,end:70}}),
    part("r","snapshot",{}, {time:{start:100,end:145}}),
    {type:"tool",tool:"bash",state:{status:"error"}},
    {type:"tool",tool:"execute",state:{status:"completed",time:{start:0,end:4200}, metadata:{toolCalls:[
      {tool:"agentbrowser.browser_click",status:"completed",input:{text:"never copy this"}},
      {tool:"other.read",status:"error"},
      {tool:"agentbrowser.browser_wait",status:"error"},
    ]}}},
  ]);
  const result = sessionActivity([run,turn("other",[wait],"different")],"s");
  expect(result).toMatchObject({calls:5,verified:1,measured:2,totalMs:270,waitMs:225,waits:2,measuredWaits:1,
    failed:2,rechecked:1,errors:{"검증 불일치":1,"도구 오류":1}, issue:{label:"조건 대기"}});
  expect(JSON.stringify(result)).not.toContain("never copy");
});

it("does not credit another operation, a later turn or a plain delivery with recovery", () => {
  const run = turn("r",[part("a","click",failure),part("b","snapshot",{operationId:"op2"}),part("c","click",{executed:"yes"})]);
  expect(sessionActivity([run],"s")).toMatchObject({rechecked:0,verified:0,issue:{unknown:true}});
  const next = sessionActivity([run,user,turn("s",[part("d","snapshot",{})])],"s");
  expect(next.issue).toBeUndefined();
  expect(next.rechecked).toBe(0);
  const retry = sessionActivity([run,turn("2",[part("e","click",{verified:{expectationMet:true}})])],"s");
  expect(retry.rechecked).toBe(1);
  expect(retry.issue?.unknown).toBe(true);
  const resolved = sessionActivity([turn("r",[part("a","fill",{verified:{matches:false}}),part("b","fill",{verified:{matches:true}})])],"s");
  expect(resolved.issue).toBeUndefined();
});

it("understands an error with structured output, incomplete successes and interrupted calls", () => {
  const failed = part("p","click",{ok:false,error:{code:"STALE_ELEMENT"}},{status:"error",error:"generic error"});
  const stopped = part("q","batch",{verified:{completed:1,total:2,stopped:"observe"},data:{steps:[{step:1,ok:true,tool:"browser_click"}]}});
  const interrupted = {id:"i",type:"tool",tool:"browser_click",state:{status:"interrupted"}};
  const result = sessionActivity([user,turn("r",[failed,stopped,interrupted])],"s");
  expect(result).toMatchObject({failed:3,unknown:1,errors:{STALE_ELEMENT:1,"일부 중단":1,"실행 불확실":1},issue:{unknown:true}});
});

it("does not claim a later verified action resolved an unknown write, or report missing v2 times as 0ms", async()=>{
  const {normalizeToolPart} = await import("../src/agents/opencode-v2/normalize");
  const missing = normalizeToolPart("s","r",{type:"tool",name:"browser_wait",id:"missing",time:{created:25},
    state:{status:"completed",input:{},content:[]}});
  const run = turn("r",[missing,part("a","click",failure),part("b","click",{verified:{expectationMet:true}})]);
  const activity = sessionActivity([run],"s");
  expect(activity.measuredWaits).toBe(0);
  expect(activity.issue?.unknown).toBe(true);
});

it("allows a manual review after the assistant fails, without counting a browser failure or losing evidence",()=>{
  const done = turn("d",[part("a","fill",{verified:{matches:true}})]);
  const stopped = {...turn("after",[]),info:{...turn("after",[]).info,turnIdle:{outcome:"failed"}}};
  const result = sessionActivity([user,done,stopped],"s");
  expect(result).toMatchObject({failed:0,verified:1,issue:{code:"응답 중단",last:{label:"텍스트 입력"}}});
  expect(sessionActivity([done,user,stopped],"s").issue).toBeUndefined();
  expect(sessionActivity([user,stopped],"s").issue).toBeUndefined();
  expect(sessionActivity([user,done,{...stopped,info:{...stopped.info,turnIdle:undefined,error:{name:"Timeout"}}}],"s").issue).toBeDefined();
});

it("leaves a known failure to the agent's own answer, but not an uncertain or broken-off one",()=>{
  const missing = part("m","click",{ok:false,error:{code:"ELEMENT_NOT_FOUND"}}), said = {id:"x",type:"text",text:"찾지 못했습니다."};
  expect(sessionActivity([user,turn("a",[missing,said])],"s").issue).toMatchObject({code:"ELEMENT_NOT_FOUND",answered:true});
  expect(sessionActivity([user,turn("a",[missing])],"s").issue?.answered).toBeUndefined();
  expect(sessionActivity([user,turn("a",[said,missing])],"s").issue?.answered).toBeUndefined();
  expect(sessionActivity([user,turn("a",[part("u","click",failure),said])],"s").issue?.answered).toBeUndefined();
  const stopped = turn("a",[missing,said]);
  expect(sessionActivity([user,{...stopped,info:{...stopped.info,error:{name:"Timeout"}}}],"s").issue?.answered).toBeUndefined();
  expect(sessionActivity([user,{...stopped,info:{...stopped.info,turnIdle:{outcome:"interrupted"}}}],"s").issue?.answered).toBeUndefined();
});

it("keeps an uncertain write visible if a later read fails and then recovers", () => {
  const first = turn("batch",[part("b","batch",mixed)]);
  const timeout = turn("check",[part("w","wait",{ok:false,error:{code:"TIMEOUT"}})]);
  const recovered = turn("check-again",[part("w2","wait",{verified:{met:"text"}})]);
  const shown = {label:"클릭",step:3,unknown:true,last:{label:"텍스트 입력",step:1}};
  expect(sessionActivity([user,first,timeout],"s")).toMatchObject({calls:2,failed:2,issue:shown});
  const result = sessionActivity([user,first,timeout,recovered],"s");
  expect(result).toMatchObject({calls:3,failed:2,unknown:1,verified:2,rechecked:1,issue:shown});
  expect(sessionActivity([first,timeout,recovered,user],"s").issue).toBeUndefined();
});

it("retains the manual reload warning when a second tool is interrupted", () => {
  const gesture = part("g","dialog",{verified:{inputRecoveryRequired:true}});
  const unknownRead = part("r","snapshot",{}, {status:"interrupted"});
  expect(sessionActivity([turn("t",[gesture,unknownRead])],"s")).toMatchObject({
    failed:2,unknown:2,issue:{manualReload:true,unknown:true,key:JSON.stringify(["t","g"])}
  });
});

it("treats an interrupted gesture as uncertain even when a dialog was answered",()=>{
  const run = turn("r",[part("d","dialog",{verified:{dialogAnswered:true,inputRecoveryRequired:true}})]);
  expect(sessionActivity([user,run],"s")).toMatchObject({failed:1,unknown:1,issue:{unknown:true,manualReload:true}});
  expect(batchSteps({data:{steps:[{ok:true,verified:{incomplete:true}}]}},1)).toEqual(["unknown"]);
});
