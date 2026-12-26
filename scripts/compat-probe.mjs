#!/usr/bin/env node
/**
 * Isolated zero-LLM compatibility probe for OpenCode, Pi, and OMP binaries.
 * Evaluates required protocol contracts and optional capabilities against protocol/compatibility.json.
 *
 * Usage:
 *   node scripts/compat-probe.mjs --harness opencode --executable /path/to/opencode
 *   node scripts/compat-probe.mjs --harness pi --download v1.12.0
 *   node scripts/compat-probe.mjs --harness omp --latest --strict
 */
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = join(ROOT, 'protocol/compatibility.json');

export function parseSemver(input) {
  const cleaned = String(input ?? '').trim()
    .replace(/^(?:opencode\s+|omp\/|pi\s+)/i, '')
    .replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
    raw: `${match[1]}.${match[2]}.${match[3]}${match[4] ? '-' + match[4] : ''}`,
  };
}

export function compareSemver(a, b) {
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease.localeCompare(b.prerelease);
}

export function minorLineOf(sem) {
  return sem ? `${sem.major}.${sem.minor}` : null;
}

export function evaluateVerdict(manifest, harness, versionStr, missingContracts = []) {
  const spec = manifest.harnesses[harness];
  if (!spec) throw new Error(`Unknown harness: ${harness}`);
  const parsed = parseSemver(versionStr);
  const baseline = parseSemver(spec.baseline);
  const minorLine = minorLineOf(parsed);
  const missing = [...missingContracts];

  if (!parsed) {
    return {
      verdict: 'incompatible',
      harness,
      version: String(versionStr ?? ''),
      minorLine: null,
      baseline: spec.baseline,
      verifiedLine: false,
      missingContracts: missing,
      reason: `${spec.label} 버전을 해석하지 못했습니다(${versionStr ?? '없음'}).`,
    };
  }
  if ((spec.hardRejectMajors ?? []).includes(parsed.major)) {
    return {
      verdict: 'incompatible',
      harness,
      version: parsed.raw,
      minorLine,
      baseline: spec.baseline,
      verifiedLine: false,
      missingContracts: missing,
      reason: spec.hardRejectReason ?? `${spec.label} ${parsed.raw}은 더 이상 지원하지 않습니다. ${spec.baseline} 이상으로 업그레이드하세요.`,
    };
  }
  if (missing.length > 0) {
    return {
      verdict: 'incompatible',
      harness,
      version: parsed.raw,
      minorLine,
      baseline: spec.baseline,
      verifiedLine: false,
      missingContracts: missing,
      reason: `필수 프로토콜 계약이 누락되었습니다: ${missing.join(', ')}`,
    };
  }
  if (compareSemver(parsed, baseline) < 0) {
    return {
      verdict: 'legacy',
      harness,
      version: parsed.raw,
      minorLine,
      baseline: spec.baseline,
      verifiedLine: false,
      missingContracts: [],
      reason: `공식 지원 기준선(${spec.label} ${spec.baseline}+) 미만 구버전입니다. 필수 계약이 확인되어 실행하지만 일부 기능이 제한될 수 있습니다.`,
    };
  }
  const verifiedLine = (spec.verifiedMinorLines ?? []).includes(minorLine);
  if (verifiedLine) {
    return {
      verdict: 'verified',
      harness,
      version: parsed.raw,
      minorLine,
      baseline: spec.baseline,
      verifiedLine: true,
      missingContracts: [],
      reason: `${spec.label} ${minorLine}.x 실측 검증 마이너 라인입니다.`,
    };
  }
  return {
    verdict: 'compatible',
    harness,
    version: parsed.raw,
    minorLine,
    baseline: spec.baseline,
    verifiedLine: false,
    missingContracts: [],
    reason: `미검증 신규 버전(${spec.label} ${minorLine}.x)이지만 필수 프로토콜 계약을 충족합니다.`,
  };
}

function hasPath(paths, pattern) {
  if (!paths || typeof paths !== 'object') return false;
  if (pattern in paths) return true;
  if (typeof pattern === 'string' && pattern.includes('{')) {
    const regex = new RegExp('^' + pattern.replace(/\{[^}]+\}/g, '\\{[^}]+\\}') + '$');
    return Object.keys(paths).some(key => regex.test(key));
  }
  return false;
}

