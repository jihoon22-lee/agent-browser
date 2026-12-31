import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { setTheme } from "./panel-controls";

// The automation tab the way a user goes through it, with a real Bridge behind it.
let world: World, panel: Page, base = "";
const site = { signedIn: true, documents: ["첫 문서"], customers: [] as string[], loginAfter: Infinity, slow: 0 };
const server = createServer((req, res) => {
  const path = req.url ?? "/";
  if (path.startsWith("/customers")) {
    const added = new URL(path, "http://localhost").searchParams.get("name");
    if (added) site.customers.push(added);
    if (site.customers.length >= site.loginAfter) { res.writeHead(302, { location: "/login" }); res.end(); return; }
    setTimeout(() => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<title>거래처</title><h1>거래처</h1><form action="/customers"><label>이름<input name=name></label><button>저장</button></form><p>모두 ${site.customers.length}곳</p>`);
    }, site.slow);
    return;
  }
  if (path.startsWith("/photo")) {
    // As a PNG this window is far larger than what a record keeps of one picture.
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<title>사진</title><body style="margin:0"><canvas id=c width=1600 height=1000></canvas><script>
      const at = c.getContext("2d"), image = at.createImageData(1600, 1000);
      for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : 118 + Math.random() * 20;
      at.putImageData(image, 0, 0);</script>`);
    return;
  }
  if (path.startsWith("/inbox") && !site.signedIn) { res.writeHead(302, { location: "/login" }); res.end(); return; }
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (path.startsWith("/login")) { res.end("<title>로그인</title><form><label>아이디<input name=userid></label><label>비밀번호<input type=password></label><button>로그인</button></form>"); return; }
  res.end(`<title>결재함</title><h1>결재함</h1><button>새 문서</button><label>부서<input></label><table><tr><th>번호<th>제목</tr>${site.documents.map((name, i) => `<tr><td>${i + 1}<td>${name}</tr>`).join("")}</table>`);
});

test.beforeAll(async () => {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  world = await startWorld();
  panel = await world.context.newPage();
  await panel.setViewportSize({ width: 320, height: 800 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText("Bridge 연결됨")).toBeVisible();
  await tab(/^자동화/);
});
test.afterAll(async () => { await world?.stop(); server.close(); });
test.beforeEach(() => { Object.assign(site, { signedIn: true, documents: ["첫 문서"], customers: [], loginAfter: Infinity, slow: 0 }); });
// Every view has to fit the narrowest panel.
test.afterEach(async () => { expect(await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1); });

const tab = (name: string | RegExp) => panel.getByRole("tab", { name }).click();
const press = (name: string | RegExp) => panel.getByRole("button", { name, exact: typeof name === "string" }).click();
const row = (name: string) => panel.getByRole("listitem").filter({ has: panel.getByText(name, { exact: true }) });
/** Opens a menu, picks an entry, and answers its question if it has one. */
async function pick(menu: string, entry: RegExp, sure?: string) {
  await press(menu);
  await panel.locator(".session-menu-popover").getByRole("button", { name: entry }).click();
  if (sure) await press(sure);
}
const save = (id: string, name: string, steps: unknown[], more: Record<string, unknown> = {}) => world.admin("playbook.save", { playbook: { id, name, startUrl: `${base}/inbox`, steps, ...more } });
const visit = { id: "s1", tool: "navigate", url: "", highRisk: false };

test("H01 a run that stops for a login is one card, and goes on from there", async () => {
  await save("inbox", "결재함 확인", [{ ...visit, url: `${base}/inbox` }, { id: "s2", tool: "click", find: "새 문서" }]);
  await expect(row("결재함 확인")).toContainText("최근 실행 없음");
  site.signedIn = false;
  await press("결재함 확인 실행");
  const card = panel.getByRole("region", { name: "확인할 일" });
  await expect(card).toContainText("로그인 화면에서 멈췄습니다");
  await expect(panel.getByText("로그인 화면에서 멈췄습니다")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("tab", { name: /^자동화/ })).toHaveAttribute("data-ops", /[12]/);
  site.signedIn = true;
  const page = await world.opened("/login");
  await page.goto(`${base}/inbox`);
  await panel.bringToFront();
  await press("로그인했어요, 계속");
  await expect(card).toHaveCount(0);
  await expect(panel.getByRole("status").filter({ hasText: "마쳤습니다" })).toBeVisible();
  await expect(row("결재함 확인")).toContainText("성공");
  await page.close();
  await press("알림 닫기");
});

test("H02 a playbook leads to its schedule, its watch and its records, and back", async () => {
  await save("weekly", "주간 보고", [{ ...visit, url: `${base}/board` }], { variables: [{ name: "부서", label: "부서", defaultValue: "", required: true, sensitive: false }] });
  await panel.getByRole("button", { name: /^주간 보고\s*입력값/ }).click();
  await expect(panel.getByRole("heading", { name: "주간 보고" })).toBeFocused();
  await press(/^예약/);
  await expect(panel.getByLabel("할 일")).toHaveValue("weekly");
  await panel.getByLabel("이름", { exact: true }).fill("월요일 보고");
  await panel.getByLabel("언제").selectOption({ label: "매주" });
  await panel.getByLabel("시각").fill("08:30");
  await press("저장");
  await expect(panel.getByRole("alert")).toContainText("‘부서’ 값을 입력하세요.");
  await panel.getByLabel("부서", { exact: true }).fill("개발");
  await press("저장");
  await expect(panel.getByRole("heading", { name: "주간 보고" })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^예약/ })).toContainText("매주 월 08:30");
  const [schedule] = (await world.admin("schedule.list")).schedules;
  expect(schedule).toMatchObject({ name: "월요일 보고", playbookId: "weekly", variables: { 부서: "개발" } });
  await press("플레이북");
  await tab("예약·감시");
  await press("월요일 보고 실행");
  await expect(row("월요일 보고")).toContainText("성공");
  await tab(/^기록/);
  await expect(row("주간 보고").first()).toContainText("예약");
  await tab("예약·감시");
  await pick("월요일 보고 메뉴", /^삭제/, "삭제 확인");
  await expect(row("월요일 보고")).toHaveCount(0);
  expect((await world.admin("schedule.list")).schedules).toEqual([]);
});

