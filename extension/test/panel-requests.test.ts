import {panelRequests} from '../src/background/panel-requests';
import {OpenCodeApiError} from '../src/agents/errors';
import {StubAgentClient} from './helpers/stub-agent-client';
const api=vi.hoisted(()=>({get:vi.fn(),post:vi.fn()}));
vi.mock('../src/agents/factory',async original=>{
  const actual=await original<typeof import('../src/agents/factory')>();
  return {
    ...actual,
    createAgentClient:(connection:any,fetcher?:any,options?:any)=>{
      if(connection.harness==='pi'||connection.harness==='omp'||connection.apiVersion==='v2') return actual.createAgentClient(connection,fetcher,options);
      return new StubAgentClient({directory:connection.directory,baseUrl:connection.baseUrl,get:api.get,post:api.post});
    },
  };
});
const lease=(id:string)=>({requestId:id,messageId:'msg-'+id,sessionId:'session-'+id,profileId:'native',directory:'/fixture'});
let storage:Record<string,any>,call:ReturnType<typeof vi.fn<(method:string,params:Record<string,unknown>)=>Promise<any>>>;
beforeEach(()=>{
  storage={};api.get.mockReset().mockResolvedValue([]);api.post.mockReset().mockResolvedValue({});
  call=vi.fn(async(method:string,_params:Record<string,unknown>)=>method==='runtime.status'?{state:'ready',baseUrl:'http://127.0.0.1:4444'}:{});
  vi.stubGlobal('chrome',{storage:{local:{get:async()=>({clientId:'browser',...structuredClone(storage)}),set:async(v:any)=>Object.assign(storage,v),remove:async(k:string)=>{delete storage[k]}}}});
});
afterEach(()=>vi.unstubAllGlobals());
it('can stop a reservation after Chrome session storage is cleared on restart',async()=>{
  const durable:Record<string,any>={clientId:'browser'};let transient:Record<string,any>={};
  (chrome.storage as any).local={get:async()=>structuredClone(durable),set:async(v:any)=>Object.assign(durable,v),remove:async(k:string)=>{delete durable[k];}};
  (chrome.storage as any).session={get:async()=>structuredClone(transient),set:async(v:any)=>Object.assign(transient,v),remove:async(k:string)=>{delete transient[k];}};
  await panelRequests(call).prepare(lease('one'),null);transient={};
  await panelRequests(call).cancel(lease('one'));
  expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
});
it('releases a deleted session after closing its gate even when abort returns 404',async()=>{
  storage.panelBrowserRequest=lease('one');api.post.mockRejectedValueOnce(new OpenCodeApiError(404,'deleted'));
  await expect(panelRequests(call).cancel(lease('one'))).resolves.toEqual({handled:true,abortSent:true});
  expect(storage.panelBrowserRequest).toBeUndefined();
});
it.each([404,500])('handles a disappeared owning session without clearing uncertain HTTP %i failures',async status=>{
  storage.panelBrowserRequest=lease('one');
  api.get.mockImplementation(async(path:string)=>{if(path==='/session/status')return {};throw new OpenCodeApiError(status,'fixture');});
  const preparing=panelRequests(call).prepare(lease('two'),null);
  if(status===404){await preparing;expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser'});expect(storage.panelBrowserRequest).toEqual(lease('two'));}
  else {await expect(preparing).rejects.toThrow();expect(storage.panelBrowserRequest).toEqual(lease('one'));expect(call.mock.calls.some(([method])=>method==='request.end')).toBe(false);}
});
it('ignores a delayed cancellation for an older request in the same session',async()=>{
  storage.panelBrowserRequest=lease('one');
  await panelRequests(call).cancel({...lease('one'),requestId:'older'});
  expect(call).not.toHaveBeenCalled();expect(api.post).not.toHaveBeenCalled();
});
it('closes the browser gate even when runtime discovery fails during cancellation',async()=>{
  storage.panelBrowserRequest=lease('one');
  call.mockImplementation(async method=>{if(method==='runtime.status')throw Error('offline');return {};});
  await expect(panelRequests(call).cancel(lease('one'))).resolves.toEqual({handled:true,abortSent:false});
  expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
  expect(storage.panelBrowserRequest).toBeUndefined();
});
it('pins submission target and serializes concurrent session requests',async()=>{
  const manager=panelRequests(call);
  const results=await Promise.allSettled([manager.prepare(lease('one'),{tabId:11,windowId:1}),manager.prepare(lease('two'),{tabId:22,windowId:2})]);
  expect(results.map(r=>r.status)).toEqual(['fulfilled','rejected']);
  expect(call.mock.calls.filter(c=>c[0]==='request.begin')).toEqual([['request.begin',{requestId:'one',clientId:'browser',tabId:11,profileId:'native',sessionId:'session-one',directory:'/fixture'}]]);
  expect(storage.panelBrowserRequest.requestId).toBe('one');
});
it('after a worker restart, releases only a completed matching response and captures the new tab',async()=>{
  await panelRequests(call).prepare(lease('one'),{tabId:11,windowId:1});
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  await panelRequests(call).prepare(lease('two'),{tabId:22,windowId:2});
  expect(call.mock.calls.filter(c=>c[0].startsWith('request.'))).toEqual([
    ['request.begin',{requestId:'one',clientId:'browser',tabId:11,profileId:'native',sessionId:'session-one',directory:'/fixture'}],
    ['request.end',{requestId:'one',clientId:'browser'}],
    ['request.begin',{requestId:'two',clientId:'browser',tabId:22,profileId:'native',sessionId:'session-two',directory:'/fixture'}],
  ]);
});
it.each(['busy','retry'])('does not end a %s session even if an earlier assistant step completed',async type=>{
  storage.panelBrowserRequest=lease('one');
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{'session-one':{type}}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1}}}]);
  await expect(panelRequests(call).prepare(lease('two'),null)).rejects.toThrow();
  expect(call.mock.calls.some(c=>c[0]==='request.end')).toBe(false);
});
it('ends at once a request whose reply has no completion time once the session is idle',async()=>{
  storage.panelBrowserRequest={...lease('one'),createdAt:Date.now()};
  const unstamped=[{info:{id:'msg-one',role:'user',sessionID:'session-one',time:{created:1}}},{info:{id:'a1',role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{created:2}}}];
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:path.endsWith('/message')?unstamped:[]);
  // Well inside the 30 s orphan grace: the idle state decides, not the clock.
  await expect(panelRequests(call).finish(lease('one'))).resolves.toBe(true);
  expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser'});
});
it('keeps a just-begun request whose session is idle before any reply',async()=>{
  storage.panelBrowserRequest={...lease('one'),createdAt:Date.now()};
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:path.endsWith('/message')?[{info:{id:'msg-one',role:'user',sessionID:'session-one',time:{created:1}}}]:[]);
  await expect(panelRequests(call).finish(lease('one'))).resolves.toBe(false);
  expect(call.mock.calls.some(c=>c[0]==='request.end')).toBe(false);
});
it('keeps an idle session with a reply that waits on a question or permission',async()=>{
  storage.panelBrowserRequest={...lease('one'),createdAt:Date.now()};
  const unstamped=[{info:{id:'msg-one',role:'user',sessionID:'session-one',time:{created:1}}},{info:{id:'a1',role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{created:2}}}];
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:path.endsWith('/message')?unstamped:path==='/permission'?[{id:'p',sessionID:'session-one'}]:[]);
  await expect(panelRequests(call).finish(lease('one'))).resolves.toBe(false);
  expect(call.mock.calls.some(c=>c[0]==='request.end')).toBe(false);
});
it('keeps an idle session with a reply when its pending lists cannot be read',async()=>{
  storage.panelBrowserRequest={...lease('one'),createdAt:Date.now()};
  const unstamped=[{info:{id:'msg-one',role:'user',sessionID:'session-one',time:{created:1}}},{info:{id:'a1',role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{created:2}}}];
  api.get.mockImplementation(async(path:string)=>{if(path==='/question')throw new OpenCodeApiError(500,'down');return path==='/session/status'?{}:path.endsWith('/message')?unstamped:[];});
  await expect(panelRequests(call).finish(lease('one'))).resolves.toBe(false);
  expect(call.mock.calls.some(c=>c[0]==='request.end')).toBe(false);
});
it('reads the session state after its messages, so a run that starts between the reads is not taken for finished',async()=>{
  storage.panelBrowserRequest={...lease('one'),createdAt:Date.now()};
  const order:string[]=[];
  api.get.mockImplementation(async(path:string)=>{order.push(path);await new Promise(resolve=>setTimeout(resolve,path.endsWith('/message')?5:0));if(path.endsWith('/message'))order.push('messages read');return path==='/session/status'?{}:[];});
  await panelRequests(call).finish(lease('one'));
  expect(order.indexOf('/session/status')).toBeGreaterThan(order.indexOf('messages read'));
});
it('ends a finished request once when the panel asks again after a lost reply',async()=>{
  storage.panelBrowserRequest=lease('one');
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  const manager=panelRequests(call);
  const results=await Promise.all([manager.finish(lease('one')),manager.finish(lease('one'))]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await manager.finish(lease('one'))).toBe(false);
  expect(call.mock.calls.filter(c=>c[0]==='request.end')).toHaveLength(1);
});
it('does not cancel another selected session and closes the owner gate before aborting',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  await manager.cancel(lease('two'));expect(api.post).not.toHaveBeenCalled();
  await manager.cancel(lease('one'));expect(api.post).toHaveBeenCalledWith('/session/session-one/abort');
  expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
  expect(storage.panelBrowserRequest).toBeUndefined();
  expect(call.mock.invocationCallOrder.at(-1)).toBeLessThan(api.post.mock.invocationCallOrder[0]!);
});
it('discards only an unsent request with the exact token without aborting a session',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  await manager.discard('other');expect(storage.panelBrowserRequest).toBeDefined();
  await manager.discard('one');expect(storage.panelBrowserRequest).toBeUndefined();
  expect(api.post).not.toHaveBeenCalled();
});
it('keeps no ambiguous active default and never substitutes another tab',async()=>{
  await panelRequests(call).prepare(lease('one'),null);
  expect(call).toHaveBeenCalledWith('request.begin',{requestId:'one',clientId:'browser',tabId:null,profileId:'native',sessionId:'session-one',directory:'/fixture'});
});
it('keeps the lease when begin acknowledgement is lost, so Stop can recover it',async()=>{
  call.mockRejectedValueOnce(new Error('connection lost'));
  await expect(panelRequests(call).prepare(lease('one'),null)).rejects.toThrow();
  expect(storage.panelBrowserRequest).toEqual(lease('one'));
});
it('finishes only after an authoritative completed response in the owning session',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  expect(await manager.finish(lease('two'))).toBe(false);
  expect(await manager.finish(lease('one'))).toBe(false);
  api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  expect(await manager.finish(lease('one'))).toBe(true);
  expect(storage.panelBrowserRequest).toBeUndefined();
});

