import { OpenCodeV2Adapter, parseV2Sse } from "../src/agents/opencode-v2/client";
import { extractToolFiles, extractToolText, normalizeMcpList, normalizeMessages, normalizePermission, normalizeProviderCatalog, normalizeSession, normalizeV2Event, parsePartialToolInput } from "../src/agents/opencode-v2/normalize";
import type { V2ModelInfo } from "../src/agents/opencode-v2/types";

const connection = {baseUrl:"http://127.0.0.1:4096",directory:"/fixture",apiVersion:"v2" as const};
const fixtureModel: V2ModelInfo = {
  id:"demo/small",modelID:"small",providerID:"demo",name:"Small",enabled:true,status:"active",
  limit:{context:8000,output:500},variants:[],cost:[],time:{released:0},
  capabilities:{input:["text"],output:["text"],tools:true},
};

it("never selects a disabled, unavailable or deprecated entry as the default model", () => {
  const hidden = {...fixtureModel,providerID:"disabled"};
  const deprecated = {...fixtureModel,modelID:"old",status:"deprecated" as const};
  const disabled = {...fixtureModel,modelID:"off",enabled:false};
  const catalog = (candidate: V2ModelInfo) => normalizeProviderCatalog(
    [{id:"disabled",name:"Hidden",activation:"disabled",package:"test"}],
    [fixtureModel,hidden,deprecated,disabled],candidate,
  );
  for (const candidate of [hidden,deprecated,disabled,{...fixtureModel,modelID:"missing"}]) {
    expect(catalog(candidate).default).toEqual({});
    expect(catalog(candidate).connected).toEqual(["demo"]);
  }
  expect(catalog(fixtureModel).default).toEqual({demo:"small"});
});

it("honors a zero limit and recovers the newest visible message behind a page of internal markers", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL) => {
    const params = new URL(String(url)).searchParams;
    return Response.json(params.has("cursor")
      ? {data:[{id:"reply",type:"assistant",content:[{type:"text",text:"완료"}]}, {id:"u",type:"user",text:"시작"}]}
      : {data:Array.from({length:20},(_,i) => ({id:"internal-"+i,type:"idle",time:{created:50-i},outcome:"succeeded"})),cursor:{next:"next-page"}});
  });
  const api = new OpenCodeV2Adapter(connection,fetcher);
  expect(await api.listMessages("s",{limit:0})).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  const messages = await api.listMessages("s",{limit:1});
  expect(messages).toHaveLength(1);
  expect(messages[0]!.info).toMatchObject({id:"reply",parentID:"u",turnIdle:{at:50}});
  expect(fetcher).toHaveBeenCalledTimes(2);
  const older = new URL(String(fetcher.mock.calls[1]![0])).searchParams;
  expect(older.get("cursor")).toEqual("next-page");
  expect(older.has("order")).toBe(false);
});

