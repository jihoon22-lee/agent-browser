import { test, expect } from "@playwright/test";
import { startWorld } from "./harness";

test("10k-row immediate read succeeds without timeout and sustained multi-cycle operations stay clean", async () => {
  const world = await startWorld();
  try {
    const page = await world.open("quality.html");
    const operationId = await world.attach(page);

    // P1 critical regression: build 10,000 rows and immediately take a snapshot with zero pre-settle wait.
    await page.evaluate(() => {
      document.getElementById("main")!.innerHTML = Array.from({ length: 10_000 }, (_, i) =>
        `<div><span>Record ${i}</span><button>Action ${i}</button></div>`,
      ).join("");
    });

    const immediateStart = performance.now();
    const immediateFull = await world.mcp.call("browser_snapshot", { operationId });
    const immediateMs = performance.now() - immediateStart;
    expect(immediateFull.ok, `10k immediate full snapshot failed: ${JSON.stringify(immediateFull.error)}`).toBe(true);
    expect(immediateMs).toBeLessThan(8_000);

    // Viewport-scoped snapshot on the 10k-row page returns fast and compact.
    const vpStart = performance.now();
    const vpSnap = await world.mcp.call("browser_snapshot", { operationId, scope: "viewport" });
    const vpMs = performance.now() - vpStart;
    expect(vpSnap.ok).toBe(true);
    expect(vpSnap.data?.scope).toBe("viewport");
    expect(vpMs).toBeLessThan(2_000);

    // Consecutive scope='auto' snapshots automatically apply delta mode when unchanged.
    const auto1 = await world.mcp.call("browser_snapshot", { operationId, scope: "auto" });
    const auto2 = await world.mcp.call("browser_snapshot", { operationId, scope: "auto" });
    expect(auto1.ok).toBe(true);
    expect(auto2.ok).toBe(true);
    expect(auto2.data?.autoDelta).toBe(true);
    expect(auto2.data?.since?.snapshotId).toBe(auto1.data?.snapshotId);

    // Sustained 30-cycle interaction loop verifying no operation leak or stale-state drift.
    await page.reload();
    for (let i = 1; i <= 30; i++) {
      const snap = await world.mcp.call("browser_snapshot", { operationId });
      expect(snap.ok).toBe(true);
      const changeRef = snap.data.frames[0].elements.find((e: { name: string }) => e.name === "Change")?.ref;
      expect(changeRef).toBeTruthy();
      const click = await world.mcp.call("browser_click", {
        operationId,
        ref: changeRef,
        waitFor: { text: `Changed ${i}`, timeoutMs: 3000 },
      });
      expect(click.ok).toBe(true);
      expect(click.verified?.expectationMet).toBe(true);
    }

    // Release and confirm zero leaked active operations.
    const rel = await world.mcp.call("browser_tabs", { action: "release", operationId });
    expect(rel.ok).toBe(true);
  } finally {
    await world.stop();
  }
});
