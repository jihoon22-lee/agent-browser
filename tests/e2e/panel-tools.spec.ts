import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeFixture } from "../fixtures/opencode.mjs";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// Tools drawer connection features against the synthetic v1 and v2 fixtures in one browser: MCP status rows.
let world: World, panel: Page;
let v1: Awaited<ReturnType<typeof startOpenCodeFixture>>;
let v2: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const PROFILES = { v1: "tools-v1", v2: "tools-v2" } as const;

async function openPanel(version: keyof typeof PROFILES, width = 440) {
  await world.adminPage.evaluate(id => (globalThis as any).chrome.storage.local.set({ lastProfileId: id }), PROFILES[version]);
  panel = await world.context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(version === "v1" ? /OpenCode 1\.18\.29 연결됨/ : /OpenCode 2\.4\.5 연결됨/)).toBeVisible();
}
async function openTools(section: string) {
  await panel.getByRole("button", { name: "작업 도구", exact: true }).click();
  await panel.locator(".control-panel").getByText(section, { exact: true }).click();
}
const mcpRow = (name: string) => panel.getByRole("list", { name: "MCP 서버 상태" }).getByRole("listitem").filter({ has: panel.locator(".mcp-name", { hasText: name }) });
/** Horizontal fit at a width: the page, and every visible element in `selector` (the drawer clips, so the page alone can hide overflow). */
async function fit(width: number, selector: string) {
  await panel.setViewportSize({ width, height: 820 });
  return panel.evaluate(selector => {
    const limit = document.documentElement.clientWidth;
    const bad: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (!element.getClientRects().length || element.closest("[hidden]")) continue;
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      const name = `${element.tagName.toLowerCase()}.${element.className}(${element.textContent?.trim().slice(0, 24)})`;
      if (rect.right > limit + 0.5 || rect.left < -0.5) bad.push(`outside ${name}`);
      if (style.textOverflow !== "ellipsis" && style.overflowX !== "auto" && element.scrollWidth > element.clientWidth + 1) bad.push(`clipped ${name}`);
    }
    return { overflow: document.documentElement.scrollWidth - limit, bad };
  }, selector);
}
/** Whether the header's profile name, connection line and branch badge show their whole text at a width. */
async function headerWhole(width: number) {
  await panel.setViewportSize({ width, height: 820 });
  return panel.evaluate(() => {
    const whole = (selector: string) => { const element = document.querySelector<HTMLElement>(selector); return !!element && element.scrollWidth <= element.clientWidth + 1; };
    return { profile: whole(".workspace-identity .control-chip > strong"), line: whole(".workspace-meta-row .connection-line"), badge: whole(".workspace-identity .vcs-pill") };
  });
}

test.beforeAll(async () => {
  v1 = await startOpenCodeFixture();
  v2 = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: PROFILES.v1, name: "합성 v1 도구", kind: "external", baseUrl: v1.origin, username: v1.username, password: v1.password, directory: v1.directory }, makeDefault: true });
  await world.admin("profile.save", { profile: { id: PROFILES.v2, name: "합성 v2 도구", kind: "external", baseUrl: v2.origin, username: v2.username, password: v2.password, directory: v2.directory }, makeDefault: false });
});
test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("panel-tools.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("panel-tools", { path: image, contentType: "image/png" });
    await panel.close();
  }
});
test.afterAll(async () => { await world?.stop(); await v1?.close(); await v2?.close(); });

