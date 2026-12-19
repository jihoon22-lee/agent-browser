// Compares browser tool-call failures between measured live-benchmark runs ("arms").
// Reads each task's result.json and the run-1.jsonl it points to, classifies every failed browser call
// and prints counts and fixed labels only: no task ids, messages or page text reach the output.
// Usage: node tests/agent/live/failed-calls.mjs --arm <label>=<dir> [--arm <label>=<dir> ...] [--json <file>]
import { parseArgs } from 'node:util';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const USAGE = 'usage: node tests/agent/live/failed-calls.mjs --arm <label>=<dir> [--arm <label>=<dir> ...] [--json <file>]';

export const CATEGORIES = [
  'first-call-held', 'operation-id', 'covered', 'unlisted-ref', 'stale-ref', 'wait-unmet-after-action', 'wait-unmet',
  'site', 'not-found', 'not-interactable', 'invalid-params', 'disabled-feature', 'outcome-unknown', 'other'
];

// ---- classification (pure) ----

const toolName = tool => tool.replace(/^(?:browser_browser_|agentbrowser_|browser_)/, '');
const parseEnvelope = raw => {
  let value = raw;
  if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { return null; } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
};
const text = raw => (typeof raw === 'string' ? raw : raw == null ? '' : JSON.stringify(raw));

/** Failed when the envelope says so; without an envelope only an errored call counts. */
export const isFailed = call => (call.envelope ? call.envelope.ok === false || call.envelope.error != null : call.status === 'error');

const codeOf = call => {
  const code = call.envelope?.error?.code;
  if (typeof code === 'string') return code;
  return /"code"\s*:\s*"([A-Z_]+)"/.exec(call.text ?? '')?.[1] ?? 'RAW';
};
const messageOf = call => {
  const message = call.envelope?.error?.message;
  return typeof message === 'string' ? message : call.envelope ? '' : call.text ?? '';
};

/** Category of a failed call (first match wins); null for a call that did not fail. */
export function classify(call) {
  if (!isFailed(call)) return null;
  const code = codeOf(call);
  const message = messageOf(call);
  const details = call.envelope?.error?.details ?? {};
  const unmet = message.includes('conditions were not met');
  if (code === 'STALE_ELEMENT' && message.includes('had no browser operation')) return 'first-call-held';
  if (code === 'OPERATION_REQUIRED' || code === 'OPERATION_INVALID') return 'operation-id';
  // The child-frame handler changes the message after finding controls. Use
  // the same structured signal as the panel, retaining the old text fallback.
  if (code === 'ELEMENT_NOT_INTERACTABLE' && (details.coveredBy || message.includes('covered by another element'))) return 'covered';
  if (code === 'STALE_ELEMENT') return details.unlisted === true ? 'unlisted-ref' : 'stale-ref';
  if (code === 'TIMEOUT' && unmet && details.executed === true) return 'wait-unmet-after-action';
  if (code === 'TIMEOUT' && (unmet || message.includes('Condition not met'))) return 'wait-unmet';
  if (code === 'UNSUPPORTED_PAGE' || code === 'FRAME_UNAVAILABLE' || code === 'TIMEOUT') return 'site';
  if (code === 'ELEMENT_NOT_FOUND') return 'not-found';
  if (code === 'ELEMENT_NOT_INTERACTABLE') return 'not-interactable';
  if (code === 'INVALID_PARAMS') return 'invalid-params';
  if (code === 'FORBIDDEN_METHOD') return 'disabled-feature';
  if (code === 'EXECUTION_UNKNOWN') return 'outcome-unknown';
  return 'other';
}

const unmetButOk = call => !isFailed(call) && call.envelope?.verified?.expectationMet === false;
const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const bump = (counts, key) => { counts[key] = (counts[key] ?? 0) + 1; };

// ---- reading ----

function toCall(event) {
  const part = event?.type === 'tool_use' ? event.part : null;
  if (!part || typeof part.tool !== 'string' || !part.tool.includes('browser')) return null;
  const state = part.state ?? {};
  if (state.status !== 'completed' && state.status !== 'error') return null;
  const raw = state.status === 'error' ? state.error ?? state.output : state.output ?? state.error;
  return { tool: toolName(part.tool), input: state.input ?? {}, envelope: parseEnvelope(raw), status: state.status, text: text(raw) };
}

