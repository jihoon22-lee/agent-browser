import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, summarizeArm, renderComparison, CATEGORIES } from './failed-calls.mjs';

const envelope = (code, message, details = {}) => JSON.stringify({ ok: false, tool: 'x', operationId: null, delivered: false, executed: false, verified: null, data: null, error: { code, message, retry: false, details } });
const okEnvelope = (verified = null) => JSON.stringify({ ok: true, tool: 'x', delivered: true, executed: true, verified, data: {}, error: null });
const use = (tool, status, input, result) => JSON.stringify({ type: 'tool_use', part: { tool, state: status === 'error' ? { status, input, error: result } : { status, input, output: result } } });
const fail = (tool, code, message, details, input = {}) => use(tool, 'error', input, envelope(code, message, details));
const good = (tool, input = {}, result = okEnvelope()) => use(tool, 'completed', input, result);

const taskA = [
  fail('browser_browser_click', 'STALE_ELEMENT', 'SYNTH-MSG had no browser operation'),
  good('browser_browser_tabs'),
  fail('browser_browser_click', 'OPERATION_REQUIRED', 'SYNTH-MSG operation needed'),
  fail('agentbrowser_fill', 'OPERATION_INVALID', 'SYNTH-MSG operation invalid'),
  fail('browser_browser_click', 'ELEMENT_NOT_INTERACTABLE', 'SYNTH-MSG covered by another element', { coveredBy: { controls: [{ ref: 'e9' }, { ref: 'e10' }] } }),
  good('browser_browser_click', { ref: 'e9' }),
  JSON.stringify({ type: 'text', part: { text: 'SYNTH-MSG not a tool call' } }),
  use('bash', 'error', { command: 'x' }, envelope('INVALID_PARAMS', 'SYNTH-MSG ignored')),
  '{ this line is SYNTH-MSG unparsable',
  fail('browser_browser_click', 'STALE_ELEMENT', 'SYNTH-MSG stale', { unlisted: true }),
  fail('browser_browser_click', 'STALE_ELEMENT', 'SYNTH-MSG stale'),
  fail('browser_browser_wait', 'TIMEOUT', 'SYNTH-MSG conditions were not met', { executed: true }),
  fail('browser_browser_wait', 'TIMEOUT', 'SYNTH-MSG Condition not met'),
  fail('browser_browser_navigate', 'UNSUPPORTED_PAGE', 'SYNTH-MSG page'),
  fail('browser_browser_navigate', 'TIMEOUT', 'SYNTH-MSG page load')
];
const taskB = [
  good('browser_browser_snapshot'),
  fail('browser_browser_click', 'ELEMENT_NOT_FOUND', 'SYNTH-MSG none'),
  fail('browser_browser_click', 'ELEMENT_NOT_INTERACTABLE', 'SYNTH-MSG hidden'),
  fail('browser_browser_fill', 'INVALID_PARAMS', 'SYNTH-MSG params'),
  fail('browser_browser_batch', 'FORBIDDEN_METHOD', 'SYNTH-MSG off'),
  fail('browser_browser_click', 'EXECUTION_UNKNOWN', 'SYNTH-MSG unknown'),
  use('browser_browser_click', 'error', {}, 'SYNTH-MSG plain failure text'),
  use('browser_browser_click', 'error', {}, 'SYNTH-MSG raw "code": "INVALID_PARAMS" text'),
  use('browser_browser_click', 'completed', {}, 'SYNTH-MSG plain success text'),
  good('browser_browser_click', {}, okEnvelope({ expectationMet: false })),
  fail('browser_browser_click', 'ELEMENT_NOT_INTERACTABLE', 'SYNTH-MSG covered by another element', { coveredBy: { controls: [] } })
];
const taskC = [good('browser_browser_click', { ref: 'e1' })];