it.each(['deleted','stopped','error'])('F1 clears an unavailable %s lease without starting its runtime',async state=>{
  storage.panelBrowserRequest={...lease('one'),profileId:'old'};
  call.mockImplementation(async method=>{if(method==='runtime.status'){if(state==='deleted')throw Object.assign(Error('Unknown runtime profile'),{code:'INVALID_PARAMS'});return {state};}return {};});
  await panelRequests(call).prepare(lease('two'),null);
  expect(storage.panelBrowserRequest).toEqual(lease('two'));
  expect(call.mock.calls.some(([m])=>m==='runtime.ensure')).toBe(false);
});
it('F16 reconciles completed work without a panel and retains an incomplete request',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  expect(await manager.reconcile()).toBe(false);
  api.get.mockImplementation(async path=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  expect(await manager.reconcile()).toBe(true);
  expect(storage.panelBrowserRequest).toBeUndefined();
});
it('runs one more pass when asked while a pass runs, so a panel closing mid-pass is not dropped',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  const done=[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}];
  let finished=false,release:((value:any)=>void)|undefined,started!:()=>void;
  const reading=new Promise<void>(resolve=>{started=resolve;});
  api.get.mockImplementation(async(path:string)=>{
    if(path==='/session/status'){
      if(!release){started();return new Promise(resolve=>{release=resolve;});}
      return finished?{}:{'session-one':{type:'busy'}};
    }
    return finished?done:[];
  });
  const first=manager.reconcile();
  await reading;
  // The run ends and the panel closes while this pass waits on a status it will read as busy.
  finished=true;
  expect(await manager.reconcile()).toBe(false);
  release!({'session-one':{type:'busy'}});
  expect(await first).toBe(true);
  expect(storage.panelBrowserRequest).toBeUndefined();
  expect(call.mock.calls.filter(([m])=>m==='request.end')).toEqual([['request.end',{requestId:'one',clientId:'browser'}]]);
  // Without a call in between, a pass runs once: one message and one status read for the open request.
  storage.panelBrowserRequest=lease('two');
  const reads=api.get.mock.calls.length;
  expect(await manager.reconcile()).toBe(false);
  expect(api.get.mock.calls.length-reads).toBe(2);
  expect(storage.panelBrowserRequest).toEqual(lease('two'));
});
it('F1 removes only the deleted profile lease',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  await manager.removeProfile('other');expect(storage.panelBrowserRequest).toBeDefined();
  await manager.removeProfile('native');expect(storage.panelBrowserRequest).toBeUndefined();
});
it.each(['TIMEOUT','BROWSER_DISCONNECTED','INTERNAL'])('review R4 retains leases after transient discovery %s',async code=>{
  storage.panelBrowserRequest=lease('one');
  call.mockImplementation(async method=>{if(method==='runtime.status')throw Object.assign(Error('temporary'),{code});return {};});
  await expect(panelRequests(call).reconcile()).rejects.toThrow('temporary');
  expect(storage.panelBrowserRequest).toEqual(lease('one'));
  expect(call.mock.calls.some(([m])=>m==='request.end')).toBe(false);
});
it('review R4 preserves a starting runtime lease without launching it',async()=>{
  storage.panelBrowserRequest=lease('one');call.mockResolvedValue({state:'starting'});
  await expect(panelRequests(call).prepare(lease('two'),null)).rejects.toThrow();
  expect(storage.panelBrowserRequest).toEqual(lease('one'));
  expect(call.mock.calls.some(([m])=>m==='runtime.ensure'||m==='request.end')).toBe(false);
});
it('review R7 distinguishes a confirmed abort from unavailable connection discovery',async()=>{
  storage.panelBrowserRequest=lease('one');
  await expect(panelRequests(call).cancel(lease('one'))).resolves.toEqual({handled:true,abortSent:true});
  expect(api.post).toHaveBeenCalledOnce();
  storage.panelBrowserRequest=lease('two');call.mockImplementation(async method=>method==='runtime.status'?{state:'stopped'}:{});
  await expect(panelRequests(call).cancel(lease('two'))).resolves.toEqual({handled:true,abortSent:false});
  expect(api.post).toHaveBeenCalledOnce();
});
it.each(['reconcile','finish'] as const)('review R10 Stop bypasses a stalled %s probe and its stale result preserves a new lease',async method=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  let release!:(value:any)=>void,started!:()=>void;
  const probing=new Promise<void>(resolve=>{started=resolve;});
  call.mockImplementationOnce(async()=>{started();return new Promise(resolve=>{release=resolve;});});
  const poll=method==='reconcile'?manager.reconcile():manager.finish(lease('one'));
  await probing;
  const cancel=manager.cancel(lease('one'));
  try{
    for(let i=0;i<20;i++)await Promise.resolve();
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
    await cancel;
    await manager.prepare(lease('two'),null);
    api.get.mockImplementation(async path=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
    release({state:'ready',baseUrl:'http://127.0.0.1:4444'});
    expect(await poll).toBe(false);
    expect(storage.panelBrowserRequest).toEqual(lease('two'));
    expect(call.mock.calls.filter(([m])=>m==='request.end')).toHaveLength(1);
  }finally{release({state:'stopped'});await poll;await cancel;}
});
it('shares overlapping runtime probes so completion and the next request do not race the runtime lock',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  let release!:(value:any)=>void,started!:()=>void;
  const probing=new Promise<void>(resolve=>{started=resolve;});
  let busy=false;
  call.mockImplementation(async method=>{
    if(method!=='runtime.status')return {};
    if(busy)return {state:'starting'};
    busy=true;started();return new Promise(resolve=>{release=value=>{busy=false;resolve(value);};});
  });
  api.get.mockImplementation(async path=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  const poll=manager.finish(lease('one'));
  await probing;
  const prepare=manager.prepare(lease('two'),null).then(value=>({value}),error=>({error}));
  for(let i=0;i<20;i++)await Promise.resolve();
  const probes=call.mock.calls.filter(([m])=>m==='runtime.status').length;
  release({state:'ready',baseUrl:'http://127.0.0.1:4444'});
  const [prepared,finished]=await Promise.all([prepare,poll]);
  expect(probes).toBe(1);
  expect(prepared).toMatchObject({value:{requestId:'two'}});
  expect(finished).toBe(false);
  expect(storage.panelBrowserRequest).toEqual(lease('two'));
});
it('does not cache a failed shared runtime probe across a later completion check',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  call.mockRejectedValueOnce(Error('temporary disconnect'));
  await expect(manager.reconcile()).rejects.toThrow('temporary disconnect');
  expect(await manager.reconcile()).toBe(false);
  expect(call.mock.calls.filter(([m])=>m==='runtime.status')).toHaveLength(2);
  expect(storage.panelBrowserRequest).toEqual(lease('one'));
});
it('invalidates pending shared probes and blocks prepares while a profile mutation is active',async()=>{
  storage.panelBrowserRequest=lease('one');const manager=panelRequests(call);
  expect(typeof manager.manageProfile).toBe('function');
  let release!:(value:any)=>void,mutated!:()=>void,started!:()=>void;
  const probing=new Promise<void>(resolve=>{started=resolve;});
  call.mockImplementationOnce(async()=>{started();return new Promise(resolve=>{release=resolve;});});
  const poll=manager.finish(lease('one')).catch(error=>error);
  await probing;
  const prepare=manager.prepare(lease('two'),null).catch(error=>error);
  for(let i=0;i<20;i++)await Promise.resolve();
  const mutation=manager.manageProfile('native',()=>new Promise<void>(resolve=>{mutated=resolve;}));
  release({state:'ready',baseUrl:'http://127.0.0.1:4444'});
  expect(await prepare).toBeInstanceOf(Error);expect(await poll).toBeInstanceOf(Error);
  await expect(manager.prepare(lease('two'),null)).rejects.toThrow();
  expect(call.mock.calls.some(([m])=>m==='request.begin')).toBe(false);
  mutated();await mutation;
  api.get.mockImplementation(async path=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
  await expect(manager.prepare(lease('two'),null)).resolves.toMatchObject({requestId:'two'});
  expect(call.mock.calls.filter(([m])=>m==='runtime.status')).toHaveLength(2);
});
it('closes a reservation if profile management starts while request.begin is in flight',async()=>{
  const manager=panelRequests(call);expect(typeof manager.manageProfile).toBe('function');
  let begun!:()=>void,release!:()=>void;
  const beginning=new Promise<void>(resolve=>{begun=resolve;});
  call.mockImplementation(async method=>{if(method==='request.begin'){begun();await new Promise<void>(resolve=>{release=resolve;});}return {};});
  const prepare=manager.prepare(lease('one'),null).catch(error=>error);await beginning;
  await manager.manageProfile('native',async()=>{});release();
  expect(await prepare).toBeInstanceOf(Error);
  expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
  expect(storage.panelBrowserRequest).toBeUndefined();
});
it('background reconcile retains a busy request when one status probe reports error', async () => {
  storage.panelBrowserRequest = lease('one');
  api.get.mockImplementation(async (path: string) => path === '/session/status' ? { 'session-one': { type: 'busy' } } : []);
  call.mockImplementation(async (method: string) => method === 'runtime.status' ? { state: 'error', error: 'readiness probe failed' } : {});
  expect(await panelRequests(call).reconcile()).toBe(false);
  expect(call.mock.calls.some(([method]) => method === 'request.end')).toBe(false);
  expect(storage.panelBrowserRequest).toEqual(lease('one'));
});

it('reports a pending question or permission of the saved request session only', async () => {
  await panelRequests(call).prepare(lease('one'), { tabId: 11, windowId: 1 });
  api.get.mockImplementation(async (path: string) => path === '/question' ? [{ id: 'q1', sessionID: 'session-other' }]
    : path === '/permission' ? [{ id: 'p1', sessionID: 'session-one' }] : {});
  await expect(panelRequests(call).attention()).resolves.toEqual({ waiting: true, kind: 'permission' });
  api.get.mockImplementation(async () => []);
  await expect(panelRequests(call).attention()).resolves.toEqual({ waiting: false });
});

it("reports the Bridge's own question about a browser action, which belongs to no conversation", async () => {
  await panelRequests(call).prepare(lease('one'), { tabId: 11, windowId: 1 });
  const form = { id: 'frm_1', kind: 'form', sessionID: 'global', metadata: { kind: 'mcp-elicitation', server: 'browser', message: 'm' }, fields: [{ key: 'confirm', type: 'boolean' }] };
  const lists = (questions: unknown[]) => api.get.mockImplementation(async (path: string) => path === '/question' ? questions : []);
  lists([form]);
  await expect(panelRequests(call).attention()).resolves.toEqual({ waiting: true, kind: 'question' });
  lists([{ ...form, metadata: { ...form.metadata, server: 'probe' } }]);
  await expect(panelRequests(call).attention()).resolves.toEqual({ waiting: false });
  api.get.mockImplementation(async () => []);
});

it('treats an unreachable runtime as nothing to report', async () => {
  await panelRequests(call).prepare(lease('one'), { tabId: 11, windowId: 1 });
  call.mockImplementation(async (method: string) => { if (method === 'runtime.status') throw Error('offline'); return {}; });
  await expect(panelRequests(call).attention()).resolves.toEqual({ waiting: false });
});
it('registers the attached files for the request and forgets them when it ends', async () => {
  const {uploads}=await import('../src/background/uploads');
  const png={name:'a.png',mime:'image/png',dataUrl:'data:image/png;base64,AAAA'};
  const requests=panelRequests(call);
  const prepared=await requests.prepare(lease('one'),null,undefined,[png]);
  expect(prepared.system).toContain('a.png');
  expect(uploads.take('one','a.png')).toMatchObject({name:'a.png'});
  await requests.cancel(lease('one'));
  expect(uploads.take('one','a.png')).toBeUndefined();
});
it('names files the panel left out in the request instructions', async () => {
  const prepared=await panelRequests(call).prepare(lease('two'),null,undefined,[],['huge.zip']);
  expect(prepared.system).toContain('huge.zip');
});

describe('conversations running side by side',()=>{
  const busy=(id:string)=>api.get.mockImplementation(async(path:string)=>path==='/session/status'?{['session-'+id]:{type:'busy'}}:[]);
  it('starts a request in another conversation without waiting for the open one',async()=>{
    storage.panelBrowserRequest=lease('one');busy('one');
    await panelRequests(call,()=>true).prepare(lease('two'),null);
    expect(call.mock.calls.some(([method])=>method==='request.end')).toBe(false);
    expect(storage.panelBrowserRequest).toEqual([lease('one'),{...lease('two'),concurrent:true}]);
  });
  it('still waits for the same conversation\'s open request',async()=>{
    storage.panelBrowserRequest=[lease('one'),lease('two')];busy('one');
    await expect(panelRequests(call,()=>true).prepare({...lease('one'),requestId:'three'},null)).rejects.toThrow('이전 요청이 아직 실행 중');
    expect(storage.panelBrowserRequest).toEqual([lease('one'),lease('two')]);
  });
  it('waits for every open request while running side by side is off',async()=>{
    storage.panelBrowserRequest=lease('one');busy('one');
    await expect(panelRequests(call).prepare(lease('two'),null)).rejects.toThrow('이전 요청이 아직 실행 중');
  });
  it('stops one conversation and keeps the other request open',async()=>{
    storage.panelBrowserRequest=[lease('one'),lease('two')];
    await panelRequests(call,()=>true).cancel(lease('two'));
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'two',clientId:'browser',abort:true});
    expect(storage.panelBrowserRequest).toEqual(lease('one'));
  });
  it('ends each finished request on its own',async()=>{
    storage.panelBrowserRequest=[lease('one'),lease('two')];busy('one');
    api.get.mockImplementation(async(path:string)=>path==='/session/status'?{'session-one':{type:'busy'}}:path.includes('session-two')?[{info:{id:'msg-two',role:'user'}},{info:{role:'assistant',sessionID:'session-two',parentID:'msg-two',finish:'stop',time:{completed:1}}}]:[]);
    await panelRequests(call,()=>true).reconcile();
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'two',clientId:'browser'});
    expect(storage.panelBrowserRequest).toEqual(lease('one'));
  });
});
describe('reconciling several conversations',()=>{
  it('ends a finished request even when another conversation cannot be read',async()=>{
    storage.panelBrowserRequest=[lease('one'),lease('two')];
    api.get.mockImplementation(async(path:string)=>{
      if(path.includes('session-one'))throw new Error('read failed');
      if(path==='/session/status')return {};
      return path.includes('session-two')?[{info:{id:'msg-two',role:'user'}},{info:{role:'assistant',sessionID:'session-two',parentID:'msg-two',finish:'stop',time:{completed:1}}}]:[];
    });
    await expect(panelRequests(call,()=>true).reconcile()).rejects.toThrow('read failed');
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'two',clientId:'browser'});
    expect(storage.panelBrowserRequest).toEqual(lease('one'));
  });
});
describe('cleanup and waiting while running side by side',()=>{
  it('lets go of another conversation\'s request whose profile is gone',async()=>{
    storage.panelBrowserRequest={...lease('one'),profileId:'deleted'};
    call.mockImplementation(async(method:string,params:any)=>method==='runtime.status'?(params.profileId==='deleted'?null:{state:'ready',baseUrl:'http://127.0.0.1:4444'}):{});
    await panelRequests(call,()=>true).prepare(lease('two'),null);
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser',abort:true});
    expect(storage.panelBrowserRequest).toEqual({...lease('two'),concurrent:true});
  });
  it('waits for another conversation\'s attach instead of failing the send',async()=>{
    let busy=2;
    call.mockImplementation(async(method:string)=>{if(method==='request.begin'&&busy-->0)throw Object.assign(Error('Browser selection or attach is in progress.'),{code:'BROWSER_BUSY'});return method==='runtime.status'?{state:'ready',baseUrl:'http://127.0.0.1:4444'}:{};});
    await panelRequests(call,()=>true).prepare(lease('two'),null);
    expect(call.mock.calls.filter(([method])=>method==='request.begin')).toHaveLength(3);
    expect(storage.panelBrowserRequest).toEqual({...lease('two'),concurrent:true});
  });
});

