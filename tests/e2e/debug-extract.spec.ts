import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

// browser_extract console/network/accessibility read through Chrome's debugger on a synthetic page.
let world: World;
const set = (data: Record<string, unknown>) => world.adminPage.evaluate(d => (globalThis as any).chrome.storage.local.set(d), data);
const all = (snapshot: any): Array<{ ref: string; name: string }> => snapshot.frames.flatMap((frame: any) => frame.elements);

test.beforeEach(async () => { world = await startWorld(); });
test.afterEach(async () => { await world?.stop(); });

async function attach(settings: Record<string, unknown> = { advancedBrowser: true, trustedInput: true }) {
  await set(settings);
  const page = await world.open("debug-reads.html");
  const attached = await world.ok("browser_tabs", { action: "attach", tabId: await world.tabId(page) });
  return { page, operationId: attached.operationId!, ref: (name: string) => all(attached.data.snapshot).find(e => e.name === name)!.ref };
}
const extract = async (operationId: string, kind: string, extra: Record<string, unknown> = {}) => (await world.ok("browser_extract", { operationId, kind, ...extra })).data;
const texts = (data: any) => data.records.map((r: any) => r.text);

test("X01 console records start when the debugger attaches and a worker restart clears them", async () => {
  const { page, operationId, ref } = await attach();
  const first = await extract(operationId, "console");
  expect(first.note).toContain("Recorded only from when the debugger attached");
  expect(Date.parse(first.recordingSince)).not.toBeNaN();
  expect(texts(first)).not.toContain("synthetic message before attach");
  await world.ok("browser_click", { operationId, ref: ref("Log synthetic message") });
  await expect(page.locator("#status")).toHaveText("logged");
  let data: any;
  await expect.poll(async () => { data = await extract(operationId, "console"); return data.records.length; }).toBeGreaterThanOrEqual(2);
  expect(data.records).toContainEqual(expect.objectContaining({ level: "warning", text: "synthetic warning after attach" }));
  expect(data.records.find((r: any) => r.text.includes("synthetic uncaught error"))).toMatchObject({ level: "error" });
  expect(texts(data)).not.toContain("synthetic message before attach");
  expect(data.recordingSince).toBe(first.recordingSince);

  await world.restartWorker();
  const after = await extract(operationId, "console");
  expect(texts(after).join("\n")).not.toContain("synthetic");
  expect(Date.parse(after.recordingSince)).toBeGreaterThan(Date.parse(first.recordingSince));
});

test("X02 network records carry only method, URL, status and resource type", async () => {
  const { page, operationId, ref } = await attach();
  expect((await extract(operationId, "network")).records).toEqual([]);
  await world.ok("browser_click", { operationId, ref: ref("Fetch synthetic data") });
  await expect(page.locator("#status")).toHaveText("fetched 200 404 200");
  let data: any;
  await expect.poll(async () => { data = await extract(operationId, "network"); return data.records.map((r: any) => r.status).join(); }).toBe("200,404,200");
  const base = world.fixture.base;
  expect(data.records).toEqual([
    { method: "GET", url: `${base}/table.html?synthetic=1`, status: 200, type: "Fetch" },
    { method: "GET", url: `${base}/missing-synthetic.json`, status: 404, type: "Fetch" },
    { method: "POST", url: `${base}/api/search`, status: 200, type: "Fetch" },
  ]);
  const raw = JSON.stringify(data);
  for (const secret of ["synthetic-header-value", "X-Synthetic", "synthetic-body-marker"]) expect(raw).not.toContain(secret);
  expect(data.note).toContain("Recorded only from when the debugger attached");
  const paged: any[] = [];
  let offset: number | null = 0, calls = 0;
  while (offset !== null) {
    const part = await extract(operationId, "network", { maxChars: 200, offset });
    expect(JSON.stringify(part.records).length).toBeLessThanOrEqual(200);
    paged.push(...part.records);
    offset = part.nextOffset;
    calls++;
  }
  expect(calls).toBeGreaterThan(1);
  expect(paged).toEqual(data.records);
  expect((await extract(operationId, "network", { offset: 2 })).records).toEqual([data.records[2]]);
});

test("X03 accessibility is Chrome's own tree, labelled apart from the snapshot, and pages", async () => {
  const { operationId } = await attach();
  const full = await extract(operationId, "accessibility", { maxChars: 50000 });
  expect(full.source).toBe("chrome-accessibility-tree");
  expect(full.note).toContain("not the DOM snapshot");
  expect(full.text.content).toContain('button "Log synthetic message"');
  expect(full.text.content).toContain('textbox "Synthetic name"');
  expect(full.text.content).toContain('heading "Debug reads"');
  expect(full.text.content).not.toMatch(/\bs[0-9a-z]+f\d+e\d+\b/);
  const pages: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const part = await extract(operationId, "accessibility", { maxChars: 200, offset });
    expect(part.text.content.length).toBeLessThanOrEqual(200);
    pages.push(part.text.content);
    offset = part.text.nextOffset;
  }
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.join("\n")).toBe(full.text.content);
});

test("X04 the kinds are refused without advanced features or trusted input, and a detach clears records", async () => {
  const { page, operationId, ref } = await attach({ advancedBrowser: false, trustedInput: true });
  for (const kind of ["console", "network", "accessibility"]) {
    const refused = await world.mcp.call("browser_extract", { operationId, kind });
    expect(refused.error?.code).toBe("FORBIDDEN_METHOD");
    expect(refused.error?.message).toContain("advanced browser features");
  }
  expect((await extract(operationId, "text")).text.content).toContain("Debug reads");

  await set({ advancedBrowser: true });
  const first = await extract(operationId, "console");
  await world.ok("browser_click", { operationId, ref: ref("Log synthetic message") });
  await expect(page.locator("#status")).toHaveText("logged");
  await expect.poll(async () => texts(await extract(operationId, "console"))).toContain("synthetic warning after attach");

  await set({ trustedInput: false });
  const refused = await world.mcp.call("browser_extract", { operationId, kind: "console" });
  expect(refused.error?.code).toBe("FORBIDDEN_METHOD");
  expect(refused.error?.message).toContain("trusted input");
  await set({ trustedInput: true });
  const again = await extract(operationId, "console");
  expect(texts(again)).not.toContain("synthetic warning after attach");
  expect(Date.parse(again.recordingSince)).toBeGreaterThan(Date.parse(first.recordingSince));
});
