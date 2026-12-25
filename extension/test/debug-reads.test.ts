import { debugReads } from '../src/background/debug-reads';
import { createHandlers } from '../src/background/handlers';
import { memorySessionStore } from '../src/background/dedupe';
import type { ChromeApi } from '../src/background/chrome-api';
import type { DebuggerApi } from '../src/background/trusted-input';
import type { Req } from '../src/protocol/envelope';

const NEW = 'Mozilla/5.0 Chrome/140.0.0.0';
const request = (kind: string, params: Record<string, unknown> = {}): Req => ({ v: 1, type: 'req', id: crypto.randomUUID(), method: 'browser.extract', params: { operationId: 'op-1', generation: 1, tabId: 1, kind, ...params } });
const signal = new AbortController().signal;

function fakeDebugger() {
  const events = new Set<(tabId: number, method: string, params: any) => void>(), detaches = new Set<(tabId: number, reason: string) => void>();
  const sent: Array<[number, string, any]> = [];
  let tree: any[] = [];
  const raw: DebuggerApi = {
    attach: vi.fn(async () => {}), detach: vi.fn(async () => {}),
    send: vi.fn(async (tabId: number, method: string, params?: object) => { sent.push([tabId, method, params]); return (method === 'Accessibility.getFullAXTree' ? { nodes: tree } : {}) as any; }),
    onEvent: listener => { events.add(listener); return () => events.delete(listener); },
    onDetach: listener => { detaches.add(listener); return () => detaches.delete(listener); },
  };
  return { raw, sent, emit: (method: string, params: any, tabId = 1) => events.forEach(fn => fn(tabId, method, params)), detach: (tabId = 1, reason = 'target_closed') => detaches.forEach(fn => fn(tabId, reason)), setTree: (nodes: any[]) => { tree = nodes; } };
}
function setup(o: { advanced?: boolean; attaches?: boolean } = {}) {
  vi.stubGlobal('navigator', { userAgent: NEW });
  const fake = fakeDebugger();
  let clock = 1_000_000;
  const reads = debugReads(fake.raw, () => o.advanced ?? true, async tabId => { if (o.attaches === false) return false; await reads.api.attach(tabId); return true; }, () => clock);
  return { ...fake, reads, tick: (ms: number) => { clock += ms; return clock; } };
}
afterEach(() => vi.unstubAllGlobals());

it('routes the debugger kinds of browser_extract to the debugger, never to the page', async () => {
  const sent: string[] = [];
  const api = {
    tabsGet: async () => ({ id: 1, windowId: 1, url: 'https://example.test/', status: 'complete', active: true }),
    listFrames: async () => [{ frameId: 0, documentId: 'doc', url: 'https://example.test/' }],
    inject: async (_: number, frame: unknown) => frame,
    sendToFrame: async (_: number, __: unknown, msg: any) => { sent.push(msg.method); return { ok: true, result: { executed: false, text: { content: 'page' } } }; },
    onTabUpdated: () => () => {}, onTabActivated: () => () => {}, onTabRemoved: () => () => {}, onCreatedNavigationTarget: () => () => {},
  } as unknown as ChromeApi;
  const handle = vi.fn(async (req: Req) => ({ kind: req.params.kind, records: [] }));
  const h = createHandlers(api, memorySessionStore(), undefined, undefined, undefined, undefined, undefined, { handle });
  for (const kind of ['console', 'network', 'accessibility']) expect(await h(request(kind))).toEqual({ kind, records: [] });
  expect(sent).toEqual([]);
  await h(request('text'));
  expect(sent).toEqual(['extract']);
});

it('refuses with what to turn on: advanced features first, then trusted input for the debugger', async () => {
  await expect(setup({ advanced: false }).reads.handle(request('console'), signal)).rejects.toMatchObject({ code: 'FORBIDDEN_METHOD', message: expect.stringMatching(/advanced browser features in Settings.*Chrome 125/) });
  await expect(setup({ attaches: false }).reads.handle(request('network'), signal)).rejects.toMatchObject({ code: 'FORBIDDEN_METHOD', message: expect.stringMatching(/trusted input/) });
});

