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
  await panel.getByText(section, { exact: true }).click();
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
