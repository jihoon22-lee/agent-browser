import test from 'node:test';
import assert from 'node:assert/strict';
import { startOpenCodeV2Fixture } from './opencode-v2.mjs';

const client = (fixture) => {
  const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64'), 'Content-Type': 'application/json' };
  return async (path, method = 'GET', body) => {
    const response = await fetch(fixture.origin + path, { headers, method, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
};

test('v2 fixture pages messages by cursor as real 2.4.5/2.5.1 do', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const request = client(fixture);
  const session = fixture.session({ title: 'paging' });
  for (let n = 1; n <= 400; n++) fixture.saveMessage(session.id, { id: 'msg_' + String(n).padStart(4, '0'), type: 'user', text: 'n' + n, time: { created: n } });
  const path = (query) => `/api/session/${session.id}/message?${query}`;
  // Limits outside 1-200 and a cursor with order are refused.
  assert.equal((await request(path('limit=201'))).status, 400);
  assert.equal((await request(path('limit=0'))).status, 400);
  assert.equal((await request(path('limit=50'))).body.data.length, 50);
  assert.equal((await request(path(''))).body.data.length, 50);
  const newest = (await request(path('order=desc&limit=200'))).body;
  assert.equal(newest.data[0].id, 'msg_0400');
  const withOrder = await request(path('order=desc&cursor=' + newest.cursor.next));
  assert.equal(withOrder.status, 400);
  assert.equal(withOrder.body._tag, 'InvalidCursorError');
  // Back from the newest: the last real page still carries next; the page after it is empty with both cursors null.
  const second = (await request(path('limit=200&cursor=' + newest.cursor.next))).body;
  assert.deepEqual([second.data[0].id, second.data.at(-1).id], ['msg_0200', 'msg_0001']);
  assert.ok(second.cursor.next);
  const end = (await request(path('limit=200&cursor=' + second.cursor.next))).body;
  assert.deepEqual(end, { data: [], cursor: { previous: null, next: null } });
  // previous from the newest page brings messages added later.
  fixture.saveMessage(session.id, { id: 'msg_0401', type: 'user', text: 'later', time: { created: 401 } });
  const later = (await request(path('limit=200&cursor=' + newest.cursor.previous))).body;
  assert.deepEqual(later.data.map((m) => m.id), ['msg_0401']);
  // The cursor is opaque base64url.
  assert.match(newest.cursor.next, /^[A-Za-z0-9_-]+$/);
});

test('v2 fixture sums session tokens and cost on the session, as real usage events do', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const session = fixture.session({ title: 'usage' });
  fixture.answer(session.id); fixture.answer(session.id);
  const { body } = await client(fixture)(`/api/session/${session.id}`);
  assert.deepEqual(body.data.tokens, { input: 48, output: 22, reasoning: 6, cache: { read: 16, write: 0 } });
  assert.equal(body.data.cost, 0.004);
});

test('v2 fixture reports MCP status in the real 2.4.5 shape', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const { body } = await client(fixture)('/api/mcp');
  // Measured on a real 2.4.5 server: data:[{name, status:{status}}].
  assert.deepEqual(body.data, [{ name: 'browser', status: { status: 'connected' } }]);
});

test('v2 fixture reconnects an MCP server as real 2.4.5/2.5.1 do: 204, pending then settled, 404 for an unknown name', async t => {
  const fixture = await startOpenCodeV2Fixture({ responseDelayMs: 5 }); t.after(() => fixture.close());
  const request = client(fixture);
  fixture.state.mcp.push({ name: 'broken', status: { status: 'failed', error: 'exited' } });
  fixture.state.mcpBroken.add('broken');
  // The server stays pending until the test settles it: a 5 ms timer was over before the next request
  // on a loaded CI runner (2026-12-11).
  fixture.state.mcpHeld = [];
  assert.equal((await request('/api/experimental/mcp/browser/connect?location[directory]=/synthetic/workspace-v2', 'POST')).status, 204);
  assert.equal((await request('/api/mcp')).body.data[0].status.status, 'pending');
  fixture.state.mcpHeld.shift()();
  assert.deepEqual((await request('/api/mcp')).body.data.map((item) => item.status.status), ['connected', 'failed']);
  // Without a hold the fixture settles by its own timer.
  fixture.state.mcpHeld = null;
  assert.equal((await request('/api/experimental/mcp/broken/connect', 'POST')).status, 204);
  const settled = async () => { for (let tries = 0; tries < 200; tries++) { const status = (await request('/api/mcp')).body.data[1].status; if (status.status !== 'pending') return status; await new Promise((resolve) => setTimeout(resolve, 10)); } throw new Error('still pending'); };
  assert.deepEqual(await settled(), { status: 'failed', error: 'MCP error -32000: Connection closed' });
  const unknown = await request('/api/experimental/mcp/none/connect', 'POST');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body._tag, 'McpServerNotFoundError');
  assert.deepEqual(fixture.state.mcpConnects, ['browser', 'broken']);
});