async function writeTask(arm, name, evidenceDir, result) {
  await mkdir(join(arm, name), { recursive: true });
  await writeFile(join(arm, name, 'result.json'), JSON.stringify({ taskId: 'synth-' + name, level: 'easy', evidenceDir }));
  return result;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'failed-calls-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [dir, lines] of [['ev-a', taskA], ['ev-b', taskB], ['ev-c', taskC]]) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, dir, 'run-1.jsonl'), lines.join('\n') + '\n');
  }
  const first = join(root, 'arm-first');
  await writeTask(first, 'task-a', 'ev-a');
  await writeTask(first, 'task-b', 'ev-b');
  await writeTask(first, 'task-missing-run', 'ev-gone');
  await mkdir(join(first, 'task-missing-result'), { recursive: true });
  const second = join(root, 'arm-second');
  await writeTask(second, 'task-c', 'ev-c');
  return { root, first, second };
}

test('classify follows the category order', () => {
  const make = (code, message, details) => ({ tool: 'click', input: {}, status: 'error', text: '', envelope: JSON.parse(envelope(code, message, details)) });
  assert.equal(classify({ tool: 'click', input: {}, status: 'completed', text: '', envelope: JSON.parse(okEnvelope()) }), null);
  assert.equal(classify(make('STALE_ELEMENT', 'had no browser operation', { unlisted: true })), 'first-call-held');
  assert.equal(classify(make('TIMEOUT', 'conditions were not met', { executed: true })), 'wait-unmet-after-action');
  assert.equal(classify(make('TIMEOUT', 'conditions were not met', {})), 'wait-unmet');
  assert.equal(classify(make('FRAME_UNAVAILABLE', 'x')), 'site');
  assert.equal(classify(make('SOMETHING_ELSE', 'x')), 'other');
  assert.equal(classify({ tool: 'click', input: {}, status: 'error', text: 'plain', envelope: null }), 'other');
});

test('summarizeArm counts every category and follow-up measure', async t => {
  const { root, first } = await fixture(t);
  const arm = await summarizeArm(first, { root });
  assert.equal(arm.tasks, 2);
  assert.equal(arm.tasksWithoutRecord, 2);
  assert.equal(arm.calls, 23);
  assert.equal(arm.failed, 18);
  assert.equal(arm.unmetButOk, 1);
  assert.equal(arm.rate, 19 / 23);
  assert.deepEqual(Object.keys(arm.byCategory), CATEGORIES);
  assert.deepEqual(arm.byCategory, {
    'first-call-held': 1, 'operation-id': 2, covered: 2, 'unlisted-ref': 1, 'stale-ref': 1, 'wait-unmet-after-action': 1, 'wait-unmet': 1,
    site: 2, 'not-found': 1, 'not-interactable': 1, 'invalid-params': 2, 'disabled-feature': 1, 'outcome-unknown': 1, other: 1
  });
  assert.deepEqual(arm.byCode, {
    STALE_ELEMENT: 3, OPERATION_REQUIRED: 1, OPERATION_INVALID: 1, ELEMENT_NOT_INTERACTABLE: 3, TIMEOUT: 3, UNSUPPORTED_PAGE: 1,
    ELEMENT_NOT_FOUND: 1, INVALID_PARAMS: 2, FORBIDDEN_METHOD: 1, EXECUTION_UNKNOWN: 1, RAW: 1
  });
  assert.deepEqual(arm.perTaskFailed, { median: 9.5, max: 10 });
  assert.deepEqual(arm.perTaskCalls, { median: 11.5 });
  assert.equal(arm.tasksWithNoFailure, 0);
  assert.equal(arm.coveredWithControls, 1);
  assert.equal(arm.coveredNextUsesControl, 1);
  assert.deepEqual(arm.firstCall, { ok: 1, failed: { 'first-call-held': 1 } });
  assert.equal(arm.callsToFirstSuccess, 3.5);
});

test('renderComparison shows a change column and no messages or task ids', async t => {
  const { root, first, second } = await fixture(t);
  const a = { label: 'before', ...await summarizeArm(first, { root }) };
  const b = { label: 'after', ...await summarizeArm(second, { root }) };
  assert.equal(b.failed, 0);
  assert.equal(b.tasksWithNoFailure, 1);
  const two = renderComparison([a, b]);
  assert.match(two, /\| measure \| before \| after \| change \|/);
  assert.match(two, /\| category \| before \| after \| change \|/);
  assert.match(two, /\| covered \| 2 \(8\.7%\) \| 0 \(0\.0%\) \| -2 \|/);
  assert.match(two, /\| failed calls \| 18 \| 0 \| -18 \|/);
  assert.doesNotMatch(two, /SYNTH|synth-|task-/);
  const one = renderComparison([a]);
  assert.doesNotMatch(one, /change/);
  assert.doesNotMatch(one, /SYNTH|synth-|task-/);
});

