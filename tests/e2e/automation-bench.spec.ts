// Opt-in only (AB_BATCH_FULL=1 with soak.config.ts). Same synthetic rows as
// the release comparison. Timings include the extension and loopback Bridge.
import { expect, test } from "@playwright/test";
import { startWorld } from "./harness";
import { distribution } from "./metrics-report.mjs";

test("batch list, canvas, deltas and uninterrupted completion of 5,000 rows", async () => {
  const world = await startWorld();
  const admin = (method: string, params: Record<string, unknown> = {}) => world.admin(method, params);
  const measure = async (method: string, params: Record<string, unknown>) => {
    const start = performance.now();
    const result = await admin(method, params);
    const ms = performance.now() - start;
    return { result, ms, bytes: Buffer.byteLength(JSON.stringify(result)) };
  };
  const summarize = (samples: Array<{ ms: number; bytes: number }>) => ({
    ms: distribution(samples.map(x => x.ms)), bytes: distribution(samples.map(x => x.bytes)),
  });
  try {
    const page = await world.open("quality.html");
    const tabId = await world.tabId(page);
    const playbookId = "batch-bench";
    await admin("playbook.save", { playbook: {
      id: playbookId, name: "Batch", startUrl: world.fixture.base + "/quality.html", steps: [{ tool: "snapshot" }],
    } });
    for (const n of [100, 1000, 5000]) {
      const { batch } = await admin("batch.create", { name: "bench-" + n, playbookId, summary: true,
        data: { columns: ["tag", "note"], rows: Array.from({ length: n }, (_, i) => ({ tag: "id-" + i, note: "fixture row " + i })) },
      });
      const id = batch.id;
      const list = [];
      for (let i = 0; i < 20; i++) {
        const { ms, bytes, result } = await measure("batch.list", { summary: true });
        expect(result.batches[0].total).toBe(n);
        expect(result.batches[0].rows).toBeUndefined();
        list.push({ ms, bytes });
      }
      const rounds: Array<{ ms: number; bytes: number }> = [];
      const seen = new Set<number>();
      const take = async (index: number) => {
        const { ms, bytes, result } = await measure("batch.runNext", { id, tabId, delta: true });
        if (result.row?.index !== index || result.row?.status !== "succeeded" || result.row?.attempts !== 1 ||
            result.batch.succeeded !== index + 1 || result.done !== (index + 1 === n) || seen.has(index)) {
          throw Error("Unexpected progress at row " + index + ", state " + result.row?.status);
        }
        seen.add(index);
        rounds.push({ ms, bytes });
      };
      const start = performance.now();
      for (let i = 0; i < 20; i++) await take(i);
      const canvas = await world.context.newPage();
      const opened = performance.now();
      await canvas.goto("chrome-extension://" + world.extensionId + "/src/canvas/index.html?mode=batch&batchId=" + id);
      await canvas.locator(".batch-progress-table tbody tr").first().waitFor();
      const ui = { ms: Math.round(performance.now() - opened),
        ...await canvas.evaluate(() => ({
          nodes: document.querySelectorAll("*").length,
          rows: document.querySelectorAll(".batch-progress-table tbody tr").length,
        })),
      };
      await canvas.close();
      expect(ui.rows).toBe(50);
      expect(ui.nodes).toBeLessThan(1000);
      console.log("BATCH " + JSON.stringify({ n, list: summarize(list), round: summarize(rounds), ui }));
      if (n === 5000) {
        for (let i = 20; i < n; i++) {
          await take(i);
          if (seen.size % 500 === 0) console.log("Completed " + seen.size + " rows");
        }
        const elapsedMs = Math.round(performance.now() - start);
        await world.restartBridge();
        const saved = (await admin("batch.get", { id })).batch;
        expect(saved.rows).toHaveLength(n);
        expect(saved.status).toBe("completed");
        expect(saved.rows.every((r: any, i: number) =>
          r.index === i && r.status === "succeeded" && r.attempts === 1 && r.values.tag === "id-" + i)).toBe(true);
        expect(seen.size).toBe(n);
        console.log("BATCH_COMPLETE " + JSON.stringify({ completed: seen.size, elapsedMs, ...summarize(rounds) }));
      }
      await admin("batch.delete", { id });
    }
  } finally { await world.stop(); }
});
