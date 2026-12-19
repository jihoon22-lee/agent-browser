import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, isolatedEnvironment, assertResolvedConfig, parseModelCatalog, verifyFreeModel, scoreRun, stopReason, verifyOfficialPricing } from './runner-lib.mjs';
import { detectVersion, buildConfigV2, readPermittedProvider, secretsFor, createScrubber, isolatedEnvironmentV2, assertResolvedConfigV2, effectivePermissions, verifyFreeModelV2, verifyPermittedModelV2, assertNeutralPath, permissionsFor, serverName, catalogueLists, ALIAS } from './runner-v2.mjs';

const selected = 'opencode/synthetic-free';
const options = { model: selected, exe: '/mnt/c/Agent Browser 테스트/browser-bridge.exe', bridgeHome: 'C:\\Agent Browser 테스트\\home', bridgePort: 4317 };
const free = { id: 'synthetic-free', providerID: 'opencode', cost: { input: 0, output: 0, cache: { read: 0, write: 0 } }, capabilities: { toolcall: true } };

test('isolated config restricts every model, provider, agent and tool without rewriting paths', () => {
  const config = buildConfig(options);
  assert.equal(config.model, selected);
  assert.equal(config.small_model, selected);
  assert.deepEqual(config.enabled_providers, ['opencode']);
  assert.deepEqual(config.provider.opencode.whitelist, ['synthetic-free']);
  assert.deepEqual(config.mcp.browser.command, [options.exe, 'mcp']);
  assert.equal(config.mcp.browser.environment.AGENT_BROWSER_HOME, options.bridgeHome);
  assert.equal(config.permission['*'], 'deny');
});

test('all built-in and custom agent overrides use the selected model with no subagents', () => {
  const config = buildConfig(options);
  for (const name of ['build', 'plan', 'general', 'explore', 'title', 'summary', 'compaction', 'browser-test']) assert.equal(config.agent[name].model, selected);
  assert.equal(config.agent.general.disable, true);
  assert.equal(config.agent.explore.disable, true);
  assert.equal(config.subagent_depth, 0);
  assert.equal(config.permission['browser_*'], 'allow');
  assert.throws(() => buildConfig({ ...options, model: 'other/paid' }), /opencode/);
});

test('inherited config, model metadata injection and credentials cannot bypass isolation', () => {
  const env = isolatedEnvironment({ PATH: '/bin', HOME: '/real', OPENCODE_CONFIG_CONTENT: '{"model":"other/paid"}', OPENCODE_MODELS_PATH: '/fake-models', OPENCODE_API_KEY: 'do-not-copy', OPENAI_API_KEY: 'also-private', AGENT_BROWSER_HOME: 'real-home' }, '/tmp/isolated', '/tmp/isolated/config.json');
  assert.equal(env.OPENCODE_CONFIG, '/tmp/isolated/config.json');
  assert.equal(env.OPENCODE_CONFIG_CONTENT, undefined);
  assert.equal(env.OPENCODE_MODELS_PATH, undefined);
  assert.equal(env.OPENCODE_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.AGENT_BROWSER_HOME, undefined);
  assert.equal(env.HOME, '/real');
  assert.equal(env.XDG_CONFIG_HOME, '/tmp/isolated/config');
  assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, 'true');
});

test('resolved configuration detects inherited extra MCP, paid overrides and widened tools', () => {
  const config = buildConfig(options);
  assert.doesNotThrow(() => assertResolvedConfig(config, options));
  for (const mutate of [c => { c.mcp.other = { enabled: true }; }, c => { c.agent.title.model = 'other/paid'; }, c => { c.permission.bash = 'allow'; }, c => { c.provider.opencode.whitelist.push('paid'); }, c => { c.agent['browser-test'].permission.bash = 'allow'; }]) {
    const poisoned = structuredClone(config); mutate(poisoned);
    assert.throws(() => assertResolvedConfig(poisoned, options));
  }
});

test('zero price is verified for input, output, caches and every price tier, independent of model name', () => {
  assert.equal(verifyFreeModel(selected, [free]).id, 'synthetic-free');
  const missing = structuredClone(free); delete missing.cost.cache;
  const tiered = structuredClone(free); tiered.cost.tiers = [{ input: 0, output: 1, cache: { read: 0, write: 0 } }];
  for (const model of [missing, tiered, { ...free, capabilities: { toolcall: false } }, { ...free, cost: { ...free.cost, input: 1 } }]) assert.throws(() => verifyFreeModel(selected, [model]));
  assert.throws(() => verifyFreeModel(selected, []), /metadata/);
});