it('records console messages only from when the debugger attached, and says so in the result', async () => {
  const t = setup();
  await t.reads.api.attach(1);
  expect(t.sent.map(([, method]) => method)).toEqual(expect.arrayContaining(['Runtime.enable', 'Log.enable', 'Network.enable']));
  const attachedAt = t.tick(0);
  // Enabling Runtime replays messages logged before the attach: they are left out.
  t.emit('Runtime.consoleAPICalled', { type: 'log', timestamp: attachedAt - 5000, args: [{ type: 'string', value: 'before attach' }] });
  t.emit('Runtime.consoleAPICalled', { type: 'error', timestamp: t.tick(10), args: [{ type: 'string', value: 'Failed to save' }, { type: 'number', value: 3 }], stackTrace: { callFrames: [{ url: 'https://example.test/app.js', lineNumber: 9 }] } });
  t.emit('Runtime.exceptionThrown', { timestamp: t.tick(10), exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: x is undefined' }, url: 'https://example.test/app.js', lineNumber: 20 } });
  t.emit('Log.entryAdded', { entry: { source: 'network', level: 'error', text: 'Failed to load resource', timestamp: t.tick(10), url: 'https://example.test/missing.png' } });
  const result: any = await t.reads.handle(request('console'), signal);
  expect(result.records).toEqual([
    { level: 'error', text: 'Failed to save 3', at: expect.any(String), url: 'https://example.test/app.js', line: 10 },
    { level: 'error', text: 'TypeError: x is undefined', at: expect.any(String), url: 'https://example.test/app.js', line: 21 },
    { level: 'error', text: 'Failed to load resource', at: expect.any(String), url: 'https://example.test/missing.png' },
  ]);
  expect(result.recordingSince).toBe(new Date(attachedAt).toISOString());
  expect(result.note).toMatch(/only from when the debugger attached.*detach.*restart/i);
  expect(result).toMatchObject({ kind: 'console', total: 3, offset: 0, nextOffset: null, dropped: 0 });
});

it('asks Chrome to keep no response bodies, and lets logged objects go once recorded', async () => {
  const t = setup();
  const releases: Array<() => void> = [];
  const send = t.raw.send as unknown as ReturnType<typeof vi.fn<(tabId: number, method: string, params?: object) => Promise<object>>>;
  const plain = send.getMockImplementation()!;
  send.mockImplementation((tabId: number, method: string, params?: object) => method === 'Runtime.releaseObjectGroup'
    ? (t.sent.push([tabId, method, params]), new Promise<object>(resolve => releases.push(() => resolve({}))))
    : plain(tabId, method, params));
  await t.reads.api.attach(1);
  // The smallest buffers the protocol accepts: no body is kept for Network.getResponseBody.
  expect(t.sent.find(([, method]) => method === 'Network.enable')![2]).toEqual({ maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 });
  const released = () => t.sent.filter(([, method, params]) => method === 'Runtime.releaseObjectGroup' && (params as any)?.objectGroup === 'console').length;
  const log = (i: number) => t.emit('Runtime.consoleAPICalled', { type: 'log', timestamp: t.tick(1), args: [{ type: 'object', objectId: `o${i}`, description: 'Object' }] });
  for (let i = 0; i < 50; i++) log(i);
  // One release in flight however many messages arrive; one more after it for those that came meanwhile.
  expect(released()).toBe(1);
  releases.shift()!(); await Promise.resolve(); await Promise.resolve();
  expect(released()).toBe(2);
  releases.shift()!(); await Promise.resolve(); await Promise.resolve();
  expect(released()).toBe(2);
  t.emit('Runtime.exceptionThrown', { timestamp: t.tick(1), exceptionDetails: { text: 'Uncaught', exception: { type: 'object', objectId: 'e1', description: 'Error: synthetic' } } });
  expect(released()).toBe(3);
  expect((await t.reads.handle(request('console'), signal) as any).total).toBe(51);
});

it('keeps network method, URL, status and resource type only', async () => {
  const t = setup();
  await t.reads.api.attach(1);
  const headers = { Authorization: 'Bearer synthetic', Cookie: 'a=b' };
  t.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Document', request: { method: 'GET', url: 'https://example.test/start', headers }, timestamp: 1 });
  t.emit('Network.requestWillBeSent', { requestId: 'r1', type: 'Document', request: { method: 'GET', url: 'https://example.test/next', headers }, redirectResponse: { status: 302, headers } });
  t.emit('Network.responseReceived', { requestId: 'r1', type: 'Document', response: { status: 200, headers, url: 'https://example.test/next' } });
  t.emit('Network.requestWillBeSent', { requestId: 'r2', type: 'XHR', request: { method: 'POST', url: 'https://example.test/api', headers, postData: '{"secret":1}' } });
  t.emit('Network.loadingFailed', { requestId: 'r2', type: 'XHR', errorText: 'net::ERR_FAILED' });
  t.emit('Network.requestWillBeSent', { requestId: 'r3', type: 'Image', request: { method: 'GET', url: 'https://example.test/slow.png', headers } });
  const result: any = await t.reads.handle(request('network'), signal);
  expect(result.records).toEqual([
    { method: 'GET', url: 'https://example.test/start', status: 302, type: 'Document' },
    { method: 'GET', url: 'https://example.test/next', status: 200, type: 'Document' },
    { method: 'POST', url: 'https://example.test/api', status: 'failed', type: 'XHR' },
    { method: 'GET', url: 'https://example.test/slow.png', status: 'pending', type: 'Image' },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/Bearer|Cookie|secret/);
});

it('clears records when the debugger detaches, by the extension or by Chrome, and starts again after', async () => {
  const t = setup();
  const log = (text: string) => t.emit('Runtime.consoleAPICalled', { type: 'log', timestamp: t.tick(10), args: [{ type: 'string', value: text }] });
  await t.reads.api.attach(1); log('first session');
  await t.reads.api.detach(1);
  log('while detached');
  await t.reads.api.attach(1); log('second session');
  expect((await t.reads.handle(request('console'), signal) as any).records.map((r: any) => r.text)).toEqual(['second session']);
  t.detach(1, 'canceled_by_user');
  log('after external detach');
  // The next read attaches again: recording restarts then.
  expect((await t.reads.handle(request('console'), signal) as any).records).toEqual([]);
});

it('starts recording at the first read on a session it did not attach (worker restart, advanced turned on later)', async () => {
  const t = setup();
  t.emit('Runtime.consoleAPICalled', { type: 'log', timestamp: t.tick(10), args: [{ type: 'string', value: 'not recorded' }] });
  const reads = debugReads(t.raw, () => true, async () => true, () => t.tick(0));
  const first: any = await reads.handle(request('console'), signal);
  expect(first.records).toEqual([]);
  expect(t.sent.filter(([, method]) => method === 'Runtime.enable')).toHaveLength(1);
  t.emit('Runtime.consoleAPICalled', { type: 'warning', timestamp: t.tick(10), args: [{ type: 'string', value: 'recorded' }] });
  expect((await reads.handle(request('console'), signal) as any).records).toEqual([expect.objectContaining({ level: 'warning', text: 'recorded' })]);
});

it('is bounded: a ring of records with a dropped count, clipped text, and pages within maxChars', async () => {
  const t = setup();
  await t.reads.api.attach(1);
  for (let i = 0; i < 520; i++) t.emit('Runtime.consoleAPICalled', { type: 'log', timestamp: t.tick(1), args: [{ type: 'string', value: `message ${i} ${'x'.repeat(i === 519 ? 5000 : 10)}` }] });
  const page: any = await t.reads.handle(request('console', { maxChars: 2000 }), signal);
  expect(page).toMatchObject({ total: 500, dropped: 20, offset: 0 });
  expect(page.records[0].text).toMatch(/^message 20 /);
  expect(JSON.stringify(page.records).length).toBeLessThanOrEqual(2000);
  expect(page.nextOffset).toBe(page.records.length);
  const last: any = await t.reads.handle(request('console', { offset: 499 }), signal);
  expect(last.records).toHaveLength(1);
  expect(last.records[0].text.length).toBeLessThanOrEqual(1000);
  expect(last.nextOffset).toBeNull();
});

it("reads Chrome's accessibility tree, labelled apart from the DOM snapshot, paginated by node", async () => {
  const t = setup();
  t.setTree([
    { nodeId: '1', ignored: false, role: { value: 'RootWebArea' }, name: { value: 'Synthetic form' }, childIds: ['2', '3'] },
    { nodeId: '2', ignored: true, role: { value: 'generic' }, childIds: ['4', '5'] },
    { nodeId: '3', ignored: false, role: { value: 'heading' }, name: { value: 'Account' }, properties: [{ name: 'level', value: { value: 2 } }], childIds: ['6'] },
    { nodeId: '4', ignored: false, role: { value: 'textbox' }, name: { value: 'Name' }, value: { value: 'Kim' }, properties: [{ name: 'required', value: { value: true } }, { name: 'focusable', value: { value: true } }], childIds: [] },
    { nodeId: '5', ignored: false, role: { value: 'button' }, name: { value: 'Save' }, properties: [{ name: 'disabled', value: { value: true } }], childIds: [] },
    { nodeId: '6', ignored: false, role: { value: 'StaticText' }, name: { value: 'Account' }, childIds: [] },
  ]);
  const result: any = await t.reads.handle(request('accessibility'), signal);
  expect(t.sent.some(([, method]) => method === 'Accessibility.getFullAXTree')).toBe(true);
  expect(result.source).toBe('chrome-accessibility-tree');
  expect(result.note).toMatch(/not the DOM snapshot/);
  expect(result.text.content).toBe('- RootWebArea "Synthetic form"\n  - textbox "Name" value="Kim" required\n  - button "Save" disabled\n  - heading "Account" level=2');
  expect(JSON.stringify(result)).not.toMatch(/"ref"|s\d+f\d+e\d+/);
  const second: any = await t.reads.handle(request('accessibility', { offset: 2, maxChars: 200 }), signal);
  expect(second.text).toMatchObject({ offset: 2, totalNodes: 4, returnedNodes: 2, nextOffset: null });
  expect(second.text.content.split('\n')[0]).toBe('  - button "Save" disabled');
});

it("does not certify a QA interval if monitoring started late or a record in the interval was lost", async () => {
  const t = setup();
  const before = t.tick(10);
  t.tick(5);
  await t.reads.api.attach(1);
  expect(t.reads.summarize(1, before)).toMatchObject({ complete: false });
  const start = t.tick(1);
  expect(t.reads.summarize(1, start)).toMatchObject({ complete: true });
  for (let i = 0; i < 501; i++) {
    t.emit("Runtime.consoleAPICalled", { type: i ? "log" : "error", timestamp: t.tick(1), args: [] });
  }
  expect(t.reads.summarize(1, start)).toMatchObject({ complete: false });
  const next = t.tick(10);
  expect(t.reads.summarize(1, next)).toMatchObject({ complete: true });
  for (let i = 0; i < 501; i++) t.emit("Network.requestWillBeSent", { requestId: String(i), request: { method: "GET", url: "test" } });
  expect(t.reads.summarize(1, next)).toMatchObject({ complete: false });
});