const readJson = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } };

async function readCalls(file) {
  let source;
  try { source = await readFile(file, 'utf8'); } catch { return null; }
  const calls = [];
  for (const line of source.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const call = toCall(event);
    if (call) calls.push(call);
  }
  return calls;
}

// An id may be the prefix of a different ref, appear in a quote, or occur only in the
// skipped tail of a batch. Count a candidate only when used as a target.
function usesControl(call, controls) {
  const input = call?.input;
  if (!input) return false;
  const targets = Array.isArray(input.steps) ? input.steps.slice(0,
    call.envelope?.verified?.completed ?? call.envelope?.data?.steps?.length ?? (isFailed(call) ? 0 : input.steps.length)) : [input];
  return controls.some(control => typeof control?.ref === 'string' && control.ref &&
    targets.some(target => target?.ref === control.ref || target?.toRef === control.ref));
}

// ---- per-arm summary ----

/** Failure measures for one arm folder; `root` is the folder each result's evidenceDir is relative to. */
export async function summarizeArm(dir, { root = REPO_ROOT } = {}) {
  const arm = {
    tasks: 0, tasksWithoutRecord: 0, calls: 0, failed: 0, unmetButOk: 0, rate: 0,
    byCategory: Object.fromEntries(CATEGORIES.map(name => [name, 0])), byCode: {},
    perTaskFailed: { median: null, max: null }, perTaskCalls: { median: null }, tasksWithNoFailure: 0,
    coveredAttempts: 0, coveredMaxPerAttempt: 0, coveredConsecutive: 0,
    coveredWithControls: 0, coveredNextUsesControl: 0, coveredControlFailed: 0, coveredControlCovered: 0,
    firstCall: { ok: 0, failed: {} }, callsToFirstSuccess: null
  };
  const perTaskFailed = [];
  const perTaskCalls = [];
  const toFirstSuccess = [];
  const entries = (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const result = await readJson(join(dir, entry.name, 'result.json'));
    const calls = typeof result?.evidenceDir === 'string' ? await readCalls(join(root, result.evidenceDir, 'run-1.jsonl')) : null;
    if (!calls) { arm.tasksWithoutRecord++; continue; }
    arm.tasks++;
    let bad = 0, covers = 0;
    let first = null;
    const categories = calls.map(classify);
    calls.forEach((call, index) => {
      const category = categories[index];
      if (category) {
        arm.failed++; bad++;
        arm.byCategory[category]++;
        bump(arm.byCode, codeOf(call));
        if (category === 'covered') {
          covers++;
          if (categories[index - 1] === 'covered') arm.coveredConsecutive++;
          const controls = call.envelope?.error?.details?.coveredBy?.controls;
          if (Array.isArray(controls) && controls.length) {
            arm.coveredWithControls++;
            if (usesControl(calls[index + 1],controls)) {
              arm.coveredNextUsesControl++;
              if (categories[index + 1]) arm.coveredControlFailed++;
              if (categories[index + 1] === 'covered') arm.coveredControlCovered++;
            }
          }
        }
      } else {
        if (unmetButOk(call)) { arm.unmetButOk++; bad++; }
        if (first === null && call.tool !== 'tabs') first = index + 1;
      }
    });
    if (covers) arm.coveredAttempts++;
    arm.coveredMaxPerAttempt = Math.max(arm.coveredMaxPerAttempt,covers);
    arm.calls += calls.length;
    perTaskFailed.push(bad);
    perTaskCalls.push(calls.length);
    if (!bad) arm.tasksWithNoFailure++;
    if (first !== null) toFirstSuccess.push(first);
    if (calls.length) {
      const category = classify(calls[0]);
      if (category) bump(arm.firstCall.failed, category); else arm.firstCall.ok++;
    }
  }
  arm.rate = arm.calls ? (arm.failed + arm.unmetButOk) / arm.calls : 0;
  arm.perTaskFailed = { median: median(perTaskFailed), max: perTaskFailed.length ? Math.max(...perTaskFailed) : null };
  arm.perTaskCalls = { median: median(perTaskCalls) };
  arm.callsToFirstSuccess = median(toFirstSuccess);
  return arm;
}