test('verbose catalogue parser handles brace characters inside JSON strings', () => {
  const record = { ...free, name: 'Synthetic { "test" }' };
  const raw = `${selected}\n${JSON.stringify(record, null, 2)}\n`;
  assert.deepEqual(parseModelCatalog(raw), [record]);
});

const outcome = (tool, data) => ({ ok: true, tool, delivered: true, executed: 'no', data });
const tool = (id, name, input, data, extra = {}) => ({ type: 'tool_use', part: { id, callID: id, tool: `browser_${name}`, state: { status: 'completed', input, output: JSON.stringify({ ...outcome(name, data), ...extra }) } } });
const promptSummary = { type: 'text', part: { text: '에이전트 브라우저 / 12,000원 / a | b, c' } };
const fixture = { events: [{ type: 'search', body: { q: '합성 검색어', category: '도서' } }], submitCounts: {} };
const preflight = { initialized: true, toolsListed: true, browserConnected: true };
const steps = [
  tool('a', 'browser_tabs', { action: 'attach' }, { tab: { tabId: 1 } }),
  tool('b', 'browser_tabs', { action: 'new' }, { tab: { tabId: 2, url: 'http://127.0.0.1:8790/detail.html?id=1' } }),
  tool('c', 'browser_extract', { kind: 'table' }, { rows: [['이름', '에이전트 브라우저'], ['가격', '12,000원'], ['비고', 'a | b, c']] }),
  tool('d', 'browser_tabs', { action: 'switch', tabId: 1 }, { tab: { tabId: 1 } }),
  tool('e', 'browser_tabs', { action: 'release' }, { released: true }),
  promptSummary,
];
const score = (events, log = fixture, probe = preflight) => scoreRun({ events, fixtureLog: log, preflight: probe, exitCode: 0, query: '합성 검색어', category: '도서', fixtureUrl: 'http://127.0.0.1:8790' });

test('prose never establishes communication, tool execution or model success', () => {
  const result = score([promptSummary], fixture, {});
  assert.equal(result.communication.success, false);
  assert.equal(result.tools.success, false);
  assert.equal(result.model.success, false);
});

test('model success requires ordered new tab, actual table extraction, return and matching fixture log', () => {
  assert.equal(score(steps).model.success, true);
  assert.equal(score(steps.filter(e => e.part.callID !== 'd')).model.success, false);
  assert.equal(score(steps, { events: [] }).model.success, false);
  assert.equal(score([steps[0], steps[2], steps[1], ...steps.slice(3)]).model.success, false);
  assert.equal(score([...steps.slice(0, 4), tool('away', 'browser_tabs', { action: 'switch', tabId: 2 }, { tab: { tabId: 2 } }), ...steps.slice(4)]).model.success, false);
});

test('duplicate call events do not inflate counts and executed errors stay failures', () => {
  const result = score([steps[0], steps[0], ...steps.slice(1)]);
  assert.deepEqual(result.tools, { success: true, passed: 5, total: 5 });
  const bad = tool('bad', 'browser_click', {}, {}, { ok: false, executed: 'yes', error: { code: 'EXECUTION_UNKNOWN' } });
  assert.equal(score([...steps, bad]).tools.success, false);
});

test('quota, pricing evidence and unknown model costs halt subsequent runs', () => {
  assert.match(stopReason([{ type: 'error', error: { message: 'rate limit exceeded', statusCode: 429 } }]), /quota|rate/i);
  assert.match(stopReason([{ type: 'step_finish', part: { cost: 0.001 } }]), /cost/i);
  assert.equal(stopReason([{ type: 'step_finish', part: { cost: 0 } }]), null);
});


test('official pricing verification binds exact model ID to a free row and live availability', () => {
  const html = '<table><tr><td>Synthetic Free</td><td>synthetic-free</td><td>endpoint</td></tr></table>' +
    '<table><tr><td>Synthetic Free</td><td>Free</td><td>Free</td><td>Free</td><td>-</td></tr></table>';
  const live = { data: [{ id: 'synthetic-free' }] };
  assert.equal(verifyOfficialPricing(selected, html, live).modelName, 'Synthetic Free');
  assert.throws(() => verifyOfficialPricing(selected, html, { data: [] }), /available/);
  assert.throws(() => verifyOfficialPricing(selected, html.replace('<td>Free</td>', '<td>$1</td>'), live), /free/i);
  assert.throws(() => verifyOfficialPricing(selected, html.replace('synthetic-free</td>', 'another-free</td>'), live), /mapping/);
});

