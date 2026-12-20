import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

// One browser_batch carries a page-to-page flow: targets named by their visible name (find) instead of refs,
// reads (wait, extract, snapshot) as steps, and navigation in the middle. Synthetic fixture pages only.
let world: World;
const elements = (snapshot: any) => snapshot.frames.flatMap((frame: any) => frame.elements);
/** Commands the Bridge sent the extension while `work` ran, by method. */
async function commands(work: () => Promise<unknown>) {
  const from = world.relay.commands.length;
  const result = await work();
  return { result: result as any, methods: world.relay.commands.slice(from).map(command => command.method as string) };
}
async function setup(path: string): Promise<{ page: Page; operationId: string }> {
  const page = await world.open(path);
  return { page, operationId: await world.attach(page) };
}

test.beforeAll(async () => { world = await startWorld(); });
test.beforeEach(async () => { await fetch(`${world.fixture.base}/__reset`, { method: "POST" }); });
test.afterEach(async () => {
  world.relay.clearHolds();
  const status = await world.admin("status.get");
  if (status.operation) await world.mcp.call("browser_tabs", { action: "release", operationId: status.operation.id });
  for (const page of world.context.pages()) if (page !== world.adminPage) await page.close();
  expect(world.mcp.invalidStdout).toEqual([]);
});
test.afterAll(async () => { await world?.stop(); });

test("B01 a form is filled and saved by field names in one batch that reads the page once", async () => {
  const { page, operationId } = await setup("form.html");
  const { result, methods } = await commands(() => world.ok("browser_batch", { operationId, steps: [
    { tool: "fill", find: "이름", text: "홍길동" },
    { tool: "select", find: "약관 동의", checked: true },
    { tool: "select", find: "크기", option: "보통" },
    { tool: "click", find: "저장" },
  ] }));
  expect(result.verified).toMatchObject({ completed: 4, total: 4 });
  expect(result.data.steps.map((step: any) => step.resolved?.name)).toEqual(["이름", "약관 동의", "크기", "저장"]);
  expect(methods.filter(method => method === "browser.snapshot").length, methods.join(",")).toBeLessThanOrEqual(2);
  expect(methods.filter(method => method !== "browser.snapshot")).toEqual(["browser.fill", "browser.select", "browser.select", "browser.click"]);
  expect(JSON.parse((await page.locator("#saved").textContent())!)).toEqual({ name: "홍길동", agree: true, size: "m" });
});

test("B02 a flow follows a link by its name, waits for the next page and reads it in the same call", async () => {
  const { page, operationId } = await setup("journey.html");
  const result = await world.ok("browser_batch", { operationId, steps: [
    { tool: "click", find: "상품 B · 18000" },
    { tool: "wait", text: "합성 상품 B" },
    { tool: "extract", kind: "table" },
    { tool: "fill", find: "상세 메모", text: "한 번에 저장" },
    { tool: "click", find: "메모 저장" },
  ] });
  await expect(page).toHaveURL(/journey-detail\.html\?id=B/);
  expect(result.verified).toMatchObject({ completed: 5, total: 5, pageChanged: true });
  expect(JSON.stringify(result.data.steps[2].data)).toContain("18000");
  const tabId = await world.tabId(page);
  expect(result.data.steps[2].data).toMatchObject({ tabId, header: ["항목","값"] });
  const single = await world.ok("browser_extract", { operationId, kind:"table" });
  expect(single.data).toMatchObject({ tabId, header: ["항목","값"] });
  await expect(page.locator("#saved")).toHaveText("저장됨: 한 번에 저장");
  // The page changed and no snapshot step read it afterwards: one snapshot of the result comes back.
  expect(JSON.stringify(result.data.snapshot)).toContain("저장됨: 한 번에 저장");
});

test("B03 a pagination loop reads each page and moves on by the 다음 link without refs", async () => {
  const { page, operationId } = await setup("pages.html");
  const result = await world.ok("browser_batch", { operationId, steps: [
    { tool: "extract", kind: "text" },
    { tool: "click", find: "다음" }, { tool: "wait", text: "합성 목록 2쪽" }, { tool: "extract", kind: "text" },
    { tool: "click", find: "다음" }, { tool: "wait", text: "합성 목록 3쪽" }, { tool: "extract", kind: "text" },
    { tool: "snapshot" },
  ] });
  expect(result.verified).toMatchObject({ completed: 8, total: 8, pageChanged: true });
  const texts = result.data.steps.filter((step: any) => step.tool === "browser_extract").map((step: any) => JSON.stringify(step.data));
  expect(texts[0]).toContain("항목 1-3");
  expect(texts[1]).toContain("항목 2-1");
  expect(texts[2]).toContain("항목 3-2");
  await expect(page).toHaveURL(/page=3/);
  const last = result.data.steps[7].data;
  expect(elements(last).some((element: any) => element.name === "다음"), "page 3 has no 다음 link").toBe(false);
  expect(result.data.snapshot, "the snapshot step read the last page").toBeUndefined();
  // A ref taken before the batch would not survive the navigation: such a step stops the batch.
  const before = (await world.ok("browser_snapshot", { operationId })).data;
  const prev = elements(before).find((element: any) => element.name === "이전").ref;
  const stopped = await world.ok("browser_batch", { operationId, steps: [{ tool: "click", find: "이전" }, { tool: "click", ref: prev }] });
  expect(stopped.verified).toMatchObject({ completed: 1, total: 2, stopped: "pageChanged" });
  await expect(page).toHaveURL(/page=2/);
  expect(JSON.stringify(stopped.data.snapshot)).toContain("합성 목록 2쪽");
});

test("B04 an ambiguous name runs nothing and its candidates' refs work in the next call", async () => {
  const { page, operationId } = await setup("journey.html");
  const failed = await world.mcp.call("browser_click", { operationId, find: "상품" });
  expect(failed.ok).toBe(false);
  expect(failed.executed).toBe("no");
  expect(failed.error).toMatchObject({ code: "ELEMENT_NOT_FOUND", retry: "safe" });
  const candidates = (failed.error!.details as { candidates: unknown }).candidates as Array<{ ref: string; name: string }>;
  expect(candidates.map(candidate => candidate.name)).toEqual(["상품 A · 12000", "상품 B · 18000"]);
  expect(page.url()).toMatch(/journey\.html$/);
  const clicked = await world.ok("browser_click", { operationId, ref: candidates[1]!.ref });
  expect(clicked.executed).toBe("yes");
  await expect(page).toHaveURL(/id=B/);
  // In a batch the same failure is a failed step, and nothing after it runs.
  await world.ok("browser_navigate", { operationId, url: `${world.fixture.base}/journey.html` });
  const batch = await world.mcp.call("browser_batch", { operationId, steps: [{ tool: "fill", find: "비교 메모", text: "x" }, { tool: "click", find: "상품" }, { tool: "click", find: "메모 저장" }] });
  expect(batch.ok).toBe(false);
  expect(batch.verified).toMatchObject({ completed: 2, total: 3 });
  expect(batch.error?.code).toBe("ELEMENT_NOT_FOUND");
  await expect(page.locator("#saved")).toHaveText("");
});
