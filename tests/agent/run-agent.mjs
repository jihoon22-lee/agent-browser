import { spawn, execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { mkdir, mkdtemp, writeFile, readFile, access } from 'node:fs/promises';
import { rmSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfig, isolatedEnvironment, assertResolvedConfig, parseModelCatalog, verifyFreeModel, verifyPricedModel, runCost, scoreRun, stopReason, verifyOfficialPricing, parseOutcome, extractCalls, observedCodeMode } from './runner-lib.mjs';
import { detectVersion, splitModel, buildConfigV2, readPermittedProvider, secretsFor, createScrubber, isolatedEnvironmentV2, assertNeutralPath, assertResolvedConfigV2, effectivePermissions, verifyFreeModelV2, verifyPermittedModelV2, catalogueLists, ALIAS } from './runner-v2.mjs';
import { McpProbe } from './mcp-probe.mjs';
import { collectModelMetrics, scoreGoalRun, scoreTaskRun, renderModelHtml } from './metrics.mjs';
import { fetchOfficialPricing } from './pricing.mjs';
import { getTask, TASK_IDS } from './tasks/index.mjs';
import { prepareTaskTab } from './task-tab.mjs';
import { tabsOf } from './tasks/common.mjs';
import { readLiveTask, livePrompt, LIVE_SYSTEM, actionHistory, finalAnswer } from './live/live-lib.mjs';

const exec = promisify(execFile);
const usage = `Usage: run-agent.sh <provider>/<model> <runs> --exe <Bridge executable> --bridge-home <isolated home> --bridge-port <port>
       (or set AB_MODEL and pass only <runs>)
  --fixture-url http://127.0.0.1:8790  --tab-id <fixture tab>
  --opencode <installed executable>  --timeout-ms 300000
  --fixture-via-windows-node [--windows-node <interop path>]
  --price-source official|refresh (Zen: official pricing + live model list + installed metadata)
  --task-mode guided|goal (goal gives the objective without a prescribed tool sequence)
  --task <id>   An outcome-graded task from tests/agent/tasks (${TASK_IDS.join(', ')}); seed = run index.
                Replaces --task-mode. The tab is the one on the task's start page, reloaded before every run.
  --live-task <json file>  One live Online-Mind2Web task ({taskId, level, task, website}) on the tab --tab-id.
                No fixture steps and no scoring (the judge decides later). Needs v2 and the permitted provider; 1 run.
  --check-only   Verify isolated config and model evidence; do not start MCP or call an LLM.
OpenCode v1 (1.18-1.19) or v2 (2.4-2.5) is detected from --version.
  v2 only:
  --codemode on|off            Code Mode for the browser MCP server (default: off, as AgentBrowser configures v2)
  --permitted-provider <id>    Copy this one provider block from the global v2 config (or AB_PERMITTED_PROVIDER)
  --global-config <path>       Global config to copy it from (default ~/.config/opencode/opencode.json, read only)
  v1 only: --paid-budget <dollars> admits one budgeted paid openai/opencode model.
OpenCode runs in a neutral temporary folder that is deleted afterwards. Scrubbed results are saved
only under ignored tests/agent/results/; a permitted model is named ${ALIAS} there.`;

// Everything printed or written passes through `scrub`; it learns the permitted provider's values first.
let scrub = text => String(text);
const say = (...parts) => console.log(scrub(parts.join(' ')));
const live = new Set();
let tempRoot = null;
function killGroup(child, signal) {
  try { if (process.platform === 'win32') child.kill(signal); else process.kill(-child.pid, signal); } catch {}
}
/** Stops runner-started processes and deletes the run's temporary root, including the copied provider config. */
function cleanupSync() {
  for (const child of live) killGroup(child, 'SIGKILL');
  live.clear();
  // Retries cover a just-killed child that is still closing files inside the root.
  if (tempRoot) { rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); tempRoot = null; }
}
process.on('exit', cleanupSync);
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { cleanupSync(); process.exit(code); });

