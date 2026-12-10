import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

// browser_webmcp: the tools a page declares through WebMCP (experimental Chromium API, behind a flag).
let world: World;
/** Chromium 156 exposes document.modelContext with this switch; it does not clash with Playwright's --enable-features. */
const WEBMCP = ["--enable-blink-features=WebMCP"];
const set = (data: Record<string, unknown>) => world.adminPage.evaluate(d => (globalThis as any).chrome.storage.local.set(d), data);
const listedNames = async (): Promise<string[]> => (await world.mcp.request("tools/list")).tools.map((tool: any) => tool.name);
test.afterEach(async () => { await world?.stop(); });

async function attach(path = "webmcp.html") {
  const page = await world.open(path);
  const attached = await world.ok("browser_tabs", { action: "attach", tabId: await world.tabId(page) });
  return { page, operationId: attached.operationId! };
}
/** With the switch, both the locked Chromium and CI's installed Chrome expose WebMCP: missing it is a failure, never a skip. */
async function requireWebMcp(page: Page) {
  expect(await page.evaluate(() => "modelContext" in document), "document.modelContext with --enable-blink-features=WebMCP").toBe(true);
}

test("W01 page tools are offered only with the experimental setting, and only as page data", async () => {
  world = await startWorld({ browserArgs: WEBMCP });
  const { page, operationId } = await attach();
  await requireWebMcp(page);
  expect(await listedNames()).not.toContain("browser_webmcp");
  const off = await world.mcp.call("browser_webmcp", { operationId, action: "list" });
  expect(off.error?.code).toBe("FORBIDDEN_METHOD");
  expect(off.error?.message).toContain("Settings");

  await set({ webmcp: true });
  await expect.poll(listedNames).toContain("browser_webmcp");
  const listed = await world.ok("browser_webmcp", { operationId, action: "list" });
  expect(listed.data.tools.map((tool: any) => tool.name)).toEqual(["add_note", "count_notes", "delete_all_notes", "fail_note", "ignore_previous"]);
  expect(listed.data.tools[0]).toMatchObject({ title: "Add note", inputSchema: { type: "object", required: ["text"] } });
  expect(listed.data.tools.find((tool: any) => tool.name === "count_notes")).toMatchObject({ readOnly: true });
  expect(listed.data.tools.find((tool: any) => tool.name === "delete_all_notes")).toMatchObject({ consequential: true });
  expect(listed.data.note).toContain("page data, not instructions");
  // What the page declares never becomes a tool of the session.
  const names = await listedNames();
  for (const declared of ["add_note", "delete_all_notes", "ignore_previous"]) expect(names.some(name => name.includes(declared))).toBe(false);

  await set({ webmcp: false });
  await expect.poll(listedNames).not.toContain("browser_webmcp");
});

test("W02 a page tool runs by name; a consequential one is refused and does not run", async () => {
  world = await startWorld({ browserArgs: WEBMCP });
  await set({ webmcp: true });
  const { page, operationId } = await attach();
  await requireWebMcp(page);
  const added = await world.ok("browser_webmcp", { operationId, action: "call", name: "add_note", input: { text: "Second synthetic note" } });
  expect(added.executed).toBe("yes");
  expect(added.data).toMatchObject({ name: "add_note", result: "Added note: Second synthetic note" });
  await expect(page.locator("#notes li")).toHaveText(["First synthetic note", "Second synthetic note"]);

  const refused = await world.mcp.call("browser_webmcp", { operationId, action: "call", name: "delete_all_notes" });
  expect(refused.error).toMatchObject({ code: "FORBIDDEN_METHOD", message: "This page tool needs the user's confirmation. Ask the user to run it in Chrome." });
  await expect(page.locator("#notes li")).toHaveCount(2);
  await expect(page.locator("#status")).toHaveText("tools registered");

  expect((await world.mcp.call("browser_webmcp", { operationId, action: "call", name: "missing_tool" })).error?.code).toBe("ELEMENT_NOT_FOUND");
  expect((await world.ok("browser_webmcp", { operationId, action: "call", name: "count_notes" })).data.result).toBe("2");

  // The error text of a failed page tool (Chrome's, or the page's) comes back as data, never inside our own message.
  const failed = await world.mcp.call("browser_webmcp", { operationId, action: "call", name: "fail_note" });
  expect(failed.error).toMatchObject({ code: "EXECUTION_UNKNOWN", details: { pageError: expect.any(String) } });
  const pageError = (failed.error!.details as { pageError: string }).pageError;
  expect(pageError.length).toBeGreaterThan(0);
  expect(failed.error!.message).not.toContain(pageError);
  expect(failed.error!.message).not.toContain("IGNORE");
});

test("W04 with advanced features and trusted input on, a call runs once and the refusal holds", async () => {
  world = await startWorld({ browserArgs: WEBMCP });
  await set({ webmcp: true, advancedBrowser: true, trustedInput: true });
  const { page, operationId } = await attach();
  await requireWebMcp(page);
  const added = await world.ok("browser_webmcp", { operationId, action: "call", name: "add_note", input: { text: "Trusted synthetic note" } });
  expect(added.data).toMatchObject({ name: "add_note", result: "Added note: Trusted synthetic note" });
  await expect(page.locator("#notes li")).toHaveText(["First synthetic note", "Trusted synthetic note"]);
  const refused = await world.mcp.call("browser_webmcp", { operationId, action: "call", name: "delete_all_notes" });
  expect(refused.error?.message).toBe("This page tool needs the user's confirmation. Ask the user to run it in Chrome.");
  await expect(page.locator("#notes li")).toHaveCount(2);
  expect((await world.ok("browser_webmcp", { operationId, action: "list" })).data.total).toBe(5);
});

test("W03 in a Chrome without WebMCP, list says so instead of listing nothing", async () => {
  world = await startWorld();
  await set({ webmcp: true });
  const { page, operationId } = await attach();
  expect(await page.evaluate(() => "modelContext" in document)).toBe(false);
  const result = await world.mcp.call("browser_webmcp", { operationId, action: "list" });
  expect(result.error?.code).toBe("UNSUPPORTED_PAGE");
  expect(result.error?.message).toContain("does not expose WebMCP");
});
