import { test, expect, chromium } from "@playwright/test";
import { startWorld, type World } from "./harness";

let world: World;
const all = (snapshot: any): Array<{ ref: string; name: string }> => snapshot.frames.flatMap((frame: any) => frame.elements);
const setTrusted = (on: boolean) => world.adminPage.evaluate(async on => { await (globalThis as any).chrome.storage.local.set({ trustedInput: on }); }, on);
/** Playwright is attached to every tab too, so ask the extension itself: attaching again fails
 * while AgentBrowser still holds the tab, and succeeds once it was released. */
const attachedNow = (tabId: number) => world.adminPage.evaluate(async tabId => new Promise<boolean>(resolve => {
  const d = (globalThis as any).chrome.debugger;
  d.attach({ tabId }, "1.3", () => {
    const error = (globalThis as any).chrome.runtime.lastError;
    if (error) { resolve(/already attached/i.test(error.message)); return; }
    d.detach({ tabId }, () => resolve(false));
  });
}), tabId);

test.beforeAll(async () => { world = await startWorld(); });
test.afterEach(async () => {
  await setTrusted(false);
  const status = await world.admin("status.get");
  if (status.operation) await world.mcp.call("browser_tabs", { action: "release", operationId: status.operation.id });
  for (const page of world.context.pages()) if (page !== world.adminPage) await page.close();
});
test.afterAll(async () => { await world?.stop(); });

async function attach(path: string) {
  const page = await world.open(path);
  const attached = await world.ok("browser_tabs", { action: "attach", tabId: await world.tabId(page) });
  return { page, operationId: attached.operationId!, ref: (name: string) => all(attached.data.snapshot).find(e => e.name === name)!.ref };
}
const refIn = async (operationId: string, name: string) => all((await world.ok("browser_snapshot", { operationId })).data).find(e => e.name === name)!.ref;

test("L01 a worker restart keeps trusted input on the operation tab and still detaches it at the end", async () => {
  await setTrusted(true);
  const { page, operationId, ref } = await attach("trusted.html");
  const tabId = await world.tabId(page);
  await world.ok("browser_click", { operationId, ref: ref("신뢰 버튼") });
  await expect(page.locator("#result")).toHaveText("눌림");
  expect(await attachedNow(tabId)).toBe(true);
  await page.evaluate(() => { document.getElementById("result")!.textContent = ""; });

  await world.restartWorker();
  // Chrome kept the stopped worker's session; the new worker sees the tab attached and keeps it while the operation runs.
  const targets = await world.context.serviceWorkers()[0]!.evaluate(async () => (await (globalThis as any).chrome.debugger.getTargets()).filter((t: any) => t.tabId !== undefined).map((t: any) => ({ tabId: t.tabId, attached: t.attached })));
  expect(targets).toContainEqual({ tabId, attached: true });
  await world.waitConnected();
  expect(await attachedNow(tabId)).toBe(true);
  // The new worker neither loses the tab nor fails on the attachment the old one left.
  const again = await world.ok("browser_click", { operationId, ref: await refIn(operationId, "신뢰 버튼") });
  expect(again.verified!.trusted).toBe(true);
  await expect(page.locator("#result")).toHaveText("눌림");
  // Dialog events reach the new worker's listener.
  const alerted = await world.ok("browser_click", { operationId, ref: await refIn(operationId, "알림 띄우기") });
  expect(alerted.verified!.dialog).toMatchObject({ type: "alert", message: "저장됨" });
  await expect(page.locator("#result")).toHaveText("알림 닫힘");

  await world.ok("browser_tabs", { action: "release", operationId });
  await expect.poll(() => attachedNow(tabId)).toBe(false);
});

test("L02 an attachment left by a stopped worker is detached when nothing needs it", async () => {
  await setTrusted(true);
  const { page, operationId, ref } = await attach("trusted.html");
  const tabId = await world.tabId(page);
  await world.ok("browser_click", { operationId, ref: ref("신뢰 버튼") });
  expect(await attachedNow(tabId)).toBe(true);
  await world.restartWorker();
  await world.ok("browser_tabs", { action: "release", operationId });
  await expect.poll(() => attachedNow(tabId)).toBe(false);
});

