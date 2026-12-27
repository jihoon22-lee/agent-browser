import { test, expect } from "@playwright/test";
import { startWorld } from "./harness";

test("Playbook optional/saveAs/repeatNext replay and UI-mutation self-heal applyPatch + rollback", async () => {
  const world = await startWorld();
  try {
    const baseUrl = world.fixture.base;

    // 1. Save a playbook using optional banner dismiss + saveAs + repeatNext pagination + approval submit
    const pb = {
      id: "wp-self-heal-e2e",
      name: "WorkHub 결재 및 원장 수집",
      startUrl: `${baseUrl}/workplace/index.html`,
      urlPatterns: [`${baseUrl}/workplace/*`],
      variables: [],
      allowUnattendedWrite: true,
      steps: [
        { id: "s1", tool: "click", find: "공지 닫기", optional: true, highRisk: false },
        { id: "s2", tool: "extract", kind: "table", repeatNext: { nextFind: "다음 페이지", maxPages: 3 }, saveAs: "ledger", highRisk: false },
        { id: "s3", tool: "fill", find: "참조 티켓", text: "TKT-PB-01", highRisk: false },
        { id: "s4", tool: "click", find: "결재 승인", highRisk: true },
      ],
    };
    await world.admin("playbook.save", { playbook: pb });

    // Run on v1 (banner absent -> optional step skips cleanly, pagination extracts 3 pages, approval succeeds)
    const v1Page = await world.open("workplace/index.html");
    const v1TabId = await world.tabId(v1Page);
    const runV1 = await world.admin("playbook.run", { playbookId: pb.id, tabId: v1TabId, unattended: false });
    expect(runV1.status, JSON.stringify(runV1)).toBe("ok");
    expect(runV1.extracted.length).toBeGreaterThanOrEqual(3);

    // 2. Mutated UI (?v=2: "결재 승인" renamed to "전자결재 확정") -> returns needs_self_heal
    const v2Page = await world.open("workplace/index.html?v=2");
    const v2TabId = await world.tabId(v2Page);
    const runV2Fail = await world.admin("playbook.run", { playbookId: pb.id, tabId: v2TabId, unattended: false });
    expect(runV2Fail.status).toBe("needs_self_heal");
    expect(runV2Fail.selfHeal.failedStepIndex).toBe(3);

    // 3. Apply 1-click patch (`playbook.applyPatch`) replacing "결재 승인" with "전자결재 확정"
    const patched = await world.admin("playbook.applyPatch", {
      playbookId: pb.id,
      stepIndex: 3,
      step: { id: "s4", tool: "click", find: "전자결재 확정", highRisk: true },
    });
    expect(patched.revisionCount).toBe(1);
    expect(patched.playbook.steps[3].find).toBe("전자결재 확정");

    // Re-running on v2 now succeeds deterministically with 0 LLM tokens!
    const runV2Ok = await world.admin("playbook.run", { playbookId: pb.id, tabId: v2TabId, unattended: false });
    expect(runV2Ok.status).toBe("ok");

    // 4. Rollback restores original "결재 승인" step cleanly
    const rolled = await world.admin("playbook.rollback", { playbookId: pb.id });
    expect(rolled.playbook.steps[3].find).toBe("결재 승인");
    expect(rolled.revisionCount).toBe(0);
  } finally {
    await world.stop();
  }
});
