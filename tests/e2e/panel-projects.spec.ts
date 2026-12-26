import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// Panel features against the synthetic v2 fixture: project list, responsive fit, and folder switch.
let world: World, panel: Page;
let v2: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const PROFILE = "projects-v2";

async function openPanel(width = 440) {
  await world.adminPage.evaluate(id => (globalThis as any).chrome.storage.local.set({ lastProfileId: id }), PROFILE);
  panel = await world.context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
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
  v2 = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: PROFILE, name: "합성 v2 프로젝트", kind: "external", baseUrl: v2.origin, username: v2.username, password: v2.password, directory: v2.directory }, makeDefault: true });
});
test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("panel-projects.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("panel-projects", { path: image, contentType: "image/png" });
    await panel.close();
  }
});
test.afterAll(async () => { await world?.stop(); await v2?.close(); });

test("P01 v2 lists projects, fits 440px/320px, switches folder, and places new sessions via body location", async ({}, info) => {
  const home = v2.session({ title: "원래 폴더 v2 합성 세션" });
  await openPanel();
  await openProjects();
  await expect(projectRow("workspace-v2")).toContainText("현재 폴더");
  await expect(projectRow("other-v2")).toContainText("/synthetic/other-v2");
  await expect(panel.getByRole("list", { name: "프로젝트 목록" }).getByRole("listitem")).toHaveCount(2);
  expect(v2.state.requests.findLast(request => request.path === "/api/project")?.query).toEqual({});
  for (const width of [440, 320]) {
    const check = await fit(width, ".project-section, .project-section :is(summary, p, li, div, strong, span, code, button)");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px project rows`).toEqual([]);
    const shot = info.outputPath(`projects-v2-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`projects-v2-${width}`, { path: shot, contentType: "image/png" });
  }
  await panel.setViewportSize({ width: 440, height: 900 });

  await projectRow("other-v2").getByRole("button", { name: "other-v2 프로젝트로 전환", exact: true }).click();
  await expect(projectRow("other-v2")).toContainText("현재 폴더");
  await expect(panel.getByRole("button", { name: "실행 설정", exact: true })).toHaveAttribute("title", /\/synthetic\/other-v2$/);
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
