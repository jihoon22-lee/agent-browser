import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import { initialWorkbench, workbenchReducer, availableModels, operationBindings, publishedBindings, shouldSubmit, filePart, respondOnce, readPendingAndStatuses, loadSessionPages, commandBaseline, commandAnchor, commandMessageLabels } from "../src/sidepanel/workbench-state";

it("updates parts by ID without mixing in another session", () => {
  let state = workbenchReducer(initialWorkbench, { type: "messages", sessionID: "ses-a", messages: [{ info: { id: "msg-a", sessionID: "ses-a", role: "assistant" }, parts: [{ id: "prt-a", messageID: "msg-a", sessionID: "ses-a", type: "text", text: "시작" }] }] });
  const delta = { id: "evt-one", type: "message.part.delta", properties: { sessionID: "ses-a", messageID: "msg-a", partID: "prt-a", field: "text", delta: " 끝" } };
  state = workbenchReducer(state, { type: "event", event: delta });
  state = workbenchReducer(state, { type: "event", event: { id: "evt-two", type: "message.part.updated", properties: { sessionID: "ses-b", part: { id: "prt-b", messageID: "msg-b", sessionID: "ses-b", type: "text", text: "다른 대화" } } } });
  expect(state.messages["ses-a"]![0]!.parts[0]!.text).toBe("시작 끝");
  expect(state.messages["ses-a"]).toHaveLength(1);
  expect(state.messages["ses-b"]![0]!.parts[0]!.text).toBe("다른 대화");
});
it("restores pending questions and removes ones answered elsewhere", () => {
  let state = workbenchReducer(initialWorkbench, { type: "pending", questions: [{ id: "que-a", sessionID: "ses-a", questions: [] }], permissions: [] });
  state = workbenchReducer(state, { type: "event", event: { id: "evt-done", type: "question.replied", properties: { sessionID: "ses-a", requestID: "que-a", answers: [] } } });
  expect(state.questions).toEqual([]);
});
it("shows models only from connected provider results", () => {
  expect(availableModels({ all: [{ id: "internal", models: { m: { id: "m", name: "사내" } } }, { id: "external", models: { x: { id: "x" } } }], connected: ["internal"] })).toEqual([expect.objectContaining({ providerID: "internal", id: "m" })]);
});
it("maps operations only from successful browser attach results", () => {
  const info = { id: "msg-a", sessionID: "ses-known", role: "assistant" };
  const completed = (output: string, action = "attach") => ({ type: "tool", tool: "browser_browser_tabs", state: { status: "completed", input: { action }, output } });
  expect(operationBindings([{ info, parts: [completed(JSON.stringify({ ok: true, tool: "browser_tabs", operationId: "op-known" }))] }])).toEqual({ "op-known": "ses-known" });
  expect(operationBindings([{ info, parts: [completed(JSON.stringify({ ok: false, tool: "browser_tabs", operationId: "op-bad" })), completed(JSON.stringify({ ok: true, tool: "browser_tabs", operationId: "op-unrelated" }), "list")] }])).toEqual({});
  const coded = { ...completed(JSON.stringify({ ok: true, tool: "browser_tabs", operationId: "op-coded" })), tool: "agentbrowser_browser_tabs" };
  expect(operationBindings([{ info, parts: [coded] }])).toEqual({ "op-coded": "ses-known" });
});
it("never submits Enter during IME composition or with Shift", () => {
  expect(shouldSubmit({ key: "Enter", isComposing: true, shiftKey: false, keyCode: 13 })).toBe(false);
  expect(shouldSubmit({ key: "Enter", isComposing: false, shiftKey: false, keyCode: 229 })).toBe(false);
  expect(shouldSubmit({ key: "Enter", isComposing: false, shiftKey: true, keyCode: 13 })).toBe(false);
  expect(shouldSubmit({ key: "Enter", isComposing: false, shiftKey: false, keyCode: 13 })).toBe(true);
});
it("uses typed data URL attachments instead of Windows local file paths", async () => {
  const part = await filePart(new File(["합성 본문"], "한글.txt", { type: "text/plain" }));
  expect(part).toMatchObject({ type: "file", mime: "text/plain", filename: "한글.txt" });
  expect(part.url).toMatch(/^data:text\/plain;base64,/);
  expect(part.url).not.toContain("C:\\");
});
it("prechecks unanswered requests and suppresses concurrent duplicate responses", async () => {
  const pending = new Set<string>(), post = vi.fn(async () => {});
  let resolve!: (value: unknown[]) => void;
  const list = vi.fn(() => new Promise<unknown[]>(r => { resolve = r; }));
  const first = respondOnce(pending, "que-a", list, post);
  await expect(respondOnce(pending, "que-a", list, post)).resolves.toBe(false);
  resolve([{ id: "que-a" }]); await expect(first).resolves.toBe(true); expect(post).toHaveBeenCalledTimes(1);
  await expect(respondOnce(pending, "que-a", async () => [], post)).resolves.toBe(false);
  expect(post).toHaveBeenCalledTimes(1);
});

