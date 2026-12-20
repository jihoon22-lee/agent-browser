import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prompts from './webjudge-prompts.mjs';
import { fill, keyPointsPrompt, imagePrompt, finalPrompt, actionHistory, parseKeyPoints, parseImageReply, parseStatus, parseThoughts, selectImages, buildJudgeConfig, judgePermissions, judgeTask, writeJudgeFile, JUDGE_PERMISSIONS } from './judge.mjs';
import { createScrubber, secretsFor } from '../runner-v2.mjs';

const run = promisify(execFile);
// Synthetic provider block, as in runner.test.mjs.
const fakeProvider = { name: 'Synthetic Vendor', package: '@ai-sdk/openai-compatible', settings: { baseURL: 'https://llm.synthetic-vendor.test:8443/v1', apiKey: 'sk-synthetic-0123456789abcdef' }, models: { 'Synth Model 7': { name: 'Synth Seven' } } };
const model = 'synthvendor/Synth Model 7';
const permitted = { id: 'synthvendor', block: fakeProvider };

test('the seven WebJudge strings are byte-identical to the Python source at the pinned commit', () => {
  const sha = text => createHash('sha256').update(text).digest('hex');
  assert.deepEqual(Object.fromEntries(Object.entries(prompts).map(([k, v]) => [k, sha(v)])), {
    KEY_POINTS_SYSTEM: 'f59402219cc586b00584fea7263a4fa93f71bf3e4d6fd43ae66f5430844cd51d',
    KEY_POINTS_PROMPT: '0a0cf959a858a9eb295675230f7826d4c759d28b40b9d7ddc3776c7c936057ab',
    IMAGE_SYSTEM: '0c15bc23bcadf384e37763aaccf601291df6c0cdab8ec763b023b7c34470dda4',
    IMAGE_PROMPT: '75cc58c21896a74c2a26a72792ea68e91e2df31239d8e02c79b3977c5f773c9e',
    FINAL_SYSTEM: 'ff67fd2ed338ab1aa571ec13efaa17ce2a459857e92a11f04b4217979a5484af',
    FINAL_PROMPT: '0002edd5e7fffc9313703e3def89401534fc77ccc82700a6866c25ccb2425171',
    FINAL_PROMPT_NO_IMAGES: '7ab5f230283267b7426b9bf8880aa5be6536cb192856d8eff72b005b4ca5bb65',
  });
});

test('prompt assembly matches the original formatting for a fixed input', () => {
  assert.equal(fill('a {x} {x} {y}', { x: '{y}', y: 'b' }), 'a {y} {y} b', 'values are not re-expanded');
  assert.equal(keyPointsPrompt('Find X.'), 'Task: Find X.');
  assert.equal(imagePrompt('Find X.', '1. A\n2. B'), '**Task**: Find X.\n\n**Key Points for Task Completion**: 1. A\n2. B\n\nThe snapshot of the web page is shown in the image.');
  const actions = actionHistory(['Open the shop', 'Search for X'], 'X costs 3', true);
  assert.equal(finalPrompt({ task: 'Find X.', keyPoints: '\n1. A', actions, thoughts: ['Shows X.', 'Shows price.'], images: 2 }),
    'User Task: Find X.\n\nKey Points: \n1. A\n\nAction History:\n1. Open the shop\n2. Search for X\n3. Final answer reported to the user: X costs 3\n\n' +
    'The potentially important snapshots of the webpage in the agent\'s trajectory and their reasons:\n1. Shows X.\n2. Shows price.');
  assert.equal(finalPrompt({ task: 'Find X.', keyPoints: '1. A', actions: ['Open'], thoughts: [], images: 0 }), 'User Task: Find X.\n\nKey Points: 1. A\n\nAction History:\n1. Open');
});

test('the final answer is appended only when enabled and present', () => {
  assert.deepEqual(actionHistory(['a'], 'done', false), ['a']);
  assert.deepEqual(actionHistory(['a'], '', true), ['a']);
  assert.deepEqual(actionHistory(['a'], ' two\nlines ', true), ['a', 'Final answer reported to the user: two lines']);
  assert.throws(() => actionHistory('a', '', true), /actions/);
});

