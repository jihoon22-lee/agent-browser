import { defineConfig } from "@playwright/test";

// Explicit opt-in. Never replace normal CI by a long benchmark, or rerun failed trials automatically.
export default defineConfig({
  testDir: ".", testMatch: process.env.AB_BATCH_FULL === "1" ? "automation-bench.spec.ts" : "soak.spec.ts", workers: 1, retries: 0, timeout: 45 * 60_000,
  reporter: "list", outputDir: ".artifacts/soak",
});
