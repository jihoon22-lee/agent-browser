import { captureRequestTarget, requestInstructions, completedRequest, resolveRequestTarget, listRequestTargets, TARGET_UNAVAILABLE, finishRequest, FINISH_RETRY_DELAYS } from '../src/sidepanel/request-target';

afterEach(() => vi.unstubAllGlobals());
it('captures the focused window once, including a focused popup, without following later tab changes', async () => {
  const win={id:7,focused:true,type:'popup',tabs:[{id:31,active:true,url:'https://mail.test'}]};
  const getLastFocused=vi.fn(async()=>structuredClone(win));
  vi.stubGlobal('chrome',{windows:{getLastFocused}});
  const target=await captureRequestTarget();
  win.tabs[0]!.id=99;
  expect(target).toEqual({tabId:31,windowId:7});
  expect(getLastFocused).toHaveBeenCalledTimes(1);
});
it.each([
  {focused:false,tabs:[{id:1,active:true,url:'https://a.test'}]},
  {focused:true,tabs:[]},
  {focused:true,tabs:[{id:1,active:true,url:'chrome://settings'}]},
  {focused:true,tabs:[{id:1,active:true,url:'https://a.test',pendingUrl:'https://b.test'}]},
  {focused:true,tabs:[{id:1,active:true,url:'https://a.test'},{id:2,active:true,url:'https://b.test'}]},
])('does not invent a default for an ambiguous or unavailable window %#', async win=>{
  vi.stubGlobal('chrome',{windows:{getLastFocused:vi.fn(async()=>win)}});
  expect(await captureRequestTarget()).toBeNull();
});
it('keeps explicit user targets ahead of the captured default in request instructions',()=>{
  const text=requestInstructions('request-a',{tabId:31,windowId:7});
  expect(text).toContain('request-a');expect(text).toContain('explicit');expect(text).toContain('31');
  expect(text.length).toBeLessThan(800);
});
it("tells the model ids are optional in a panel request but still names them", () => {
  const text = requestInstructions("req-1", { tabId: 7, windowId: 1 });
  expect(text.length).toBeLessThan(600);
  expect(text).toContain("requestId=req-1");
  expect(text).toMatch(/omit/i);
  expect(text).toContain("7");
});
it('only finishes on the submitted message response, not an old idle state or unrelated session',()=>{
  const lease={requestId:'r',messageId:'m',sessionId:'s'};
  expect(completedRequest(lease,[{info:{role:'assistant',sessionID:'s',parentID:'old',time:{completed:1}},parts:[]}])).toBe(false);
  expect(completedRequest(lease,[{info:{role:'assistant',sessionID:'other',parentID:'m',time:{completed:1}},parts:[]}])).toBe(false);
  expect(completedRequest(lease,[{info:{role:'assistant',sessionID:'s',parentID:'m',time:{completed:1},finish:'stop'},parts:[]}])).toBe(true);
});
it('does not release on an earlier final step when a newer step is incomplete',()=>{
  const info={role:'assistant',sessionID:'s',parentID:'m'};
  expect(completedRequest({sessionId:'s',messageId:'m'},[{info:{...info,time:{completed:1},finish:'stop'}},{info:{...info,time:{created:2}}}])).toBe(false);
});
it('accepts optional finish in completed v1 responses and rejects explicit nonterminal steps',()=>{
  const lease={sessionId:'s',messageId:'m'},info={role:'assistant',sessionID:'s',parentID:'m',time:{completed:1}};
  expect(completedRequest(lease,[{info}])).toBe(true);
  expect(completedRequest(lease,[{info:{...info,error:{name:'APIError'}}}])).toBe(true);
  expect(completedRequest(lease,[{info:{...info,finish:'tool-calls'}}])).toBe(false);
});
it("names the attached files the model may upload, and the ones it may not", () => {
  const text = requestInstructions("req-1", { tabId: 7, windowId: 1 }, ["a.pdf", "b.png"], ["huge.zip"]);
  expect(text).toContain("browser_upload");
  expect(text).toContain("a.pdf, b.png");
  expect(text).toContain("huge.zip");
  expect(requestInstructions("req-1", null)).not.toContain("browser_upload");
});