function hasMethod(paths, pattern, method) {
  if (!paths || typeof paths !== 'object') return false;
  const regex = pattern.includes('{')
    ? new RegExp('^' + pattern.replace(/\{[^}]+\}/g, '\\{[^}]+\\}') + '$')
    : null;
  for (const [key, item] of Object.entries(paths)) {
    if ((regex ? regex.test(key) : key === pattern) && item && typeof item === 'object' && method in item) {
      return true;
    }
  }
  return false;
}

function hasSchemaProp(schemas, name, prop) {
  const schema = schemas?.[name];
  if (!schema || typeof schema !== 'object') return false;
  if (schema.properties && prop in schema.properties) return true;
  for (const list of [schema.allOf, schema.anyOf, schema.oneOf]) {
    if (Array.isArray(list) && list.some(sub => sub?.properties && prop in sub.properties)) return true;
  }
  return false;
}

export function probeOpenCodeOpenApi(spec) {
  const paths = spec?.paths ?? {};
  const schemas = spec?.components?.schemas ?? {};
  const requiredChecks = [
    ['GET /api/info', hasMethod(paths, '/api/info', 'get')],
    ['GET /api/session', hasMethod(paths, '/api/session', 'get')],
    ['POST /api/session', hasMethod(paths, '/api/session', 'post')],
    ['POST /api/session/{sessionID}/prompt', hasMethod(paths, '/api/session/{sessionID}/prompt', 'post')],
    ['GET /api/session/{sessionID}/message', hasMethod(paths, '/api/session/{sessionID}/message', 'get')],
    ['GET /api/session/active', hasMethod(paths, '/api/session/active', 'get')],
    ['POST /api/session/{sessionID}/interrupt', hasMethod(paths, '/api/session/{sessionID}/interrupt', 'post')],
    ['GET /api/event', hasMethod(paths, '/api/event', 'get')],
    ['GET /api/provider', hasMethod(paths, '/api/provider', 'get')],
    ['GET /api/model', hasMethod(paths, '/api/model', 'get')],
    ['GET /api/mcp', hasMethod(paths, '/api/mcp', 'get')],
  ];
  const missingContracts = requiredChecks.filter(([, ok]) => !ok).map(([name]) => name);

  const hasForm = hasPath(paths, '/api/form') && hasMethod(paths, '/api/session/{sessionID}/form/{formID}/reply', 'post');
  const hasMcpLocalCodemode =
    hasSchemaProp(schemas, 'Mcp.LocalConfigEncoded', 'codemode') ||
    hasSchemaProp(schemas, 'McpLocalConfig', 'codemode') ||
    Object.values(schemas).some(s => s?.properties && 'codemode' in s.properties && 'command' in s.properties);
  const hasMcpProtocol =
    hasSchemaProp(schemas, 'Mcp.LocalConfigEncoded', 'protocol') ||
    Object.values(schemas).some(s => s?.properties && 'protocol' in s.properties && 'command' in s.properties);

  const capabilities = {
    pointerEvidence: hasMethod(paths, '/api/model', 'get') && hasMethod(paths, '/api/session/{sessionID}/message', 'get'),
    mcpElicitation: hasForm && hasMcpProtocol,
    codeMode: hasMcpLocalCodemode,
    models: hasMethod(paths, '/api/provider', 'get') && hasMethod(paths, '/api/model', 'get'),
    agents: hasMethod(paths, '/api/agent', 'get'),
    forms: hasForm,
    permissions: hasPath(paths, '/api/permission/request'),
    savedPermissions: hasPath(paths, '/api/permission/saved'),
    inbox: hasPath(paths, '/api/session/{sessionID}/inbox'),
    jobs: hasPath(paths, '/api/experimental/job'),
    artifacts: hasPath(paths, '/api/experimental/artifacts'),
    durableLog: hasPath(paths, '/api/experimental/session/{sessionID}/log'),
    instructions: hasPath(paths, '/api/experimental/session/{sessionID}/instructions/entries/{key}'),
    skills: hasPath(paths, '/api/experimental/session/{sessionID}/skill'),
    commands: hasMethod(paths, '/api/command', 'get'),
    shell: hasMethod(paths, '/api/session/{sessionID}/shell', 'post'),
    diff: hasMethod(paths, '/api/session/{sessionID}/diff', 'get'),
    revert: hasMethod(paths, '/api/session/{sessionID}/revert/stage', 'post'),
    projects: hasMethod(paths, '/api/project', 'get'),
    vcs: hasPath(paths, '/api/vcs'),
    usageLimits: hasPath(paths, '/api/experimental/usage/limits'),
    background: hasPath(paths, '/api/session/{sessionID}/background'),
    automation: hasPath(paths, '/api/experimental/automation'),
    fsWrite: hasPath(paths, '/api/experimental/fs/write'),
    contextUsage: hasPath(paths, '/api/experimental/session/{sessionID}/context/usage') || hasPath(paths, '/api/session/{sessionID}/context/usage'),
    sessionAssets: Object.keys(paths).some(k => /\/asset\b|\/assets\b/.test(k)),
  };

  const pathCount = Object.keys(paths).length;
  const schemaCount = Object.keys(schemas).length;
  return { missingContracts, capabilities, metrics: { pathCount, schemaCount } };
}