// ---- markdown ----

const pct = (count, total) => (total ? (100 * count / total).toFixed(1) : '0.0') + '%';
const num = value => (value === null || value === undefined ? '-' : String(Math.round(value * 100) / 100));
const signed = value => (value > 0 ? '+' : '') + Math.round(value * 100) / 100;
const row = cells => '| ' + cells.join(' | ') + ' |';
const sumValues = counts => Object.values(counts).reduce((a, b) => a + b, 0);

/** `arms` is a list of `{ label, ...summarizeArm() }`; with exactly two a "change" column (second minus first) is added. */
export function renderComparison(arms) {
  const diff = arms.length === 2;
  const header = (first, extra) => [row([first, ...arms.map(arm => arm.label), ...(diff ? [extra] : [])]), row(['---', ...arms.map(() => '---:'), ...(diff ? ['---:'] : [])])];
  const measures = [
    ['tasks', arm => arm.tasks],
    ['tasks without record', arm => arm.tasksWithoutRecord],
    ['browser calls', arm => arm.calls],
    ['failed calls', arm => arm.failed],
    ['unmet but ok', arm => arm.unmetButOk],
    ['failed + unmet', arm => arm.failed + arm.unmetButOk],
    ['rate', arm => arm.rate * 100, value => num(value) + '%', value => signed(value) + ' pp'],
    ['failed per task (median)', arm => arm.perTaskFailed.median],
    ['failed per task (max)', arm => arm.perTaskFailed.max],
    ['calls per task (median)', arm => arm.perTaskCalls.median],
    ['tasks with no failure', arm => arm.tasksWithNoFailure],
    ['attempts with a cover', arm => arm.coveredAttempts],
    ['covers per attempt (max)', arm => arm.coveredMaxPerAttempt],
    ['consecutive cover pairs', arm => arm.coveredConsecutive],
    ['covered with controls', arm => arm.coveredWithControls],
    ['covered, next call uses a control', arm => arm.coveredNextUsesControl],
    ['next call uses a control and fails', arm => arm.coveredControlFailed],
    ['next call uses a control and hits a cover', arm => arm.coveredControlCovered],
    ['first call ok', arm => arm.firstCall.ok],
    ['first call failed', arm => sumValues(arm.firstCall.failed)],
    ['calls to first success (median)', arm => arm.callsToFirstSuccess]
  ];
  const lines = [...header('measure', 'change')];
  for (const [name, pick, show = num, showDiff = signed] of measures) {
    const values = arms.map(pick);
    const change = diff ? [values.every(value => value !== null) ? showDiff(values[1] - values[0]) : '-'] : [];
    lines.push(row([name, ...values.map(value => (value === null ? '-' : show(value))), ...change]));
  }
  lines.push('', ...header('category', 'change'));
  for (const name of CATEGORIES) {
    const counts = arms.map(arm => arm.byCategory[name] ?? 0);
    lines.push(row([name, ...counts.map((count, i) => count + ' (' + pct(count, arms[i].calls) + ')'), ...(diff ? [signed(counts[1] - counts[0])] : [])]));
  }
  return lines.join('\n') + '\n';
}

// ---- CLI ----

function usage(message) {
  if (message) process.stderr.write(message + '\n');
  process.stderr.write(USAGE + '\n');
  process.exit(2);
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: { arm: { type: 'string', multiple: true }, json: { type: 'string' } }, strict: true, allowPositionals: false }));
  } catch (error) {
    return usage(error.message);
  }
  const specs = (values.arm ?? []).map(spec => {
    const at = spec.indexOf('=');
    return at > 0 && at < spec.length - 1 ? { label: spec.slice(0, at), dir: resolve(spec.slice(at + 1)) } : null;
  });
  if (!specs.length || specs.includes(null)) return usage('each --arm needs <label>=<dir>');
  if (new Set(specs.map(spec => spec.label)).size !== specs.length) return usage('arm labels must be unique');
  const arms = [];
  for (const { label, dir } of specs) {
    try { arms.push({ label, ...await summarizeArm(dir) }); } catch (error) { return usage('cannot read arm ' + label + ': ' + error.code); }
  }
  process.stdout.write(renderComparison(arms));
  if (values.json) await writeFile(values.json, JSON.stringify(arms, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
