import { test, expect } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";
import { distribution } from './metrics-report.mjs';

let world: World, api: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>, lease: string | undefined;
const all = (snapshot: any): Array<{ ref: string; name: string }> => snapshot.frames.flatMap((frame: any) => frame.elements);
const setTrusted = (on: boolean) => world.adminPage.evaluate(async on => { await (globalThis as any).chrome.storage.local.set({ trustedInput: on }); }, on);
const panel = async (message: any) => { const response = await world.adminPage.evaluate(m => (globalThis as any).chrome.runtime.sendMessage(m), message); expect(response?.ok, JSON.stringify(response)).toBe(true); return response.result; };
const refIn = (snapshot: any, name: string) => { const found = all(snapshot).filter(e => e.name === name); expect(found, name).toHaveLength(1); return found[0]!.ref; };
const fresh = async (operationId: string) => (await world.ok("browser_snapshot", { operationId })).data;

test.beforeAll(async () => {
  world = await startWorld(); api = await startOpenCodeV2Fixture();
  await world.admin("profile.save", { profile: { id: "uploads", name: "Synthetic uploads", kind: "external", baseUrl: api.origin, username: api.username, password: api.password, directory: api.directory } });
});
test.afterEach(async () => {
  await setTrusted(false);
  if (lease) { await panel({ kind: "request-discard", requestId: lease }); lease = undefined; }
  const status = await world.admin("status.get");
  if (status.operation) await world.mcp.call("browser_tabs", { action: "release", operationId: status.operation.id });
  for (const page of world.context.pages()) if (page !== world.adminPage) await page.close();
});
test.afterAll(async () => { await world?.stop(); await api?.close(); });

async function attach() {
  const page = await world.open("pointer.html");
  const attached = await world.ok("browser_tabs", { action: "attach", tabId: await world.tabId(page) });
  return { page, operationId: attached.operationId!, snapshot: attached.data.snapshot };
}

