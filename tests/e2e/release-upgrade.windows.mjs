// Opt-in, two verified extracted packages, Windows Node 24 and an installed Chrome.
// Run only inside a brand new test installation and Chrome profile. No global OpenCode settings or model calls.
import { chromium } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { McpDriver } from './mcp-driver.ts';

const run = promisify(execFile);
const json = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const sha = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const requireCheck = (ok, reason) => { if (!ok) throw Error(reason); };
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

async function until(read, reason) {
  const end = Date.now() + 60_000;
  do {
    try { if (await read()) return; } catch { /* A worker or its socket can be between versions. */ }
    await wait(300);
  } while (Date.now() < end);
  throw Error(reason);
}

async function loopback() {
  const server = createServer((_, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<input aria-label="Name"><button onclick="document.querySelector('output').textContent+=' Ready';this.remove()">Complete</button><output>Ready</output>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function loadExtension(browser, extension) {
  // Match the documented unpacked-extension setup. With Developer Mode off, the initial CDP load
  // can work but Chrome will disable the extension when it reloads. Do not change a user's profile.
  const manager = await browser.newPage();
  await manager.goto('chrome://extensions/');
  const mode = manager.locator('extensions-toolbar #devMode');
  if (!await mode.evaluate(control => control.checked)) await mode.click();
  await until(() => mode.evaluate(control => control.checked), 'Developer Mode unavailable in the test profile');
  await manager.close();
  const cdp = await browser.browser().newBrowserCDPSession();
  try { return (await cdp.send('Extensions.loadUnpacked', { path: extension })).id; }
  finally { await cdp.detach(); }
}

async function checkPage(state, tab, tabId, upgraded) {
  const mcp = new McpDriver(state.CurrentExe, state.DataDir, state.Port);
  try {
    await mcp.initialize();
    const checked = async (tool, args) => {
      const reply = await mcp.call(tool, args);
      requireCheck(reply.ok, tool + ' failed');
      return reply;
    };
    const { operationId } = await checked('browser_tabs', { action: 'attach', tabId });
    try {
      const snap = await checked('browser_snapshot', { operationId });
      const ref = name => snap.data.frames[0].elements.find(e => e.name === name)?.ref;
      const field = ref('Name');
      requireCheck(field, 'Missing field');
      if (!upgraded) {
        const fill = await checked('browser_fill', { operationId, ref: field, text: 'retained' });
        requireCheck(fill.verified?.matches && await tab.locator('input').inputValue() === 'retained', 'Initial fill');
      } else {
        const retained = await checked('browser_wait', { operationId, ref: field, value: 'retained', timeoutMs: 5000 });
        requireCheck(retained.verified?.met === 'value', 'Old tab lost the value');
        const click = await checked('browser_click', { operationId, ref: ref('Complete'),
          waitFor: { newText: 'Ready', elementGone: 'Complete', timeoutMs: 5000 } });
        requireCheck(click.verified?.expectationMet && await tab.locator('output').innerText() === 'Ready Ready'
          && await tab.locator('button').count() === 0, 'The old tab did not receive exactly one click');
      }
    } finally { await checked('browser_tabs', { action: 'release', operationId }); }
  } finally { await mcp.stop(); }
}

async function rehearse(previous, candidate) {
  const version = async dir => (await json(join(dir, 'package-manifest.json'))).Version;
  const before = await version(previous), after = await version(candidate);
  requireCheck(/^\d+\.\d+\.\d+$/.test(before) && /^\d+\.\d+\.\d+$/.test(after)
    && after.localeCompare(before, 'en', { numeric: true }) > 0, 'Use two increasing stable versions');
  const root = await mkdtemp(join(tmpdir(), 'agent-browser-update-'));
  const installation = join(root, 'installation'), startup = join(root, 'startup');
  const extension = join(installation, 'extension'), data = join(installation, 'data');
  const statePath = join(installation, '.agent-browser-install.json');
  const runtime = join(data, 'runtime.json'), config = join(data, 'config.json');
  const script = (folder, file, args) => run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(folder, file), '-InstallDir', installation, ...args, '-Quiet'], { cwd: folder, windowsHide: true, timeout: 180_000 });
  const execute = async (state, ...args) => (await run(state.CurrentExe, ['--home', data, ...args],
    { cwd: root, windowsHide: true, timeout: 60_000 })).stdout;
  const readState = async expected => {
    const state = await json(statePath);
    requireCheck(state.DataDir === data && state.CurrentExe.startsWith(join(installation, 'app') + sep)
      && state.Startup.Path.startsWith(startup + sep) && !state.Mcp, 'Unexpected install paths or registration');
    requireCheck(state.Version === expected && (await json(join(extension, 'manifest.json'))).version === expected, 'Version mismatch');
    for (const file of state.OwnedFiles) {
      const path = resolve(installation, file.Path);
      requireCheck(path.startsWith(installation + sep) && await sha(path) === file.Sha256.toLowerCase(), 'Owned file mismatch');
    }
    requireCheck((await execute(state, '--version')).trim() === 'browser-bridge ' + expected, 'CLI version mismatch');
    return state;
  };
  let browser, server;
  try {
    const probe = await loopback();
    const port = probe.address().port;
    await new Promise(done => probe.close(done));
    requireCheck(port !== 4317, 'Test port collision');
    await mkdir(startup);
    await script(previous, 'setup.ps1', ['-StartupDir', startup, '-Port', String(port)]);
    const original = await readState(before);
    requireCheck(original.Port === port, 'Unexpected initial port');
    const shim = join(root, 'fixture.cmd'), profile = join(root, 'profile.json');
    await writeFile(shim, '@echo off\r\nif not "%~1"=="--version" exit /b 1\r\necho opencode v2.5.1\r\n');
    await writeFile(profile, JSON.stringify({ id: 'sample', name: 'Synthetic', kind: 'windows', executable: shim, directory: root }));
    await execute(original, 'profile', 'save', '--file', profile, '--default');
    await writeFile(join(data, 'retained.txt'), 'test user content');

    server = await loopback();
    browser = await chromium.launchPersistentContext(join(root, 'empty-profile'), {
      headless: true, executablePath: process.env.AB_BROWSER_EXECUTABLE || join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    });
    const id = await loadExtension(browser, extension);
    const connected = async (state, expected) => {
      const worker = browser.serviceWorkers().find(w => new URL(w.url()).host === id);
      if (!worker || await worker.evaluate(() => chrome.runtime.getManifest().version) !== expected) return false;
      const status = JSON.parse(await execute(state, 'status', '--json'));
      return status.serverVersion === expected && status.browsers.some(b => b.connected);
    };
    const options = await browser.newPage();
    await options.goto('chrome-extension://' + id + '/' + (await json(join(extension, 'manifest.json'))).options_page);
    const token = (await json(config)).token;
    await options.evaluate(({token, port}) => chrome.storage.local.set({pairingToken: token, bridgeUrl: 'ws://127.0.0.1:' + port + '/extension'}), {token, port});
    await until(() => connected(original, before), 'Old version did not connect');
    const tab = await browser.newPage();
    await tab.goto('http://127.0.0.1:' + server.address().port + '/');
    const tabId = await options.evaluate(async url => (await chrome.tabs.query({})).find(t => t.url === url)?.id, tab.url());
    requireCheck(tabId, 'Missing synthetic tab');
    await checkPage(original, tab, tabId, false);
    requireCheck((await json(config)).pairedExtensionId === id, 'Pairing failed');
    const runtimeHash = await sha(runtime), shortcut = await sha(original.Startup.Path);
    await options.close();

    await script(candidate, 'setup.ps1', ['-StartupDir', startup]);
    const updated = await readState(after);
    const settings = await json(config);
    requireCheck(updated.InstallId === original.InstallId && updated.Port === port, 'Install identity or port changed');
    requireCheck(runtimeHash === await sha(runtime) && shortcut === await sha(updated.Startup.Path), 'Runtime or shortcut changed');
    requireCheck(await readFile(join(data, 'retained.txt'), 'utf8') === 'test user content', 'User data changed');
    requireCheck(settings.token === token && settings.pairedExtensionId === id, 'Pairing changed');
    await until(() => connected(updated, after), 'New worker did not reconnect automatically');
    await checkPage(updated, tab, tabId, true);
    requireCheck(JSON.parse(await execute(updated, 'doctor', '--json')).ok, 'Doctor failed');
    return { before, after, browser: browser.browser().version(), automaticReload: true, oldTab: true, preserved: true, doctor: true };
  } finally {
    try { if (browser) await browser.close(); }
    finally {
      if (server) { server.closeAllConnections(); server.close(); }
      if (existsSync(statePath)) await script(candidate, 'uninstall.ps1', ['-RemoveData']);
      requireCheck(!existsSync(statePath), 'Fixture uninstall failed');
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  }
}

if (process.platform !== 'win32' || process.argv.length !== 4) {
  throw Error('Windows Node: release-upgrade.windows.mjs <extracted previous package> <extracted new package>');
}
try { console.log(JSON.stringify(await rehearse(resolve(process.argv[2]), resolve(process.argv[3])))); }
catch (error) {
  // Do not print raw command output or authentication material.
  console.error(error.cmd ? 'Fixture command failed, exit ' + error.code : String(error.message).split('\n')[0].slice(0, 180));
  process.exitCode = 1;
}
