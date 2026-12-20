import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function extensionDigest(root) {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const names = files.filter(entry => !entry.isDirectory())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
  const hash = createHash('sha256');
  for (const name of names) hash.update(JSON.stringify([name, await digest(join(root, name))]));
  return hash.digest('hex');
}

/** Record bytes and run settings before the first task. Never include the model or its configuration. */
export async function identifyActor({ bridge, extension }, env) {
  const timeoutMs = Number(env.AB_MODEL_TIMEOUT_MS ?? 600_000);
  const codemode = env.AB_CODEMODE ?? null;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900_000) throw new Error('Invalid AB_MODEL_TIMEOUT_MS');
  if (codemode !== null && !['on', 'off'].includes(codemode)) throw new Error('AB_CODEMODE must be on or off');
  const builds = {
    bridge: { ...bridge, sha256: await digest(bridge.path) },
    extension: { ...extension, sha256: await extensionDigest(extension.path) },
    opencodeSha256: isAbsolute(env.AB_OPENCODE) ? await digest(env.AB_OPENCODE) : null,
  };
  return { builds, codemode, timeoutMs };
}

/** A judge-only run has no new actor. Older runs recorded only paths, versions and Code Mode in live.json. */
export function resumeActor(saved, current) {
  if (!saved?.builds) return current ?? { builds: null, codemode: null };
  const { builds, codemode, timeoutMs } = saved;
  if (current) {
    const changed = what => { throw new Error(what + ' changed. Resume with the original build and settings or use a new label.'); };
    for (const name of ['bridge', 'extension']) {
      const was = builds[name], now = current.builds[name];
      if (was.sha256 ? was.sha256 !== now.sha256 : was.path !== now.path || was.version !== now.version) changed(name);
    }
    if (builds.opencodeSha256 && builds.opencodeSha256 !== current.builds.opencodeSha256) changed('OpenCode');
    if (codemode !== current.codemode) changed('Code Mode');
    if (timeoutMs !== undefined && timeoutMs !== current.timeoutMs) changed('Model timeout');
  }
  return { builds, codemode, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
}
