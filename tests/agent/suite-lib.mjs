// Pure aggregation for run-suite.mjs and compare-suites.mjs. Nothing here reads or keeps a model or provider name.
import { parseArgs } from 'node:util';
import { basename, dirname } from 'node:path';
import { TASK_IDS, WORKPLACE_TASK_IDS, getTask } from './tasks/index.mjs';

export const METRICS = ['modelSteps', 'bridgeCalls', 'executeCalls', 'tokens', 'cacheRead', 'elapsedSec'];

export function parseSuiteArgs(argv) {
  const { values } = parseArgs({ args: argv, options: { tasks: { type: 'string', default: 'all' }, runs: { type: 'string', default: '1' }, parallel: { type: 'string', default: '1' }, label: { type: 'string' } } });
  if (!values.label || !/^[A-Za-z0-9_.-]{1,40}$/.test(values.label) || values.label.startsWith('.')) throw new Error('--label <name> is required: letters, digits, _ . - only');
  const tasks = values.tasks === 'all' ? [...TASK_IDS] : values.tasks === 'workplace' ? [...WORKPLACE_TASK_IDS] : values.tasks.split(',').map(id => getTask(id.trim()).id);
  const runs = Number(values.runs), parallel = Number(values.parallel);
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error('--runs must be 1..20');
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 6) throw new Error('--parallel must be 1..6');
  return { tasks, runs, parallel, label: values.label };
}

/** The runner's evidence folder, from the spec's `MODEL METRICS <dir>/report.html` or `Evidence directory:` line. */
export function evidenceDir(stdout) {
  const report = String(stdout).match(/^MODEL METRICS (.+)$/m)?.[1];
  if (report) return dirname(report.trim());
  return String(stdout).match(/^Evidence directory: (.+)$/m)?.[1]?.trim() ?? null;
}

const num = v => Number.isFinite(v) ? v : null;
/** One row per requested run. Runs the runner never reached count as failures without measurements. */
export function runRows({ metrics, timeline, requested }) {
  const bridge = new Map((timeline?.complete === true ? timeline.runs ?? [] : []).map(r => [r.index, num(r.total)]));
  return Array.from({ length: requested }, (_, i) => {
    const r = metrics?.runs?.find(x => x.index === i + 1), mm = r?.metrics, t = mm?.tokens;
    return { index: i + 1, success: r?.success === true, modelSteps: num(mm?.modelSteps), bridgeCalls: bridge.get(i + 1) ?? null, executeCalls: num(mm?.executeCalls),
      tokens: t && [t.input, t.output, t.reasoning].every(Number.isFinite) ? t.input + t.output + t.reasoning : null, cacheRead: num(t?.cacheRead),
      elapsedSec: Number.isFinite(mm?.elapsedMs) ? Math.round(mm.elapsedMs / 100) / 10 : null, ...(mm?.toolCalls === 0 ? { noToolCalls: true } : {}) };
  });
}

export function stats(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b), n = v.length;
  if (!n) return { median: null, min: null, max: null, n: 0 };
  return { median: n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2, min: v[0], max: v[n - 1], n };
}
/** `noToolRuns`: runs in which the model answered without calling any tool (a refusal, or tool calls written as text).
 *  They are model failures and stay in the success rate; the count explains a step minimum of 1. */
export const aggregate = rows => {
  const silent = rows.filter(r => r.noToolCalls).length;
  return { success: { passed: rows.filter(r => r.success).length, total: rows.length }, ...Object.fromEntries(METRICS.map(k => [k, stats(rows.map(r => r[k]))])), ...(silent ? { noToolRuns: silent } : {}) };
};

