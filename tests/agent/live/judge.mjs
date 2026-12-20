// WebJudge (Online-Mind2Web) on the permitted model through isolated OpenCode v2 runs.
// Steps, prompts, parsing, threshold and image limit follow src/methods/webjudge_online_mind2web.py
// (OSU-NLP-Group/Online-Mind2Web, commit 0e00e251cd32ac8f6aa9d08d9e3474b63bd02330, MIT License).
// The one difference is ATTACH_LIMIT below.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { mkdir, mkdtemp, writeFile, copyFile, rm, readFile, readdir, stat } from 'node:fs/promises';
import { rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join, extname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectVersion, splitModel, readPermittedProvider, secretsFor, createScrubber, isolatedEnvironmentV2, assertNeutralPath, assertResolvedConfigV2, ALIAS } from '../runner-v2.mjs';
import { stopReason } from '../runner-lib.mjs';
import { KEY_POINTS_SYSTEM, KEY_POINTS_PROMPT, IMAGE_SYSTEM, IMAGE_PROMPT, FINAL_SYSTEM, FINAL_PROMPT, FINAL_PROMPT_NO_IMAGES } from './webjudge-prompts.mjs';

export const SCORE_THRESHOLD = 3;
export const MAX_IMAGE = 50;
// Not from WebJudge: the permitted model refuses a request with more than 8 images (HTTP 400, measured
// 2026-12-11: 8 pass, 9 fail), so the final call attaches at most this many. Every passing reasoning stays.
export const ATTACH_LIMIT = 8;
export const SOURCE = { repo: 'https://github.com/OSU-NLP-Group/Online-Mind2Web', file: 'src/methods/webjudge_online_mind2web.py', commit: '0e00e251cd32ac8f6aa9d08d9e3474b63bd02330', license: 'MIT' };
export const JUDGE_PERMISSIONS = [{ action: '*', resource: '*', effect: 'deny' }];

// ---- prompts and parsing (pure) ----

/** Python `str.format` for `{name}` fields; substituted values are never expanded again. */
export const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
const numbered = items => items.map((item, i) => (i + 1) + '. ' + item).join('\n');
export const keyPointsPrompt = task => fill(KEY_POINTS_PROMPT, { task });
export const imagePrompt = (task, keyPoints) => fill(IMAGE_PROMPT, { task, key_points: keyPoints });
/** `images` is the number of screenshots attached; with none the snapshot section is left out. */
export const finalPrompt = ({ task, keyPoints, actions, thoughts, images }) =>
  fill(images ? FINAL_PROMPT : FINAL_PROMPT_NO_IMAGES, { task, key_points: keyPoints, last_actions: numbered(actions), thoughts: numbered(thoughts) });

/** Our agents answer in text; with `includeAnswer` the answer becomes the last action line. */
export function actionHistory(actions, answer, includeAnswer = true) {
  if (!Array.isArray(actions) || !actions.every(action => typeof action === 'string')) throw new Error('actions must be a list of strings');
  const line = typeof answer === 'string' ? answer.replace(/\s+/g, ' ').trim() : '';
  return includeAnswer && line ? [...actions, 'Final answer reported to the user: ' + line] : [...actions];
}

// Python `str.splitlines()` (a trailing line break adds no empty line).
const splitlines = text => { const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/); if (lines.at(-1) === '') lines.pop(); return lines; };
const lstripLines = text => splitlines(text).map(line => line.trimStart()).join('\n');

export function parseKeyPoints(reply) {
  const text = reply.replaceAll('\n\n', '\n');
  const parts = text.split('**Key Points**:');
  return lstripLines(parts.length > 1 ? parts[1] : text.split('Key Points:').at(-1));
}

/** First 1-5 between the first and second "Score"; reasoning is the first paragraph after the last marker. */
export function parseImageReply(reply) {
  const reasoning = reply.split('**Reasoning**:').at(-1).trim().split('\n\n')[0].replaceAll('\n', ' ');
  const parts = reply.split('Score');
  const digit = parts.length > 1 ? /[1-5]/.exec(parts[1]) : null;
  return digit ? { score: Number(digit[0]), reasoning } : { score: 0, reasoning, unparsed: true };
}

