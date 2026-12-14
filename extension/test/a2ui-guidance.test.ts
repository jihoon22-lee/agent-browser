import { AGENT_BROWSER_CATALOG_ID, parseA2uiBlock } from "../src/sidepanel/a2ui/parser";
import { A2UI_SKILL_MARKDOWN, A2UI_SYSTEM_PROMPT } from "../src/sidepanel/a2ui/skill";

describe("A2UI guidance text matches what the parser accepts", () => {
  it("lists the Text variants the catalog renders and no longer forbids headings", () => {
    for (const text of [A2UI_SYSTEM_PROMPT, A2UI_SKILL_MARKDOWN]) {
      for (const v of ["h1", "h2", "h3", "h4", "h5", "body", "caption", "subtitle"]) expect(text).toContain(`"${v}"`);
      expect(text).not.toMatch(/NOT h1/);
      expect(text).not.toMatch(/"body" or `?"caption"`? only/);
    }
    expect(A2UI_SYSTEM_PROMPT).toMatch(/Modal\([^)]*native dialog\)/);
  });

  it("keeps the system prompt compact and its safety rules", () => {
    expect(A2UI_SYSTEM_PROMPT.length).toBeLessThan(4400);
    expect(A2UI_SYSTEM_PROMPT).toMatch(/passwords\/secrets/);
    expect(A2UI_SYSTEM_PROMPT).toMatch(/permission dialogs/);
    expect(A2UI_SYSTEM_PROMPT).toMatch(/at most ONE/);
    expect(A2UI_SYSTEM_PROMPT).toMatch(/320-440px/);
  });

  it("every Text variant the prompt lists parses without warnings", () => {
    const variants = ["h1", "h2", "h3", "h4", "h5", "body", "caption", "subtitle"];
    const parsed = parseA2uiBlock(JSON.stringify({ version: "1.0", createSurface: { surfaceId: "v", catalogId: AGENT_BROWSER_CATALOG_ID, components: [
      { id: "root", component: "Column", children: variants.map(v => `t_${v}`) },
      ...variants.map(v => ({ id: `t_${v}`, component: "Text", variant: v, text: v })),
    ] } }));
    expect(parsed.ok && parsed.warnings).toEqual([]);
  });
});