/** `tasks`: [{id, requested, evidenceDir, metrics, timeline, note?}]. `env` supplies only Bridge/extension paths, reduced to basenames. */
export function summarizeSuite({ label, env, tasks, startedAt = null }) {
  const first = tasks.find(t => t.metrics)?.metrics;
  const all = [], out = {};
  for (const t of tasks) {
    const rows = runRows(t);
    all.push(...rows);
    out[t.id] = { ...aggregate(rows), evidenceDir: t.evidenceDir ?? null, ...(t.note ? { note: t.note } : {}), runs: rows };
  }
  const base = p => p ? basename(p.replace(/[\\/]+$/, '')) : 'default';
  return { label, startedAt, opencodeVersion: first?.opencodeVersion ?? null, codemode: first?.codemode ?? null, bridge: base(env.AB_BRIDGE_EXE), extension: base(env.AB_EXTENSION_DIR), tasks: out, overall: aggregate(all) };
}

const fmt = v => v === null ? '-' : String(Math.round(v * 10) / 10);
const range = s => s.n ? `${fmt(s.median)} [${fmt(s.min)}-${fmt(s.max)}]` : '-';
const table = rows => { const w = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length))); return rows.map(r => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd()).join('\n'); };
export function renderSuite(suite) {
  const line = (name, a) => [name, `${a.success.passed}/${a.success.total}`, ...METRICS.map(k => range(a[k]))];
  return `suite ${suite.label} · OpenCode ${suite.opencodeVersion ?? '?'} · codemode ${suite.codemode ?? '?'} · bridge ${suite.bridge} · extension ${suite.extension}\n`
    + table([['task', 'success', ...METRICS.map(k => k + ' med [min-max]')], ...Object.entries(suite.tasks).map(([id, a]) => line(id, a)), line('overall', suite.overall)])
    + (suite.overall.noToolRuns ? `\nruns in which the model called no tool (counted as failures): ${suite.overall.noToolRuns}` : '');
}

/** Per task and overall: success rates and median deltas (b - a). Overlapping min-max ranges are "within spread". */
export function compareSuites(a, b) {
  const one = (x, y) => ({ success: { a: x ? `${x.success.passed}/${x.success.total}` : '-', b: y ? `${y.success.passed}/${y.success.total}` : '-' },
    ...Object.fromEntries(METRICS.map(k => {
      const p = x?.[k], q = y?.[k], ok = p?.n > 0 && q?.n > 0;
      return [k, { a: p?.median ?? null, b: q?.median ?? null, delta: ok ? q.median - p.median : null, pct: ok && p.median !== 0 ? Math.round((q.median - p.median) / p.median * 1000) / 10 : null, withinSpread: ok ? p.min <= q.max && q.min <= p.max : null }];
    })) });
  const ids = [...new Set([...Object.keys(a.tasks), ...Object.keys(b.tasks)])];
  return { a: a.label, b: b.label, tasks: Object.fromEntries(ids.map(id => [id, one(a.tasks[id], b.tasks[id])])), overall: one(a.overall, b.overall) };
}
export function renderComparison(cmp) {
  const cell = d => d.delta === null ? `${fmt(d.a)} -> ${fmt(d.b)}` : `${fmt(d.a)} -> ${fmt(d.b)} (${d.delta > 0 ? '+' : ''}${fmt(d.delta)}${d.pct === null ? '' : `, ${d.pct > 0 ? '+' : ''}${d.pct}%`}${d.withinSpread ? ', within spread' : ''})`;
  const line = (name, c) => [name, `${c.success.a} -> ${c.success.b}`, ...METRICS.map(k => cell(c[k]))];
  return `compare ${cmp.a} -> ${cmp.b} (median, delta b-a)\n` + table([['task', 'success', ...METRICS], ...Object.entries(cmp.tasks).map(([id, c]) => line(id, c)), line('overall', cmp.overall)]);
}

/** Replaces the model and provider values (and the bare model id) in text the suite writes or prints. */
export function redactor(env) {
  const model = env.AB_MODEL, provider = env.AB_PERMITTED_PROVIDER;
  const pairs = [[model, '[model]'], [model?.includes('/') ? model.slice(model.indexOf('/') + 1) : null, '[model]'], [provider, '[provider]']].filter(([v]) => v && v.length > 1).sort((x, y) => y[0].length - x[0].length);
  return text => pairs.reduce((s, [v, r]) => s.split(v).join(r), String(text));
}
