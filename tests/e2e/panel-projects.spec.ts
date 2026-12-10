import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeFixture } from "../fixtures/opencode.mjs";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// Panel features against synthetic v1 and v2 fixtures in one browser: project list and switch.
let world: World, panel: Page;
let v1: Awaited<ReturnType<typeof startOpenCodeFixture>>;
let v2: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const PROFILES = { v1: "projects-v1", v2: "projects-v2" } as const;

async function openPanel(version: keyof typeof PROFILES, width = 440) {
  await world.adminPage.evaluate(id => (globalThis as any).chrome.storage.local.set({ lastProfileId: id }), PROFILES[version]);
  panel = await world.context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(version === "v1" ? /OpenCode 1\.18\.29 연결됨/ : /OpenCode 2\.4\.5 연결됨/)).toBeVisible();
}
/** Horizontal fit at a width: the page, and every visible element in `selector`. */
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
const projectRow = (name: string) => panel.getByRole("list", { name: "프로젝트 목록" }).getByRole("listitem").filter({ has: panel.locator(".project-name", { hasText: name }) });
async function openProjects() {
  await panel.getByRole("button", { name: "실행 설정", exact: true }).click();
  await panel.getByText("프로젝트 전환", { exact: true }).click();
}

test.beforeAll(async () => {
  v1 = await startOpenCodeFixture();
  v2 = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: PROFILES.v1, name: "합성 v1 프로젝트", kind: "external", baseUrl: v1.origin, username: v1.username, password: v1.password, directory: v1.directory }, makeDefault: true });
  await world.admin("profile.save", { profile: { id: PROFILES.v2, name: "합성 v2 프로젝트", kind: "external", baseUrl: v2.origin, username: v2.username, password: v2.password, directory: v2.directory }, makeDefault: false });
});
test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("panel-projects.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("panel-projects", { path: image, contentType: "image/png" });
    await panel.close();
  }
});
test.afterAll(async () => { await world?.stop(); await v1?.close(); await v2?.close(); });

test("P01 v1 lists the server's projects and switches the panel's folder, where sessions are then listed and made", async ({}, info) => {
  const home = v1.session({ title: "원래 폴더 합성 세션" });
  await openPanel("v1");
  await openProjects();
  await expect(projectRow("workspace")).toContainText("현재 폴더");
  await expect(projectRow("other-project")).toContainText("/synthetic/other-project");
  // v1's non-git global project (worktree "/") is no folder to switch to.
  await expect(panel.getByRole("list", { name: "프로젝트 목록" }).getByRole("listitem")).toHaveCount(2);
  expect(v1.state.requests.findLast(request => request.path === "/project")?.query.directory).toBe(v1.directory);
  for (const width of [440, 320]) {
    const check = await fit(width, ".project-section, .project-section :is(summary, p, li, div, strong, span, code, button)");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px project rows`).toEqual([]);
    const shot = info.outputPath(`projects-v1-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`projects-v1-${width}`, { path: shot, contentType: "image/png" });
  }
  await panel.setViewportSize({ width: 440, height: 900 });

  await projectRow("other-project").getByRole("button", { name: "other-project 프로젝트로 전환", exact: true }).click();
  await expect(projectRow("other-project")).toContainText("현재 폴더");
  await expect(panel.getByRole("button", { name: "실행 설정", exact: true })).toHaveAttribute("title", /\/synthetic\/other-project$/);
  await panel.keyboard.press("Escape");
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await expect(panel.locator(".session-list")).not.toContainText(home.title);
  const before = v1.state.sessions.length;
  await panel.getByRole("button", { name: "새 세션", exact: true }).click();
  await expect.poll(() => v1.state.sessions.length).toBe(before + 1);
  expect(v1.state.sessions.at(-1)!.directory).toBe("/synthetic/other-project");
  expect(v1.state.requests.findLast(request => request.method === "POST" && request.path === "/session")?.query.directory).toBe("/synthetic/other-project");
});

test("P02 v2 switches to another project, lists only its sessions and makes new ones there through the body location", async () => {
  const home = v2.session({ title: "원래 폴더 v2 합성 세션" });
  await openPanel("v2");
  await openProjects();
  await expect(projectRow("workspace-v2")).toContainText("현재 폴더");
  expect(v2.state.requests.findLast(request => request.path === "/api/project")?.query).toEqual({});
  await projectRow("other-v2").getByRole("button", { name: "other-v2 프로젝트로 전환", exact: true }).click();
  await expect(projectRow("other-v2")).toContainText("현재 폴더");
  await expect.poll(() => v2.state.requests.findLast(request => request.method === "GET" && request.path === "/api/session")?.query.directory).toBe("/synthetic/other-v2");
  await panel.keyboard.press("Escape");
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await expect(panel.locator(".session-list")).not.toContainText(home.title);
  const before = v2.state.sessions.length;
  await panel.getByRole("button", { name: "새 세션", exact: true }).click();
  await expect.poll(() => v2.state.sessions.length).toBe(before + 1);
  const created = v2.state.requests.findLast(request => request.method === "POST" && request.path === "/api/session")!;
  expect(created.body.location).toEqual({ directory: "/synthetic/other-v2" });
  expect(v2.state.sessions.at(-1)!.location).toEqual({ directory: "/synthetic/other-v2" });
});