test("T01 v1 MCP rows reconnect a failed server, ask before restarting a connected one and show the tool-change event", async ({}, info) => {
  v1.state.mcp.notes = { status: "failed", error: "MCP error -32000: Connection closed" };
  v1.state.mcp["synthetic-긴-이름의-MCP-서버-레이아웃-확인용-0123456789"] = { status: "needs_auth" };
  await openPanel("v1");
  await openTools("커맨드·스킬·MCP");
  await expect(mcpRow("browser").locator(".mcp-status")).toHaveText("연결됨");
  await expect(mcpRow("notes").locator(".mcp-status")).toHaveText("실패");
  await expect(mcpRow("notes")).toContainText("Connection closed");
  await expect(mcpRow("synthetic-긴-이름").locator(".mcp-status")).toHaveText("인증 필요");
  await expect(panel.locator(".workspace-section pre")).toHaveCount(0);

  await mcpRow("notes").getByRole("button", { name: "notes 다시 연결", exact: true }).click();
  await expect(mcpRow("notes").locator(".mcp-status")).toHaveText("연결됨");
  expect(v1.state.mcpConnects).toEqual(["notes"]);
  expect(v1.state.requests.findLast(request => request.path === "/mcp/notes/connect")?.query.directory).toBe(v1.directory);

  // A connected server is restarted by connect (measured), so the row asks first.
  await mcpRow("browser").getByRole("button", { name: "browser 다시 연결", exact: true }).click();
  const confirm = mcpRow("browser").getByRole("group", { name: "browser 다시 연결 확인" });
  await expect(confirm).toContainText("서버 프로세스를 다시 시작합니다");
  expect(v1.state.mcpConnects).toEqual(["notes"]);
  await confirm.getByRole("button", { name: "다시 시작", exact: true }).click();
  await expect.poll(() => v1.state.mcpConnects).toEqual(["notes", "browser"]);
  await expect(mcpRow("browser").locator(".mcp-status")).toHaveText("연결됨");

  // v1 announces only tool changes; the panel re-reads the status and says when.
  v1.state.mcp.notes = { status: "failed", error: "process exited" };
  v1.emit("mcp.tools.changed", { server: "notes" });
  await expect(mcpRow("notes").locator(".mcp-status")).toHaveText("실패");
  await expect(mcpRow("notes")).toContainText("도구 목록 갱신");
  await expect(mcpRow("browser")).not.toContainText("도구 목록 갱신");

  for (const width of [440, 320]) {
    const check = await fit(width, ".mcp-heading, .mcp-row, .mcp-row *");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px MCP rows`).toEqual([]);
    const shot = info.outputPath(`mcp-v1-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`mcp-v1-${width}`, { path: shot, contentType: "image/png" });
  }
});

test("T02 v2 MCP rows follow mcp.status.changed after a reconnect, and a server that cannot start stays failed", async () => {
  v2.state.mcp.push({ name: "broken", status: { status: "failed", error: "exited" } });
  v2.state.mcpBroken.add("broken");
  await openPanel("v2");
  await openTools("커맨드·스킬·MCP");
  await expect(mcpRow("broken").locator(".mcp-status")).toHaveText("실패");
  await mcpRow("broken").getByRole("button", { name: "broken 다시 연결", exact: true }).click();
  await expect.poll(() => v2.state.mcpConnects).toEqual(["broken"]);
  await expect(mcpRow("broken")).toContainText("Connection closed");
  await expect(mcpRow("broken").locator(".mcp-status")).toHaveText("실패");
  const connect = v2.state.requests.findLast(request => request.path === "/api/experimental/mcp/broken/connect")!;
  expect(connect.method).toBe("POST");
  expect(connect.query["location[directory]"]).toBe(v2.directory);

  // The fixture marks the restarted server pending and then connected, each with mcp.status.changed.
  await mcpRow("browser").getByRole("button", { name: "browser 다시 연결", exact: true }).click();
  await mcpRow("browser").getByRole("button", { name: "다시 시작", exact: true }).click();
  await expect.poll(() => v2.state.mcpConnects).toEqual(["broken", "browser"]);
  await expect.poll(() => v2.state.mcp.find(server => server.name === "browser")!.status.status).toBe("connected");
  await expect(mcpRow("browser").locator(".mcp-status")).toHaveText("연결됨");
  // A server that dies later is shown failed by the status event alone.
  v2.state.mcp.find(server => server.name === "browser")!.status = { status: "failed", error: "process exited" };
  v2.emit("mcp.status.changed", { server: "browser" });
  await expect(mcpRow("browser").locator(".mcp-status")).toHaveText("실패");
  await expect(mcpRow("browser")).toContainText("process exited");
});

