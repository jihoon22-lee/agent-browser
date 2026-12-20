// Live Online-Mind2Web measurement under ignored tests/agent/results/:
//  --probe   model-free reachability of the sampled start pages (plus seeded reserves) in the same isolated browser
//            the runs use (tests/e2e/agent-probe.spec.ts) -> probe.json and the fixed task set set.json
//  --set     runs each task of a set once in its own isolated world (tests/e2e/agent-live.spec.ts), judges them with
//            WebJudge (judge.mjs) only on request, and writes live.json
//  --metrics-only records tool and runtime measurements without taking trajectory screenshots
// The caller's environment (AB_OPENCODE, AB_MODEL, AB_PERMITTED_PROVIDER, AB_CODEMODE, AB_BRIDGE_EXE, AB_EXTENSION_DIR,
// AB_GLOBAL_CONFIG, AB_MODEL_TIMEOUT_MS) passes through unchanged; the model and provider are never printed or written.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { homedir, tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseLiveArgs, liveEntry, summarizeLive, renderLive, runLivePool } from './live-lib.mjs';
import { SOURCE, DEFAULT_DEST, LEVELS } from './tasks.mjs';
import { probeList, classifyVisit, buildSet } from './probe-lib.mjs';
import { redactor } from '../suite-lib.mjs';
import { assertNeutralPath } from '../runner-v2.mjs';
import { validateGoals, verifyDirectory } from './checkpoints.mjs';
import { ATTACH_LIMIT } from './judge.mjs';
import { identifyActor, resumeActor } from './run-identity.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const usage = `Usage: node tests/agent/live/run-live.mjs --probe [--sample tests/agent/live/sample-100.json] [--reserve N] [--reuse <earlier probe dir>]   (model-free; writes probe.json and set.json)
       node tests/agent/live/run-live.mjs --label <name> (--set <set.json> | --sample <manifest>) [--limit N] [--parallel P] [--goals <json> | --record-images | --judge]
       node tests/agent/live/run-live.mjs --resume <dir> [--judge]     (runs the tasks without result.json, then judges)
       node tests/agent/live/run-live.mjs --resume <dir> --judge-only  (judges only)`;
let options;
try { options = parseLiveArgs(process.argv.slice(2)); } catch (error) { console.error(error.message + '\n' + usage); process.exit(2); }
const redact = redactor(process.env);
// A configured name can coincide with a JSON key or part of a digest. Keep
// machine identifiers intact and redact string values before encoding them.
const recordJson = record => JSON.stringify(record, (key, value) => {
  if (typeof value !== 'string') return value;
  if (['taskId', 'replaces', 'level', 'codemode', 'sha256', 'opencodeSha256', 'commit'].includes(key)) return value;
  return redact(value);
}, 2) + '\n';
const children = new Set();
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => { for (const child of children) try { process.kill(-child.pid, 'SIGTERM'); } catch {} process.exit(code); });

const readJson = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } };
const fail = message => { console.error(message); process.exit(2); };

const fetched = await readJson(join(DEFAULT_DEST, 'tasks.json'));
if (fetched?.source?.commit !== SOURCE.commit) fail('Run `node tests/agent/live/tasks.mjs fetch` first (tasks.json at the pinned commit is missing)');
const byId = new Map(fetched.tasks.map(task => [task.taskId, task]));
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;

/** Which builds ran: the paths the harness uses (runtime.ts defaults when unset), the manifest version and `--version`. */
async function builds() {
  const bridge = process.env.AB_BRIDGE_EXE || join(ROOT, process.platform === 'win32'
    ? 'target/x86_64-pc-windows-msvc/release/browser-bridge.exe' : 'target/debug/browser-bridge');
  const extension = process.env.AB_EXTENSION_DIR || join(ROOT, 'extension/dist');
  let version;
  try { version = execFileSync(bridge, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim(); } catch (error) { version = 'unavailable: ' + (error.code ?? String(error.message).split('\n')[0]); }
  return { bridge: { path: bridge, version }, extension: { path: extension, version: (await readJson(join(extension, 'manifest.json')))?.version ?? null } };
}

// A task can run for ten minutes. Resolve the same locked CLI from the E2E
// workspace without keeping another package-manager process alive per browser.
function runBrowserTest(args, env, logPath, echo) {
  const cwd = join(ROOT, 'tests/e2e');
  const cli = createRequire(join(cwd, 'package.json')).resolve('@playwright/test/cli');
  return spawnLogged([cli, 'test', ...args], env, logPath, echo, cwd);
}

function spawnLogged(args, env, logPath, echo = null, cwd = ROOT) {
  return new Promise(resolveRun => {
    // Our own process group, so an interrupted run stops exactly what it started.
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    children.add(child);
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; if (echo) for (const line of String(chunk).split('\n')) if (line.startsWith(echo)) console.log(redact(line)); });
    child.stderr.on('data', chunk => { text += chunk; });
    child.on('error', error => { text += '\nspawn failed: ' + error.code; });
    child.on('close', async code => { children.delete(child); await writeFile(logPath, redact(text), { mode: 0o600 }); resolveRun({ code, text }); });
  });
}

async function probe() {
  const sample = await readJson(resolve(ROOT, options.sample));
  if (!Array.isArray(sample?.tasks) || sample.source?.commit !== SOURCE.commit || !Number.isInteger(sample.n) || !Number.isInteger(sample.seed)) fail('The sample is not a manifest of the pinned task list: ' + options.sample);
  const list = probeList(fetched.tasks, { n: sample.n, seed: sample.seed, reserve: options.reserve });
  const picked = list.filter(t => t.role === 'sample').map(t => t.taskId);
  if (picked.join() !== LEVELS.flatMap(level => sample.tasks.filter(t => t.level === level).map(t => t.taskId)).join()) fail('The seeded order does not reproduce the sample manifest');
  const dir = join(ROOT, 'tests/agent/results', `${options.label}-${stamp}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const listFile = join(dir, 'probe-list.json'), raw = join(dir, 'probe-visits.json'), earlierFile = join(dir, 'probe-visits-reused.json');
  // --reuse: visits of an earlier probe are kept (one visit per site); only new tasks on new hosts are opened.
  const earlier = options.reuse ? await readJson(join(resolve(options.reuse), 'probe-visits.json')) : {};
  if (options.reuse && !earlier) fail('No probe-visits.json in ' + options.reuse);
  const todo = list.filter(t => !earlier[t.taskId]);
  await writeFile(listFile, JSON.stringify(todo.map(({ taskId, website }) => ({ taskId, website })), null, 2) + '\n', { mode: 0o600 });
  await writeFile(earlierFile, JSON.stringify(earlier, null, 2) + '\n', { mode: 0o600 });
  console.log(`Probe: ${list.length} tasks (${picked.length} sampled + reserves), ${todo.length} to visit -> ${dir}`);
  const { code } = todo.length ? await runBrowserTest(['--config', 'agent-probe.config.ts', '--output', join(ROOT, 'tests/e2e/.artifacts', basename(dir))],
    { ...process.env, AB_PROBE_LIST: listFile, AB_PROBE_OUT: raw, AB_PROBE_VISITED: earlierFile }, join(dir, 'probe.log'), 'PROBE ') : { code: 0 };
  const seen = { ...earlier, ...((await readJson(raw)) ?? {}) };
  await writeFile(raw, JSON.stringify(seen, null, 2) + '\n', { mode: 0o600 });
  const visits = {};
  for (const task of list) {
    const v = seen[task.taskId];
    if (v) visits[task.taskId] = { ...classifyVisit({ error: v.error, status: v.status, title: v.title, text: (v.markers ?? (v.marker ? [v.marker] : [])).join(' | ') }), host: v.host, finalHost: v.finalHost ?? null, status: v.status ?? null, title: v.title ?? null, ...(v.sharedWith ? { sharedWith: v.sharedWith } : {}) };
  }
  const complete = list.every(t => visits[t.taskId]);
  const result = { source: SOURCE, sample: basename(options.sample), seed: sample.seed, n: sample.n, probedAt: new Date().toISOString(), complete, exitCode: code, builds: await builds(),
    tasks: list.map(t => ({ taskId: t.taskId, level: t.level, role: t.role, rank: t.rank, ...(visits[t.taskId] ?? { verdict: 'unprobed' }) })) };
  await writeFile(join(dir, 'probe.json'), redact(JSON.stringify(result, null, 2)) + '\n', { mode: 0o600 });
  if (!complete) fail('The probe did not visit every task (see probe.log); no task set was written');
  const set = { source: SOURCE, sample: basename(options.sample), seed: sample.seed, n: sample.n, probe: join(dir, 'probe.json'), ...buildSet({ list, visits }) };
  await writeFile(join(dir, 'set.json'), JSON.stringify(set, null, 2) + '\n', { mode: 0o600 });
  console.table([...LEVELS, 'overall'].map(level => {
    const of = result.tasks.filter(t => t.role === 'sample' && (level === 'overall' || t.level === level));
    const mine = r => level === 'overall' || r.level === level;
    return { level, sampled: of.length, reachable: of.filter(t => t.verdict === 'reachable').length, blocked: of.filter(t => t.verdict === 'blocked').length, unreachable: of.filter(t => t.verdict === 'unreachable').length,
      replaced: set.replaced.filter(r => mine(r) && r.replacement).length, shortfall: Object.entries(set.shortfall).filter(([l]) => mine({ level: l })).reduce((a, [, n]) => a + n, 0), inSet: set.tasks.filter(mine).length };
  }));
  console.log('Task set: ' + join(dir, 'set.json'));
}