test('provider access denial and generic API failures retain an actionable stop reason', () => {
  const freeTier = { type: 'error', error: { name: 'APIError', data: { message: "OpenCode's free tier can only be used from within OpenCode", statusCode: 403, responseBody: JSON.stringify({ error: { type: 'FreeTierError' } }) } } };
  assert.match(stopReason([freeTier]), /Zen free-tier access denied.*403/i);
  assert.match(stopReason([{ type: 'error', error: { name: 'APIError', data: { message: 'Provider unavailable', statusCode: 503 } } }]), /API.*503/i);
  assert.match(stopReason([{ type: 'error', error: { name: 'APIError', data: { message: 'Unauthorized', statusCode: 401 } } }]), /access denied.*401/i);
  assert.match(stopReason([{ type: 'error', error: { name: 'APIError', data: { message: 'Provider failed', statusCode: 500, responseHeaders: { 'x-request-id': 'abc429xyz' } } } }]), /API.*500/i);
  // v1 1.19.6 logs one ERROR and retries without a JSON event; v2 emits a retry event carrying the error.
  assert.match(stopReason([], 'timestamp=x level=ERROR run=r message="stream error" providerID=opencode error.error="AI_APICallError: Free usage limit reached."'), /quota|rate/i);
  assert.match(stopReason([], 'timestamp=x level=ERROR run=r message="stream error" providerID=opencode error.error="AI_APICallError: socket hang up"'), /stream error/);
  assert.equal(stopReason([], 'timestamp=x level=INFO run=r message="stream" providerID=opencode'), null);
  assert.equal(stopReason([], 'timestamp=2026-12-10T13:52:31.429Z level=INFO run=a429b message="ok"'), null);
  assert.match(stopReason([], 'APIError: status 429 Too Many Requests'), /quota|rate/i);
  assert.match(stopReason([{ type: 'retry', attempt: 2, error: { type: 'provider.transport', message: 'ECONNREFUSED' } }]), /Model\/API request failed/);
});

test('a paid model runs only with an explicit budget and receives only its own provider key', async () => {
  const { buildConfig, isolatedEnvironment, runCost } = await import('./runner-lib.mjs');
  const base = { model: 'openai/gpt-6-luna', exe: '/x/browser-bridge', bridgeHome: '/x/home', bridgePort: 1234 };
  assert.throws(() => buildConfig(base), /OpenCode Zen/);
  const config = buildConfig({ ...base, paidBudget: 1 });
  assert.deepEqual(config.enabled_providers, ['openai']);
  assert.deepEqual(config.provider, { openai: { whitelist: ['gpt-6-luna'] } });
  const env = isolatedEnvironment({ PATH: '/bin', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'other' }, '/r', '/r/c.json', 'OPENAI_API_KEY');
  assert.equal(env.OPENAI_API_KEY, 'k'); assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(isolatedEnvironment({ OPENAI_API_KEY: 'k' }, '/r', '/r/c.json').OPENAI_API_KEY, undefined);
  assert.equal(runCost([{ type: 'step_finish', part: { cost: 0.01 } }, { type: 'step_finish', part: {} }, { type: 'text' }]), 0.01);
});

// ---- OpenCode v2 and the permitted provider (synthetic values only) ----

const fakeProvider = { name: 'Synthetic Vendor', package: '@ai-sdk/openai-compatible', settings: { baseURL: 'https://llm.synthetic-vendor.test:8443/v1', apiKey: 'sk-synthetic-0123456789abcdef' }, models: { 'Synth Model 7': { name: 'Synth Seven', capabilities: { tools: true } } } };
const v2Options = { model: 'opencode/synthetic-free', exe: '/x/browser-bridge', bridgeHome: '/x/home', bridgePort: 4317 };

