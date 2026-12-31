import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: process.env.AB_E2E_DEMO === "1" ? "windows-demo.spec.ts" : ["approval-usability.spec.ts", "fewer-stops.spec.ts", "stdio.spec.ts", "action-guards.spec.ts", "fill-typing.spec.ts", "review-fixes.spec.ts", "dialog-input.spec.ts", "cdp-capabilities.spec.ts", "advanced-browser.spec.ts", "journeys.spec.ts", "scenarios.spec.ts", "workbench.spec.ts", "workbench-v2.spec.ts", "new-tabs.spec.ts", "operation-intents.spec.ts", "board-navigation.spec.ts", "browser-capabilities.spec.ts", "bookmarks.spec.ts", "issue8-content.spec.ts", "issue8-requests.spec.ts", "issue8-timing.spec.ts", "reliability.spec.ts", "trusted-input.spec.ts", "pointer-keys-upload.spec.ts", "browser-quality.spec.ts", "input-safety.spec.ts", "extension-lifecycle.spec.ts", "snapshot-since.spec.ts", "debug-extract.spec.ts", "save-pdf.spec.ts", "webmcp.spec.ts", "panel-tools.spec.ts", "panel-projects.spec.ts", "panel-picker.spec.ts", "panel-save.spec.ts", "user-confirmation.spec.ts", "batch-flow.spec.ts", "automation-v012.spec.ts", "automation-flow.spec.ts", "chat-links.spec.ts", "automation-reliability.spec.ts", "soak-endurance.spec.ts", "self-heal-patch.spec.ts"],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: "list",
  outputDir: ".artifacts",
});