if (options.probe) { await probe(); process.exit(0); }

// Fail before the first task rather than once per task.
for (const name of ['AB_OPENCODE', 'AB_MODEL', 'AB_PERMITTED_PROVIDER']) if (!process.env[name]) fail(name + ' is required (live tasks run only on the permitted model)');
try { assertNeutralPath(tmpdir(), [userInfo().username, homedir(), 'agent-browser', 'agentbrowser', ROOT]); } catch (error) { fail(error.message); }

async function currentActor() {
  try { return await identifyActor(await builds(), process.env); }
  catch (error) { fail(redact(error.message)); }
}

let dir, plan, actor;
if (options.resume) {
  dir = resolve(options.resume);
  plan = await readJson(join(dir, 'run.json'));
  if (!plan) fail('No run.json in ' + dir);
  if (plan.source?.commit !== SOURCE.commit) fail('Cannot resume a run from a different task revision.');
  if (options.metricsOnly && !plan.metricsOnly) fail('Cannot switch an existing run to --metrics-only. Use a new label.');
  if (plan.metricsOnly && options.judge) fail('Cannot judge a metrics-only run.');
  const saved = plan.actor ?? await readJson(join(dir, 'live.json'));
  if (!saved?.builds?.bridge?.sha256) console.warn('Legacy run without build hashes. Only previously recorded fields can be checked.');
  // A legacy interruption may have left task results but no aggregate. Do not
  // retroactively identify those tasks as having used today's executables.
  const unknown = !saved?.builds && plan.tasks.some(t => existsSync(join(dir, t.taskId, 'result.json')));
  const current = options.judgeOnly || unknown ? null : await currentActor();
  try { actor = resumeActor(saved, current); } catch (error) { fail(error.message); }
} else {
  dir = join(ROOT, 'tests/agent/results', `live-${options.label}-${stamp}`);
  // A probed task set (--set) fixes the tasks for every measurement arm; a plain sample manifest is also accepted.
  const file = resolve(ROOT, options.set ?? options.sample);
  const list = await readJson(file);
  if (!Array.isArray(list?.tasks) || list.source?.commit !== SOURCE.commit) fail('Not a task set or sample manifest of the pinned task list: ' + file);
  const tasks = list.tasks.slice(0, options.limit ?? undefined).map(({ taskId, level, replaces }) => ({ taskId, level, ...(replaces ? { replaces } : {}) }));
  const goals = options.goals ? await readJson(resolve(options.goals)) : undefined;
  if (options.goals) {
    try { validateGoals(tasks, goals); } catch (error) { fail(error.message); }
  }
  actor = await currentActor();
  plan = { goals, label: options.label, source: SOURCE, actor, metricsOnly: options.metricsOnly, ...(options.set ? { set: file } : { sample: basename(file) }), seed: list.seed ?? null, limit: options.limit, startedAt: new Date().toISOString(), tasks,
    // Originals the probe found blocked or unreachable: reported apart, never as model failures.
    replaced: (list.replaced ?? []).filter(r => !options.limit || tasks.some(t => t.replaces === r.taskId)), shortfall: options.limit ? {} : list.shortfall ?? {} };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'run.json'), recordJson(plan), { mode: 0o600 });
}
for (const { taskId } of plan.tasks) if (!byId.has(taskId)) fail('Task ' + taskId + ' is not in the fetched task list');
const ran = actor.builds;
console.log('Live run: ' + dir);
if (ran) console.log(redact(`Builds: bridge ${ran.bridge.version} (${ran.bridge.path}); extension ${ran.extension.version} (${ran.extension.path})`));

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
  const { code } = await runBrowserTest(['--config', 'agent-live.config.ts', '--output', output],
    { ...process.env, AB_LIVE_METRICS_ONLY: plan.metricsOnly ? '1' : '0', AB_LIVE_TASK_FILE: taskFile, AB_LIVE_RESULT_DIR: taskDir, AB_MODEL_TIMEOUT_MS: process.env.AB_MODEL_TIMEOUT_MS ?? '600000' }, join(taskDir, 'playwright.log'));
  const result = await readJson(join(taskDir, 'result.json'));
  console.log(`task ${taskId}: ${!result ? 'no result.json (see playwright.log; --resume retries it)' : result.notExecutable ? 'site did not load' : 'ran'}${result?.blockedDuringRun ? ' - blocked during run: ' + result.blockedDuringRun.reason : ''}${result?.stopReason ? ' - ' + redact(result.stopReason).slice(0, 160) : ''} (exit ${code})`);
  if (result && !result.notExecutable) return result.stopReason ?? null;
}

