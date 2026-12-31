import { test, expect, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { openModel, openTools, setTheme } from "./panel-controls";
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
  await openModel(panel);
  await expect(panel.getByRole("combobox", { name: "모델", exact: true })).toHaveValue("fixture/fixture");
  await expect(panel.getByRole("combobox", { name: "모델", exact: true }).locator("option")).not.toContainText(["노출 금지 v2 모델"]);

  await panel.getByRole("combobox", { name: "모델 variant·추론 옵션", exact: true }).selectOption("deep");
  await panel.getByRole("combobox", { name: "에이전트", exact: true }).selectOption("custom-v2");
  await expect(panel.getByRole("button", { name: /^모델과 추론/ })).toContainText("custom-v2");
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
  await openTools(panel);
  await panel.getByText("사용량·컨텍스트", { exact: true }).click();
  await expect(panel.getByText(/입력 24 · 출력 11 · 추론 3/).first()).toBeVisible();

  // Another client changes the selection; the panel learns it from session.model.selected / session.agent.selected
  // and so selects its own choice again on the next send instead of trusting its stale cache.
  const auth = { Authorization: "Basic " + Buffer.from(`${api.username}:${api.password}`).toString("base64"), "Content-Type": "application/json" };
  const external = (path: string, body: unknown) => fetch(`${api.origin}/api/session/${id}/${path}?directory=${encodeURIComponent(api.directory)}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  expect((await external("model", { model: { providerID: "fixture", id: "fixture", variant: "brief" } })).ok).toBe(true);
  expect((await external("agent", { agent: "plan" })).ok).toBe(true);
  const selections = () => api.state.requests.filter((r) => r.path === `/api/session/${id}/model` || r.path === `/api/session/${id}/agent`).length;
  const afterExternal = selections();
  await panel.waitForTimeout(500); // let the two selection events reach the panel's event stream
  await panel.keyboard.press("Escape");
  await send("다른 클라이언트가 바꾼 뒤 보내기");
  await expect.poll(selections).toBe(afterExternal + 2);
  expect(api.state.requests.findLast((r) => r.path === `/api/session/${id}/model`)?.body?.model).toEqual({ providerID: "fixture", id: "fixture", variant: "deep" });
  expect(api.state.requests.findLast((r) => r.path === `/api/session/${id}/agent`)?.body).toEqual({ agent: "custom-v2" });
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
  await formCard.getByRole("button", { name: "확인 제출" }).click();
  await expect(formCard).toHaveCount(0);

  expect(api.state.replies.filter((r) => r.id === form.id)).toEqual([
    expect.objectContaining({
      kind: "form",
      body: { answer: { mode: "deep", note: "테스트 메모", confirm: true } },
    }),
  ]);

  const permCard = panel.getByRole("article", { name: "권한 요청", exact: true });
  await expect(permCard).toContainText("echo 합성v2");
  // Real v2 requests name the asking tool call only in `source`; the card resolves it from the loaded messages.
  await expect(permCard.locator(".permission-origin")).toHaveText("요청한 도구: shell · echo 합성v2");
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
  // The server stores only the expanded template; the panel marks the message its command produced.
  const commandMessage = panel.locator("article.message.user", { hasText: "v2 한글 v2 인수" });
  await expect(commandMessage.locator(".command-badge")).toHaveText("/command-v2 한글 v2 인수");
  await expect(panel.locator(".command-badge")).toHaveCount(1);
});

test("V2-12 a custom command loaded after the panel's list still runs; an unknown one is refused with the draft kept and no lease", async () => {
  // Real 2.4.5/2.5.1 list only the built-ins right after a location boots and announce the rest with command.updated;
  // here the panel misses that event, so its list stays short while the server already knows the command.
  api.state.commandLoad = { delayMs: 1_000, announce: false };
  try {
    await panel.close();
    await openPanel();
    const id = await createSession();
    const composer = panel.getByRole("textbox", { name: "메시지", exact: true });
    const lease = () => panel.evaluate(async () => (await (globalThis as any).chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest ?? null);
    const auth = { Authorization: "Basic " + Buffer.from(`${api.username}:${api.password}`).toString("base64") };
    const serverLists = async () => ((await (await fetch(`${api.origin}/api/command?directory=${encodeURIComponent(api.directory)}`, { headers: auth })).json()).data as { name: string }[]).map((c) => c.name);
    await expect.poll(serverLists, { timeout: 5_000 }).toContain("file-v2");
    await openTools(panel);
    await panel.getByText("커맨드·스킬·MCP", { exact: true }).click();
    await expect(panel.locator(".command-list button", { hasText: "/init" })).toBeVisible();
    await expect(panel.locator(".command-list button", { hasText: "/file-v2" })).toHaveCount(0);
    await panel.keyboard.press("Escape");

    await composer.fill("/file-v2 목록 밖 인수");
    await panel.getByRole("button", { name: "보내기", exact: true }).click();
    await expect(panel.getByText("합성 v2 커맨드 실행 결과").first()).toBeVisible();
    expect(api.state.requests.findLast((r) => r.path === `/api/session/${id}/command`)?.body).toMatchObject({ name: "file-v2", text: "목록 밖 인수" });
    await expect(panel.locator("article.message.user", { hasText: "파일 커맨드 목록 밖 인수" }).locator(".command-badge")).toHaveText("/file-v2 목록 밖 인수");
    await expect.poll(lease).toBeNull();

    // A name the fresh list lacks too is refused before anything is sent or leased; the draft stays.
    await panel.evaluate(() => {
      const runtime = (globalThis as any).chrome.runtime, original = runtime.sendMessage.bind(runtime);
      (globalThis as any).leaseLog = [];
      runtime.sendMessage = (message: any, ...rest: unknown[]) => {
        if (String(message?.kind).startsWith("request-")) (globalThis as any).leaseLog.push(message.kind);
        return original(message, ...rest);
      };
    });
    const commandPosts = () => api.state.requests.filter((r) => r.path === `/api/session/${id}/command`).length;
    const postsBefore = commandPosts();
    await composer.fill("/nosuchcmd 없는 인수");
    await panel.getByRole("button", { name: "보내기", exact: true }).click();
    await expect(panel.getByText("서버에 등록되지 않은 커맨드입니다. /commands에서 확인하세요.")).toBeVisible();
    await expect(composer).toHaveValue("/nosuchcmd 없는 인수");
    expect(commandPosts()).toBe(postsBefore);
    expect(await panel.evaluate(() => (globalThis as any).leaseLog)).not.toContain("request-prepare");
    expect(await lease()).toBeNull();
    await expect(panel.locator(".command-badge")).toHaveCount(1);

    // The refused command recorded no label, so the next prompt is not marked as a command.
    await send("실패 뒤 일반 메시지");
    await expect(panel.locator("article.message.user", { hasText: "실패 뒤 일반 메시지" }).locator(".command-badge")).toHaveCount(0);
    await expect(panel.locator(".command-badge")).toHaveCount(1);
  } finally {
    api.state.commandLoad = null;
  }
});

for (const [label, delay] of [["", 0], [" when the log replay lands after the snapshot", 1_500]] as const) test(`V2-10 a reply streaming across an event-stream reconnect is shown once${label}`, async () => {
  api.state.logReplayDelayMs = delay;
  const id = await createSession();
  const mid = "msg_reconnect_stream";
  const now = Date.now();
  api.state.active.add(id);
  api.emit("session.execution.started", { sessionID: id }, id);
  api.emit("session.step.started", { sessionID: id, assistantMessageID: mid, agent: "build", model: { providerID: "fixture", id: "fixture" }, started: now }, id);
  api.emit("session.text.started", { sessionID: id, assistantMessageID: mid, ordinal: 0 }, id);
  api.emit("session.text.delta", { sessionID: id, assistantMessageID: mid, ordinal: 0, delta: "첫 조각 " }, id);
  // The server's message list holds the answer so far. The panel's first log sync of this new session reads that
  // list, and it may land after these events: a list without the message would take the streamed reply off the screen.
  const sofar = (text: string) => api.saveMessage(id, { id: mid, type: "assistant", agent: "build", model: { providerID: "fixture", id: "fixture" }, time: { created: now }, content: [{ type: "text", text }] });
  sofar("첫 조각 ");
  const reply = panel.locator(`article.message.assistant[data-message-id="${mid}"]`);
  await expect(reply).toContainText("첫 조각");
  // Cut both streams mid-answer; the server goes on writing while the panel is away.
  api.disconnectEvents();
  api.emit("session.text.delta", { sessionID: id, assistantMessageID: mid, ordinal: 0, delta: "둘째 조각" }, id);
  sofar("첫 조각 둘째 조각");
  await expect(reply).toContainText("첫 조각 둘째 조각");
  // Still streaming: no end event has come, so nothing self-heals the text. Hold the check for a while.
  for (let i = 0; i < 10 + delay / 300; i++) {
    await panel.waitForTimeout(300);
    await expect(reply.locator(".markdown, p").first()).not.toContainText("둘째 조각둘째 조각");
    expect(await reply.innerText()).not.toMatch(/둘째 조각[\s\S]*둘째 조각/);
  }
  // The durable log was followed again from the last sequence seen, so the missed delta was replayed.
  const logPath = `/api/experimental/session/${id}/log`;
  expect(api.state.requests.filter((r) => r.path === logPath && r.query.follow === "true").map((r) => Number(r.query.after)).some((after) => after > 0)).toBe(true);
  api.emit("session.text.ended", { sessionID: id, assistantMessageID: mid, ordinal: 0, text: "첫 조각 둘째 조각" }, id);
  api.state.active.delete(id);
  api.emit("session.execution.succeeded", { sessionID: id }, id);
  api.state.logReplayDelayMs = 0;
});

test("V2-11 a session longer than one page loads older history on demand and shows the server's session totals", async () => {
  const long = api.session({ title: "긴 기록 세션" });
  // 400 stored messages: the newest page (200) holds turns 101-200, the next page turns 1-100, then an empty page.
  for (let n = 1; n <= 200; n++) {
    const id4 = String(n).padStart(4, "0");
    api.saveMessage(long.id, { id: `msg_${id4}a`, type: "user", text: `기록 ${n}번 질문`, time: { created: 1_000 + n * 2 } });
    api.saveMessage(long.id, { id: `msg_${id4}b`, type: "assistant", agent: "build", model: { providerID: "fixture", id: "fixture" }, time: { created: 1_001 + n * 2, completed: 1_001 + n * 2 }, finish: "stop", tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0, content: [{ type: "text", text: `기록 ${n}번 답` }] });
  }
  // The server's own sum over the whole session, far beyond what the newest page adds up to.
  Object.assign(api.state.sessions.find((s) => s.id === long.id)!, { tokens: { input: 99_999, output: 4_321, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 1.25 });
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await panel.getByRole("button", { name: /긴 기록 세션/ }).first().click();
  await expect(panel.getByText("기록 200번 답", { exact: true })).toBeVisible();
  await expect(panel.getByText("기록 101번 질문", { exact: true })).toBeAttached();
  await expect(panel.getByText("기록 100번 질문", { exact: true })).toHaveCount(0);

  const messageRequests = () => api.state.requests.filter((r) => r.method === "GET" && r.path === `/api/session/${long.id}/message`).map((r) => r.query);
  const more = panel.getByRole("button", { name: "이전 기록 불러오기", exact: true });
  const viewport = panel.getByLabel("대화 메시지", { exact: true });
  await viewport.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
  await more.click();
  await expect(panel.getByText("기록 1번 질문", { exact: true })).toBeAttached();
  // The reader's place is kept: the first message they saw is still where it was, not pushed off by the page.
  expect(await viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const older = messageRequests().filter((q) => q.cursor);
  expect(older).toHaveLength(1);
  expect(Object.keys(older[0]!).sort()).toEqual(["cursor", "limit"]);
  expect(older[0]!.limit).toBe("200");
  expect(messageRequests().some((q) => !q.cursor && q.order === "desc" && q.limit === "200")).toBe(true);

  // A failed page says so and the control stays for another try.
  const store = api.state.messages.get(long.id)!;
  const oldest = store.shift()!;
  await more.click();
  await expect(panel.getByRole("alert").filter({ hasText: "이전 기록을 불러오지 못했습니다." })).toBeVisible();
  store.unshift(oldest);
  await more.click();
  // That full page still had a next cursor; the page after it is empty: the end, without asking again.
  await expect(panel.getByText("대화의 처음입니다.", { exact: true })).toBeVisible();
  await expect(more).toHaveCount(0);
  await expect(panel.getByRole("alert").filter({ hasText: "이전 기록을 불러오지 못했습니다." })).toHaveCount(0);
  const asked = messageRequests().filter((q) => q.cursor).length;
  await panel.waitForTimeout(500);
  expect(messageRequests().filter((q) => q.cursor).length).toBe(asked);

  // A new turn refreshes the newest page; the older history stays.
  await send("긴 기록 이어서");
  await expect(panel.getByText("기록 1번 질문", { exact: true })).toBeAttached();

  // The usage panel shows the server's session totals, not a sum of the loaded messages.
  await openTools(panel);
  await panel.getByText("사용량·컨텍스트", { exact: true }).click();
  const total = panel.locator("dl.usage dt", { hasText: "세션 누적" }).locator("xpath=following-sibling::dd[1]");
  // 99,999 stored on the session plus the 24 of the turn just sent (the usage event carries the running sum).
  await expect(total).toContainText("입력 100,023 · 출력 4,332");
  await expect(total).toContainText("비용 $1.25");
});

test("V2-09 a failed compaction reads as failed in the message list and the usage panel", async () => {
  const id = await createSession();
  await send("압축 실패 확인용 메시지");
  api.state.failNextCompaction = true;
  await openTools(panel);
  await panel.getByText("사용량·컨텍스트", { exact: true }).click();
  await panel.getByRole("button", { name: "지금 컨텍스트 압축", exact: true }).click();
  await expect.poll(() => api.state.requests.some((r) => r.method === "POST" && r.path === `/api/session/${id}/compact`)).toBe(true);
  const usage = panel.locator("dl.usage");
  await expect(usage.locator("dt", { hasText: "압축" }).locator("xpath=following-sibling::dd[1]")).toHaveText("실패");
  await panel.getByRole("button", { name: "대화로 돌아가기", exact: true }).click();
  await expect(panel.getByText("컨텍스트 압축 · 실패", { exact: true })).toBeVisible();
  await expect(panel.getByText("컨텍스트 압축 중", { exact: true })).toHaveCount(0);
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

test("V2-05 live tool progress, mid-run Steer/Queue inbox, background job tray, and cancel", async () => {
  const id = await createSession();
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("장기 작업 시작 [HOLD_TOOL]");
  await panel.getByRole("button", { name: "보내기", exact: true }).click();

  // LiveActivityDock displays tool progress bar and background button while running.
  const dock = panel.getByLabel("실시간 작업 상태");
  await expect(dock).toContainText("45%");
  await expect(dock).toContainText("배치 2/4 단계 실행 중");
  await expect(dock.getByRole("button", { name: "백그라운드로 보내기" })).toBeVisible();

  // Mid-run Steer/Queue delivery toggle is active; send a steer prompt.
  const toggle = panel.getByRole("group", { name: "전송 방식" });
  await expect(toggle).toBeVisible();
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("중간 방향 수정 요청");
  await panel.getByRole("button", { name: "즉시 반영", exact: true }).click();

  const inboxTray = dock.getByLabel("대기 중인 지시");
  await expect(inboxTray).toContainText("중간 방향 수정 요청");
  await expect(inboxTray).toContainText("즉시 반영");

  // Toggle delivery steer -> queue, then cancel the inbox item.
  await inboxTray.getByRole("button", { name: "대기로", exact: true }).click();
  await expect(inboxTray).toContainText("순서 대기");
  await inboxTray.getByRole("button", { name: /대기 지시 취소/ }).click();
  await expect(inboxTray).toHaveCount(0);

  // Move running tool to background -> appears in Background Jobs tray, then cancel it.
  await dock.getByRole("button", { name: "백그라운드로 보내기" }).click();
  const jobsTray = dock.getByLabel("백그라운드 작업", { exact: true });
  await expect(jobsTray).toContainText("백그라운드로 전환된 도구");
  await jobsTray.getByRole("button", { name: /백그라운드 작업 취소/ }).click();
  await expect(jobsTray).toHaveCount(0);
  expect(api.state.requests.some((r) => r.path === `/api/session/${id}/background`)).toBe(true);
});

test("V2-05b re-reads jobs after a 204 cancellation even when the update event is lost", async () => {
  const id = await createSession();
  const jobs = panel.getByLabel("백그라운드 작업", { exact: true });
  const job = api.addJob(id, { title: "취소할 작업" });
  const delayed = structuredClone(job);
  await expect(jobs).toContainText("취소할 작업");
  api.state.silentJobCancel = true;
  try {
    await jobs.getByRole("button", { name: /백그라운드 작업 취소/ }).click();
    await expect.poll(() => job.status).toBe("cancelled");
    await expect(jobs).toHaveCount(0);
    api.emit("experimental.job.updated", { info: delayed }, id);
    api.addJob(id, { title: "별도 작업" });
    await expect(jobs).toContainText("별도 작업");
    await expect(jobs).not.toContainText("취소할 작업");
  } finally {
    api.state.silentJobCancel = false;
  }
});

test("V2-06 VCS branch in the environment drawer, saved permissions drawer, usage limits meters, and 3-stage revert preview", async () => {
  const id = await createSession();
  // Git branch of the environment + live branch update
  await panel.getByRole("button", { name: "실행 설정", exact: true }).click();
  const branch = panel.locator(".env-branch .vcs-pill");
  await expect(branch).toBeVisible();
  await expect(branch).toContainText("feat/v2-preview · 1");
  api.state.vcs.branch = "feat/v2-updated";
  api.emit("vcs.branch.updated", { branch: "feat/v2-updated" });
  await expect(branch).toContainText("feat/v2-updated");
  await panel.getByRole("button", { name: "대화로 돌아가기", exact: true }).click();

  // Tools drawer: usage limits meters + saved permissions delete
  await openTools(panel);
  await panel.getByText("사용량·컨텍스트", { exact: true }).click();
  const limits = panel.getByLabel("워크스페이스 사용 한도");
  await expect(limits).toContainText("35%");
  await expect(limits).toContainText("$2.45");

  await panel.getByText(/저장된 권한 규칙 \(1\)/).click();
  await expect(panel.locator(".saved-permissions-list")).toContainText("browser_read");
  await panel.getByRole("button", { name: /권한 규칙 삭제: browser_read/ }).click();
  await expect(panel.getByText("항상 허용으로 저장된 권한 규칙이 없습니다.")).toBeVisible();
  await panel.getByRole("button", { name: "대화로 돌아가기", exact: true }).click();

  // 3-stage revert preview banner shows staged files
  await send("되돌리기 미리보기 메시지");
  const userMessage = panel.locator("article.message.user").first();
  await userMessage.hover();
  await userMessage.getByRole("button", { name: "이전으로 되돌리기" }).click();
  await panel.getByRole("button", { name: "되돌리기 확인", exact: true }).click();
  const banner = panel.getByRole("region", { name: "되돌리기 미리보기" });
  await expect(banner).toContainText("변경 파일 1개");
  await expect(banner).toContainText("fixture-v2.txt");
  await banner.getByRole("button", { name: "되돌리기 확정" }).click();
  await expect(banner).toHaveCount(0);
  expect(api.state.requests.some((r) => r.path === `/api/session/${id}/revert/commit`)).toBe(true);
});

async function renderedContrast() {
  return panel.evaluate(() => {
    const color = (value: string) => value.match(/[\d.]+/g)!.map(Number);
    const luminance = (value: string) =>
      color(value)
        .slice(0, 3)
        .map((channel) => {
          const c = channel / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        })
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
    const ratio = (a: string, b: string) => {
      const x = luminance(a), y = luminance(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const background = (element: Element): string => {
      for (let el: Element | null = element; el; el = el.parentElement) {
        const value = getComputedStyle(el).backgroundColor, channels = color(value);
        if (channels.length < 4 || channels[3] === 1) return value;
      }
      return getComputedStyle(document.documentElement).getPropertyValue("--base");
    };
    const failures: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>("p,small,h1,h2,h3,h4,button,label,a,summary,textarea,select,time,code,.status-pill,.vcs-pill,.inbox-badge,.job-kind,.limit-value")) {
      if (!element.getClientRects().length || element.closest('[hidden],[aria-hidden="true"]') || element.matches(":disabled") || (!element.textContent?.trim() && !element.matches("textarea,select"))) continue;
      const value = ratio(getComputedStyle(element).color, background(element));
      if (value < 4.5) failures.push(`${element.tagName.toLowerCase()}.${element.className}(${element.textContent?.trim().slice(0, 20)}):${value.toFixed(2)}`);
    }
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return { failures, overflow };
  });
}

test("V2-07 320px/440px x Latte/Mocha contrast >= 4.5:1 and zero horizontal overflow on rich v2 UI", async ({}, info) => {
  const id = await createSession();
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("레이아웃 점검 [HOLD_TOOL]");
  await panel.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(panel.getByLabel("실시간 작업 상태")).toContainText("45%");
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("큐에 추가될 지시");
  await panel.getByRole("button", { name: "즉시 반영", exact: true }).click();
  api.addJob(id, { title: "백그라운드 테스트", kind: "shell", status: "running" });
  await expect(panel.getByLabel("백그라운드 작업", { exact: true })).toBeVisible();
  // Ledger §12: a changed agent says, in visible text by the message box, when it applies.
  await openModel(panel);
  await panel.getByRole("combobox", { name: "에이전트", exact: true }).selectOption("plan");
  await panel.keyboard.press("Escape");
  const applies = panel.locator(".composer-apply");
  await expect(applies).toHaveText("다음 메시지부터 적용");

  for (const theme of ["latte", "mocha"] as const) {
    await setTheme(panel, theme);
    for (const width of [440, 320]) {
      await panel.setViewportSize({ width, height: 820 });
      const check = await renderedContrast();
      expect(check.overflow, `${theme}@${width}px overflow`).toBeLessThanOrEqual(0);
      expect(check.failures, `${theme}@${width}px contrast`).toEqual([]);
      await expect(applies).toBeVisible();
      const fits = await applies.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= document.documentElement.clientWidth);
      expect(fits, `${theme}@${width}px apply note fits`).toBe(true);
      const shot = info.outputPath(`v2-rich-${theme}-${width}.png`);
      await panel.screenshot({ path: shot, fullPage: false });
      await info.attach(`v2-rich-${theme}-${width}`, { path: shot, contentType: "image/png" });
    }
  }
});

test("V2-08 unified Form when/external, native skill activation, instructions/entries toggle, A2UI metadata chip & new widgets", async () => {
  const id = await createSession();

  // 1. Switching the cards off and on on the settings page updates instructions/entries via DELETE/PUT
  const options = await world.context.newPage();
  try {
    await options.goto(`chrome-extension://${world.extensionId}/${world.manifest.options_page}#display`);
    const cards = options.getByRole("combobox", { name: "답변을 카드로 보기", exact: true });
    await cards.selectOption("off");
    await expect.poll(() =>
      api.state.requests.some((r) => r.method === "DELETE" && r.path === `/api/experimental/session/${id}/instructions/entries/agent-browser-a2ui`),
    ).toBe(true);
    await cards.selectOption("auto");
    await expect.poll(() =>
      api.state.requests.some((r) => r.method === "PUT" && r.path === `/api/experimental/session/${id}/instructions/entries/agent-browser-a2ui`),
    ).toBe(true);
  } finally { await options.close(); }
  await openTools(panel);

  // 2. Native v2 skill activation
  await panel.getByText("커맨드·스킬·MCP", { exact: true }).click();
  await panel.getByRole("button", { name: "v2-skill 스킬 활성화", exact: true }).click();
  await expect.poll(() =>
    api.state.requests.some((r) => r.method === "POST" && r.path === `/api/experimental/session/${id}/skill`),
  ).toBe(true);

  // 3. Render A2UI card with DiffPreview, ArtifactEmbed, StepList & interactive Button -> triggers v2 metadata action chip!
  const a2uiBlock = JSON.stringify({
    version: "1.0",
    createSurface: {
      surfaceId: "v2_card",
      catalogId: "https://agent-browser.local/catalogs/v1",
      components: [
        { id: "root", component: "Column", children: ["diff1", "steps1", "btn1"] },
        { id: "diff1", component: "DiffPreview", file: "index.ts", additions: 1, deletions: 1, patch: "-old\n+new" },
        { id: "steps1", component: "StepList", title: "체크리스트", steps: [{ label: "분석 완료", status: "completed" }] },
        { id: "btn1", component: "Button", child: "btn_txt", variant: "primary", action: { event: { name: "confirm_plan", context: { step: 1 } } } },
        { id: "btn_txt", component: "Text", text: "계획 실행" },
      ],
      dataModel: {},
    },
  });
  api.answer(id, `결과를 확인하세요.\n\n\`\`\`a2ui\n${a2uiBlock}\n\`\`\``);
  await expect(panel.locator(".a2ui-diff-card")).toContainText("index.ts");
  await expect(panel.locator(".a2ui-step-list")).toContainText("분석 완료");

  // Click A2UI button -> sends structured metadata & renders compact A2UI action chip!
  await panel.getByRole("button", { name: "계획 실행", exact: true }).click();
  await expect.poll(() =>
    api.state.requests.some((r) => r.path === `/api/session/${id}/prompt` && r.body?.metadata?.source === "a2ui"),
  ).toBe(true);
  await expect(panel.locator(".a2ui-action-chip")).toContainText("confirm_plan");
});