test("H03 a watched page tells of news once, and a login page is no news", async () => {
  await tab("예약·감시");
  await pick("새로 만들기", /^페이지 감시/);
  await panel.getByLabel("페이지 주소").fill(`${base}/inbox`);
  await panel.getByLabel("이름", { exact: true }).fill("새 결재");
  await panel.getByLabel("이럴 때").selectOption({ label: "표에 새 행이 생기면" });
  await press("저장");
  const watch = row("새 결재"), check = () => press("새 결재 지금 확인"), said = panel.locator(".hub-messages");
  await check();
  await expect(said).toContainText("지금 화면을 기준으로 저장했습니다", { timeout: 20_000 });
  await check();
  await expect(said).toContainText("변화 없음", { timeout: 20_000 });
  await expect(watch).toContainText(/마지막 확인 오늘 .*변화 없음/);
  site.signedIn = false;
  await check();
  await expect(said).toContainText("로그인이 풀려", { timeout: 20_000 });
  site.signedIn = true; site.documents.push("급한 결재");
  await check();
  await expect(said).toContainText("표에 새 행 1개가 생겼습니다: 2 | 급한 결재", { timeout: 20_000 });
  await expect(watch).toContainText("변화 있음");
  await expect(panel.getByRole("tab", { name: /^기록/ })).toContainText("새 소식");
  await tab(/^기록/);
  await expect(row("새 결재").first()).toContainText(/페이지 변화 감지 · 오늘 .*표에 새 행 1개/);
  await expect(panel.getByRole("tab", { name: /^기록/ })).not.toContainText("새 소식");
  await tab("예약·감시");
  await check();
  await expect(said).toContainText("변화 없음", { timeout: 20_000 });
  // No tab of the watch stays behind.
  expect(world.context.pages().filter(page => page.url().startsWith(base))).toHaveLength(0);
});

test("H04 a note about a site can be written, read, changed and deleted", async () => {
  await tab("사이트");
  await press("새로 만들기");
  await panel.getByLabel("주소").fill(`${base}/board*`);
  await panel.getByLabel("제목").fill("게시판");
  await panel.getByLabel("메모").fill("첨부는 새 창으로 열립니다.");
  await press("저장");
  await expect(row("게시판")).toContainText("첨부는 새 창으로 열립니다.");
  expect((await world.admin("sitenote.match", { url: `${base}/board/3`, maxBytes: 1024 })).context).toContain("첨부는 새 창");
  expect((await world.admin("sitenote.match", { url: `${base}/other`, maxBytes: 1024 })).notes).toHaveLength(0);
  await panel.getByRole("button", { name: /^게시판\s*첨부/ }).click();
  await panel.getByLabel("메모").fill("첨부는 같은 창으로 열립니다.");
  await press("저장");
  await expect(row("게시판")).toContainText("같은 창으로");
  expect((await world.admin("sitenote.list")).notes).toHaveLength(1);
  await pick("게시판 메뉴", /^삭제/, "삭제 확인");
  await expect(row("게시판")).toHaveCount(0);
});

