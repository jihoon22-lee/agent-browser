// Deterministic OpenCode v2 API contract check against real installed opencode v2.x.
// Run with Node 24: node --experimental-transform-types tests/integration/opencode-v2-api.mjs
// The synthetic provider returns HTTP 503; zero provider requests is asserted.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { isolatedEnvironment } from '../agent/runner-lib.mjs';
import { OpenCodeV2Adapter } from '../../extension/src/agents/opencode-v2/client.ts';

const exec = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const args = process.argv.slice(2);
const idx = args.indexOf('--opencode');
const exe = (idx >= 0 && args[idx + 1]) || join(homedir(), '.opencode', 'bin', 'opencode');
const output = new URL('../agent/results/api-v2-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '/', import.meta.url);
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'AgentBrowser-v2-api-한글 '));
const workspace = join(root, 'workspace');
await mkdir(workspace);

let providerRequests = 0;
const provider = createServer((req, res) => {
  providerRequests++;
  res.writeHead(503, { 'content-type': 'application/json' });
  res.end('{"error":"No model calls allowed in v2 API verification"}');
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));

const socket = createSocket();
await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));

const password = randomBytes(24).toString('hex');
const configPath = join(root, 'opencode.json');
const config = {
  providers: {
    fixture: {
      package: '@ai-sdk/openai-compatible',
      name: 'Synthetic v2 API fixture',
      env: ['FIXTURE_API_KEY'],
      settings: { baseURL: 'http://127.0.0.1:' + provider.address().port + '/v1' },
      models: {
        fixture: { name: 'Synthetic v2 fixture', type: 'chat', limit: { context: 4096, output: 512 } },
        hidden: { name: 'Must be excluded when disabled', type: 'chat', disabled: true },
      },
    },
  },
  model: 'fixture/fixture',
  plugins: [],
  instructions: [],
  mcp: { servers: {} },
  snapshots: { enabled: false },
  update: false,
  share: 'disabled',
  commands: {
    fixture: { template: 'Synthetic v2 command; never run in this verification.', description: 'Fixture only' },
  },
};
await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
await writeFile(join(workspace, 'opencode.json'), JSON.stringify(config), { mode: 0o600 });

const env = {
  ...isolatedEnvironment(process.env, root, configPath),
  FIXTURE_API_KEY: 'synthetic-not-a-secret',
  OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  OPENCODE_SERVER_PASSWORD: password,
  OPENCODE_SERVER_USERNAME: 'opencode',
  OPENCODE_DISABLE_MODELS_FETCH: 'true',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
  NO_PROXY: '127.0.0.1,localhost,::1',
};
for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[key];
for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_TEST_HOME', 'OPENCODE_TEST_MANAGED_CONFIG_DIR']) await mkdir(env[key], { recursive: true });
await writeFile(join(workspace, '합성 파일.txt'), 'v2 실행 환경 독립 첨부 fixture');

const summary = { platform: process.platform, startedAt: new Date().toISOString(), success: false, checks: {}, llmCalls: 0 };
let child;
let stderr = '';
const sessions = [];
let client;
let eventController;
let eventStream;
const phase = (text) => console.log('v2 API contract: ' + text);