for (const trusted of [false, true]) {
  const label = trusted ? "trusted" : "DOM";
  test.describe(`${label} input`, () => {
    test.beforeEach(async () => { await setTrusted(trusted); });

    test(`P01 ${label}: hover opens the menu without following its link`, async () => {
      const { page, operationId, snapshot } = await attach();
      const before = page.url();
      const result = await world.ok("browser_click", { operationId, ref: refIn(snapshot, "메뉴"), mode: "hover" });
      await expect(page.locator("#hover")).toHaveText("열림");
      expect(page.url()).toBe(before);
      expect(result.verified!.mode).toBe("hover");
      if (trusted) expect(result.verified!.trusted).toBe(true);
    });

    test(`P02 ${label}: double and right clicks reach their own handlers`, async () => {
      const { page, operationId, snapshot } = await attach();
      await world.ok("browser_click", { operationId, ref: refIn(snapshot, "카운터"), mode: "double" });
      await expect(page.locator("#counts")).toHaveText("click 2 dbl 1 context 0");
      await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "카운터"), mode: "right" });
      await expect(page.locator("#counts")).toHaveText("click 2 dbl 1 context 1");
    });

    test(`P03 ${label}: drag reorders a pointer list and drops onto an HTML5 target`, async () => {
      const { page, operationId, snapshot } = await attach();
      await world.ok("browser_click", { operationId, ref: refIn(snapshot, "항목 A"), toRef: refIn(snapshot, "항목 C"), mode: "drag" });
      await expect(page.locator("#order")).toHaveText("B,A,C");
      const next = await fresh(operationId);
      await world.ok("browser_click", { operationId, ref: refIn(next, "카드"), toRef: refIn(next, "드롭 영역"), mode: "drag" });
      await expect(page.locator("#dropped")).toHaveText("카드 놓임");
    });

    test(`P06 ${label}: explicit drag completion verifies each effect once`, async () => {
      const samples=Number(process.env.AB_ACTION_SAMPLES??1);
      if(!Number.isInteger(samples)||samples<1||samples>50)throw new Error('AB_ACTION_SAMPLES must be 1..50');
      if(samples>1)test.setTimeout(120_000);
      const {page,operationId}=await attach(),pointerMs:number[]=[],html5Ms:number[]=[];
      for(let i=0;i<=samples;i++){
        if(i)await page.reload();
        await page.evaluate(()=>{
          const counts=(window as any).__dragCounts={pointer:0,drop:0};
          document.addEventListener('mouseup',e=>{if((e.target as Element).closest('.item'))counts.pointer++;});
          document.addEventListener('drop',()=>counts.drop++);
        });
        let s=await fresh(operationId),start=performance.now();
        const pointer=await world.ok('browser_click',{operationId,ref:refIn(s,'항목 A'),toRef:refIn(s,'항목 C'),mode:'drag',waitFor:{text:'B,A,C',timeoutMs:2000}});
        if(i)pointerMs.push(performance.now()-start);
        expect(pointer.verified).toMatchObject({expectationMet:true,mode:'drag',...(trusted?{trusted:true}:{})});
        await expect(page.locator('#order')).toHaveText('B,A,C');
        s=await fresh(operationId);start=performance.now();
        const html5=await world.ok('browser_click',{operationId,ref:refIn(s,'카드'),toRef:refIn(s,'드롭 영역'),mode:'drag',waitFor:{text:'카드 놓임',timeoutMs:2000}});
        if(i)html5Ms.push(performance.now()-start);
        expect(html5.verified).toMatchObject({expectationMet:true,mode:'drag',dropped:true});
        await expect(page.locator('#dropped')).toHaveText('카드 놓임');
        expect(await page.evaluate(()=>(window as any).__dragCounts)).toEqual({pointer:1,drop:1});
      }
      console.log('DRAG METRICS '+JSON.stringify({label,platform:world.runtime.platform,browserVersion:world.runtime.browserVersion,nodeVersion:world.runtime.nodeVersion,pointer:distribution(pointerMs),html5:distribution(html5Ms),pointerMs,html5Ms}));
    });

    test(`P04 ${label}: Control+A then Delete empties a field and Control+Enter reaches the site`, async () => {
      const { page, operationId, snapshot } = await attach();
      const memo = refIn(snapshot, "메모");
      await world.ok("browser_press", { operationId, ref: memo, key: "a", modifiers: ["Control"] });
      await world.ok("browser_press", { operationId, ref: memo, key: "Delete" });
      await expect(page.locator("textarea")).toHaveValue("");
      await world.ok("browser_fill", { operationId, ref: refIn(await fresh(operationId), "메모"), text: "안녕" });
      await world.ok("browser_press", { operationId, ref: refIn(await fresh(operationId), "메모"), key: "Enter", modifiers: ["Control"] });
      await expect(page.locator("#sent")).toHaveText("보냄: 안녕");
      // A clipboard shortcut never goes out as real input.
      if (trusted) {
        const paste = await world.ok("browser_press", { operationId, ref: refIn(await fresh(operationId), "메모"), key: "v", modifiers: ["Control"] });
        expect(paste.verified!.trusted).toBe(false);
        await expect(page.locator("textarea")).toHaveValue("안녕");
      }
    });
  });
}

test("P05 only a file attached to the running panel request can be uploaded", async () => {
  const page = await world.open("pointer.html");
  lease = crypto.randomUUID();
  const scope = { requestId: lease, messageId: "msg_" + lease, profileId: "uploads", directory: api.directory, sessionId: api.session().id };
  // A 1x1 PNG, synthetic.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const prepared = await panel({ kind: "request-prepare", lease: scope, target: { tabId: await world.tabId(page), windowId: 1 }, files: [{ name: "a.png", mime: "image/png", dataUrl: png }] });
  expect(prepared.system).toContain("a.png");
  const attached = await world.ok("browser_tabs", { action: "attach", requestId: lease });
  const operationId = attached.operationId!;
  const label = refIn(attached.data.snapshot, "사진 선택");
  const other = await world.mcp.call("browser_upload", { operationId, ref: label, file: "b.png" });
  expect(other.ok).toBe(false);
  expect(JSON.stringify(other)).toContain("no attachment named");
  await expect(page.locator("#file-name")).toHaveText("파일 없음");
  const uploaded = await world.ok("browser_upload", { operationId, ref: refIn(await fresh(operationId), "사진 선택"), file: "a.png" });
  expect(uploaded.verified).toMatchObject({ files: ["a.png"] });
  await expect(page.locator("#file-name")).toHaveText(/^a\.png image\/png \d+$/);
  await panel({ kind: "request-discard", requestId: lease }); lease = undefined;
  const after = await world.mcp.call("browser_upload", { operationId, ref: label, file: "a.png" });
  expect(after.ok).toBe(false);
});

