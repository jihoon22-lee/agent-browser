import { chromeSessionStore, memorySessionStore } from '../src/background/dedupe';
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

describe('Chrome session storage', () => {
  const fixture = (initial: Record<string, unknown> = {}) => {
    const data = structuredClone(initial);
    const session = {
      get: vi.fn(async (keys: string | string[]) => Object.fromEntries([keys].flat().map(k => [k, structuredClone(data[k])]))),
      set: vi.fn(async (updates: Record<string, unknown>) => { Object.assign(data, structuredClone(updates)); }),
    };
    vi.stubGlobal('chrome', {storage:{session}});
    return { data, session, store: chromeSessionStore() };
  };
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('does not rewrite past replies on every snapshot, cancellation or duplicate claim', async () => {
    const {session,store} = fixture();
    await store.saveResult('paid', {ok:true,result:'already executed'});
    const id = await store.nextSnapshotId();
    await store.bind(id, [frame()]);
    await store.cancel({operationId:'other'});
    expect(await store.claim('paid')).toMatchObject({state:'done'});
    await store.release('paid');
    expect(session.set).toHaveBeenCalledTimes(4);
    const writes = session.set.mock.calls.map(([update]) => Object.keys(update));
    expect(writes.every(keys => keys.length === 1)).toBe(true);
    expect(new Set(writes.flat()).size).toBe(4);
    const restarted = chromeSessionStore();
    expect(await restarted.claim('paid')).toMatchObject({state:'done', outcome:{result:'already executed'}});
    expect(await restarted.binding(id, 0)).toEqual(frame());
    expect(await restarted.isCancelled('any', {operationId:'other'})).toBe(true);
    expect(await restarted.nextSnapshotId()).toBeGreaterThan(id);
  });

  it('persists only the affected request and snapshot partitions and migrates old sections', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = Date.now();
    const { store, session, data } = fixture({
      "commandSession.requests": { old: { state: "inflight", at } },
      "commandSession.bindings": { 1: { at, frames: [frame()] } },
    });
    const payload = "a".repeat(1024);
    for (let i = 2; i <= 200; i++) {
      await store.saveResult("write-" + i, { ok: true, result: payload });
      await store.bind(i, [frame({ tabId: i })]);
    }
    session.set.mockClear();
    await store.saveResult("latest", { ok: true, result: 7 });
    await store.bind(201, [frame({ tabId: 201 })], [2]);
    const writes = session.set.mock.calls.map(([v]) => JSON.stringify(v).length);
    expect(writes[0]).toBeLessThan(32000);
    expect(writes[1]).toBeLessThan(6000);
    // All allocations shared one millisecond. Keep the latest numbered snapshot.
    expect(await store.binding(1, 0)).toBeUndefined();
    const restarted = chromeSessionStore();
    expect(await restarted.getResult("old")).toMatchObject({ state: "inflight" });
    expect(await restarted.getResult("write-11")).toMatchObject({ state: "done" });
    expect(await restarted.binding(201, 0)).toEqual(frame({ tabId: 201 }));
    expect(await restarted.binding(1, 0)).toBeUndefined();
    expect(data["commandSession.requests"]).toBeFalsy();
    session.set.mockRejectedValueOnce(new Error("out of space"));
    await expect(restarted.saveResult("old", { ok:true, result: "moved" })).rejects.toThrow("out of space");
    expect(await restarted.claim("old")).toMatchObject({ state:"inflight" });
  });

  it('migrates the previous worker state atomically and recovers after a storage error', async () => {
    const at = Date.now();
    const {data,session,store} = fixture({commandSession:{
      requests:{locked:{state:'inflight',at}}, cancelled:{'req:blocked':at}, legacyGeneration:3, sequence:900000000,
      bindings:{7:{at, frames:[frame()]}}
    }});
    expect(await store.claim('locked')).toMatchObject({state:'inflight'});
    session.set.mockRejectedValueOnce(new Error('quota'));
    await expect(store.nextSnapshotId()).rejects.toThrow('quota');
    expect(data.commandSession).toBeTruthy();
    const id = await store.nextSnapshotId();
    expect(data.commandSession).toBeFalsy();
    expect(id).toBeGreaterThan(900000000);
    const recovered = chromeSessionStore();
    expect(await recovered.binding(7,0)).toEqual(frame());
    expect(await recovered.isCancelled('blocked',{})).toBe(true);
    expect(await recovered.isCancelled('different',{generation:2})).toBe(true);
    expect(await recovered.claim('locked')).toMatchObject({state:'inflight'});
    expect(await recovered.nextSnapshotId()).toBeGreaterThan(id);
  });

  it('persists pruning across keys in the same write without reviving expired entries', async () => {
    vi.useFakeTimers({toFake:['Date']});
    const {session,store} = fixture();
    await store.saveResult('old', {ok:true,result:42});
    await store.markInFlight('pending');
    await store.bind(17, [frame()]);
    await store.cancel({requestId:'old'});
    vi.setSystemTime(Date.now() + 11 * 60000);
    session.set.mockClear();
    await store.nextSnapshotId();
    expect(session.set).toHaveBeenCalledTimes(1);
    expect(Object.keys(session.set.mock.calls[0]![0])).toHaveLength(4);
    const resumed = chromeSessionStore();
    expect(await resumed.getResult('old')).toBeUndefined();
    expect(await resumed.binding(17,0)).toBeUndefined();
    expect(await resumed.isCancelled('old',{})).toBe(false);
    expect(await resumed.claim('pending')).toMatchObject({state:'inflight'});
  });
});
