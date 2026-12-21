import { strict as assert } from "node:assert";
import { test } from "node:test";
import { TASK_IDS } from "./tasks/index.mjs";
import { report } from "./native-report.mjs";

function sample() {
  const lines = [];
  for (const name of ["pi", "omp", "opencode"])
    for (const os of ["windows", "wsl"]) {
      lines.push("NATIVE_PROCESS " + JSON.stringify({ name, os, startupMs: 20, rss: 100 }));
      for (const id of TASK_IDS) {
        const goal = {
          name,
          os,
          id,
          seed: 101,
          firstVisibleMs: 17,
          firstMs: 10,
          calls: 2,
          steps: 3,
          injectedInput: 75,
          injectedOutput: 21,
          trips: [15, 30],
          checks: { correct: true },
        };
        lines.push("NATIVE_GOAL " + JSON.stringify(goal));
      }
    }
  return lines;
}
test("reports the exact real harness goal matrix and measured proxy times", () => {
  const matrix = report(sample(), [101]);
  assert.equal(matrix.goals, 36);
  assert.equal(matrix.harnesses.length, 6);
  assert.equal(matrix.harnesses[0].toolMs.p95, 30);
  assert.equal(matrix.harnesses[0].steps.p50, 3);
  assert.equal(matrix.calls, 72);
  assert.equal(matrix.checks, 36);
});
test("an incomplete, duplicated, failed or mistimed matrix is not a pass", () => {
  const lines = sample();
  for (const bad of [
    lines.slice(1),
    lines.slice(0, -1),
    [...lines, lines.at(-1)],
    lines.map((l) => l.replace('"correct":true', '"correct":false')),
    lines.map((l) => l.replace('"calls":2', '"calls":3')),
  ]) {
    assert.throws(() => report(bad, [101]));
  }
});
