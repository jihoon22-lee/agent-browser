import { accessibleName, composedContains, isRendered } from "../src/content/dom";
import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry } from "../src/content/refs";
import { pageTools } from "../src/content/webmcp";

beforeEach(() => {
  document.body.innerHTML = "";
  resetRegistry();
});

it("keeps visibility:visible children inside visibility:hidden containers while hiding display:none subtrees", () => {
  document.body.innerHTML = `
    <div id="vis-wrap" style="visibility: hidden">
      <button id="vis-child" style="visibility: visible">Visible Popup Action</button>
      <button id="hid-child">Inherited Hidden</button>
    </div>
    <div id="disp-wrap" style="display: none">
      <button id="disp-child" style="visibility: visible">Under Display None</button>
    </div>
  `;
  const visChild = document.getElementById("vis-child")!;
  const hidChild = document.getElementById("hid-child")!;
  const dispChild = document.getElementById("disp-child")!;
  expect(isRendered(visChild, { checkLayout: false })).toBe(true);
  expect(isRendered(hidChild, { checkLayout: false })).toBe(false);
  expect(isRendered(dispChild, { checkLayout: false })).toBe(false);

  const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
  expect(snap.elements.map(e => e.name)).toContain("Visible Popup Action");
  expect(snap.elements.map(e => e.name)).not.toContain("Inherited Hidden");
  expect(snap.elements.map(e => e.name)).not.toContain("Under Display None");
});

it("excludes textarea content and select options from accessibleName when excludeEditableValue is true", () => {
  document.body.innerHTML = `
    <textarea id="ta">private draft</textarea>
    <select id="sel"><option>Alpha</option><option>Beta</option></select>
  `;
  const ta = document.getElementById("ta")!;
  const sel = document.getElementById("sel")!;
  expect(accessibleName(ta, true)).toBe("");
  expect(accessibleName(sel, true)).toBe("");
});

it("handles composedContains across open Shadow DOM and slotted children", () => {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });
  const btn = document.createElement("button");
  const slot = document.createElement("slot");
  btn.appendChild(slot);
  shadow.appendChild(btn);
  const label = document.createElement("span");
  label.textContent = "Accept";
  host.appendChild(label);
  document.body.appendChild(host);

  expect(composedContains(btn, slot)).toBe(true);
  expect(composedContains(host, btn)).toBe(true);
  expect(composedContains(btn, label)).toBe(true);
});

it("always advances snapshot elementOffset even when a single element plus text exceeds the byte limit", () => {
  const huge = "x".repeat(4000);
  document.body.innerHTML = `<p>${"p".repeat(12000)}</p>
    <a href="https://example.test/${huge}">First link ${"a".repeat(200)}</a>
    <a href="https://example.test/second">Second link</a>`;
  const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 16000, offset: 0, checkLayout: false });
  expect(snap.elementsTotal).toBe(2);
  expect(snap.elements.length).toBeGreaterThanOrEqual(1);
  if (snap.elementsTruncated) {
    expect(snap.elementsNextOffset).toBeGreaterThan(0);
  }
});

it("safely handles circular schemas, circular results, and slow getTools in WebMCP", async () => {
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  (document as unknown as { modelContext?: unknown }).modelContext = {
    getTools: async () => [{ name: "safe_tool", description: "ok", inputSchema: circular }],
    executeTool: async () => circular,
  };
  const listed = await pageTools("webmcp.list", {});
  expect((listed.tools as Array<{ name: string }>)[0]?.name).toBe("safe_tool");
  const called = await pageTools("webmcp.call", { name: "safe_tool" });
  expect(called.executed).toBe(true);

  (document as unknown as { modelContext?: unknown }).modelContext = {
    getTools: () => new Promise(() => {}),
    executeTool: async () => ({}),
  };
  await expect(pageTools("webmcp.list", { timeoutMs: 30 })).rejects.toMatchObject({ code: "EXECUTION_UNKNOWN" });
  delete (document as unknown as { modelContext?: unknown }).modelContext;
});
