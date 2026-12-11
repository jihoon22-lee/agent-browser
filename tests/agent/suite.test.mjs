import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSuiteArgs, evidenceDir, runRows, aggregate, summarizeSuite, renderSuite, compareSuites, renderComparison, redactor, stats } from './suite-lib.mjs';

const metrics = (runs, extra = {}) => ({ model: 'opencode/should-not-leak', opencodeVersion: '2.5.1', codemode: 'off', task: 't', runs, ...extra });
const run = (index, success, m) => ({ index, seed: index, success, metrics: m });
const m = (steps, tokens, elapsedMs, executeCalls = 0) => ({ modelSteps: steps, executeCalls, elapsedMs, tokens: tokens && { input: tokens, output: 10, reasoning: 5, cacheRead: 100, cacheWrite: 0 } });

test('suite arguments: all or listed known tasks, run and parallel bounds, a plain label', () => {
  assert.deepEqual(parseSuiteArgs(['--tasks', 'all', '--runs', '3', '--parallel', '2', '--label', 'base-1']), { tasks: ['search-detail', 'order-form', 'board-collect', 'compare-cart', 'settings-tabs', 'inbox-track'], runs: 3, parallel: 2, label: 'base-1' });
  assert.deepEqual(parseSuiteArgs(['--tasks', 'order-form,board-collect', '--label', 'x']).tasks, ['order-form', 'board-collect']);
  assert.equal(parseSuiteArgs(['--label', 'x']).runs, 1);
  assert.throws(() => parseSuiteArgs(['--tasks', 'nope', '--label', 'x']), /Unknown task/);
  assert.throws(() => parseSuiteArgs(['--runs', '21', '--label', 'x']), /runs/);
  assert.throws(() => parseSuiteArgs(['--label', '../x']), /label/);
  assert.throws(() => parseSuiteArgs([]), /label/);
});

test('evidence directory comes from MODEL METRICS, else from the Evidence directory line', () => {
  assert.equal(evidenceDir('a\nMODEL METRICS /r/2026-x/report.html\n'), '/r/2026-x');
  assert.equal(evidenceDir('Evidence directory: /r/y/\n'), '/r/y/');
  assert.equal(evidenceDir('nothing'), null);
});

test('run rows join runner metrics with Bridge counts; missing runs count as failures with no metrics', () => {
  const rows = runRows({ metrics: metrics([run(1, true, m(8, 1000, 30000, 2)), run(2, false, m(12, null, 45000))]), timeline: { complete: true, runs: [{ index: 1, total: 14 }, { index: 2, total: 20 }] }, requested: 3 });
  assert.deepEqual(rows[0], { index: 1, success: true, modelSteps: 8, bridgeCalls: 14, executeCalls: 2, tokens: 1015, cacheRead: 100, elapsedSec: 30 });
  assert.deepEqual(rows[1], { index: 2, success: false, modelSteps: 12, bridgeCalls: 20, executeCalls: 0, tokens: null, cacheRead: null, elapsedSec: 45 });
  assert.deepEqual(rows[2], { index: 3, success: false, modelSteps: null, bridgeCalls: null, executeCalls: null, tokens: null, cacheRead: null, elapsedSec: null });
  // An incomplete timeline yields no Bridge count rather than an undercount.
  assert.equal(runRows({ metrics: metrics([run(1, true, m(8, 1, 1))]), timeline: { complete: false, runs: [{ index: 1, total: 3 }] }, requested: 1 })[0].bridgeCalls, null);
  assert.equal(runRows({ metrics: null, timeline: null, requested: 2 }).length, 2);
});

test('stats are median/min/max over measured values only', () => {
  assert.deepEqual(stats([3, null, 1, 2]), { median: 2, min: 1, max: 3, n: 3 });
  assert.deepEqual(stats([4, 1]), { median: 2.5, min: 1, max: 4, n: 2 });
  assert.deepEqual(stats([null]), { median: null, min: null, max: null, n: 0 });
  const a = aggregate([{ success: true, modelSteps: 2 }, { success: false, modelSteps: 4 }]);
  assert.deepEqual(a.success, { passed: 1, total: 2 });
  assert.equal(a.modelSteps.median, 3);
});

