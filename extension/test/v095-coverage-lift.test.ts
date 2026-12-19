// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { advancedBrowser, advancedMethod, capturePoint, validateCapture } from "../src/background/advanced-browser";
import { OpenCodeV2Adapter, parseV2Sse } from "../src/agents/opencode-v2/client";
import { doctorRows } from "../src/options/DoctorChecks";
import type { ChromeApi } from "../src/background/chrome-api";
import type { DebuggerApi, TrustedInput } from "../src/background/trusted-input";
import type { Req } from "../src/protocol/envelope";

vi.mock("../src/agents/opencode-v1/capabilities", () => ({
  advancedAvailable: () => true,
}));

function req(method: string, params: Record<string, unknown> = {}, id = "r1"): Req {
  return { v: 1, id, type: "req", method, params };
}

function makeAdvancedHarness() {
  const eventListeners: Array<(tabId: number, method: string, params: Record<string, unknown>) => void> = [];
  const detachListeners: Array<(tabId: number, reason: string) => void> = [];
  let attached = true;
  let pixelByte = 42;
  let geom = { scrollX: 0, scrollY: 0, width: 800, height: 600, scale: 1, dpr: 1 };
  const debugSend = vi.fn(async (_tabId: number, method: string, _params?: object): Promise<unknown> => {
    if (method === "Page.getLayoutMetrics") return { cssContentSize: { width: 800, height: 1200 } };
    if (method === "Page.captureScreenshot") return { data: "AAAA" };
    if (method === "Page.handleJavaScriptDialog") return {};
    return {};
  });
  const debug: DebuggerApi = {
    attach: vi.fn(async () => {}),
    detach: vi.fn(async () => {}),
    send: debugSend as DebuggerApi["send"],
    onEvent: (fn) => { eventListeners.push(fn); return () => {}; },
    onDetach: (fn) => { detachListeners.push(fn); return () => {}; },
  };
  const trusted = {
    isAttached: vi.fn(() => attached),
    click: vi.fn(async (_t: number, _x: number, _y: number, _m: string, checked?: (p?: string) => Promise<boolean>) => {
      if (checked) { await checked("prepare"); await checked("press"); await checked("release"); }
      return { ok: true };
    }),
    drag: vi.fn(async (_t: number, _f: unknown, _to: unknown, checked?: (p?: string) => Promise<boolean>) => {
      if (checked) { await checked("prepare"); await checked("continue"); }
      return { ok: true, incomplete: true };
    }),
    wheel: vi.fn(async (_t: number, _f: unknown, _dx: number, _dy: number, checked?: (p?: string) => Promise<boolean>) => {
      if (checked) await checked("prepare");
      return { ok: true, inputRecoveryRequired: true };
    }),
  } as unknown as TrustedInput;
  const api = {
    tabsGet: vi.fn(async (tabId: number) => ({ id: tabId, url: "https://example.test/page" })),
    listFrames: vi.fn(async () => [{ frameId: 0, documentId: "doc-1", url: "https://example.test/page" }]),
    inject: vi.fn(async () => {}),
    sendToFrame: vi.fn(async (_t: number, _f: unknown, msg: { action?: string }) => {
      if (msg.action === "check") return { ok: true, needsPixels: true };
      return { ok: true };
    }),
  } as unknown as ChromeApi;

  vi.stubGlobal("chrome", {
    scripting: {
      executeScript: vi.fn(async () => [{ result: { ...geom } }]),
    },
  });
  vi.stubGlobal("fetch", vi.fn(async () => ({ blob: async () => new Blob(["png"]) })));
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 800, height: 600, close: vi.fn() })));
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray([pixelByte, 0, 0, 255]) }),
      };
    }
  });

  const emit = (tabId: number, method: string, p: Record<string, unknown> = {}) => {
    for (const fn of eventListeners) fn(tabId, method, p);
  };
  const detach = (tabId: number, reason = "canceled_by_user") => {
    attached = false;
    for (const fn of detachListeners) fn(tabId, reason);
  };
  return {
    api, debug, debugSend, trusted, emit, detach,
    setAttached: (v: boolean) => { attached = v; },
    setPixel: (v: number) => { pixelByte = v; },
    setGeom: (patch: Partial<typeof geom>) => { geom = { ...geom, ...patch }; },
  };
}

