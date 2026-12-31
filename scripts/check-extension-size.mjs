// Run after Vite. The release takes every built file, and the panel stays small (static imports only, including side effects
// and re-exports).
import { createRequire } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { posix as path } from "node:path";
import { fileURLToPath } from "node:url";

const ts = createRequire(new URL("../extension/package.json", import.meta.url))("typescript");
const dist = fileURLToPath(new URL("../extension/dist/", import.meta.url));
function initialModules(entry, modules = new Set()) {
  if (modules.has(entry)) return modules;
  modules.add(entry);
  const source = ts.createSourceFile(entry, readFileSync(dist + entry, "utf8"), ts.ScriptTarget.Latest);
  for (const node of source.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
    const id = node.moduleSpecifier.text;
    if (!id.startsWith(".")) throw new Error("Unexpected runtime import " + id);
    initialModules(path.join(path.dirname(entry), id), modules);
  }
  return modules;
}

const panel = initialModules("sidepanel.js");
const canvas = initialModules("canvas.js");
const all = readdirSync(dist, { recursive: true })
  .map(name => name.replaceAll("\\", "/"))
  .filter(name => statSync(dist + name).isFile())
  .map(path => ({ path, size: statSync(dist + path).size, panel: panel.has(path), canvas: canvas.has(path) }));
// Both packagers refuse a file that is not on their list, and only a Windows job runs them.
for (const script of ["build-release.ps1", "package-release.py"]) {
  const list = readFileSync(new URL(script, import.meta.url), "utf8").match(/\^\(\?:manifest\\\.json[^'"]+\$/)?.[0];
  if (!list) throw new Error(`No list of extension files in scripts/${script}`);
  const unknown = all.filter(file => !new RegExp(list).test(file.path)).map(file => file.path);
  if (unknown.length) throw new Error(`scripts/${script} does not package ${unknown.join(", ")}`);
}
const bytes = files => files.reduce((sum, file) => sum + file.size, 0);
const js = bytes(all.filter(file => file.panel));
const canvasJs = bytes(all.filter(file => file.canvas));
const total = bytes(all);
console.log(JSON.stringify({ all, total, js, canvasJs, count: panel.size }));
if (
  js > 630_000 ||
  total > 1_340_000 ||
  all.some(file => (file.panel || file.canvas) && /^chunks\/a2ui(?:card)?-/i.test(file.path))
) {
  throw new Error(
    `Extension bundle limit exceeded (panel js=${js} limit=630000, total=${total} limit=1340000) or A2UI chunk loaded eagerly.`,
  );
}