test('suite summary records label, version, codemode and file basenames, never the model', () => {
  const suite = summarizeSuite({ label: 'base', env: { AB_BRIDGE_EXE: '/x/y/browser-bridge', AB_EXTENSION_DIR: '/x/ext/', AB_MODEL: 'opencode/should-not-leak' }, startedAt: 's', tasks: [
    { id: 'order-form', requested: 2, evidenceDir: 'tests/agent/results/a', metrics: metrics([run(1, true, m(10, 100, 1000)), run(2, true, m(14, 300, 3000))]), timeline: { complete: true, runs: [{ index: 1, total: 20 }, { index: 2, total: 22 }] } },
    { id: 'board-collect', requested: 2, evidenceDir: null, metrics: null, timeline: null, note: 'no evidence directory' },
  ] });
  assert.equal(JSON.stringify(suite).includes('should-not-leak'), false);
  assert.deepEqual([suite.label, suite.opencodeVersion, suite.codemode, suite.bridge, suite.extension], ['base', '2.5.1', 'off', 'browser-bridge', 'ext']);
  assert.deepEqual(suite.tasks['order-form'].success, { passed: 2, total: 2 });
  assert.deepEqual(suite.tasks['order-form'].bridgeCalls, { median: 21, min: 20, max: 22, n: 2 });
  assert.deepEqual(suite.tasks['board-collect'].success, { passed: 0, total: 2 });
  assert.equal(suite.tasks['board-collect'].note, 'no evidence directory');
  assert.deepEqual(suite.overall.success, { passed: 2, total: 4 });
  const table = renderSuite(suite);
  assert.match(table, /order-form +2\/2/); assert.match(table, /overall +2\/4/);
});

test('comparison gives success rates and median deltas, flagged within spread when ranges overlap', () => {
  const mk = (steps, ok) => summarizeSuite({ label: 'x', env: {}, tasks: [{ id: 'order-form', requested: 2, metrics: metrics(steps.map((s, i) => run(i + 1, ok[i], m(s, 100, 1000)))), timeline: null }] });
  const cmp = compareSuites(mk([10, 12], [true, true]), mk([5, 6], [true, false]));
  const steps = cmp.tasks['order-form'].modelSteps;
  assert.deepEqual(steps, { a: 11, b: 5.5, delta: -5.5, pct: -50, withinSpread: false });
  assert.deepEqual(cmp.tasks['order-form'].success, { a: '2/2', b: '1/2' });
  assert.equal(compareSuites(mk([10, 12], [true, true]), mk([11, 13], [true, true])).tasks['order-form'].modelSteps.withinSpread, true);
  assert.equal(cmp.tasks['order-form'].bridgeCalls.delta, null);
  assert.match(renderComparison(cmp), /order-form/);
});

test('redactor removes the model and provider values and the bare model id', () => {
  const redact = redactor({ AB_MODEL: 'vendorx/Model One', AB_PERMITTED_PROVIDER: 'vendorx' });
  assert.equal(redact('ran vendorx/Model One via vendorx (Model One)'), 'ran [model] via [provider] ([model])');
  assert.equal(redactor({})('plain'), 'plain');
});

test('a run in which the model called no tool stays a failure and is counted apart', () => {
  const silent = { ...m(1, 100, 5000), toolCalls: 0 }, worked = { ...m(9, 100, 5000), toolCalls: 8 };
  const rows = runRows({ metrics: metrics([run(1, false, silent), run(2, true, worked)]), timeline: null, requested: 2 });
  assert.deepEqual(rows.map(r => r.noToolCalls ?? false), [true, false]);
  const total = aggregate(rows);
  assert.equal(total.noToolRuns, 1);
  assert.deepEqual(total.success, { passed: 1, total: 2 });
  assert.equal('noToolRuns' in aggregate(rows.slice(1)), false);
});
