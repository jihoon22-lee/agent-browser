import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

const repeats = Number(process.env.AB_GUARD_SAMPLES ?? 1);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) throw Error("AB_GUARD_SAMPLES must be 1..100");
let world: World, page: Page, operationId: string;
type ElementInfo = { ref: string; name: string; options?: string[]; max?: string };
const call = (tool: string, args: Record<string, unknown> = {}) => world.mcp.call("browser_" + tool, {operationId, ...args});
const trust = (on: boolean) => world.adminPage.evaluate(on => (globalThis as any).chrome.storage.local.set({trustedInput:on}), on);
async function show(markup: string): Promise<ElementInfo[]> {
  await page.evaluate(html => { document.body.innerHTML = html; delete document.body.dataset.hit; }, markup);
  return (await world.ok("browser_snapshot", {operationId})).data.frames[0].elements;
}
test.beforeAll(async () => { world = await startWorld(); });
test.beforeEach(async () => {
  test.setTimeout(90_000 + repeats * 4_000);
  page = await world.open("quality.html");
  operationId = await world.attach(page);
});
test.afterEach(async () => {
  await trust(false);
  await call("tabs", {action:"release"});
  await page.close();
});
test.afterAll(async () => { await world?.stop(); });

test("G01 trusted clicks never activate an independent child covering its parent", async () => {
  await trust(true);
  for (let i = 0; i < repeats; i++) {
    const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px;height:60px" onclick="document.body.dataset.hit='outer'">
      <button style="width:100%;height:100%;margin:0" onclick="event.stopPropagation();document.body.dataset.hit='inner'">Save</button></div>`);
    const result = await call("click", {ref:parent.ref});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false, executed:"no", error:{code:"ELEMENT_NOT_INTERACTABLE"}});
  }
  const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px" onclick="document.body.dataset.hit='outer'"><button style="width:40px" onclick="event.stopPropagation();document.body.dataset.hit='inner'">Save</button></div>`);
  expect((await call("click", {ref:parent.ref})).verified?.trusted).toBe(true);
  expect(await page.getAttribute("body", "data-hit")).toBe("outer");
});

test("G02 a reverted fill prevents submission of the previous value", async () => {
  for (let i = 0; i < repeats; i++) {
    const [field, submit] = await show(`<input aria-label="Name" value="before" oninput="this.value=this.defaultValue">
      <button onclick="document.body.dataset.hit=document.querySelector('input').value">Submit</button>`);
    const result = await call("batch",{steps:[{tool:"fill", ref:field.ref, text:"after"},{tool:"click", ref:submit.ref}]});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false,executed:"yes",verified:{completed:1,total:2,stopped:"verificationMismatch"}});
    expect(result.data.steps[0].verified).toMatchObject({matches:false,value:"before"});
  }
});

test("G03 find in a batch rejects another exact match beyond the first page", async () => {
  const field = '<input aria-label="Buyer" oninput="document.body.dataset.hit=1">';
  const controls = Array.from({length:165}, (_, i) => '<button>Control ' + i + '</button>').join('');
  for (let i = 0; i < repeats; i++) {
    expect((await show(field + controls + field)).length).toBe(150);
    const result = await call("batch",{steps:[{tool:"fill",find:"Buyer",text:"abc"}]});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_FOUND"}});
    expect((result.error?.details as {candidates:unknown[]}).candidates).toHaveLength(2);
  }
});

test("G04 committing a typed change can disable the next select", async () => {
  for (let i = 0; i < repeats; i++) {
    const [field, select] = await show(`<input aria-label="Name" onchange="document.querySelector('select').disabled=true">
      <select aria-label="Choice" onchange="document.body.dataset.hit=1"><option>A</option><option>B</option></select>`);
    expect((await call("fill",{ref:field.ref,typing:true,text:"abc"})).verified?.typed).toBe(true);
    const result = await call("select",{ref:select.ref,option:"B"});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(await page.locator("select").inputValue()).toBe("A");
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_INTERACTABLE"}});
  }
});

test("G05 an old checkbox ref cannot change a replacement value", async () => {
  for (let i = 0; i < repeats; i++) {
    const [field] = await show('<label>Choice<input type="checkbox" value="A" onchange="document.body.dataset.hit=this.value"></label>');
    await page.locator("input").evaluate(el => { (el as HTMLInputElement).value = "B"; });
    const result = await call("select", {ref:field.ref,checked:true});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(await page.locator("input").isChecked()).toBe(false);
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"STALE_ELEMENT"}});
  }
});

test("G01b a child appearing on pointer movement blocks the native press even without advanced mode", async () => {
  await trust(true);
  const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px;height:60px"
    onmousemove="this.firstElementChild.hidden=false"><button hidden style="width:100%;height:100%;margin:0"
    onclick="document.body.dataset.hit='inner'">Save</button></div>`);
  const result = await call("click",{ref:parent.ref});
  expect(await page.getAttribute("body", "data-hit")).toBeNull();
  expect(result).toMatchObject({ok:false, executed:"no", error:{code:"STALE_ELEMENT"}});
});
