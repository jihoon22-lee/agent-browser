import { memorySessionStore } from '../src/background/dedupe';
it('concurrent claims allow one write and preserve other request records', async () => {
    const s = memorySessionStore();
    const r = await Promise.all([s.claim('a'), s.claim('a'), s.claim('b')]);
    expect(r.filter(x => x === undefined)).toHaveLength(2);
    await Promise.all([s.saveResult('a', { ok: true, result: 'A' }), s.saveResult('b', { ok: true, result: 'B' })]);
    expect(await s.getResult('a')).toMatchObject({ state: 'done', outcome: { result: 'A' } });
    expect(await s.getResult('b')).toMatchObject({ state: 'done', outcome: { result: 'B' } });
});
it('snapshot numbers do not collide across tabs or store reconstruction', async () => {
    const backing = new Map<string, unknown>(), s = memorySessionStore(backing);
    const ids = await Promise.all(Array.from({ length: 12 }, () => s.nextSnapshotId()));
    expect(new Set(ids).size).toBe(12);
    expect(await memorySessionStore(backing).nextSnapshotId()).toBeGreaterThan(Math.max(...ids));
});
it('an interrupted write is not made replayable by cache expiry',async()=>{
 vi.useFakeTimers();try {
  const s=memorySessionStore();await s.markInFlight('interrupted');
  vi.setSystemTime(Date.now()+11*60_000);
  expect(await s.claim('interrupted')).toMatchObject({state:'inflight'});
 }finally{vi.useRealTimers();}
});
it('cancellation markers are pruned after the session TTL',async()=>{
 vi.useFakeTimers();try {
  const backing=new Map<string,unknown>(),s=memorySessionStore(backing);
  const t0=Date.now();
  for(let i=0;i<500;i++) await s.cancel({requestId:'r'+i});
  const cancelled=()=>(backing.get('commandSession') as {cancelled:Record<string,number>}).cancelled;
  expect(Object.keys(cancelled())).toHaveLength(500);
  vi.setSystemTime(t0+9*60_000);
  expect(await s.isCancelled('r0',{})).toBe(true);
  expect(Object.keys(cancelled())).toHaveLength(500);
  vi.setSystemTime(t0+10*60_000+1);
  expect(await s.isCancelled('r0',{})).toBe(false);
  expect(Object.keys(cancelled())).toHaveLength(0);
 }finally{vi.useRealTimers();}
});
class CountingMap extends Map<string,unknown> {
    reads=0;
    writes=0;
    override get(key:string){this.reads++;return super.get(key);}
    override set(key:string,value:unknown){this.writes++;return super.set(key,value);}
}
it('read-only transactions skip writes unless something was pruned',async()=>{
 vi.useFakeTimers();try {
  const backing=new CountingMap(),s=memorySessionStore(backing);
  await s.getResult('x');await s.isCancelled('x',{});await s.hasSnapshot('op');await s.binding(1,0);
  expect(backing.reads).toBe(1);
  expect(backing.writes).toBe(0);
  await s.claim('x');expect(backing.writes).toBe(1);
  await s.saveResult('x',{ok:true,result:1});expect(backing.writes).toBe(2);
  await s.cancel({requestId:'x'});expect(backing.writes).toBe(3);
  await s.bind(1,[]);expect(backing.writes).toBe(4);
  await s.nextSnapshotId();expect(backing.writes).toBe(5);
  const t0=Date.now();
  await s.saveResult('expired',{ok:true,result:1});expect(backing.writes).toBe(6);
  vi.setSystemTime(t0+11*60_000);
  await s.getResult('expired');expect(backing.writes).toBe(7);
  const state=backing.get('commandSession') as {requests:Record<string,unknown>;cancelled:Record<string,number>};
  expect(state.requests).toEqual({});expect(state.cancelled).toEqual({});
 }finally{vi.useRealTimers();}
});
const frame=(o:Partial<{operationId:string;tabId:number;frameId:number;documentId:string}>={})=>({operationId:'op',tabId:1,frameId:0,documentId:'doc',...o});
it('a snapshot whose refs a later diff carried lives as long as that diff',async()=>{
 vi.useFakeTimers({toFake:['Date']});try {
  const s=memorySessionStore();
  const t0=Date.now(),minutes=(n:number)=>vi.setSystemTime(t0+n*60_000);
  await s.bind(1,[frame()]);
  minutes(4);await s.bind(2,[frame()],[1]);
  minutes(8);await s.bind(3,[frame()],[1]);
  minutes(17);
  expect(await s.binding(1,0)).toMatchObject({operationId:'op'});
  expect(await s.binding(2,0)).toBeUndefined();
  minutes(18.01);
  expect(await s.binding(1,0)).toBeUndefined();
 }finally{vi.useRealTimers();}
});
it('the snapshot cap keeps what its surviving diffs carry, down to the oldest survivor',async()=>{
 vi.useFakeTimers({toFake:['Date']});try {
  const s=memorySessionStore();
  const t0=Date.now();let tick=0;const next=()=>vi.setSystemTime(t0+(++tick));
  next();await s.bind(1,[frame()]);
  next();await s.bind(2,[frame()],[1]);
  for(let id=3;id<=201;id++){next();await s.bind(id,[frame({tabId:2})]);}
  // 201 snapshots: the cap keeps 2..201; 2 is the oldest survivor and still carries 1.
  expect(await s.binding(2,0)).toBeDefined();
  expect(await s.binding(1,0)).toBeDefined();
  next();await s.bind(202,[frame({tabId:2})]);
  expect(await s.binding(2,0)).toBeUndefined();
  expect(await s.binding(1,0)).toBeUndefined();
 }finally{vi.useRealTimers();}
});
it('a diff keeps alive only snapshots of the same operation, tab, frame and document',async()=>{
 vi.useFakeTimers({toFake:['Date']});try {
  const s=memorySessionStore();
  const t0=Date.now();
  await s.bind(1,[frame({operationId:'other'})]);
  await s.bind(2,[frame({documentId:'old'})]);
  await s.bind(3,[frame({tabId:9})]);
  await s.bind(4,[frame()],[1,2,3,99]);
  vi.setSystemTime(t0+9*60_000);
  await s.bind(5,[frame()],[4]);
  vi.setSystemTime(t0+12*60_000);
  for(const id of [1,2,3])expect(await s.binding(id,0)).toBeUndefined();
  expect(await s.binding(4,0)).toBeDefined();
 }finally{vi.useRealTimers();}
});

it("reserves snapshot ids in blocks without reusing one across a worker restart", async () => {
  const backing = new CountingMap(), store = memorySessionStore(backing);
  const ids = await Promise.all(Array.from({length:128}, () => store.nextSnapshotId()));
  expect(new Set(ids).size).toBe(ids.length);
  expect(backing.writes).toBeLessThan(8);
  const restarted = memorySessionStore(backing);
  expect(await restarted.nextSnapshotId()).toBeGreaterThan(Math.max(...ids));
});

it("does not reuse an id after a failed reservation or a failed binding write", async () => {
  const backing = new CountingMap(), store = memorySessionStore(backing);
  const fail = () => vi.spyOn(backing,"set").mockImplementationOnce(() => { throw Error("storage failed"); });
  fail();
  await expect(store.nextSnapshotId()).rejects.toThrow("storage failed");
  const id = await store.nextSnapshotId();
  fail();
  await expect(store.bind(id,[frame()])).rejects.toThrow("storage failed");
  const next = await store.nextSnapshotId();
  expect(next).toBeGreaterThan(id);
  expect(await memorySessionStore(backing).nextSnapshotId()).toBeGreaterThan(next);
  vi.restoreAllMocks();
});