function argumentsForRun() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    exe: { type: 'string' }, 'bridge-home': { type: 'string' }, 'bridge-port': { type: 'string' },
    'fixture-url': { type: 'string', default: 'http://127.0.0.1:8790' }, 'tab-id': { type: 'string' },
    opencode: { type: 'string', default: join(homedir(), '.opencode', 'bin', 'opencode') },
    'timeout-ms': { type: 'string', default: '300000' }, 'check-only': { type: 'boolean', default: false },
    'fixture-via-windows-node': { type: 'boolean', default: false }, 'windows-node': { type: 'string', default: '/mnt/c/Program Files/nodejs/node.exe' },
    'price-source': { type: 'string', default: 'official' },
    'task-mode': { type: 'string', default: 'guided' },
    task: { type: 'string' },
    'live-task': { type: 'string' },
    'paid-budget': { type: 'string' },
    codemode: { type: 'string' },
    'permitted-provider': { type: 'string' },
    'global-config': { type: 'string', default: join(homedir(), '.config', 'opencode', 'opencode.json') },
    help: { type: 'boolean', default: false },
  } });
  if (values.help) { console.log(usage); process.exit(0); }
  // The model may come from the environment so a permitted id never appears on a command line.
  const fromEnv = positionals.length === 1 && process.env.AB_MODEL;
  if (positionals.length !== 2 && !fromEnv) throw new Error(usage);
  const [model, count] = fromEnv ? [process.env.AB_MODEL, positionals[0]] : positionals;
  const options = { model, runs: Number(count), exe: values.exe, bridgeHome: values['bridge-home'], bridgePort: Number(values['bridge-port']), opencode: values.opencode, timeoutMs: Number(values['timeout-ms']), checkOnly: values['check-only'], tabId: values['tab-id'] === undefined ? undefined : Number(values['tab-id']), windowsNode: values['windows-node'], fixtureViaWindows: values['fixture-via-windows-node'] };
  splitModel(model);
  options.priceSource = values['price-source'];
  options.paidBudget = values['paid-budget'] === undefined ? undefined : Number(values['paid-budget']);
  if (options.paidBudget !== undefined && !(options.paidBudget > 0 && options.paidBudget <= 2)) throw new Error('paid-budget must be more than 0 and at most 2 dollars');
  options.taskMode = values['task-mode'];
  if (!['guided', 'goal'].includes(options.taskMode)) throw new Error('task-mode must be guided or goal');
  options.task = values.task === undefined ? undefined : getTask(values.task);
  if (!['official', 'refresh'].includes(options.priceSource)) throw new Error('price-source must be official or refresh');
  options.codemode = values.codemode;
  if (options.codemode !== undefined && !['on', 'off'].includes(options.codemode)) throw new Error('codemode must be on or off');
  options.permittedProvider = values['permitted-provider'] ?? process.env.AB_PERMITTED_PROVIDER;
  if (options.permittedProvider !== undefined && splitModel(model).providerID !== options.permittedProvider) throw new Error('The model must be <permitted provider>/<model>');
  options.globalConfig = values['global-config'];
  if (!Number.isInteger(options.runs) || options.runs < 1 || options.runs > 20) throw new Error('Runs must be an integer from 1 through 20');
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 900000) throw new Error('timeout-ms must be 1000..900000');
  if (options.tabId !== undefined && (!Number.isInteger(options.tabId) || options.tabId < 0)) throw new Error('tab-id must be a nonnegative integer');
  if (!options.exe || !options.bridgeHome || !Number.isInteger(options.bridgePort) || options.bridgePort < 1 || options.bridgePort > 65535) throw new Error('Explicit Bridge executable, isolated home and port are required');
  if (values['live-task'] !== undefined) {
    // Live mode: the site is a public one in the isolated browser; only the permitted model may see it (AGENTS.md).
    if (options.task) throw new Error('--live-task and --task are exclusive');
    if (options.tabId === undefined) throw new Error('--live-task needs --tab-id');
    if (options.runs !== 1) throw new Error('--live-task runs once');
    if (options.permittedProvider === undefined) throw new Error('--live-task needs the permitted provider (--permitted-provider or AB_PERMITTED_PROVIDER)');
    let json;
    try { json = JSON.parse(readFileSync(values['live-task'], 'utf8')); } catch { throw new Error('The live task file could not be read as JSON'); }
    options.live = readLiveTask(json);
    return options;
  }
  const fixture = new URL(values['fixture-url']);
  if (fixture.protocol !== 'http:' || fixture.hostname !== '127.0.0.1' || fixture.pathname !== '/' || fixture.search || fixture.hash || fixture.username || fixture.password) throw new Error('Fixture URL must be an http://127.0.0.1:<port> origin');
  options.fixtureUrl = fixture.origin;
  return options;
}