/** The last `Status:` line decides; only a bare success or failure counts. Anything else is an error. */
const STATUS_LINE = /^[\s*#>-]*status[\s*]*:/i;
export function parseStatus(reply) {
  const lines = String(reply).split(/\r?\n/).filter(line => STATUS_LINE.test(line));
  if (!lines.length) return 'error';
  const value = lines.at(-1).replace(STATUS_LINE, '').replace(/["'*`.\s]/g, '').toLowerCase();
  return value === 'success' || value === 'failure' ? value : 'error';
}

/** The reply without its status lines and its leading `Thoughts:` label. */
export const parseThoughts = reply => String(reply).split(/\r?\n/).filter(line => !STATUS_LINE.test(line)).join('\n').trim().replace(/^[\s*#]*thoughts?[\s*]*:\s*/i, '').trim();

/** Images scoring >= threshold in trajectory order, the first `max`; non-empty reasonings likewise.
 * With `attach` below their number, `used` is the `attach` highest-scoring of them (the later image wins a
 * tie, as the end of a trajectory shows the outcome), still in trajectory order. */
export function selectImages(images, { threshold = SCORE_THRESHOLD, max = MAX_IMAGE, attach = max } = {}) {
  const passed = images.filter(image => image.score >= threshold);
  const kept = passed.slice(0, max);
  const best = new Set(kept.map((image, at) => ({ image, at })).sort((a, b) => b.image.score - a.image.score || b.at - a.at).slice(0, attach).map(entry => entry.image));
  return { used: kept.filter(image => best.has(image)), thoughts: passed.map(image => image.reasoning).filter(Boolean).slice(0, max), passed: passed.length };
}

// ---- isolated configuration ----

/** One step's isolated config: the copied provider only, deny-all, no MCP, only the `judge` agent. */
export function buildJudgeConfig({ model, permitted, system }) {
  const { providerID } = splitModel(model);
  if (!permitted || permitted.id !== providerID) throw new Error('The model must belong to the permitted provider');
  return {
    $schema: 'https://opencode.ai/config.json',
    model, default_agent: 'judge', share: 'disabled', update: 'disable', automations: false,
    snapshots: false, formatter: false, lsp: false, instructions: [], plugins: [], skills: [],
    compaction: { auto: false },
    providers: { [permitted.id]: structuredClone(permitted.block) },
    policies: [{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: providerID, effect: 'allow' }],
    permissions: structuredClone(JUDGE_PERMISSIONS),
    agents: {
      judge: { mode: 'primary', description: 'WebJudge step', system, permissions: structuredClone(JUDGE_PERMISSIONS) },
      build: { disabled: true }, plan: { disabled: true }, general: { disabled: true }, explore: { disabled: true },
    },
  };
}

/** `debug agents --standalone`: `judge` is the only selectable agent and ends with deny-all. */
export function judgePermissions(agents) {
  if (!Array.isArray(agents)) throw new Error('OpenCode v2 agent list has an unknown shape');
  const visible = agents.filter(agent => !agent.hidden && agent.disabled !== true).map(agent => agent.id);
  if (visible.length !== 1 || visible[0] !== 'judge') throw new Error('Unexpected active OpenCode v2 agent: ' + visible.filter(id => id !== 'judge').join(', '));
  const rules = agents.find(agent => agent.id === 'judge').permissions ?? [];
  const at = rules.findLastIndex(rule => rule.action === '*' && rule.resource === '*' && rule.effect === 'deny');
  if (at < 0) throw new Error('The judge agent does not end with the isolated deny-all rule');
  if (rules.slice(at + 1).some(rule => rule.effect !== 'deny')) throw new Error('A rule after deny-all widens the judge agent');
  return rules;
}

// ---- processes and temp roots (one registry, handlers installed once) ----

const live = new Set(), roots = new Set();
let installed = false;
const killGroup = (child, signal) => { try { if (process.platform === 'win32') child.kill(signal); else process.kill(-child.pid, signal); } catch {} };
function cleanupSync() {
  for (const child of live) killGroup(child, 'SIGKILL');
  live.clear();
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  roots.clear();
}
function install() {
  if (installed) return;
  installed = true;
  process.on('exit', cleanupSync);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { cleanupSync(); if (process.listenerCount(signal) === 1) process.exit(code); });
}

/** What a failed `run` said in its JSON events: the kind of failure and the provider's own message. */
function reportedFailure(stdout) {
  for (const line of stdout.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const reason = event && typeof event === 'object' ? stopReason([event], '', true) : null;
    if (!reason) continue;
    const said = [event.error?.message, event.error?.data?.message].find(value => typeof value === 'string' && value.trim());
    return reason + (said ? ': ' + said.replace(/\s+/g, ' ').trim().slice(0, 300) : '');
  }
  return '';
}

/** One OpenCode command as a tracked process group; JSON events are parsed for `run`. */
function opencodeCommand(opencode, args, env, cwd, timeoutMs) {
  return new Promise((resolveRun, reject) => {
    const started = performance.now();
    const child = spawn(opencode, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    live.add(child);
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', chunk => { if (stdout.length < 16 * 1024 * 1024) stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 1024 * 1024) stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; killGroup(child, 'SIGKILL'); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); live.delete(child); reject(new Error('OpenCode could not start: ' + error.code)); });
    child.on('close', code => {
      clearTimeout(timer);
      // `--standalone` starts a private server child in the same process group.
      killGroup(child, 'SIGKILL'); live.delete(child);
      const ms = Math.round(performance.now() - started);
      if (timedOut) return reject(new Error('OpenCode ' + args[0] + ' exceeded ' + timeoutMs + ' ms'));
      if (code !== 0) return reject(new Error('OpenCode ' + args[0] + ' failed (exit ' + code + '): ' + (reportedFailure(stdout) || stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400))));
      resolveRun({ stdout, stderr, ms });
    });
  });
}

/** A fresh HOME/XDG/workspace under the task's root, with this step's config and attachments. */
async function prepare(root, name, config, files) {
  const dir = join(root, name), configPath = join(dir, 'opencode.json'), work = join(dir, 'work');
  const env = isolatedEnvironmentV2(process.env, dir, configPath, { permitted: true });
  for (const path of [work, env.HOME, env.TMPDIR, env.OPENCODE_CONFIG_DIR, env.OPENCODE_TEST_MANAGED_CONFIG_DIR]) await mkdir(path, { recursive: true, mode: 0o700 });
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  for (const file of files) await copyFile(file.source, join(work, file.name));
  return { env, work, configPath };
}

const ARG_LIMIT = 120 * 1024;
const RATE_LIMITED = /rate limit|HTTP 429/i;
/** A provider rate limit (shared model, other measurements running) waits and retries in a fresh isolated root;
 * any other failure, or a limit that persists, fails the task as `error`. */
async function ask({ retryDelaysMs = [30000, 60000, 120000], ...call }) {
  for (let attempt = 0; ; attempt++) {
    try { return await askOnce({ ...call, name: attempt ? call.name + '-retry' + attempt : call.name }); }
    catch (error) {
      if (!RATE_LIMITED.test(error.message) || attempt >= retryDelaysMs.length) throw error;
      await new Promise(resolve => setTimeout(resolve, retryDelaysMs[attempt]));
    }
  }
}

async function askOnce({ opencode, root, name, config, prompt, files = [], timeoutMs }) {
  if (Buffer.byteLength(prompt) > ARG_LIMIT) throw new Error('The ' + name + ' prompt exceeds the command-line limit');
  const { env, work } = await prepare(root, name, config, files);
  const args = ['run', '--standalone', '--format', 'json', '--title', 'judge', '--agent', 'judge', ...files.flatMap(file => ['-f', file.name]), prompt];
  const { stdout, stderr, ms } = await opencodeCommand(opencode, args, env, work, timeoutMs);
  const events = [];
  for (const line of stdout.split('\n')) if (line.trim()) { try { events.push(JSON.parse(line)); } catch { throw new Error('OpenCode JSON output contained an invalid event'); } }
  const reason = stopReason(events, stderr, true);
  if (reason) throw new Error(reason);
  const text = events.filter(event => event.type === 'text').map(event => event.part?.text ?? '').join('\n').trim();
  if (!text) throw new Error('The ' + name + ' step returned no text');
  return { text, ms };
}

async function verify({ opencode, root, config, timeoutMs }) {
  const { env, work, configPath } = await prepare(root, 'verify', config, []);
  const { family, version } = detectVersion((await opencodeCommand(opencode, ['--version'], env, work, timeoutMs)).stdout);
  if (family !== 'v2') throw new Error('The judge needs OpenCode v2');
  assertResolvedConfigV2(JSON.parse((await opencodeCommand(opencode, ['debug', 'config', '--standalone'], env, work, timeoutMs)).stdout), config, { configPath, configDir: env.OPENCODE_CONFIG_DIR });
  judgePermissions(JSON.parse((await opencodeCommand(opencode, ['debug', 'agents', '--standalone'], env, work, timeoutMs)).stdout));
  return version;
}

/** Bounded concurrency. After the first failure no new item starts, and it rethrows only once
 * every running item has settled, so cleanup never races a call that is still writing. */
async function pool(items, limit, work) {
  const out = new Array(items.length);
  let next = 0, failure = null;
  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try { out[i] = await work(items[i], i); } catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
  return out;
}

const scrubDeep = (value, scrub) => typeof value === 'string' ? scrub(value) : Array.isArray(value) ? value.map(v => scrubDeep(v, scrub)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, scrub)])) : value;

/**
 * Judges one trajectory. `screenshots` are file paths in trajectory order; `actions` are strings.
 * Returns `{ status: 'success'|'failure'|'error', thoughts, keyPoints, images, used, ... }`, scrubbed.
 */
export async function judgeTask({ task, actions, answer, screenshots = [], includeAnswer = true, opencode, globalConfig = join(homedir(), '.config', 'opencode', 'opencode.json'), model, permittedProvider, concurrency = 4, timeoutMs = 300000, threshold = SCORE_THRESHOLD, maxImages = MAX_IMAGE, attachLimit = ATTACH_LIMIT, tmp = tmpdir(), retryDelaysMs, resumeSteps }) {
  if (typeof task !== 'string' || !task.trim()) throw new Error('task must be a non-empty string');
  const history = actionHistory(actions, answer, includeAnswer);
  if (!opencode) throw new Error('Pass the OpenCode v2 executable');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('concurrency must be a positive integer');
  if (!Number.isInteger(attachLimit) || attachLimit < 1) throw new Error('attachLimit must be a positive integer');
  if (permittedProvider !== splitModel(model).providerID) throw new Error('The model must belong to the permitted provider');
  const permitted = readPermittedProvider(globalConfig, model);
  const scrub = createScrubber(secretsFor(permitted, model));
  // Neutral names keep trajectory file names (and their folders) out of the request.
  const files = screenshots.map((source, i) => ({ source, file: basename(source), name: 'image-' + (i + 1) + (extname(source).toLowerCase() || '.png') }));
  const result = { status: 'error', thoughts: '', keyPoints: '', images: [], used: [], includeAnswer, answerIncluded: history.length > actions.length, model: ALIAS, threshold, maxImages, attachLimit, passed: 0, judge: SOURCE, calls: [] };
  const partial = [];
  install();
  const root = await mkdtemp(join(tmp, 'judge-'));
  roots.add(root);
  try {
    // The working directory reaches the system prompt; it must carry no user or project name.
    assertNeutralPath(root, [userInfo().username, homedir(), 'agent-browser', 'agentbrowser', fileURLToPath(new URL('../../..', import.meta.url))]);
    const config = system => buildJudgeConfig({ model, permitted, system });
    const common = { opencode, root, timeoutMs, ...(retryDelaysMs ? { retryDelaysMs } : {}) };
    const version = await verify({ ...common, config: config(KEY_POINTS_SYSTEM) });
    const record = (step, ms) => result.calls.push({ step, ms });
    // A lost image request should not force a second judgement of every
    // earlier image. Bind each saved reply to its own complete input. Keep
    // credentials out of the fingerprint and always request a fresh verdict.
    const cfg = resumeSteps && await stat(globalConfig);
    const intermediate = async (name, system, prompt, file) => {
      const step = file?.name ?? name;
      let fingerprint;
      if (cfg) {
        const image = file && await readFile(file.source);
        const hash = createHash('sha256').update(JSON.stringify([
          version, model, cfg.dev, cfg.ino, cfg.ctimeMs, cfg.mtimeMs, cfg.size, step, system, prompt, image?.length,
        ]));
        if (image) hash.update(image);
        fingerprint = text => hash.copy().update(JSON.stringify(text)).digest('hex');
        const prior = resumeSteps.find(r => r?.step === step && typeof r.text === 'string'
          && r.digest === fingerprint(r.text) && scrub(r.text) === r.text);
        if (prior) {
          (result.reused ??= []).push(step);
          partial.push({ step, text: prior.text, digest: prior.digest });
          return prior.text;
        }
      }
      const reply = await ask({ ...common, name, config: config(system), prompt, files: file ? [file] : [] });
      record(step, reply.ms);
      if (fingerprint && scrub(reply.text) === reply.text) partial.push({ step, text: reply.text, digest: fingerprint(reply.text) });
      return reply.text;
    };

    result.keyPoints = parseKeyPoints(await intermediate('key-points', KEY_POINTS_SYSTEM, keyPointsPrompt(task)));

    const prompt = imagePrompt(task, result.keyPoints);
    result.images = await pool(files, concurrency, async (file, i) => {
      const reply = await intermediate('image-' + (i + 1), IMAGE_SYSTEM, prompt, file);
      return { file: file.file, ...parseImageReply(reply), name: file.name, reply };
    });
    const { used, thoughts, passed } = selectImages(result.images, { threshold, max: maxImages, attach: attachLimit });
    result.used = used.map(image => image.file);
    result.passed = passed;

    const final = await ask({ ...common, name: 'final', config: config(FINAL_SYSTEM), prompt: finalPrompt({ task, keyPoints: result.keyPoints, actions: history, thoughts, images: used.length }), files: used.map(image => files.find(file => file.name === image.name)) });
    record('final', final.ms);
    result.response = final.text;
    result.thoughts = parseThoughts(final.text);
    result.status = parseStatus(final.text);
    if (result.status === 'error') result.error = 'The final verdict could not be parsed';
  } catch (error) {
    result.status = 'error';
    result.error = error.message;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    roots.delete(root);
  }
  for (const image of result.images) delete image.name;
  if (result.status === 'error' && partial.length) result.partial = partial;
  return scrubDeep(result, scrub);
}

export function writeJudgeFile(path, value, scrub) {
  writeFileSync(path, scrub(JSON.stringify(value, null, 2) + '\n'), { mode: 0o600 });
}

const IMAGE = /\.(png|jpe?g)$/i;
async function trajectoryNames(folder, screenshots) {
  const files = await readdir(folder, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const available = new Set(files.filter(f => f.isFile() && IMAGE.test(f.name)).map(f => f.name));
  // Older result files have no capture log. A new, shorter attempt may leave
  // images from an interrupted attempt in the folder, even when it took none.
  if (screenshots === undefined) return [...available].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!Array.isArray(screenshots)) throw new Error('Invalid trajectory capture log');
  return screenshots.map(shot => {
    const name = typeof shot === 'string' ? shot : shot?.file;
    if (!available.delete(name)) throw new Error('Invalid trajectory image, missing file or duplicate');
    return name;
  });
}

let scrubMain = text => String(text);
async function main() {
  const { values } = parseArgs({ options: {
    run: { type: 'string' }, opencode: { type: 'string', default: process.env.AB_OPENCODE },
    'global-config': { type: 'string', default: join(homedir(), '.config', 'opencode', 'opencode.json') },
    'permitted-provider': { type: 'string', default: process.env.AB_PERMITTED_PROVIDER },
    concurrency: { type: 'string', default: '4' }, 'timeout-ms': { type: 'string', default: '300000' },
    'no-answer': { type: 'boolean', default: false }, 'resume-steps': { type: 'boolean', default: false },
  } });
  if (!values.run || !values.opencode || !process.env.AB_MODEL) throw new Error('Usage: AB_MODEL=<provider>/<model> AB_PERMITTED_PROVIDER=<provider> node tests/agent/live/judge.mjs --run <result folder> --opencode <OpenCode v2> [--concurrency 4] [--no-answer] [--resume-steps]');
  const model = process.env.AB_MODEL;
  const scrub = scrubMain = createScrubber(secretsFor(readPermittedProvider(values['global-config'], model), model));
  const dir = resolve(values.run);
  const run = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
  if (run.metricsOnly) throw new Error('Cannot judge a metrics-only run');
  const names = await trajectoryNames(join(dir, 'trajectory'), run.screenshots);
  let resumeSteps;
  if (values['resume-steps']) {
    const previous = await readFile(join(dir, 'judge.json'), 'utf8').then(JSON.parse).catch(() => null);
    resumeSteps = previous?.taskId === run.taskId && previous?.status === 'error' && Array.isArray(previous.partial) ? previous.partial : [];
  }
  const result = await judgeTask({ task: run.task, actions: run.actions ?? [], answer: run.answer, includeAnswer: !values['no-answer'], screenshots: names.map(name => join(dir, 'trajectory', name)), opencode: values.opencode, globalConfig: values['global-config'], model, permittedProvider: values['permitted-provider'], concurrency: Number(values.concurrency), timeoutMs: Number(values['timeout-ms']), resumeSteps });
  writeJudgeFile(join(dir, 'judge.json'), { taskId: run.taskId, judgedAt: new Date().toISOString(), ...result }, scrub);
  console.log(scrub(JSON.stringify({ taskId: run.taskId, status: result.status, images: result.images.length, used: result.used.length, calls: result.calls, ...(result.error ? { error: result.error } : {}) })));
  if (result.status === 'error') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(scrubMain(error.message)); process.exitCode = 1; });
