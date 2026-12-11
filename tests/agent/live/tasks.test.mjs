import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseResult, readResults, sample, manifest, quotas, seededRandom, SOURCE } from './tasks.mjs';

// Synthetic entries only; no benchmark task text is used here.
const raw = (id, level = 'easy', extra = {}) => ({ task_id: id, level, task: 'Find the price of the synthetic item ' + id + '.', website: 'https://shop.example.test/', durationMs: 1200, outcome: 'success', graderVerdict: 'pass', messageCount: 7, graderReasoning: 'ignored', ...extra });
const synthetic = (counts) => Object.entries(counts).flatMap(([level, count]) => Array.from({ length: count }, (_, i) => parseResult(raw(level + String(i).padStart(3, '0'), level))));

test('a synthetic result.json parses into the task shape with the reference columns', () => {
  assert.deepEqual(parseResult(raw('abc123', 'hard')), {
    taskId: 'abc123', level: 'hard', task: 'Find the price of the synthetic item abc123.', website: 'https://shop.example.test/',
    reference: { outcome: 'success', graderVerdict: 'pass', durationMs: 1200, messageCount: 7 },
  });
  const sparse = parseResult(raw('abc124', 'medium', { outcome: undefined, graderVerdict: null, durationMs: undefined, messageCount: undefined }));
  assert.deepEqual(sparse.reference, { outcome: null, graderVerdict: null, durationMs: null, messageCount: null });
});

test('malformed entries are rejected, never skipped', () => {
  for (const bad of [null, [], 'x', raw(''), raw('a/b'), raw('id', 'expert'), raw('id', 'easy', { task: '  ' }), raw('id', 'easy', { website: 'ftp://x.test/' }), raw('id', 'easy', { website: 'not a url' }), raw('id', 'easy', { durationMs: '12' }), raw('id', 'easy', { messageCount: -1 }), raw('id', 'easy', { outcome: 3 })]) {
    assert.throws(() => parseResult(bad), /result\.json/);
  }
  assert.throws(() => parseResult(raw('abc'), 'abd'), /folder/);
});

test('readResults loads every folder, sorts by id, and refuses duplicates or broken JSON', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tasks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const id of ['b2', 'a1']) { mkdirSync(join(root, id)); writeFileSync(join(root, id, 'result.json'), JSON.stringify(raw(id))); }
  assert.deepEqual(readResults(root).map(task => task.taskId), ['a1', 'b2']);
  mkdirSync(join(root, 'c3')); writeFileSync(join(root, 'c3', 'result.json'), '{');
  assert.throws(() => readResults(root), /c3/);
  writeFileSync(join(root, 'c3', 'result.json'), JSON.stringify(raw('a1')));
  assert.throws(() => readResults(root), /folder/);
});

test('quotas are proportional to the full set and sum exactly to n (largest remainder)', () => {
  assert.deepEqual(quotas({ easy: 30, medium: 50, hard: 20 }, 10), { easy: 3, medium: 5, hard: 2 });
  assert.deepEqual(quotas({ easy: 7, medium: 11, hard: 2 }, 5), { easy: 2, medium: 3, hard: 0 });
  assert.deepEqual(quotas({ easy: 83, medium: 143, hard: 74 }, 100), { easy: 28, medium: 48, hard: 24 });
  assert.throws(() => quotas({ easy: 2 }, 3), /exceeds/);
  assert.throws(() => quotas({ easy: 2 }, 0), /positive integer/);
});

test('the sample is stratified, deterministic for a seed and different for another seed', () => {
  const tasks = synthetic({ easy: 30, medium: 50, hard: 20 });
  const one = sample(tasks, { n: 10, seed: 1 });
  assert.equal(one.length, 10);
  assert.deepEqual(Object.fromEntries(['easy', 'medium', 'hard'].map(level => [level, one.filter(task => task.level === level).length])), { easy: 3, medium: 5, hard: 2 });
  assert.equal(new Set(one.map(task => task.taskId)).size, 10);
  // Input order does not matter; the seed alone decides.
  assert.deepEqual(sample([...tasks].reverse(), { n: 10, seed: 1 }), one);
  assert.notDeepEqual(sample(tasks, { n: 10, seed: 2 }).map(task => task.taskId), one.map(task => task.taskId));
  assert.throws(() => sample(tasks, { n: 10, seed: 1.5 }), /seed/);
  assert.throws(() => sample([...tasks, tasks[0]], { n: 10, seed: 1 }), /Duplicate/);
});

test('the seeded generator is a fixed sequence in [0, 1)', () => {
  const a = seededRandom(1), b = seededRandom(1);
  const values = Array.from({ length: 5 }, () => a());
  assert.deepEqual(values, Array.from({ length: 5 }, () => b()));
  assert(values.every(value => value >= 0 && value < 1));
  assert.notEqual(seededRandom(2)(), values[0]);
});

test('the committed manifest carries ids and levels only', () => {
  const tasks = synthetic({ easy: 3, medium: 3, hard: 3 });
  const out = manifest(sample(tasks, { n: 3, seed: 7 }), { n: 3, seed: 7 });
  assert.deepEqual(Object.keys(out), ['source', 'seed', 'n', 'tasks']);
  assert.deepEqual(out.source, SOURCE);
  assert.match(SOURCE.commit, /^[0-9a-f]{40}$/);
  assert(out.tasks.every(task => Object.keys(task).join() === 'taskId,level'));
  assert(!JSON.stringify(out).includes('synthetic item'));
});