async function judgeTask({ taskId }) {
  const taskDir = join(dir, taskId);
  const result = await readJson(join(taskDir, 'result.json'));
  if (!result || result.notExecutable) return;
  const judged = await readJson(join(taskDir, 'judge.json'));
  if (judged && judged.status !== 'error') return;
  // Two images at a time per task, two tasks at a time: the permitted model is shared with other measurements.
  const args = [join(ROOT, 'tests/agent/live/judge.mjs'), '--run', taskDir, '--resume-steps', '--opencode', process.env.AB_OPENCODE, '--concurrency', '2', ...(process.env.AB_GLOBAL_CONFIG ? ['--global-config', process.env.AB_GLOBAL_CONFIG] : [])];
  await spawnLogged(args, process.env, join(taskDir, 'judge.log'));
  const verdict = await readJson(join(taskDir, 'judge.json'));
  console.log(`judge ${taskId}: ${verdict?.status ?? 'no judge.json (see judge.log)'}`);
  if (verdict) return verdict.status === 'error' ? verdict.error ?? null : null;
}

let paused = options.judgeOnly ? null : await runLivePool(plan.tasks, options.parallel, runTask);
if (!paused && options.judge) paused = await runLivePool(plan.tasks, 2, judgeTask);

const entries = [], missing = [];
for (const { taskId } of plan.tasks) {
  const taskDir = join(dir, taskId);
  const result = await readJson(join(taskDir, 'result.json'));
  if (!result) { missing.push(taskId); continue; }
  entries.push(liveEntry(result, await readJson(join(taskDir, 'judge.json')), byId.get(taskId).reference));
}
const replaced = plan.replaced ?? [];
const summary = summarizeLive(entries, replaced);
const checkpoints = plan.metricsOnly ? await verifyDirectory(dir) : undefined;
const live = { checkpoints, label: plan.label, source: plan.source, set: plan.set ?? null, sample: plan.sample ?? null, seed: plan.seed, limit: plan.limit, startedAt: plan.startedAt, writtenAt: new Date().toISOString(),
  metricsOnly: Boolean(plan.metricsOnly), judge: plan.metricsOnly ? null : { method: 'WebJudge (Online-Mind2Web), ported', model: 'permitted/model', includeAnswer: true, attachLimit: ATTACH_LIMIT }, ...actor,
  replaced, shortfall: plan.shortfall ?? {}, missing, summary, tasks: entries };
await writeFile(join(dir, 'live.json'), recordJson(live), { mode: 0o600 });
console.log(redact(renderLive(summary)));
if (checkpoints) console.log('Local checkpoints: ' + JSON.stringify(checkpoints));
if (missing.length) console.log('Without result.json (rerun with --resume): ' + missing.join(', '));
console.log('Summary: ' + join(dir, 'live.json'));
if (paused) {
  console.error('Paused for ' + paused + '. Resume when ready with --resume and the original build.');
  process.exitCode = 1;
}
