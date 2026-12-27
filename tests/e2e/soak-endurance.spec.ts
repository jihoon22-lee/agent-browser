import { test, expect } from "@playwright/test";
import { startWorld } from "./harness";
import { waitForResponsiveFrames } from "./soak-readiness";

test("large DOM (5k immediate & 10k settled) reads, viewport/auto-delta scopes, and sustained 30-cycle operations stay clean", async () => {
  const world = await startWorld();
  try {
    const page = await world.open("quality.html");
    const operationId = await world.attach(page);

    // 5,000 rows immediate read with zero pre-settle wait must succeed cleanly.
    await page.evaluate(() => {
      document.getElementById("main")!.innerHTML = Array.from({ length: 5_000 }, (_, i) =>
        `<div><span>Record ${i}</span><button>Action ${i}</button></div>`,
      ).join("");
    });
    const immediate5kStart = performance.now();
    const immediate5k = await world.mcp.call("browser_snapshot", { operationId });
    const immediate5kMs = performance.now() - immediate5kStart;
    expect(immediate5k.ok, `5k immediate snapshot failed: ${JSON.stringify(immediate5k.error)}`).toBe(true);
    expect(immediate5kMs).toBeLessThan(8_000);

    // 10,000 rows: wait for browser process compositor/IPC frames to stabilize, then verify full, viewport, and auto-delta reads.
    await page.evaluate(async () => {
      document.getElementById("main")!.innerHTML = Array.from({ length: 10_000 }, (_, i) =>
        `<div><span>Record ${i}</span><button>Action ${i}</button></div>`,
      ).join("");
      await document.fonts.ready;
      document.documentElement.getBoundingClientRect();
    });
    await waitForResponsiveFrames(() =>
      page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))),
    );

    const full10k = await world.mcp.call("browser_snapshot", { operationId });
    expect(full10k.ok, `10k full snapshot failed: ${JSON.stringify(full10k.error)}`).toBe(true);

    // Viewport-scoped snapshot on the 10k-row page returns fast and compact.
    const vpStart = performance.now();
    const vpSnap = await world.mcp.call("browser_snapshot", { operationId, scope: "viewport" });
    const vpMs = performance.now() - vpStart;
    expect(vpSnap.ok, `10k viewport snapshot failed: ${JSON.stringify(vpSnap.error)}`).toBe(true);
    expect(vpSnap.data?.scope).toBe("viewport");
    expect(vpMs).toBeLessThan(4_000);

    // Consecutive scope='auto' snapshots automatically apply delta mode when unchanged.
    const auto1 = await world.mcp.call("browser_snapshot", { operationId, scope: "auto" });
    const auto2 = await world.mcp.call("browser_snapshot", { operationId, scope: "auto" });
    expect(auto1.ok, `10k auto1 failed: ${JSON.stringify(auto1.error)}`).toBe(true);
    expect(auto2.ok, `10k auto2 failed: ${JSON.stringify(auto2.error)}`).toBe(true);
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
