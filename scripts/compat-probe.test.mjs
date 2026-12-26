import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  parseSemver,
  compareSemver,
  minorLineOf,
  evaluateVerdict,
  probeOpenCodeOpenApi,
  diffAgainstManifest,
  selectReleaseAsset,
} from './compat-probe.mjs';

const manifest = JSON.parse(
  await readFile(new URL('../protocol/compatibility.json', import.meta.url), 'utf8'),
);

test('parseSemver parses opencode/pi/omp version strings with optional prefixes and prerelease', () => {
  assert.deepEqual(parseSemver('opencode v2.6.7'), { major: 2, minor: 6, patch: 7, prerelease: null, raw: '2.6.7' });
  assert.deepEqual(parseSemver('1.12.0'), { major: 1, minor: 12, patch: 0, prerelease: null, raw: '1.12.0' });
  assert.deepEqual(parseSemver('omp/19.8.14'), { major: 19, minor: 8, patch: 14, prerelease: null, raw: '19.8.14' });
  assert.deepEqual(parseSemver('v3.0.0-rc.1'), { major: 3, minor: 0, patch: 0, prerelease: 'rc.1', raw: '3.0.0-rc.1' });
  assert.equal(parseSemver('not-a-version'), null);
  assert.equal(minorLineOf(parseSemver('2.6.7')), '2.6');
  assert.ok(compareSemver(parseSemver('2.6.7'), parseSemver('2.2.0')) > 0);
  assert.ok(compareSemver(parseSemver('2.1.9'), parseSemver('2.2.0')) < 0);
  assert.ok(compareSemver(parseSemver('3.0.0'), parseSemver('2.6.7')) > 0);
});

test('evaluateVerdict implements the 4-state verdict matrix across OpenCode, Pi, and OMP', () => {
  // OpenCode 1.x -> hard incompatible even if contracts somehow looked ok
  assert.equal(evaluateVerdict(manifest, 'opencode', '1.19.6', []).verdict, 'incompatible');
  // OpenCode 2.1.0 -> below baseline 2.2.0, required contracts pass -> legacy
  assert.equal(evaluateVerdict(manifest, 'opencode', '2.1.0', []).verdict, 'legacy');
  // OpenCode 2.6.99 -> same verified minor line 2.6 -> verified
  assert.equal(evaluateVerdict(manifest, 'opencode', '2.6.99', []).verdict, 'verified');
  // OpenCode 2.7.0 / 3.0.0 -> >= baseline, untested minor/major, contracts pass -> compatible
  assert.equal(evaluateVerdict(manifest, 'opencode', '2.7.0', []).verdict, 'compatible');
  assert.equal(evaluateVerdict(manifest, 'opencode', '3.0.0', []).verdict, 'compatible');
  // Missing required contract -> incompatible even on a verified version
  const broken = evaluateVerdict(manifest, 'opencode', '2.6.7', ['POST /api/session/{sessionID}/prompt']);
  assert.equal(broken.verdict, 'incompatible');
  assert.deepEqual(broken.missingContracts, ['POST /api/session/{sessionID}/prompt']);

  // Pi: 1.7.0 legacy, 1.8.0..1.12.x verified, 1.13.0 / 2.0.0 compatible
  assert.equal(evaluateVerdict(manifest, 'pi', '1.7.0', []).verdict, 'legacy');
  assert.equal(evaluateVerdict(manifest, 'pi', '1.8.0', []).verdict, 'verified');
  assert.equal(evaluateVerdict(manifest, 'pi', '1.12.5', []).verdict, 'verified');
  assert.equal(evaluateVerdict(manifest, 'pi', '1.13.0', []).verdict, 'compatible');
  assert.equal(evaluateVerdict(manifest, 'pi', '2.0.0', []).verdict, 'compatible');

  // OMP: 19.7.1 legacy, 19.8.14 verified, 19.9.0 / 20.0.0 compatible
  assert.equal(evaluateVerdict(manifest, 'omp', '19.7.1', []).verdict, 'legacy');
  assert.equal(evaluateVerdict(manifest, 'omp', '19.8.14', []).verdict, 'verified');
  assert.equal(evaluateVerdict(manifest, 'omp', '19.9.0', []).verdict, 'compatible');
  assert.equal(evaluateVerdict(manifest, 'omp', '20.0.0', []).verdict, 'compatible');
});