test("P30 hit target: a DOM click reaches the element under the pointer and reports when nothing happened", async () => {
  const page = await world.open("hit-target.html"), operationId = await world.attach(page);
  const hits = () => page.evaluate(() => (window as any).hits.join(","));
  let snapshot = await fresh(operationId);
  // The listener is on the inner span, not on the labelled wrapper the snapshot lists.
  await world.ok("browser_click", { operationId, ref: refIn(snapshot, "Open panel") });
  expect(await hits()).toBe("inner");
  snapshot = await fresh(operationId);
  const row = all(snapshot).find(e => e.name.includes("Row one"));
  expect(row, "the pointer-cursor row is listed").toBeTruthy();
  await world.ok("browser_click", { operationId, ref: row!.ref });
  expect(await hits()).toBe("inner,cell");
  // Below the fold: scrolling it just into view leaves it under the fixed footer.
  snapshot = await fresh(operationId);
  await world.ok("browser_click", { operationId, ref: refIn(snapshot, "Bottom action") });
  expect(await hits()).toBe("inner,cell,low");
  snapshot = await fresh(operationId);
  const idle = await world.ok("browser_click", { operationId, ref: refIn(snapshot, "Does nothing") });
  expect(idle.verified).toMatchObject({ noEffect: true });
  snapshot = await fresh(operationId);
  const changed = await world.ok("browser_click", { operationId, ref: refIn(snapshot, "Adds a line") });
  expect(changed.verified?.noEffect).toBeUndefined();
  // A CSS-only :hover menu cannot be opened by synthetic events; the result must not look like success.
  snapshot = await fresh(operationId);
  const hover = await world.ok("browser_click", { operationId, ref: refIn(snapshot, "Products"), mode: "hover" });
  expect(hover.verified).toMatchObject({ noEffect: true });
});

test("P32 a DOM click on a link card does not press the button inside it", async () => {
  const page = await world.open("hit-target.html"), operationId = await world.attach(page);
  const cards = all(await fresh(operationId)).filter(e => e.name.startsWith("Product A-1001"));
  expect(cards).toHaveLength(1); const card = cards[0]!.ref;
  await world.ok("browser_click", { operationId, ref: card });
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("#product-a1001");
  expect(await page.evaluate(() => (window as any).hits)).not.toContain("fav");
  // The button keeps its own ref and still works.
  await page.evaluate(() => { location.hash = ""; });
  await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "Remove from favourites") });
  expect(await page.evaluate(() => (window as any).hits)).toContain("fav");
});
test("P33 a click that toggles a checkbox or moves focus is not reported as having no effect", async () => {
  const page = await world.open("hit-target.html"), operationId = await world.attach(page);
  const box = await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "Send news") });
  expect(await page.locator("#news").isChecked()).toBe(true);
  expect(box.verified?.noEffect).toBeUndefined();
  const label = all(await fresh(operationId)).find(e => e.name === "Accept terms")!;
  const viaLabel = await world.ok("browser_click", { operationId, ref: label.ref });
  expect(await page.locator("#terms").isChecked()).toBe(true);
  expect(viaLabel.verified?.noEffect).toBeUndefined();
  const field = await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "Order note") });
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("note");
  expect(field.verified?.noEffect).toBeUndefined();
});
test("P31 a script-opened window is blocked after a DOM click and the click says nothing happened", async () => {
  const page = await world.open("new-tabs.html"), operationId = await world.attach(page);
  const before = world.context.pages().length;
  const clicked = await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "스크립트 새 탭") });
  expect(clicked.data?.openedTabs ?? []).toHaveLength(0);
  expect(world.context.pages().length).toBe(before);
  expect(clicked.verified).toMatchObject({ noEffect: true });
  // A target=_blank link is not a script popup: it still opens and joins the operation.
  const opened = page.context().waitForEvent("page");
  const link = await world.ok("browser_click", { operationId, ref: refIn(await fresh(operationId), "새 탭 링크") });
  await opened;
  expect(link.data?.openedTabs ?? []).toHaveLength(1);
});