test('v2 fixture can answer the first VCS read empty, as a freshly booted 2.4.5/2.5.1 location does', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const request = client(fixture);
  fixture.state.vcsEmptyReads = 1;
  assert.deepEqual((await request('/api/vcs')).body.data, { branch: {} });
  assert.deepEqual((await request('/api/vcs')).body.data, { provider: 'git', branch: { current: 'feat/v2-preview', default: 'main' } });
});

test('v2 fixture runs automations in the real 2.4.5/2.5.1 shapes: prompt to the session, every of 1 minute or more, pause/resume/run/delete', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const request = client(fixture);
  const session = fixture.session({ title: 'automation target' });
  const base = '/api/experimental/automation';
  const create = (trigger, extra = {}) => request(base, 'POST', { name: '합성 자동화', sessionID: session.id, trigger, action: { type: 'prompt', prompt: '합성 지시' }, ...extra });
  assert.equal((await create({ type: 'every', every: '30 seconds' })).body._tag, 'InvalidRequestError');
  assert.equal((await create({ type: 'every', every: '1 minute' }, { location: { directory: fixture.directory } })).status, 400);
  assert.equal((await request(base, 'POST', { name: 'x', sessionID: 'ses_missing', trigger: { type: 'every', every: '1 minute' }, action: { type: 'prompt', prompt: 'p' } })).body._tag, 'SessionNotFoundError');
  const every = (await create({ type: 'every', every: '5 minutes' })).body.data;
  assert.match(every.id, /^aut_/);
  assert.deepEqual([every.status, every.runCount, every.sessionID, every.directory, every.action], ['active', 0, session.id, fixture.directory, { type: 'prompt', prompt: '합성 지시', to: { session: session.id } }]);
  assert.ok(every.nextDueAt > Date.now());
  const cron = (await create({ type: 'cron', cron: '0 9 * * 1-5', tz: 'Asia/Seoul' })).body.data;
  assert.equal(cron.tz, 'Asia/Seoul');
  assert.equal((await create({ type: 'at', at: '2026-10-27T09:00', tz: 'Asia/Seoul' })).status, 200);
  assert.equal((await request(`${base}?directory=${encodeURIComponent(fixture.directory)}`)).body.data.length, 3);
  assert.equal((await request(`${base}?directory=/elsewhere`)).body.data.length, 0);
  assert.equal((await request(`${base}/${every.id}/pause`, 'POST')).body.data.status, 'paused');
  assert.equal((await request(`${base}/${every.id}/resume`, 'POST')).body.data.status, 'active');
  const ran = (await request(`${base}/${every.id}/run`, 'POST')).body.data;
  assert.deepEqual([ran.runCount, ran.lastOutcome, fixture.state.automationRuns], [1, 'fired', [every.id]]);
  assert.equal((await request(`${base}/${every.id}`, 'DELETE')).status, 204);
  assert.equal((await request(`${base}/${every.id}`)).body._tag, 'AutomationNotFoundError');
  assert.equal(fixture.state.modelsCalled, 0);
});

test('v2 fixture lists projects as a bare array and places sessions only by the body location, as real 2.4.5/2.5.1 do', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const request = client(fixture);
  const projects = (await request('/api/project')).body;
  assert.ok(Array.isArray(projects));
  assert.deepEqual(projects.map((project) => [project.id, project.canonical]), [['synthetic-v2', fixture.directory], ['synthetic-v2-other', '/synthetic/other-v2']]);
  const other = '/synthetic/other-v2';
  const placed = (await request('/api/session', 'POST', { title: 'there', location: { directory: other } })).body.data;
  assert.equal(placed.location.directory, other);
  const ignored = (await request(`/api/session?location[directory]=${encodeURIComponent(other)}`, 'POST', { title: 'query only' })).body.data;
  assert.equal(ignored.location.directory, fixture.directory);
  assert.deepEqual((await request(`/api/session?parentID=null&directory=${encodeURIComponent(other)}`)).body.data.map((session) => session.id), [placed.id]);
  assert.deepEqual((await request(`/api/session?parentID=null&directory=${encodeURIComponent(fixture.directory)}`)).body.data.map((session) => session.id), [ignored.id]);
});