it("treats a not-found response after pending precheck as already answered", async () => {
  const error = Object.assign(new Error("already answered"), { status: 404 });
  await expect(respondOnce(new Set(), "que-race", async () => [{ id: "que-race" }], async () => { throw error; })).resolves.toBe(false);
});
it("retains the model ID provided by the server instead of replacing it with an object key", () => {
  expect(availableModels({ all: [{ id: "configured", models: { alias: { id: "actual-model", name: "회사" } } }], connected: ["configured"] })[0]!.id).toBe("actual-model");
});

it("recognizes quoted file references with spaces without reading them as local paths", async () => {
  const { activeMention, replaceMention } = await import("../src/sidepanel/workbench-state");
  expect(activeMention('읽어줘 @"한글 폴더/서류')).toBe("한글 폴더/서류");
  expect(replaceMention('읽어줘 @"한글 폴더/서류', "")).toBe("읽어줘 ");
  expect(activeMention("읽어줘 @src/")).toBe("src/");
});

it("keeps session errors visible even when no assistant message was created", () => {
  let state = workbenchReducer(initialWorkbench, { type: "event", event: { id: "evt-failed", type: "session.error", properties: { sessionID: "ses-a", error: { name: "APIError", data: { message: "모델 한도에 도달했습니다." } } } } });
  expect(state.errors["ses-a"]).toBe("모델 한도에 도달했습니다.");
  state = workbenchReducer(state, { type: "event", event: { id: "evt-retry", type: "session.status", properties: { sessionID: "ses-a", status: { type: "busy" } } } });
  expect(state.errors["ses-a"]).toBeUndefined();
});

it("does not fabricate an assistant message from session metadata events", () => {
  const state = workbenchReducer(initialWorkbench, { type: "event", event: { id: "evt-session-meta", type: "session.updated", properties: { sessionID: "ses-one", info: { id: "ses-one", title: "합성 세션" } } } });
  expect(state.messages).toEqual({});
});

it("keeps no event history of its own: the stream client drops a replayed delta before the reducer", async () => {
  const delta = { id: "evt-one", type: "message.part.delta", data: { sessionID: "ses-a", messageID: "msg-a", partID: "prt-a", field: "text", delta: " 끝" } };
  const controller = new AbortController(), wire = `data: ${JSON.stringify(delta)}\n\n`;
  // The server sends the same event again after each reconnect.
  const fetcher = vi.fn(async () => new Response(wire + wire, { headers: { "content-type": "text/event-stream" } }));
  let state = workbenchReducer(initialWorkbench, { type: "messages", sessionID: "ses-a", messages: [{ info: { id: "msg-a", sessionID: "ses-a", role: "assistant" }, parts: [{ id: "prt-a", messageID: "msg-a", sessionID: "ses-a", type: "text", text: "시작" }] }] });
  let connections = 0;
  await new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/fixture", apiVersion: "v2" }, fetcher, { retryDelayMs: 0 })
    .events(event => { state = workbenchReducer(state, { type: "event", event }); }, online => { if (online && ++connections === 3) controller.abort(); }, controller.signal);
  expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(state.messages["ses-a"]![0]!.parts[0]!.text).toBe("시작 끝");
  expect(state).not.toHaveProperty("seen");
  expect(initialWorkbench).not.toHaveProperty("seen");
});

