import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

// What a result tells the model after an action, in a real Chromium: the attached snapshot waits for a
// page that is still changing, a fill or select lists what it brought up, and typing reaches fields
// that follow each key. Timing lives in the fixture (settle.html), not in this file.
type Element = { ref: string; name: string; role: string };
let world: World;
const named = (elements: Element[], name: string) => elements.find(e => e.name === name);

let current: { page: import("@playwright/test").Page; operationId: string } | undefined;

test.beforeAll(async () => { world = await startWorld(); });
test.afterAll(async () => { await world?.stop(); });
// One operation at a time for this conversation: each test gives its browser back.
test.afterEach(async () => {
  if (!current) return;
  await world.mcp.call("browser_tabs", { action: "release", operationId: current.operationId });
  await current.page.close();
  current = undefined;
});

async function opened() {
  const page = await world.open("settle.html");
  const operationId = await world.attach(page);
  current = { page, operationId };
  const elements: Element[] = (await world.ok("browser_snapshot", { operationId })).data.frames[0].elements;
  return { page, operationId, ref: (name: string) => named(elements, name)!.ref };
}

test("O01 the snapshot attached to a click waits for a list that renders after the address changed", async () => {
  const { operationId, ref } = await opened();
  // The page calls pushState 300 ms after the click and renders its list 650 ms after it.
  const clicked = await world.ok("browser_click", { operationId, ref: ref("Show cheap") });
  const snapshot = clicked.data.snapshot;
  expect(snapshot, JSON.stringify(clicked)).toBeTruthy();
  expect(clicked.data.snapshotError).toBeUndefined();
  expect(snapshot.url).toContain("?filter=cheap");
  expect(snapshot.frames[0].elements.map((e: Element) => e.name)).toEqual(expect.arrayContaining(["Cheap hotel A", "Cheap hotel B"]));
  // A click the page answered at once is read as it is.
  const counted = await world.ok("browser_click", { operationId, ref: named(snapshot.frames[0].elements, "Count")!.ref });
  expect(counted.data.snapshot.frames[0].text.content).toContain("Count 1");
});

test("O06 a click whose own condition is met before the page is done is still read after the page stopped", async () => {
  const { operationId, ref } = await opened();
  // The address the click waits for comes at 300 ms, the list at 650 ms. The outline the product draws
  // around the click target comes and goes in between, and is not the page answering.
  const clicked = await world.ok("browser_click", { operationId, ref: ref("Show cheap"), waitFor: { urlIncludes: "filter=cheap" } });
  expect(clicked.data.snapshotError).toBeUndefined();
  expect(clicked.data.snapshot.frames[0].elements.map((e: Element) => e.name)).toEqual(expect.arrayContaining(["Cheap hotel A", "Cheap hotel B"]));
});

test("O02 a fill lists the suggestions it brought up, and their refs work", async () => {
  const { page, operationId, ref } = await opened();
  // Suggestions come after a 300 ms pause and a 250 ms answer; the field says it has a popup of choices.
  const filled = await world.ok("browser_fill", { operationId, ref: ref("City"), text: "Seoul" });
  const appeared = filled.data.appeared;
  expect(appeared, JSON.stringify(filled)).toBeTruthy();
  expect(appeared.elements.map((e: Element) => e.name)).toEqual(["Seoul Station", "Seoul Forest"]);
  expect(filled.data.snapshot).toBeUndefined();
  expect(filled.data.marked).toBeUndefined();
  await world.ok("browser_click", { operationId, ref: appeared.elements[1].ref });
  await expect(page.locator("#picked")).toHaveText("Picked Seoul Forest");
});

test("O03 an input that brings up nothing says nothing, a select lists the field it reveals, and a scroll is not asked", async () => {
  const { page, operationId, ref } = await opened();
  const plain = await world.ok("browser_fill", { operationId, ref: ref("Note"), text: "hello" });
  expect(plain.data?.appeared).toBeUndefined();
  const selected = await world.ok("browser_select", { operationId, ref: ref("Kind"), option: "Other" });
  expect(selected.data.appeared.elements.map((e: Element) => [e.role, e.name])).toEqual([["textbox", "Other kind"]]);
  await world.ok("browser_fill", { operationId, ref: selected.data.appeared.elements[0].ref, text: "custom" });
  await expect(page.locator("#other")).toHaveValue("custom");
  // The ref the model held before is still good.
  await world.ok("browser_fill", { operationId, ref: ref("Note"), text: "again" });
  await expect(page.locator("#note")).toHaveValue("again");
  const scrolled = await world.ok("browser_scroll", { operationId, direction: "down" });
  expect(scrolled.data?.appeared).toBeUndefined();
});

test("O04 a select that leaves the page shows nothing of the new page, which stays unseen", async () => {
  const { page, operationId, ref } = await opened();
  const selected = await world.ok("browser_select", { operationId, ref: ref("Go to"), option: "Changes" });
  expect(selected.data?.appeared).toBeUndefined();
  await page.waitForURL(/changes\.html/);
  // The model has not looked at this page: a key with no target is refused until it has.
  const blind = await world.mcp.call("browser_press", { operationId, key: "Enter" });
  expect(blind.ok, JSON.stringify(blind)).toBe(false);
  expect(blind.error?.code).toBe("STALE_ELEMENT");
  await world.ok("browser_snapshot", { operationId });
  await world.ok("browser_press", { operationId, key: "Escape" });
});

test("O05 typing reaches a field whose row answers each key and one that filters keys, and its change comes before a key on another element", async () => {
  const { page, operationId, ref } = await opened();
  const title = await world.ok("browser_fill", { operationId, ref: ref("Title"), text: "Report", typing: true });
  expect(title.verified).toMatchObject({ value: "Report", matches: true, typed: true });
  await expect(page.locator("#chars")).toHaveText("6/100");
  const amount = await world.ok("browser_fill", { operationId, ref: ref("Amount"), text: "12a3", typing: true });
  expect(amount.verified).toMatchObject({ value: "123", matches: false, typed: true });
  // Typed again, so its change is owed when the key goes to the button. The row's text changed with
  // the first typing, so the field is named from a fresh look.
  const fresh: Element[] = (await world.ok("browser_snapshot", { operationId })).data.frames[0].elements;
  await world.ok("browser_fill", { operationId, ref: named(fresh, "Title")!.ref, text: "Final", typing: true });
  await world.ok("browser_press", { operationId, ref: named(fresh, "Save")!.ref, key: "Enter" });
  await expect(page.locator("#saved")).toHaveText("Saved Final");
});
