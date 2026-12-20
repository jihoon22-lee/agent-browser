import {
  initialWorkbench, workbenchReducer,
  type Data, type WorkbenchState,
} from "../src/sidepanel/workbench-state";

function apply(state: WorkbenchState, type: string, properties: Data = {}, created = 20) {
  return workbenchReducer(state,{type:"event",event:{type,properties:{sessionID:"s",...properties},created}});
}
const tool = (state: WorkbenchState, name: string, input: Data = {}, created = 20) =>
  apply(state, "session.tool."+name, {assistantMessageID:"a",id:"t",...input}, created);
const part = (s: WorkbenchState) => s.messages.s?.[0]?.parts[0];

describe("tool events across global SSE and durable replay", () => {
  const input = {ref:"s1f0e1"};
  const content = [{type:"text",text:"done"},{type:"file",mime:"image/png",data:"AA=="}];
  it.each(["success","failed"])("keeps %s terminal when earlier events are replayed", outcome => {
    const called = tool(initialWorkbench,"called",{input},10);
    const done = tool(called,outcome,{content,metadata:{title:"Finished"},error:{message:"closed"}},40);
    for (const [name, data] of [
      ["input.delta",{delta:'{"ref":"stale"}'}],["input.ended",{text:"{}"}],
      ["called",{input:{ref:"other"}}],["progress",{metadata:{title:"Waiting"}}],
    ] as const) {
      const replay = tool(done,name,data,15);
      expect(part(replay)).toEqual(part(done));
      expect(part(replay)?.state.time).toEqual({start:10,end:40});
    }
  });

  it("keeps streamed input when the final fragment carries no text, merges progress and preserves the attachment", () => {
    let state = tool(initialWorkbench,"input.started",{name:"browser_click"},1);
    state = tool(state,"input.delta",{delta:'{"ref":'},2);
    state = tool(state,"input.delta",{delta:'"s1f0e1"}'},3);
    state = tool(state,"input.ended",{},4);
    expect(part(state)).toMatchObject({tool:"browser_click",state:{input,streaming:false}});
    state = tool(state,"called",{},5);
    state = tool(state,"progress",{metadata:{title:"Checking",attempt:1}},6);
    expect(part(state)?.state).toMatchObject({status:"running",input,progress:{attempt:1}});
    const done = tool(state,"success",{content,metadata:{title:"Done"}},7);
    expect(part(done)?.state).toMatchObject({status:"completed",output:"done",input,metadata:{title:"Done",attempt:1},
      title:"Done",attachments:[{url:"data:image/png;base64,AA=="}],time:{start:1,end:7}});
    expect(part(state)?.state.status).toBe("running");
    const failed = tool(state,"failed",{content,metadata:{severity:"warn"},error:{message:"stopped"}},8);
    expect(part(failed)?.state).toMatchObject({status:"error",error:"stopped",output:"done",input,
      metadata:{severity:"warn",attempt:1},time:{start:1,end:8},attachments:[{mime:"image/png"}]});
  });

  it("can start at any phase after reopening the panel", () => {
    const pending = tool(initialWorkbench,"input.ended",{text:JSON.stringify(input)});
    expect(part(pending)?.state).toMatchObject({input,streaming:false,status:"pending"});
    expect(part(tool(initialWorkbench,"input.delta",{delta:JSON.stringify(input)}))?.state)
      .toMatchObject({streaming:true,input});
    expect(part(tool(initialWorkbench,"called"))?.state).toMatchObject({status:"running",input:{}});
    expect(part(tool(initialWorkbench,"progress"))?.state).toMatchObject({status:"running",progress:{}});
    expect(part(tool(initialWorkbench,"success",{content}))?.state)
      .toMatchObject({status:"completed",output:"done",time:{start:20,end:20},attachments:[{mime:"image/png"}]});
    expect(part(tool(initialWorkbench,"failed"))?.state)
      .toMatchObject({status:"error",error:"도구 실행에 실패했습니다.",time:{start:20,end:20}});
    expect(tool(initialWorkbench,"unknown")).toBe(initialWorkbench);
    expect(tool(initialWorkbench,"success",{id:null})).toBe(initialWorkbench);
  });
});