export function diffAgainstManifest(manifest, probe) {
  const verdict = evaluateVerdict(manifest, probe.harness, probe.version, probe.missingContracts ?? []);
  const spec = manifest.harnesses[probe.harness];
  const parsed = parseSemver(probe.version);
  const minorLine = minorLineOf(parsed);
  const newMinorLine = Boolean(parsed && !(spec.verifiedMinorLines ?? []).includes(minorLine) && compareSemver(parsed, parseSemver(spec.baseline)) >= 0);

  const capabilityDiffs = [];
  for (const feature of manifest.features) {
    const rule = feature.harnesses[probe.harness];
    if (!rule || !rule.capabilityKey) continue;
    if (!(rule.capabilityKey in (probe.capabilities ?? {}))) continue;
    const actual = Boolean(probe.capabilities[rule.capabilityKey]);
    const sinceSem = rule.since ? parseSemver(rule.since) : null;
    const expected =
      rule.status === 'supported' && (!sinceSem || !parsed || compareSemver(parsed, sinceSem) >= 0);
    if (actual !== expected) {
      capabilityDiffs.push({
        featureId: feature.id,
        capabilityKey: rule.capabilityKey,
        expected,
        actual,
        breaking: expected && !actual,
      });
    }
  }

  const hasBreaking =
    verdict.verdict === 'incompatible' || capabilityDiffs.some(diff => diff.breaking);
  const hasChanges = hasBreaking || newMinorLine || capabilityDiffs.length > 0;

  return {
    verdict,
    newMinorLine,
    capabilityDiffs,
    hasBreaking,
    hasChanges,
  };
}

export function selectReleaseAsset(harness, assets, platform = process.platform, arch = process.arch) {
  const archTag = arch === 'arm64' ? 'arm64' : 'x64';
  let name;
  let checksumName;
  if (harness === 'opencode') {
    name = platform === 'win32'
      ? `opencode-windows-${archTag}.zip`
      : `opencode-linux-${archTag}.tar.gz`;
    checksumName = 'SHA256SUMS';
  } else if (harness === 'pi') {
    name = platform === 'win32'
      ? `pi-windows-${archTag}.zip`
      : `pi-linux-${archTag}.tar.gz`;
    checksumName = 'SHA256SUMS';
  } else if (harness === 'omp') {
    name = platform === 'win32'
      ? `omp-windows-${archTag}.exe`
      : `omp-linux-${archTag}`;
    checksumName = 'SHA256SUMS.txt';
  } else {
    throw new Error(`Unknown harness: ${harness}`);
  }
  const asset = assets.find(item => item.name === name);
  const checksum = assets.find(item => item.name === checksumName);
  if (!asset) {
    throw new Error(`Release asset ${name} not found (available: ${assets.map(a => a.name).join(', ')})`);
  }
  return { asset, checksum: checksum ?? null };
}

function githubHeaders() {
  const headers = {
    'User-Agent': 'agent-browser-compat-probe',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
}

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
  return response.json();
}

