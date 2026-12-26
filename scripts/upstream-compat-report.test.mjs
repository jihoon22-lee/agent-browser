import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIssuePayload,
  evaluateHarnessReports,
  syncHarnessIssue,
} from './upstream-compat-report.mjs';

test('evaluateHarnessReports ignores unchanged verified runs and flags breaking/new-minor/failure runs', () => {
  const clean = evaluateHarnessReports('opencode', [
    {
      os: 'ubuntu-24.04',
      harness: 'opencode',
      version: '2.6.7',
      diff: { verdict: { verdict: 'verified', minorLine: '2.6' }, hasBreaking: false, hasChanges: false, newMinorLine: false, capabilityDiffs: [] },
    },
    {
      os: 'windows-2022',
      harness: 'opencode',
      version: '2.6.7',
      diff: { verdict: { verdict: 'verified', minorLine: '2.6' }, hasBreaking: false, hasChanges: false, newMinorLine: false, capabilityDiffs: [] },
    },
  ]);
  assert.equal(clean.needsAttention, false);
  assert.equal(clean.severity, 'ok');

  const newMinor = evaluateHarnessReports('pi', [
    {
      os: 'ubuntu-24.04',
      harness: 'pi',
      version: '1.13.0',
      diff: { verdict: { verdict: 'compatible', minorLine: '1.13' }, hasBreaking: false, hasChanges: true, newMinorLine: true, capabilityDiffs: [] },
    },
  ]);
  assert.equal(newMinor.needsAttention, true);
  assert.equal(newMinor.severity, 'change');

  const broken = evaluateHarnessReports('omp', [
    {
      os: 'windows-2022',
      harness: 'omp',
      probeFailed: true,
      error: 'Download SHA-256 mismatch',
    },
  ]);
  assert.equal(broken.needsAttention, true);
  assert.equal(broken.severity, 'breaking');
});

test('buildIssuePayload includes stable marker, title, and cross-platform details', () => {
  const summary = evaluateHarnessReports('opencode', [
    {
      os: 'ubuntu-24.04',
      harness: 'opencode',
      version: '2.7.0',
      missingContracts: [],
      diff: {
        verdict: { verdict: 'compatible', minorLine: '2.7' },
        hasBreaking: false,
        hasChanges: true,
        newMinorLine: true,
        capabilityDiffs: [{ featureId: 'serverAutomation', expected: 'supported', actual: 'unsupported', breaking: false }],
      },
    },
    {
      os: 'windows-2022',
      harness: 'opencode',
      version: '2.7.0',
      missingContracts: ['/api/mcp'],
      diff: {
        verdict: { verdict: 'incompatible', minorLine: '2.7' },
        hasBreaking: true,
        hasChanges: true,
        newMinorLine: true,
        capabilityDiffs: [],
      },
    },
  ]);
  const payload = buildIssuePayload(summary, { runUrl: 'https://github.com/example/repo/actions/runs/123' });
  assert.match(payload.title, /\[upstream-compat\] opencode 2\.7\.0/);
  assert.match(payload.body, /<!-- upstream-compat:opencode -->/);
  assert.match(payload.body, /ubuntu-24\.04/);
  assert.match(payload.body, /windows-2022/);
  assert.match(payload.body, /\/api\/mcp/);
  assert.match(payload.body, /actions\/runs\/123/);
});

test('syncHarnessIssue creates once, updates existing deduplicated issue, and closes when resolved', async () => {
  const calls = [];
  const api = {
    listOpenIssues: async () => [],
    createIssue: async payload => { calls.push({ op: 'create', payload }); return { number: 42 }; },
    updateIssue: async (number, payload) => { calls.push({ op: 'update', number, payload }); return { number }; },
    commentIssue: async (number, body) => { calls.push({ op: 'comment', number, body }); },
    closeIssue: async number => { calls.push({ op: 'close', number }); },
  };

  const changeSummary = evaluateHarnessReports('pi', [
    {
      os: 'ubuntu-24.04',
      harness: 'pi',
      version: '1.13.0',
      diff: { verdict: { verdict: 'compatible', minorLine: '1.13' }, hasBreaking: false, hasChanges: true, newMinorLine: true, capabilityDiffs: [] },
    },
  ]);
  await syncHarnessIssue(changeSummary, api, {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'create');

  // Existing open issue with matching marker is updated in place (deduplicated).
  api.listOpenIssues = async () => [{ number: 42, title: 'old', body: '<!-- upstream-compat:pi -->\nold' }];
  await syncHarnessIssue(changeSummary, api, {});
  assert.equal(calls.length, 2);
  assert.equal(calls[1].op, 'update');
  assert.equal(calls[1].number, 42);

  // Clean probe closes the previously open tracking issue with a comment.
  const cleanSummary = evaluateHarnessReports('pi', [
    {
      os: 'ubuntu-24.04',
      harness: 'pi',
      version: '1.13.0',
      diff: { verdict: { verdict: 'verified', minorLine: '1.13' }, hasBreaking: false, hasChanges: false, newMinorLine: false, capabilityDiffs: [] },
    },
  ]);
  await syncHarnessIssue(cleanSummary, api, {});
  assert.equal(calls.length, 4);
  assert.equal(calls[2].op, 'comment');
  assert.equal(calls[3].op, 'close');
});
