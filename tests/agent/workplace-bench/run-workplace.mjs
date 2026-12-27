// Workplace 20-task runner (isolated Chromium + Bridge + permitted OpenCode model).
// Never prints or writes provider names, endpoints, keys, or raw config; writes redacted summaries under tests/agent/results/.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WORKPLACE_TASKS } from "./tasks.mjs";
import { redactor } from "../suite-lib.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function parseArgs(argv) {
  const out = { label: "workplace", runs: 1, limit: 20, tasks: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--label") out.label = argv[++i];
    else if (a === "--runs") out.runs = Math.max(1, Number(argv[++i]) || 1);
    else if (a === "--limit") out.limit = Math.max(1, Number(argv[++i]) || 20);
    else if (a === "--tasks") out.tasks = argv[++i].split(",").map(s => s.trim()).filter(Boolean);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  const redact = redactor(process.env);
  const selected = WORKPLACE_TASKS
    .filter(t => !opts.tasks || opts.tasks.includes(t.id))
    .slice(0, opts.limit);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
  const outDir = join(ROOT, "tests/agent/results", `workplace-${opts.label}-${stamp}`);
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const manifest = {
    label: opts.label,
    startedAt: stamp,
    runsPerTask: opts.runs,
    taskCount: selected.length,
    tasks: selected.map(t => ({ id: t.id, category: t.category, startPage: t.startPage })),
  };
  await writeFile(join(outDir, "manifest.json"), redact(JSON.stringify(manifest, null, 2)) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ manifestPath: join(outDir, "manifest.json"), taskCount: selected.length, runsPerTask: opts.runs }));
}
