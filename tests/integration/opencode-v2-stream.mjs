// Real installed OpenCode v2 -> SSE -> product OpenCodeV2Adapter/workbenchReducer, with a local deterministic provider.
// Run with Node 24: node --experimental-transform-types tests/integration/opencode-v2-stream.mjs
// Zero real provider credentials or external LLM calls.
import { spawn, execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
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
import { initialWorkbench, workbenchReducer } from '../../extension/src/sidepanel/workbench-state.ts';

const exec = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { values } = parseArgs({ options: { opencode: { type: 'string' }, 'timeout-ms': { type: 'string', default: '25000' } } });
const executable = values.opencode || join(homedir(), '.opencode', 'bin', 'opencode');
const timeoutMs = Number(values['timeout-ms']);
assert.ok(Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 120000);

const output = new URL('../agent/results/stream-v2-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '/', import.meta.url);
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'AgentBrowser-v2-stream-한글 '));
const workspace = join(root, 'workspace');
await mkdir(workspace);

const chunks = ['첫째 ', '둘째 ', '완료.'];
const expectedText = chunks.join('');
const begunAt = performance.now();
const summary = {
  httpRequests: [],
  phaseTimesMs: {},
  platform: process.platform,
  startedAt: new Date().toISOString(),
  success: false,
  realLLMCalls: 0,
  syntheticProviderRequests: 0,
  checks: {},
  providerRequests: [],
  clientEvents: [],
};

let promptAt;
let providerFinishedAt;
let firstVisibleAt;
let completedVisibleAt;
let sessionID;
let state = initialWorkbench;
let child;
let client;
let eventController;
let eventStream;
let streamError;
let streamConnected = false;
let stderr = '';
const elapsed = () => (promptAt === undefined ? null : Math.round(performance.now() - promptAt));

function visible() {
  const assistants = (state.messages[sessionID] ?? []).filter((m) => m.info.role === 'assistant');
  const text = assistants.flatMap((m) => m.parts.filter((p) => p.type === 'text').map((p) => p.text ?? '')).join('');
  return {
    text,
    completed: assistants.some((m) => typeof m.info.time?.completed === 'number'),
    assistants: assistants.length,
  };
}

const recordingFetch = async (input, init) => {
  const began = performance.now();
  const response = await fetch(input, init);
  summary.httpRequests.push({
    path: new URL(String(input)).pathname,
    method: init?.method ?? 'GET',
    status: response.status,
    durationMs: Math.round(performance.now() - began),
    atMs: elapsed(),
  });
  return response;
};

const provider = createServer(async (req, res) => {
  summary.syntheticProviderRequests++;
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body || '{}');
  summary.providerRequests.push({
    path: req.url,
    method: req.method,
    model: request.model,
    stream: request.stream,
    atMs: elapsed(),
    messageCount: request.messages?.length ?? 0,
  });
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || request.model !== 'fixture' || request.stream !== true || summary.syntheticProviderRequests !== 1) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"Only one synthetic streamed chat request is allowed"}}');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  const send = (delta, finish_reason = null, usage) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-v2-synthetic-stream',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta, finish_reason }],
          ...(usage ? { usage } : {}),
        }) +
        '\n\n',
    );
  for (const [index, content] of chunks.entries()) {
    await wait(300);
    if (res.destroyed) return;
    send(index === 0 ? { role: 'assistant', content } : { content });
  }
  await wait(300);
  if (res.destroyed) return;
  send({}, 'stop', { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 });
  res.end('data: [DONE]\n\n');
  providerFinishedAt = elapsed();
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));

const socket = createSocket();
await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));