test('cover recovery requires an exact ref in a target argument, not a prefix, old skipped tail or text', async t=>{
  const {root,first}=await fixture(t);
  const cover = fail('browser_browser_click','ELEMENT_NOT_INTERACTABLE','covered by another element',{coveredBy:{controls:[{ref:'s9f0e1'}]}});
  const next = [
    good('browser_browser_click',{ref:'s9f0e10'}),
    good('browser_browser_fill',{text:'s9f0e1'}),
    good('browser_browser_batch',{steps:[{tool:'snapshot'},{tool:'click',ref:'s9f0e1'}]},okEnvelope({completed:1})),
    good('browser_browser_batch',{steps:[{tool:'click',ref:'s9f0e1'}]},okEnvelope({completed:1})),
  ];
  await writeFile(join(root,'ev-a','run-1.jsonl'),next.flatMap(call=>[cover,call]).join('\n'));
  const arm=await summarizeArm(first,{root});
  assert.equal(arm.coveredWithControls,4);
  assert.equal(arm.coveredNextUsesControl,1);
});

test('count repeated covers within one attempt and distinguish a failed suggested target',async t=>{
  const {root,first}=await fixture(t);
  const input={ref:'e13'};
  const cover=fail('browser_browser_click','ELEMENT_NOT_INTERACTABLE','covered by another element',
    {coveredBy:{controls:[input]}},input);
  const stale=fail('browser_browser_click','STALE_ELEMENT','changed',{},input);
  await writeFile(join(root,'ev-a','run-1.jsonl'),[cover,cover,stale,cover].join('\n'));
  await writeFile(join(root,'ev-b','run-1.jsonl'),[cover,good('browser_browser_click',input)].join('\n'));
  const s=await summarizeArm(first,{root});
  assert.equal(s.coveredAttempts,2);
  assert.equal(s.coveredMaxPerAttempt,3);
  assert.equal(s.coveredConsecutive,1);
  assert.equal(s.coveredNextUsesControl,3);
  assert.equal(s.coveredControlFailed,2);
  assert.equal(s.coveredControlCovered,1);
  assert.doesNotMatch(JSON.stringify(s),/e13|private-/);
});

test('counts an iframe cover and the suggested child ref independently of the error wording', async t => {
  const { root, first } = await fixture(t);
  const code = 'ELEMENT_NOT_INTERACTABLE';
  const control = { role: 'button', ref: 's9f4e1', frameId: 4, frameRef: 's9f4' };
  const details = { coveredBy: { tag: 'iframe', controls: [control] } };
  await writeFile(join(root, 'ev-a', 'run-1.jsonl'), [
    fail('browser_browser_click', code, 'Target is covered by an iframe. Inspect details.coveredBy.controls.', details),
    good('browser_browser_click', { ref: control.ref }),
    fail('browser_browser_click', code, 'Inspect the overlay.', { coveredBy: { tag: 'div' } }),
    fail('browser_browser_click', code, 'Target is covered by another element.', {}),
    fail('browser_browser_click', code, 'Target cannot be scrolled into view.', {}),
    fail('browser_browser_click', 'STALE_ELEMENT', 'Document changed.', details),
  ].join('\n'));
  await writeFile(join(root, 'ev-b', 'run-1.jsonl'), '');
  const arm = await summarizeArm(first, { root });
  assert.equal(arm.calls, 6);
  assert.equal(arm.failed, 5);
  assert.equal(arm.byCategory.covered, 3);
  assert.equal(arm.byCategory['not-interactable'], 1);
  assert.equal(arm.byCategory['stale-ref'], 1);
  assert.equal(arm.coveredWithControls, 1);
  assert.equal(arm.coveredNextUsesControl, 1);
  assert.doesNotMatch(JSON.stringify(arm), /s9f4/);
});