it("keeps the code and retry class of a failed Bridge request", async () => {
  const { bridgeRequest, BridgeRequestError, codeOf } = await import("../src/sidepanel/workbench-state");
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ ok: false, error: { code: "BROWSER_DISCONNECTED", message: "Bridge is not connected", retry: "safe" } })) } });
  try {
    const error = await bridgeRequest("profile.list").catch(value => value);
    expect(error).toBeInstanceOf(BridgeRequestError);
    expect(error).toMatchObject({ message: "Bridge is not connected", code: "BROWSER_DISCONNECTED", retry: "safe" });
    expect(codeOf(error)).toBe("BROWSER_DISCONNECTED");
    expect(codeOf(new Error("Failed to fetch"))).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});

it("forget clears stale statuses, errors, questions and permissions for the deleted session", () => {
  let state: typeof initialWorkbench = {
    ...initialWorkbench,
    messages: { s1: [{ info: { id: "m1" }, parts: [] }], s2: [] },
    statuses: { s1: { type: "busy" }, s2: { type: "idle" } },
    errors: { s1: "failed", s2: "ok" },
    questions: [{ id: "q1", sessionID: "s1" }, { id: "q2", sessionID: "s2" }],
    permissions: [{ id: "p1", sessionID: "s1" }, { id: "p2", sessionID: "s2" }],
  };
  state = workbenchReducer(state, { type: "forget", sessionID: "s1" });
  expect(state.messages.s1).toBeUndefined();
  expect(state.statuses.s1).toBeUndefined();
  expect(state.errors.s1).toBeUndefined();
  expect(state.questions.map(q => q.id)).toEqual(["q2"]);
  expect(state.permissions.map(p => p.id)).toEqual(["p2"]);
});

it("ignores malformed message.updated without info", () => {
  const next = workbenchReducer(initialWorkbench, { type: "event", event: { type: "message.updated", properties: { sessionID: "s1", messageID: "m1" } } });
  expect(next.messages.s1).toBeUndefined();
});

it("applies batched delta events in a single events dispatch", () => {
  const next = workbenchReducer(initialWorkbench, {
    type: "events",
    events: [
      { type: "message.part.delta", properties: { sessionID: "s1", messageID: "m1", partID: "p1", field: "text", delta: "안녕" } },
      { type: "message.part.delta", properties: { sessionID: "s1", messageID: "m1", partID: "p1", field: "text", delta: "하세요" } },
    ],
  });
  expect(next.messages.s1?.[0]?.parts[0]?.text).toBe("안녕하세요");
});

it("themeTokens returns a cached object for repeated calls", async () => {
  const { themeTokens } = await import("../src/theme/themes");
  expect(themeTokens("mocha")).toBe(themeTokens("mocha"));
  expect(themeTokens("latte")).toBe(themeTokens("latte"));
});