try {
  const versionOut = (await exec(exe, ['--version'], { env, cwd: workspace })).stdout.trim();
  assert.match(versionOut, /2\.\d+\.\d+/, 'Expected OpenCode v2.x, got: ' + versionOut);
  summary.version = versionOut;

  // v2 does not accept --pure
  child = spawn(exe, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
    env,
    cwd: workspace,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-100000); });

  const origin = 'http://127.0.0.1:' + port;
  client = new OpenCodeV2Adapter({ baseUrl: origin, directory: workspace, username: 'opencode', password });

  phase('health, auth, and OpenAPI capabilities');
  let info;
  for (let i = 0; i < 300; i++) {
    try {
      info = await client.request('GET', '/api/info', { timeoutMs: 2000 });
      break;
    } catch {
      if (child.exitCode !== null) throw Error('OpenCode v2 exited before readiness: ' + stderr.slice(-500));
      await wait(100);
    }
  }
  assert.ok(info?.version?.startsWith('2.'), 'Expected v2 info.version, got: ' + JSON.stringify(info));
  summary.checks.health = info.version;
  assert.equal((await fetch(origin + '/api/info')).status, 401);
  summary.checks.authentication = true;

  const caps = await client.detectCapabilities();
  assert.equal(caps.forms, true, 'Expected v2 forms capability');
  assert.equal(caps.inbox, true, 'Expected v2 inbox capability');
  assert.equal(caps.revertStage, true, 'Expected v2 revertStage capability');
  summary.checks.capabilities = caps;

  phase('catalog, agents, commands, skills, mcp');
  let catalog;
  for (let i = 0; i < 60; i++) {
    catalog = await client.getProviderCatalog();
    if (catalog.all.some((p) => p.id === 'fixture')) break;
    await wait(150);
  }
  const fixture = catalog.all.find((p) => p.id === 'fixture');
  assert.ok(fixture, 'Fixture provider must exist in v2 catalog');
  assert.ok(fixture.models.fixture, 'Fixture model must exist');
  assert.equal(fixture.models.hidden, undefined, 'Disabled model must not appear');
  summary.checks.catalog = { providers: catalog.connected, fixtureModels: Object.keys(fixture.models) };

  const agents = await client.getAgents();
  assert.ok(agents.some((a) => a.name === 'build'), 'build agent expected');
  const commands = await client.getCommands();
  assert.ok(commands.some((c) => c.name === 'fixture'), 'fixture command expected');
  const skills = await client.getSkills();
  assert.ok(Array.isArray(skills));
  const mcp = await client.getMcpStatus();
  assert.equal(typeof mcp, 'object');
  summary.checks.agentsCommandsSkillsMcp = true;

  phase('pending forms & permissions');
  assert.deepEqual(await client.listPendingQuestions(), []);
  assert.deepEqual(await client.listPendingPermissions(), []);
  summary.checks.pendingCards = true;

  phase('session CRUD, search, instructions, and SSE');
  const session = await client.createSession({ title: '합성 v2 세션', model: { providerID: 'fixture', modelID: 'fixture' } });
  sessions.push(session.id);
  assert.equal(session.title, '합성 v2 세션');
  await client.renameSession(session.id, 'v2 이름 변경됨');
  const fetched = await client.getSession(session.id);
  assert.equal(fetched.title, 'v2 이름 변경됨');
  const listed = await client.listSessions({ search: 'v2 이름 변경됨' });
  assert.ok(listed.sessions.some((s) => s.id === session.id));
  summary.checks.sessionCrudSearch = true;

  // Test experimental instructions entry if available
  if (caps.instructions) {
    await client.putInstruction(session.id, 'agent-browser-test', '테스트 지시문');
    await client.deleteInstruction(session.id, 'agent-browser-test');
    summary.checks.instructionsEntries = true;
  }

  // Test SSE connection & session.updated event
  const events = [];
  eventController = new AbortController();
  let connected = false;
  let streamError;
  eventStream = client.events(
    (event) => events.push(event),
    (val) => { connected = val; },
    eventController.signal,
  ).catch((err) => { streamError = err; });
  for (let i = 0; i < 500 && !connected && !streamError; i++) await wait(20);
  if (streamError) throw streamError;
  assert.equal(connected, true, 'Authenticated v2 SSE startup timeout');

  await client.renameSession(session.id, 'v2 SSE 확인');
  for (let i = 0; i < 150 && !events.some((e) => e.type === 'session.renamed'); i++) await wait(20);
  eventController.abort();
  await eventStream;
  assert.ok(events.some((e) => e.type === 'session.renamed'), 'Expected session.renamed SSE event; got: ' + JSON.stringify(events.map((e) => e.type)));
  summary.checks.authenticatedSse = { types: [...new Set(events.map((e) => e.type))] };

  phase('model/agent switch, synthetic no-resume, children, diff, fork, interrupt, fs');
  await client.switchModel(session.id, { providerID: 'fixture', modelID: 'fixture' });
  await client.switchAgent(session.id, 'build');
  await client.request('POST', `/api/session/${encodeURIComponent(session.id)}/synthetic`, {
    body: { text: '합성 비실행 입력', description: 'api-check', resume: false },
  });
  const messages = await client.listMessages(session.id);
  assert.ok(Array.isArray(messages));
  assert.ok(Array.isArray(await client.listChildren(session.id)));
  assert.ok(Array.isArray(await client.getDiff(session.id)));
  await client.abortSession(session.id);

  const forked = await client.forkSession(session.id);
  sessions.push(forked.id);
  assert.notEqual(forked.id, session.id);

  const files = await client.findFiles('합성');
  assert.ok(files.some((f) => f.endsWith('합성 파일.txt')), 'v2 findFiles must find synthetic file: ' + JSON.stringify(files));
  const content = await client.readFileContent('합성 파일.txt');
  assert.ok(content.content.includes('v2 실행 환경 독립'), 'v2 readFileContent mismatch');
  summary.checks.fsAndLifecycle = { files, readOk: true };

  assert.equal(providerRequests, 0);
  summary.success = true;
} catch (error) {
  summary.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  eventController?.abort();
  await eventStream?.catch(() => {});
  if (client) {
    for (const id of sessions) await client.deleteSession(id).catch(() => {});
  }
  if (child && child.exitCode === null) {
    const exit = once(child, 'exit');
    child.kill();
    await Promise.race([exit, wait(5000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  await new Promise((resolve) => provider.close(resolve));
  summary.llmCalls = providerRequests;
  if (providerRequests) {
    summary.success = false;
    summary.error = 'A forbidden synthetic provider request was attempted';
    process.exitCode = 1;
  }
  summary.finishedAt = new Date().toISOString();
  await writeFile(new URL('summary.json', output), JSON.stringify(summary, null, 2));
  await writeFile(new URL('stderr.log', output), stderr.replaceAll(password, '[REDACTED]'));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  console.log(JSON.stringify(summary, null, 2));
}
