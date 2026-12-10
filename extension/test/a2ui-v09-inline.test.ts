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

describe("v0.9 stream with form inputs", () => {
  const stream = [
    { version: "v0.9", createSurface: { surfaceId: "frm", catalogId: V09_BASIC } },
    { version: "v0.9", updateComponents: { surfaceId: "frm", components: [
      { id: "root", component: "Column", children: ["name", "agree", "plan", "go", "go_txt"] },
      { id: "name", component: "TextField", label: "이름", value: "김예약" },
      { id: "agree", component: "CheckBox", label: "동의", value: true },
      { id: "plan", component: "ChoicePicker", label: "요금제", options: [{ label: "기본", value: "basic" }], value: ["basic"] },
      { id: "go", component: "Button", child: "go_txt", action: { event: { name: "reserve", context: {} } } },
      { id: "go_txt", component: "Text", text: "예약" },
    ] } },
  ].map(m => JSON.stringify(m)).join("\n");

  it("keeps the data model out of createSurface and binds with v0.9 {path}", () => {
    const parsed = parseA2uiBlock(stream);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const msgs = parsed.messages as any[];
    expect(msgs.every(m => m.version === "v0.9")).toBe(true);
    expect(msgs[0].createSurface.dataModel).toBeUndefined();
    const update = msgs.find(m => m.updateDataModel);
    expect(update.updateDataModel).toMatchObject({ surfaceId: "frm", path: "/", value: { _form: { name: "김예약", agree: true, plan: ["basic"] } } });
    const comps = msgs.find(m => m.updateComponents).updateComponents.components;
    const byId = Object.fromEntries(comps.map((c: any) => [c.id, c]));
    expect(byId.name.value).toEqual({ path: "/_form/name" });
    expect(byId.agree.value).toEqual({ path: "/_form/agree" });
    expect(byId.go.action.event.context).toEqual({ name: { path: "/_form/name" }, agree: { path: "/_form/agree" }, plan: { path: "/_form/plan" } });
    expect(JSON.stringify(msgs)).not.toContain("@path");
  });

  it("renders the form with its inputs bound to the data model", async () => {
    await render(stream);
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("동의");
    expect(host.querySelector<HTMLInputElement>(".a2ui-field-input")!.value).toBe("김예약");
  });

  it("leaves the v1.0 form binding untouched", () => {
    const parsed = parseA2uiBlock(JSON.stringify({ version: "1.0", createSurface: { surfaceId: "v1", components: [
      { id: "root", component: "CheckBox", label: "동의", value: true },
    ] } }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const cs = (parsed.messages[0] as any).createSurface;
    expect(cs.dataModel).toEqual({ _form: { root: true } });
    expect(cs.components[0].value).toEqual({ "@path": "/_form/root" });
  });
});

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

