#!/usr/bin/env node
/**
 * CI helper for `.github/workflows/upstream-compat.yml`.
 *
 * Modes:
 *   1. --run-probe --harness <h> --os <os> --out <file> [--version <tag>]
 *      Runs `scripts/compat-probe.mjs` and always writes a structured JSON report
 *      (capturing probe failures cleanly so the aggregator job can report them).
 *   2. --reports-dir <dir> [--dry-run]
 *      Reads all `*.json` reports from `<dir>`, summarizes per harness, writes GitHub
 *      Step Summary if GITHUB_STEP_SUMMARY is set, and maintains 1 deduplicated tracking
 *      GitHub Issue per harness when changes, new minor lines, or regressions occur.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LABEL_NAME = 'upstream-compat';

export function issueMarker(harness) {
  return `<!-- upstream-compat:${harness} -->`;
}

export function evaluateHarnessReports(harness, reports) {
  const sorted = [...reports].sort((a, b) => String(a.os ?? a.platform ?? '').localeCompare(String(b.os ?? b.platform ?? '')));
  const versions = [...new Set(sorted.map(r => r.version).filter(Boolean))];
  const version = versions[0] ?? 'unknown';
  let hasBreaking = false;
  let hasChanges = false;
  let hasProbeFailure = false;
  let newMinorLine = false;

  for (const r of sorted) {
    if (r.probeFailed) {
      hasProbeFailure = true;
      hasBreaking = true;
      continue;
    }
    if (r.diff?.hasBreaking || r.diff?.verdict?.verdict === 'incompatible') {
      hasBreaking = true;
    }
    if (r.diff?.hasChanges || r.diff?.newMinorLine || (r.diff?.capabilityDiffs?.length ?? 0) > 0) {
      hasChanges = true;
    }
    if (r.diff?.newMinorLine) {
      newMinorLine = true;
    }
  }

  const severity = hasBreaking || hasProbeFailure ? 'breaking' : hasChanges ? 'change' : 'ok';
  return {
    harness,
    version,
    versions,
    severity,
    needsAttention: severity !== 'ok',
    hasBreaking,
    hasChanges,
    hasProbeFailure,
    newMinorLine,
    reports: sorted,
  };
}

export function buildIssuePayload(summary, { runUrl = '' } = {}) {
  const statusTag = summary.severity === 'breaking'
    ? 'BREAKING / PROBE FAILED'
    : summary.newMinorLine
      ? 'new minor line'
      : 'capability diff';
  const title = `[upstream-compat] ${summary.harness} ${summary.version} (${statusTag})`;

  const lines = [
    issueMarker(summary.harness),
    `# Upstream Compatibility Report — \`${summary.harness}\``,
    '',
    `- **Detected version:** \`${summary.versions.join(', ') || 'unknown'}\``,
    `- **Severity:** \`${summary.severity}\`${summary.newMinorLine ? ' (unverified minor line)' : ''}`,
    ...(runUrl ? [`- **Workflow run:** ${runUrl}`] : []),
    '',
    '## Platform Probe Results',
    '',
    '| Runner OS | Version | Verdict | Missing Contracts | Capability Diffs | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const r of summary.reports) {
    const os = r.os ?? r.platform ?? 'unknown';
    if (r.probeFailed) {
      lines.push(`| \`${os}\` | \`${r.version ?? '-'}\` | \`probe-failed\` | - | - | ${String(r.error ?? 'Unknown error').replaceAll('|', '\\|').slice(0, 200)} |`);
      continue;
    }
    const verdict = r.diff?.verdict?.verdict ?? 'unknown';
    const missing = (r.missingContracts ?? []).length ? r.missingContracts.map(m => `\`${m}\``).join(', ') : 'none';
    const diffs = (r.diff?.capabilityDiffs ?? []).length
      ? r.diff.capabilityDiffs.map(d => `\`${d.featureId}\` (${d.expected} -> ${d.actual})`).join(', ')
      : 'none';
    const note = r.diff?.newMinorLine ? `new minor line \`${r.diff.verdict?.minorLine}.x\`` : 'ok';
    lines.push(`| \`${os}\` | \`${r.version ?? '-'}\` | \`${verdict}\` | ${missing} | ${diffs} | ${note} |`);
  }

  lines.push('');
  lines.push('## Recommended Next Steps');
  lines.push('');
  if (summary.severity === 'breaking') {
    lines.push(`1. Reproduce locally without LLM calls: \`node scripts/compat-probe.mjs --harness ${summary.harness} --latest\``);
    lines.push('2. Check whether required OpenAPI / RPC / ACP contracts changed or broke on Linux/Windows.');
    lines.push('3. Update Bridge/Extension adapters and `protocol/compatibility.json`, then regenerate `docs/compatibility.md` with `node scripts/generate-compatibility-doc.mjs`.');
  } else {
    lines.push(`1. Verify locally: \`node scripts/compat-probe.mjs --harness ${summary.harness} --latest\``);
    lines.push(`2. Add the verified minor line and snapshot to \`protocol/compatibility.json\`, then run \`node scripts/generate-compatibility-doc.mjs\`.`);
  }
  lines.push('');

  return { title, body: lines.join('\n'), labels: [LABEL_NAME] };
}

export async function syncHarnessIssue(summary, api, opts = {}) {
  const marker = issueMarker(summary.harness);
  const openIssues = await api.listOpenIssues();
  const existing = openIssues.find(issue => typeof issue.body === 'string' && issue.body.includes(marker));

  if (summary.needsAttention) {
    const payload = buildIssuePayload(summary, opts);
    if (existing) {
      await api.updateIssue(existing.number, payload);
      return { action: 'updated', number: existing.number };
    }
    const created = await api.createIssue(payload);
    return { action: 'created', number: created?.number };
  }

  if (existing) {
    const note = `Upstream compatibility probe is clean again for \`${summary.harness}\` \`${summary.version}\` across ${summary.reports.map(r => r.os ?? r.platform).join(', ')}.${opts.runUrl ? ` (${opts.runUrl})` : ''}`;
    await api.commentIssue(existing.number, note);
    await api.closeIssue(existing.number);
    return { action: 'closed', number: existing.number };
  }
  return { action: 'noop' };
}

function createGitHubApi({ repo, token }) {
  const base = `https://api.github.com/repos/${repo}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'agent-browser-upstream-compat',
  };

  async function req(method, path, body) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub API ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return res.status === 204 ? null : res.json();
  }

  async function ensureLabel() {
    try {
      await req('POST', '/labels', {
        name: LABEL_NAME,
        color: '1d76db',
        description: 'Automated upstream harness compatibility tracking',
      });
    } catch {
      // Label already exists or no label-create permission; ignore cleanly.
    }
  }

  return {
    listOpenIssues: async () => req('GET', `/issues?state=open&per_page=100`),
    createIssue: async payload => {
      await ensureLabel();
      return req('POST', '/issues', payload);
    },
    updateIssue: async (number, payload) => req('PATCH', `/issues/${number}`, { title: payload.title, body: payload.body }),
    commentIssue: async (number, body) => req('POST', `/issues/${number}/comments`, { body }),
    closeIssue: async number => req('PATCH', `/issues/${number}`, { state: 'closed' }),
  };
}

async function collectReports(dir) {
  const found = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.json')) {
        found.push(JSON.parse(await readFile(full, 'utf8')));
      }
    }
  }
  await walk(dir);
  return found;
}

async function runSingleProbe({ harness, os, out, version }) {
  const probeArgs = [join(ROOT, 'scripts/compat-probe.mjs'), '--harness', harness, '--out', resolve(out)];
  if (version && version.trim()) {
    probeArgs.push('--download', version.trim());
  } else {
    probeArgs.push('--latest');
  }
  try {
    execFileSync(process.execPath, probeArgs, { cwd: ROOT, stdio: 'inherit' });
    const parsed = JSON.parse(await readFile(resolve(out), 'utf8'));
    parsed.os = os;
    await writeFile(resolve(out), JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  } catch (error) {
    const failureReport = {
      probedAt: new Date().toISOString(),
      os,
      platform: process.platform,
      arch: process.arch,
      harness,
      version: version || 'latest',
      probeFailed: true,
      error: error?.message || String(error),
    };
    await mkdir(dirname(resolve(out)), { recursive: true });
    await writeFile(resolve(out), JSON.stringify(failureReport, null, 2) + '\n', 'utf8');
    console.error(`Probe failed for ${harness} on ${os}: ${failureReport.error}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'run-probe': { type: 'boolean', default: false },
      harness: { type: 'string' },
      os: { type: 'string', default: process.platform },
      version: { type: 'string', default: '' },
      out: { type: 'string' },
      'reports-dir': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  if (values['run-probe']) {
    if (!values.harness || !values.out) {
      throw new Error('--run-probe requires --harness and --out');
    }
    await runSingleProbe({
      harness: values.harness,
      os: values.os,
      out: values.out,
      version: values.version,
    });
    return;
  }

  if (!values['reports-dir']) {
    throw new Error('Specify --run-probe or --reports-dir <dir>');
  }

  const allReports = await collectReports(resolve(values['reports-dir']));
  const byHarness = new Map();
  for (const r of allReports) {
    if (!r?.harness) continue;
    if (!byHarness.has(r.harness)) byHarness.set(r.harness, []);
    byHarness.get(r.harness).push(r);
  }

  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const token = process.env.GITHUB_TOKEN ?? '';
  const runUrl = process.env.GITHUB_SERVER_URL && repo && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '';

  const api = !values['dry-run'] && repo && token ? createGitHubApi({ repo, token }) : null;
  const summaryLines = ['## Upstream Harness Compatibility Probe Summary', ''];

  for (const harness of ['opencode', 'pi', 'omp']) {
    const reports = byHarness.get(harness);
    if (!reports?.length) continue;
    const summary = evaluateHarnessReports(harness, reports);
    summaryLines.push(`- **${harness}** \`${summary.version}\`: severity=\`${summary.severity}\`, platforms=${summary.reports.map(r => r.os ?? r.platform).join(', ')}`);
    if (api) {
      const result = await syncHarnessIssue(summary, api, { runUrl });
      console.log(`[${harness}] severity=${summary.severity} issue=${result.action}${result.number ? ` #${result.number}` : ''}`);
    } else {
      console.log(`[${harness}] dry-run severity=${summary.severity} needsAttention=${summary.needsAttention}`);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryLines.join('\n') + '\n', 'utf8');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