it('uses the automatic capture unchanged when nothing is chosen', async () => {
  const getLastFocused=vi.fn(async()=>({id:7,focused:true,type:'normal',tabs:[{id:31,active:true,url:'https://a.test'}]}));
  const get=vi.fn();
  vi.stubGlobal('chrome',{windows:{getLastFocused},tabs:{get}});
  expect(await resolveRequestTarget(null)).toEqual({tabId:31,windowId:7});
  expect(get).not.toHaveBeenCalled();
});
it('returns the chosen tab even when another window has focus', async () => {
  const getLastFocused=vi.fn();
  vi.stubGlobal('chrome',{windows:{getLastFocused},tabs:{get:vi.fn(async()=>({id:44,windowId:9,url:'https://popup.test/x'}))}});
  expect(await resolveRequestTarget(44)).toEqual({tabId:44,windowId:9});
  expect(getLastFocused).not.toHaveBeenCalled();
});
it.each([
  ['closed', async()=>{throw new Error('No tab with id: 44');}],
  ['a Chrome page', async()=>({id:44,windowId:9,url:'chrome://settings'})],
  ['still loading another page', async()=>({id:44,windowId:9,url:'https://a.test',pendingUrl:'https://b.test'})],
  ['an extension page', async()=>({id:44,windowId:9,url:'chrome-extension://abc/src/sidepanel/index.html'})],
])('refuses a chosen tab that is %s instead of falling back to another tab', async (_,get) => {
  const getLastFocused=vi.fn();
  vi.stubGlobal('chrome',{windows:{getLastFocused},tabs:{get:vi.fn(get)}});
  await expect(resolveRequestTarget(44)).rejects.toThrow(TARGET_UNAVAILABLE);
  expect(getLastFocused).not.toHaveBeenCalled();
});
it('lists web tabs of normal and popup-type windows and leaves out other pages', async () => {
  const getAll=vi.fn(async()=>[
    {id:1,type:'normal',focused:true,tabs:[{id:11,title:'Mail',url:'https://mail.test',active:true},{id:12,title:'Settings',url:'chrome://settings',active:false}]},
    {id:2,type:'popup',focused:false,tabs:[{id:21,title:'결재',url:'https://erp.test/approve',active:true}]},
    {id:3,type:'popup',focused:false,tabs:[{id:31,title:'AgentBrowser',url:'chrome-extension://abc/src/sidepanel/index.html',active:true}]},
  ]);
  vi.stubGlobal('chrome',{windows:{getAll}});
  expect(await listRequestTargets()).toEqual([
    {windowId:1,type:'normal',focused:true,tabs:[{tabId:11,title:'Mail',url:'https://mail.test',active:true}]},
    {windowId:2,type:'popup',focused:false,tabs:[{tabId:21,title:'결재',url:'https://erp.test/approve',active:true}]},
  ]);
  expect(getAll).toHaveBeenCalledWith({populate:true,windowTypes:['normal','popup']});
});
it('lists nothing when the windows API is unavailable', async () => {
  vi.stubGlobal('chrome',{});
  expect(await listRequestTargets()).toEqual([]);
});
it('starts the automatic capture synchronously, before any wait, so it sees the tab in focus at the click', () => {
  const getLastFocused=vi.fn(async()=>({id:4,focused:true,tabs:[{id:31,active:true,url:'https://a.test'}]}));
  vi.stubGlobal('chrome',{windows:{getLastFocused}});
  void resolveRequestTarget(null);
  expect(getLastFocused).toHaveBeenCalledTimes(1);
});
it('handles v2 trailing skill/synthetic messages, steered follow-ups, turnIdle markers, and server-assigned command IDs', () => {
  const lease = { sessionId: 's', messageId: 'm1', createdAt: 100 };
  // Trailing skill message without time.completed must not block completion of m1.
  expect(completedRequest(lease, [
    { info: { id: 'm1', role: 'user', sessionID: 's', time: { created: 100 } } },
    { info: { id: 'a1', role: 'assistant', sessionID: 's', parentID: 'm1', finish: 'stop', time: { created: 110, completed: 150 } } },
    { info: { id: 'sk1', role: 'assistant', v2Type: 'skill', sessionID: 's', parentID: 'm1', time: { created: 160 } } },
  ])).toBe(true);

  // Steered/queued follow-up shifts lastUserId to m2 after m1's assistant ended with tool-calls.
  expect(completedRequest(lease, [
    { info: { id: 'm1', role: 'user', sessionID: 's', time: { created: 100 } } },
    { info: { id: 'a1', role: 'assistant', sessionID: 's', parentID: 'm1', finish: 'tool-calls', time: { created: 110, completed: 130 } } },
    { info: { id: 'm2', role: 'user', sessionID: 's', time: { created: 140 } } },
    { info: { id: 'a2', role: 'assistant', sessionID: 's', parentID: 'm2', finish: 'stop', time: { created: 150, completed: 190 } } },
  ])).toBe(true);

  // Interrupted v2 turn annotated with turnIdle settles completion even when last step was tool-calls.
  expect(completedRequest(lease, [
    { info: { id: 'm1', role: 'user', sessionID: 's', time: { created: 100 } } },
    { info: { id: 'a1', role: 'assistant', sessionID: 's', parentID: 'm1', finish: 'tool-calls', time: { created: 110, completed: 130 }, turnIdle: { outcome: 'interrupted', at: 140 } } },
  ])).toBe(true);

  // v2 /command creates a server-assigned user message ID after lease.createdAt.
  expect(completedRequest({ sessionId: 's', messageId: 'client_cmd_id', createdAt: 100, command: true }, [
    { info: { id: 'srv_u1', role: 'user', sessionID: 's', time: { created: 105 } } },
    { info: { id: 'srv_a1', role: 'assistant', sessionID: 's', parentID: 'srv_u1', finish: 'stop', time: { created: 110, completed: 150 } } },
  ])).toBe(true);
});

