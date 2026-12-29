import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

export default mergeConfig(base, defineConfig({
  test: {
    include: [
      "test/{automation,automation-ui,automation-refresh,automation-feedback,batch-canvas,hitl-detect,action-risk,recovery,page-watch,recorder,manifest,p5-automation-mcp}.test.{ts,tsx}",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: [
        "src/sidepanel/{AutomationHub,DomainContextBar,QaLoopPanel,RecorderReviewModal,recovery,automation-types,self-heal-patch}.{ts,tsx}",
        "src/background/{page-watch,notifications}.ts",
        "src/content/{recorder,hitl-detect,action-risk}.ts",
        "src/canvas/{AuditReplayView,BatchRunnerView}.tsx",
        "src/options/NotificationsPermission.tsx",
      ],
      thresholds: { lines: 90, branches: 80, functions: 90 },
    },
  },
}));
