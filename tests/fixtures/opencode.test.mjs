import test from 'node:test';
import assert from 'node:assert/strict';
import { startOpenCodeFixture } from './opencode.mjs';

test('synthetic v1 fixture authenticates, preserves typed prompt parts and consumes pending cards exactly once', async t => {
  const fixture = await startOpenCodeFixture(); t.after(() => fixture.close());
  const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64'), 'Content-Type': 'application/json' };
  const request = async (path, method = 'GET', body) => fetch(fixture.origin + path, { headers, method, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await fetch(fixture.origin + '/global/health')).status, 401);
  assert.equal((await (await request('/global/health')).json()).version, '1.18.29');
  const session = await (await request('/session', 'POST', {})).json();
  const part = { type: 'file', mime: 'text/plain', filename: '합성.txt', url: 'data:text/plain;base64,ZmFrZQ==' };
  assert.equal((await request('/session/' + session.id + '/prompt_async', 'POST', { parts: [part] })).status, 204);
  const records = await (await request('/session/' + session.id + '/message')).json();
  assert.equal(records[0].parts[0].url, part.url);
  const question = fixture.addQuestion(session.id);
  assert.equal((await request('/question/' + question.id + '/reply', 'POST', { answers: [['파랑'], ['합성']] })).status, 200);
  assert.equal((await request('/question/' + question.id + '/reply', 'POST', { answers: [['파랑'], ['합성']] })).status, 404);
  assert.equal(fixture.state.replies.length, 1); assert.equal(fixture.state.modelsCalled, 0);
});

test('synthetic v1 fixture lists MCP servers and reconnects them as real 1.19.6 does', async t => {
  const fixture = await startOpenCodeFixture(); t.after(() => fixture.close());
  const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64') };
  const request = async (path, method = 'GET') => { const response = await fetch(fixture.origin + path, { headers, method }); return { status: response.status, body: await response.json() }; };
  fixture.state.mcp.notes = { status: 'failed', error: 'exited' };
  fixture.state.mcp.broken = { status: 'failed', error: 'exited' };
  fixture.state.mcpBroken.add('broken');
  assert.deepEqual((await request('/mcp')).body.notes, { status: 'failed', error: 'exited' });
  // Connect revives a dead process and restarts a connected one; a server that cannot start stays failed.
  assert.deepEqual(await request('/mcp/notes/connect?directory=/synthetic/workspace', 'POST'), { status: 200, body: true });
  assert.equal((await request('/mcp/browser/connect', 'POST')).status, 200);
  assert.equal((await request('/mcp/broken/connect', 'POST')).status, 200);
  const after = (await request('/mcp')).body;
  assert.deepEqual([after.notes.status, after.browser.status, after.broken.status], ['connected', 'connected', 'failed']);
  assert.equal((await request('/mcp/none/connect', 'POST')).status, 404);
  assert.deepEqual(fixture.state.mcpConnects, ['notes', 'browser', 'broken']);
  // GET /vcs is {branch, default_branch}, as measured on 1.19.6.
  assert.deepEqual((await request('/vcs')).body, { branch: 'main', default_branch: 'main' });
});

test('synthetic v1 fixture lists projects and keeps each folder\'s sessions apart, as real 1.19.6 does', async t => {
  const fixture = await startOpenCodeFixture(); t.after(() => fixture.close());
  const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + fixture.password).toString('base64'), 'Content-Type': 'application/json' };
  const request = async (path, method = 'GET', body) => (await fetch(fixture.origin + path, { headers, method, body: body ? JSON.stringify(body) : undefined })).json();
  const projects = await request('/project?directory=/synthetic/workspace');
  assert.deepEqual(projects.map(project => [project.id, project.worktree]), [['synthetic', '/synthetic/workspace'], ['synthetic-other', '/synthetic/other-project'], ['global', '/']]);
  assert.ok(projects.every(project => typeof project.time.updated === 'number' && Array.isArray(project.sandboxes)));
  const here = await request('/session?directory=/synthetic/workspace', 'POST', { title: 'here' });
  const there = await request('/session?directory=/synthetic/other-project', 'POST', { title: 'there' });
  assert.equal(there.directory, '/synthetic/other-project');
  assert.deepEqual((await request('/session?directory=/synthetic/other-project')).map(session => session.id), [there.id]);
  assert.deepEqual((await request('/session?directory=/synthetic/workspace')).map(session => session.id), [here.id]);
});
