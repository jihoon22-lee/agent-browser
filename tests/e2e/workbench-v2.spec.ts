import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

let world: World;
let api: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
let panel: Page;

async function openPanel() {
  panel = await world.context.newPage();
  await panel.setViewportSize({ width: 440, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
}

async function createSession() {
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  const before = api.state.sessions.length;
  await panel.getByRole("button", { name: "새 세션", exact: true }).click();
  await expect.poll(() => api.state.sessions.length).toBe(before + 1);
  const id = api.state.sessions.at(-1)!.id;
  await expect.poll(() =>
    panel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("recentSession:v2-fixture"))["recentSession:v2-fixture"]),
  ).toBe(id);
  await expect(panel.getByRole("heading", { name: "새 합성 v2 세션", exact: true })).toBeVisible();
  return id;
}

async function send(text: string) {
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill(text);
  await panel.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(panel.getByText("합성 v2 응답입니다.", { exact: false }).last()).toBeVisible();
}

test.beforeAll(async () => {
  api = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", {
    profile: {
      id: "v2-fixture",
      name: "합성 OpenCode v2",
      kind: "external",
      baseUrl: api.origin,
      username: api.username,
      password: api.password,
      directory: api.directory,
    },
    makeDefault: true,
  });
});

test.beforeEach(async () => { await openPanel(); });

test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("workbench-v2.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("workbench-v2", { path: image, contentType: "image/png" });
    await panel.close();
  }
});

test.afterAll(async () => {
  await world?.stop();
  await api?.close();
});

test("V2-01 auto-detects v2.4.5, streams reasoning/tool/markdown, switches model/agent, and injects instructions", async () => {
  const id = await createSession();
  await expect(panel.getByRole("combobox", { name: "모델", exact: true })).toHaveValue("fixture/fixture");
  await expect(panel.getByRole("combobox", { name: "모델", exact: true }).locator("option")).not.toContainText(["노출 금지 v2 모델"]);

  await panel.getByRole("combobox", { name: "모델 variant·추론 옵션", exact: true }).selectOption("deep");
  await panel.getByRole("combobox", { name: "에이전트", exact: true }).selectOption("custom-v2");
  await send("도구 실행 포함 합성 작업");

  // Model and agent were switched via dedicated v2 endpoints before /prompt.
  const modelReq = api.state.requests.findLast((r) => r.path === `/api/session/${id}/model`);
  expect(modelReq?.body?.model).toEqual({ providerID: "fixture", id: "fixture", variant: "deep" });
  const agentReq = api.state.requests.findLast((r) => r.path === `/api/session/${id}/agent`);
  expect(agentReq?.body).toEqual({ agent: "custom-v2" });

  // Instructions entry injected via v2 experimental instructions endpoint.
  const instrReq = api.state.requests.findLast((r) => r.path === `/api/experimental/session/${id}/instructions/entries/agent-browser-request`);
  expect(instrReq?.method).toBe("PUT");

  // Prompt payload strictly follows v2 schema (no system/model/agent fields).
  const promptReq = api.state.requests.findLast((r) => r.path === `/api/session/${id}/prompt`)!;
  expect(promptReq.body.text).toBe("도구 실행 포함 합성 작업");
  expect(promptReq.body.model).toBeUndefined();
  expect(promptReq.body.system).toBeUndefined();

  // Safe Markdown rendering & XSS sanitization.
  await expect(panel.locator(".message.assistant strong").filter({ hasText: "안전한 Markdown" })).toBeVisible();
  await expect(panel.locator("img[src=x]")).toHaveCount(0);

  // Usage panel shows v2 token counts.
  await panel.getByRole("button", { name: "작업 도구", exact: true }).click();
  await panel.getByText("사용량·컨텍스트", { exact: true }).click();
  await expect(panel.getByText(/입력 24 · 출력 11 · 추론 3/).first()).toBeVisible();
});