test('version detection maps 1.18-1.19 to v1 and 2.4-2.6 to v2, refusing everything else', () => {
  for (const v of ['1.18.29', '1.19.3', '1.19.5', '1.19.6']) assert.deepEqual(detectVersion(v + '\n'), { family: 'v1', version: v });
  assert.deepEqual(detectVersion('opencode v2.4.5'), { family: 'v2', version: '2.4.5' });
  assert.deepEqual(detectVersion('opencode v2.5.1\n'), { family: 'v2', version: '2.5.1' });
  assert.deepEqual(detectVersion('opencode v2.6.3\n'), { family: 'v2', version: '2.6.3' });
  assert.equal(detectVersion('2.4.9').family, 'v2');
  assert.throws(() => detectVersion('1.19.9'), /not a locally verified/);
  for (const bad of ['1.17.0', '2.3.9', '2.7.0', '3.0.0', 'opencode', '']) assert.throws(() => detectVersion(bad), /Unsupported|Unrecognised/);
});

test('v2 config keeps only the browser MCP server and its tools, with Code Mode on, off or default', () => {
  for (const codemode of ['on', 'off', undefined]) {
    const config = buildConfigV2({ ...v2Options, codemode });
    // Code Mode as the Bridge starts it: server agentbrowser, its guide and value results switched on by the variable.
    const name = codemode === 'on' ? 'agentbrowser' : 'browser';
    assert.equal(serverName(codemode), name);
    const server = config.mcp.servers[name];
    assert.deepEqual(Object.keys(config.mcp.servers), [name]);
    assert.deepEqual(server.command, ['/x/browser-bridge', 'mcp']);
    assert.equal(server.type, 'local'); assert.equal(server.disabled, false);
    assert.deepEqual(server.environment, codemode === 'on'
      ? { AGENT_BROWSER_HOME: '/x/home', AGENT_BROWSER_PORT: '4317', AGENT_BROWSER_CODEMODE: '1', WSLENV: 'AGENT_BROWSER_HOME/w:AGENT_BROWSER_PORT/w:AGENT_BROWSER_CODEMODE/w' }
      : { AGENT_BROWSER_HOME: '/x/home', AGENT_BROWSER_PORT: '4317', WSLENV: 'AGENT_BROWSER_HOME/w:AGENT_BROWSER_PORT/w' });
    assert.deepEqual(server.timeout, { startup: 30000, catalog: 30000, execution: 65000 });
    assert.equal(server.codemode, codemode === undefined ? undefined : codemode === 'on');
    assert.equal(Object.hasOwn(server, 'codemode'), codemode !== undefined);
    const rules = config.permissions.map(r => `${r.action}:${r.resource}:${r.effect}`);
    assert.deepEqual(rules, ['*:*:deny', `${name}_*:*:allow`, ...(codemode === 'off' ? [] : ['execute:*:allow'])]);
    assert.deepEqual(config.agents['browser-test'].permissions, config.permissions);
    for (const name of ['build', 'plan', 'general', 'explore']) assert.equal(config.agents[name].disabled, true);
    assert.equal(config.default_agent, 'browser-test');
    assert.deepEqual(config.policies, [{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'opencode', effect: 'allow' }]);
    assert.equal(config.providers, undefined);
    assert.equal(config.mcp.browser, undefined, 'no v1-shaped mcp.browser');
  }
  assert.throws(() => buildConfigV2({ ...v2Options, model: 'other/paid' }), /OpenCode Zen/);
  assert.throws(() => buildConfigV2({ ...v2Options, codemode: 'maybe' }), /codemode/);
});

test('the permitted provider block is copied once from a synthetic global config in a temporary HOME', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'runner-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'opencode.json');
  writeFileSync(path, JSON.stringify({ providers: { synthvendor: fakeProvider, other: { name: 'Other' } }, mcp: { other: { type: 'local', command: ['x'] } } }));
  const permitted = readPermittedProvider(path, 'synthvendor/Synth Model 7');
  assert.deepEqual(permitted, { id: 'synthvendor', block: fakeProvider });
  const config = buildConfigV2({ ...v2Options, model: 'synthvendor/Synth Model 7', permitted, codemode: 'off' });
  assert.deepEqual(Object.keys(config.providers), ['synthvendor']);
  assert.deepEqual(config.providers.synthvendor, fakeProvider);
  config.providers.synthvendor.settings.apiKey = 'changed';
  assert.equal(fakeProvider.settings.apiKey, 'sk-synthetic-0123456789abcdef', 'the copy is independent');
  assert.equal(config.policies[1].resource, 'synthvendor');
  assert.throws(() => buildConfigV2({ ...v2Options, model: 'opencode/x', permitted }), /permitted provider/);
  const missing = (() => { try { readPermittedProvider(path, 'absentvendor/m'); } catch (error) { return error.message; } })();
  assert.match(missing, /not configured under providers/);
  assert(!missing.includes('absentvendor'), 'refusal does not echo the id');
  assert.throws(() => readPermittedProvider(path, 'synthvendor/absent-model'), /permitted model is not configured/);
  writeFileSync(path, '{ // jsonc\n}');
  assert.throws(() => readPermittedProvider(path, 'synthvendor/Synth Model 7'), /strict JSON/);
  assert.throws(() => readPermittedProvider(join(home, 'missing.json'), 'synthvendor/Synth Model 7'), /strict JSON/);
});

