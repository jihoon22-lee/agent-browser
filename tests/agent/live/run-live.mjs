// Runs sampled Online-Mind2Web tasks, one isolated Playwright world each (tests/e2e/agent-live.spec.ts),
// judges them with WebJudge (judge.mjs) and writes live.json under ignored tests/agent/results/live-<label>-<stamp>/.
// The caller's environment (AB_OPENCODE, AB_MODEL, AB_PERMITTED_PROVIDER, AB_CODEMODE, AB_BRIDGE_EXE, AB_EXTENSION_DIR,
// AB_GLOBAL_CONFIG, AB_MODEL_TIMEOUT_MS) passes through unchanged; the model and provider are never printed or written.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { homedir, tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseLiveArgs, liveEntry, summarizeLive, renderLive } from './live-lib.mjs';
import { SOURCE, DEFAULT_DEST } from './tasks.mjs';
import { redactor } from '../suite-lib.mjs';
import { assertNeutralPath } from '../runner-v2.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const usage = `Usage: node tests/agent/live/run-live.mjs --label <name> [--sample tests/agent/live/sample-100.json] [--limit N] [--parallel P] [--judge]
       node tests/agent/live/run-live.mjs --resume <dir> [--judge]     (runs the tasks without result.json, then judges)
       node tests/agent/live/run-live.mjs --resume <dir> --judge-only  (judges only)`;
let options;
try { options = parseLiveArgs(process.argv.slice(2)); } catch (error) { console.error(error.message + '\n' + usage); process.exit(2); }
const redact = redactor(process.env);
const children = new Set();
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => { for (const child of children) try { process.kill(-child.pid, 'SIGTERM'); } catch {} process.exit(code); });

const readJson = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } };
const fail = message => { console.error(message); process.exit(2); };

// Fail before the first task rather than once per task.
for (const name of ['AB_OPENCODE', 'AB_MODEL', 'AB_PERMITTED_PROVIDER']) if (!process.env[name]) fail(name + ' is required (live tasks run only on the permitted model)');
try { assertNeutralPath(tmpdir(), [userInfo().username, homedir(), 'agent-browser', 'agentbrowser', ROOT]); } catch (error) { fail(error.message); }
const fetched = await readJson(join(DEFAULT_DEST, 'tasks.json'));
if (fetched?.source?.commit !== SOURCE.commit) fail('Run `node tests/agent/live/tasks.mjs fetch` first (tasks.json at the pinned commit is missing)');
const byId = new Map(fetched.tasks.map(task => [task.taskId, task]));

let dir, plan;
if (options.resume) {
  dir = resolve(options.resume);
  plan = await readJson(join(dir, 'run.json'));
  if (!plan) fail('No run.json in ' + dir);
} else {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
  dir = join(ROOT, 'tests/agent/results', `live-${options.label}-${stamp}`);
  const sample = await readJson(resolve(ROOT, options.sample));
  if (!Array.isArray(sample?.tasks) || sample.source?.commit !== SOURCE.commit) fail('The sample is not a manifest of the pinned task list: ' + options.sample);
  plan = { label: options.label, source: SOURCE, sample: basename(options.sample), seed: sample.seed ?? null, limit: options.limit, startedAt: new Date().toISOString(),
    tasks: sample.tasks.slice(0, options.limit ?? undefined).map(({ taskId, level }) => ({ taskId, level })) };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'run.json'), JSON.stringify(plan, null, 2) + '\n', { mode: 0o600 });
}
for (const { taskId } of plan.tasks) if (!byId.has(taskId)) fail('Task ' + taskId + ' is not in the fetched task list');
console.log('Live run: ' + dir);

function spawnLogged(command, args, env, logPath) {
  return new Promise(resolveRun => {
    // Our own process group, so an interrupted run stops exactly what it started.
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    children.add(child);
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.on('data', chunk => { text += chunk; });
    child.on('error', error => { text += '\nspawn failed: ' + error.code; });
    child.on('close', async code => { children.delete(child); await writeFile(logPath, redact(text), { mode: 0o600 }); resolveRun({ code, text }); });
  });
}

async function pool(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

async function runTask({ taskId, level }) {
  const taskDir = join(dir, taskId);
  if (existsSync(join(taskDir, 'result.json'))) return;
  await mkdir(taskDir, { recursive: true, mode: 0o700 });
  const { task, website } = byId.get(taskId);
  // The task text travels by file in the ignored folder, never on a command line.
  const taskFile = join(taskDir, 'task.json');
  await writeFile(taskFile, JSON.stringify({ taskId, level, task, website }, null, 2) + '\n', { mode: 0o600 });
  console.log(`task ${taskId} (${level}): started`);
  const output = join(ROOT, 'tests/e2e/.artifacts', basename(dir), taskId);
  const { code } = await spawnLogged('pnpm', ['--filter', 'agent-browser-e2e', 'exec', 'playwright', 'test', '--config', 'agent-live.config.ts', '--output', output],
    { ...process.env, AB_LIVE_TASK_FILE: taskFile, AB_LIVE_RESULT_DIR: taskDir, AB_MODEL_TIMEOUT_MS: process.env.AB_MODEL_TIMEOUT_MS ?? '600000' }, join(taskDir, 'playwright.log'));
  const result = await readJson(join(taskDir, 'result.json'));
  console.log(`task ${taskId}: ${!result ? 'no result.json (see playwright.log; --resume retries it)' : result.notExecutable ? 'site did not load' : 'ran'}${result?.stopReason ? ' - ' + redact(result.stopReason).slice(0, 160) : ''} (exit ${code})`);
}

async function judgeTask({ taskId }) {
  const taskDir = join(dir, taskId);
  const result = await readJson(join(taskDir, 'result.json'));
  if (!result || result.notExecutable) return;
  const judged = await readJson(join(taskDir, 'judge.json'));
  if (judged && judged.status !== 'error') return;
  const args = [join(ROOT, 'tests/agent/live/judge.mjs'), '--run', taskDir, '--opencode', process.env.AB_OPENCODE, ...(process.env.AB_GLOBAL_CONFIG ? ['--global-config', process.env.AB_GLOBAL_CONFIG] : [])];
  await spawnLogged(process.execPath, args, process.env, join(taskDir, 'judge.log'));
  console.log(`judge ${taskId}: ${(await readJson(join(taskDir, 'judge.json')))?.status ?? 'no judge.json (see judge.log)'}`);
}

if (!options.judgeOnly) await pool(plan.tasks, options.parallel, runTask);
if (options.judge) await pool(plan.tasks, 2, judgeTask);

const entries = [], missing = [];
for (const { taskId } of plan.tasks) {
  const taskDir = join(dir, taskId);
  const result = await readJson(join(taskDir, 'result.json'));
  if (!result) { missing.push(taskId); continue; }
  entries.push(liveEntry(result, await readJson(join(taskDir, 'judge.json')), byId.get(taskId).reference));
}
const summary = summarizeLive(entries);
const live = { label: plan.label, source: plan.source, sample: plan.sample, seed: plan.seed, limit: plan.limit, startedAt: plan.startedAt, writtenAt: new Date().toISOString(),
  judge: { method: 'WebJudge (Online-Mind2Web), ported', model: 'permitted/model', includeAnswer: true }, codemode: process.env.AB_CODEMODE ?? null,
  bridge: process.env.AB_BRIDGE_EXE ? basename(process.env.AB_BRIDGE_EXE) : 'default', extension: process.env.AB_EXTENSION_DIR ? basename(process.env.AB_EXTENSION_DIR.replace(/[\\/]+$/, '')) : 'default',
  missing, summary, tasks: entries };
await writeFile(join(dir, 'live.json'), redact(JSON.stringify(live, null, 2)) + '\n', { mode: 0o600 });
console.log(redact(renderLive(summary)));
if (missing.length) console.log('Without result.json (rerun with --resume): ' + missing.join(', '));
console.log('Summary: ' + join(dir, 'live.json'));
