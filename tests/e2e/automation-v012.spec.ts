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
  await expect(panel.getByText("연결됨")).toBeVisible();

  // 1. Verify 4 top-level tabs and zero horizontal overflow at 320px width.
  for (const label of ["대화", "자동화", "세션", "브라우저"]) {
    await expect(panel.getByRole("tab", { name: label, exact: true })).toBeVisible();
  }
  await panel.getByRole("tab", { name: "자동화", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "자동화 · 워크플로" })).toBeVisible();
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
    variables: { 검색어: "Alpha" },
  });
  expect(replay.status).toBe("ok");
  expect(replay.auditId).toBeTruthy();

  // 4. Verify SKILL.md export roundtrip through Bridge.
  const exported = await world.admin("playbook.exportSkill", { id: "fixture-search" });
  expect(exported.markdown).toContain("name: fixture-search");

  // 5. Verify Audit Replay Canvas opens and loads the live Bridge audit run.
  const auditPage = await world.context.newPage();
  await auditPage.setViewportSize({ width: 1024, height: 800 });
  await auditPage.goto(`chrome-extension://${world.extensionId}/src/canvas/index.html?mode=audit&auditId=${encodeURIComponent(replay.auditId)}`);
  await expect(auditPage.getByRole("heading", { name: "시각 감사 리플레이" })).toBeVisible();
  await expect(auditPage.getByText("합성 검색 플레이북", { exact: true })).toBeVisible();
  await auditPage.close();

  // 6. Verify Batch Runner Canvas opens and parses inline CSV through Bridge.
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
  const batchPage = await world.context.newPage();
  await batchPage.setViewportSize({ width: 1024, height: 800 });
  await batchPage.goto(`chrome-extension://${world.extensionId}/src/canvas/index.html?mode=batch&batchId=${encodeURIComponent(created.batch.id)}`);
  await expect(batchPage.getByRole("heading", { name: "로컬 파일 · 웹 배치 러너" })).toBeVisible();
  await expect(batchPage.getByText("합성 CSV 배치", { exact: true })).toBeVisible();
  await expect(batchPage.getByText("Alpha")).toBeVisible();
  await batchPage.close();

  await panel.close();
});