test('key points are cut after the marker and left-stripped as in WebJudge', () => {
  assert.equal(parseKeyPoints('Sure.\n\n**Key Points**:\n  1. Search X\n\n  2. Sort by lowest'), '\n1. Search X\n2. Sort by lowest');
  assert.equal(parseKeyPoints('Key Points: 1. A\n   2. B\n'), '1. A\n2. B', 'fallback marker; a trailing newline is dropped like splitlines()');
  assert.equal(parseKeyPoints('1. only a list'), '1. only a list');
});

test('image replies: the first 1-5 after "Score", the first paragraph of the reasoning', () => {
  assert.deepEqual(parseImageReply('1. **Reasoning**: The page shows\nthe price.\n\nMore.\n2. **Score**: 4'), { score: 4, reasoning: 'The page shows the price.' });
  assert.deepEqual(parseImageReply('**Reasoning**: x\n**Score**: [5]'), { score: 5, reasoning: 'x **Score**: [5]' }, 'without a blank line the score line stays in the reasoning, as in the original');
  assert.deepEqual(parseImageReply('**Reasoning**: x\n**Score**: 0 or 9'), { score: 0, reasoning: 'x **Score**: 0 or 9', unparsed: true });
  assert.deepEqual(parseImageReply('No score given.'), { score: 0, reasoning: 'No score given.', unparsed: true });
  assert.equal(parseImageReply('Score: 2\nScore: 5').score, 2, 'only the text before the next "Score" counts');
});

test('status is success only for an explicit final success line; anything else is failure or error', () => {
  assert.equal(parseStatus('Thoughts: ok\nStatus: "success"'), 'success');
  assert.equal(parseStatus('Thoughts: ok\nstatus: Success'), 'success');
  assert.equal(parseStatus('Thoughts: ok\n**Status**: "failure"'), 'failure');
  assert.equal(parseStatus('Status: "success"\nThoughts: changed my mind\nStatus: "failure"'), 'failure', 'the last status line counts');
  assert.equal(parseThoughts('Thoughts: a\nb\nStatus: "success"'), 'a\nb');
  assert.equal(parseThoughts('**Thought**: a\n**Status**: failure'), 'a');
  assert.equal(parseThoughts('no label'), 'no label');
  for (const bad of ['Thoughts: ok\nStatus: "success" or "failure"', 'Thoughts: success', 'Status: unclear', '', 'Status: "successful"']) assert.equal(parseStatus(bad), 'error', bad);
});

test('images at or above the threshold are passed in trajectory order, at most 50', () => {
  const images = Array.from({ length: 60 }, (_, i) => ({ file: 'f' + i, score: i === 1 ? 2 : i % 7 === 0 ? 3 : 5, reasoning: i === 2 ? '' : 'r' + i }));
  const { used, thoughts } = selectImages(images);
  assert.equal(used.length, 50);
  assert.equal(used[0].file, 'f0');
  assert(!used.some(image => image.file === 'f1'));
  assert.equal(used.at(-1).file, 'f50');
  assert(!thoughts.includes(''), 'empty reasonings are dropped from the list but the image is kept');
  assert(used.some(image => image.file === 'f2'));
  assert.equal(thoughts.length, 50);
  assert.equal(selectImages(images, { threshold: 6 }).used.length, 0);
});

test('with an attach limit the final call gets the highest-scoring images, later ones first on a tie, in trajectory order', () => {
  const images = [3, 5, 4, 2, 5, 3, 4, 3].map((score, i) => ({ file: 'f' + i, score, reasoning: 'r' + i }));
  const { used, thoughts, passed } = selectImages(images, { attach: 4 });
  assert.deepEqual(used.map(image => image.file), ['f1', 'f2', 'f4', 'f6']);
  assert.equal(passed, 7);
  assert.deepEqual(thoughts, ['r0', 'r1', 'r2', 'r4', 'r5', 'r6', 'r7'], 'every passing reasoning is kept');
  assert.deepEqual(selectImages(images, { attach: 3 }).used.map(image => image.file), ['f1', 'f4', 'f6']);
  assert.deepEqual(selectImages(images, { attach: 7 }).used.map(image => image.file), ['f0', 'f1', 'f2', 'f4', 'f5', 'f6', 'f7']);
  assert.equal(selectImages(images).used.length, 7, 'no limit unless one is given');
});