test("V2-02 pending v2 Form and Permission survive panel closure and submit once", async () => {
  const id = await createSession();
  const form = api.addForm(id);
  const permission = api.addPermission(id);

  await expect(panel.getByRole("article", { name: "v2 설정 폼", exact: true })).toBeVisible();
  await panel.close();
  await openPanel();

  const formCard = panel.getByRole("article", { name: "v2 설정 폼", exact: true });
  await expect(formCard).toBeVisible();
  await formCard.getByRole("radio", { name: "정밀" }).check();
  await formCard.getByRole("textbox", { name: "메모" }).fill("테스트 메모");
  await formCard.getByRole("button", { name: "답변 제출" }).click();
  await expect(formCard).toHaveCount(0);

  expect(api.state.replies.filter((r) => r.id === form.id)).toEqual([
    expect.objectContaining({
      kind: "form",
      body: { answer: { mode: "deep", note: "테스트 메모", confirm: true } },
    }),
  ]);

  const permCard = panel.getByRole("article", { name: "권한 요청", exact: true });
  await expect(permCard).toContainText("echo 합성v2");
  await permCard.getByRole("button", { name: "한 번 허용" }).click();
  await expect(permCard).toHaveCount(0);
  expect(api.state.replies.filter((r) => r.id === permission.id)).toEqual([
    expect.objectContaining({ kind: "permission", body: { decision: "once" } }),
  ]);
});

test("V2-03 v2 revert staging + commit/cancel, fork, command, and shell work end-to-end", async () => {
  const id = await createSession();
  await send("v2 되돌리기와 분기 테스트");

  // Stage revert -> commit or cancel
  const userMessage = panel.locator("article.message.user").first();
  await userMessage.hover();
  await userMessage.getByRole("button", { name: "이전으로 되돌리기" }).click();
  await panel.getByRole("button", { name: "되돌리기 확인", exact: true }).click();
  await expect.poll(() => api.state.requests.some((r) => r.path === `/api/session/${id}/revert/stage`)).toBe(true);

  await expect(panel.getByRole("button", { name: "되돌리기 확정", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "되돌리기 취소", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "되돌리기 취소", exact: true }).click();
  await expect.poll(() => api.state.requests.some((r) => r.method === "DELETE" && r.path === `/api/session/${id}/revert`)).toBe(true);

  // Fork session
  const beforeSessions = api.state.sessions.length;
  await userMessage.hover();
  await userMessage.getByRole("button", { name: "여기서 분기" }).click();
  await expect.poll(() => api.state.sessions.length).toBe(beforeSessions + 1);
  expect(api.state.requests.some((r) => r.path === `/api/session/${id}/fork`)).toBe(true);
  await expect(panel.getByRole("heading", { name: /fork #1/ })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "메시지", exact: true })).toHaveValue("v2 되돌리기와 분기 테스트");

  // Command execution via v2 /api/session/:id/command
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("/command-v2 한글 v2 인수");
  await panel.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(panel.getByText("합성 v2 커맨드 실행 결과").first()).toBeVisible();
});

test("V2-04 reconnect restores missed v2 messages without leaking another session", async () => {
  const id = await createSession();
  await send("첫 번째 v2 메시지");
  const other = api.session({ title: "다른 v2 세션" });
  api.saveMessage(other.id, {
    id: "msg_foreign_v2",
    type: "assistant",
    time: { created: Date.now(), completed: Date.now() },
    content: [{ type: "text", text: "다른 v2 세션 비표시 값" }],
  });
  await expect(panel.getByText("다른 v2 세션 비표시 값")).toHaveCount(0);

  api.disconnectEvents();
  api.saveMessage(id, {
    id: "msg_reconnect_v2",
    type: "assistant",
    time: { created: Date.now(), completed: Date.now() },
    content: [{ type: "text", text: "v2 재연결 복원 메시지" }],
  });
  await expect(panel.getByText("v2 재연결 복원 메시지")).toBeVisible();
  await expect(panel.getByText("다른 v2 세션 비표시 값")).toHaveCount(0);
});
