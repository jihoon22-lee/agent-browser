// Runs agent tasks through the isolated Playwright harness (agent-metrics.config.ts), up to P at a time,
// and writes tests/agent/results/suite-<label>-<stamp>/suite.json. The caller's environment (AB_OPENCODE, AB_MODEL,
// AB_PERMITTED_PROVIDER, AB_CODEMODE, AB_BRIDGE_EXE, AB_EXTENSION_DIR, AB_MODEL_TIMEOUT_MS, AB_GLOBAL_CONFIG) passes through
// unchanged; the model and provider values are never printed or written by this script.
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSuiteArgs, evidenceDir, summarizeSuite, renderSuite, redactor } from './suite-lib.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const usage = 'Usage: node tests/agent/run-suite.mjs --label <name> [--tasks all|a,b,c] [--runs N] [--parallel P]';
let options;
try { options = parseSuiteArgs(process.argv.slice(2)); } catch (error) { console.error(error.message + '\n' + usage); process.exit(2); }
const redact = redactor(process.env);
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const suiteDir = join(ROOT, 'tests/agent/results', `suite-${options.label}-${stamp}`);
await mkdir(suiteDir, { recursive: true, mode: 0o700 });
const children = new Set();
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => { for (const child of children) try { process.kill(-child.pid, 'SIGTERM'); } catch {} process.exit(code); });

function runTask(id) {
  return new Promise(resolve => {
    const output = join(ROOT, 'tests/e2e/.artifacts', `suite-${options.label}-${stamp}`, id);
    // Our own process group, so an interrupted suite stops exactly the harnesses it started.
    const child = spawn('pnpm', ['--filter', 'agent-browser-e2e', 'exec', 'playwright', 'test', '--config', 'agent-metrics.config.ts', '--output', output],
      { cwd: ROOT, env: { ...process.env, AB_TASK: id, AB_MODEL_RUNS: String(options.runs) }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    children.add(child);
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.on('data', chunk => { text += chunk; });
    child.on('error', error => { text += '\nspawn failed: ' + error.code; });
    child.on('close', code => { children.delete(child); resolve({ code, text }); });
  });
}

async function readJson(path) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } }
async function collect(id) {
  console.log(`task ${id}: started`);
  const { code, text } = await runTask(id);
  await writeFile(join(suiteDir, id + '.log'), redact(text), { mode: 0o600 });
  const dir = evidenceDir(text);
  const entry = { id, requested: options.runs, exitCode: code, evidenceDir: dir ? relative(ROOT, dir) : null, metrics: dir && await readJson(join(dir, 'metrics.json')), timeline: dir && await readJson(join(dir, 'bridge-timeline.json')) };
  if (!dir) entry.note = 'no evidence directory (see ' + id + '.log)';
  else if (!entry.metrics) entry.note = 'evidence directory without metrics.json';
  console.log(`task ${id}: finished (exit ${code})${entry.note ? ' - ' + entry.note : ''}`);
  return entry;
}

const queue = [...options.tasks], done = [];
await Promise.all(Array.from({ length: Math.min(options.parallel, queue.length) }, async () => { while (queue.length) done.push(await collect(queue.shift())); }));
const entries = options.tasks.map(id => done.find(e => e.id === id));
const suite = summarizeSuite({ label: options.label, env: process.env, startedAt: stamp, tasks: entries });
for (const e of entries) Object.assign(suite.tasks[e.id], { exitCode: e.exitCode });
suite.requestedRuns = options.runs; suite.parallel = options.parallel;
await writeFile(join(suiteDir, 'suite.json'), redact(JSON.stringify(suite, null, 2)) + '\n', { mode: 0o600 });
console.log(redact(renderSuite(suite)));
console.log('Suite: ' + join(suiteDir, 'suite.json'));