test("H05 a page is checked for errors after a reload", async () => {
  await tab("사이트");
  // The panel is a tab of its own here, so the page to check has to be the one in front.
  const page = await world.context.newPage();
  await page.goto(`${base}/board`);
  await page.bringToFront();
  const reloaded = page.waitForEvent("load");
  await panel.getByRole("button", { name: "화면 점검", exact: true }).evaluate((button: HTMLElement) => button.click());
  await reloaded;
  await panel.bringToFront();
  await expect(panel.getByRole("region", { name: "화면 점검" }).getByRole("status")).toContainText("확인하지 못함", { timeout: 20_000 });
  await page.close();
});

test("H06 every list fits both themes at the narrowest width, and the arrow keys move between them", async () => {
  for (const theme of ["mocha", "latte"] as const) {
    await setTheme(panel, theme);
    await panel.getByRole("tab", { name: "플레이북" }).click();
    for (const name of ["예약·감시", "표로 실행", /^기록/, "사이트", "플레이북"]) {
      await panel.keyboard.press("ArrowRight");
      await expect(panel.getByRole("tab", { name })).toBeFocused();
      await expect(panel.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
      const tops = await panel.getByRole("tablist", { name: "자동화 보기" }).getByRole("tab").evaluateAll(tabs => tabs.map(el => el.getBoundingClientRect().top));
      expect(new Set(tops).size).toBe(1);
      expect(await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});

const pageAt = (query: string) => `chrome-extension://${world.extensionId}/src/canvas/index.html?${query}`;
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const customers = () => save("customer", "거래처 등록", [{ ...visit, url: `${base}/customers` }, { id: "s2", tool: "fill", find: "이름", text: "{{이름}}" }, { id: "s3", tool: "click", find: "저장" }],
  { startUrl: `${base}/customers`, variables: [{ name: "이름", label: "이름", defaultValue: "", required: true, sensitive: false }] });

test("H07 a table saved by Excel runs row by row, waits for a login, goes on, and leaves a record", async () => {
  await customers();
  const page = await world.context.newPage();
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto(pageAt("mode=batch&playbookId=customer"));
  await expect(page.getByLabel("실행할 플레이북")).toHaveValue("customer");
  // "이름,담당\n뷁상사,김\n두리,이\n세모,박" as Korean Excel writes it: not UTF-8, and one syllable outside the older set.
  await page.getByLabel("표 파일").setInputFiles({ name: "12월 거래처.csv", mimeType: "text/csv", buffer: Buffer.from("c0ccb8a72cb4e3b4e70d0a94eebbf3bbe72cb1e80d0ab5ceb8ae2cc0cc0d0abcbcb8f02cb9da0d0a", "hex") });
  await expect(page.getByText("3행 · 2열")).toBeVisible();
  await expect(page.getByRole("cell", { name: "뷁상사" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "이름", exact: true })).toHaveValue("이름");
  await page.getByLabel("확인 없이 제출·저장까지 실행").check();
  await page.getByRole("button", { name: "3행으로 작업 만들기" }).click();
  await expect(page.getByRole("heading", { name: "12월 거래처" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "12월 거래처" })).toBeVisible();
  site.loginAfter = 1;
  await page.getByRole("button", { name: "시작", exact: true }).click();
  const card = page.getByRole("region", { name: "확인할 일" });
  await expect(card).toContainText("로그인 화면에서 멈췄습니다", { timeout: 40_000 });
  await expect(page.getByRole("button", { name: "이어서 실행" })).toHaveCount(0);
  site.loginAfter = Infinity;
  await (await world.opened("/login")).goto(`${base}/customers`);
  await page.bringToFront();
  await page.getByRole("button", { name: "로그인했어요, 계속" }).click();
  await expect(page.getByText("모든 행을 마쳤습니다.")).toBeVisible({ timeout: 60_000 });
  expect(site.customers).toHaveLength(3);
  expect(site.customers[0]).toBe("뷁상사");
  await expect(page.getByRole("cell", { name: /^성공/ })).toHaveCount(3);
  for (const width of [400, 1024]) { await page.setViewportSize({ width, height: 800 }); expect(await fits(page)).toBeLessThanOrEqual(1); }
  const opened = world.context.waitForEvent("page");
  await page.getByRole("button", { name: "기록 보기" }).first().click();
  const record = await opened;
  await expect(record.getByRole("heading", { name: "실행 기록" })).toBeVisible();
  await expect(record.getByRole("heading", { name: "거래처 등록" })).toBeVisible();
  await expect(record.getByRole("listitem").filter({ hasText: "‘이름’에 ‘뷁상사’ 입력하기" })).toBeVisible();
  for (const width of [400, 1024]) { await record.setViewportSize({ width, height: 800 }); expect(await fits(record)).toBeLessThanOrEqual(1); }
  await record.close(); await page.close();
  for (const left of world.context.pages().filter(page => page.url().startsWith(base))) await left.close();
});

test("H08 closing the page of a table job pauses it, and it goes on later", async () => {
  await customers();
  const { batch } = await world.admin("batch.create", { summary: true, name: "느린 표", playbookId: "customer", data: { columns: ["이름"], rows: ["가", "나", "다", "라"].map(이름 => ({ 이름 })) }, columnMap: { 이름: "이름" }, allowUnattendedWrite: true });
  site.slow = 1500;
  const page = await world.context.newPage();
  await page.goto(pageAt(`mode=batch&batchId=${batch.id}`));
  await page.getByRole("button", { name: "시작", exact: true }).click();
  await expect(page.getByRole("cell", { name: /^성공/ })).toHaveCount(1, { timeout: 40_000 });
  await page.close();
  const now = async () => (await world.admin("batch.list", { summary: true })).batches.find((one: any) => one.id === batch.id);
  await expect.poll(async () => (await now()).status).toBe("paused");
  await panel.bringToFront();
  await tab("표로 실행");
  await expect(row("느린 표")).toContainText("멈춤 · 4행 중");
  // The row that was under way ends by itself; no other one starts.
  await expect.poll(async () => (await now()).succeeded, { timeout: 40_000 }).toBe(2);
  site.slow = 0;
  const opened = world.context.waitForEvent("page");
  await panel.getByRole("button", { name: /^느린 표\s*멈춤/ }).click();
  const again = await opened;
  // Pressed once more, the list leads to that tab instead of a second one.
  await panel.bringToFront();
  await panel.getByRole("button", { name: /^느린 표\s*멈춤/ }).click();
  await expect.poll(() => panel.evaluate(async () => (await (globalThis as any).chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url)).toBe(again.url());
  expect(world.context.pages().filter(page => page.url() === again.url())).toHaveLength(1);
  await again.getByRole("button", { name: "이어서 실행" }).click();
  await expect(again.getByText("모든 행을 마쳤습니다.")).toBeVisible({ timeout: 60_000 });
  expect(site.customers).toEqual(["가", "나", "다", "라"]);
  await again.close();
  for (const left of world.context.pages().filter(page => page.url().startsWith(base))) await left.close();
});

test("H09 a run that fails in a tab the user can see keeps the screen it stopped at", async () => {
  await save("photo", "사진 고르기", [{ ...visit, url: `${base}/photo` }, { id: "s2", tool: "click", find: "내려받기" }]);
  const page = await world.open("/basic.html");
  await page.bringToFront();
  const run = await world.admin("playbook.run", { playbookId: "photo", tabId: await world.tabId(page), unattended: false });
  expect(run.status).toBe("needs_self_heal");
  const picture = (await world.admin("audit.get", { id: run.auditId })).run.steps.at(-1).thumbnailDataUrl;
  expect(picture).toMatch(/^data:image\/webp;base64,/);
  const record = await world.context.newPage();
  await record.goto(pageAt(`mode=audit&auditId=${run.auditId}`));
  const image = record.getByRole("img", { name: "멈췄을 때의 화면" });
  await expect(image).toBeVisible();
  expect(await image.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(600);
  await record.close(); await page.close();
});

test("H10 a table job whose page went without a word has stopped too, and goes on later", async () => {
  await customers();
  const { batch } = await world.admin("batch.create", { summary: true, name: "끊긴 표", playbookId: "customer", data: { columns: ["이름"], rows: ["가", "나", "다"].map(이름 => ({ 이름 })) }, columnMap: { 이름: "이름" }, allowUnattendedWrite: true });
  site.slow = 1500;
  const page = await world.context.newPage();
  // As when Chrome is killed: the page does not get to say that the job is to pause.
  await page.addInitScript(() => addEventListener("pagehide", event => event.stopImmediatePropagation(), true));
  await page.goto(pageAt(`mode=batch&batchId=${batch.id}`));
  await page.getByRole("button", { name: "시작", exact: true }).click();
  await expect(page.getByRole("cell", { name: /^성공/ })).toHaveCount(1, { timeout: 40_000 });
  await page.close();
  await panel.bringToFront();
  await tab("표로 실행");
  await expect(row("끊긴 표")).toContainText("실행 중");
  // The row that was under way ends by itself, and then nobody asks for the next one.
  await expect(row("끊긴 표")).toContainText("멈춤 · 3행 중 2행 처리", { timeout: 45_000 });
  site.slow = 0;
  const opened = world.context.waitForEvent("page");
  await panel.getByRole("button", { name: /^끊긴 표\s*멈춤/ }).click();
  const again = await opened;
  await again.getByRole("button", { name: "이어서 실행" }).click();
  await expect(again.getByText("모든 행을 마쳤습니다.")).toBeVisible({ timeout: 60_000 });
  expect(site.customers).toEqual(["가", "나", "다"]);
  await again.close();
  for (const left of world.context.pages().filter(page => page.url().startsWith(base))) await left.close();
});
