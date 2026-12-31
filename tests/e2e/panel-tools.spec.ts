import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { openTools } from "./panel-controls";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// Tools drawer connection features against the synthetic v2 fixture: MCP status rows, VCS badge, automations, resume & exports.
let world: World, panel: Page;
let v2: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const PROFILE = "tools-v2";

async function openPanel(_version = "v2", width = 440) {
  await world.adminPage.evaluate(id => (globalThis as any).chrome.storage.local.set({ lastProfileId: id }), PROFILE);
  panel = await world.context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
}
async function openSection(section: string) {
  await openTools(panel);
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
      if (!element.getClientRects().length || element.closest("[hidden], .sr-only")) continue;
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      const name = `${element.tagName.toLowerCase()}.${element.className}(${element.textContent?.trim().slice(0, 24)})`;
      if (rect.right > limit + 0.5 || rect.left < -0.5) bad.push(`outside ${name}`);
      if (style.textOverflow !== "ellipsis" && style.overflowX !== "auto" && element.scrollWidth > element.clientWidth + 1) bad.push(`clipped ${name}`);
    }
    return { overflow: document.documentElement.scrollWidth - limit, bad };
  }, selector);
}
/** Whether the header's profile name and connection line show their whole text at a width. */
async function headerWhole(width: number) {
  await panel.setViewportSize({ width, height: 820 });
  return panel.evaluate(() => {
    const whole = (selector: string) => { const element = document.querySelector<HTMLElement>(selector); return !!element && element.scrollWidth <= element.clientWidth + 1; };
    return { profile: whole(".workspace-identity .control-chip > strong"), line: whole(".workspace-identity .connection-line") };
  });
}

test.beforeAll(async () => {
  v2 = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: PROFILE, name: "합성 v2 도구", kind: "external", baseUrl: v2.origin, username: v2.username, password: v2.password, directory: v2.directory }, makeDefault: true });
});
test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("panel-tools.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("panel-tools", { path: image, contentType: "image/png" });
    await panel.close();
  }
});
test.afterAll(async () => { await world?.stop(); await v2?.close(); });

test("T02 v2 MCP rows follow mcp.status.changed after a reconnect, fit 320px/440px, and a server that cannot start stays failed", async ({}, info) => {
  v2.state.mcp.push(
    { name: "broken", status: { status: "failed", error: "exited" } },
    { name: "synthetic-긴-이름의-MCP-서버-레이아웃-확인용-0123456789", status: { status: "needs_auth" } },
  );
  v2.state.mcpBroken.add("broken");
  await openPanel("v2");
  await openSection("커맨드·스킬·MCP");
  await expect(mcpRow("broken").locator(".mcp-status")).toHaveText("실패");
  await expect(mcpRow("synthetic-긴-이름").locator(".mcp-status")).toHaveText("인증 필요");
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
  for (const width of [440, 320]) {
    const check = await fit(width, ".mcp-heading, .mcp-row, .mcp-row *");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px MCP rows`).toEqual([]);
    const shot = info.outputPath(`mcp-v2-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`mcp-v2-${width}`, { path: shot, contentType: "image/png" });
  }
});

test("T04 the environment drawer's branch reads an empty first GET /api/vcs again, follows vcs.branch.updated and fits 320px", async ({}, info) => {
  const badge = () => panel.locator(".env-branch .vcs-pill");
  const reads = (from: number) => v2.state.requests.slice(from).filter(request => request.path === "/api/vcs").length;
  const from = v2.state.requests.length;
  // Real 2.4.5/2.5.1 answer the first read after boot without a branch (measured); the panel reads once more ~3 s later.
  v2.state.vcsEmptyReads = 1;
  await openPanel("v2");
  await expect.poll(() => reads(from)).toBeGreaterThanOrEqual(1);
  await panel.getByRole("button", { name: "실행 설정", exact: true }).click();
  await expect(badge()).toHaveText("feat/v2-preview · 1", { timeout: 8_000 });
  expect(reads(from)).toBe(2);
  expect(v2.state.vcsEmptyReads).toBe(0);
  await expect(badge()).toHaveAttribute("title", "Git 브랜치: feat/v2-preview (기본 브랜치: main) · 변경 1개");

  const branch = "feature/synthetic-긴-브랜치-이름-레이아웃-확인용-0123456789";
  v2.state.vcs.branch = branch;
  v2.emit("vcs.branch.updated", { branch });
  await expect(badge()).toHaveText(`${branch} · 1`);
  for (const width of [440, 320]) {
    // The branch has its own line in the drawer, so a long one takes nothing from the header.
    expect(await headerWhole(width), `${width}px header`).toEqual({ profile: true, line: true });
    const check = await fit(width, ".workspace-identity, .workspace-identity *, .workspace-bar, .env-branch, .env-branch *");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px header and branch`).toEqual([]);
    const shot = info.outputPath(`vcs-v2-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`vcs-v2-${width}`, { path: shot, contentType: "image/png" });
  }
  v2.state.vcs.branch = "feat/v2-preview";
});

