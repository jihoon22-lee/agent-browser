import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

const repeats = Number(process.env.AB_GUARD_SAMPLES ?? 1);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) throw Error("AB_GUARD_SAMPLES must be 1..100");
/** Report the empirical failure count on older builds too. Every failed trial still fails the test. */
async function trials(check: (index: number) => Promise<void>) {
  const scenario = test.info().title.split(" ")[0];
  const blocked = /^G0[1-5]b?$/.test(scenario) || /^G1[3-7]$/.test(scenario) || scenario === "G11";
  let failed = 0, unintended = 0, first: unknown;
  for (let i=0; i<repeats; i++) {
    try { await check(i); }
    catch (error) {
      failed++;
      first ??= error;
      // In the blocked cases, data-hit is set only by a real page event the test expected to prevent.
      if (blocked && await page.getAttribute("body","data-hit") !== null) unintended++;
    }
  }
  if (repeats > 1) console.log("GUARD " + JSON.stringify({scenario,n:repeats,failed,...(blocked ? {unintended} : {})}));
  if (failed) throw first;
}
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
  await trials(async () => {
    const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px;height:60px" onclick="document.body.dataset.hit='outer'">
      <button style="width:100%;height:100%;margin:0" onclick="event.stopPropagation();document.body.dataset.hit='inner'">Save</button></div>`);
    const result = await call("click", {ref:parent.ref});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false, executed:"no", error:{code:"ELEMENT_NOT_INTERACTABLE"}});
  });
  const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px" onclick="document.body.dataset.hit='outer'"><button style="width:40px" onclick="event.stopPropagation();document.body.dataset.hit='inner'">Save</button></div>`);
  expect((await call("click", {ref:parent.ref})).verified?.trusted).toBe(true);
  expect(await page.getAttribute("body", "data-hit")).toBe("outer");
});

test("G02 a reverted fill prevents submission of the previous value", async () => {
  await trials(async () => {
    const [field, submit] = await show(`<input aria-label="Name" value="before" oninput="this.value=this.defaultValue">
      <button onclick="document.body.dataset.hit=document.querySelector('input').value">Submit</button>`);
    const result = await call("batch",{steps:[{tool:"fill", ref:field.ref, text:"after"},{tool:"click", ref:submit.ref}]});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false,executed:"yes",verified:{completed:1,total:2,stopped:"verificationMismatch"}});
    expect(result.data.steps[0].verified).toMatchObject({matches:false,value:"before"});
  });
});

test("G03 find in a batch rejects another exact match beyond the first page", async () => {
  const field = '<input aria-label="Buyer" oninput="document.body.dataset.hit=1">';
  const controls = Array.from({length:165}, (_, i) => '<button>Control ' + i + '</button>').join('');
  await trials(async () => {
    expect((await show(field + controls + field)).length).toBe(150);
    const result = await call("batch",{steps:[{tool:"fill",find:"Buyer",text:"abc"}]});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_FOUND"}});
    expect((result.error?.details as {candidates:unknown[]}).candidates).toHaveLength(2);
  });
});

test("G04 committing a typed change can disable the next select", async () => {
  await trials(async () => {
    const [field, select] = await show(`<input aria-label="Name" onchange="document.querySelector('select').disabled=true">
      <select aria-label="Choice" onchange="document.body.dataset.hit=1"><option>A</option><option>B</option></select>`);
    expect((await call("fill",{ref:field.ref,typing:true,text:"abc"})).verified?.typed).toBe(true);
    const result = await call("select",{ref:select.ref,option:"B"});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(await page.locator("select").inputValue()).toBe("A");
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_INTERACTABLE"}});
  });
});

for (const type of ["checkbox","radio"]) test(`G05${type === "radio" ? "b" : ""} an old ${type} ref cannot change a replacement value`, async () => {
  await trials(async () => {
    const [field] = await show(`<label>Choice<input type="${type}" value="A" onchange="document.body.dataset.hit=this.value"></label>`);
    await page.locator("input").evaluate(el => { (el as HTMLInputElement).value = "B"; });
    const result = await call("select", {ref:field.ref,checked:true});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(await page.locator("input").isChecked()).toBe(false);
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"STALE_ELEMENT"}});
  });
});

