import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WebMcpSetting } from "../src/options/WebMcpSetting";

let root: Root, host: HTMLDivElement;
const storage: Record<string, unknown> = {};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of Object.keys(storage)) delete storage[key];
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({ ...storage })), set: vi.fn(async (value: Record<string, unknown>) => { Object.assign(storage, value); }) } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("keeps page WebMCP tools off by default and says the setting alone is not enough", async () => {
  await act(async () => { root.render(createElement(WebMcpSetting)); await new Promise(r => setTimeout(r, 0)); });
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  expect(host.textContent).toContain("실험");
  expect(host.textContent).toContain("WebMCP");
  await act(async () => { box.click(); await new Promise(r => setTimeout(r, 0)); });
  expect(storage.webmcp).toBe(true);
  // A Chrome without WebMCP has no page tools even with the setting on.
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/WebMCP를 지원하는 Chrome/);
  await act(async () => { box.click(); await new Promise(r => setTimeout(r, 0)); });
  expect(storage.webmcp).toBe(false);
});
