import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";

// browser_fill with typing:true in a real Chromium: fields that follow each key get every key, and the
// owed change comes before a key pressed on another element. The page lives in typing.html.
type Element = { ref: string; name: string; role: string };
let world: World;
const named = (elements: Element[], name: string) => elements.find(e => e.name === name);

test.beforeAll(async () => { world = await startWorld(); });
test.afterAll(async () => { await world?.stop(); });

test("T01 typing reaches a field whose row answers each key and one that filters keys, and its change comes before a key on another element", async () => {
  const page = await world.open("typing.html");
  const operationId = await world.attach(page);
  const elements: Element[] = (await world.ok("browser_snapshot", { operationId })).data.frames[0].elements;
  const title = await world.ok("browser_fill", { operationId, ref: named(elements, "Title")!.ref, text: "Report", typing: true });
  expect(title.verified).toMatchObject({ value: "Report", matches: true, typed: true });
  await expect(page.locator("#chars")).toHaveText("6/100");
  const amount = await world.ok("browser_fill", { operationId, ref: named(elements, "Amount")!.ref, text: "12a3", typing: true });
  expect(amount.verified).toMatchObject({ value: "123", matches: false, typed: true });
  // Typed again, so its change is owed when the key goes to the button. The row's text changed with
  // the first typing, so the field is named from a fresh look.
  const fresh: Element[] = (await world.ok("browser_snapshot", { operationId })).data.frames[0].elements;
  await world.ok("browser_fill", { operationId, ref: named(fresh, "Title")!.ref, text: "Final", typing: true });
  await world.ok("browser_press", { operationId, ref: named(fresh, "Save")!.ref, key: "Enter" });
  await expect(page.locator("#saved")).toHaveText("Saved Final");
});