test("G01b a child appearing on pointer movement blocks the native press even without advanced mode", async () => {
  await trust(true);
  await trials(async i => {
    const [parent] = await show(`<div role="button" aria-label="Open" style="width:240px;height:60px;margin-left:${i%2*260}px"
      onmousemove="this.firstElementChild.hidden=false"><button hidden style="width:100%;height:100%;margin:0"
      onclick="document.body.dataset.hit='inner'">Save</button></div>`);
    const result = await call("click",{ref:parent.ref});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(result).toMatchObject({ok:false, executed:"no", error:{code:"STALE_ELEMENT"}});
  });
});

test("G06 a multiple option removed by the page cannot verify success", async () => {
  await trials(async () => {
    const [field] = await show(`<select multiple aria-label="Tag" onchange="this.replaceChildren(new Option('New','X'))">
      <option value="A">Alpha</option><option value="B">Beta</option></select>`);
    const result = await call("select",{ref:field.ref,option:"B"});
    expect(await page.locator("option:checked").count()).toBe(0);
    expect(result).toMatchObject({ok:false,executed:"unknown",error:{code:"EXECUTION_UNKNOWN",retry:"unsafe"}});
  });
});

test("G07 use option label attributes for reading and selecting", async () => {
  await trials(async () => {
    const [field] = await show('<select aria-label="Region"><option value="n" label="North">A</option><option value="s" label="South">B</option></select>');
    expect(field.options).toEqual(["North","South"]);
    const result = await call("select",{ref:field.ref,option:"South"});
    expect(await page.locator("select").inputValue()).toBe("s");
    expect(result.verified).toMatchObject({matches:true,label:"South"});
  });
});

test("G08 equal option labels leave the selection untouched", async () => {
  await trials(async () => {
    const [field] = await show('<select aria-label="City"><option>Pick</option><option value="1">City</option><option value="2">City</option></select>');
    const result = await call("select",{ref:field.ref,option:"City"});
    expect(await page.locator("select").inputValue()).toBe("Pick");
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_FOUND"}});
  });
});

test("G11 a digit outside the BMP cannot select an option with a longer number", async () => {
  await trials(async () => {
    const [field] = await show('<select aria-label="Code" onchange="document.body.dataset.hit=this.value"><option>Pick</option><option value="x">2𝟭</option></select>');
    const result = await call("select", {ref:field.ref,option:"𝟭"});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(await page.locator("select").inputValue()).toBe("Pick");
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_FOUND"}});
  });
  const [field] = await show('<select aria-label="Code"><option>Pick</option><option value="x">Code 𝟭</option></select>');
  expect((await call("select", {ref:field.ref,option:"𝟭"})).verified?.matches).toBe(true);
  expect(await page.locator("select").inputValue()).toBe("x");
});

test("G09 the diff shows a slider's new range", async () => {
  await trials(async () => {
    await show('<input type="range" min="1" max="100" value="20" aria-label="Level">');
    const first = await call("snapshot");
    await page.locator("input").evaluate(el => { (el as HTMLInputElement).max="300"; });
    const diff = await call("snapshot",{since:first.data.snapshotId});
    expect(diff.data.frames[0].elements).toMatchObject([{change:"changed",max:"300"}]);
  });
});

test("G10 four emoji headers at the minimum budget still return a complete data row", async () => {
  await trials(async () => {
    await show('<table><tr>' + '<th>🔵</th>'.repeat(4) + '</tr><tr><td>item</td></tr></table>');
    const result = await call("extract",{kind:"table",maxChars:200});
    expect(result.data).toMatchObject({rowsReturned:1, rows:[["item","","",""]], nextOffset:null, limits:["table-cells-truncated"]});
  });
});