describe("session state when the panel returns from the background", () => {
  it("keeps independent jobs, a waiting queue and aggregate progress tied to their source session", () => {
    let state = workbenchReducer(initialWorkbench,{type:"inbox",sessionID:"s",items:[
      {id:"u",item:{payload:{text:"original"},delivery:"queue"},time:{created:1}},
      {inboxID:"c",type:"compaction",created:2},{id:"hidden",type:"synthetic"},null,{},5,
    ]});
    expect(state.inbox.s).toMatchObject([{id:"u",type:"user",text:"original",delivery:"queue",created:1},
      {id:"c",text:"컨텍스트 압축",created:2}]);
    expect(apply(state,"session.inbox.enqueued",{item:{id:"x",type:"synthetic"}})).toBe(state);
    state = apply(state,"session.inbox.enqueued",{inboxID:"u",item:{text:"replacement"}});
    expect(state.inbox.s).toMatchObject([{id:"u",text:"replacement",delivery:"steer"},{id:"c"}]);
    state = apply(state,"session.inbox.delivery.changed",{item:{id:"u",delivery:"queue"}});
    expect(state.inbox.s![0]!.delivery).toBe("queue");
    state = apply(state,"session.inbox.delivery.changed",{inboxID:"u",delivery:"steer"});
    expect(state.inbox.s![0]!.delivery).toBe("steer");
    expect(apply(state,"session.inbox.delivery.changed")).toBe(state);
    expect(apply(state,"session.inbox.delivered")).toBe(state);
    state = apply(state,"session.inbox.cancelled",{id:"u"});
    state = apply(state,"session.inbox.delivered",{inboxID:"c"});
    expect(state.inbox.s).toEqual([]);
    state = apply(state,"session.inbox.enqueued",{id:"other",sessionID:"s2",time:{created:3}});
    expect(state.inbox.s2).toMatchObject([{id:"other",text:"",created:3}]);
    expect(state.inbox.s).toEqual([]);
  });

  it("keeps a job terminal on stale snapshots and follows a newer execution in the parent", () => {
    const first = {id:"j",sessionID:"child",status:"running",time:{started:12}};
    const done = {...first,status:"completed"};
    const load = (state: WorkbenchState, sessionID:string, jobs: Data[]) => workbenchReducer(state,{type:"jobs",sessionID,jobs});
    let state = load(initialWorkbench,"parent",[{},first]);
    state = load(state,"unrelated",[{...first,sessionID:"other"}]);
    state = apply(state,"experimental.job.updated",{job:done});
    state = load(state,"parent",[first]);
    state = apply(state,"experimental.job.updated",{info:{...first,time:{started:8}}});
    expect(state.jobs.parent).toEqual([done]);
    expect(state.jobs.child).toEqual([done]);
    expect(state.jobs.unrelated![0]!.status).toBe("running");
    const second = {...first,time:{started:15}};
    state = apply(state,"experimental.job.updated",{info:second});
    expect(state.jobs.child).toEqual([second]);
    expect(state.jobs.parent).toEqual([second]);
    expect(apply(state,"experimental.job.updated",{info:{id:4}})).toBe(state);
  });

  it("clears only a finished session's transient compaction and retains summaries and errors", () => {
    let state = apply(initialWorkbench,"session.compaction.delta",{text:"partial"});
    state = apply(state,"session.compaction.delta",{text:" result"});
    expect(state.compactions.s).toMatchObject({status:"running",text:"partial result"});
    state = apply(state,"session.compaction.started",{sessionID:"s2",reason:"manual"});
    state = apply(state,"session.compaction.ended",{sessionID:"s2",text:"summary"});
    state = apply(state,"session.compaction.failed",{sessionID:"s3",error:{message:"lost"}});
    state = apply(state,"session.compaction.failed",{sessionID:"s4"});
    const previous = state;
    state = workbenchReducer(state,{type:"statuses",statuses:{s:{type:"idle"},s2:{type:"idle"},s3:{type:"idle"}}});
    expect(previous.compactions.s?.status).toBe("running");
    expect(state.compactions.s).toBeUndefined();
    expect(state.compactions.s2).toMatchObject({status:"completed",text:"summary"});
    expect(state.compactions.s3).toMatchObject({status:"failed",error:"lost"});
    expect(state.compactions.s4?.error).toBeTruthy();
    const kept = state.compactions;
    state = workbenchReducer(state,{type:"statuses",statuses:{}});
    expect(state.compactions).toBe(kept);
  });

  it.each(["session.idle","session.execution.interrupted","session.execution.succeeded","session.status"])(
    "settles running compaction on %s", name => {
      const running = apply(initialWorkbench,"session.compaction.started");
      const ended = apply(running,name,{status:{type:"idle"}});
      expect(ended.statuses.s).toEqual({type:"idle"});
      expect(ended.compactions.s).toBeUndefined();
    });

  it("preserves retryable errors until a successful retry and limits error size on failure", () => {
    let state = apply(initialWorkbench,"session.execution.started");
    state = apply(state,"session.error",{error:{isRetryable:true,name:"retry"}});
    expect(state.statuses.s?.type).toBe("busy");
    expect(state.errors.s).toBe("retry");
    state = apply(state,"session.retry.scheduled",{attempt:2,at:100});
    expect(state.statuses.s).toMatchObject({type:"retry",message:"",attempt:2,next:100});
    state = apply(state,"session.error",{error:{data:{message:"transient",isRetryable:true}}});
    expect(state.statuses.s?.type).toBe("retry");
    state = apply(state,"session.status",{status:{type:"busy"}});
    expect(state.errors.s).toBeUndefined();
    state = apply(state,"session.compaction.started");
    state = apply(state,"session.execution.failed",{error:{type:"terminated"}});
    expect(state.statuses.s?.type).toBe("idle");
    expect(state.compactions.s).toBeUndefined();
    expect(state.errors.s).toBe("terminated");
    state = apply(state,"session.execution.failed",{error:{message:"x".repeat(1300)}});
    expect(state.errors.s).toHaveLength(1000);
    state = apply(state,"session.execution.failed");
    state = workbenchReducer(state,{type:"event",event:{type:"session.error"}});
    expect(state.errors.s).toBeTruthy();
    expect(state.errors.global).toBeTruthy();
    state = workbenchReducer(state,{type:"clear-error"});
    expect(state.errors.global).toBeUndefined();
    expect(state.errors.s).toBeTruthy();
    state = workbenchReducer(state,{type:"clear-error",sessionID:"s"});
    expect(state.errors).toEqual({});
    expect(workbenchReducer(state,{type:"reset"})).toBe(initialWorkbench);
  });

  it("uses the last user turn for late step and reasoning events without duplicating text", () => {
    let state = workbenchReducer(initialWorkbench,{type:"messages",sessionID:"s",messages:[
      {info:{id:"u",role:"user"},parts:[]},
    ]});
    const send = (name:string,props:Data = {},ts = 1) => {
      state = apply(state,"session."+name,{assistantMessageID:"a",...props},ts);
    };
    send("retry.scheduled");
    send("step.first-token",{},2);
    expect(state.statuses.s?.type).toBe("busy");
    send("step.started",{agent:"worker",model:{providerID:"demo",id:"local",variant:"x"},started:0});
    send("reasoning.started");
    send("reasoning.delta",{delta:"note"});
    send("reasoning.ended",{},3);
    send("text.started");
    send("text.delta",{delta:"hello"});
    send("text.ended",{},4);
    send("step.streamed",{},5);
    send("step.ended",{finish:"stop",tokens:{input:1},cost:0},6);
    const message = state.messages.s![1]!;
    expect(message.info).toMatchObject({agent:"worker",parentID:"u",modelID:"local",variant:"x",finish:"stop",
      time:{created:0,firstToken:2,streamed:5,completed:6}});
    expect(message.parts).toMatchObject([{type:"reasoning",text:"note",time:{start:1,end:3}},{type:"text",text:"hello"}]);
    send("step.failed",{error:{}},7);
    expect(state.messages.s![1]!.info).toMatchObject({finish:"error",tokens:{input:1},error:{name:"Error"}});
    send("step.failed",{finish:"aborted",error:{type:"Stopped",message:"closed"},tokens:{input:2},cost:1},8);
    expect(state.messages.s![1]!.info).toMatchObject({finish:"aborted",tokens:{input:2},cost:1,error:{name:"Stopped",data:{message:"closed"}}});
  });

  it("maps a skill and an out-of-order shell completion to one card each", () => {
    let state = apply(initialWorkbench,"session.skill.activated",{id:"skill-id"});
    state = apply(state,"session.skill.activated",{id:"skill-id",name:"Tool"});
    expect(state.messages.s).toHaveLength(1);
    expect(part(state)).toMatchObject({type:"skill",name:"skill-id",skillId:"skill-id"});
    state = apply(state,"session.shell.ended",{messageID:"m",status:"killed",output:{output:"partial"}});
    const shell = state.messages.s![1]!;
    expect(shell.info).toMatchObject({id:"m",v2Type:"shell",time:{completed:20}});
    expect(shell.parts[0]).toMatchObject({callID:"m",state:{status:"error",output:"partial",error:expect.stringContaining("killed")}});
    expect(apply(state,"session.shell.ended",{shell:[]})).toBe(state);
    state = apply(state,"session.shell.started",{shellID:"command",command:"run"});
    state = apply(state,"session.shell.ended",{shellID:"command",status:"exited"});
    expect(state.messages.s![2]!.parts[0]).toMatchObject({state:{status:"completed",title:"run"}});
  });
});
