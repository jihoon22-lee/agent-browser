import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// What a finished answer leads to. The agent's calls are made for real and their results put into the chat as OpenCode keeps them.
let world: World, api: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>, panel: Page, base = "", find = "조회";
const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x"), team = url.searchParams.get("team") ?? "";
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(url.pathname === "/list"
    ? `<title>${team} 문서 목록</title><h1>문서 목록</h1><table><tr><th>번호<th>제목</tr>${[1, 2, 3].map(n => `<tr><td>${n}<td>${team} 문서 ${n}</tr>`).join("")}</table><button onclick="document.body.append('원본을 열었습니다')">원본 보기</button>`
    : `<title>업무 포털</title><h1>업무 포털</h1><form action="/list"><label>부서 <input name="team"></label><label>연도 <select name="year"><option>2025<option>2026</select></label><button>${find}</button></form>`);
});

test.beforeAll(async () => {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: "links", name: "업무 PC", kind: "external", baseUrl: api.origin, username: api.username, password: api.password, directory: api.directory }, makeDefault: true });
  panel = await world.context.newPage();
  await panel.setViewportSize({ width: 320, height: 800 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
});
test.afterAll(async () => { await world?.stop(); await api?.close(); server.close(); });
test.beforeEach(() => { find = "조회"; });
test.afterEach(async () => { expect(await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1); });

const tab = (name: string | RegExp) => panel.getByRole("tab", { name }).click();
const press = (name: string | RegExp) => panel.getByRole("button", { name, exact: typeof name === "string" }).click();
const hub = () => panel.locator("#view-automation");
const row = (name: string) => panel.getByRole("listitem").filter({ has: panel.getByText(name, { exact: true }) });
const links = () => panel.getByRole("group", { name: "이 작업으로 할 수 있는 일" });
const playbooks = async () => (await world.admin("playbook.list")).playbooks as any[];

async function session(): Promise<string> {
  await tab("세션");
  const before = api.state.sessions.length;
  await press("새 세션");
  await expect.poll(() => api.state.sessions.length).toBe(before + 1);
  await expect(panel.getByRole("heading", { name: "새 합성 v2 세션", exact: true })).toBeVisible();
  return api.state.sessions.at(-1)!.id;
}
let made = 0;
/** Lets the agent work, then ends its answer. Without a `request` it goes on with the one the panel has sent. */
async function answer(id: string, request: string | undefined, calls: Array<[string, Record<string, unknown>]>) {
  // The panel's own request has to be over: until then a tab is only opened for that one.
  await expect.poll(() => panel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest)).toBeFalsy();
  const now = Date.now(), content: unknown[] = [];
  const opened = await world.mcp.call("browser_tabs", { action: "new", url: `${base}/` }), operationId = opened.operationId;
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  const keep = (tool: string, input: unknown, result: unknown) => content.push({ type: "tool", id: `call-${++made}`, name: `browser_${tool}`, time: { created: now, ran: now, completed: now }, state: { status: "completed", input, content: [{ type: "text", text: JSON.stringify(result) }] } });
  keep("browser_tabs", { action: "new", url: `${base}/` }, opened);
  for (const [tool, input] of calls) {
    const result = await world.mcp.call(tool, { operationId, ...input });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    keep(tool, { operationId, ...input }, result);
  }
  keep("browser_tabs", { action: "release", operationId }, await world.mcp.call("browser_tabs", { action: "release", operationId }));
  if (request) api.saveMessage(id, { id: `msg_u${++made}`, type: "user", text: request, time: { created: now } } as any);
  api.saveMessage(id, { id: `msg_z${++made}`, type: "assistant", agent: "build", model: { providerID: "fixture", id: "fixture" }, time: { created: now, completed: now + 1 }, content: [...content, { type: "text", id: `say-${made}`, text: "총무 문서는 3건입니다." }] } as any);
  api.emit("session.inbox.delivered", { sessionID: id }, id);
  await tab("대화");
}
const lookUp: Array<[string, Record<string, unknown>]> = [
  ["browser_fill", { find: "부서", text: "총무" }], ["browser_select", { find: "연도", option: "2026" }],
  ["browser_click", { find: "조회", waitFor: { urlIncludes: "/list" } }], ["browser_extract", { kind: "table" }],
];

test("K01 what an answer did becomes a playbook that does it again", async () => {
  await answer(await session(), "총무 부서의 문서를 찾아 주세요", lookUp);
  await expect(links().getByRole("button")).toHaveText(["플레이북으로 저장", "매일 아침 실행", "바뀌면 알림"]);
  await press("플레이북으로 저장");
  await expect(panel.getByRole("tab", { name: /^자동화/ })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByRole("heading", { name: "새 플레이북" })).toBeFocused();
  await expect(hub().getByLabel("이름", { exact: true })).toHaveValue("총무 부서의 문서를 찾아 주세요");
  await press("저장");
  await expect(hub().getByRole("heading", { name: "총무 부서의 문서를 찾아 주세요" })).toBeVisible();
  const [saved] = await playbooks();
  expect(saved).toMatchObject({ startUrl: `${base}/`, variables: [{ name: "부서", defaultValue: "총무", sensitive: false }] });
  await press("지금 실행");
  await expect(panel.getByRole("status").filter({ hasText: "마쳤습니다" })).toBeVisible({ timeout: 30_000 });
  const run = await world.admin("playbook.run", { playbookId: saved.id, unattended: true, variables: { 부서: "인사" } });
  expect(run.status, JSON.stringify(run)).toBe("ok");
  expect(JSON.stringify(run.extracted)).toContain("인사 문서 3");
});