test("G12 recovery offers only reachable controls even when covered buttons fill the list", async () => {
  const row = "position:absolute;bottom:16px;width:160px;height:48px;margin:0;box-sizing:border-box;";
  const masked = Array.from({length:8}, (_,i) => `<button style="${row}left:20px">Behind ${i}</button>`).join("");
  const markup = `<button onclick="document.body.dataset.hit='target'">Target</button>
    <div id="notice" style="position:fixed;inset:0;z-index:99;background:#fff" onclick="document.body.dataset.hit='unexpected'">
      ${masked}<div style="${row}left:20px;background:#eee;z-index:1"></div>
      <button id="dismiss" style="${row}right:20px" onclick="event.stopPropagation();this.parentElement.remove()">Close notice</button>
      <div style="${row}right:88px;width:24px;background:#eee;z-index:1"></div>
    </div>`;
  const inspect = async (ref:string) => {
    const result = await call("click", {ref});
    expect(result).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_INTERACTABLE"}});
    return result.error!.details as {recovery?:string;coveredBy:{controls?:{ref:string;name:string}[]}};
  };
  await trials(async () => {
    const [target] = await show(markup);
    const {coveredBy} = await inspect(target.ref);
    expect(await page.getAttribute("body","data-hit")).toBeNull();
    expect(coveredBy.controls?.map(c=>c.name)).toEqual(["Close notice"]);
  });
  const [target] = await show(markup);
  await page.locator("#dismiss").evaluate(el=>{el.style.visibility="hidden"});
  const none = await inspect(target.ref);
  expect(none.coveredBy.controls).toBeUndefined();
  expect(none.recovery).toBe("inspect-viewport");
  await page.locator("#dismiss").evaluate(el=>{el.style.visibility="visible"});
  const ready = await inspect(target.ref);
  await world.ok("browser_click",{operationId,ref:ready.coveredBy.controls![0].ref});
  expect(await page.locator("#notice").count()).toBe(0);
  expect(await page.getAttribute("body","data-hit")).toBeNull();
});

test("G13 a cross-origin overlay offers controls only from the unique covering document", async () => {
  const origin = 'http://127.0.0.1:' + world.fixture.alt;
  await page.evaluate(base => {
    document.body.innerHTML = '<button id="target" onclick="document.body.dataset.hit=1">Order</button>' +
      '<iframe id="other" style="position:absolute;top:500px" src="' + base + '/form.html-extra"></iframe>' +
      '<iframe id="cover" style="position:fixed;inset:0;border:0;width:100%;height:100%;z-index:99" src="' + base + '/form.html?private=hidden#notice"></iframe>';
  }, origin);
  const cover = page.frameLocator("#cover");
  await expect(cover.getByRole("button", { name: "저장" })).toBeVisible();
  await cover.locator("body").evaluate(body => {
    body.innerHTML = '<button disabled>Disabled</button><button id="reject" onclick="document.body.dataset.clicked=1">Reject all</button><button style="position:fixed;top:5000px">Offscreen</button>';
  });
  await trials(async () => {
    const snap = (await call("snapshot")).data;
    const target = snap.frames[0].elements.find((el: ElementInfo) => el.name === "Order");
    const refused = await call("click", {ref:target.ref});
    expect(refused).toMatchObject({ok:false, executed:"no", error:{code:"ELEMENT_NOT_INTERACTABLE"}});
    const layer = (refused.error!.details as {coveredBy:{iframeSrc:string;iframeRect:{width:number};controls:(ElementInfo & {frameRef:string})[]}}).coveredBy;
    expect(layer.iframeSrc).toBe(origin + "/form.html");
    expect(layer.iframeRect.width).toBeGreaterThan(100);
    expect(layer.controls.map((c: ElementInfo) => c.name)).toEqual(["Reject all"]);
    expect(layer.controls[0]!.frameRef).toMatch(/^s[0-9a-z]+f[1-9]\d*$/);
    expect(await page.getAttribute("body","data-hit")).toBeNull();
    expect(await cover.locator("body").getAttribute("data-clicked")).toBeNull();
    const clicked = await call("click", {ref:layer.controls[0]!.ref, waitFor:{element:"Reject all"}});
    expect(clicked.ok).toBe(true);
    expect(await cover.locator("body").getAttribute("data-clicked")).toBe("1");
    await cover.locator("body").evaluate(body => body.removeAttribute("data-clicked"));
  });
});

test("G14 ARIA selection never clicks an unrelated option or a longer numeric label", async () => {
  await trials(async () => {
    await show('<div role="listbox" aria-label="Seats" tabindex="0">' +
      '<div role="option" aria-selected="false" onclick="document.body.dataset.hit=1">23</div>' +
      '<div role="option" aria-selected="false" onclick="this.setAttribute(\'aria-selected\',\'true\')">8</div></div>' +
      '<div role="listbox" aria-label="Time"><div role="option" onclick="document.body.dataset.hit=1">2</div></div>');
    const miss = await call("select",{find:"Seats",option:"2"});
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    expect(miss).toMatchObject({ok:false,executed:"no",error:{code:"ELEMENT_NOT_FOUND"}});
    const chosen = await call("select",{find:"Seats",option:"8"});
    expect(chosen).toMatchObject({ok:true,verified:{matches:true,label:"8"}});
    expect(await page.getByRole("option",{name:"8"}).getAttribute("aria-selected")).toBe("true");
  });
});