test('the scrubber replaces provider id, model id, names, base URL, host and key in every encoding', () => {
  const permitted = { id: 'synthvendor', block: fakeProvider };
  const scrub = createScrubber(secretsFor(permitted, 'synthvendor/Synth Model 7'));
  const raw = [
    'model synthvendor/Synth Model 7 via https://llm.synthetic-vendor.test:8443/v1/chat with Bearer sk-synthetic-0123456789abcdef',
    JSON.stringify({ providerID: 'SynthVendor', modelID: 'Synth Model 7', name: 'Synth Seven', vendor: 'Synthetic Vendor', host: 'llm.synthetic-vendor.test' }),
    'encoded ' + encodeURIComponent('Synth Model 7') + ' and key prefix sk-synthet… tail abcdef',
  ].join('\n');
  const clean = scrub(raw);
  for (const secret of ['synthvendor', 'Synth Model 7', 'Synth%20Model%207', 'Synth Seven', 'Synthetic Vendor', 'synthetic-vendor.test', 'sk-synthet', '0123456789abcdef', 'abcdef']) assert(!clean.toLowerCase().includes(secret.toLowerCase()), 'leaked ' + secret);
  assert(clean.includes(ALIAS) && clean.includes('https://permitted.invalid') && clean.includes('[redacted-key]'));
  assert.doesNotThrow(() => JSON.parse(clean.split('\n')[1]), 'JSON stays parseable');
  assert.equal(createScrubber([])('unchanged'), 'unchanged');
});