async function resolveRelease(repo, harness, target) {
  const headers = githubHeaders();
  if (target && target !== 'latest') {
    const tag = target.startsWith('v') ? target : `v${target}`;
    return fetchJson(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, headers);
  }
  const list = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=30`, headers);
  const found = list.find(rel => {
    if (rel.draft || rel.prerelease) return false;
    const sem = parseSemver(rel.tag_name);
    if (!sem || sem.prerelease) return false;
    if (harness === 'opencode' && sem.major < 2) return false;
    return true;
  });
  if (!found) throw new Error(`No stable release found for ${repo}`);
  return found;
}

async function findExecutable(dir, harness) {
  const wanted = process.platform === 'win32'
    ? new Set([`${harness}.exe`, `${harness}.cmd`])
    : new Set([harness]);
  async function walk(current, depth = 0) {
    if (depth > 4) return null;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isFile() && wanted.has(entry.name.toLowerCase())) return full;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const nested = await walk(join(current, entry.name), depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  }
  const found = await walk(dir);
  if (!found) throw new Error(`Could not locate ${harness} executable inside ${dir}`);
  return found;
}

export async function downloadReleaseBinary(manifest, harness, target, destDir) {
  const repo = manifest.harnesses[harness].repo;
  const release = await resolveRelease(repo, harness, target);
  const { asset, checksum } = selectReleaseAsset(harness, release.assets ?? []);
  const downloadPath = join(destDir, asset.name);
  const response = await fetch(asset.browser_download_url, {
    headers: { 'User-Agent': 'agent-browser-compat-probe' },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${asset.name}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(downloadPath, bytes);

  if (checksum) {
    const sumRes = await fetch(checksum.browser_download_url, {
      headers: { 'User-Agent': 'agent-browser-compat-probe' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!sumRes.ok) throw new Error(`HTTP ${sumRes.status} downloading ${checksum.name}`);
    const text = await sumRes.text();
    const expectedLine = text.split(/\r?\n/).find(line => line.trim().endsWith(asset.name));
    if (!expectedLine) throw new Error(`Checksum entry for ${asset.name} not found in ${checksum.name}`);
    const expectedHash = expectedLine.trim().split(/\s+/)[0].toLowerCase();
    const actualHash = createHash('sha256').update(bytes).digest('hex').toLowerCase();
    if (actualHash !== expectedHash) {
      throw new Error(`SHA-256 mismatch for ${asset.name}: expected ${expectedHash}, got ${actualHash}`);
    }
  }

  const extractDir = join(destDir, 'bin');
  await mkdir(extractDir, { recursive: true });
  let executable;
  if (asset.name.endsWith('.tar.gz')) {
    await execFileAsync('tar', ['-xzf', downloadPath, '-C', extractDir]);
    executable = await findExecutable(extractDir, harness);
  } else if (asset.name.endsWith('.zip')) {
    if (process.platform === 'win32') {
      await execFileAsync('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `Expand-Archive -LiteralPath '${downloadPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ]);
    } else {
      await execFileAsync('unzip', ['-q', downloadPath, '-d', extractDir]);
    }
    executable = await findExecutable(extractDir, harness);
  } else {
    executable = join(extractDir, process.platform === 'win32' ? `${harness}.exe` : harness);
    await writeFile(executable, bytes);
  }
  if (process.platform !== 'win32') await chmod(executable, 0o755);
  return { executable, releaseTag: release.tag_name, assetName: asset.name, verifiedChecksum: Boolean(checksum) };
}

async function ephemeralPort() {
  const srv = createServer();
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(0, '127.0.0.1', res); });
  const port = srv.address().port;
  await new Promise((res, rej) => srv.close(err => err ? rej(err) : res()));
  return port;
}

async function isolatedEnv(tempRoot, extra = {}) {
  const dirs = {
    home: join(tempRoot, 'home'),
    config: join(tempRoot, 'config'),
    data: join(tempRoot, 'data'),
    cache: join(tempRoot, 'cache'),
    state: join(tempRoot, 'state'),
    work: join(tempRoot, 'work'),
  };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  return {
    dirs,
    env: {
      ...process.env,
      HOME: dirs.home,
      USERPROFILE: dirs.home,
      XDG_CONFIG_HOME: dirs.config,
      XDG_DATA_HOME: dirs.data,
      XDG_CACHE_HOME: dirs.cache,
      XDG_STATE_HOME: dirs.state,
      ...extra,
    },
  };
}

async function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise(res => child.once('exit', res));
  try { child.stdin?.end(); } catch {}
  try { child.kill(); } catch {}
  await Promise.race([done, new Promise(res => setTimeout(res, 4000))]);
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill('SIGKILL'); } catch {}
    await Promise.race([done, new Promise(res => setTimeout(res, 2000))]);
  }
}