test('probeOpenCodeOpenApi extracts required contracts and all capability flags from stored 2.4.5 and 2.5.1 specs', async () => {
  const spec245 = JSON.parse(await readFile(new URL('../docs/reference/opencode-2.4.5-openapi.json', import.meta.url), 'utf8'));
  const spec251 = JSON.parse(await readFile(new URL('../docs/reference/opencode-2.5.1-openapi.json', import.meta.url), 'utf8'));
  const p245 = probeOpenCodeOpenApi(spec245);
  const p251 = probeOpenCodeOpenApi(spec251);

  assert.deepEqual(p245.missingContracts, []);
  assert.equal(p245.capabilities.automation, true);
  assert.equal(p245.capabilities.fsWrite, true);
  assert.equal(p245.capabilities.instructions, true);
  assert.equal(p245.capabilities.durableLog, true);
  assert.equal(p245.capabilities.contextUsage, false);

  assert.deepEqual(p251.missingContracts, []);
  assert.equal(p251.capabilities.contextUsage, true);
  assert.equal(p251.capabilities.automation, true);
  assert.equal(p251.capabilities.fsWrite, true);

  // Removing a required path is flagged immediately
  const broken = structuredClone(spec251);
  delete broken.paths['/api/session/{sessionID}/prompt'];
  const pBroken = probeOpenCodeOpenApi(broken);
  assert.ok(pBroken.missingContracts.some(item => item.includes('/prompt')));
});

test('diffAgainstManifest detects new unverified minor lines and capability changes', () => {
  const same = diffAgainstManifest(manifest, {
    harness: 'opencode',
    version: '2.6.7',
    missingContracts: [],
    capabilities: {
      pointerEvidence: true, mcpElicitation: true, codeMode: true, models: true, agents: true,
      inbox: true, durableLog: true, forms: true, permissions: true, savedPermissions: true,
      instructions: true, skills: true, fsWrite: true, vcs: true, jobs: true, usageLimits: true,
      automation: true, contextUsage: true,
    },
  });
  assert.equal(same.hasBreaking, false);
  assert.equal(same.newMinorLine, false);
  assert.deepEqual(same.capabilityDiffs, []);

  const newer = diffAgainstManifest(manifest, {
    harness: 'opencode',
    version: '2.7.0',
    missingContracts: [],
    capabilities: {
      pointerEvidence: true, mcpElicitation: true, codeMode: true, models: true, agents: true,
      inbox: true, durableLog: true, forms: true, permissions: true, savedPermissions: true,
      instructions: true, skills: true, fsWrite: false, vcs: true, jobs: true, usageLimits: true,
      automation: true, contextUsage: true,
    },
  });
  assert.equal(newer.newMinorLine, true);
  assert.equal(newer.hasBreaking, true);
  assert.ok(newer.capabilityDiffs.some(d => d.featureId === 'fsWrite' && d.actual === false));
});

test('selectReleaseAsset picks the matching Linux/Windows x64 binary and checksum asset', () => {
  const oc = selectReleaseAsset('opencode', [
    { name: 'opencode-linux-x64.tar.gz', browser_download_url: 'https://example/oc.tgz' },
    { name: 'opencode-windows-x64.zip', browser_download_url: 'https://example/oc.zip' },
    { name: 'SHA256SUMS', browser_download_url: 'https://example/SHA256SUMS' },
  ], 'linux', 'x64');
  assert.equal(oc.asset.name, 'opencode-linux-x64.tar.gz');
  assert.equal(oc.checksum.name, 'SHA256SUMS');

  const ompWin = selectReleaseAsset('omp', [
    { name: 'omp-linux-x64', browser_download_url: 'https://example/omp' },
    { name: 'omp-windows-x64.exe', browser_download_url: 'https://example/omp.exe' },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://example/SHA256SUMS.txt' },
  ], 'win32', 'x64');
  assert.equal(ompWin.asset.name, 'omp-windows-x64.exe');
  assert.equal(ompWin.checksum.name, 'SHA256SUMS.txt');
});