it("does not let an out-of-project search term become a directory listing", async () => {
  const fetcher = vi.fn(async () => Response.json({data:[]}));
  const api = new OpenCodeV2Adapter(connection,fetcher);
  for (const query of ["../other/name","C:\\other\\name","/outside/name","a/../../other/name"]) {
    expect(await api.findFiles(query)).toEqual([]);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

describe("v2 scoped requests and response formats", () => {
  it("does not send a request outside the configured origin and allowed API paths", async () => {
    const fetcher = vi.fn(async () => Response.json({}));
    const api = new OpenCodeV2Adapter(connection,fetcher);
    for (const path of ["api/session","//fixture.test","/api/x\\y","/api/x?query","/api/x#part","/session","/api/../v1"]) {
      await expect(api.request("GET",path)).rejects.toThrow();
    }
    expect(fetcher).not.toHaveBeenCalled();
    for (const baseUrl of ["file:///local","https://user@fixture.test","https://fixture.test/path","https://fixture.test?key=1","http://fixture.test#x"]) {
      expect(() => new OpenCodeV2Adapter({...connection,baseUrl},fetcher)).toThrow();
    }
  });

  it("distinguishes a malformed success, text errors, empty responses and failed capability reads", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("invalid"))
      .mockResolvedValueOnce(new Response("failed",{status:502}))
      .mockResolvedValueOnce(new Response(null,{status:204}))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({paths:{"/api/experimental/fs/write":{},"/api/experimental/automation":{}}}));
    const api = new OpenCodeV2Adapter({...connection,capabilities:{forms:true}},fetcher);
    await expect(api.request("GET","/api/session")).rejects.toThrow(/JSON/);
    await expect(api.request("GET","/api/session")).rejects.toMatchObject({status:502,details:"failed"});
    await expect(api.request("DELETE","/api/session/x")).resolves.toBeUndefined();
    expect(await api.detectPanelCapabilities()).toEqual({forms:true});
    const [a,b] = await Promise.all([api.detectPanelCapabilities(),api.detectPanelCapabilities()]);
    expect(a).toEqual({forms:true,automation:true,fsWrite:true});
    expect(b).toEqual(a);
    expect(await api.detectPanelCapabilities()).toEqual(a);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("preserves the current model when default lookup is unavailable and clears only explicit selections", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path === "/api/model/default") return new Response(null,{status:404});
      return Response.json({data:path === "/api/model" ? [fixtureModel] : []});
    });
    const api = new OpenCodeV2Adapter(connection,fetcher);
    const catalog = await api.getProviderCatalog();
    expect(catalog.connected).toEqual(["demo"]);
    expect(catalog.default).toEqual({});
    const model = {providerID:"demo",modelID:"small",variant:"short"};
    api.syncSessionSelection("s",{model,agent:"builder"});
    api.syncSessionSelection("s",{});
    await api.switchModel("s",model);
    await api.switchAgent("s","builder");
    expect(calls).toHaveLength(3);
    api.syncSessionSelection("s",{model:undefined});
    await api.switchModel("s",model);
    await api.switchAgent("s","builder");
    api.syncSessionSelection("s",{agent:""});
    await api.switchAgent("s","builder");
    expect(calls.slice(3)).toEqual(["/api/session/s/model","/api/session/s/agent"]);
  });

  it("falls back to a scoped directory lookup and filters ignored files, slash style and case", async () => {
    const urls: URL[] = [];
    const api = new OpenCodeV2Adapter(connection, async input => {
      const url = new URL(String(input));
      urls.push(url);
      return Response.json({data:url.pathname.endsWith("/find") ? [] : [
        {name:"Abc.txt",path:"src\\Abc.txt",type:"file"},
        {name:"abd",path:"src\\abd\\",type:"directory"},
        {name:"abc.tmp",path:"abc.tmp",type:"file",ignored:true},
        {name:"other",path:"src/other",type:"directory"},
      ]});
    });
    expect(await api.findFiles("src\\AB")).toEqual(["src/Abc.txt","src/abd/"]);
    expect(urls[1]!.searchParams.get("path")).toBe("src/");
    expect(await api.findFiles("ab",1)).toEqual(["src/Abc.txt"]);
    expect(urls[3]!.searchParams.has("path")).toBe(false);
    expect(urls.every(url => url.searchParams.get("location[directory]") === connection.directory)).toBe(true);
  });

  it("reads UTF-8 text and binary files beyond a single encoding chunk with explicit failures", async () => {
    const bytes = Uint8Array.from({length:65540},(_,n) => n%251);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(bytes))
      .mockResolvedValueOnce(new Response("한글",{headers:{"Content-Type":"application/test+xml; charset=utf-8"}}))
      .mockResolvedValueOnce(new Response("unknown",{status:404}));
    const api = new OpenCodeV2Adapter(connection,fetcher);
    const file = await api.readFileContent("입력 파일/a.bin");
    expect(file).toMatchObject({encoding:"base64",mimeType:"application/octet-stream"});
    expect(Buffer.from(file.content,"base64").equals(Buffer.from(bytes))).toBe(true);
    expect(await api.readFileContent("a.xml")).toEqual({content:"한글",mimeType:"application/test+xml"});
    await expect(api.readFileContent("missing.txt")).rejects.toMatchObject({status:404,details:"unknown"});
  });

  it("routes both typed form replies and cancellations to the encoded session and form", async () => {
    const calls: Array<{url:URL;method?:string;body?:unknown}> = [];
    const api = new OpenCodeV2Adapter(connection, async (url,init) => {
      calls.push({url:new URL(String(url)),method:init?.method,body:init?.body ? JSON.parse(String(init.body)) : undefined});
      return new Response(null,{status:204});
    });
    const form = {sessionID:"s/a",id:"q/1",fields:[
      {key:"pick",type:"multiselect"},{key:"answer",type:"boolean"},{key:"size",type:"integer"},
      {key:"ratio",type:"number"},{key:"title",type:"string"},{key:"extra",type:"string"},
    ]};
    await api.replyQuestion(form,[["a","b"],["예"],["5"],["0.25"],["키"]]);
    await api.replyQuestion(form);
    await api.replyForm("s/a","q/1",null,"취소");
    expect(calls[0]).toMatchObject({method:"POST",body:{answer:{pick:["a","b"],answer:true,size:5,ratio:0.25,title:"키",extra:""}}});
    expect(calls[0]!.url.pathname).toBe("/api/session/s%2Fa/form/q%2F1/reply");
    expect(calls[1]!.method).toBe("DELETE");
    expect(calls[1]!.url.search).toBe("");
    expect(calls[2]!.url.searchParams.get("message")).toBe("취소");
  });

  it("retains active and retry statuses and degrades optional metadata independently", async () => {
    const api = new OpenCodeV2Adapter(connection,async url => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/session/active") return Response.json({data:{s:{type:"running"},b:{type:"retry"},c:null}});
      if (path === "/api/vcs") return Response.json({branch:"feature"});
      throw new Error("optional endpoint unavailable");
    });
    expect(await api.getSessionStatuses()).toEqual({s:{type:"busy"},b:{type:"retry"},c:{type:"busy"}});
    expect(await api.getVcsInfo()).toEqual({branch:"feature",status:[]});
    expect(await api.getUsageLimits()).toBeNull();
    expect(await new OpenCodeV2Adapter(connection,async () => new Response(null,{status:403})).getVcsInfo()).toBeNull();
  });
});