describe("advanced-browser coverage lift", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("validates capture points, geometry expiration, and advancedMethod routing", () => {
    const c = {
      operationId: "op1", generation: 1, targetEpoch: 0, tabId: 1, documentId: "d1",
      scrollX: 0, scrollY: 0, width: 800, height: 600, scale: 1, dpr: 1, created: 1000,
      region: { x: 10, y: 20, width: 400, height: 300 }, imageWidth: 400, imageHeight: 300,
    };
    expect(capturePoint(c, 20, 30)).toEqual({ x: 30, y: 50 });
    expect(() => capturePoint(c, -1, 10)).toThrow(/Coordinates must be inside/);
    expect(() => validateCapture(c, { ...c, scrollY: 5 }, 2000)).toThrow(/captured screen changed/);
    expect(() => validateCapture(c, c, 40_000)).toThrow(/expired/);
    expect(advancedMethod("browser.pointer", {}, false)).toBe(true);
    expect(advancedMethod("browser.screenshot", { scope: "fullPage" }, false)).toBe(true);
    expect(advancedMethod("browser.screenshot", { scope: "viewport" }, false)).toBe(false);
    expect(advancedMethod("browser.screenshot", { scope: "viewport" }, true)).toBe(true);
  });

  it("handles screenshot viewport/fullPage/region, validation errors, and pointer click/drag/wheel", async () => {
    const h = makeAdvancedHarness();
    const adv = advancedBrowser(h.api, h.debug, h.trusted, () => true, async () => true, async () => true, () => ({ id: "op1", generation: 1, tabs: [1] }));
    const ac = new AbortController();

    // Full-page screenshot returns no captureId.
    const full = await adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1, scope: "fullPage" }), ac.signal, () => {}) as { captureId?: string; scope: string };
    expect(full.scope).toBe("fullPage");
    expect(full.captureId).toBeUndefined();

    // Invalid region & unknown scope reject.
    await expect(adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1, scope: "region", region: { x: -1, y: 0, width: 10, height: 10 } }), ac.signal, () => {}))
      .rejects.toThrow(/CSS rectangle/);
    await expect(adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1, scope: "weird" }), ac.signal, () => {}))
      .rejects.toThrow(/Unknown screenshot scope/);

    // Pinch zoom rejects.
    h.setGeom({ scale: 1.5 });
    await expect(adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1 }), ac.signal, () => {}))
      .rejects.toThrow(/pinch zoom/);
    h.setGeom({ scale: 1 });

    // Viewport capture -> pointer click succeeds and spends captureId.
    const shot = await adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1 }), ac.signal, () => {}) as { captureId: string };
    expect(shot.captureId).toBeTruthy();
    const started = vi.fn();
    const clicked = await adv.handle(req("browser.pointer", { tabId: 1, operationId: "op1", generation: 1, captureId: shot.captureId, x: 100, y: 100 }), ac.signal, started) as { executed: boolean };
    expect(clicked.executed).toBe(true);
    expect(started).toHaveBeenCalled();
    // Reusing spent captureId fails.
    await expect(adv.handle(req("browser.pointer", { tabId: 1, operationId: "op1", generation: 1, captureId: shot.captureId, x: 100, y: 100 }), ac.signal, () => {}))
      .rejects.toThrow(/expired/);

    // Region capture -> pointer wheel + drag paths.
    const shot2 = await adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1, scope: "region", region: { x: 0, y: 0, width: 400, height: 300 } }), ac.signal, () => {}) as { captureId: string };
    const wheeled = await adv.handle(req("browser.pointer", { tabId: 1, operationId: "op1", generation: 1, captureId: shot2.captureId, mode: "wheel", x: 50, y: 50, deltaY: 120 }), ac.signal, () => {}) as { verified: { inputRecoveryRequired?: boolean } };
    expect(wheeled.verified.inputRecoveryRequired).toBe(true);

    const shot3 = await adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1 }), ac.signal, () => {}) as { captureId: string };
    const dragged = await adv.handle(req("browser.pointer", { tabId: 1, operationId: "op1", generation: 1, captureId: shot3.captureId, mode: "drag", x: 10, y: 10, toX: 80, toY: 80 }), ac.signal, () => {}) as { verified: { incomplete?: boolean } };
    expect(dragged.verified.incomplete).toBe(true);

    // Pixel diff during press rejects as STALE_ELEMENT.
    const shot4 = await adv.handle(req("browser.screenshot", { tabId: 1, operationId: "op1", generation: 1 }), ac.signal, () => {}) as { captureId: string };
    let reads = 0;
    vi.stubGlobal("OffscreenCanvas", class {
      constructor(public width: number, public height: number) {}
      getContext() {
        return {
          drawImage: vi.fn(),
          getImageData: () => ({ data: new Uint8ClampedArray([reads++ === 0 ? 1 : 99, 0, 0, 255]) }),
        };
      }
    });
    await expect(adv.handle(req("browser.pointer", { tabId: 1, operationId: "op1", generation: 1, captureId: shot4.captureId, x: 50, y: 50 }), ac.signal, () => {}))
      .rejects.toMatchObject({ code: "STALE_ELEMENT" });
  });

  it("handles dialog racing, beforeunload confirmation, detach recovery, and forgetOperation", async () => {
    const h = makeAdvancedHarness();
    const adv = advancedBrowser(h.api, h.debug, h.trusted, () => true, async () => true, async () => true, () => ({ id: "op1", generation: 1, tabs: [1] }), async () => ({ required: false, pending: false }));
    const ac = new AbortController();

    // Race a work promise against a beforeunload dialog opening.
    let settleClick!: () => void;
    const raced = adv.race(req("browser.click", { tabId: 1, operationId: "op1", generation: 1 }, "click-1"), () => new Promise(resolve => { settleClick = () => resolve({ ok: true }); }));
    h.emit(1, "Page.javascriptDialogOpening", { type: "beforeunload", message: "Leave?" });
    const out = await raced as { result: { dialog: { dialogId: string }; verified: { dialogPending: boolean } } };
    expect(out.result.verified.dialogPending).toBe(true);
    const dialogId = out.result.dialog.dialogId;

    // List returns the pending dialog.
    const listed = await adv.handle(req("browser.dialog", { tabId: 1, operationId: "op1", generation: 1, action: "list" }), ac.signal, () => {}) as { dialogs: Array<{ dialogId: string }> };
    expect(listed.dialogs[0]!.dialogId).toBe(dialogId);

    // Accepting beforeunload without userConfirmed offers confirm marker when mayConfirm=true.
    await expect(adv.handle(req("browser.dialog", { tabId: 1, operationId: "op1", generation: 1, action: "respond", dialogId, accept: true, mayConfirm: true }), ac.signal, () => {}))
      .rejects.toMatchObject({ code: "FORBIDDEN_METHOD", details: { confirm: { kind: "leavePage", dialogId } } });

    // Accepting with matching userConfirmed answers it.
    settleClick();
    const answered = await adv.handle(req("browser.dialog", { tabId: 1, operationId: "op1", generation: 1, action: "respond", dialogId, accept: true, userConfirmed: { kind: "leavePage", dialogId } }), ac.signal, () => {}) as { executed: boolean };
    expect(answered.executed).toBe(true);
    h.emit(1, "Page.javascriptDialogClosed", {});
    expect(adv.pending(1)).toBeUndefined();

    // Detach orphans dialog; recover clears it once page answers input-state.
    h.emit(1, "Page.javascriptDialogOpening", { type: "confirm", message: "Sure?" });
    expect(adv.pending(1)).toBeTruthy();
    h.detach(1);
    expect(await adv.recover(1)).toBe(true);
    expect(adv.pending(1)).toBeUndefined();

    // forgetOperation and reset clean state cleanly.
    adv.forgetOperation("op1");
    adv.reset();
    expect(adv.busy(1)).toBe(false);
  });
});

