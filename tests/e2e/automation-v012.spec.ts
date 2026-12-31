import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";

let world: World;
let panel: Page;

test.beforeAll(async () => {
  world = await startWorld();
});

test.afterAll(async () => {
  await world?.stop();
});

test("A120 4-tab AutomationHub, playbook hybrid replay, site-note approval, and audit/batch canvas views", async () => {
  panel = await world.context.newPage();
  await panel.setViewportSize({ width: 320, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText("Bridge 연결됨")).toBeVisible();

  // 1. Verify 4 top-level tabs and zero horizontal overflow at 320px width.
  for (const label of ["대화", "자동화", "세션", "브라우저"]) {
    await expect(panel.getByRole("tab", { name: label, exact: true })).toBeVisible();
  }
  await panel.getByRole("tab", { name: "자동화", exact: true }).click();
  await expect(panel.getByRole("tablist", { name: "자동화 보기" }).getByRole("tab")).toHaveText(["플레이북", "예약·감시", "표로 실행", "기록", "사이트"]);
  const overflow320 = await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow320).toBeLessThanOrEqual(1);

  // 2. Site note approval guard enforced over real Bridge RPC.
  const siteUrl = `${world.fixture.base}/`;
  const origin = new URL(siteUrl).origin;
  const rejected = await world.admin("sitenote.save", {
    note: { id: "sn-unapproved", origin, title: "미승인", notes: "차단되어야 함", approvedByUser: false },
  }).then(() => false, () => true);
  expect(rejected).toBe(true);

  await world.admin("sitenote.save", {
    note: { id: "sn-approved", origin, title: "테스트 사이트 주의", notes: "검색 전 필터 확인", approvedByUser: true },
  });
  const matchedNotes = await world.admin("sitenote.match", { url: siteUrl, maxBytes: 1024 });
  expect(matchedNotes.notes).toHaveLength(1);
  expect(matchedNotes.context).toContain("테스트 사이트 주의");

  // 3. Save a playbook and run deterministic hybrid replay (0 LLM tokens) on the synthetic fixture page.
  await world.admin("playbook.save", {
    playbook: {
      id: "fixture-search",
      name: "합성 검색 플레이북",
      description: "테스트 사이트 검색 고속 재실행",
      startUrl: siteUrl,
      urlPatterns: [`${origin}/*`],
      variables: [{ name: "검색어", label: "검색어", defaultValue: "Alpha", required: true, sensitive: false }],
      steps: [
        { id: "s1", tool: "snapshot", highRisk: false },
      ],
      markdown: "1. 페이지 스냅샷 확인",
      allowUnattendedWrite: false,
    },
  });

  const replay = await world.admin("playbook.run", {
    playbookId: "fixture-search",
    unattended: true,
    closeTabOnDone: true,
    variables: { 검색어: "Alpha" },
  });
  expect(replay.status).toBe("ok");
  expect(replay.auditId).toBeTruthy();

  // Regression (#2): 2nd consecutive playbook run must NOT fail with BROWSER_BUSY.
  const replay2 = await world.admin("playbook.run", {
    playbookId: "fixture-search",
    unattended: true,
    closeTabOnDone: true,
    variables: { 검색어: "Beta" },
  });
  expect(replay2.status).toBe("ok");

  // Regression (#3): CamelCase `at` (`atMs`) and `cron` (`tzOffsetMinutes`) schedules must save cleanly.
  const atSaved = await world.admin("schedule.save", {
    schedule: {
      id: "",
      name: "1회 예약 회귀",
      enabled: true,
      trigger: { type: "at", atMs: Date.now() + 3_600_000 },
      missedPolicy: "skip",
      sessionIsolation: "per_run",
      playbookId: "fixture-search",
      prompt: "",
      variables: { 검색어: "Alpha" },
      allowUnattendedWrite: false,
    },
  });
  expect(atSaved.schedule.trigger.atMs).toBeGreaterThan(0);

  const cronSaved = await world.admin("schedule.save", {
    schedule: {
      id: "",
      name: "KST 크론 회귀",
      enabled: true,
      trigger: { type: "cron", expr: "0 9 * * 1-5", tzOffsetMinutes: 540 },
      missedPolicy: "skip",
      sessionIsolation: "per_run",
      playbookId: "fixture-search",
      prompt: "",
      variables: { 검색어: "Alpha" },
      allowUnattendedWrite: false,
    },
  });
  expect(cronSaved.schedule.trigger.tzOffsetMinutes).toBe(540);
  await world.admin("schedule.delete", { id: atSaved.schedule.id });
  await world.admin("schedule.delete", { id: cronSaved.schedule.id });

  // 4. Verify SKILL.md export roundtrip through Bridge.
  const exported = await world.admin("playbook.exportSkill", { id: "fixture-search" });
  expect(exported.markdown).toContain("name: fixture-search");

  // 5. Verify Audit Replay Canvas opens and loads the live Bridge audit run.
  const auditPage = await world.context.newPage();
  await auditPage.setViewportSize({ width: 1024, height: 800 });
  await auditPage.goto(`chrome-extension://${world.extensionId}/src/canvas/index.html?mode=audit&auditId=${encodeURIComponent(replay.auditId)}`);
  await expect(auditPage.getByRole("heading", { name: "실행 기록" })).toBeVisible();
  await expect(auditPage.getByText("합성 검색 플레이북", { exact: true })).toBeVisible();
  await auditPage.close();

  // 6. Verify Batch Runner executes 2 consecutive rows in ONE reused tab (no BROWSER_BUSY).
  const parsed = await world.admin("batch.parseInline", {
    format: "csv",
    text: "검색어,메모\nAlpha,첫번째\nBeta,두번째\n",
  });
  expect(parsed.data.rows).toHaveLength(2);

  const created = await world.admin("batch.create", {
    name: "합성 CSV 배치",
    playbookId: "fixture-search",
    data: parsed.data,
    columnMap: { 검색어: "검색어" },
    allowUnattendedWrite: false,
  });
  const row1 = await world.admin("batch.runNext", { id: created.batch.id });
  expect(row1.batch.rows[0].status).toBe("succeeded");
  const firstTabId = row1.batch.tabId;
  expect(typeof firstTabId).toBe("number");
  const row2 = await world.admin("batch.runNext", { id: created.batch.id });
  expect(row2.batch.rows[1].status).toBe("succeeded");
  expect(row2.batch.tabId).toBe(firstTabId);
  expect(row2.done).toBe(true);

  const batchPage = await world.context.newPage();
  await batchPage.setViewportSize({ width: 1024, height: 800 });
  await batchPage.goto(`chrome-extension://${world.extensionId}/src/canvas/index.html?mode=batch&batchId=${encodeURIComponent(created.batch.id)}`);
  await expect(batchPage.getByRole("heading", { name: "표로 실행" })).toBeVisible();
  await expect(batchPage.getByText("합성 CSV 배치", { exact: true })).toBeVisible();
  await expect(batchPage.getByText("Alpha")).toBeVisible();
  await batchPage.close();

  // 7. Regression (#1): Live Demonstration Recorder captures real clicks from an http:// web page!
  type ExtChrome = {
    tabs: { query: (q: { url: string }) => Promise<Array<{ id?: number; url?: string }>> };
    runtime: { sendMessage: (msg: Record<string, unknown>) => Promise<{ ok?: boolean; result?: { active?: boolean; events?: Array<{ kind?: string; name?: string }> } }> };
  };
  const targetPage = await world.context.newPage();
  const recUrl = `${siteUrl}?rec-probe=1`;
  await targetPage.goto(recUrl);
  await targetPage.bringToFront();
  const targetTabId = await panel.evaluate(async (url: string) => {
    const ext = (globalThis as unknown as { chrome: ExtChrome }).chrome;
    const tabs = await ext.tabs.query({ url: `${url}/*` });
    return tabs.find(t => t.url?.includes("rec-probe=1"))?.id ?? 0;
  }, origin);
  expect(targetTabId).toBeGreaterThan(0);
  const recStart = await panel.evaluate(async (tabId: number) => {
    const ext = (globalThis as unknown as { chrome: ExtChrome }).chrome;
    return ext.runtime.sendMessage({ kind: "recorder-start", tabId });
  }, targetTabId);
  expect(recStart.ok).toBe(true);
  await targetPage.evaluate(() => {
    const btn = document.createElement("button");
    btn.id = "rec-test-btn";
    btn.textContent = "녹화 테스트 버튼";
    document.body.appendChild(btn);
    btn.click();
  });
  await expect.poll(async () => {
    const st = await panel.evaluate(() => {
      const ext = (globalThis as unknown as { chrome: ExtChrome }).chrome;
      return ext.runtime.sendMessage({ kind: "recorder-status" });
    });
    return (st?.result?.events ?? []).filter(e => e.kind === "click" && e.name === "녹화 테스트 버튼").length;
  }, { timeout: 5000 }).toBeGreaterThan(0);
  // Another window's panel that starts one as well gets the recording that is running.
  const again = await panel.evaluate(() => (globalThis as unknown as { chrome: ExtChrome }).chrome.runtime.sendMessage({ kind: "recorder-start" }));
  expect(again.result?.events?.some(e => e.name === "녹화 테스트 버튼")).toBe(true);
  const recStop = await panel.evaluate(() => {
    const ext = (globalThis as unknown as { chrome: ExtChrome }).chrome;
    return ext.runtime.sendMessage({ kind: "recorder-stop" });
  });
  expect(recStop.ok).toBe(true);
  expect(recStop.result?.active).toBe(false);
  await targetPage.close();

  await panel.close();
});