const writeScrubbed = (path, text) => writeFile(path, scrub(text), { mode: 0o600 });
const jsonFile = (path, value) => writeScrubbed(path, JSON.stringify(value, null, 2) + '\n');

/** Runs an OpenCode CLI command as a tracked process group. Errors never quote the arguments. */
function cli(options, args, env, cwd, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(options.opencode, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    live.add(child);
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { if (stdout.length < 8 * 1024 * 1024) stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 1024 * 1024) stderr += chunk; });
    const timer = setTimeout(() => killGroup(child, 'SIGKILL'), timeoutMs);
    child.on('error', error => { clearTimeout(timer); live.delete(child); reject(new Error('OpenCode could not start: ' + error.code)); });
    child.on('close', code => {
      clearTimeout(timer); killGroup(child, 'SIGKILL'); live.delete(child);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error('OpenCode ' + args[0] + ' failed (exit ' + code + '): ' + scrub(stderr.trim().split('\n').slice(-3).join(' ')).slice(0, 400)));
    });
  });
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

/** v2 has no `models --verbose`; its catalogue loads asynchronously in a server. Start a private
 * isolated server, poll `/api/model`, then stop it. The response stays in memory only. */
async function v2Catalogue(options, env, cwd) {
  const port = await freePort(), password = randomBytes(24).toString('base64url');
  const child = spawn(options.opencode, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...env, OPENCODE_SERVER_PASSWORD: password }, cwd, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  live.add(child);
  const exited = new Promise(resolve => child.once('close', resolve));
  try {
    const auth = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
    const url = `http://127.0.0.1:${port}/api/model?location%5Bdirectory%5D=${encodeURIComponent(cwd)}`;
    let latest;
    for (const deadline = Date.now() + 60000; Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, 500));
      try {
        const response = await fetch(url, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
        const body = response.ok ? await response.json() : null;
        // A first answer can list other providers before the selected one; keep the latest and read on.
        if (Array.isArray(body?.data) && body.data.length) { latest = body.data; if (catalogueLists(options.model, latest)) return latest; }
      } catch {}
    }
    if (latest) return latest;
    throw new Error('The isolated OpenCode v2 model catalogue did not load');
  } finally {
    killGroup(child, 'SIGTERM');
    const timer = setTimeout(() => killGroup(child, 'SIGKILL'), 3000);
    await exited; clearTimeout(timer); live.delete(child);
  }
}

async function officialZenEvidence(model) {
  const pricingUrl = 'https://opencode.ai/docs/zen/';
  const modelsUrl = 'https://opencode.ai/zen/v1/models';
  const [pricingResponse, modelsResponse] = await Promise.all([fetchOfficialPricing(), fetch(modelsUrl, { signal: AbortSignal.timeout(15000), redirect: 'error' })]);
  if (!pricingResponse.ok || !modelsResponse.ok) throw new Error('Live official Zen pricing or availability could not be verified');
  return { kind: 'official-live-plus-installed-metadata', pricingUrl, modelsUrl, ...verifyOfficialPricing(model, await pricingResponse.text(), await modelsResponse.json()) };
}

