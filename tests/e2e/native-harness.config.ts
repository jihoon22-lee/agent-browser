import { defineConfig } from "@playwright/test";

// Explicitly enabled by the release verification runner. Uses installed,
// versioned binaries and only the isolated synthetic model.
export default defineConfig({
  testDir: ".",
  testMatch: "native-harness.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 90 * 60_000,
  use: { actionTimeout: 20_000, navigationTimeout: 25_000 },
  expect: { timeout: 15_000 },
  reporter: "list",
  outputDir: ".artifacts/native",
});