test("T05 closing the real side panel keeps a running reply's browser reservation and ends a finished one at once", async () => {
  const worker = world.context.serviceWorkers().find(candidate => new URL(candidate.url()).host === world.extensionId)!;
  const events = await worker.evaluate(() => {
    const scope = globalThis as any, sidePanel = scope.chrome.sidePanel;
    const found = { supported: typeof sidePanel.onClosed?.addListener === "function", opened: !!sidePanel.onOpened?.hasListeners(), closed: !!sidePanel.onClosed?.hasListeners() };
    scope.panelsShown = 0;
    sidePanel.onOpened?.addListener(() => { scope.panelsShown++; });
    return found;
  });
  test.skip(!events.supported, `Chromium ${world.runtime.browserVersion} has no sidePanel.onClosed (Chrome 142+); the periodic cleanup covers it`);
  expect(events).toEqual({ supported: true, opened: true, closed: true });

  // The Bridge knows the v2 runtime once a panel has connected to it.
  await openPanel("v2");
  await panel.close();
  const session = v2.session({ title: "패널 닫힘 정리 합성 세션" });
  const page = await world.open("board.html");
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const lease = { requestId: `panel-close-${run}`, messageId: `msg_panel_close_${run}`, sessionId: session.id, profileId: PROFILE, directory: v2.directory };
  // Stored as one lease, or a list when several conversations hold one.
  const held = () => world.adminPage.evaluate(async id => [(await (globalThis as any).chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest ?? []].flat().some((saved: any) => saved?.requestId === id), lease.requestId);
  // page.evaluate counts as a user gesture, which sidePanel.open() needs (measured on Chromium 151+).
  const sidePanel = (action: "open" | "close") => world.adminPage.evaluate(async action => { const chrome = (globalThis as any).chrome; const { id } = await chrome.windows.getCurrent(); await chrome.sidePanel[action]({ windowId: id }); }, action);
  // The panel's page exists about 25 ms before Chrome says the panel is open. On CI's Windows a close in between seems to
  // leave neither event (probably for want of a closing animation), and only the poll would look.
  const shown = () => worker.evaluate(() => (globalThis as any).panelsShown as number);
  const openPanelShown = async () => { const before = await shown(); await sidePanel("open"); await expect.poll(shown).toBe(before + 1); };
  const panels = () => world.adminPage.evaluate(async () => (await (globalThis as any).chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length);
  const reads = (from: number) => v2.state.requests.slice(from).filter(request => request.path === `/api/session/${session.id}/message`).length;
  v2.state.active.add(session.id);
  const prepared = await world.adminPage.evaluate(message => (globalThis as any).chrome.runtime.sendMessage(message), { kind: "request-prepare", lease, target: { tabId: await world.tabId(page), windowId: 1 } });
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true);
  expect(await held()).toBe(true);

  // A reply still running keeps its reservation through open and close; nothing is interrupted.
  await openPanelShown();
  expect(await panels()).toBe(1);
  let from = v2.state.requests.length;
  await sidePanel("close");
  await expect.poll(panels).toBe(0);
  await expect.poll(() => reads(from)).toBeGreaterThanOrEqual(1);
  // Give that pass time to decide (it reads the status after the messages) before checking that it kept the lease.
  await world.adminPage.waitForTimeout(500);
  expect(await held()).toBe(true);
  expect(v2.state.requests.some(request => request.path.endsWith("/interrupt"))).toBe(false);

  // Finished while the panel was open: closing it lets the reservation go right away, not at the next poll.
  await openPanelShown();
  expect(await panels()).toBe(1);
  v2.saveMessage(session.id, { id: lease.messageId, type: "user", text: "요청", time: { created: Date.now() } });
  v2.saveMessage(session.id, { id: `msg_panel_close_reply_${run}`, type: "assistant", agent: "build", model: { providerID: "fixture", id: "fixture" }, time: { created: Date.now(), completed: Date.now() }, finish: "stop", content: [{ type: "text", text: "완료" }] });
  v2.state.active.delete(session.id);
  from = v2.state.requests.length;
  const closedAt = Date.now();
  await sidePanel("close");
  await expect.poll(held, { timeout: 5_000 }).toBe(false);
  expect(Date.now() - closedAt).toBeLessThan(5_000);
  expect(reads(from)).toBeGreaterThanOrEqual(1);
  expect(v2.state.requests.some(request => request.path.endsWith("/interrupt"))).toBe(false);
  await page.close();
});

test("T06 v2 automations are made for a session and listed, paused, resumed, run and deleted", async ({}, info) => {
  const target = v2.session({ title: "자동화 대상 합성 세션" });
  const automationRequests = () => v2.state.requests.filter(request => request.path.startsWith("/api/experimental/automation"));
  const posts = () => automationRequests().filter(request => request.method === "POST" && request.path === "/api/experimental/automation");
  await openPanel("v2");
  await openSection("OpenCode 서버 예약");
  const section = panel.locator(".automation-section");
  await expect(section).toContainText("OpenCode 서버가 켜져 있는 동안만 실행");
  await expect(section).toContainText("만든 자동화가 없습니다.");
  expect(automationRequests().at(-1)).toMatchObject({ method: "GET", query: { directory: v2.directory } });

  const create = async (name: string, prompt: string) => {
    const before = posts().length;
    if (!await section.getByLabel("자동화 이름").count()) await section.getByRole("button", { name: "새로 만들기", exact: true }).click();
    await section.getByLabel("자동화 이름").fill(name);
    await section.getByLabel("지시를 받을 세션").selectOption(target.id);
    await section.getByLabel("보낼 지시").fill(prompt);
    await section.getByRole("button", { name: "자동화 만들기", exact: true }).click();
    await expect(section.getByRole("status")).toHaveText(`자동화를 만들었습니다: ${name}`);
    expect(posts()).toHaveLength(before + 1);
    return posts().at(-1)!;
  };
  // The list comes first; the form opens only for a new one and closes when it is made.
  await expect(section.locator("form")).toHaveCount(0);
  await section.getByRole("button", { name: "새로 만들기", exact: true }).click();
  await section.getByLabel("반복 간격").fill("30");
  await section.getByLabel("반복 단위").selectOption("minute");
  expect((await create("합성 점검", "합성 페이지의 상태를 점검해 줘")).body).toEqual({ name: "합성 점검", sessionID: target.id, trigger: { type: "every", every: "30 minutes" }, action: { type: "prompt", prompt: "합성 페이지의 상태를 점검해 줘" } });
  await expect(section.locator("form")).toHaveCount(0);
  await section.getByRole("button", { name: "새로 만들기", exact: true }).click();
  await section.getByLabel("실행 방식").selectOption("cron");
  await section.getByLabel("cron 식").fill("0 9 * * 1-5");
  await section.getByLabel("시간대").fill("Asia/Seoul");
  expect((await create("합성 평일 아침", "평일 아침 합성 요약")).body.trigger).toEqual({ type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Seoul" });
  await section.getByRole("button", { name: "새로 만들기", exact: true }).click();
  await section.getByLabel("실행 방식").selectOption("at");
  await section.getByLabel("실행 시각").fill("2026-12-31T09:30");
  expect((await create("합성 한 번 알림", "한 번만 보내는 합성 지시")).body.trigger).toEqual({ type: "at", at: "2026-12-31T09:30", tz: "Asia/Seoul" });
  expect(automationRequests().every(request => !Object.keys(request.query).some(key => key.startsWith("location")))).toBe(true);

  // Under a minute never reaches the server.
  await section.getByRole("button", { name: "새로 만들기", exact: true }).click();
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

  // The server announces no change; an open list still shows one made elsewhere, by itself.
  v2.state.automations.find(item => item.name === "합성 평일 아침")!.status = "paused";
  await expect(section.locator(".automation-row").filter({ hasText: "합성 평일 아침" }).locator(".automation-status")).toHaveText("일시 정지됨", { timeout: 20_000 });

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
    await expect(card).toContainText(new URL(page.url()).host);
    await expect(resume).toBeDisabled();
    await card.getByLabel("이어갈 작업").fill("남은 수량만 읽어줘");
    await page.reload();
    await resume.click();
    await expect(panel.getByText(/확인한 탭 또는 화면이 바뀌었습니다/).first()).toBeVisible();
    expect(prompts()).toHaveLength(0);
    await page.evaluate(()=>{
      document.title="(1) 주문 현황";
      document.body.innerHTML='<main><time>11:17:10</time> <span role="timer">03:15</span><p>주문 A-34 금액 5,000원</p></main>';
    });
    await read.click();
    await expect(resume).toBeEnabled();
    await page.locator("p").evaluate(p=>p.textContent="주문 A-34 금액 6,000원");
    await resume.click();
    await expect(card).toContainText("6,000원");
    await expect(card.getByLabel("이어갈 작업")).toHaveValue("남은 수량만 읽어줘");
    expect(prompts()).toHaveLength(0);
    await page.evaluate(()=>{
      document.title="(2) 주문 현황";
      document.querySelector('[role="timer"]')!.textContent="03:14";
      document.querySelector("time")!.textContent="11:17:11";
    });
    await resume.scrollIntoViewIfNeeded();
    expect(await fit(320,".resume-card, .resume-card :is(button, label, textarea, p, strong, dt, dd, div)")).toEqual({overflow:0,bad:[]});
    await resume.scrollIntoViewIfNeeded();
    await panel.screenshot({path:info.outputPath("review-320.png")});
    await resume.click();
    await expect.poll(()=>prompts().length).toBe(1);
    expect(prompts()[0]!.body.text).toContain("남은 수량만 읽어줘");
    expect(prompts()[0]!.body.text).toContain("2단계 · 클릭");
    expect(prompts()[0]!.body.text).not.toMatch(/old-op|old-ref|처음 지시|기존 초안/);
    await expect(draft).toHaveValue("기존 초안");
    await expect(card).toHaveCount(0);
    await openSection("브라우저 작업 성과");
    await expect(panel.locator(".browser-activity")).toContainText("94ms");
    expect(await fit(320,".browser-activity, .browser-activity :is(summary, p, dt, dd, div, li)")).toEqual({overflow:0,bad:[]});
  } finally { await page.close(); }
});

test("T08 the options say what is asked before a click, and keep the choice of an earlier version", async () => {
  const storage = (values: Record<string, unknown> | null) => world.adminPage.evaluate(async values => {
    const local = (globalThis as any).chrome.storage.local;
    if (values) await local.set(values); else await local.remove(["confirmClicks", "confirmHighRisk"]);
    return local.get(["confirmClicks", "confirmHighRisk"]);
  }, values);
  await storage(null);
  const options = await world.context.newPage();
  try {
    await options.setViewportSize({ width: 400, height: 700 });
    await options.goto(`chrome-extension://${world.extensionId}/${world.manifest.options_page}#work`);
    const choice = (name: string) => options.getByRole("radiogroup", { name: "누르기 전에 물어보기" }).getByRole("radio", { name });
    await expect(choice("결제·송금·주문 확정만")).toBeChecked();
    await storage({ confirmHighRisk: true });
    await expect(choice("제출·삭제도")).toBeChecked();
    await choice("묻지 않음").check();
    await expect.poll(async () => (await storage({})).confirmClicks).toBe("none");
    await expect(choice("제출·삭제도")).not.toBeChecked();
  } finally { await options.close(); await storage(null); }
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
    await openSection("브라우저 작업 성과");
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

test("T10 the environment drawer leads to the feature matrix, contracts and timeline, which fit 320px/440px", async () => {
  await openPanel("v2", 320);
  // A version that works needs no badge in the header.
  await expect(panel.locator(".workspace-identity .compat-pill")).toHaveCount(0);
  await panel.getByRole("button", { name: "실행 설정", exact: true }).click();
  await expect(panel.locator(".env-compat-link .compat-pill")).toHaveText("검증됨");
  await panel.getByRole("button", { name: "지원 기능과 버전 보기", exact: true }).click();
  const drawer = panel.locator(".control-panel");
  await expect(drawer.getByRole("heading", { name: "지원 기능과 버전" })).toBeVisible();
  await expect(drawer).toContainText("OpenCode 2.4.5");
  await expect(drawer).toContainText("공식 기준선");
  await expect(drawer).toContainText("2.2.0+");
  await expect(drawer).toContainText("OpenCode 서버 예약 자동화");
  const contracts = drawer.locator("details.compat-contracts");
  await expect(contracts).toBeVisible();
  await contracts.locator("summary").click();
  await expect(contracts).toContainText("/api/experimental/automation");
  const timeline = drawer.locator("details.compat-timeline");
  await timeline.locator("summary").click();
  await expect(timeline).toContainText("OpenCode v1 지원 종료");
  for (const width of [440, 320]) {
    const check = await fit(width, ".compat-panel, .compat-summary, .compat-feature-item, .compat-contracts, .compat-timeline");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px compat drawer`).toEqual([]);
  }
});