test('v2 fixture lists custom commands, can load them late as real 2.4.5/2.5.1 do, and refuses unknown names', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const request = client(fixture);
  const names = async () => (await request('/api/command')).body.data.map((c) => c.name);
  const all = ['init', 'review', 'goal', 'command-v2', 'file-v2'];
  assert.deepEqual(await names(), all);
  // Opt-in boot: built-ins first, the rest after the delay, announced by command.updated.
  const events = await fetch(fixture.origin + '/api/event', { headers: { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64') } });
  const reader = events.body.getReader(); t.after(() => reader.cancel());
  fixture.state.commandLoad = { delayMs: 150 };
  assert.deepEqual(await names(), ['init', 'review', 'goal']);
  let seen = '';
  while (!seen.includes('"command.updated"')) seen += new TextDecoder().decode((await reader.read()).value);
  assert.deepEqual(await names(), all);
  const session = fixture.session({ title: 'commands' });
  for (const name of ['command-v2', 'file-v2', 'review']) {
    assert.equal((await request(`/api/session/${session.id}/command`, 'POST', { name, text: '' })).status, 204, name);
  }
  const unknown = await request(`/api/session/${session.id}/command`, 'POST', { name: 'nosuchcmd', text: '' });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { _tag: 'CommandNotFoundError', command: 'nosuchcmd', message: 'Command not found: nosuchcmd' });
});

test('v2 fixture writes project files as real 2.4.5/2.5.1 do: raw octet-stream only, read back, then listed with an event', async t => {
  const fixture = await startOpenCodeV2Fixture(); t.after(() => fixture.close());
  const auth = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64') };
  const folder = encodeURIComponent(fixture.directory);
  const write = (rel, text, type = 'application/octet-stream', dir = folder) => fetch(`${fixture.origin}/api/experimental/fs/write?location[directory]=${dir}&path=${encodeURIComponent(rel)}`, { method: 'POST', headers: { ...auth, 'Content-Type': type }, body: text });
  const read = (rel) => fetch(`${fixture.origin}/api/fs/read/${rel}?location[directory]=${folder}`, { headers: auth });
  const missing = await read('.opencode/command/weekly.md');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json())._tag, 'FileNotFoundError');
  assert.equal((await write('.opencode/command/weekly.md', '{"x":1}', 'application/json')).status, 415);
  const events = await fetch(fixture.origin + '/api/event', { headers: auth });
  const reader = events.body.getReader(); t.after(() => reader.cancel());
  const text = '---\ndescription: "주간 보고"\n---\n이번 주 정리\n';
  const written = await write('.opencode/command/weekly.md', text);
  assert.equal(written.status, 200);
  assert.deepEqual(await written.json(), { location: { directory: fixture.directory }, data: { path: `${fixture.directory}/.opencode/command/weekly.md` } });
  assert.equal(await (await read('.opencode/command/weekly.md')).text(), text);
  const request = fixture.state.requests.findLast((item) => item.path === '/api/experimental/fs/write');
  assert.deepEqual([request.contentType, request.body, request.query.path], ['application/octet-stream', text, '.opencode/command/weekly.md']);
  let seen = '';
  while (!seen.includes('"command.updated"')) seen += new TextDecoder().decode((await reader.read()).value);
  const listed = (await (await fetch(fixture.origin + '/api/command', { headers: auth })).json()).data.find((command) => command.name === 'weekly');
  assert.deepEqual([listed.description, listed.template], ['주간 보고', '이번 주 정리\n']);
  await write('.opencode/skill/page-check/SKILL.md', '---\nname: "page-check"\ndescription: "페이지 점검"\n---\n점검한다\n', 'application/octet-stream', encodeURIComponent('/synthetic/other-v2'));
  assert.ok(fixture.state.files.has('/synthetic/other-v2/.opencode/skill/page-check/SKILL.md'));
  while (!seen.includes('"skill.updated"')) seen += new TextDecoder().decode((await reader.read()).value);
  const skill = (await (await fetch(fixture.origin + '/api/skill', { headers: auth })).json()).data.find((item) => item.name === 'page-check');
  assert.equal(skill.description, '페이지 점검');
});
