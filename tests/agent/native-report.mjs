// Only consumes the numeric records emitted by native-harness.spec.ts.
// Never reprint a Playwright failure context or model traffic in a report.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { distribution } from "../e2e/metrics-report.mjs";
import { TASK_IDS } from "./tasks/index.mjs";

const positive = (n) => Number.isFinite(n) && n > 0;
const duration = (n) => Number.isFinite(n) && n >= 0;
const releaseSeeds = Array.from({ length: 20 }, (_, index) => 101 + index);

export function report(lines, seeds = releaseSeeds) {
  const groups = new Map();
  const expected = new Set();
  for (const name of ["pi", "omp", "opencode"]) {
    for (const os of ["windows", "wsl"]) {
      const key = name + "/" + os;
      groups.set(key, { name, os, results: [] });
      for (const id of TASK_IDS) for (const seed of seeds) expected.add([key, id, seed].join("/"));
    }
  }
  let checks = 0,
    goals = 0,
    calls = 0;
  for (const line of lines) {
    const match = /^NATIVE_(PROCESS|GOAL) (.*)$/.exec(line.trim());
    if (!match) continue;
    const row = JSON.parse(match[2]);
    const key = row.name + "/" + row.os;
    const group = groups.get(key);
    if (!group) throw Error("Unexpected harness or platform");
    if (match[1] === "PROCESS") {
      if (group.rss || !positive(row.rss) || !positive(row.startupMs))
        throw Error("Invalid or repeated working-set sample");
      group.rss = row.rss;
      group.startupMs = row.startupMs;
      continue;
    }
    const id = [key, row.id, row.seed].join("/");
    if (!expected.delete(id)) throw Error("Unexpected or repeated test result");
    const outcomes = Object.values(row.checks);
    if (!outcomes.length || !outcomes.every((value) => value === true)) throw Error("Failed checks for " + id);
    if (
      !positive(row.calls) ||
      row.calls !== row.trips.length ||
      row.steps !== row.calls + 1 ||
      !row.trips.every(duration) ||
      !duration(row.firstVisibleMs) ||
      !duration(row.firstMs) ||
      !positive(row.injectedInput) ||
      !positive(row.injectedOutput)
    ) {
      throw Error("Missing or inconsistent measurements for " + id);
    }
    goals++;
    checks += outcomes.length;
    calls += row.calls;
    group.results.push(row);
  }
  if (expected.size) throw Error("Missing goals: " + expected.size);
  const harnesses = Array.from(groups.values(), ({ name, os, results, startupMs, rss }) => {
    if (!rss) throw Error("Missing worker sample for " + name + "/" + os);
    const stats = (field) => distribution(results.map((row) => row[field]));
    return {
      name,
      os,
      goals: results.length,
      startupMs,
      rssBytes: rss,
      modelRequestMs: stats("firstMs"),
      firstVisibleMs: stats("firstVisibleMs"),
      toolMs: distribution(results.flatMap((row) => row.trips)),
      steps: stats("steps"),
      calls: stats("calls"),
      scriptedInputTokens: stats("injectedInput"),
      scriptedOutputTokens: stats("injectedOutput"),
    };
  });
  return { schema: 1, goals, calls, checks, harnesses };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lines = [];
  for (const file of process.argv.slice(2)) lines.push(...(await readFile(file, "utf8")).split(/\r?\n/));
  console.log(JSON.stringify(report(lines), null, 2));
}