describe("v2 streams", () => {
  const stream = (body: string) => new Response(body,{headers:{"content-type":"text/event-stream"}});
  it("ignores damaged records, supports multiline data and falls back to the SSE ID", async () => {
    const body = stream("data: invalid\r\n\r\n: keepalive\r\nid: e1\r\ndata: {\"type\":\"ready\",\r\ndata: \"data\":null}\r\n\r\ndata: []\n\n");
    const events = [];
    for await (const event of parseV2Sse(body.body!)) events.push(event);
    expect(events).toEqual([{id:"e1",type:"ready",data:{}}]);
    const streamError = parseV2Sse(stream("event: effect/http-api/stream/failure\n\n").body!);
    await expect(streamError.next()).rejects.toThrow(/오류/);
  });

  it("cancels a stalled stream on idle timeout and immediately on caller abort", async () => {
    const cancel = vi.fn();
    const pending = () => new ReadableStream<Uint8Array>({cancel});
    await expect(parseV2Sse(pending(),undefined,15).next()).rejects.toThrow(/지연/);
    const controller = new AbortController();
    const next = parseV2Sse(pending(),controller.signal).next();
    controller.abort();
    await expect(next).resolves.toMatchObject({done:true});
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it.each([401,403,404])("stops reconnecting on terminal HTTP %d responses for global events", async status => {
    const response = status === 401 ? Response.json({message:"not available"},{status}) : new Response(status===403 ? "disabled" : null,{status});
    const fetcher = vi.fn(async () => response);
    const api = new OpenCodeV2Adapter(connection,fetcher);
    const state = vi.fn();
    await expect(api.events(vi.fn(),state,new AbortController().signal)).rejects.toMatchObject({status});
    expect(state).toHaveBeenCalledWith(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not advance the replay cursor on an unhandled event, then surfaces an unsupported log endpoint", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("not an event stream"))
      .mockResolvedValueOnce(stream('data: {"type":"log.synced","data":{"seq":8}}\n\ndata: {"id":"evt","type":"item","durable":{"seq":9}}\n\n'))
      .mockResolvedValueOnce(new Response("disabled",{status:405}));
    const api = new OpenCodeV2Adapter(connection,fetcher,{retryDelayMs:1});
    const synced = vi.fn(), disconnected = vi.fn();
    await expect(api.followSessionLog("s",3,() => { throw Error("not applied"); },synced,
      new AbortController().signal,disconnected)).rejects.toMatchObject({status:405});
    expect(synced).toHaveBeenCalledWith(8);
    expect(fetcher.mock.calls.map(([url])=>new URL(url).searchParams.get("after"))).toEqual(["3","3","8"]);
    expect(disconnected).toHaveBeenCalledTimes(3);
  });

  it("emits a repeated event ID once per server epoch and recovers from a bad content type", async () => {
    const event = 'data: {"id":"x","type":"item","data":{"name":"one"}}\n\n';
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("missing stream"))
      .mockResolvedValueOnce(stream(event+event+'data: {"id":"y","type":"server.connected"}\n\n'+event));
    const api = new OpenCodeV2Adapter(connection,fetcher,{retryDelayMs:1});
    const controller = new AbortController();
    const states: boolean[] = [], items: string[] = [];
    await api.events(event => {
      items.push(event.type);
      if (items.length === 3) controller.abort();
    }, state => states.push(state), controller.signal);
    expect(states).toEqual([false,true]);
    expect(items).toEqual(["item","server.connected","item"]);
  });
});

describe("v2 history and catalog conversion", () => {
  const time = {created:10,completed:20};
  it("keeps attachments and tool metadata for incomplete, running, failed and finished states", () => {
    const [user,answer] = normalizeMessages("s",[
      {id:"u",type:"user",time,text:"",agents:[{name:"helper"}],skills:[{id:"t",name:"tool"}],files:[
        {source:{type:"uri",uri:"file:///fixture/item"},mime:"text/plain",data:"",name:"item"},
        {source:{type:"inline"},mime:"",data:"AA=="},
      ]},
      {id:"a",type:"assistant",time,agent:"helper",model:{providerID:"demo",id:"small",variant:"one"},error:{type:"interrupted",message:"ended",status:408},content:[
        {type:"reasoning",text:"fixture",time},
        {type:"tool",name:"inspect",id:"t1",time,state:{status:"streaming",input:'{"ref":"s1f0e1",'}},
        {type:"tool",name:"inspect",id:"t2",time:{...time,ran:13},state:{status:"running",input:{},metadata:{title:"Checking"}}},
        {type:"tool",name:"inspect",id:"t3",time,state:{status:"completed",input:{},metadata:{title:"Read"},content:[
          {type:"text",text:"A"},{type:"file",mime:"image/png",data:"AA=="},{type:"text",text:"B"},
        ]}},
        {type:"tool",name:"inspect",id:"t4",time,state:{status:"error",input:{},error:{type:"invalid",message:"stopped"},content:[
          {type:"file",mime:"text/plain",uri:"file:///fixture/result"},
          {type:"file",mime:"text/plain",url:"file:///fixture/log"},{type:"file",mime:"text/plain"},
        ]}},
      ]},
    ]);
    expect(user!.parts).toMatchObject([{url:"file:///fixture/item"},{url:"data:application/octet-stream;base64,AA=="},{name:"helper"},{skillId:"t"}]);
    expect(answer!.info).toMatchObject({parentID:"u",variant:"one",error:{data:{statusCode:408}}});
    expect(answer!.parts).toMatchObject([
      {type:"reasoning",time:{start:10,end:20}},
      {state:{status:"pending",input:{ref:"s1f0e1"}}},
      {state:{status:"running",title:"Checking",time:{start:13}}},
      {state:{status:"completed",title:"Read",output:"A\nB",attachments:[{url:"data:image/png;base64,AA=="}]}},
      {state:{status:"error",error:"stopped",attachments:[{url:"file:///fixture/result"},{url:"file:///fixture/log"}]}},
    ]);
    expect(extractToolFiles(undefined)).toEqual([]);
    expect(extractToolText(undefined)).toBe("");
    expect(parsePartialToolInput("")).toEqual({});
    expect(parsePartialToolInput('{"query":"find","limit":4}')).toEqual({query:"find",limit:4});
    expect(parsePartialToolInput('{"text":"bad\\Q",')).toEqual({text:"bad\\Q"});
  });

  it("shows shell results, compaction failures and public synthetic messages in their original order", () => {
    const results = normalizeMessages("s",[
      {id:"s0",type:"shell",time,shellID:"sh",command:"demo",status:"running"},
      {id:"s1",type:"shell",time,shellID:"sh",command:"demo",status:"exited",output:{output:"ok",cursor:1,size:2,truncated:false}},
      {id:"s2",type:"shell",time,shellID:"sh",command:"demo",exit:1,status:"exited"},
      {id:"s3",type:"shell",time,shellID:"sh",command:"demo",status:"timeout"},
      {id:"c1",type:"compaction",time,reason:"manual"},
      {id:"c2",type:"compaction",time,error:{type:"invalid",message:"stopped"}},
      {id:"c3",type:"compaction",time,text:"summary"},
      {id:"internal",type:"synthetic",time,text:"fixture",metadata:{internal:true},description:"skip"},
      {id:"internal2",type:"synthetic",time,text:"fixture",description:"agent-browser-test"},
      {id:"visible",type:"synthetic",time,text:"fixture",description:"shown"},
    ]);
    const parts = results.map(item => item.parts[0]);
    expect(parts).toMatchObject([
      {state:{status:"running"}},{state:{status:"completed",output:"ok"}},
      {state:{status:"error",error:expect.stringContaining("1")}},{state:{status:"error",error:expect.stringContaining("timeout")}},
      {status:"running",auto:false},{status:"failed",error:"stopped"},{status:"completed"},{synthetic:true,text:"shown"},
    ]);
  });

  it("retains the declared attachment types, maps permission aliases and handles optional event data", () => {
    const variants = [{id:"x",settings:{effort:"high"}},{id:"y"},{id:""}];
    const catalog = normalizeProviderCatalog([{id:"demo",name:"",package:"fixture",activation:"auto"}],
      ["PDF","Audio","file","text"].map((type,i)=>({...fixtureModel,id:"model"+i,modelID:"",name:"",variants,time:{released:1e18},
        capabilities:{input:[type],output:["image"],tools:true,temperature:false}})));
    const models = Object.values(catalog.all[0]!.models);
    expect(models.map(m => m.capabilities?.attachment)).toEqual([true,true,true,false]);
    expect(models[0]).toMatchObject({id:"model0",name:"model0",release_date:"",variants:{x:{effort:"high"},y:{}}});
    expect(normalizePermission({action:"read",resources:["doc"],save:["doc"]})).toMatchObject({permission:"read",patterns:["doc"],always:["doc"]});
    expect(normalizePermission({permission:"read",patterns:["a"],always:[]})).toMatchObject({permission:"read",patterns:["a"],always:[]});
    expect(normalizePermission({})).toEqual({permission:"",patterns:[],always:[]});
    expect(normalizeSession({})).toEqual({title:"",directory:""});
    expect(normalizeMcpList([{name:"files",status:{status:"pending"},title:"Files"}])).toEqual({files:{status:"pending",title:"Files"}});
    expect(normalizeV2Event({id:"e",type:"done",data:JSON.parse("[]"),created:0,location:{directory:"/here"},durable:{aggregateID:"s",version:1,seq:5}}))
      .toMatchObject({properties:{},created:0,location:{directory:"/here"},durable:{seq:5}});
  });
});

it("keeps mixed file matches relative to the workspace and limits only usable entries", async () => {
  const fetcher = vi.fn(async () => Response.json({data:[
    null, {}, {path:20}, "../other", {path:"D:\\outside.txt"}, "/absolute", "src\\one.txt",
    {name:"two.txt"}, {path:"src/three.txt"}, {path:"src/four.txt"},
  ]}));
  const api = new OpenCodeV2Adapter(connection, fetcher);
  expect(await api.findFiles("src", 0)).toEqual([]);
  expect(await api.findFiles("src", -1)).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await api.findFiles("src", 3)).toEqual(["src/one.txt", "two.txt", "src/three.txt"]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("ignores malformed and out-of-project fallback file entries", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({data:null}))
    .mockResolvedValueOnce(Response.json({data:[
      null, {path:"src/missing"}, {name:"escape",path:"dir/../../outside"},
      {name:"entry",path:"src/entry",type:"directory"},
    ]}));
  const api = new OpenCodeV2Adapter(connection, fetcher);
  expect(await api.findFiles("e")).toEqual(["src/entry/"]);
});

it("probes capabilities lazily and sends a single request instruction before the prompt", async () => {
  const calls: {path:string; body?:unknown}[] = [];
  const api = new OpenCodeV2Adapter(connection, async (input, init) => {
    const path = new URL(String(input)).pathname;
    calls.push({path, body:init?.body ? JSON.parse(String(init.body)) : undefined});
    if (path === "/openapi.json") throw new Error("offline");
    return new Response(null,{status:204});
  });
  await api.sendPrompt("s", {messageID:"m", text:"continue", system:"scoped request", instructions:[{key:"unused",value:" "}]});
  expect(calls.map(call => call.path)).toEqual(["/openapi.json","/api/session/s/synthetic","/api/session/s/prompt"]);
  expect(calls[1]?.body).toMatchObject({text:"scoped request",description:"agent-browser-request",resume:false});
  expect(calls[2]?.body).toEqual({id:"m",text:"continue"});
});