test('v2 environment isolates HOME, TMPDIR and XDG inside the run root and inherits no credentials', () => {
  const env = isolatedEnvironmentV2({ PATH: '/bin', HOME: '/real', TMPDIR: '/real-tmp', OPENAI_API_KEY: 'x', OPENCODE_CONFIG_CONTENT: '{}', OPENCODE_SERVER_PASSWORD: 'p' }, '/r', '/r/c.json', { permitted: true });
  assert.equal(env.HOME, '/r/home'); assert.equal(env.TMPDIR, '/r/tmp'); assert.equal(env.XDG_DATA_HOME, '/r/data');
  for (const key of ['OPENAI_API_KEY', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_SERVER_PASSWORD']) assert.equal(env[key], undefined);
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, 'true');
  assert.equal(isolatedEnvironmentV2({}, '/r', '/r/c.json').OPENCODE_DISABLE_MODELS_FETCH, undefined);
  assert.throws(() => assertNeutralPath('/home/someone/projects/agent-browser/x', ['someone', 'agent-browser']), /neutral/);
  assert.doesNotThrow(() => assertNeutralPath('/tmp/run-abc123/work', ['someone', 'agent-browser']));
});

test('resolved v2 config must be our single document, with masked secrets accepted', () => {
  const permitted = { id: 'synthvendor', block: fakeProvider };
  const config = buildConfigV2({ ...v2Options, model: 'synthvendor/Synth Model 7', permitted, codemode: 'on' });
  const info = structuredClone(config); info.model = { providerID: 'synthvendor', model: 'Synth Model 7' }; info.providers.synthvendor.settings.apiKey = '***';
  const paths = { configPath: '/r/opencode.json', configDir: '/r/config-dir' };
  const sources = [{ type: 'directory', path: '/r/config-dir' }, { type: 'document', path: '/r/opencode.json', info }];
  assert.doesNotThrow(() => assertResolvedConfigV2(sources, config, paths));
  assert.throws(() => assertResolvedConfigV2([...sources, { type: 'document', path: '/home/u/.config/opencode/opencode.json', info: {} }], config, paths), /not isolated/);
  for (const mutate of [i => { i.permissions.push({ action: 'shell', resource: '*', effect: 'allow' }); }, i => { i.mcp.servers.other = { type: 'local', command: ['x'] }; }, i => { i.plugins = ['x']; }, i => { i.providers.synthvendor.settings.baseURL = 'https://elsewhere.test'; }]) {
    const poisoned = structuredClone(sources); mutate(poisoned[1].info);
    assert.throws(() => assertResolvedConfigV2(poisoned, config, paths), /differs/);
  }
});

test('effective permissions end with deny-all and browser rules; built-in trailing denies are tolerated', () => {
  const defaults = [{ action: '*', resource: '*', effect: 'allow' }, { action: 'read', resource: '*.env', effect: 'ask' }];
  const trailing = [{ action: 'browser', resource: '*', effect: 'deny' }, { action: 'skill', resource: 'browser', effect: 'deny' }];
  const agents = codemode => [{ id: 'browser-test', permissions: [...defaults, ...permissionsFor(codemode), ...permissionsFor(codemode), ...trailing] }, { id: 'title', hidden: true, permissions: [] }];
  for (const codemode of ['on', 'off', undefined]) assert.equal(effectivePermissions(agents(codemode), codemode).length, 2 + 2 * permissionsFor(codemode).length + 2);
  const widened = agents('off'); widened[0].permissions.push({ action: 'shell', resource: '*', effect: 'allow' });
  assert.throws(() => effectivePermissions(widened, 'off'), /widens/);
  assert.throws(() => effectivePermissions([...agents('off'), { id: 'build', permissions: [] }], 'off'), /Unexpected active/);
  assert.throws(() => effectivePermissions(agents('on'), 'off'), /widens|deny-all/, 'Code Mode rules while Code Mode is off');
  assert.throws(() => effectivePermissions(agents('off'), 'on'), /deny-all/);
});

test('v2 model catalogue evidence: Zen tiers all free; permitted model resolves alone with tools', () => {
  const zen = { id: 'synthetic-free', modelID: 'synthetic-free', providerID: 'opencode', capabilities: { tools: true }, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }], status: 'active' };
  assert.equal(verifyFreeModelV2('opencode/synthetic-free', [zen]).id, 'synthetic-free');
  for (const bad of [{ ...zen, cost: [] }, { ...zen, cost: [zen.cost[0], { input: 1, output: 0, cache: { read: 0, write: 0 } }] }, { ...zen, capabilities: { tools: false } }, { ...zen, status: 'deprecated' }]) assert.throws(() => verifyFreeModelV2('opencode/synthetic-free', [bad]));
  assert.throws(() => verifyFreeModelV2('opencode/synthetic-free', [zen, { ...zen, providerID: 'other', id: 'o' }]), /Another provider/);
  const permitted = { id: 'Synth Model 7', modelID: 'Synth Model 7', providerID: 'synthvendor', capabilities: { tools: true }, cost: [{ input: 1, output: 2 }] };
  const evidence = verifyPermittedModelV2('synthvendor/Synth Model 7', [permitted]);
  assert.deepEqual(evidence.model, ALIAS);
  assert(!JSON.stringify(evidence).includes('synthvendor') && !JSON.stringify(evidence).includes('Synth Model'));
  assert.throws(() => verifyPermittedModelV2('synthvendor/Synth Model 7', []), /did not resolve/);
  assert.throws(() => verifyPermittedModelV2('synthvendor/Synth Model 7', [permitted, zen]), /Another provider/);
});

test('the v2 catalogue is read again until the selected model is listed', () => {
  const partial = [{ providerID: 'other', id: 'x' }], full = [{ providerID: 'synthvendor', id: 'Synth Model 7', capabilities: { tools: true } }];
  assert.equal(catalogueLists('synthvendor/Synth Model 7', []), false);
  assert.equal(catalogueLists('synthvendor/Synth Model 7', partial), false, 'another provider loaded first');
  assert.equal(catalogueLists('synthvendor/Synth Model 7', full), true);
  assert.equal(catalogueLists('synthvendor/Synth Model 7', [{ providerID: 'synthvendor', modelID: 'Synth Model 7' }]), true);
});
