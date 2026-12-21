import { buildAiRefinePrompt, extractWorkflowDraft } from "../src/sidepanel/workflow-extract";
import type { TurnPartItem } from "../src/sidepanel/activity-grouping";
import type { UiMessage } from "../src/sidepanel/workbench-state";

const dummyMsg: UiMessage = { info: { id: "m1", role: "assistant" }, parts: [] };

const makeToolItem = (id: string, tool: string, input: Record<string, unknown>, output: Record<string, unknown> = { ok: true }): TurnPartItem => ({
  key: id,
  messageId: "m1",
  partIndex: 0,
  message: dummyMsg,
  autoExpandError: false,
  part: {
    id,
    type: "tool",
    tool,
    state: { status: "completed", input, output: JSON.stringify(output) },
  },
});

describe("Workflow extraction from completed activity groups", () => {
  it("distills verified browser steps, strips URL query secrets, and parameterizes fill values", () => {
    const items: TurnPartItem[] = [
      makeToolItem("t1", "browser_browser_navigate", { url: "https://portal.example.test/orders?token=secret123&page=1" }),
      makeToolItem("t2", "browser_browser_fill", { find: "검색어", text: "sensitive-customer-999" }),
      makeToolItem("t3", "browser_browser_click", { find: "조회", waitFor: { text: "검색 결과" } }),
      makeToolItem("t4", "browser_browser_extract", { kind: "table" }),
    ];

    const draft = extractWorkflowDraft(items, "주문 목록을 검색하고 표를 정리해줘");
    expect(draft.content).toContain("https://portal.example.test/orders");
    expect(draft.content).not.toContain("secret123");
    expect(draft.content).not.toContain("sensitive-customer-999");
    expect(draft.content).toContain("{{검색어}}");
    expect(draft.content).toContain("조회");
    expect(draft.content).toContain("검색 결과");
    expect(draft.stepCount).toBe(4);

    const refinePrompt = buildAiRefinePrompt(draft);
    expect(refinePrompt).toContain("{{검색어}}");
    expect(refinePrompt).not.toContain("sensitive-customer-999");
  });

  it("expands browser_batch steps into readable parameterized instructions", () => {
    const items: TurnPartItem[] = [
      makeToolItem("b1", "browser_browser_batch", {
        steps: [
          { tool: "fill", find: "이메일", text: "user@private.test" },
          { tool: "select", find: "상태", option: "진행 중" },
          { tool: "click", find: "필터 적용" },
        ],
      }),
    ];

    const draft = extractWorkflowDraft(items);
    expect(draft.stepCount).toBe(3);
    expect(draft.content).not.toContain("user@private.test");
    expect(draft.content).toContain("{{이메일}}");
    expect(draft.content).toContain("진행 중");
    expect(draft.content).toContain("필터 적용");
  });
});