async function fixtureRequest(options, endpoint, method = 'GET') {
  const url = options.fixtureUrl + endpoint;
  if (options.fixtureViaWindows) {
    const script = 'const r=await fetch(process.argv[1],{method:process.argv[2],signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error("Fixture HTTP "+r.status);console.log(JSON.stringify(await r.json()));';
    const { stdout } = await exec(options.windowsNode, ['--input-type=module', '-e', script, url, method], { timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true });
    return JSON.parse(stdout);
  }
  const response = await fetch(url, { method, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Fixture HTTP ' + response.status);
  return response.json();
}

function fixtureTab(preflight, options, page = 'search.html') {
  const data = preflight.tabs?.data;
  const tabs = Array.isArray(data) ? data : data?.tabs;
  if (!Array.isArray(tabs)) throw new Error('Browser tab list has an unknown shape');
  const matches = tabs.filter(tab => tab.url?.startsWith(options.fixtureUrl + '/' + page) && (options.tabId === undefined || tab.tabId === options.tabId));
  if (matches.length !== 1) throw new Error('Open one isolated fixture tab on ' + page + ' or select it explicitly with --tab-id');
  return matches[0].tabId;
}

/** `budgetLeft` (dollars) ends a paid run as soon as its reported cost reaches it. */
function executeAgent(options, args, env, cwd, { paid, budgetLeft }) {
  let cost = 0;
  return new Promise((resolveRun, reject) => {
    const startedAt = Date.now(), started = performance.now();
    const child = spawn(options.opencode, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    live.add(child);
    let stdout = '', stderr = '', buffer = '', stopped = null, killTimer;
    const events = [];
    const terminate = (reason) => {
      if (stopped) return;
      stopped = reason;
      killGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 3000);
    };
    const timeout = setTimeout(() => terminate('Run deadline exceeded'), options.timeoutMs);
    child.on('error', error => { clearTimeout(timeout); clearTimeout(killTimer); live.delete(child); reject(new Error('OpenCode could not start: ' + error.code)); });
    child.stdout.on('data', chunk => {
      stdout += String(chunk); buffer += String(chunk);
      for (;;) {
        const newline = buffer.indexOf('\n'); if (newline < 0) break;
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        try { const event = JSON.parse(line); events.push(event); cost += runCost([event]); const reason = stopReason([event], '', paid) ?? (paid && cost >= budgetLeft ? 'Paid budget reached' : undefined); if (reason) terminate(reason); }
        catch { terminate('OpenCode JSON output contained an invalid event'); }
      }
      if (stdout.length > 16 * 1024 * 1024) terminate('Run output exceeded 16 MiB');
    });
    child.stderr.on('data', chunk => { stderr += String(chunk); const reason = stopReason([], stderr, paid); if (reason) terminate(reason); });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timeout); clearTimeout(killTimer);
      // `--standalone` starts a private server child in the same process group.
      killGroup(child, 'SIGKILL'); live.delete(child);
      if (buffer.trim()) { try { events.push(JSON.parse(buffer)); } catch { stopped ??= 'OpenCode JSON output ended with an incomplete event'; } }
      resolveRun({ stdout, stderr, events, exitCode, signal, elapsedMs: performance.now() - started, window: { startMs: startedAt, endMs: Date.now() }, stopReason: stopped ?? stopReason(events, stderr, paid) });
    });
  });
}

/** Live tasks keep the communication and tool scores; the model outcome is left to the judge. */
function liveScores(preflight, events) {
  const calls = extractCalls(events);
  return { communication: { success: preflight?.initialized === true && preflight?.toolsListed === true && preflight?.browserConnected === true },
    tools: { success: calls.length > 0 && calls.every(call => call.success), passed: calls.filter(call => call.success).length, total: calls.length }, model: { success: null } };
}