const password = randomBytes(24).toString('hex');
const configPath = join(root, 'opencode.json');
const fixtureModel = 'fixture/fixture';
const config = {
  providers: {
    fixture: {
      package: '@ai-sdk/openai-compatible',
      name: 'Synthetic v2 streaming fixture',
      env: ['FIXTURE_API_KEY'],
      settings: { baseURL: 'http://127.0.0.1:' + provider.address().port + '/v1' },
      models: {
        fixture: { name: 'Synthetic v2 fixture', type: 'chat', limit: { context: 4096, output: 512 } },
      },
    },
  },
  model: fixtureModel,
  default_agent: 'stream-fixture',
  plugins: [],
  instructions: [],
  mcp: { servers: {} },
  snapshots: { enabled: false },
  formatter: false,
  lsp: false,
  compaction: { auto: false },
  update: false,
  share: 'disabled',
  agents: {
    'stream-fixture': {
      model: fixtureModel,
      mode: 'primary',
      system: 'Return the local synthetic response; do not use tools.',
    },
    ...Object.fromEntries(['build', 'plan', 'title', 'summary', 'compaction'].map((name) => [name, { model: fixtureModel }])),
    general: { model: fixtureModel, disabled: true },
    explore: { model: fixtureModel, disabled: true },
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

try {
  const version = (await exec(executable, ['--version'], { env, cwd: workspace })).stdout.trim();
  assert.match(version, /2\.\d+\.\d+/);
  summary.version = version;
  summary.phaseTimesMs.version = Math.round(performance.now() - begunAt);

  child = spawn(executable, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
    env,
    cwd: workspace,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-100000); });

  client = new OpenCodeV2Adapter(
    { baseUrl: 'http://127.0.0.1:' + port, directory: workspace, username: 'opencode', password },
    recordingFetch,
  );

  let info;
  for (let i = 0; i < 300; i++) {
    try {
      info = await client.request('GET', '/api/info', { timeoutMs: 2000 });
      break;
    } catch {
      if (child.exitCode !== null) throw Error('Isolated OpenCode v2 exited before readiness');
      await wait(100);
    }
  }
  assert.ok(info?.version?.startsWith('2.'));
  summary.checks.health = info.version;
  summary.phaseTimesMs.health = Math.round(performance.now() - begunAt);

  await client.detectCapabilities();
  let catalog;
  for (let i = 0; i < 60; i++) {
    catalog = await client.getProviderCatalog();
    if (catalog.connected.includes('fixture')) break;
    await wait(150);
  }
  assert.ok(catalog.connected.includes('fixture'));
  summary.checks.onlyFixtureProvider = true;
  summary.phaseTimesMs.catalog = Math.round(performance.now() - begunAt);

  const session = await client.createSession({
    title: 'Synthetic v2 stream contract',
    agent: 'stream-fixture',
    model: { providerID: 'fixture', modelID: 'fixture' },
  });
  sessionID = session.id;

  eventController = new AbortController();
  eventStream = client
    .events(
      (event) => {
        summary.clientEvents.push({ atMs: elapsed(), type: event.type, durable: event.durable ?? null });
        state = workbenchReducer(state, { type: 'event', event });
        const current = visible();
        if (current.text.length > 0 && firstVisibleAt === undefined) firstVisibleAt = elapsed();
        if (current.completed && current.text === expectedText && completedVisibleAt === undefined) completedVisibleAt = elapsed();
      },
      (connected) => { streamConnected = connected; },
      eventController.signal,
    )
    .catch((error) => { streamError = error.message; });

  for (let i = 0; i < 500 && !streamConnected && !streamError; i++) await wait(20);
  assert.equal(streamConnected, true, streamError || 'v2 SSE connection timeout');
  summary.phaseTimesMs.subscribed = Math.round(performance.now() - begunAt);

  promptAt = performance.now();
  await client.sendPrompt(sessionID, {
    messageID: 'msg_' + randomBytes(16).toString('hex'),
    agent: 'stream-fixture',
    model: { providerID: 'fixture', modelID: 'fixture' },
    text: 'Return the deterministic local stream fixture.',
  });
  summary.phaseTimesMs.promptReturned = elapsed();

  for (const deadline = performance.now() + timeoutMs; performance.now() < deadline && completedVisibleAt === undefined && !streamError; ) {
    await wait(25);
  }

  const result = visible();
  summary.checks.reducer = {
    assistantCount: result.assistants,
    textLength: result.text.length,
    expectedTextLength: expectedText.length,
    textMatches: result.text === expectedText,
    completed: result.completed,
    firstVisibleAtMs: firstVisibleAt ?? null,
    completedVisibleAtMs: completedVisibleAt ?? null,
    providerFinishedAtMs: providerFinishedAt ?? null,
    visibleBeforeProviderFinished: firstVisibleAt !== undefined && providerFinishedAt !== undefined && firstVisibleAt < providerFinishedAt,
  };

  const stored = await client.listMessages(sessionID);
  const storedAssistants = stored.filter((m) => m.info.role === 'assistant');
  summary.checks.serverStorage = {
    assistantCount: storedAssistants.length,
    completedCount: storedAssistants.filter((m) => typeof m.info.time?.completed === 'number').length,
    textMatches: storedAssistants.flatMap((m) => m.parts.filter((p) => p.type === 'text').map((p) => p.text)).join('') === expectedText,
  };

  assert.equal(summary.syntheticProviderRequests, 1, 'Only one local synthetic provider request was expected');
  assert.equal(streamError, undefined);
  assert.equal(result.text, expectedText, 'v2 SSE alone must display the full assistant response without resync');
  assert.equal(result.completed, true, 'v2 SSE alone must publish completed assistant state');
  assert.equal(result.assistants, storedAssistants.length, 'Non-message v2 SSE events must not create phantom assistant messages');
  assert.equal(summary.checks.reducer.visibleBeforeProviderFinished, true, 'First text chunk must appear before provider finishes');
  summary.success = true;
} catch (error) {
  summary.error = (error instanceof Error ? error.message : String(error)).replaceAll(password, '[REDACTED]');
  process.exitCode = 1;
} finally {
  eventController?.abort();
  await eventStream?.catch(() => {});
  if (client && sessionID) await client.deleteSession(sessionID).catch(() => {});
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await Promise.race([exited, wait(5000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exited, wait(5000)]);
    }
  }
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
  summary.finishedAt = new Date().toISOString();
  summary.stderrBytes = Buffer.byteLength(stderr);
  summary.clientEventTypes = [...new Set(summary.clientEvents.map((e) => e.type))];
  await writeFile(new URL('summary.json', output), JSON.stringify(summary, null, 2));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  console.log(JSON.stringify(summary, null, 2));
}