it("shows a v2 shell command live from the nested session.shell.* event shape", () => {
  const shell = { id: "sh_1", status: "running", command: "echo hi", cwd: "/w", metadata: { background: true }, time: { started: 1 } };
  let state = workbenchReducer(initialWorkbench, { type: "event", event: { id: "evt_s1", created: 10, type: "session.shell.started", properties: { sessionID: "ses-v2", shell } } });
  expect(state.messages["ses-v2"]).toHaveLength(1);
  expect(state.messages["ses-v2"]![0]!.parts[0]).toMatchObject({ type: "tool", tool: "bash", callID: "sh_1", state: { status: "running", input: { command: "echo hi" }, title: "echo hi" } });
  expect(state.messages["ses-v2"]![0]!.info.time?.completed).toBeUndefined();
  state = workbenchReducer(state, { type: "event", event: { id: "evt_s2", created: 20, type: "session.shell.ended", properties: { sessionID: "ses-v2", shell: { ...shell, status: "exited", exit: 0 }, output: { output: "hi\n", cursor: 3, size: 3, truncated: false } } } });
  expect(state.messages["ses-v2"]).toHaveLength(1);
  expect(state.messages["ses-v2"]![0]!.parts[0]!.state).toMatchObject({ status: "completed", output: "hi\n" });
  expect(state.messages["ses-v2"]![0]!.info.time.completed).toBe(20);

  const failed = workbenchReducer(initialWorkbench, { type: "event", event: { id: "evt_s3", created: 30, type: "session.shell.ended", properties: { sessionID: "ses-v2", shell: { ...shell, id: "sh_2", status: "exited", exit: 2 }, output: { output: "" } } } });
  expect(failed.messages["ses-v2"]![0]!.parts[0]!.state).toMatchObject({ status: "error" });
  expect(String(failed.messages["ses-v2"]![0]!.parts[0]!.state.error)).toContain("코드 2");
});
it("updates the shell card already loaded from the server instead of adding a second one", () => {
  const loaded = { info: { id: "msg_shell", sessionID: "ses-v2", role: "assistant", v2Type: "shell" }, parts: [{ id: "msg_shell:shell", callID: "sh_1", sessionID: "ses-v2", messageID: "msg_shell", type: "tool", tool: "bash", state: { status: "running", input: { command: "sleep 1" }, output: "", title: "sleep 1" } }] };
  let state = workbenchReducer(initialWorkbench, { type: "messages", sessionID: "ses-v2", messages: [loaded] });
  state = workbenchReducer(state, { type: "event", event: { id: "evt_s4", created: 40, type: "session.shell.ended", properties: { sessionID: "ses-v2", shell: { id: "sh_1", status: "exited", command: "sleep 1", exit: 0 }, output: { output: "done" } } } });
  expect(state.messages["ses-v2"]).toHaveLength(1);
  expect(state.messages["ses-v2"]![0]!.info.id).toBe("msg_shell");
  expect(state.messages["ses-v2"]![0]!.parts[0]!.state).toMatchObject({ status: "completed", output: "done" });
});
it("keeps the status and the other pending list when one pending list cannot be read", async () => {
  const boom = new Error("pending questions unavailable");
  const read = await readPendingAndStatuses({
    listPendingQuestions: async () => { throw boom; },
    listPendingPermissions: async () => [{ id: "per-1", sessionID: "ses-a" }],
    getSessionStatuses: async () => ({ "ses-a": { type: "busy" } }),
  });
  expect(read.questions).toBeUndefined();
  expect(read.permissions).toEqual([{ id: "per-1", sessionID: "ses-a" }]);
  expect(read.statuses).toEqual({ "ses-a": { type: "busy" } });
  expect(read.error).toBe(boom);
  const whole = await readPendingAndStatuses({ listPendingQuestions: async () => [], listPendingPermissions: async () => [], getSessionStatuses: async () => ({}) });
  expect(whole).toEqual({ questions: [], permissions: [], statuses: {} });

  // A list that could not be read leaves the requests already on screen alone.
  let state = workbenchReducer(initialWorkbench, { type: "pending", questions: [{ id: "q-1", sessionID: "ses-a" }], permissions: [] });
  state = workbenchReducer(state, { type: "pending", questions: read.questions, permissions: read.permissions });
  expect(state.questions.map((item: any) => item.id)).toEqual(["q-1"]);
  expect(state.permissions.map((item: any) => item.id)).toEqual(["per-1"]);
});
it("reloads as many session pages as were loaded, so sessions shown by \"more\" survive a refresh", async () => {
  const pages: Record<string, { sessions: any[]; nextCursor: string | null; hasMore: boolean }> = {
    first: { sessions: [{ id: "s1" }, { id: "s2" }], nextCursor: "c2", hasMore: true },
    c2: { sessions: [{ id: "s2" }, { id: "s3" }], nextCursor: "c3", hasMore: true },
    c3: { sessions: [{ id: "s4" }], nextCursor: null, hasMore: false },
  };
  const asked: (string | undefined)[] = [];
  const list = async (cursor?: string) => { asked.push(cursor); return pages[cursor ?? "first"]!; };
  const two = await loadSessionPages(list, 2);
  expect(asked).toEqual([undefined, "c2"]);
  expect(two.sessions.map(session => session.id)).toEqual(["s1", "s2", "s3"]);
  expect(two).toMatchObject({ nextCursor: "c3", hasMore: true });
  asked.length = 0;
  // Asking for more pages than exist stops at the last one.
  const all = await loadSessionPages(list, 9);
  expect(asked).toEqual([undefined, "c2", "c3"]);
  expect(all.sessions.map(session => session.id)).toEqual(["s1", "s2", "s3", "s4"]);
  expect(all).toMatchObject({ nextCursor: null, hasMore: false });
  asked.length = 0;
  expect((await loadSessionPages(list, 1)).sessions).toHaveLength(2);
  expect(asked).toEqual([undefined]);
});