const marker = (page: import("@playwright/test").Page) => page.evaluate(() => document.querySelectorAll("#agent-browser-work-marker").length);
test("L04 a page restored from the back/forward cache drops the marker of an operation that ended meanwhile", async () => {
  test.skip(process.env.AB_TEST_BFCACHE !== "1", "Opt in to actual BFCache (Playwright disables it by default)");
  const { page, operationId, ref } = await attach("board-cache.html");
  await expect.poll(() => marker(page)).toBe(1);
  await world.ok("browser_click", { operationId, ref: ref("Cache post") });
  await expect(page.getByRole("heading", { name: "Cache article" })).toBeVisible();
  await expect.poll(() => marker(page)).toBe(1);
  await world.ok("browser_tabs", { action: "release", operationId });
  await expect.poll(() => marker(page)).toBe(0);
  await page.evaluate(() => history.back());
  await expect(page.getByRole("heading", { name: "Cache list" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).restored)).toBe(true);
  await expect.poll(() => marker(page)).toBe(0);
  await page.waitForTimeout(1000);
  expect(await marker(page)).toBe(0);
});

test("L04b the back navigation that wakes a stopped worker also drops the stale marker", async () => {
  test.skip(process.env.AB_TEST_BFCACHE !== "1", "Opt in to actual BFCache (Playwright disables it by default)");
  const { page, operationId, ref } = await attach("board-cache.html");
  await world.ok("browser_click", { operationId, ref: ref("Cache post") });
  await expect(page.getByRole("heading", { name: "Cache article" })).toBeVisible();
  await world.ok("browser_tabs", { action: "release", operationId });
  await expect.poll(() => marker(page)).toBe(0);
  const cdp = await world.context.newCDPSession(world.adminPage);
  let stopped = false;
  cdp.on("ServiceWorker.workerVersionUpdated", event => { if (event.versions.some(v => v.scriptURL.includes(world.extensionId) && v.runningStatus === "stopped")) stopped = true; });
  try {
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await expect.poll(() => stopped).toBe(true);
    await page.evaluate(() => history.back());
    await expect(page.getByRole("heading", { name: "Cache list" })).toBeVisible();
    expect(await page.evaluate(() => (window as any).restored)).toBe(true);
    await expect.poll(() => marker(page)).toBe(0);
  } finally { await cdp.detach(); }
  await world.waitConnected();
});

test("L05 a page restored from the back/forward cache into a running operation shows the marker", async () => {
  test.skip(process.env.AB_TEST_BFCACHE !== "1", "Opt in to actual BFCache (Playwright disables it by default)");
  const page = await world.open("board-cache.html");
  await page.getByRole("link", { name: "Cache post" }).click();
  await expect(page.getByRole("heading", { name: "Cache article" })).toBeVisible();
  const operationId = await world.attach(page);
  await expect.poll(() => marker(page)).toBe(1);
  await world.ok("browser_navigate", { operationId, action: "back" });
  await expect(page.getByRole("heading", { name: "Cache list" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).restored)).toBe(true);
  await expect.poll(() => marker(page)).toBe(1);
});

test("L06 after the extension is updated in place, tools work on a tab that was open before", async () => {
  // chrome.runtime.reload() leaves this test's unpacked extension disabled in this Chromium (with --load-extension and
  // with Extensions.loadUnpacked alike), so the reload is an in-place update: Extensions.loadUnpacked on the same folder.
  const shared = world, previous = process.env.AB_BROWSER_EXECUTABLE;
  // Branded Chrome (Windows) already loads the extension through CDP; Playwright's Chromium is switched to that path.
  if (!shared.config.browserExecutable) process.env.AB_BROWSER_EXECUTABLE = chromium.executablePath();
  const guard = (tabId: number) => world.adminPage.evaluate(async tabId => (await (globalThis as any).chrome.scripting.executeScript({ target: { tabId }, func: () => (window as any).__agentBrowserContent ?? null }))[0].result, tabId);
  try {
    world = await startWorld();
    const { page, operationId } = await attach("trusted.html");
    const tabId = await world.tabId(page);
    await world.ok("browser_tabs", { action: "release", operationId });
    expect(await guard(tabId)).toBe(true);
    const before = await world.context.serviceWorkers()[0]!.evaluate(() => performance.timeOrigin);
    const cdp = await world.context.browser()!.newBrowserCDPSession();
    try { expect((await cdp.send("Extensions.loadUnpacked" as any, { path: world.config.extensionDir }) as any).id).toBe(world.extensionId); }
    finally { await cdp.detach(); }
    await expect.poll(async () => {
      try {
        const admin = await world.context.newPage();
        await admin.goto(`chrome-extension://${world.extensionId}/${world.manifest.options_page}`);
        world.adminPage = admin;
        return true;
      } catch { return false; }
    }, { timeout: 20_000 }).toBe(true);
    await world.waitConnected();
    expect(await world.context.serviceWorkers()[0]!.evaluate(() => performance.timeOrigin)).not.toBe(before);
    // The new instance runs in a new isolated world: the old instance's guard is not visible to its injection.
    expect(await guard(tabId)).toBeNull();
    const again = await world.mcp.call("browser_tabs", { action: "attach", tabId });
    expect(again.ok, JSON.stringify(again)).toBe(true);
    const button = all(again.data.snapshot).find(e => e.name === "신뢰 버튼");
    expect(button, JSON.stringify(again.data).slice(0, 500)).toBeTruthy();
    await world.ok("browser_click", { operationId: again.operationId!, ref: button!.ref });
    await expect(page.locator("#result")).toHaveText("무시");
    await world.ok("browser_tabs", { action: "release", operationId: again.operationId! });
  } finally {
    if (world !== shared) await world.stop();
    world = shared;
    if (previous === undefined) delete process.env.AB_BROWSER_EXECUTABLE; else process.env.AB_BROWSER_EXECUTABLE = previous;
  }
});

