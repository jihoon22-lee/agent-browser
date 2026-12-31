import { expect, test, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

// Moments where earlier versions stopped or refused although the user had nothing to decide, and the
// questions that remain: who asks them, how often, and what happens after the answer.
let world: World;
test.beforeAll(async () => { world = await startWorld(); });
test.afterAll(async () => { await world?.stop(); });

const store = (values: Record<string, unknown>) => world.adminPage.evaluate(values => (globalThis as any).chrome.storage.local.set(values), values);
const clicked = (page: Page) => page.evaluate(() => (window as any).clicked as string[]);
async function open(id: string, html: string) {
  const page = await world.open("quality.html?" + id);
  await page.evaluate(html => {
    document.body.innerHTML = html;
    (window as any).clicked = [];
    document.body.addEventListener("click", event => { event.preventDefault(); (window as any).clicked.push((event.target as HTMLElement).innerText); });
  }, html);
  return page;
}
const save = (id: string, page: Page, steps: unknown[], extra: Record<string, unknown> = {}) => world.admin("playbook.save", { playbook: { id, name: id, startUrl: page.url(), steps, ...extra } });
const card = (page: Page) => page.getByRole("article", { name: "브라우저 작업 확인" });
async function panel() {
  const page = await world.context.newPage();
  await page.setViewportSize({ width: 400, height: 700 });
  await page.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(page.getByText("연결됨", { exact: true }).first()).toBeVisible();
  return page;
}
/** The question's own window, which opens when no side panel is in sight. */
const askWindow = () => world.context.pages().find(page => page.url().includes("/src/ask/"));
/** Every Playwright page counts as visible, so a panel "out of sight" is one that is not open. */
const nextAsk = async () => { await expect.poll(() => !!askWindow()).toBe(true); return askWindow()!; };

const release = (operationId: string) => world.mcp.call("browser_tabs", { action: "release", operationId });

// How each name reads is settled in approval-cases.json; here a few of them go through the real page.
const LOOKUPS = ["구매 요청", "결제 수단", "필터 초기화", "승인 대기 문서", "Order status"];
test("S01 lookup menus never stop an unattended playbook", async () => {
  const labels = [...LOOKUPS, ...LOOKUPS.map(label => label + " 열기")];
  const page = await open("lookups", LOOKUPS.map(label => `<p><button>${label}</button></p><p><a href="/list">${label} 열기</a></p>`).join(""));
  try {
    await save("lookups", page, labels.map(find => ({ tool: "click", find })));
    const out = await world.admin("playbook.run", { playbookId: "lookups", tabId: await world.tabId(page), unattended: true });
    expect(out.status, out.summary).toBe("ok");
    expect(await clicked(page)).toEqual(labels);
  } finally { await page.close(); }
});

test("S02 the side panel asks for a program that cannot, and each answer runs one action", async () => {
  const page = await open("ask-panel", "<button>결제하기</button><button>준비</button>");
  const side = await panel(), operationId = await world.attach(page);
  try {
    const act = (name: string, args: Record<string, unknown>) => world.mcp.call(name, { operationId, ...args });
    const steps: Array<[string, Record<string, unknown>, string]> = [
      ["browser_click", { find: "결제하기" }, "이 클릭을"], ["browser_click", { find: "결제하기", mode: "double" }, "두 번 누르려고"], ["browser_press", { find: "결제하기", key: "Enter" }, "키보드로 누르려고"],
    ];
    let hits = 0;
    for (const [tool, args, text] of steps) {
      const allowed = act(tool, args);
      await expect(card(side)).toContainText("「결제하기」 버튼을");
      await expect(card(side)).toContainText(text);
      expect(await clicked(page)).toHaveLength(hits);
      await card(side).getByRole("button", { name: "진행 허용" }).click();
      expect(await allowed).toMatchObject({ ok: true, executed: "yes" });
      await expect(card(side)).toHaveCount(0);
      hits += args.mode ? 2 : 1;
      expect(await clicked(page)).toHaveLength(hits);

      const refused = act(tool, args);
      await card(side).getByRole("button", { name: "거부" }).click();
      const out = await refused;
      expect(out).toMatchObject({ ok: false, executed: "no" });
      expect(out.error!.message).toContain("declined");
      expect(await clicked(page)).toHaveLength(hits);
    }
    expect(askWindow()).toBeUndefined();
    // The setting takes the question away; an ordinary button never had one.
    expect(await act("browser_click", { find: "준비" })).toMatchObject({ ok: true });
    await store({ confirmClicks: "none" });
    expect(await act("browser_click", { find: "결제하기" })).toMatchObject({ ok: true });
  } finally { await store({ confirmClicks: "payment" }); await release(operationId); await side.close(); await page.close(); }
});

test("S03 without a side panel the question gets a window of its own", async () => {
  const page = await open("ask-window", "<button>송금</button>"), operationId = await world.attach(page);
  try {
    const send = () => world.mcp.call("browser_click", { operationId, find: "송금" });
    const allowed = send();
    const window = await nextAsk();
    await expect(card(window)).toContainText("「송금」 버튼을");
    // No button has the focus, so a key typed for another program answers nothing.
    expect(await window.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
    await window.screenshot({ path: test.info().outputPath("ask-window.png") });
    await card(window).getByRole("button", { name: "진행 허용" }).click().catch(() => {});
    expect(await allowed).toMatchObject({ ok: true, executed: "yes" });
    await expect.poll(() => !!askWindow()).toBe(false);
    expect(await clicked(page)).toEqual(["송금"]);
    // Closing the window is a no.
    const closed = send();
    await (await nextAsk()).close();
    expect((await closed).error!.message).toContain("declined");
    expect(await clicked(page)).toEqual(["송금"]);
  } finally { await release(operationId); await page.close(); }
});

test("S04 a blank tab the agent opened can be closed again", async () => {
  const page = await open("blank", "<button>준비</button>"), operationId = await world.attach(page);
  try {
    const blank = await world.ok("browser_tabs", { action: "new", operationId, url: "about:blank" });
    const tabId = blank.data?.tab?.tabId ?? blank.data?.tabId;
    expect(tabId).toBeTruthy();
    expect(await world.mcp.call("browser_tabs", { action: "close", operationId, tabId })).toMatchObject({ ok: true });
    const left = await world.adminPage.evaluate(id => (globalThis as any).chrome.tabs.get(id).then(() => true, () => false), tabId);
    expect(left).toBe(false);
  } finally { await release(operationId); await page.close(); }
});