it("labels the user message a command sent from the panel produced, without guessing from the text", () => {
  // Real v2 /command (2.4.5, 2.5.1): the server ignores the client message ID and stores only the expanded template.
  const before = [{ info: { id: "msg_old", sessionID: "s", role: "user", time: { created: 10 } }, parts: [{ id: "t0", type: "text", text: "이전 질문" }] }];
  const sent = [{ messageID: "msg_client", name: "hello", arguments: "world", before: commandBaseline(before), after: commandAnchor(before) }];
  const after = [...before,
    { info: { id: "msg_server", sessionID: "s", role: "user", time: { created: 20 } }, parts: [{ id: "t1", type: "text", text: "Say hello to world" }] },
    { info: { id: "msg_next", sessionID: "s", role: "user", time: { created: 30 } }, parts: [{ id: "t2", type: "text", text: "/hello 처럼 보이는 일반 질문" }] }];
  expect([...commandMessageLabels(sent, after)]).toEqual([["msg_server", "/hello world"]]);
  // v1 keeps the client message ID: the exact message is labelled.
  const v1 = [...before, { info: { id: "msg_client", sessionID: "s", role: "user", time: { created: 20 } }, parts: [] }];
  expect([...commandMessageLabels(sent, v1)]).toEqual([["msg_client", "/hello world"]]);
  // Nothing new yet: no label.
  expect(commandMessageLabels(sent, before).size).toBe(0);
  // An older page loaded later goes in front: its user messages are new to the baseline but never the command's.
  const olderPage = [{ info: { id: "msg_older", sessionID: "s", role: "user", time: { created: 1 } }, parts: [{ id: "t9", type: "text", text: "아주 오래된 질문" }] }];
  expect([...commandMessageLabels(sent, [...olderPage, ...after])]).toEqual([["msg_server", "/hello world"]]);
  // The anchor left the list (e.g. reverted): nothing proves which message the command made.
  expect(commandMessageLabels(sent, after.slice(1)).size).toBe(0);
});

it("links an operation to the session the Bridge names, when this runtime knows that session", () => {
  // A Code Mode script's attach result never reaches the panel: the published session is the only link.
  const operations = [{ id: "op-mine", sessionId: "ses-known" }, { id: "op-elsewhere", sessionId: "ses-foreign" }, { id: "op-plain" }, { id: "op-odd", sessionId: 7 }];
  expect(publishedBindings(operations, id => id === "ses-known")).toEqual({ "op-mine": "ses-known" });
  expect(publishedBindings(undefined, () => true)).toEqual({});
});
