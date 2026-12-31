import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

export default mergeConfig(base, defineConfig({
  test: {
    include: [
      "test/{automation,automation-text,automation-hub,automation-schedules,automation-records,automation-feedback,domain-context-bar,audit-replay,batch-canvas,hitl-detect,action-risk,recovery,page-watch,recorder,manifest,p5-automation-mcp,turn-links,turn-playbook,turn-work}.test.{ts,tsx}",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: [
        "src/sidepanel/{AutomationHub,DomainContextBar,recovery,automation-types,automation-events,turn-playbook,turn-work,TurnLinks}.{ts,tsx}",
        "src/sidepanel/automation/*.{ts,tsx}",
        "src/background/{page-watch,notifications}.ts",
        "src/content/{recorder,hitl-detect,action-risk}.ts",
        "src/canvas/{AuditReplayView,BatchRunnerView}.tsx",
        "src/options/NotificationsPermission.tsx",
      ],
      thresholds: { lines: 90, branches: 80, functions: 90 },
    },
  },
}));