test("K02 an answer can be asked for every morning, and its page watched", async () => {
  await answer(await session(), "총무 문서 목록을 정리해 주세요", lookUp);
  await press("매일 아침 실행");
  await expect(panel.getByLabel("할 일")).toHaveValue(":prompt");
  await press("저장");
  await expect(row("총무 문서 목록을 정리해 주세요")).toContainText("매일 09:00");
  const [schedule] = (await world.admin("schedule.list")).schedules;
  expect(schedule).toMatchObject({ name: "총무 문서 목록을 정리해 주세요", prompt: `총무 문서 목록을 정리해 주세요\n\n시작할 페이지: ${base}/`, trigger: { type: "cron", expr: "0 9 * * *" } });
  await tab("대화");
  await press("바뀌면 알림");
  await expect(hub().getByLabel("이름", { exact: true })).toHaveValue("총무 문서 목록");
  await press("저장");
  await expect(row("총무 문서 목록")).toBeVisible();
  const [watch] = (await world.admin("watch.list")).watches;
  expect(new URL(watch.url).pathname).toBe("/list");
  expect(watch).toMatchObject({ name: "총무 문서 목록", condition: { kind: "any_change" } });
  await world.admin("schedule.delete", { id: schedule.id });
  await world.admin("watch.delete", { id: watch.id });
});

test("K03 a step that stopped is repaired from the answer, and can be put back", async () => {
  await world.admin("playbook.save", { playbook: { id: "docs", name: "문서 찾기", startUrl: `${base}/`, variables: [], steps: [{ id: "a", tool: "fill", find: "부서", text: "총무" }, { id: "b", tool: "click", find: "조회" }, { id: "c", tool: "extract", kind: "table" }] } });
  find = "문서 검색";
  const id = await session();
  await tab(/^자동화/);
  await tab("플레이북");
  await press("문서 찾기 실행");
  await press("대화에서 고치기");
  await expect(panel.getByText("합성 v2 응답입니다.", { exact: false }).last()).toBeVisible({ timeout: 30_000 });
  await answer(id, undefined, [["browser_fill", { find: "부서", text: "총무" }], ["browser_click", { find: "문서 검색" }], ["browser_extract", { kind: "table" }]]);
  const card = panel.getByRole("complementary", { name: "플레이북 수정안" });
  await expect(card).toContainText("‘문서 찾기’ 2단계를 이렇게 고칠까요?");
  // It comes a moment after the answer, and the user who reads the end of the chat sees all of it.
  await expect(card).toBeInViewport({ ratio: 1 });
  // A wider panel needs fewer lines, which is not the user scrolling up.
  await panel.setViewportSize({ width: 440, height: 800 });
  await panel.waitForTimeout(300);
  await expect(panel.getByRole("button", { name: "최신 메시지로" })).toHaveCount(0);
  await panel.setViewportSize({ width: 320, height: 800 });
  await expect(card).toContainText("‘조회’ 누르기");
  await expect(card).toContainText("‘문서 검색’ 누르기");
  await expect(links()).toHaveCount(0);
  await card.getByRole("button", { name: "이대로 고치기" }).click();
  await expect(panel.getByText("‘문서 찾기’ 2단계를 고쳤습니다.")).toBeVisible();
  const run = await world.admin("playbook.run", { playbookId: "docs", unattended: true });
  expect(run.status, JSON.stringify(run)).toBe("ok");
  await press("되돌리기");
  await expect(card).toBeVisible();
  expect((await world.admin("playbook.get", { id: "docs" })).playbook.steps[1].find).toBe("조회");
});

test("K04 what the user wanted changed is shown by the agent and goes back into the playbook", async () => {
  await world.admin("playbook.save", { playbook: { id: "more", name: "문서 열기", startUrl: `${base}/`, variables: [], steps: [{ id: "a", tool: "fill", find: "부서", text: "총무" }, { id: "b", tool: "click", find: "조회" }] } });
  const id = await session();
  await tab(/^자동화/);
  await tab("플레이북");
  await panel.getByRole("button", { name: /^문서 열기\s*최근 실행/ }).click();
  await press("대화에서 고치기");
  const message = panel.getByRole("textbox", { name: "메시지", exact: true });
  await expect(message).toHaveValue(/^‘문서 열기’ 플레이북\(more\)을 고치려고 합니다\./);
  await message.press("End");
  await message.pressSequentially("원본도 열어 주세요");
  await press("보내기");
  await expect(panel.getByText("합성 v2 응답입니다.", { exact: false }).last()).toBeVisible();
  await answer(id, undefined, [["browser_fill", { find: "부서", text: "총무" }], ["browser_click", { find: "조회" }], ["browser_click", { find: "원본 보기" }]]);
  await press("‘문서 열기’에 반영");
  await expect(hub().getByRole("heading", { name: "플레이북 수정" })).toBeFocused();
  await expect(hub().getByRole("status")).toContainText("답변에서 한 일을 단계에 반영했습니다.");
  expect((await world.admin("playbook.get", { id: "more" })).playbook.steps).toHaveLength(2);
  await press("저장");
  await expect.poll(async () => (await world.admin("playbook.get", { id: "more" })).playbook.steps.map((step: any) => [step.id, step.find])).toEqual([["a", "부서"], ["b", "조회"], ["step-1", "원본 보기"]]);
  await tab("대화");
  await expect(panel.getByRole("button", { name: /에 반영$/ })).toHaveCount(0);
});