test("G15 removing the pressed target never forwards the rest of a click to its replacement", async () => {
  await trials(async () => {
    const [target] = await show('<button id="self">Close</button>');
    await page.locator("#self").evaluate(node => node.addEventListener("pointerdown", () => {
      const next = document.createElement("button");
      next.textContent = "Submit";
      next.onclick = () => { document.body.dataset.hit = "submit"; };
      node.replaceWith(next);
    }));
    const outcome = await call("click", {ref:target.ref});
    expect(await page.getAttribute("body","data-hit")).toBeNull();
    expect(await page.getByRole("button",{name:"Submit"}).count()).toBe(1);
    expect(outcome).toMatchObject({ok:true,executed:"yes",verified:{clickSkipped:true,endedAt:"pointerdown"}});
  });
});

async function showFramePair(dynamic: boolean) {
  const origin = 'http://127.0.0.1:' + world.fixture.alt;
  await page.evaluate(({origin, dynamic}) => {
    document.body.innerHTML = '<button onclick="document.body.dataset.hit=1">Order</button>' +
      '<iframe id="other" style="position:absolute;top:500px"></iframe>' +
      '<iframe id="cover" style="position:fixed;inset:0;border:0;width:100%;height:100%;z-index:99"></iframe>';
    document.querySelector<HTMLIFrameElement>("#other")!.src = origin + "/form.html?sibling";
    const cover = document.querySelector<HTMLIFrameElement>("#cover")!;
    if (dynamic) cover.contentWindow!.location.replace(origin + "/form.html?dynamic");
    else cover.src = origin + "/form.html?original";
  }, {origin, dynamic});
  for (const id of ["other", "cover"]) {
    const child = page.frameLocator("#" + id);
    await expect(child.getByRole("button", { name: "저장" })).toBeVisible();
    await child.locator("body").evaluate((body, name) => {
      body.innerHTML = '<button onclick="document.body.dataset.clicked=1"></button>';
      body.firstElementChild!.textContent = name;
    }, id === "cover" ? "Close notice" : "Unrelated");
  }
}

async function refusedOverlay() {
  const snap = (await call("snapshot")).data;
  const order = snap.frames[0].elements.find((el: ElementInfo) => el.name === "Order");
  const refused = await call("click", {ref:order.ref});
  expect(refused).toMatchObject({ok:false, executed:"no", error:{code:"ELEMENT_NOT_INTERACTABLE"}});
  expect(await page.getAttribute("body", "data-hit")).toBeNull();
  for (const id of ["other", "cover"]) {
    expect(await page.frameLocator("#" + id).locator("body").getAttribute("data-clicked")).toBeNull();
  }
  return (refused.error!.details as {coveredBy:{controls?:ElementInfo[]}}).coveredBy;
}

test("G16 a navigated overlay never offers a sibling that still matches its original src", async () => {
  await showFramePair(false);
  await page.frameLocator("#cover").locator("body").evaluate(() => history.replaceState(null, "", "/moved"));
  await trials(async () => {
    expect((await refusedOverlay()).controls).toBeUndefined();
  });
});

test("G17 an overlay navigated without a src offers only its own controls", async () => {
  await showFramePair(true);
  await trials(async () => {
    const layer = await refusedOverlay();
    expect(layer.controls?.map(el => el.name)).toEqual(["Close notice"]);
    expect(JSON.stringify(layer)).not.toContain("?dynamic");
    const clicked = await call("click", {ref:layer.controls![0]!.ref, waitFor:{element:"Close notice"}});
    expect(clicked.ok).toBe(true);
    const cover = page.frameLocator("#cover").locator("body");
    expect(await cover.getAttribute("data-clicked")).toBe("1");
    expect(await page.frameLocator("#other").locator("body").getAttribute("data-clicked")).toBeNull();
    expect(await page.getAttribute("body", "data-hit")).toBeNull();
    await cover.evaluate(body => body.removeAttribute("data-clicked"));
  });
});