describe('when the Bridge link reopens',()=>{
  const begins=()=>call.mock.calls.filter(([method])=>method==='request.begin');
  let session:Record<string,any>;
  beforeEach(()=>{session={};(chrome.storage as any).session={get:async()=>structuredClone(session),set:async(v:any)=>Object.assign(session,v),remove:async(k:string)=>{delete session[k];}};});
  it('begins every open request again with the tab and concurrency it was begun with',async()=>{
    const manager=panelRequests(call,()=>true);
    await manager.prepare(lease('one'),{tabId:11,windowId:1});
    await manager.prepare({...lease('two'),sessionId:'session-other'},null);
    const first=begins().map(([,params])=>params);call.mockClear();
    await panelRequests(call,()=>false).resume();
    expect(begins().map(([,params])=>params)).toEqual(first);
    expect(first[0]).toEqual({requestId:'one',clientId:'browser',tabId:11,profileId:'native',sessionId:'session-one',directory:'/fixture',concurrent:true});
  });
  it('does not pin a tab id from before a browser restart',async()=>{
    await panelRequests(call).prepare(lease('one'),{tabId:11,windowId:1});
    session={};call.mockClear();
    await panelRequests(call).resume();
    expect(begins().map(([,params])=>params.tabId)).toEqual([null]);
  });
  it('ends instead of beginning a request whose session finished or whose profile is gone',async()=>{
    storage.panelBrowserRequest=[lease('one'),{...lease('two'),profileId:'deleted',sessionId:'session-other'}];
    call.mockImplementation(async(method:string,params:any)=>method==='runtime.status'?(params.profileId==='deleted'?null:{state:'ready',baseUrl:'http://127.0.0.1:4444'}):{});
    api.get.mockImplementation(async(path:string)=>path==='/session/status'?{}:[{info:{role:'assistant',sessionID:'session-one',parentID:'msg-one',time:{completed:1},finish:'stop'}}]);
    await panelRequests(call).resume();
    expect(begins()).toEqual([]);
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'one',clientId:'browser'});
    expect(call).toHaveBeenCalledWith('request.end',{requestId:'two',clientId:'browser',abort:true});
    expect(storage.panelBrowserRequest).toBeUndefined();
  });
  it('begins a request whose state it cannot read',async()=>{
    storage.panelBrowserRequest=lease('one');
    call.mockImplementation(async(method:string)=>{if(method==='runtime.status')throw Error('offline');return {};});
    await panelRequests(call).resume();
    expect(begins().map(([,params])=>params.requestId)).toEqual(['one']);
    expect(storage.panelBrowserRequest).toEqual(lease('one'));
  });
  it('lets go of a request the Bridge says already ended and keeps one it could not begin now',async()=>{
    storage.panelBrowserRequest=[lease('one'),{...lease('two'),sessionId:'session-other'}];
    call.mockImplementation(async(method:string,params:any)=>{
      if(method==='request.begin')throw params.requestId==='one'?Object.assign(Error('This requestId belongs to a request that already ended.'),{code:'OPERATION_INVALID'}):Object.assign(Error("This request's browser is not selected."),{code:'BROWSER_BUSY'});
      return {};
    });
    await panelRequests(call).resume();
    expect(begins().map(([,params])=>params.requestId)).toEqual(['one','two']);
    expect(storage.panelBrowserRequest).toEqual({...lease('two'),sessionId:'session-other'});
  });
  it('does nothing without open requests',async()=>{
    await panelRequests(call).resume();
    expect(call).not.toHaveBeenCalled();
  });
  it('does not begin a request again while its profile is being stopped or changed',async()=>{
    storage.panelBrowserRequest=lease('one');
    call.mockImplementation(async(method:string)=>{if(method==='runtime.status')throw Error('offline');return {};});
    const manager=panelRequests(call);
    let finish!:()=>void;
    const managing=manager.manageProfile('native',()=>new Promise<void>(resolve=>{finish=resolve;}));
    await manager.resume();
    expect(begins()).toEqual([]);
    finish();await managing;
    await manager.resume();
    expect(begins().map(([,params])=>params.requestId)).toEqual(['one']);
  });
});