test("T03 v1 branch badge reads GET /vcs on connect, on a session switch and when the panel regains focus", async () => {
  const badge = () => panel.locator(".workspace-identity .vcs-pill");
  v1.state.vcs = { branch: "main", default_branch: "main" };
  const first = v1.session({ title: "브랜치 확인 첫 세션" }), second = v1.session({ title: "브랜치 확인 둘째 세션" });
  await openPanel("v1");
  await expect(badge()).toHaveText("main");
  expect(v1.state.requests.findLast(request => request.path === "/vcs")?.query.directory).toBe(v1.directory);
  // At 320px the profile chip and a short branch share the first line and the connection status keeps the second whole.
  expect(await headerWhole(320)).toEqual({ profile: true, line: true, badge: true });
  await panel.setViewportSize({ width: 440, height: 900 });

  // v1 sends no branch event, so a session switch reads the branch again.
  v1.state.vcs = { branch: "feature/synthetic-switch", default_branch: "main" };
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await panel.locator(".session-open").filter({ hasText: second.title }).click();
  await expect(badge()).toHaveText("feature/synthetic-switch");
  await expect(badge()).toHaveAttribute("title", "Git 브랜치: feature/synthetic-switch (기본 브랜치: main)");

  // So does the panel coming back into focus.
  v1.state.vcs = { branch: "feature/synthetic-focus", default_branch: "main" };
  await panel.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(badge()).toHaveText("feature/synthetic-focus");

  // Outside a repository v1 answers {}: no badge.
  v1.state.vcs = {} as typeof v1.state.vcs;
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await panel.locator(".session-open").filter({ hasText: first.title }).click();
  await expect(badge()).toHaveCount(0);
  v1.state.vcs = { branch: "main", default_branch: "main" };
});

test("T04 v2 branch badge reads an empty first GET /api/vcs again, follows vcs.branch.updated and fits 320px", async ({}, info) => {
  const badge = () => panel.locator(".workspace-identity .vcs-pill");
  const reads = (from: number) => v2.state.requests.slice(from).filter(request => request.path === "/api/vcs").length;
  const from = v2.state.requests.length;
  // Real 2.4.5/2.5.1 answer the first read after boot without a branch (measured); the panel reads once more ~3 s later.
  v2.state.vcsEmptyReads = 1;
  await openPanel("v2");
  await expect.poll(() => reads(from)).toBeGreaterThanOrEqual(1);
  await expect(badge()).toHaveText("feat/v2-preview · 1", { timeout: 8_000 });
  expect(reads(from)).toBe(2);
  expect(v2.state.vcsEmptyReads).toBe(0);
  await expect(badge()).toHaveAttribute("title", "Git 브랜치: feat/v2-preview (기본 브랜치: main) · 변경 1개");

  const branch = "feature/synthetic-긴-브랜치-이름-레이아웃-확인용-0123456789";
  v2.state.vcs.branch = branch;
  v2.emit("vcs.branch.updated", { branch });
  await expect(badge()).toHaveText(`${branch} · 1`);
  for (const width of [440, 320]) {
    // A long branch name gives way first: the profile name and connection status stay whole, the badge ends in an ellipsis.
    expect(await headerWhole(width), `${width}px header`).toEqual({ profile: true, line: true, badge: false });
    const check = await fit(width, ".workspace-identity, .workspace-identity *");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px header row`).toEqual([]);
    const shot = info.outputPath(`vcs-v2-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`vcs-v2-${width}`, { path: shot, contentType: "image/png" });
  }
  v2.state.vcs.branch = "feat/v2-preview";
});