describe("OpenCodeV2Adapter and DoctorChecks coverage lift", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("parses SSE events, stream failures, and oversize guards", async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("id: ev1\ndata: {\"type\":\"session.status\",\"data\":{\"status\":\"idle\"}}\n\n"));
        controller.enqueue(enc.encode("event: effect/http-api/stream/failure\ndata: oops\n\n"));
        controller.close();
      },
    });
    const gen = parseV2Sse(stream);
    const first = await gen.next();
    expect(first.value).toMatchObject({ id: "ev1", type: "session.status" });
    await expect(gen.next()).rejects.toThrow(/이벤트 스트림 오류/);
  });

  it("exercises OpenCodeV2Adapter endpoints, capability probes, file guards, and session lifecycle", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
      const path = new URL(url).pathname;
      const jsonResp = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
      if (path === "/openapi.json") {
        return jsonResp({
          paths: {
            "/api/experimental/automation": {},
            "/api/experimental/fs/write": {},
            "/api/experimental/session/{sessionID}/log": {},
            "/api/experimental/session/{sessionID}/instructions/entries/{key}": {},
            "/api/experimental/job": {},
            "/api/form": {},
            "/api/session/{sessionID}/form/{formID}/reply": {},
            "/api/session/{sessionID}/inbox": {},
            "/api/experimental/session/{sessionID}/skill": {},
            "/api/experimental/usage/limits": {},
            "/api/experimental/artifacts": {},
            "/api/permission/saved": {},
            "/api/vcs": {},
            "/api/vcs/status": {},
            "/api/session/{sessionID}/revert/stage": {},
          },
        });
      }
      if (path === "/api/provider") return jsonResp({ data: [{ id: "p1", name: "P1", activation: "connected" }] });
      if (path === "/api/model") return jsonResp({ data: [{ id: "m1", providerID: "p1", name: "M1", enabled: true }] });
      if (path === "/api/model/default") return jsonResp({ data: { id: "m1", providerID: "p1" } });
      if (path === "/api/agent") return jsonResp({ data: [{ name: "build" }] });
      if (path === "/api/command") return jsonResp({ data: [{ name: "test" }] });
      if (path === "/api/skill") return jsonResp({ data: [{ id: "sk1", name: "Skill" }] });
      if (path === "/api/mcp") return jsonResp({ data: [{ name: "browser", status: "connected" }] });
      if (path === "/api/session" && method === "GET") return jsonResp({ data: [{ id: "s1", title: "One" }], pagination: { nextCursor: null } });
      if (path === "/api/session" && method === "POST") return jsonResp({ data: { id: "s2", title: "New" } });
      if (path === "/api/session/s1" && method === "GET") return jsonResp({ data: { id: "s1", title: "One" } });
      if (path === "/api/session/s1/children") return jsonResp({ data: [] });
      if (path === "/api/session/s1/fork") return jsonResp({ data: { id: "s3", title: "Fork" } });
      if (path === "/api/session/status") return jsonResp({ data: { s1: { type: "idle" } } });
      if (path === "/api/session/s1/message") return jsonResp({ data: [], pagination: { nextCursor: null } });
      if (path === "/api/session/s1/revert") return jsonResp({ data: { reverted: true } });
      if (path === "/api/session/s1/diff") return jsonResp({ data: [{ file: "a.ts" }] });
      if (path.includes("/find")) return jsonResp({ data: ["src/a.ts"] });
      if (path === "/api/file/content") return jsonResp({ data: { content: "hello", type: "text" } });
      if (path === "/api/experimental/fs/stat") return jsonResp({ data: { exists: true } });
      if (path === "/api/experimental/fs/write") return jsonResp({ data: { path: "notes.md" } });
      if (path === "/api/form") return jsonResp({ data: [] });
      if (path.startsWith("/api/permission") && method === "GET") return jsonResp({ data: [] });
      if (path === "/api/session/s1/inbox") return jsonResp({ data: [] });
      if (path === "/api/experimental/job") return jsonResp({ data: [] });
      if (path === "/api/permission/saved") return jsonResp({ data: [] });
      if (path === "/api/vcs") return jsonResp({ data: { branch: "main" } });
      if (path === "/api/vcs/status") return jsonResp({ data: { dirty: false, files: [] } });
      if (path === "/api/experimental/usage/limits") return jsonResp({ data: { ok: true } });
      if (path === "/api/experimental/artifacts") return jsonResp({ data: [] });
      if (path === "/api/project") return jsonResp({ data: [{ id: "pr1", worktree: "/work" }] });
      if (path === "/api/experimental/automation") return jsonResp({ data: method === "POST" ? { id: "a1", name: "Auto" } : [] });
      if (path.startsWith("/api/experimental/automation/a1")) return jsonResp({ data: { id: "a1", name: "Auto" } });
      return jsonResp({ data: {} });
    });

    expect(() => new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096/sub", directory: "/work" }, fetcher)).toThrow(/origin/);
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/work", username: "u", password: "p" }, fetcher);
    await expect(client.request("GET", "/bad/path")).rejects.toThrow(/지원하지 않는/);
    await expect(client.writeProjectFile("../escape.txt", "x")).rejects.toThrow(/상대 경로/);

    const caps = await client.detectCapabilities();
    expect(caps.automation).toBe(true);
    expect(caps.fsWrite).toBe(true);
    expect(await client.detectPanelCapabilities()).toMatchObject({ automation: true });

    await client.getProviderCatalog();
    await client.getAgents();
    await client.getCommands();
    await client.getSkills();
    await client.getMcpStatus();
    await client.connectMcp("browser");
    await client.listSessions({ search: "One", limit: 10 });
    await client.getSession("s1");
    await client.listChildren("s1");
    await client.createSession({ title: "New", agent: "build", model: { providerID: "p1", modelID: "m1" } });
    await client.renameSession("s1", "Renamed");
    await client.forkSession("s1", "m1");
    await client.getSessionStatuses();
    client.syncSessionSelection("s1", { model: { providerID: "p1", modelID: "m1" }, agent: "build" });
    await client.switchModel("s1", { providerID: "p1", modelID: "m1" });
    await client.switchAgent("s1", "build");
    await client.listMessages("s1", { limit: 10 });
    await client.listMessagesPage("s1", { limit: 10 });
    await client.sendPrompt("s1", { messageID: "msg1", text: "hi", system: "sys", files: [{ type: "file", url: "data:text/plain;base64,QQ==", filename: "a.txt" }], agents: [{ name: "build" }], skills: [{ id: "sk1" }] });
    await client.sendCommand("s1", { messageID: "msg2", name: "test", arguments: "a" });
    await client.sendShell("s1", { command: "ls" });
    await client.abortSession("s1");
    await client.backgroundSession("s1");
    await client.compactSession("s1");
    await client.revertSession("s1", "m1");
    await client.commitRevert("s1");
    await client.unrevertSession("s1");
    expect(await client.getTodos()).toEqual([]);
    await client.getDiff("s1");
    await client.findFiles("a.ts");
    await client.readFileContent("src/a.ts");
    expect(await client.projectFileExists("src/a.ts")).toBe(true);
    await client.writeProjectFile("notes.md", "hi");
    await client.listPendingQuestions();
    await client.replyForm("s1", "f1", { ok: true });
    await client.replyForm("s1", "f1", null, "cancel");
    await client.listPendingPermissions();
    await client.replyPermission({ id: "perm1", sessionID: "s1" }, "once", "ok");
    await client.listInbox("s1");
    await client.updateInbox("s1", "in1", "steer");
    await client.cancelInbox("s1", "in1");
    await client.listJobs("s1");
    await client.cancelJob("j1");
    await client.listSavedPermissions("pr1");
    await client.deleteSavedPermission("sp1");
    expect(await client.getVcsInfo()).toMatchObject({ branch: "main" });
    await client.getUsageLimits();
    await client.putInstruction("s1", "k", "v");
    await client.deleteInstruction("s1", "k");
    await client.activateSkill("s1", "sk1", true);
    await client.listArtifacts("s1");
    await client.listProjects();
    await client.listAutomations();
    await client.createAutomation({ name: "Auto", sessionID: "s1", prompt: "do", trigger: { type: "cron", cron: "0 * * * *" } });
    await client.controlAutomation("a1", "pause");
    await client.deleteAutomation("a1");
    await client.deleteSession("s1");
    expect(calls.length).toBeGreaterThan(40);
  });

  it("streams v2 global events and durable session logs with deduplication and clean abort", async () => {
    const enc = new TextEncoder();
    const ac = new AbortController();
    const sse = (chunks: string[]) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    }), { status: 200, headers: { "Content-Type": "text/event-stream" } });

    const seenEvents: string[] = [];
    const conns: boolean[] = [];
    const eventClient = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/work" }, async () => {
      const resp = sse([
        "id: e1\ndata: {\"type\":\"server.connected\",\"data\":{}}\n\n",
        "id: e2\ndata: {\"type\":\"session.status\",\"data\":{\"sessionID\":\"s1\",\"status\":{\"type\":\"busy\"}}}\n\n",
        "id: e2\ndata: {\"type\":\"session.status\",\"data\":{\"sessionID\":\"s1\",\"status\":{\"type\":\"busy\"}}}\n\n",
      ]);
      setTimeout(() => ac.abort(), 5);
      return resp;
    }, { retryDelayMs: 5 });
    await eventClient.events(ev => seenEvents.push(ev.type), ok => conns.push(ok), ac.signal);
    expect(conns[0]).toBe(true);
    expect(seenEvents.length).toBe(2);

    const logAc = new AbortController();
    const synced: number[] = [];
    const logEvents: string[] = [];
    const logClient = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/work" }, async () => {
      const resp = sse([
        "data: {\"type\":\"session.status\",\"durable\":{\"seq\":4},\"data\":{\"sessionID\":\"s1\",\"status\":{\"type\":\"idle\"}}}\n\n",
        "data: {\"type\":\"log.synced\",\"data\":{\"seq\":4}}\n\n",
      ]);
      setTimeout(() => logAc.abort(), 5);
      return resp;
    }, { retryDelayMs: 5 });
    await logClient.followSessionLog("s1", 0, ev => logEvents.push(ev.type), seq => synced.push(seq), logAc.signal);
    expect(synced).toContain(4);
    expect(logEvents.length).toBeGreaterThanOrEqual(1);
  });

  it("formats profiles and apiVersion doctor checks in Korean", () => {
    const rows = doctorRows({
      ok: false,
      checks: [
        { id: "profiles", status: "error", message: "runtime.json is invalid" },
        { id: "apiVersion", profileId: "p1", status: "warning", message: "guessed v2" },
      ],
    }, [{ id: "p1", name: "기본 환경" }]);
    expect(rows[0]).toMatchObject({ label: "프로필 설정", status: "error" });
    expect(rows[1]).toMatchObject({ label: "OpenCode API 버전 · 기본 환경", status: "warning" });
  });
});

