// Copied only into a disposable PI_CODING_AGENT_DIR for the release test.
export default function question(pi) {
  pi.registerTool({
    name: "fixture_question",
    label: "Fixture question",
    description: "Ask for a synthetic value through Pi RPC",
    parameters: { type: "object", properties: {} },
    async execute(_callId, _params, _signal, _update, ctx) {
      const value = await ctx.ui.input("시험 항목", "합성 값");
      return { content: [{ type: "text", text: value ?? "declined" }], details: {} };
    },
  });
}
