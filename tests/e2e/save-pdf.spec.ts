import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

// browser_downloads savePdf: the operation's page printed through Chrome's debugger into Downloads.
let world: World;
const set = (data: Record<string, unknown>) => world.adminPage.evaluate(d => (globalThis as any).chrome.storage.local.set(d), data);
test.beforeEach(async () => { world = await startWorld(); });
test.afterEach(async () => { await world?.stop(); });

async function attach(settings: Record<string, unknown> = { advancedBrowser: true, trustedInput: true }) {
  await set(settings);
  const page = await world.open("table.html");
  const attached = await world.ok("browser_tabs", { action: "attach", tabId: await world.tabId(page) });
  return { page, operationId: attached.operationId! };
}
/** Where Chrome put the file: under Playwright a generated name in its download folder. */
const savedPath = (id: number) => world.adminPage.evaluate(async id => (await (globalThis as any).chrome.downloads.search({ id }))[0]?.filename as string | undefined, id);

test("P01 savePdf saves the page as a PDF and returns its file name and size", async () => {
  test.skip(process.env.AB_TEST_DOWNLOADS !== "1", "needs the optional downloads permission (AB_TEST_DOWNLOADS=1)");
  const { operationId } = await attach();
  const saved = await world.ok("browser_downloads", { operationId, action: "savePdf" });
  expect(saved.executed).toBe("yes");
  expect(saved.data).toMatchObject({ complete: true, bound: true, state: "complete" });
  expect(saved.data.size).toBeGreaterThan(1000);
  const path = await savedPath(saved.data.id);
  expect(path).toBeTruthy();
  expect(saved.data.filename).toBe(basename(path!));
  expect(saved.data.filename).not.toMatch(/[\\/]/);
  const file = await readFile(path!);
  expect(file.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect((await stat(path!)).size).toBe(saved.data.size);
  // The agent's own file needs no binding in the panel to be checked.
  const status = await world.ok("browser_downloads", { operationId, action: "status", downloadId: saved.data.id });
  expect(status.data).toMatchObject({ id: saved.data.id, complete: true, bound: true });
  const listed = await world.ok("browser_downloads", { operationId, action: "list" });
  expect(listed.data.downloads).toEqual([expect.objectContaining({ id: saved.data.id, bound: true })]);

  await set({ trustedInput: false });
  const refused = await world.mcp.call("browser_downloads", { operationId, action: "savePdf" });
  expect(refused.error?.code).toBe("FORBIDDEN_METHOD");
  expect(refused.error?.message).toContain("trusted input");
  expect(refused.executed).toBe("no");
});

test("P02 savePdf is refused without download access or advanced features", async () => {
  test.skip(process.env.AB_TEST_DOWNLOADS === "1", "the optional downloads permission is granted in this run");
  const { operationId } = await attach();
  const refused = await world.mcp.call("browser_downloads", { operationId, action: "savePdf" });
  expect(refused.error?.code).toBe("FORBIDDEN_METHOD");
  expect(refused.error?.message).toContain("download access");
  await set({ advancedBrowser: false });
  expect((await world.mcp.call("browser_downloads", { operationId, action: "savePdf" })).error?.code).toBe("FORBIDDEN_METHOD");
});