test('the judge config denies every tool, carries no MCP server and only the judge agent', () => {
  const config = buildJudgeConfig({ model, permitted, system: 'S' });
  assert.equal(config.mcp, undefined);
  assert.deepEqual(config.permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
  assert.deepEqual(JUDGE_PERMISSIONS, config.permissions);
  assert.deepEqual(config.agents.judge, { mode: 'primary', description: 'WebJudge step', system: 'S', permissions: config.permissions });
  assert.deepEqual(Object.keys(config.agents).filter(id => !config.agents[id].disabled), ['judge']);
  assert.deepEqual(config.policies, [{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'synthvendor', effect: 'allow' }]);
  assert.deepEqual(config.providers, { synthvendor: fakeProvider });
  assert.notEqual(config.providers.synthvendor, fakeProvider, 'the block is a copy');
  assert.equal(config.default_agent, 'judge');
  assert.deepEqual([config.instructions, config.plugins, config.skills, config.share, config.snapshots], [[], [], [], 'disabled', false]);
  assert.throws(() => buildJudgeConfig({ model: 'other/x', permitted, system: 'S' }), /permitted provider/);
});

test('effective judge rules must end with deny-all and nothing after may allow', () => {
  const base = [{ action: '*', resource: '*', effect: 'allow' }, ...JUDGE_PERMISSIONS, { action: 'browser', resource: '*', effect: 'deny' }];
  const agents = [{ id: 'judge', hidden: false, permissions: base }, { id: 'title', hidden: true }];
  assert.deepEqual(judgePermissions(agents), base);
  assert.throws(() => judgePermissions([...agents, { id: 'build', hidden: false, permissions: [] }]), /active/);
  assert.throws(() => judgePermissions([{ id: 'judge', permissions: [...base, { action: 'read', resource: '*', effect: 'allow' }] }]), /widens/);
  assert.throws(() => judgePermissions([{ id: 'judge', permissions: [{ action: 'read', resource: '*', effect: 'allow' }] }]), /deny-all/);
});

// A stand-in `opencode` that answers each step from the isolated config it is given and echoes leaks.
const FAKE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), env = process.env;
const config = JSON.parse(fs.readFileSync(env.OPENCODE_CONFIG, 'utf8'));
const mode = process.env.FAKE_MODE || fs.readFileSync(path.join(__dirname, 'mode'), 'utf8').trim();
fs.appendFileSync(path.join(__dirname, 'calls.log'), JSON.stringify({ cwd: process.cwd(), args, home: env.HOME }) + '\\n');
if (args[0] === '--version') { console.log('opencode v2.5.1'); process.exit(0); }
if (args[0] === 'debug' && args[1] === 'config') { console.log(JSON.stringify([{ type: 'directory', path: env.OPENCODE_CONFIG_DIR }, { type: 'document', path: env.OPENCODE_CONFIG, info: config }])); process.exit(0); }
if (args[0] === 'debug' && args[1] === 'agents') { console.log(JSON.stringify([{ id: 'judge', hidden: false, permissions: [{ action: '*', resource: '*', effect: 'allow' }, ...config.agents.judge.permissions] }, { id: 'title', hidden: true }])); process.exit(0); }
const system = config.agents.judge.system, prompt = args.at(-1);
const files = args.flatMap((a, i) => a === '-f' ? [args[i + 1]] : []);
for (const file of files) if (!fs.existsSync(file)) process.exit(3);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (args[0] === 'run' && mode === 'hang') sleep(60000);
if (mode === 'partial' && files[0] === 'image-3.png') process.exit(1);
if (mode === 'image-fail' && files[0] === 'image-1.png') process.exit(1);
if (mode === 'image-fail' && files.length) sleep(300);
const limited = path.join(__dirname, 'limited');
if ((mode === 'rate-always' || (mode === 'rate-once' && !fs.existsSync(limited))) && files.length) { fs.writeFileSync(limited, '1'); console.log(JSON.stringify({ type: 'error', error: { name: 'APIError', data: { statusCode: 429, message: 'rate limit' } } })); process.exit(fs.existsSync(path.join(__dirname, 'exit-1')) ? 1 : 0); }
let text;
if (system.startsWith('You are an expert tasked')) text = '**Key Points**:\\n1. Open the item\\n2. Read the price';
else if (system.startsWith('You are an expert evaluator') && mode === 'partial') text = '**Reasoning**: original image\\n**Score**: 4';
else if (system.startsWith('You are an expert evaluator')) text = '**Reasoning**: Image ' + files.join(',') + ' via ' + config.model + '\\n**Score**: ' + (prompt.includes('Task') ? (files[0].endsWith('-2.png') ? 2 : 5) : 1);
else {
  if (mode === 'crash') { console.error('boom from ' + config.providers.synthvendor.settings.baseURL); process.exit(1); }
  if (mode === 'refused' && files.length > 2) { console.log(JSON.stringify({ type: 'error', error: { type: 'provider.invalid-request', message: 'Too many images for ' + config.providers.synthvendor.settings.baseURL, status: 400 } })); process.exit(1); }
  text = mode === 'garbled' ? 'I cannot decide.' : 'Thoughts: saw ' + files.join(',') + ' with key sk-synthetic-0123456789abcdef; answer line ' + (prompt.includes('Final answer reported to the user') ? 'present' : 'absent') + '\\nStatus: "success"';
}
console.log(JSON.stringify({ type: 'step_start', part: {} }));
console.log(JSON.stringify({ type: 'text', part: { text } }));
console.log(JSON.stringify({ type: 'step_finish', part: { cost: 0 } }));
`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'judge-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'opencode'), FAKE); chmodSync(join(bin, 'opencode'), 0o755);
  writeFileSync(join(bin, 'mode'), 'ok');
  const home = join(root, 'home'); mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
  const globalConfig = join(home, '.config', 'opencode', 'opencode.json');
  writeFileSync(globalConfig, JSON.stringify({ providers: { synthvendor: fakeProvider, other: { models: { y: {} } } } }));
  const tmp = join(root, 'tmp'); mkdirSync(tmp);
  const runDir = join(root, 'case'); mkdirSync(join(runDir, 'trajectory'), { recursive: true });
  for (const name of ['step-10.png', 'step-2.png', 'step-1.jpg']) writeFileSync(join(runDir, 'trajectory', name), 'synthetic image ' + name);
  const screenshots = ['step-1.jpg', 'step-2.png', 'step-10.png'].map(name => join(runDir, 'trajectory', name));
  return { root, bin, opencode: join(bin, 'opencode'), globalConfig, tmp, runDir, screenshots, calls: () => readFileSync(join(bin, 'calls.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}

const leaks = ['synthvendor', 'Synth Model 7', 'Synth Seven', 'Synthetic Vendor', 'synthetic-vendor.test', 'sk-synthetic', '0123456789abcdef'];
const assertClean = text => { for (const leak of leaks) assert(!text.toLowerCase().includes(leak.toLowerCase()), 'leaked ' + leak); };

test('judgeTask runs the three steps in isolated roots, scrubs the result and deletes every temp folder', async (t) => {
  const f = fixture(t);
  const result = await judgeTask({ task: 'Find the price of the item named 에이전트 브라우저.', actions: ['Open the shop', 'Open the item'], answer: '12,000원', screenshots: f.screenshots, opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', concurrency: 2, tmp: f.tmp });
  assert.equal(result.status, 'success');
  assert.equal(result.keyPoints, '\n1. Open the item\n2. Read the price');
  assert.deepEqual(result.images.map(image => [image.file, image.score]), [['step-1.jpg', 5], ['step-2.png', 2], ['step-10.png', 5]]);
  assert.deepEqual(result.used, ['step-1.jpg', 'step-10.png']);
  assert.equal(result.includeAnswer, true);
  assert.equal(result.answerIncluded, true);
  assert.equal(result.model, 'permitted/model');
  assert.match(result.thoughts, /image-1\.jpg,image-3\.png with key \[redacted-key\]; answer line present/);
  assert.equal(result.calls.length, 5);
  assertClean(JSON.stringify(result));
  assert.deepEqual(readdirSync(f.tmp), [], 'temp roots are deleted');
  const calls = f.calls();
  const runs = calls.filter(call => call.args[0] === 'run');
  assert(runs.every(call => call.args.includes('--standalone') && call.args.includes('--format') && call.args[call.args.indexOf('--agent') + 1] === 'judge'));
  assert(calls.every(call => call.args[0] === '--version' || call.args.includes('--standalone')));
  assert(runs.every(call => call.cwd.startsWith(f.tmp) && call.home.startsWith(f.tmp)));
  assert.equal(new Set(runs.map(call => call.home)).size, runs.length, 'each call has its own HOME');
  assert(runs.every(call => call.args.filter(a => a.startsWith('image-')).every(a => /^image-\d+\.(png|jpg)$/.test(a))), 'neutral attachment names');
});

test('without the answer flag the history omits it; a crashed or garbled final step is an error, never success', async (t) => {
  const f = fixture(t);
  const options = { task: 'Find X.', actions: ['Open'], answer: 'X', screenshots: f.screenshots.slice(0, 1), opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', tmp: f.tmp };
  const plain = await judgeTask({ ...options, includeAnswer: false });
  assert.match(plain.thoughts, /answer line absent/);
  assert.equal(plain.answerIncluded, false);
  writeFileSync(join(f.bin, 'mode'), 'garbled');
  const garbled = await judgeTask(options);
  assert.equal(garbled.status, 'error');
  writeFileSync(join(f.bin, 'mode'), 'crash');
  const crashed = await judgeTask(options);
  assert.equal(crashed.status, 'error');
  assert.match(crashed.error, /exit 1/);
  assertClean(JSON.stringify(crashed));
  assert.deepEqual(readdirSync(f.tmp), []);
  await assert.rejects(judgeTask({ ...options, permittedProvider: 'other' }), /permitted provider/);
});

test('a failed image call stops the remaining image calls before the temp root is deleted', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.bin, 'mode'), 'image-fail');
  const screenshots = Array.from({ length: 8 }, (_, i) => { const path = join(f.runDir, 'trajectory', 'extra-' + i + '.png'); writeFileSync(path, 'x'); return path; });
  const result = await judgeTask({ task: 'Find X.', actions: ['Open'], screenshots, opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', concurrency: 2, tmp: f.tmp });
  assert.equal(result.status, 'error');
  assert.match(result.error, /exit 1/);
  const count = f.calls().length;
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(f.calls().length, count, 'no model call starts after judgeTask returned');
  assert(f.calls().filter(call => call.args[0] === 'run').length < 8, 'remaining images are not attempted');
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('SIGTERM during a call stops the process group and deletes the temp root', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.bin, 'mode'), 'hang');
  writeFileSync(join(f.runDir, 'result.json'), JSON.stringify({ taskId: 't1', task: 'Find X.', actions: ['Open'] }));
  const cli = fileURLToPath(new URL('./judge.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, '--run', f.runDir, '--opencode', f.opencode, '--global-config', f.globalConfig], { env: { PATH: process.env.PATH, TMPDIR: f.tmp, AB_MODEL: model, AB_PERMITTED_PROVIDER: 'synthvendor' }, stdio: 'ignore' });
  const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 100 && !(existsSync(join(f.bin, 'calls.log')) && f.calls().some(call => call.args[0] === 'run')); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert(f.calls().some(call => call.args[0] === 'run'), 'the hanging model call started');
  child.kill('SIGTERM');
  assert.deepEqual(await exited, { code: 143, signal: null });
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('a provider rate limit is retried after a pause in a fresh root; a persistent one is an error', async (t) => {
  const f = fixture(t);
  const options = { task: 'Find X.', actions: ['Open'], screenshots: f.screenshots.slice(0, 1), opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', tmp: f.tmp, retryDelaysMs: [50, 50] };
  writeFileSync(join(f.bin, 'mode'), 'rate-once');
  const once = await judgeTask(options);
  assert.equal(once.status, 'success');
  const homes = f.calls().filter(call => call.args[0] === 'run').map(call => call.home);
  assert.equal(new Set(homes).size, homes.length, 'the retry runs in its own isolated root');
  assert(homes.some(home => /image-1-retry1/.test(home)));
  writeFileSync(join(f.bin, 'mode'), 'rate-always');
  const always = await judgeTask(options);
  assert.equal(always.status, 'error');
  assert.match(always.error, /rate limit/);
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('a refused request names what the provider said; an attach limit keeps the final call within it', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.bin, 'mode'), 'refused');
  const screenshots = Array.from({ length: 5 }, (_, i) => { const path = join(f.runDir, 'trajectory', 'shot-' + i + '.png'); writeFileSync(path, 'x'); return path; });
  const options = { task: 'Find X.', actions: ['Open'], screenshots, opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', concurrency: 2, tmp: f.tmp };
  const refused = await judgeTask(options);
  assert.equal(refused.status, 'error');
  assert.match(refused.error, /exit 1.*HTTP 400.*Too many images/);
  assertClean(JSON.stringify(refused));
  const limited = await judgeTask({ ...options, attachLimit: 2 });
  assert.equal(limited.status, 'success');
  assert.deepEqual(limited.used, ['shot-3.png', 'shot-4.png']);
  assert.equal(limited.passed, 4, 'the second image scores below the threshold');
  assert.equal(limited.attachLimit, 2);
  assert.match(limited.thoughts, /saw image-4\.png,image-5\.png /);
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('a rate limit reported with a failing exit code is retried too', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.bin, 'mode'), 'rate-once');
  writeFileSync(join(f.bin, 'exit-1'), '1');
  const result = await judgeTask({ task: 'Find X.', actions: ['Open'], screenshots: f.screenshots.slice(0, 1), opencode: f.opencode, globalConfig: f.globalConfig, model, permittedProvider: 'synthvendor', tmp: f.tmp, retryDelaysMs: [10] });
  assert.equal(result.status, 'success');
});

test('writeJudgeFile scrubs what it writes', (t) => {
  const f = fixture(t);
  const path = join(f.root, 'judge.json');
  writeJudgeFile(path, { thoughts: 'used ' + model + ' at https://llm.synthetic-vendor.test:8443/v1 with sk-synthetic-0123456789abcdef' }, createScrubber(secretsFor(permitted, model)));
  const text = readFileSync(path, 'utf8');
  assertClean(text);
  assert.match(text, /permitted\/model at https:\/\/permitted\.invalid with \[redacted-key\]/);
});

test('the CLI judges one result folder and writes a scrubbed judge.json next to it', async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.runDir, 'result.json'), JSON.stringify({ taskId: 't1', task: 'Find X.', actions: ['Open the shop'], answer: 'X' }));
  const cli = fileURLToPath(new URL('./judge.mjs', import.meta.url));
  const { stdout } = await run(process.execPath, [cli, '--run', f.runDir, '--opencode', f.opencode, '--global-config', f.globalConfig], { env: { PATH: process.env.PATH, TMPDIR: f.tmp, AB_MODEL: model, AB_PERMITTED_PROVIDER: 'synthvendor' } });
  assertClean(stdout);
  const text = readFileSync(join(f.runDir, 'judge.json'), 'utf8');
  assertClean(text);
  const judged = JSON.parse(text);
  assert.equal(judged.taskId, 't1');
  assert.equal(judged.status, 'success');
  assert.deepEqual(judged.images.map(image => image.file), ['step-1.jpg', 'step-2.png', 'step-10.png'], 'natural order');
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('the judge refuses metrics-only results before any model call',async t=>{
  const f=fixture(t);
  writeFileSync(join(f.runDir,'result.json'),JSON.stringify({taskId:'t1',task:'Find X.',actions:[],screenshots:[],metricsOnly:true}));
  const cli=fileURLToPath(new URL('./judge.mjs',import.meta.url));
  await assert.rejects(run(process.execPath,[cli,'--run',f.runDir,'--opencode',f.opencode,'--global-config',f.globalConfig],
    {env:{PATH:process.env.PATH,TMPDIR:f.tmp,AB_MODEL:model,AB_PERMITTED_PROVIDER:'synthvendor'}}),/metrics-only/);
  assert.equal(existsSync(join(f.bin,'calls.log')),false);
  assert.equal(existsSync(join(f.runDir,'judge.json')),false);
});

test('a resumed run submits only images recorded by the completed attempt, in capture order', async t => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('./judge.mjs', import.meta.url));
  const judge = async screenshots => {
    writeFileSync(join(f.runDir, 'result.json'), JSON.stringify({ taskId: 't1', task: 'Find X.', actions: ['Open'], screenshots }));
    await run(process.execPath, [cli, '--run', f.runDir, '--opencode', f.opencode, '--global-config', f.globalConfig],
      { env: { PATH: process.env.PATH, TMPDIR: f.tmp, AB_MODEL: model, AB_PERMITTED_PROVIDER: 'synthvendor' } });
    return JSON.parse(readFileSync(join(f.runDir, 'judge.json'), 'utf8')).images.map(i => i.file);
  };
  // The interrupted attempt left an extra frame in the same trajectory folder.
  assert.deepEqual(await judge([{ file: 'step-10.png' }, { file: 'step-1.jpg' }]), ['step-10.png', 'step-1.jpg']);
  assert.deepEqual(await judge([]), []);
  for (const invalid of [[{ file: 'missing.jpg' }], [{ file: '../step-1.jpg' }], [{ file: 'step-1.jpg' }, { file: 'step-1.jpg' }], [null]]) {
    await assert.rejects(judge(invalid), /Invalid trajectory/);
  }
  assert.deepEqual(readdirSync(f.tmp), []);
});

test('resuming a failed judgement reuses only intact replies to identical requests and always asks for a verdict', async t => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('./judge.mjs', import.meta.url));
  const output = join(f.runDir, 'judge.json');
  const attempt = async (mode, task = 'Find X.') => {
    writeFileSync(join(f.bin, 'mode'), mode);
    writeFileSync(join(f.runDir, 'result.json'), JSON.stringify({ taskId: 't1', task, actions: ['Open'] }));
    const args = [cli, '--run', f.runDir, '--opencode', f.opencode, '--global-config', f.globalConfig, '--concurrency', '1', '--resume-steps'];
    const env = { PATH: process.env.PATH, TMPDIR: f.tmp, AB_MODEL: model, AB_PERMITTED_PROVIDER: 'synthvendor' };
    const start = existsSync(join(f.bin, 'calls.log')) ? f.calls().length : 0;
    const result = await run(process.execPath, args, { env }).catch(error => error);
    assert.equal(result.code ?? 0, mode === 'ok' ? 0 : 1);
    assertClean(result.stdout);
    const text = readFileSync(output, 'utf8');
    assertClean(text);
    const calls = f.calls().slice(start);
    assert.equal(calls.filter(c => c.args[0] === 'debug').length, 2, 'isolation checked even on resume');
    return { result: JSON.parse(text), runs: calls.filter(c => c.args[0] === 'run').length };
  };
  const first = await attempt('partial');
  assert.equal(first.result.status, 'error');
  assert.equal(first.runs, 4);
  // The second image changed since the failed attempt, under its original name.
  writeFileSync(f.screenshots[1], 'changed synthetic image');
  const second = await attempt('ok');
  assert.equal(second.result.status, 'success');
  assert.equal(second.runs, 3, 'replaced image, missing image, final verdict');
  assert.deepEqual(second.result.reused, ['key-points', 'image-1.jpg']);
  assert.deepEqual(second.result.images.map(i => i.score), [4, 2, 5]);
  assert.equal(second.result.partial, undefined);

  const next = await attempt('partial');
  assert.equal(next.runs, 4, 'a completed verdict is not a checkpoint');
  next.result.partial.find(step => step.step === 'image-1.jpg').text = 'unexpected edit';
  writeFileSync(output, JSON.stringify(next.result));
  assert.equal((await attempt('partial')).runs, 2, 'edited reply and missing image');
  assert.equal((await attempt('ok', 'Find Y.')).runs, 5, 'a different prompt invalidates every step');
  await attempt('partial');
  writeFileSync(f.globalConfig, readFileSync(f.globalConfig, 'utf8') + '\n');
  assert.equal((await attempt('ok')).runs, 5, 'changing the model configuration invalidates every step');
  const redacted = await attempt('crash');
  assert.deepEqual(redacted.result.partial.map(r => r.step), ['key-points'], 'do not reuse replies that needed redaction');
  assert.equal((await attempt('ok')).runs, 4);
  assert.deepEqual(readdirSync(f.tmp), []);
});