async function main() {
  const options = argumentsForRun();
  // Read the one permitted provider block first, so that every later line can be scrubbed.
  const permitted = options.permittedProvider !== undefined ? readPermittedProvider(options.globalConfig, options.model) : undefined;
  scrub = createScrubber(secretsFor(permitted, options.model));
  const alias = permitted ? ALIAS : options.model;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
  const resultDir = fileURLToPath(new URL('./results/' + stamp + '/', import.meta.url));
  await mkdir(resultDir, { recursive: true, mode: 0o700 });
  say('Evidence directory: ' + resultDir);

  // OpenCode puts its working directory and temp folder into the model's system prompt.
  tempRoot = await mkdtemp(join(tmpdir(), 'run-'));
  // Enforced for the permitted provider, whose requests must carry no user or project names. (Zen runs keep
  // working with a Windows %TEMP% under the user profile.)
  if (permitted) assertNeutralPath(tempRoot, [userInfo().username, homedir(), 'agent-browser', 'agentbrowser', fileURLToPath(new URL('../..', import.meta.url))]);
  const workspace = join(tempRoot, 'work');
  const configPath = join(tempRoot, 'opencode.json');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const probeEnv = isolatedEnvironmentV2(process.env, tempRoot, configPath);
  const { family, version } = detectVersion((await cli(options, ['--version'], probeEnv, workspace)).stdout);
  if (family === 'v1' && (permitted || options.codemode !== undefined)) throw new Error('--permitted-provider and --codemode need OpenCode v2; v1 runs Zen free models or one budgeted paid model');
  if (family === 'v2' && options.paidBudget !== undefined && !permitted) throw new Error('--paid-budget on OpenCode v2 applies only to the permitted provider');
  // The product registers the browser server with Code Mode off (docs/opencode-v2-compatibility.md); runs measure that unless asked.
  if (family === 'v2' && options.codemode === undefined) options.codemode = 'off';

  const paid = family === 'v1' ? options.paidBudget !== undefined : Boolean(permitted);
  const budget = options.paidBudget ?? Infinity;
  const { providerID: provider } = splitModel(options.model);
  let config, env, mcpEnvironment, verifyModel;
  if (family === 'v1') {
    config = buildConfig(options);
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    env = isolatedEnvironment(process.env, tempRoot, configPath, paid && provider === 'openai' ? 'OPENAI_API_KEY' : undefined);
    for (const key of ['OPENCODE_CONFIG_DIR', 'OPENCODE_TEST_HOME', 'OPENCODE_TEST_MANAGED_CONFIG_DIR']) await mkdir(env[key], { recursive: true, mode: 0o700 });
    assertResolvedConfig(JSON.parse((await cli(options, ['debug', 'config', '--pure'], env, workspace)).stdout), options);
    mcpEnvironment = config.mcp.browser.environment;
    verifyModel = async () => {
      const args = ['models', provider, '--verbose', '--pure'];
      if (options.priceSource === 'refresh') args.push('--refresh');
      const { stdout, stderr } = await cli(options, args, env, workspace);
      if (/error|failed|unable/i.test(stderr)) throw new Error('Model metadata lookup reported a failure');
      const metadata = paid ? verifyPricedModel(options.model, parseModelCatalog(stdout)) : verifyFreeModel(options.model, parseModelCatalog(stdout));
      const source = paid ? { kind: 'installed-catalogue-paid', budgetUsd: options.paidBudget }
        : options.priceSource === 'official' ? await officialZenEvidence(options.model)
        : { kind: 'successful-installed-catalogue-refresh', command: 'opencode models opencode --verbose --refresh --pure' };
      return { model: options.model, providerID: metadata.providerID, id: metadata.id, cost: metadata.cost, capabilities: metadata.capabilities, status: metadata.status, source };
    };
  } else {
    config = buildConfigV2({ ...options, permitted });
    // The default system text names the synthetic fixture; a live task gets the same rules without it.
    if (options.live) config.agents['browser-test'].system = LIVE_SYSTEM;
    // The copied provider block lives only in this 0600 file inside the temp root.
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    env = isolatedEnvironmentV2(process.env, tempRoot, configPath, { permitted: Boolean(permitted) });
    for (const key of ['HOME', 'TMPDIR', 'OPENCODE_CONFIG_DIR', 'OPENCODE_TEST_MANAGED_CONFIG_DIR']) await mkdir(env[key], { recursive: true, mode: 0o700 });
    // Every v2 command uses --standalone: without it the CLI talks to a background service.
    assertResolvedConfigV2(JSON.parse((await cli(options, ['debug', 'config', '--standalone'], env, workspace)).stdout), config, { configPath, configDir: env.OPENCODE_CONFIG_DIR });
    const rules = effectivePermissions(JSON.parse((await cli(options, ['debug', 'agents', '--standalone'], env, workspace)).stdout), options.codemode);
    await jsonFile(join(resultDir, 'effective-permissions.json'), { agent: 'browser-test', codemode: options.codemode ?? 'default', rules });
    say('Effective browser-test rules (last match wins): ' + rules.map(rule => rule.action + ':' + rule.resource + ':' + rule.effect).join(' '));
    mcpEnvironment = config.mcp.servers.browser.environment;
    verifyModel = async () => {
      const records = await v2Catalogue(options, env, workspace);
      if (permitted) return { ...verifyPermittedModelV2(options.model, records), source: { kind: 'isolated-v2-catalogue-permitted-provider' } };
      const metadata = verifyFreeModelV2(options.model, records);
      const source = options.priceSource === 'official' ? await officialZenEvidence(options.model) : { kind: 'isolated-v2-catalogue' };
      return { model: options.model, ...metadata, source };
    };
  }
  // The evidence copy never carries the provider block, even scrubbed.
  const publicConfig = structuredClone(config);
  if (publicConfig.providers) publicConfig.providers = Object.fromEntries(Object.keys(publicConfig.providers).map(id => [id, '[permitted provider block omitted]']));
  await jsonFile(join(resultDir, 'opencode-config.json'), publicConfig);
  const recordModel = async () => { const evidence = { checkedAt: new Date().toISOString(), opencode: { family, version }, ...(await verifyModel()) }; await jsonFile(join(resultDir, 'model-metadata.json'), evidence); return evidence; };
  await recordModel();
  say(permitted ? 'Isolated v2 config and permitted tool-capable model verified: ' + alias
    : paid ? 'Isolated config and priced tool-capable model verified (budget $' + options.paidBudget + '): ' + alias
    : 'Isolated ' + family + ' config and zero-cost tool-capable model evidence verified: ' + alias);
  if (options.checkOnly) { say('Check only; no MCP or LLM process was started. ' + resultDir); return; }
  await access(options.exe);
  const mcpEnv = { ...env, ...mcpEnvironment };
  const { task, live } = options;
  const template = task || live ? null : await readFile(new URL(options.taskMode === 'goal' ? './goal-prompt.md' : './prompt.md', import.meta.url), 'utf8');
  const taskMode = live ? 'live' : task ? 'task' : options.taskMode;
  const expectedMode = family === 'v2' ? options.codemode ?? 'on' : 'off';
  const summary = { startedAt: new Date().toISOString(), model: alias, taskMode, ...(task ? { task: task.id } : {}), ...(live ? { liveTask: live.taskId } : {}), opencode: { family, version }, codemode: family === 'v2' ? options.codemode ?? 'default' : null, requestedRuns: options.runs, runs: [] };
  const saveMetrics = async () => {
    const report = { model: alias, taskMode, ...(task ? { task: task.id } : {}), opencodeVersion: version, opencodeFamily: family, codemode: summary.codemode, requestedRuns: options.runs, runs: summary.runs.map(r => ({ index: r.index, ...(task ? { seed: r.seed } : {}), success: r.scores.model.success, checks: r.scores.model.checks ?? null, ...(r.scores.model.notes ? { notes: r.scores.model.notes } : {}), observedCodeMode: r.observedCodeMode ?? null, ...(r.toolLessAttempts ? { toolLessAttempts: r.toolLessAttempts } : {}), metrics: r.metrics ?? null })) };
    await jsonFile(join(resultDir, 'metrics.json'), report);
    await writeScrubbed(join(resultDir, 'report.html'), renderModelHtml(report));
  };
  let spent = 0;
  // A task keeps its start tab across runs; tabs open before the first run are never closed.
  const taskTab = { tabId: undefined, keep: new Set() };
  for (let index = 1; index <= options.runs; index++) {
    if (index > 1) await recordModel();
    const probe = new McpProbe(options.exe, mcpEnv);
    const seed = task ? index : undefined;
    let run, preflight, preparation, params;
    try {
      preflight = await probe.initialize();
      if (!preflight.browserConnected) throw new Error('MCP initialized, but the browser is not connected');
      let tabId, prompt, query, category;
      if (live) {
        // No fixture steps: the harness opened the site in this tab and the runner only checks it is there.
        if (!tabsOf(preflight.tabs).some(tab => tab.tabId === options.tabId)) throw new Error('The live task tab is not open');
        tabId = options.tabId;
        prompt = livePrompt({ ...live, tabId });
      } else if (task) {
        if (taskTab.tabId === undefined) { taskTab.tabId = fixtureTab(preflight, options, task.startPage); taskTab.keep = new Set(tabsOf(preflight.tabs).map(tab => tab.tabId)); }
        tabId = taskTab.tabId;
        await fixtureRequest(options, '/__reset?seed=' + seed, 'POST');
        // Load the start page after the seeded reset so it shows this run's data and no state of an earlier run.
        preparation = await prepareTaskTab((name, args) => probe.call(name, args), { fixtureUrl: options.fixtureUrl, startPage: task.startPage, tabId, tabs: tabsOf(preflight.tabs), keep: taskTab.keep });
        params = task.params(seed);
        prompt = task.prompt({ fixtureUrl: options.fixtureUrl, tabId, params });
      } else {
        tabId = fixtureTab(preflight, options);
        await fixtureRequest(options, '/__reset', 'POST');
        query = '합성 검색어 ' + index;
        category = '도서';
        prompt = template.replaceAll('{{FIXTURE_URL}}', options.fixtureUrl).replaceAll('{{TAB_ID}}', String(tabId)).replaceAll('{{QUERY}}', query).replaceAll('{{CATEGORY}}', category);
      }
      const title = (live ? 'AgentBrowser live run ' : 'AgentBrowser synthetic run ') + index;
      // v2 takes the model from the isolated config, so no id is on the command line.
      // v1 logs ERROR lines so a silently retried model failure stops the run instead of reaching the deadline.
      const args = family === 'v1' ? ['run', '--pure', '--print-logs', '--log-level', 'ERROR', '--format', 'json', '--title', title, '--model', options.model, '--agent', 'browser-test', prompt]
        : ['run', '--standalone', '--format', 'json', '--title', title, '--agent', 'browser-test', prompt];
      // `opencode run` can send the prompt before it has connected the browser MCP server on a loaded
      // machine; the model then answers that it has no browser tools. Nothing was done, so the same run
      // is tried again (never a paid one), and the attempt is kept and counted.
      let toolLess = 0;
      for (;;) {
        run = await executeAgent(options, args, env, workspace, { paid, budgetLeft: budget - spent });
        if (paid || toolLess >= 2 || run.exitCode !== 0 || run.events.some(event => event.type === 'tool_use' || event.type === 'error')) break;
        toolLess++;
        await writeScrubbed(join(resultDir, 'run-' + index + '.toolless-' + toolLess + '.jsonl'), run.stdout);
      }
      await writeScrubbed(join(resultDir, 'run-' + index + '.jsonl'), run.stdout);
      await writeScrubbed(join(resultDir, 'run-' + index + '.stderr.log'), run.stderr);
      const fixtureLog = live ? null : await fixtureRequest(options, '/__log');
      const finalTabs = live ? undefined : task || options.taskMode === 'goal' ? await probe.call('browser_tabs', { action: 'list' }) : undefined;
      // A live task is judged later from its trajectory; the runner does not score it.
      const scores = live ? liveScores(preflight, run.events) : task ? scoreTaskRun({ task, params, events: run.events, fixtureLog, preflight, finalTabs, exitCode: run.exitCode, initialTabId: tabId, fixtureUrl: options.fixtureUrl, paid })
        : (options.taskMode === 'goal' ? scoreGoalRun : scoreRun)({ events: run.events, fixtureLog, preflight, exitCode: run.exitCode, query, category, fixtureUrl: options.fixtureUrl, initialTabId: tabId, finalTabs, paid });
      const sessionIds = [...new Set(run.events.map(event => event.sessionID ?? event.part?.sessionID).filter(Boolean))];
      const cost = runCost(run.events); spent += cost;
      const observed = observedCodeMode(run.events);
      const record = { index, ...(live ? { liveTask: live.taskId, actions: actionHistory(run.events), answer: finalAnswer(run.events) } : {}), ...(task ? { task: task.id, seed, preparation, finalTabs: tabsOf(finalTabs).filter(tab => tab.url?.startsWith(options.fixtureUrl + '/')).map(({ tabId, url }) => ({ tabId, url })) } : {}), exitCode: run.exitCode, signal: run.signal, stopReason: run.stopReason, window: run.window, ...(toolLess ? { toolLessAttempts: toolLess } : {}), observedCodeMode: observed, sessionIds, scores, metrics: collectModelMetrics(run.events, run.elapsedMs), costUsd: cost, spentUsd: spent };
      if (paid && spent >= budget) record.stopReason ??= 'Paid budget reached';
      // OpenCode silently falls back to native tools when Code Mode cannot run; that is not the requested measurement.
      if (observed !== 'unknown' && observed !== expectedMode) record.stopReason ??= 'Requested Code Mode ' + expectedMode + ', but the run used ' + observed;
      // Cleanup is runner work and never changes the model's scores.
      const activeOperations = new Set();
      for (const call of extractCalls(run.events)) {
        const outcome = call.outcome;
        if (outcome?.ok && outcome.operationId && !outcome.data?.released) activeOperations.add(outcome.operationId);
        if (outcome?.ok && outcome.data?.released) activeOperations.delete(outcome.operationId);
      }
      record.cleanup = [];
      for (const operationId of activeOperations) {
        try {
          const outcome = await probe.call('browser_tabs', { action: 'release', operationId });
          record.cleanup.push(outcome);
          if (!outcome.ok && outcome.error?.code !== 'OPERATION_INVALID') record.stopReason ??= 'Operation cleanup failed; stop before starting another run';
        } catch (error) {
          record.cleanup.push({ error: error.message });
          record.stopReason ??= 'Operation cleanup could not be confirmed';
        }
      }
      if (!live) await jsonFile(join(resultDir, 'run-' + index + '-fixture.json'), fixtureLog);
      await jsonFile(join(resultDir, 'run-' + index + '.json'), record);
      summary.runs.push(record);
      await jsonFile(join(resultDir, 'summary.json'), summary);
      await saveMetrics();
      say(JSON.stringify({ run: index, communication: scores.communication.success, tools: scores.tools, model: scores.model.success, observedCodeMode: observed, browserCalls: record.metrics.browserCalls }));
      if (record.stopReason || run.exitCode !== 0 || run.events.some(event => event.type === 'error')) break;
    } catch (error) {
      const metrics = run ? collectModelMetrics(run.events, run.elapsedMs) : null;
      const failed = { index, ...(live ? { liveTask: live.taskId, actions: run ? actionHistory(run.events) : [], answer: run ? finalAnswer(run.events) : '' } : {}), ...(task ? { task: task.id, seed, preparation: preparation ?? null } : {}), exitCode: run?.exitCode ?? null, stopReason: error.message, window: run?.window ?? null, metrics,
        scores: { communication: { success: preflight?.browserConnected === true }, tools: { success: false, passed: metrics ? metrics.toolCalls - metrics.failedTools : 0, total: metrics?.toolCalls ?? 0 }, model: { success: live ? null : false } } };
      await jsonFile(join(resultDir, 'run-' + index + '.json'), failed);
      summary.runs.push(failed);
      await jsonFile(join(resultDir, 'summary.json'), summary);
      await saveMetrics();
      console.error(scrub('Run ' + index + ' stopped: ' + error.message));
      break;
    } finally {
      await probe.close();
      if (probe.stderr) await writeScrubbed(join(resultDir, 'run-' + index + '-mcp.stderr.log'), probe.stderr);
    }
  }
  console.table(['communication', 'tools', 'model'].map(kind => ({ outcome: kind, passed: summary.runs.filter(run => run.scores[kind].success).length, total: summary.runs.length })));
  say('Evidence: ' + resultDir);
  // A live run has no score here; it fails only when it did not complete cleanly.
  if (summary.runs.length !== options.runs || summary.runs.some(run => live ? Boolean(run.stopReason) || run.exitCode !== 0 : !run.scores.model.success)) process.exitCode = 1;
}

main().catch(error => { console.error(scrub(error.message)); process.exitCode = 1; }).finally(cleanupSync);
