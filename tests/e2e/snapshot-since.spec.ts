import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

type Element = { ref: string; name: string; role: string; change?: string };
let world: World;
const byName = (frame: { elements: Element[] }, name: string) => frame.elements.find(e => e.name === name);

test.beforeAll(async () => { world = await startWorld(); });
test.afterAll(async () => { await world?.stop(); });

test("D01 since returns only changes, keeps unchanged refs through diffs, and reads in full after a reload", async () => {
  const page = await world.open("changes.html");
  const operationId = await world.attach(page);
  const first = (await world.ok("browser_snapshot", { operationId })).data;
  const keep = byName(first.frames[0], "Keep me")!.ref, beta = byName(first.frames[0], "Remove beta")!.ref;

  await page.evaluate(() => {
    document.getElementById("status")!.textContent = "Status: saved";
    document.getElementById("beta")!.remove();
    document.getElementById("items")!.insertAdjacentHTML("beforeend", "<li>Gamma item <button>Remove gamma</button></li>");
    (document.getElementById("done") as HTMLInputElement).checked = true;
  });
  const diff = (await world.ok("browser_snapshot", { operationId, since: first.snapshotId })).data;
  expect(diff.since).toEqual({ snapshotId: first.snapshotId, diff: true });
  const top = diff.frames[0];
  expect(top.diff).toMatchObject({ since: first.snapshotId, added: 1, changed: 1, removedTotal: 1 });
  expect(top.diff.removed).toEqual([{ ref: beta, role: "button", name: "Remove beta" }]);
  expect(top.elements.map((e: Element) => [e.name, e.change]).sort()).toEqual([["Mark done", "changed"], ["Remove gamma", "added"]]);
  const lines = top.text.content.split("\n");
  expect(lines).toEqual(expect.arrayContaining(["- Status: draft", "+ Status: saved", "+ Gamma item Remove gamma"]));
  expect(top.text.content).not.toContain("Alpha item");
  expect(diff.note).toMatch(/Only changes since snapshot/);

  // A chain of diffs: the ref from the first snapshot stays usable for the unchanged button.
  let base = diff.snapshotId;
  for (let step = 1; step <= 6; step++) {
    await page.evaluate(n => { document.getElementById("status")!.textContent = `Status: step ${n}`; }, step);
    const next = (await world.ok("browser_snapshot", { operationId, since: base })).data;
    expect(next.frames[0].elements, `step ${step}`).toEqual([]);
    expect(next.frames[0].text.content).toContain(`+ Status: step ${step}`);
    base = next.snapshotId;
  }
  await world.ok("browser_click", { operationId, ref: keep });
  await expect(page.locator("#kept")).toHaveText("Kept 1");

  // Another document: since is ignored and the answer says so.
  await world.ok("browser_navigate", { operationId, action: "reload" });
  const full = (await world.ok("browser_snapshot", { operationId, since: base })).data;
  expect(full.since).toEqual({ snapshotId: base, diff: false, reason: "document-changed" });
  expect(full.frames[0].diff).toBeUndefined();
  expect(byName(full.frames[0], "Keep me")).toBeTruthy();
  expect(full.note).toMatch(/full snapshot/);

  const mixed = await world.mcp.call("browser_snapshot", { operationId, since: full.snapshotId, query: "Status" });
  expect(mixed.error?.code).toBe("INVALID_PARAMS");
});
