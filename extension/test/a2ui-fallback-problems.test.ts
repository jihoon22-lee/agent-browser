import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AGENT_BROWSER_CATALOG_ID } from "../src/sidepanel/a2ui/parser";
import { A2uiCard, describeA2uiProblems } from "../src/sidepanel/a2ui/A2uiCard";
import { SafeMarkdown } from "../src/sidepanel/SafeMarkdown";

// The parser repairs almost every malformed component, so the card-level cases feed it messages the catalog rejects.
const mocked = vi.hoisted(() => ({ messages: [] as unknown[], failure: undefined as string | undefined }));
vi.mock("../src/sidepanel/a2ui/parser", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/sidepanel/a2ui/parser")>();
  return { ...actual, parseA2uiBlock: () => (mocked.failure ? { ok: false, error: mocked.failure } : { ok: true, messages: mocked.messages, warnings: [] }) };
});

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
  mocked.failure = undefined;
});

const plainMd = ({ markdown }: { markdown: string }) => createElement(SafeMarkdown, { text: markdown });
const NOTE = "카드에 잘못된 부분이 있어 그리지 못했습니다. 원문은 아래에 있습니다.";
const surface = (surfaceId: string, components: unknown[]) =>
  ({ version: "1.0", createSurface: { surfaceId, catalogId: AGENT_BROWSER_CATALOG_ID, components } });
const show = async (source: string) => {
  await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
  return host.querySelector(".a2ui-fallback")!;
};
const problems = (fallback: Element) => [...fallback.querySelectorAll(".a2ui-fallback-problems li")].map(li => li.textContent!);

describe("describeA2uiProblems", () => {
  it("names the component id, type and field once per field, from the library's validation text", () => {
    const text = "Validation failed for component 'Text' (root): text: Expected string, received number; text: Expected object, received number; text: Expected object, received number";
    expect(describeA2uiProblems([text])).toEqual(["root (Text) · text: Expected string, received number"]);
    const column = "Validation failed for component 'Column' (main_col): children: Expected array, received string; children: Expected object, received string, root: Unrecognized key(s) in object: 'bogus'";
    expect(describeA2uiProblems([column])).toEqual([
      "main_col (Column) · children: Expected array, received string",
      "main_col (Column) · Unrecognized key(s) in object: 'bogus'",
    ]);
  });

  it("caps at 3, trims to about 120 characters, drops stack frames, and keeps other messages readable", () => {
    const long = `Validation failed for component 'DataTable' (tbl): columns: ${"x".repeat(400)}`;
    const stack = "Invalid v0.9 message: createSurface: Unrecognized key(s) in object: 'dataModel'\n    at parse (chunk.js:1:2)\n    at run (chunk.js:3:4)";
    const out = describeA2uiProblems([long, stack, "a", "b", "c"]);
    expect(out).toHaveLength(3);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(121);
    expect(out[0]).toMatch(/^tbl \(DataTable\) · columns: x+…$/);
    expect(out[1]).toBe("Invalid v0.9 message: createSurface: Unrecognized key(s) in object: 'dataModel'");
    expect(out.join("\n")).not.toMatch(/\bat \w+ \(/);
    expect(describeA2uiProblems(["", "  "])).toEqual([]);
  });
});

describe("A2uiCard fallback", () => {
  it("shows every failing surface's problems (not only the first error), at most 3, and keeps the raw data collapsed", async () => {
    mocked.messages = [
      surface("a", [{ id: "root", component: "Text", text: 5 }]),
      surface("b", [{ id: "root", component: "Column", children: "x", bogus: 1 }]),
      surface("c", [{ id: "root", component: "Button", child: "t", action: 7 }, { id: "t", component: "Text", text: "x" }]),
    ];
    const source = '{"raw":"원본"}';
    const fallback = await show(source);
    expect(fallback).not.toBeNull();
    expect(fallback.querySelector(".a2ui-fallback-note")!.textContent).toBe(NOTE);
    const items = problems(fallback);
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("root (Text) · text:");
    expect(items[1]).toContain("root (Column) · children:");
    for (const item of items) {
      expect(item.length).toBeLessThanOrEqual(121);
      expect(item).not.toMatch(/\n\s*at /);
    }
    const raw = fallback.querySelector("details.a2ui-fallback-raw")!;
    expect(raw.hasAttribute("open")).toBe(false);
    expect(raw.querySelector("pre")!.textContent).toBe(source);
  });

  it("adds no problem list to the other fallback sentences", async () => {
    mocked.failure = "카드가 너무 깊게 겹쳐 있어 그리지 않았습니다(50단계까지).";
    const fallback = await show("{}");
    expect(fallback.querySelector(".a2ui-fallback-note")!.textContent).toContain("너무 깊게 겹쳐 있어 그리지 않았습니다(50단계까지)");
    expect(fallback.querySelector(".a2ui-fallback-problems")).toBeNull();
    mocked.failure = "Surface a not found";
    const missing = await show("{}");
    expect(missing.querySelector(".a2ui-fallback-problems")).toBeNull();
  });
});