export async function probeOpenCodeBinary(executable, { saveOpenApi } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'ab-compat-oc-'));
  let child;
  try {
    const password = randomBytes(16).toString('hex');
    const configPath = join(temp, 'opencode.json');
    await writeFile(configPath, JSON.stringify({
      enabled_providers: [],
      plugin: [],
      instructions: [],
      mcp: { servers: {} },
    }));
    const { dirs, env } = await isolatedEnv(temp, {
      OPENCODE_CONFIG: configPath,
      OPENCODE_CONFIG_DIR: join(temp, 'config', 'opencode'),
      OPENCODE_TEST_HOME: join(temp, 'home'),
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_SERVER_USERNAME: 'opencode',
      OPENCODE_SERVER_PASSWORD: password,
    });
    await mkdir(env.OPENCODE_CONFIG_DIR, { recursive: true });

    const { stdout: rawVer } = await execFileAsync(executable, ['--version'], {
      env, cwd: dirs.work, timeout: 30_000, windowsHide: true,
    });
    const parsed = parseSemver(rawVer);
    if (!parsed || parsed.major === 1) {
      return {
        harness: 'opencode',
        version: parsed?.raw ?? rawVer.trim(),
        missingContracts: parsed?.major === 1 ? ['OpenCode v2+ (/api/*)'] : ['--version'],
        capabilities: {},
        metrics: {},
      };
    }

    const port = await ephemeralPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64');
    let stderr = '';
    child = spawn(executable, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      env, cwd: dirs.work, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stdout.resume();
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16384); });

    let info = null;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`opencode serve exited early (${child.exitCode}): ${stderr.trim()}`);
      }
      try {
        const res = await fetch(`${baseUrl}/api/info`, {
          headers: { Authorization: auth },
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) {
          info = await res.json();
          break;
        }
      } catch {}
      await new Promise(res => setTimeout(res, 200));
    }
    if (!info) {
      throw new Error(`Timed out waiting for OpenCode /api/info on ${baseUrl}: ${stderr.trim()}`);
    }

    const specRes = await fetch(`${baseUrl}/openapi.json`, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(15_000),
    });
    if (!specRes.ok) {
      return {
        harness: 'opencode',
        version: info.version ?? parsed.raw,
        missingContracts: ['GET /openapi.json'],
        capabilities: {},
        metrics: {},
      };
    }
    const spec = await specRes.json();
    if (saveOpenApi) {
      await mkdir(dirname(resolve(saveOpenApi)), { recursive: true });
      await writeFile(resolve(saveOpenApi), JSON.stringify(spec, null, 2) + '\n');
    }
    const probed = probeOpenCodeOpenApi(spec);
    return {
      harness: 'opencode',
      version: parseSemver(info.version)?.raw ?? parsed.raw,
      serverCapabilities: info.capabilities ?? {},
      ...probed,
    };
  } finally {
    await killChild(child);
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function probePiBinary(executable) {
  const temp = await mkdtemp(join(tmpdir(), 'ab-compat-pi-'));
  let child;
  try {
    const { dirs, env } = await isolatedEnv(temp, {
      PI_CODING_AGENT_DIR: join(temp, 'pi-agent'),
      PI_CONFIG_DIR: join(temp, 'pi-config'),
    });
    await mkdir(env.PI_CODING_AGENT_DIR, { recursive: true });
    await mkdir(env.PI_CONFIG_DIR, { recursive: true });
    const sessionDir = join(temp, 'sessions');
    await mkdir(sessionDir, { recursive: true });

    const { stdout: rawVer } = await execFileAsync(executable, ['--version'], {
      env, cwd: dirs.work, timeout: 30_000, windowsHide: true,
    });
    const parsed = parseSemver(rawVer);

    const extReportPath = join(temp, 'ext-probe.json');
    const extPath = join(temp, 'probe-ext.mjs');
    await writeFile(extPath, [
      `import { writeFileSync } from 'node:fs';`,
      `export default function register(pi) {`,
      `  const info = { registerMcpServer: typeof pi?.registerMcpServer === 'function', keys: Object.keys(pi ?? {}).sort() };`,
      `  writeFileSync(${JSON.stringify(extReportPath)}, JSON.stringify(info));`,
      `}`,
      '',
    ].join('\n'));

    child = spawn(executable, ['--mode', 'rpc', '--session-dir', sessionDir, '-e', extPath], {
      env, cwd: dirs.work, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16384); });

    const pending = new Map();
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => {
      try {
        const msg = JSON.parse(line);
        if (msg?.type === 'response' && msg.id && pending.has(msg.id)) {
          const item = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(item.timer);
          item.resolve(msg);
        }
      } catch {}
    });

    let seq = 0;
    const rpc = (type, payload = {}) => new Promise((resolveReq, rejectReq) => {
      const id = String(++seq);
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`Pi RPC timeout for ${type}: ${stderr.trim()}`));
      }, 20_000);
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      child.stdin.write(JSON.stringify({ id, type, ...payload }) + '\n');
    });

    const missingContracts = [];
    const stateRes = await rpc('get_state').catch(e => ({ success: false, error: e.message }));
    const hasState = stateRes?.success !== false && typeof stateRes?.data?.sessionId === 'string';
    if (!hasState) missingContracts.push('get_state');

    const modelsRes = await rpc('get_available_models').catch(e => ({ success: false, error: e.message }));
    const hasModels = modelsRes?.success !== false && Array.isArray(modelsRes?.data?.models);
    if (!hasModels) missingContracts.push('get_available_models');

    const thinkingRes = await rpc('get_available_thinking_levels').catch(e => ({ success: false, error: e.message }));
    const hasThinking = thinkingRes?.success !== false && Array.isArray(thinkingRes?.data?.levels);

    const messagesRes = await rpc('get_messages').catch(e => ({ success: false, error: e.message }));
    const hasMessages = messagesRes?.success !== false && Array.isArray(messagesRes?.data?.messages);
    if (!hasMessages) missingContracts.push('get_messages');

    let extInfo = { registerMcpServer: false, keys: [] };
    try {
      extInfo = JSON.parse(await readFile(extReportPath, 'utf8'));
    } catch {}
    if (!extInfo.registerMcpServer) missingContracts.push('pi.registerMcpServer');

    rl.close();
    return {
      harness: 'pi',
      version: parsed?.raw ?? rawVer.trim(),
      missingContracts,
      capabilities: {
        registerMcpServer: extInfo.registerMcpServer,
        pointerEvidence: hasState && hasModels,
        models: hasModels,
        thinkingLevels: hasThinking,
        messages: hasMessages,
        forms: hasState,
        permissions: hasState,
        modes: false,
        agents: false,
        inbox: false,
        durableLog: false,
        savedPermissions: false,
        skills: false,
        vcs: false,
        jobs: false,
        usageLimits: false,
        automation: false,
        fsWrite: false,
        codeMode: false,
      },
      metrics: {
        modelCount: Array.isArray(modelsRes?.data?.models) ? modelsRes.data.models.length : 0,
        thinkingLevels: thinkingRes?.data?.levels ?? [],
        extensionApiCount: extInfo.keys.length,
      },
    };
  } finally {
    await killChild(child);
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

export async function probeOmpBinary(executable) {
  const temp = await mkdtemp(join(tmpdir(), 'ab-compat-omp-'));
  let child;
  try {
    const { dirs, env } = await isolatedEnv(temp);
    const { stdout: rawVer } = await execFileAsync(executable, ['--version'], {
      env, cwd: dirs.work, timeout: 30_000, windowsHide: true,
    });
    const parsed = parseSemver(rawVer);

    const configPath = join(temp, 'omp.yml');
    await writeFile(configPath, [
      'tools:',
      '  commands: false',
      'browser:',
      '  enabled: false',
      'mcp:',
      '  shared: false',
      '  evalNamespaces: false',
      '  acpServers: []',
      '',
    ].join('\n'));

    child = spawn(executable, ['acp', '--config', configPath], {
      env, cwd: dirs.work, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16384); });

    const pending = new Map();
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => {
      try {
        const msg = JSON.parse(line);
        if (msg?.id !== undefined && pending.has(String(msg.id))) {
          const item = pending.get(String(msg.id));
          pending.delete(String(msg.id));
          clearTimeout(item.timer);
          if (msg.error) item.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
          else item.resolve(msg.result);
        }
      } catch {}
    });

    let seq = 0;
    const rpc = (method, params = {}) => new Promise((resolveReq, rejectReq) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(String(id));
        rejectReq(new Error(`OMP ACP timeout for ${method}: ${stderr.trim()}`));
      }, 30_000);
      pending.set(String(id), { resolve: resolveReq, reject: rejectReq, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const missingContracts = [];
    const init = await rpc('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'AgentBrowser-CompatProbe', version: '0.13.0' },
      clientCapabilities: { elicitation: { form: {} } },
    });
    const acpV1 = init?.protocolVersion === 1 && init?.agentInfo?.name === 'omp';
    const loadSession = init?.agentCapabilities?.loadSession === true;
    if (!acpV1) missingContracts.push('initialize(protocolVersion=1, agentInfo.name=omp)');
    if (!loadSession) missingContracts.push('agentCapabilities.loadSession');

    let session = null;
    try {
      session = await rpc('session/new', { cwd: dirs.work, mcpServers: [] });
    } catch (error) {
      missingContracts.push(`session/new (${error.message})`);
    }
    const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
    const categories = configOptions.map(opt => String(opt?.category ?? opt?.id ?? '').toLowerCase());
    const hasModelOption = categories.some(c => c.includes('model'));
    const hasModes = categories.some(c => c.includes('mode'));
    const hasThinking = categories.some(c => c.includes('thought') || c.includes('reason') || c.includes('think'));
    // In an isolated environment with no configured provider credentials, OMP omits the `model`
    // entry from `configOptions` while still exposing the `configOptions` selector (`mode`, `thought_level`).
    const hasModels = Array.isArray(session?.configOptions) && (hasModelOption || hasThinking || hasModes);
    if (session?.sessionId) {
      await rpc('session/close', { sessionId: session.sessionId }).catch(() => {});
    }

    rl.close();
    return {
      harness: 'omp',
      version: parsed?.raw ?? rawVer.trim(),
      missingContracts,
      capabilities: {
        acpV1,
        loadSession,
        pointerEvidence: false,
        models: hasModels,
        modes: hasModes,
        thinkingLevels: hasThinking,
        forms: acpV1,
        permissions: acpV1,
        agents: false,
        inbox: false,
        durableLog: false,
        savedPermissions: false,
        skills: false,
        vcs: false,
        jobs: false,
        usageLimits: false,
        automation: false,
        fsWrite: false,
        codeMode: false,
      },
      metrics: {
        protocolVersion: init?.protocolVersion ?? null,
        agentInfo: init?.agentInfo ?? null,
        agentCapabilities: init?.agentCapabilities ?? {},
        configOptionCategories: categories,
      },
    };
  } finally {
    await killChild(child);
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      harness: { type: 'string' },
      executable: { type: 'string' },
      download: { type: 'string' },
      latest: { type: 'boolean', default: false },
      manifest: { type: 'string', default: DEFAULT_MANIFEST },
      'save-openapi': { type: 'string' },
      out: { type: 'string' },
      strict: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const harness = values.harness;
  if (!['opencode', 'pi', 'omp'].includes(harness)) {
    throw new Error('Specify --harness opencode|pi|omp');
  }
  const manifest = JSON.parse(await readFile(resolve(values.manifest), 'utf8'));

  let downloadTemp = null;
  let executable = values.executable ? resolve(values.executable) : null;
  let downloadMeta = null;
  try {
    if (!executable) {
      const target = values.latest ? 'latest' : values.download;
      if (!target) throw new Error('Specify --executable <path>, --download <tag>, or --latest');
      downloadTemp = await mkdtemp(join(tmpdir(), `ab-compat-dl-${harness}-`));
      downloadMeta = await downloadReleaseBinary(manifest, harness, target, downloadTemp);
      executable = downloadMeta.executable;
    } else {
      await stat(executable);
    }

    const probe = harness === 'opencode'
      ? await probeOpenCodeBinary(executable, { saveOpenApi: values['save-openapi'] })
      : harness === 'pi'
        ? await probePiBinary(executable)
        : await probeOmpBinary(executable);

    const diff = diffAgainstManifest(manifest, probe);
    const report = {
      probedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      source: downloadMeta ? { kind: 'github-release', ...downloadMeta } : { kind: 'local' },
      ...probe,
      diff,
    };

    const output = JSON.stringify(report, null, 2);
    if (values.out) {
      await mkdir(dirname(resolve(values.out)), { recursive: true });
      await writeFile(resolve(values.out), output + '\n');
    }
    if (values.json || !values.out) {
      console.log(output);
    } else {
      console.log(`[${harness}] ${probe.version} -> ${diff.verdict.verdict} (breaking=${diff.hasBreaking}, newMinorLine=${diff.newMinorLine}, diffs=${diff.capabilityDiffs.length})`);
    }
    if (values.strict && diff.hasBreaking) process.exitCode = 1;
  } finally {
    if (downloadTemp) await rm(downloadTemp, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