describe('OpenCode v2 runtime support', () => {
  it('reconciles completed messages and cancels via v2 interrupt endpoint', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/session/active') {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.pathname === '/api/session/session-one/message') {
        const list = [
          { id: 'msg-one', type: 'user', text: 'hi', time: { created: 1 } },
          {
            id: 'msg-two',
            type: 'assistant',
            time: { created: 2, completed: 3 },
            finish: 'stop',
            content: [{ type: 'text', text: 'done' }],
          },
        ];
        const order = url.searchParams.get('order') || 'desc';
        return new Response(
          JSON.stringify({ data: order === 'desc' ? [...list].reverse() : list }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/session/session-two/interrupt' && init?.method === 'POST') {
        return new Response(JSON.stringify({ data: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    call.mockImplementation(async (method: string) =>
      method === 'runtime.status'
        ? { state: 'ready', baseUrl: 'http://127.0.0.1:4444', apiVersion: 'v2' }
        : {},
    );

    storage.panelBrowserRequest = lease('one');
    const manager = panelRequests(call);
    await manager.prepare(lease('two'), { tabId: 15, windowId: 1 });
    expect(call).toHaveBeenCalledWith('request.end', { requestId: 'one', clientId: 'browser' });
    expect(storage.panelBrowserRequest).toEqual(lease('two'));

    await expect(manager.cancel(lease('two'))).resolves.toEqual({ handled: true, abortSent: true });
    expect(fetchMock.mock.calls.some(([u, init]) => String(u).includes('/api/session/session-two/interrupt') && init?.method === 'POST')).toBe(true);
  });

  it('retries request.begin on exact Bridge message, forgets lease on safe BROWSER_DISCONNECTED, and reconciles orphaned idle leases', async () => {
    let busy = 2;
    call.mockImplementation(async (method: string) => {
      if (method === 'request.begin' && busy-- > 0) {
        throw Object.assign(Error('Browser selection is in progress.'), { code: 'BROWSER_BUSY' });
      }
      return method === 'runtime.status' ? { state: 'ready', baseUrl: 'http://127.0.0.1:4444' } : {};
    });
    await panelRequests(call, () => true).prepare(lease('two'), null);
    expect(call.mock.calls.filter(([method]) => method === 'request.begin')).toHaveLength(3);

    // Safe BROWSER_DISCONNECTED before sending must forget the lease instead of stranding it.
    storage.panelBrowserRequest = undefined;
    call.mockImplementation(async (method: string) => {
      if (method === 'request.begin') throw Object.assign(Error('disconnected'), { code: 'BROWSER_DISCONNECTED', retry: 'safe' });
      return method === 'runtime.status' ? { state: 'ready', baseUrl: 'http://127.0.0.1:4444' } : {};
    });
    await expect(panelRequests(call).prepare(lease('three'), null)).rejects.toThrow('disconnected');
    expect(storage.panelBrowserRequest).toBeUndefined();

    // Orphaned lease whose session is idle with no pending questions/permissions reconciles after grace window.
    storage.panelBrowserRequest = { ...lease('stale'), createdAt: Date.now() - 60_000 };
    call.mockImplementation(async (method: string) =>
      method === 'runtime.status' ? { state: 'ready', baseUrl: 'http://127.0.0.1:4444' } : {},
    );
    api.get.mockImplementation(async (path: string) => (path === '/session/status' ? {} : []));
    const ended = await panelRequests(call).reconcile();
    expect(ended).toBe(true);
    expect(call).toHaveBeenCalledWith('request.end', { requestId: 'stale', clientId: 'browser', abort: true });
    expect(storage.panelBrowserRequest).toBeUndefined();
  });
});

it("publishes only per-request waiting reasons across harnesses, even if one probe fails", async()=>{
  storage.panelBrowserRequest=["x","y","z"].map(id=>({...lease(id),profileId:id}));
  call.mockImplementation(async(method,params)=>{
    const id=params.profileId;
    if(id==="x")throw Error("offline");
    if(method==="runtime.status")return {profileId:id,instance:"instance",harness:id==="y"?"pi":"omp",state:"ready",directory:"/fixture"};
    if(method==="agent.state")return {
      questions:[{id:"other",sessionID:"session-other",title:"never store this"},...(id==="y"?[{sessionID:"session-y"}]:[])],
      permissions:id==="z"?[{sessionID:"session-z"}]:[],
    };
    return {};
  });
  const publish=vi.fn();
  const requests=panelRequests(call,()=>true,publish);
  await expect(requests.attention()).resolves.toEqual({waiting:true,kind:"question"});
  expect(publish).toHaveBeenLastCalledWith({y:"question",z:"permission"});
  storage.panelBrowserRequest=[];
  await requests.attention();
  expect(publish).toHaveBeenLastCalledWith({});
});

it.each([["busy",false],["completed",true],["interrupted",true],["gone",true],["unseen",false]] as const)(
  "reconciles a native %s receipt without loading or restarting a worker",async(delivery,close)=>{
    const saved={...lease("pi"),createdAt:Date.now()-45000,instance:"run"};
    storage.panelBrowserRequest=saved;
    call.mockImplementation(async(method:string)=> {
      if(method==="runtime.status")return {state:"ready",harness:"pi",instance:"run",profileId:saved.profileId,directory:"/fixture"};
      if(method==="agent.state")return {delivery};
      if(method==="request.end")return {};
      throw Error("Must not resurrect a conversation during background polling");
    });
    await panelRequests(call).reconcile();
    expect(call).toHaveBeenCalledWith("agent.state",expect.objectContaining({sessionId:saved.sessionId,messageID:saved.messageId}));
    expect(call.mock.calls.some(([key])=>key==="request.end")).toBe(close);
    expect(storage.panelBrowserRequest).toEqual(close?undefined:saved);
  }
);

it("retires a lease when its stdio runtime instance has been replaced",async()=>{
  storage.panelBrowserRequest={...lease("pi"),instance:"old"};
  call.mockImplementation(async method=>method==="runtime.status"?{state:"ready",harness:"pi",instance:"new",profileId:"native",directory:"/fixture"}:{});
  await panelRequests(call).resume();
  expect(call).toHaveBeenCalledWith("request.end",expect.objectContaining({requestId:"pi",abort:true}));
  expect(storage.panelBrowserRequest).toBeUndefined();
});

it("attributes one v2 global form only to the waiting request, preserving another permission",async()=>{
  storage.panelBrowserRequest=["one","two","three"].map(id=>lease(id));
  const message="AgentBrowser가 호스트 탭을 닫으려고 합니다. 탭을 닫을까요?";
  const form={id:"frm_1",kind:"form",sessionID:"global",metadata:{kind:"mcp-elicitation",server:"browser",message},fields:[{key:"confirm",type:"boolean"}]};
  api.get.mockImplementation(async(path:string)=>path==="/question"?[form]:path==="/permission"?[{sessionID:"session-two"}]:[]);
  let pending=[{requestId:"one",tool:"browser_tabs",message}];
  call.mockImplementation(async method=>method==="confirmation.pending"?{pending}:{state:"ready",baseUrl:"http://127.0.0.1:4444"});
  const publish=vi.fn();
  const req=panelRequests(call,()=>true,publish);
  await req.attention();
  expect(publish).toHaveBeenLastCalledWith({one:"question",two:"permission"});
  pending.push({requestId:"three",tool:"browser_tabs",message});
  await req.attention();
  expect(publish).toHaveBeenLastCalledWith({$global:"question",two:"permission"});
  pending=[];
  await req.attention();
  expect(publish).toHaveBeenLastCalledWith({$global:"question",two:"permission"});
  expect(JSON.stringify(publish.mock.calls)).not.toContain(message);
});