test("L07 Chrome names an undelivered message the way the background recognizes it", async () => {
  const page = await world.open("index.html"), tabId = await world.tabId(page);
  const send = (stale: boolean) => world.adminPage.evaluate(async ({ tabId, stale }) => {
    const c = (globalThis as any).chrome, [top] = (await c.webNavigation.getAllFrames({ tabId })).filter((f: any) => f.frameId === 0);
    if (stale) { await c.scripting.executeScript({ target: { tabId }, files: ["content.js"] }); await c.tabs.reload(tabId); await new Promise(r => setTimeout(r, 1000)); }
    return c.tabs.sendMessage(tabId, { kind: "input-state" }, { documentId: top.documentId }).then(() => "delivered", (e: Error) => e.message);
  }, { tabId, stale });
  // No content script in the document, and a document that navigation replaced.
  expect(await send(false)).toMatch(/Receiving end does not exist/);
  expect(await send(true)).toMatch(/Receiving end does not exist/);
  // A command that reached the page and lost its reply when the document went away is a different error.
  const lost = await world.adminPage.evaluate(async tabId => {
    const c = (globalThis as any).chrome, [top] = (await c.webNavigation.getAllFrames({ tabId })).filter((f: any) => f.frameId === 0);
    await c.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    const reply = c.tabs.sendMessage(tabId, { kind: "cmd", method: "wait", params: { text: "never shown", timeoutMs: 20_000, requestId: "lost" } }, { documentId: top.documentId }).then(() => "answered", (e: Error) => e.message);
    await new Promise(r => setTimeout(r, 300));
    await c.tabs.reload(tabId);
    return reply;
  }, tabId);
  expect(lost).not.toMatch(/Receiving end does not exist/);
  expect(lost).not.toBe("answered");
});

test("L03 a read on a discarded operation tab reloads it once and reads the page", async () => {
  test.skip(process.platform === "win32" && world.runtime.browserVersion.startsWith("155."), "Raw tabs.discard closes the Chrome 155 Windows test connection (see D17)");
  const { page, operationId } = await attach("trusted.html");
  await world.adminPage.bringToFront();
  // This Chromium gives the discarded tab a new id (D17 covers the old id); the operation takes it with switch.
  const discarded = await world.adminPage.evaluate(tabId => (globalThis as any).chrome.tabs.discard(tabId), await world.tabId(page));
  expect(discarded).toMatchObject({ discarded: true, status: "unloaded" });
  const switched = await world.ok("browser_tabs", { action: "switch", operationId, tabId: discarded.id });
  expect(switched.data.snapshotError).toBeUndefined();
  expect(await world.adminPage.evaluate(id => (globalThis as any).chrome.tabs.get(id).then((t: any) => t.discarded), discarded.id)).toBe(false);
  const read = await world.ok("browser_snapshot", { operationId });
  const button = all(read.data).find(e => e.name === "신뢰 버튼")!;
  await world.ok("browser_click", { operationId, ref: button.ref });
  await expect.poll(() => world.adminPage.evaluate(async id => (await (globalThis as any).chrome.scripting.executeScript({ target: { tabId: id }, func: () => document.getElementById("result")!.textContent }))[0].result, discarded.id)).toBe("무시");
});