describe("advanced capture and dialog recovery", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function fixture() {
    const h = makeAdvancedHarness();
    const active = {id:"op1",generation:1,tabs:[1]};
    const input = vi.fn(async () => ({required:false,pending:false}));
    const adv = advancedBrowser(h.api,h.debug,h.trusted,() => true,async () => true,async () => true,() => active,input);
    const params = {tabId:1,operationId:"op1",generation:1};
    const signal = new AbortController().signal;
    const handle = (method:string, more:Record<string,unknown> = {}) =>
      adv.handle(req(method,{...params,...more}),signal,vi.fn());
    const ask = async (type:string) => {
      let finish!: () => void;
      const waiting = adv.race(req("browser.click",params,"click"),() => new Promise(resolve => { finish = () => resolve({}); }));
      h.emit(1,"Page.javascriptDialogOpening",{type});
      await waiting;
      finish();
      return adv.pending(1)!.dialogId;
    };
    return {h,adv,input,handle,ask};
  }

  it.each(["width","height"])("retries a read once the debugger stops changing %s", async dimension => {
    vi.useFakeTimers();
    const {h,handle} = fixture();
    let shots = 0;
    h.debugSend.mockImplementation(async (_tab,method) => {
      if (method !== "Page.captureScreenshot") return {};
      if (++shots === 1) h.setGeom({[dimension]:525});
      return {data:"AAAA"};
    });
    const result = handle("browser.screenshot");
    await vi.advanceTimersByTimeAsync(1200);
    await expect(result).resolves.toMatchObject({scope:"viewport",geometry:{[dimension]:525}});
    expect(shots).toBe(2);
  });

  it("bounds resize retries, rejects scrolling and never stores a continuously moving viewport", async () => {
    vi.useFakeTimers();
    const {h,handle} = fixture();
    let shots = 0;
    h.debugSend.mockImplementation(async (_tab,method) => {
      if (method !== "Page.captureScreenshot") return {};
      h.setGeom({width:800+(++shots)});
      return {data:"AAAA"};
    });
    const unstable = expect(handle("browser.screenshot")).rejects.toMatchObject({code:"STALE_ELEMENT"});
    await vi.advanceTimersByTimeAsync(2200);
    await unstable;
    expect(shots).toBe(4);
    h.debugSend.mockImplementation(async (_tab,method) => {
      if (method === "Page.captureScreenshot") { h.setGeom({scrollX:22}); shots++; }
      return {data:"AAAA"};
    });
    const moved = expect(handle("browser.screenshot")).rejects.toMatchObject({code:"STALE_ELEMENT"});
    await vi.advanceTimersByTimeAsync(600);
    await moved;
    expect(shots).toBe(5);
    let width = 500;
    const interval = setInterval(() => h.setGeom({width:width++}),30);
    const resizing = expect(handle("browser.screenshot")).rejects.toThrow(/resizing/);
    await vi.advanceTimersByTimeAsync(1700);
    clearInterval(interval);
    await resizing;
    expect(shots).toBe(5);
  });

  it("checks dimensions before capture and closes a decoded image that exceeds its declared bounds", async () => {
    vi.useFakeTimers();
    const {h,handle} = fixture();
    h.setGeom({dpr:5});
    const huge = expect(handle("browser.screenshot")).rejects.toMatchObject({code:"INVALID_PARAMS"});
    await vi.advanceTimersByTimeAsync(600);
    await huge;
    expect(h.debugSend.mock.calls.some(c => c[1] === "Page.captureScreenshot")).toBe(false);
    h.setGeom({dpr:1});
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap",vi.fn(async () => ({width:4000,height:3000,close})));
    const decoded = expect(handle("browser.screenshot")).rejects.toThrow(/8 million/);
    await vi.advanceTimersByTimeAsync(600);
    await decoded;
    expect(close).toHaveBeenCalledOnce();
    await expect(handle("browser.other")).rejects.toMatchObject({code:"INVALID_PARAMS"});
  });

  it("refuses a second response to uncertain dialog input and clears an already closed dialog", async () => {
    const {h,adv,ask,handle} = fixture();
    const first = await ask("confirm");
    await expect(handle("browser.dialog",{dialogId:first,accept:true,text:"unexpected"})).rejects.toMatchObject({code:"INVALID_PARAMS"});
    h.debugSend.mockRejectedValueOnce(Error("No dialog open"));
    await expect(handle("browser.dialog",{dialogId:first,accept:false})).rejects.toMatchObject({code:"STALE_ELEMENT"});
    expect(adv.pending(1)).toBeUndefined();
    const dialogId = await ask("prompt");
    await expect(handle("browser.dialog",{dialogId,accept:true,text:"x".repeat(4001)})).rejects.toMatchObject({code:"INVALID_PARAMS"});
    h.debugSend.mockRejectedValueOnce(Error("Connection lost"));
    await expect(handle("browser.dialog",{dialogId,accept:true,text:"답변"})).rejects.toMatchObject({code:"EXECUTION_UNKNOWN"});
    expect(adv.pending(1)?.state).toBe("uncertain");
    await expect(handle("browser.dialog",{dialogId,accept:true})).rejects.toMatchObject({code:"BROWSER_BUSY"});
    expect(h.debugSend).toHaveBeenCalledTimes(2);
    h.emit(1,"Page.javascriptDialogClosed");
    expect(await adv.recover(1)).toBe(true);
  });

  it("surfaces lost automatic alert replies and keeps manual responses scoped to their owner", async () => {
    const {h,adv,ask,handle} = fixture();
    h.debugSend.mockRejectedValueOnce(Error("Connection lost"));
    await ask("alert");
    expect(adv.pending(1)?.state).toBe("uncertain");
    await expect(handle("browser.screenshot")).rejects.toMatchObject({code:"BROWSER_BUSY"});
    await expect(handle("browser.dialog",{operationId:"other",action:"list"})).resolves.toEqual({dialogs:[]});
    adv.forgetOperation("op1");
    expect(adv.pending(1)).toBeUndefined();
    h.emit(2,"Page.javascriptDialogOpening",{type:"prompt"});
    expect(adv.pending(2)).toBeUndefined();
    h.emit(1,"Page.javascriptDialogOpening",{type:"prompt"});
    const dialogId = adv.pending(1)!.dialogId;
    await expect(handle("browser.dialog",{dialogId,accept:true})).rejects.toMatchObject({code:"FORBIDDEN_METHOD"});
  });

  it("reports outstanding input cleanup instead of inferring it from the dialog response", async () => {
    const {h,ask,input,handle} = fixture();
    input.mockResolvedValueOnce({required:true,pending:true}).mockRejectedValueOnce(Error("unavailable"));
    const dialogId = await ask("prompt");
    await expect(handle("browser.dialog",{dialogId,accept:true,text:"ok"})).resolves.toMatchObject({
      verified:{dialogAnswered:true,inputRecoveryRequired:true,inputCleanupPending:true,gestureIncomplete:true},
    });
    expect(h.debugSend).toHaveBeenCalledWith(1,"Page.handleJavaScriptDialog",{accept:true,promptText:"ok"});
    h.emit(1,"Page.javascriptDialogClosed");
    const other = await ask("confirm");
    await expect(handle("browser.dialog",{dialogId:other,accept:false})).resolves.toMatchObject({
      verified:{dialogAnswered:true,inputRecoveryUnknown:true},
    });
  });
});