test("T05 closing the real side panel keeps a running reply's browser reservation and ends a finished one at once", async () => {
  const worker = world.context.serviceWorkers().find(candidate => new URL(candidate.url()).host === world.extensionId)!;
  const events = await worker.evaluate(() => {
    const sidePanel = (globalThis as any).chrome.sidePanel;
    return { supported: typeof sidePanel.onClosed?.addListener === "function", opened: !!sidePanel.onOpened?.hasListeners(), closed: !!sidePanel.onClosed?.hasListeners() };
  });
  test.skip(!events.supported, `Chromium ${world.runtime.browserVersion} has no sidePanel.onClosed (Chrome 142+); the periodic cleanup covers it`);
  expect(events).toEqual({ supported: true, opened: true, closed: true });

  // The Bridge knows the v1 runtime once a panel has connected to it.
  await openPanel("v1");
  await panel.close();
  const session = v1.session({ title: "패널 닫힘 정리 합성 세션" });
  const page = await world.open("board.html");
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const lease = { requestId: `panel-close-${run}`, messageId: `msg_panel_close_${run}`, sessionId: session.id, profileId: PROFILES.v1, directory: v1.directory };
  // Stored as one lease, or a list when several conversations hold one.
  const held = () => world.adminPage.evaluate(async id => [(await (globalThis as any).chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest ?? []].flat().some((saved: any) => saved?.requestId === id), lease.requestId);
  // page.evaluate counts as a user gesture, which sidePanel.open() needs (measured on Chromium 151+).
  const sidePanel = (action: "open" | "close") => world.adminPage.evaluate(async action => { const chrome = (globalThis as any).chrome; const { id } = await chrome.windows.getCurrent(); await chrome.sidePanel[action]({ windowId: id }); }, action);
  const panels = () => world.adminPage.evaluate(async () => (await (globalThis as any).chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length);
  const reads = (from: number) => v1.state.requests.slice(from).filter(request => request.path === `/session/${session.id}/message`).length;
  v1.state.statuses[session.id] = { type: "busy" };
  const prepared = await world.adminPage.evaluate(message => (globalThis as any).chrome.runtime.sendMessage(message), { kind: "request-prepare", lease, target: { tabId: await world.tabId(page), windowId: 1 } });
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true);
  expect(await held()).toBe(true);

  // A reply still running keeps its reservation through open and close; nothing is aborted.
  await sidePanel("open");
  await expect.poll(panels).toBe(1);
  let from = v1.state.requests.length;
  await sidePanel("close");
  await expect.poll(panels).toBe(0);
  await expect.poll(() => reads(from)).toBeGreaterThanOrEqual(1);
  // Give that pass time to decide (it reads the status after the messages) before checking that it kept the lease.
  await world.adminPage.waitForTimeout(500);
  expect(await held()).toBe(true);
  expect(v1.state.requests.some(request => request.path.endsWith("/abort"))).toBe(false);

  // Finished while the panel was open: closing it lets the reservation go right away, not at the next poll.
  await sidePanel("open");
  await expect.poll(panels).toBe(1);
  v1.saveMessage({ info: { id: `msg_panel_close_reply_${run}`, role: "assistant", parentID: lease.messageId, sessionID: session.id, time: { created: Date.now(), completed: Date.now() }, finish: "stop" }, parts: [] } as never);
  v1.state.statuses[session.id] = { type: "idle" };
  from = v1.state.requests.length;
  const closedAt = Date.now();
  await sidePanel("close");
  await expect.poll(held, { timeout: 5_000 }).toBe(false);
  expect(Date.now() - closedAt).toBeLessThan(5_000);
  expect(reads(from)).toBeGreaterThanOrEqual(1);
  expect(v1.state.requests.some(request => request.path.endsWith("/abort"))).toBe(false);
  await page.close();
});

test("T06 v2 automations are made for a session and listed, paused, resumed, run and deleted; v1 has no automation section", async ({}, info) => {
  await openPanel("v1");
  await panel.getByRole("button", { name: "작업 도구", exact: true }).click();
  await expect(panel.getByText("커맨드·스킬·MCP", { exact: true })).toBeVisible();
  await expect(panel.locator(".automation-section")).toHaveCount(0);
  await panel.close();

  const target = v2.session({ title: "자동화 대상 합성 세션" });
  const automationRequests = () => v2.state.requests.filter(request => request.path.startsWith("/api/experimental/automation"));
  const posts = () => automationRequests().filter(request => request.method === "POST" && request.path === "/api/experimental/automation");
  await openPanel("v2");
  await openTools("자동화");
  const section = panel.locator(".automation-section");
  await expect(section).toContainText("OpenCode 서버가 켜져 있는 동안만 실행");
  await expect(section).toContainText("만든 자동화가 없습니다.");
  expect(automationRequests().at(-1)).toMatchObject({ method: "GET", query: { directory: v2.directory } });

  const create = async (name: string, prompt: string) => {
    const before = posts().length;
    await section.getByLabel("자동화 이름").fill(name);
    await section.getByLabel("지시를 받을 세션").selectOption(target.id);
    await section.getByLabel("보낼 지시").fill(prompt);
    await section.getByRole("button", { name: "자동화 만들기", exact: true }).click();
    await expect(section.getByRole("status")).toHaveText(`자동화를 만들었습니다: ${name}`);
    expect(posts()).toHaveLength(before + 1);
    return posts().at(-1)!;
  };
  await section.getByLabel("반복 간격").fill("30");
  await section.getByLabel("반복 단위").selectOption("minute");
  expect((await create("합성 점검", "합성 페이지의 상태를 점검해 줘")).body).toEqual({ name: "합성 점검", sessionID: target.id, trigger: { type: "every", every: "30 minutes" }, action: { type: "prompt", prompt: "합성 페이지의 상태를 점검해 줘" } });
  await section.getByLabel("실행 방식").selectOption("cron");
  await section.getByLabel("cron 식").fill("0 9 * * 1-5");
  await section.getByLabel("시간대").fill("Asia/Seoul");
  expect((await create("합성 평일 아침", "평일 아침 합성 요약")).body.trigger).toEqual({ type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Seoul" });
  await section.getByLabel("실행 방식").selectOption("at");
  await section.getByLabel("실행 시각").fill("2026-12-31T09:30");
  expect((await create("합성 한 번 알림", "한 번만 보내는 합성 지시")).body.trigger).toEqual({ type: "at", at: "2026-12-31T09:30", tz: "Asia/Seoul" });
  expect(automationRequests().every(request => !Object.keys(request.query).some(key => key.startsWith("location")))).toBe(true);

  // Under a minute never reaches the server.
  await section.getByLabel("실행 방식").selectOption("every");
  await section.getByLabel("자동화 이름").fill("너무 잦은 합성 자동화");
  await section.getByLabel("반복 간격").fill("0");
  await section.getByLabel("보낼 지시").fill("합성");
  const before = posts().length;
  await section.getByRole("button", { name: "자동화 만들기", exact: true }).click();
  await expect(section.getByRole("alert")).toContainText("가장 짧은 간격은 1분");
  expect(posts()).toHaveLength(before);

  const row = section.locator(".automation-row").filter({ has: panel.locator(".automation-name", { hasText: "합성 점검" }) });
  await expect(row).toContainText("활성");
  await expect(row).toContainText("30분마다");
  await expect(row).toContainText("대상: 자동화 대상 합성 세션");
  await expect(row).toContainText("아직 실행하지 않음");
  await expect(row).not.toContainText("다음 실행: 없음");
  await expect(section.locator(".automation-row").filter({ hasText: "합성 평일 아침" })).toContainText("cron 0 9 * * 1-5 · Asia/Seoul");
  await expect(section.locator(".automation-row").filter({ hasText: "합성 한 번 알림" })).toContainText("한 번 · 2026-12-31 09:30 · Asia/Seoul");

  await row.getByRole("button", { name: "합성 점검 일시 정지", exact: true }).click();
  await expect(row.locator(".automation-status")).toHaveText("일시 정지됨");
  await expect(row).toContainText("다음 실행: 없음");
  await row.getByRole("button", { name: "합성 점검 재개", exact: true }).click();
  await expect(row.locator(".automation-status")).toHaveText("활성");
  await row.getByRole("button", { name: "합성 점검 지금 실행", exact: true }).click();
  await expect(row).toContainText("마지막 결과: 실행됨");
  await expect(row.locator(".automation-output")).toHaveText("합성 자동화 실행 결과: 예약된 지시를 대상 세션에 보냈습니다.");
  const id = v2.state.automations.find(item => item.name === "합성 점검")!.id;
  expect(v2.state.automationRuns).toEqual([id]);
  expect(automationRequests().filter(request => request.method === "POST" && request.path.startsWith(`/api/experimental/automation/${id}/`)).map(request => request.path.split("/").at(-1))).toEqual(["pause", "resume", "run"]);

  // No automation event exists: a change made elsewhere shows after 새로 고침.
  v2.state.automations.find(item => item.name === "합성 평일 아침")!.status = "paused";
  await section.getByRole("button", { name: "새로 고침", exact: true }).click();
  await expect(section.locator(".automation-row").filter({ hasText: "합성 평일 아침" }).locator(".automation-status")).toHaveText("일시 정지됨");

  // The widest form shows with a one-time run: the date-time control and the time zone.
  await section.getByLabel("실행 방식").selectOption("at");
  for (const width of [440, 320]) {
    const check = await fit(width, ".automation-section, .automation-section :is(summary, p, h4, label, li, div, span, strong, button, input, select, textarea)");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px automation section`).toEqual([]);
    await section.locator(".automation-list").scrollIntoViewIfNeeded();
    const shot = info.outputPath(`automation-v2-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`automation-v2-${width}`, { path: shot, contentType: "image/png" });
  }

  await row.getByRole("button", { name: "합성 점검 삭제", exact: true }).click();
  expect(v2.state.automations.some(item => item.id === id)).toBe(true);
  await row.getByRole("button", { name: "삭제 확인", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(v2.state.automations.some(item => item.id === id)).toBe(false);
  expect(v2.state.modelsCalled).toBe(0);
});

test("T07 a manual resume reviews the chosen document, keeps drafts and sends only the remaining work", async ({},info) => {
  const page = await world.open("quality.html?resume");
  const tabId = await world.tabId(page);
  const {id} = v2.session({title:"중단된 작업 합성 세션"});
  const now = Date.now();
  const failure = {ok:false,executed:"unknown",error:{code:"EXECUTION_UNKNOWN",message:"합성 중단"}};
  const result = {tool:"browser_batch",operationId:"old-op",...failure,verified:{completed:2,total:3},data:{steps:[
    {step:1,tool:"browser_fill",ok:true,executed:"yes",verified:{matches:true}},
    {step:2,tool:"browser_click",...failure},
  ]}};
  v2.saveMessage(id,{id:"msg_recover_u",type:"user",text:"처음 지시",time:{created:now}});
  v2.saveMessage(id,{id:"msg_recover_a",type:"assistant",agent:"build",model:{providerID:"fixture",id:"fixture"},
    time:{created:now+1,completed:now+100},finish:"stop",content:[{
      type:"tool",id:"tool_recover",name:"browser_browser_batch",time:{created:now+2,ran:now+4,completed:now+98},
      state:{status:"completed",input:{steps:[{tool:"fill",ref:"old-ref"},{tool:"click"},{tool:"press"}]},content:[{type:"text",text:JSON.stringify(result)}]},
    },{
      type:"tool",id:"tool_recover_check",name:"browser_browser_wait",time:{created:now+99},
      state:{status:"completed",input:{text:"확인"},content:[{type:"text",text:JSON.stringify({
        tool:"browser_wait",operationId:"old-op",ok:false,error:{code:"TIMEOUT",message:"합성 확인 실패"},
      })}]},
    }]});
  const prompts = () => v2.state.requests.filter(r=>r.path==="/api/session/"+id+"/prompt");
  try {
    await openPanel("v2",320);
    await panel.getByRole("tab",{name:"세션",exact:true}).click();
    await panel.getByRole("button",{name:/중단된 작업 합성 세션/}).first().click();
    const card = panel.getByLabel("중단된 작업 확인");
    await expect(card).toContainText("2단계 · 클릭 · 실행 불확실");
    const draft = panel.getByRole("textbox",{name:"메시지",exact:true});
    await draft.fill("기존 초안");
    await panel.getByLabel("작업 대상",{exact:true}).selectOption(String(tabId));
    const read = card.getByRole("button",{name:"현재 화면 확인"});
    const resume = card.getByRole("button",{name:"새 요청으로 이어가기"});
    await read.click();
    await expect(card).toContainText("탭 "+tabId);
    await expect(resume).toBeDisabled();
    await card.getByLabel("이어갈 작업").fill("남은 수량만 읽어줘");
    await page.reload();
    await resume.click();
    await expect(panel.getByText(/확인한 탭 또는 화면이 바뀌었습니다/).first()).toBeVisible();
    expect(prompts()).toHaveLength(0);
    await read.click();
    await expect(resume).toBeEnabled();
    await resume.scrollIntoViewIfNeeded();
    expect(await fit(320,".resume-card, .resume-card :is(button, label, textarea, p, strong, div)")).toEqual({overflow:0,bad:[]});
    await resume.scrollIntoViewIfNeeded();
    await panel.screenshot({path:info.outputPath("review-320.png")});
    await resume.click();
    await expect.poll(()=>prompts().length).toBe(1);
    expect(prompts()[0]!.body.text).toContain("남은 수량만 읽어줘");
    expect(prompts()[0]!.body.text).toContain("2단계 · 클릭");
    expect(prompts()[0]!.body.text).not.toMatch(/old-op|old-ref|처음 지시|기존 초안/);
    await expect(draft).toHaveValue("기존 초안");
    await expect(card).toHaveCount(0);
    await openTools("브라우저 작업 성과");
    await expect(panel.locator(".browser-activity")).toContainText("94ms");
    expect(await fit(320,".browser-activity, .browser-activity :is(summary, p, dt, dd, div, li)")).toEqual({overflow:0,bad:[]});
  } finally { await page.close(); }
});

test("T08 the side panel and options share the opt-in high-risk click setting", async () => {
  await world.adminPage.evaluate(() => (globalThis as any).chrome.storage.local.remove("confirmHighRisk"));
  await openPanel("v2", 320);
  await openTools("고위험 액션 사전 확인");
  const toggle = panel.getByRole("checkbox", {name:"제출·삭제 클릭 전 확인 요청"});
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect.poll(() => world.adminPage.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("confirmHighRisk")).confirmHighRisk)).toBe(true);
  const options = await world.context.newPage();
  try {
    await options.goto(`chrome-extension://${world.extensionId}/${world.manifest.options_page}`);
    const mirror = options.getByRole("checkbox", {name:"제출·삭제 클릭 전 확인 요청"});
    await expect(mirror).toBeChecked();
    await mirror.uncheck();
  } finally { await options.close(); }
  await expect(toggle).not.toBeChecked();
  expect(await fit(320,".risk-confirmation, .risk-confirmation label")).toEqual({overflow:0,bad:[]});
});

test("T09 table downloads keep both tab IDs and headers while local diagnostics omit the data", async () => {
  const first = await world.open("journey-detail.html?id=A");
  const operationId = await world.attach(first);
  const firstId = await world.tabId(first);
  const one = await world.ok("browser_extract", {operationId,kind:"table"});
  await world.ok("browser_tabs", {operationId,action:"new",url:world.fixture.base + "/journey-detail.html?id=B"});
  await world.ok("browser_wait", {operationId,text:"합성 상품 B"});
  const two = await world.ok("browser_batch", {operationId,steps:[{tool:"extract",kind:"table"}]});
  const secondId = two.data.steps[0].data.tabId;
  expect(secondId).toBeGreaterThan(0);
  expect(secondId).not.toBe(firstId);
  await world.ok("browser_tabs",{operationId,action:"release"});
  const {id} = v2.session({title:"내보내기 합성 세션"});
  const now = Date.now();
  v2.saveMessage(id,{id:"msg_export",type:"assistant",agent:"build",model:{providerID:"fixture",id:"fixture"},
    time:{created:now,completed:now+100},finish:"stop",content:[one,two].map((result,index)=>({
      type:"tool",id:"tool_export_"+index,name:index===0?"browser_browser_extract":"browser_browser_batch",
      time:{created:now,ran:now+5,completed:now+95},
      state:{status:"completed",input:{},content:[{type:"text",text:JSON.stringify(result)}]}
    }))});
  try {
    await openPanel("v2",320);
    await panel.getByRole("tab",{name:"세션",exact:true}).click();
    await panel.getByRole("button",{name:/내보내기 합성 세션/}).first().click();
    await openTools("브라우저 작업 성과");
    const read = async (name:string) => {
      const pending = panel.waitForEvent("download");
      await panel.getByRole("button",{name,exact:true}).click();
      const file = await pending;
      const {readFile} = await import("node:fs/promises");
      return readFile(await file.path(),"utf8");
    };
    const csv = await read("CSV 일괄 내보내기");
    expect(csv).toContain("항목,값\r\n상품,A");
    expect(csv).toContain("상품,B");
    expect(csv).toContain("Tab "+firstId);
    expect(csv).toContain("Tab "+secondId);
    const markdown = await read("Markdown 일괄 내보내기");
    expect(markdown).toContain("| 항목 | 값 |");
    expect(markdown).toContain("탭 "+secondId);
    const json = await read("진단 JSON 내보내기");
    const summary = JSON.parse(json);
    expect(summary.summary.calls).toBe(2);
    expect(json).not.toContain(operationId);
    expect(json).not.toContain(id);
    expect(json).not.toContain("18000");
    expect(await read("진단 MD 내보내기")).not.toContain("12000");
    expect(await fit(320,".browser-activity, .browser-activity button")).toEqual({overflow:0,bad:[]});
  } finally { await first.close(); }
});
