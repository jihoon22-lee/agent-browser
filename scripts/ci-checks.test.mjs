import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCompatibilityDrift, checkMarkdownLinks, checkPackagedLinks, packagedFiles } from './ci-checks.mjs';
import { renderCompatibilityDoc, validateCompatibilityManifest } from './generate-compatibility-doc.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'agent-browser-doc-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs'));
  return root;
}

test('documentation links resolve from their own file, including encoded Unicode and references', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'docs', '한글 안내.md'), '# Heading');
  await writeFile(join(root, 'README.md'), '[guide](docs/%ED%95%9C%EA%B8%80%20%EC%95%88%EB%82%B4.md#heading)\n[second]: <docs/한글 안내.md>\n');
  assert.deepEqual(await checkMarkdownLinks(root, ['README.md']), []);
});

test('broken local links and repository escapes identify the source and target', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'docs', 'guide.md'), '[broken](missing.md)\n[escape](../../outside.md)\n');
  const failures = await checkMarkdownLinks(root, ['docs/guide.md']);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /docs\/guide\.md.*missing\.md/);
  assert.match(failures[1], /outside.*repository/);
});

test('examples, remote URLs, and same-page anchors do not become local-file requirements', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'README.md'), [
    '[web](https://example.test/path)', '[anchor](#heading)', '[chrome](chrome://extensions)',
    '`[inline example](missing.md)`', '```md', '[fenced example](missing.md)', '```',
    '~~~markdown', '[other fenced example](also-missing.md)', '~~~',
    '````md', '```bash', '[nested fenced example](nested-missing.md)', '```', '````',
  ].join('\n'));
  assert.deepEqual(await checkMarkdownLinks(root, ['README.md']), []);
});

test('multi-backtick inline code spans do not swallow following broken links', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'README.md'), 'Use ``a ` b`` and see [broken](missing.md) plus `c`.\n');
  const failures = await checkMarkdownLinks(root, ['README.md']);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /missing\.md/);
});

test('a packaged document may link only to files the package ships', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'docs', 'guide.md'), '[shipped](./trouble.md#part)\n[license](../LICENSE)\n[kept back](./internal.md#measured)\n');
  await writeFile(join(root, 'docs', 'trouble.md'), '[web](https://example.com) [here](#top)');
  await writeFile(join(root, 'docs', 'internal.md'), '# measured');
  await writeFile(join(root, 'LICENSE'), 'text');
  const failures = await checkPackagedLinks(root, ['docs/guide.md', 'docs/trouble.md', 'LICENSE']);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /docs\/guide\.md.*internal\.md.*not in the package/);
});

test('the packaged file list is every staged list in the release build script, at its package path', () => {
  const script = [
    "    foreach ($name in @('setup.ps1','diagnose.cmd')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $stage $name) }",
    "    foreach ($name in @('README-install.md','LICENSE','docs/user-guide.md')) {",
    "        Copy-Item -LiteralPath $source -Destination $destination",
    "    }",
    "    foreach ($name in @('profile-wsl.json.template')) { Copy-Item -LiteralPath (Join-Path $repo ('examples\\' + $name)) -Destination (Join-Path $stage ('examples\\' + $name)) }",
  ].join('\n');
  assert.deepEqual(packagedFiles(script), ['setup.ps1', 'diagnose.cmd', 'README-install.md', 'LICENSE', 'docs/user-guide.md', 'examples/profile-wsl.json.template']);
  assert.throws(() => packagedFiles('nothing here'), /packaged file list/);
  assert.throws(() => packagedFiles("foreach ($name in @('setup.ps1')) { }"), /packaged file list/);
});

test('the installer checksum example uses the archive for the current release', async () => {
  const {version} = JSON.parse(await readFile(new URL('../extension/public/manifest.json', import.meta.url), 'utf8'));
  const guide = await readFile(new URL('../README-install.md', import.meta.url), 'utf8');
  const examples = [...guide.matchAll(/^Get-FileHash\b.*?\b(agent-browser-[\d.]+-windows-x64\.zip)\b/gim)];
  assert.ok(examples.length > 0);
  for (const [, archive] of examples) assert.equal(archive, `agent-browser-${version}-windows-x64.zip`);
});

test('the Windows installer job receives the same inputs as build-release -SkipBuild', async () => {
  const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const inputs = workflow.split('Upload Windows build artifacts')[1]?.split('if-no-files-found:')[0];
  assert.ok(inputs);
  for (const path of ['target/x86_64-pc-windows-msvc/release/browser-bridge.exe', 'extension/dist/', 'release/notices/']) {
    assert.ok(inputs.split('\n').some(line => line.trim() === path), 'missing installer input ' + path);
  }
});

test('compatibility doc generator validates manifest and detects docs/compatibility.md drift', async t => {
  const root = await fixture(t);
  const realManifest = JSON.parse(await readFile(new URL('../protocol/compatibility.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateCompatibilityManifest(realManifest), []);

  const rendered = renderCompatibilityDoc(realManifest);
  assert.match(rendered, /AUTO-GENERATED from protocol\/compatibility\.json/);
  assert.match(rendered, /OpenCode/);
  assert.match(rendered, /2\.2\.0\+/);
  assert.match(rendered, /1\.8\.0\+/);
  assert.match(rendered, /19\.8\.0\+/);
  assert.match(rendered, /2\.3\.1/);
  assert.match(rendered, /2\.4\.6/);

  await mkdir(join(root, 'protocol'));
  await writeFile(join(root, 'protocol', 'compatibility.json'), JSON.stringify(realManifest, null, 2));
  await writeFile(join(root, 'docs', 'compatibility.md'), rendered);
  assert.deepEqual(await checkCompatibilityDrift(root), []);

  await writeFile(join(root, 'docs', 'compatibility.md'), rendered + '\nmanual drift\n');
  const drift = await checkCompatibilityDrift(root);
  assert.equal(drift.length, 1);
  assert.match(drift[0], /docs\/compatibility\.md.*out of sync/i);
});