it('decides completion from the idle session once a reply exists, not from a completion time', () => {
  const lease = { sessionId: 's', messageId: 'm1' };
  const user = { info: { id: 'm1', role: 'user', sessionID: 's', time: { created: 100 } } };
  // A reply the server never stamped with a completion time (e.g. the run was cut short).
  const unstamped = { info: { id: 'a1', role: 'assistant', sessionID: 's', parentID: 'm1', time: { created: 110 } } };
  expect(completedRequest(lease, [user, unstamped])).toBe(false);
  expect(completedRequest(lease, [user, unstamped], { idle: true })).toBe(true);
  // A last step that asked for tools is over too once the session is idle.
  expect(completedRequest(lease, [user, { info: { ...unstamped.info, finish: 'tool-calls', time: { created: 110, completed: 120 } } }], { idle: true })).toBe(true);
  // Idle before the run began (prompt just posted, or not yet stored): not finished.
  expect(completedRequest(lease, [user], { idle: true })).toBe(false);
  expect(completedRequest(lease, [], { idle: true })).toBe(false);
  // An older turn's reply never finishes this request.
  expect(completedRequest(lease, [{ info: { id: 'a0', role: 'assistant', sessionID: 's', parentID: 'old', time: { created: 90 } } }], { idle: true })).toBe(false);
});

it('retries a lost request-finish reply with a bounded backoff until a reply arrives', async () => {
  vi.useFakeTimers();
  try {
    const replies: Array<() => any> = [() => undefined, () => { throw Error('message port closed'); }, () => ({ ok: false, error: { message: 'busy' } }), () => ({ ok: true, result: true })];
    const send = vi.fn(async () => replies.shift()!());
    const done = finishRequest(send, async () => true, { cancelled: false });
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(4);
    // The waits between tries grow and stay bounded.
    expect(FINISH_RETRY_DELAYS.at(-1)).toBeLessThanOrEqual(8_000);
    // A reply that says "not finished" is an answer: no retry, the next state change or the background poll asks again.
    const notYet = vi.fn(async () => ({ ok: true, result: false }));
    const second = finishRequest(notYet, async () => true, { cancelled: false });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toBe(false);
    expect(notYet).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('stops retrying request-finish when the panel goes away or the request changes', async () => {
  vi.useFakeTimers();
  try {
    const control = { cancelled: false };
    const lost = vi.fn(async () => undefined);
    const done = finishRequest(lost, async () => true, control);
    await vi.advanceTimersByTimeAsync(600);
    control.cancelled = true;
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBeUndefined();
    const calls = lost.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lost.mock.calls.length).toBe(calls);
    // The lease now belongs to another request: stop before sending.
    let held = true;
    const other = vi.fn(async () => { held = false; return undefined; });
    const changed = finishRequest(other, async () => held, { cancelled: false });
    await vi.runAllTimersAsync();
    await expect(changed).resolves.toBeUndefined();
    expect(other).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("matches notes on the captured target and refuses a page change during matching", async () => {
  const { requestSiteNotes } = await import("../src/sidepanel/request-target");
  const tab = { id: 10, windowId: 2, url: "https://selected.test/page" };
  const target = { tabId: 10, windowId: 2 };
  const get = vi.fn(async () => ({ ...tab }));
  const sendMessage = vi.fn(async () => ({ ok: true, result: { context: "approved" } }));
  vi.stubGlobal("chrome", { tabs: { get }, runtime: { sendMessage } });
  expect(await requestSiteNotes(null)).toBe("");
  expect(get).not.toHaveBeenCalled();
  expect(await requestSiteNotes(target)).toBe("approved");
  expect(sendMessage).toHaveBeenCalledWith({ kind: "bridge", method: "sitenote.match", params: { url: tab.url, maxBytes: 1024 } });
  sendMessage.mockImplementationOnce(async () => {
    tab.url = "https://changed.test/";
    return { ok: true, result: { context: "outdated" } };
  });
  await expect(requestSiteNotes(target)).rejects.toThrow(TARGET_UNAVAILABLE);
  tab.windowId = 3;
  await expect(requestSiteNotes(target)).rejects.toThrow(TARGET_UNAVAILABLE);
  expect(sendMessage).toHaveBeenCalledTimes(2);
});