test("V2-14 renaming the live profile keeps its stream, session and in-flight request", async () => {
  const id = await createSession();
  const composer = panel.getByRole("textbox", { name: "메시지", exact: true });
  await composer.fill("이름 변경 검증 [HOLD_TOOL]");
  await panel.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(panel.getByLabel("실시간 작업 상태")).toContainText("45%");
  const streams = () => api.state.requests.filter(r => r.path === "/api/event").length;
  const previous = streams();
  expect(previous).toBeGreaterThan(0);
  // Earlier tool fixtures can still hold requests in the same project. Chrome
  // stores one lease as an object, multiple leases as an array.
  const active = () => panel.evaluate(async sessionId => {
    const {panelBrowserRequest} = await (globalThis as any).chrome.storage.local.get("panelBrowserRequest");
    return [panelBrowserRequest ?? []].flat().filter(lease =>
      lease.profileId === "v2-fixture" && lease.sessionId === sessionId);
  }, id);
  const before = await active();
  expect(before).toEqual([expect.objectContaining({sessionId:id,requestId:expect.any(String)})]);
  await composer.fill("작성 중이던 다음 지시");
  await world.adminPage.reload();
  await world.adminPage.getByRole("button", { name:"편집", exact:true }).click();
  await world.adminPage.getByLabel("이름", { exact:true }).fill("실시간 이름 변경");
  await world.adminPage.getByRole("button", { name:"프로필 저장", exact:true }).click();
  await expect(panel.locator(".workspace-identity .control-chip > strong")).toHaveText("실시간 이름 변경");
  expect(await active()).toEqual(before);
  await expect(composer).toHaveValue("작성 중이던 다음 지시");
  api.answer(id, "기존 스트림에서 계속");
  await expect(panel.locator(".turn.assistant").last()).toContainText("기존 스트림에서 계속");
  expect(streams()).toBe(previous);
  expect(api.state.requests.filter(r => r.path === "/api/session/"+id+"/interrupt")).toHaveLength(0);
});
