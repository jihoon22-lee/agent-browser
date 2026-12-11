// Online-Mind2Web task list (CC BY 4.0, OSU-NLP-Group/Online-Mind2Web) as published per task by the
// public at-inc/aside-benchmarks repository (MIT License, Copyright (c) 2026 At Your Side Inc).
// Task texts are downloaded into the ignored results folder only; the repository keeps ids and levels.
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
export const SOURCE = { repo: 'https://github.com/at-inc/aside-benchmarks', commit: '7cde728f6af4ba10065fc9e0557762d0e156d3dd' };
export const LEVELS = ['easy', 'medium', 'hard'];
export const DEFAULT_DEST = fileURLToPath(new URL('../results/live/', import.meta.url));
const RESULTS = 'mind2web/results';

const optional = (value, check) => value === undefined || value === null ? null : check(value) ? value : undefined;

/** One `result.json` → `{ taskId, level, task, website, reference }`. Throws on anything malformed. */
export function parseResult(json, folder) {
  const fail = why => { throw new Error('Malformed result.json' + (folder ? ' in ' + folder : '') + ': ' + why); };
  if (!json || typeof json !== 'object' || Array.isArray(json)) fail('not an object');
  const { task_id: taskId, level, task, website } = json;
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(taskId)) fail('task_id');
  if (folder !== undefined && folder !== taskId) fail('task_id differs from its folder');
  if (!LEVELS.includes(level)) fail('level');
  if (typeof task !== 'string' || !task.trim()) fail('task');
  let url; try { url = new URL(website); } catch { fail('website'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('website');
  const reference = {
    outcome: optional(json.outcome, v => typeof v === 'string'),
    graderVerdict: optional(json.graderVerdict, v => typeof v === 'string'),
    durationMs: optional(json.durationMs, v => Number.isFinite(v) && v >= 0),
    messageCount: optional(json.messageCount, v => Number.isInteger(v) && v >= 0),
  };
  for (const [key, value] of Object.entries(reference)) if (value === undefined) fail(key);
  return { taskId, level, task: task.trim(), website, reference };
}

/** Every `<dir>/<task_id>/result.json`, sorted by task id. */
export function readResults(dir) {
  const tasks = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
    let json;
    try { json = JSON.parse(readFileSync(join(dir, entry.name, 'result.json'), 'utf8')); } catch (error) { throw new Error('Unreadable result.json in ' + entry.name + ': ' + error.message); }
    return parseResult(json, entry.name);
  });
  return tasks.sort((a, b) => a.taskId < b.taskId ? -1 : 1);
}

const git = (args, cwd) => exec('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 * 1024 * 1024 });

/** Blobless sparse clone of only the `result.json` files at the pinned commit (no screenshots). */
export async function fetchTasks({ commit = SOURCE.commit, dest = DEFAULT_DEST } = {}) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Pin a full commit SHA');
  const repo = join(dest, 'aside-benchmarks');
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  if (!existsSync(join(repo, '.git'))) {
    await git(['clone', '--quiet', '--filter=blob:none', '--sparse', '--no-checkout', SOURCE.repo + '.git', repo]);
  }
  await git(['sparse-checkout', 'set', '--no-cone', RESULTS + '/*/result.json'], repo);
  await git(['checkout', '--quiet', '--detach', commit], repo);
  const { stdout } = await git(['rev-parse', 'HEAD'], repo);
  if (stdout.trim() !== commit) throw new Error('The clone is not at the pinned commit');
  const tasks = readResults(join(repo, RESULTS));
  writeFileSync(join(dest, 'tasks.json'), JSON.stringify({ source: { ...SOURCE, commit }, tasks }, null, 2) + '\n', { mode: 0o600 });
  return tasks;
}

/** mulberry32: small, fast, and identical on every platform. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per-level counts proportional to the full set; remainders go to the largest fractions (ties: level order). */
export function quotas(counts, n) {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (!Number.isInteger(n) || n < 1) throw new Error('n must be a positive integer');
  if (n > total) throw new Error('n exceeds the ' + total + ' available tasks');
  const levels = LEVELS.filter(level => counts[level] > 0);
  const out = Object.fromEntries(levels.map(level => [level, Math.floor(counts[level] * n / total)]));
  const left = n - Object.values(out).reduce((sum, count) => sum + count, 0);
  // Integer remainders: float fractions would break exact ties.
  const remainder = level => (counts[level] * n) % total;
  const order = [...levels].sort((a, b) => remainder(b) - remainder(a) || LEVELS.indexOf(a) - LEVELS.indexOf(b));
  for (const level of order.slice(0, left)) out[level]++;
  return out;
}

/** Deterministic stratified sample by level: each stratum sorted by id, then shuffled with the seed. */
export function sample(tasks, { n, seed }) {
  const { order, quota } = ranked(tasks, { n, seed });
  return LEVELS.flatMap(level => order[level].slice(0, quota[level] ?? 0));
}

/** The full seeded order of every level: the sample is each level's first `quota` tasks, the rest are
 * its reserves in order. */
export function ranked(tasks, { n, seed }) {
  if (!Number.isInteger(seed)) throw new Error('seed must be an integer');
  if (new Set(tasks.map(task => task.taskId)).size !== tasks.length) throw new Error('Duplicate task ids');
  const groups = Object.fromEntries(LEVELS.map(level => [level, tasks.filter(task => task.level === level).sort((a, b) => a.taskId < b.taskId ? -1 : 1)]));
  const quota = quotas(Object.fromEntries(LEVELS.map(level => [level, groups[level].length])), n);
  const random = seededRandom(seed);
  const order = Object.fromEntries(LEVELS.map(level => {
    const group = [...groups[level]];
    for (let i = group.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [group[i], group[j]] = [group[j], group[i]]; }
    return [level, group];
  }));
  return { order, quota };
}

/** The committed form of a sample: ids and levels, no task text. */
export const manifest = (picked, { n, seed }) => ({ source: { ...SOURCE }, seed, n, tasks: picked.map(({ taskId, level }) => ({ taskId, level })) });

const countLevels = tasks => Object.fromEntries(LEVELS.map(level => [level, tasks.filter(task => task.level === level).length]));

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: { dest: { type: 'string', default: DEFAULT_DEST }, n: { type: 'string' }, seed: { type: 'string', default: '1' }, manifest: { type: 'boolean', default: false } } });
  if (command === 'fetch') {
    const tasks = await fetchTasks({ dest: resolve(values.dest) });
    console.error(JSON.stringify({ commit: SOURCE.commit, total: tasks.length, ...countLevels(tasks) }));
  } else if (command === 'sample') {
    const file = join(resolve(values.dest), 'tasks.json');
    if (!existsSync(file)) throw new Error('Run `node tests/agent/live/tasks.mjs fetch` first');
    const { source, tasks } = JSON.parse(readFileSync(file, 'utf8'));
    if (source.commit !== SOURCE.commit) throw new Error('tasks.json was fetched at another commit; fetch again');
    const options = { n: Number(values.n), seed: Number(values.seed) };
    const picked = sample(tasks.map(task => parseResult({ task_id: task.taskId, level: task.level, task: task.task, website: task.website, ...task.reference })), options);
    process.stdout.write(JSON.stringify(values.manifest ? manifest(picked, options) : { source, ...options, tasks: picked }, null, 2) + '\n');
    console.error(JSON.stringify(countLevels(picked)));
  } else {
    throw new Error('Usage: node tests/agent/live/tasks.mjs fetch [--dest <dir>]\n       node tests/agent/live/tasks.mjs sample --n 100 --seed 1 [--manifest] [--dest <dir>] > <ignored file>');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
