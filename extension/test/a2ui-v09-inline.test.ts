import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AGENT_BROWSER_CATALOG_ID, parseA2uiBlock } from "../src/sidepanel/a2ui/parser";
import { A2uiCard } from "../src/sidepanel/a2ui/A2uiCard";
import { A2UI_SKILL_MARKDOWN, A2UI_SYSTEM_PROMPT } from "../src/sidepanel/a2ui/skill";
import { SafeMarkdown } from "../src/sidepanel/SafeMarkdown";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const plainMd = ({ markdown }: { markdown: string }) => createElement(SafeMarkdown, { text: markdown });
const render = async (source: string) => {
  await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
};
const V09_BASIC = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

describe("v0.9 envelope with inline components", () => {
  const components = [
    { id: "root", component: "Column", children: ["t", "b"] },
    { id: "t", component: "Text", text: "인라인 v0.9 카드" },
    { id: "b", component: "Text", text: "본문" },
  ];

  for (const version of ["v0.9", "0.9", 0.9]) {
    it(`renders a card for version ${JSON.stringify(version)} createSurface with components`, async () => {
      for (const catalogId of [V09_BASIC, AGENT_BROWSER_CATALOG_ID, undefined]) {
        const source = JSON.stringify({ version, createSurface: { surfaceId: "inl", ...(catalogId ? { catalogId } : {}), components } });
        await render(source);
        expect(host.querySelector(".a2ui-fallback"), `${String(catalogId)}`).toBeNull();
        expect(host.textContent).toContain("인라인 v0.9 카드");
      }
    });
  }

  it("matches the equivalent v1.0 message", () => {
    const strip = (version: string) => {
      const p = parseA2uiBlock(JSON.stringify({ version, createSurface: { surfaceId: "inl", catalogId: V09_BASIC, components } }));
      expect(p.ok).toBe(true);
      return p.ok ? JSON.parse(JSON.stringify(p.messages)).map((m: any) => ({ ...m, version: "x" })) : null;
    };
    expect(strip("v0.9")).toEqual(strip("1.0"));
  });

  it("keeps later v0.9-labelled messages for an inline surface on the same version", async () => {
    const source = [
      { version: "v0.9", createSurface: { surfaceId: "mix", catalogId: V09_BASIC, components } },
      { version: "v0.9", updateComponents: { surfaceId: "mix", components: [{ id: "b", component: "Text", text: "갱신됨" }] } },
    ].map(m => JSON.stringify(m)).join("\n");
    const parsed = parseA2uiBlock(source);
    expect(parsed.ok && parsed.messages.map(m => (m as any).version)).toEqual(["1.0", "1.0"]);
    await render(source);
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("갱신됨");
  });

  it("still renders a real multi-message v0.9 stream (createSurface then updateComponents)", async () => {
    const source = [
      { version: "v0.9", createSurface: { surfaceId: "st", catalogId: V09_BASIC } },
      { version: "v0.9", updateComponents: { surfaceId: "st", components } },
    ].map(m => JSON.stringify(m)).join("\n");
    const parsed = parseA2uiBlock(source);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect((parsed.messages[0] as any).version).toBe("v0.9");
      expect((parsed.messages[0] as any).createSurface.catalogId).toBe(V09_BASIC);
    }
    await render(source);
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("인라인 v0.9 카드");
  });
});

