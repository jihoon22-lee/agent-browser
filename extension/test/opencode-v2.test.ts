import { describe, expect, it, vi } from "vitest";
import { createAgentClient } from "../src/agents/factory";
import { computeUsage } from "../src/agents/usage";
import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import { normalizeMessages, normalizeProviderCatalog, parsePartialToolInput } from "../src/agents/opencode-v2/normalize";
import { initialWorkbench, workbenchReducer } from "../src/sidepanel/workbench-state";
import { nestedToolCalls } from "../src/sidepanel/tool-names";

function jsonResponse(body: unknown, status = 200, contentType = "application/json"): Response {
  return new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "content-type": contentType },
  });
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("OpenCodeV2Adapter & normalization", () => {
  it("uses /api/* with location[directory], detects capabilities, and normalizes provider catalog", async () => {
    const seen: Array<{ method: string; url: string; body?: any }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      seen.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const parsed = new URL(url);
      if (parsed.pathname === "/openapi.json") {
        return jsonResponse({
          paths: {
            "/api/experimental/session/{sessionID}/log": {},
            "/api/experimental/session/{sessionID}/instructions/entries/{key}": {},
            "/api/experimental/job": {},
            "/api/form": {},
            "/api/session/{sessionID}/form/{formID}/reply": {},
            "/api/session/{sessionID}/inbox": {},
            "/api/permission/saved": {},
            "/api/vcs": {},
            "/api/vcs/status": {},
          },
        });
      }
      if (parsed.pathname === "/api/provider") {
        return jsonResponse({ data: [{ id: "opencode", name: "OpenCode Zen", activation: "enabled", package: "@opencode/zen" }] });
      }
      if (parsed.pathname === "/api/model") {
        return jsonResponse({
          data: [
            {
              id: "opencode/big-pickle",
              modelID: "big-pickle",
              providerID: "opencode",
              name: "Big Pickle",
              capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
              variants: [{ id: "high" }],
              time: { released: 1700000000000 },
              cost: [],
              status: "active",
              enabled: true,
              limit: { context: 128000, output: 8192 },
            },
            {
              id: "opencode/old",
              modelID: "old",
              providerID: "opencode",
              name: "Deprecated",
              capabilities: { tools: false, input: ["text"], output: ["text"] },
              variants: [],
              time: { released: 1600000000000 },
              cost: [],
              status: "deprecated",
              enabled: true,
              limit: { context: 8000, output: 1000 },
            },
          ],
        });
      }
      if (parsed.pathname === "/api/model/default") {
        return jsonResponse({ data: { id: "opencode/big-pickle", modelID: "big-pickle", providerID: "opencode" } });
      }
      if (parsed.pathname === "/api/mcp") {
        return jsonResponse({ data: [{ name: "browser", status: { status: "connected" } }] });
      }
      return jsonResponse({ data: [] });
    });

    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work/dir", password: "pw", apiVersion: "v2" }, fetcher);
    expect(client.apiVersion).toBe("v2");
    const caps = await client.detectCapabilities();
    expect(caps.durableLog).toBe(true);
    expect(caps.instructions).toBe(true);
    expect(caps.forms).toBe(true);
    expect(caps.vcs).toBe(true);

    const catalog = await client.getProviderCatalog();
    expect(catalog.connected).toEqual(["opencode"]);
    expect(Object.keys(catalog.all[0]!.models)).toEqual(["big-pickle"]);
    expect(catalog.all[0]!.models["big-pickle"]!.capabilities.input.image).toBe(true);
    expect(catalog.all[0]!.models["big-pickle"]!.capabilities.toolcall).toBe(true);
    expect(catalog.all[0]!.models["big-pickle"]!.variants).toEqual({ high: {} });
    expect(catalog.default).toEqual({ opencode: "big-pickle" });

    const mcp = await client.getMcpStatus();
    expect(mcp).toEqual({ browser: { status: "connected" } });
    expect(seen.some(c => c.url.includes("location%5Bdirectory%5D=%2Fwork%2Fdir"))).toBe(true);
  });

  it("switches model/agent, injects keyed instructions, and falls back to synthetic when instructions endpoint is unavailable", async () => {
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    let failInstructions = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const parsed = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: parsed.pathname, body });
      if (parsed.pathname.includes("/instructions/entries/") && failInstructions) {
        return jsonResponse({ message: "Not found" }, 404);
      }
      return jsonResponse({ data: {} });
    });

    const client = new OpenCodeV2Adapter(
      { baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { instructions: true } },
      fetcher,
    );
    await client.sendPrompt("ses_1", {
      messageID: "msg_1",
      text: "hello",
      model: { providerID: "opencode", modelID: "big-pickle", variant: "high" },
      agent: "build",
      instructions: [{ key: "agent-browser-request", value: "req=1" }],
      files: [{ type: "file", mime: "image/png", filename: "shot.png", url: "data:image/png;base64,AA==" }],
      delivery: "steer",
      metadata: { source: "a2ui" },
    });

    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      "POST /api/session/ses_1/model",
      "POST /api/session/ses_1/agent",
      "PUT /api/experimental/session/ses_1/instructions/entries/agent-browser-request",
      "POST /api/session/ses_1/prompt",
    ]);
    expect(calls[3]!.body).toMatchObject({
      id: "msg_1",
      text: "hello",
      delivery: "steer",
      metadata: { source: "a2ui" },
      files: [{ uri: "data:image/png;base64,AA==", name: "shot.png", source: { type: "inline" } }],
    });

    // Second send with same model/agent skips redundant switch calls, and falls back to /synthetic when instructions fails.
    calls.length = 0;
    failInstructions = true;
    await client.sendPrompt("ses_1", {
      messageID: "msg_2",
      text: "follow up",
      model: { providerID: "opencode", modelID: "big-pickle", variant: "high" },
      agent: "build",
      instructions: [{ key: "agent-browser-a2ui", value: "a2ui guide" }],
    });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      "PUT /api/experimental/session/ses_1/instructions/entries/agent-browser-a2ui",
      "POST /api/session/ses_1/synthetic",
      "POST /api/session/ses_1/prompt",
    ]);
    expect(calls[1]!.body).toMatchObject({ text: "a2ui guide", description: "agent-browser-a2ui", resume: false });
  });

  it("normalizes v2 messages, partial tool input, usage/compaction, forms, and permissions", () => {
    expect(parsePartialToolInput('{"url":"https://example.test/page","act')).toEqual({ url: "https://example.test/page" });

    const messages = normalizeMessages("ses_1", [
      { id: "msg_u1", type: "user", time: { created: 100 }, text: "search" },
      {
        id: "msg_a1",
        type: "assistant",
        time: { created: 110, firstToken: 150, completed: 300 },
        agent: "build",
        model: { providerID: "opencode", id: "big-pickle" },
        tokens: { input: 100, output: 40, reasoning: 10, cache: { read: 20, write: 5 } },
        cost: 0.002,
        content: [
          { type: "reasoning", text: "thinking...", time: { created: 110, completed: 140 } },
          {
            type: "tool",
            id: "call_1",
            name: "browser_tabs",
            state: { status: "completed", input: { action: "attach" }, content: [{ type: "text", text: '{"ok":true,"tool":"browser_tabs","operationId":"op_1"}' }] },
            time: { created: 150, ran: 155, completed: 210 },
          },
          { type: "text", text: "Done." },
        ],
      },
      {
        id: "msg_c1",
        type: "compaction",
        time: { created: 400, completed: 450 },
        status: "completed",
        reason: "manual",
        text: "Summary",
      },
    ]);

    expect(messages).toHaveLength(3);
    expect(messages[1]!.info.parentID).toBe("msg_u1");
    expect(messages[1]!.parts.map(p => p.type)).toEqual(["reasoning", "tool", "text"]);
    expect(messages[1]!.parts[1]!.state.output).toContain("op_1");

    const catalog = normalizeProviderCatalog([], [{
      id: "opencode/big-pickle", modelID: "big-pickle", providerID: "opencode", name: "Big Pickle",
      capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [], time: { released: 0 },
      cost: [], status: "active", enabled: true, limit: { context: 100000, output: 4000 },
    }]);
    const usage = computeUsage(messages as any, catalog.all[0]!.models["big-pickle"], "ses_1");
    expect(usage.session?.total).toBe(175);
    expect(usage.compaction).toBe("completed");
    expect(usage.context.tokens).toBeNull();
  });

  it("reduces full v2 SSE event stream including streaming tool inputs, progress, forms, permissions, and compaction", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async () => sseResponse([
      ": heartbeat\n\n",
      `data: ${JSON.stringify({ id: "e1", type: "server.connected", data: { stream: "s1" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e2", created: 1000, type: "session.execution.started", data: { sessionID: "ses_1" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e3", created: 1010, type: "session.step.started", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", agent: "build", model: { providerID: "opencode", id: "m1" }, started: 1010 } })}\n\n`,
      `data: ${JSON.stringify({ id: "e4", created: 1050, type: "session.step.first-token", data: { sessionID: "ses_1", assistantMessageID: "msg_a1" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e5", created: 1060, type: "session.tool.input.started", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "t1", name: "browser_batch" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e6", created: 1070, type: "session.tool.input.delta", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "t1", delta: '{"url":"https://a.test"}' } })}\n\n`,
      `data: ${JSON.stringify({ id: "e7", created: 1080, type: "session.tool.called", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "t1", input: { url: "https://a.test" }, executed: true } })}\n\n`,
      `data: ${JSON.stringify({ id: "e8", created: 1090, type: "session.tool.progress", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "t1", metadata: { step: 2, total: 5 } } })}\n\n`,
      `data: ${JSON.stringify({ id: "e9", created: 1120, type: "session.tool.success", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "t1", content: [{ type: "text", text: "ok" }], executed: true } })}\n\n`,
      `data: ${JSON.stringify({ id: "e10", created: 1130, type: "session.text.delta", data: { sessionID: "ses_1", assistantMessageID: "msg_a1", ordinal: 0, delta: "결과입니다" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e11", created: 1140, type: "form.created", data: { form: { id: "frm_1", sessionID: "ses_1", title: "확인", fields: [{ key: "ok", type: "boolean" }] } } })}\n\n`,
      `data: ${JSON.stringify({ id: "e12", created: 1150, type: "permission.asked", data: { id: "per_1", sessionID: "ses_1", action: "bash", resources: ["ls"], save: ["bash:*"] } })}\n\n`,
      `data: ${JSON.stringify({ id: "e13", created: 1200, type: "session.execution.succeeded", data: { sessionID: "ses_1" } })}\n\n`,
    ]));

    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher, { retryDelayMs: 10 });
    let state = initialWorkbench;
    await client.events(
      event => {
        state = workbenchReducer(state, { type: "event", event });
        if (event.type === "session.execution.succeeded") controller.abort();
      },
      () => {},
      controller.signal,
    );

    expect(state.statuses.ses_1).toEqual({ type: "idle" });
    const msg = state.messages.ses_1?.[0];
    expect(msg?.info.time.firstToken).toBe(1050);
    const tool = msg?.parts.find(p => p.type === "tool");
    expect(tool?.state.status).toBe("completed");
    expect(tool?.state.progress).toEqual({ step: 2, total: 5 });
    expect(tool?.state.output).toBe("ok");
    const text = msg?.parts.find(p => p.type === "text");
    expect(text?.text).toBe("결과입니다");
    expect(state.questions[0]).toMatchObject({ id: "frm_1", kind: "form", title: "확인" });
    expect(state.permissions[0]).toMatchObject({ id: "per_1", permission: "bash", patterns: ["ls"], always: ["bash:*"] });

    state = workbenchReducer(state, { type: "event", event: { type: "form.replied", properties: { id: "frm_1", sessionID: "ses_1" } } });
    expect(state.questions).toEqual([]);
  });

  it("reduces v2 inbox, job, and durable log replay events cleanly", async () => {
    let state = initialWorkbench;
    state = workbenchReducer(state, {
      type: "event",
      event: {
        type: "session.inbox.enqueued",
        properties: {
          sessionID: "ses_1",
          inboxID: "inb_1",
          item: { type: "user", payload: { text: "방향 수정" }, delivery: "steer" },
        },
      },
    });
    expect(state.inbox.ses_1).toEqual([expect.objectContaining({ id: "inb_1", text: "방향 수정", delivery: "steer" })]);

    state = workbenchReducer(state, {
      type: "event",
      event: { type: "session.inbox.delivery.changed", properties: { sessionID: "ses_1", inboxID: "inb_1", delivery: "queue" } },
    });
    expect(state.inbox.ses_1?.[0]?.delivery).toBe("queue");

    state = workbenchReducer(state, {
      type: "event",
      event: { type: "session.inbox.cancelled", properties: { sessionID: "ses_1", inboxID: "inb_1" } },
    });
    expect(state.inbox.ses_1).toEqual([]);

    state = workbenchReducer(state, {
      type: "event",
      event: {
        type: "experimental.job.updated",
        properties: { info: { id: "job_1", sessionID: "ses_1", kind: "shell", status: "running", title: "cargo test" } },
      },
    });
    expect(state.jobs.ses_1).toEqual([expect.objectContaining({ id: "job_1", status: "running" })]);

    state = workbenchReducer(state, { type: "forget", sessionID: "ses_1" });
    expect(state.inbox.ses_1).toBeUndefined();
    expect(state.jobs.ses_1).toBeUndefined();

    // Durable log follow replay + log.synced callback
    const controller = new AbortController();
    const logFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      expect(u.pathname).toBe("/api/experimental/session/ses_1/log");
      expect(u.searchParams.get("after")).toBe("5");
      expect(u.searchParams.get("follow")).toBe("true");
      return sseResponse([
        `data: ${JSON.stringify({ id: "e6", type: "session.execution.started", durable: { aggregateID: "ses_1", seq: 6, version: 1 }, data: { sessionID: "ses_1" } })}\n\n`,
        `data: ${JSON.stringify({ id: "sync", type: "log.synced", data: { seq: 6 } })}\n\n`,
      ]);
    });
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, logFetcher);
    const replayed: string[] = [];
    let syncedSeq = -1;
    await client.followSessionLog(
      "ses_1",
      5,
      ev => replayed.push(ev.type),
      seq => { syncedSeq = seq; controller.abort(); },
      controller.signal,
    );
    expect(replayed).toEqual(["session.execution.started"]);
    expect(syncedSeq).toBe(6);

    // Real v2.4.5 GET /api/vcs returns Vcs.Branch object `{ current?, default? }` (or `{}` in non-git dirs)
    const nonGitClient = new OpenCodeV2Adapter(
      { baseUrl: "http://127.0.0.1:4096", directory: "/tmp/no-git", apiVersion: "v2" },
      vi.fn(async (u: RequestInfo | URL) =>
        String(u).includes("/api/vcs/status") ? jsonResponse({ data: [] }) : jsonResponse({ data: { branch: {} } }),
      ),
    );
    expect(await nonGitClient.getVcsInfo()).toBeNull();

    const gitClient = new OpenCodeV2Adapter(
      { baseUrl: "http://127.0.0.1:4096", directory: "/repo", apiVersion: "v2" },
      vi.fn(async (u: RequestInfo | URL) =>
        String(u).includes("/api/vcs/status")
          ? jsonResponse({ data: [{ path: "a.ts", status: "modified" }] })
          : jsonResponse({ data: { provider: "git", branch: { current: "feat/v2", default: "main" } } }),
      ),
    );
    expect(await gitClient.getVcsInfo()).toEqual({ branch: "feat/v2", defaultBranch: "main", status: [{ path: "a.ts", status: "modified" }] });
  });

  it("asks the server for root sessions only, so child sessions do not use up the page", async () => {
    const seen: URL[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      seen.push(new URL(String(input)));
      return jsonResponse({ data: [{ id: "ses_root", title: "root", time: { created: 1, updated: 2 } }], cursor: { next: "cur_2" } });
    });
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher);
    const first = await client.listSessions({ limit: 50 });
    expect(seen[0]!.pathname).toBe("/api/session");
    expect(seen[0]!.searchParams.get("parentID")).toBe("null");
    expect(seen[0]!.searchParams.get("directory")).toBe("/w");
    expect(first).toMatchObject({ nextCursor: "cur_2", hasMore: true });
    expect(first.sessions.map(session => session.id)).toEqual(["ses_root"]);
    // The cursor carries the first page's filters; the next page still names the filter for a server that does not.
    await client.listSessions({ limit: 50, cursor: "cur_2" });
    expect(seen[1]!.searchParams.get("cursor")).toBe("cur_2");
    expect(seen[1]!.searchParams.get("parentID")).toBe("null");
  });

  it("follows cursor pagination in listChildren so >100 subagent sessions are never truncated", async () => {
    const seen: URL[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      seen.push(url);
      if (!url.searchParams.get("cursor")) {
        return jsonResponse({ data: [{ id: "ses_c1", parentID: "ses_p", title: "child 1", time: { created: 1, updated: 2 } }], cursor: { next: "100" } });
      }
      return jsonResponse({ data: [{ id: "ses_c105", parentID: "ses_p", title: "child 105", time: { created: 1, updated: 1 } }] });
    });
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher);
    const children = await client.listChildren("ses_p");
    expect(children.map(c => c.id)).toEqual(["ses_c1", "ses_c105"]);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.searchParams.get("parentID")).toBe("ses_p");
    expect(seen[1]!.searchParams.get("parentID")).toBe("ses_p");
    expect(seen[1]!.searchParams.get("cursor")).toBe("100");
  });

  it("fetches newest message window in ascending order, handles v2 idle markers & v2Type, and fixes deliverInstructions fallback", async () => {
    // 1. listMessages requests order=desc so sessions >200 messages keep the latest turns, then reverses to ascending.
    const seenUrls: string[] = [];
    const listFetcher = vi.fn(async (input: RequestInfo | URL) => {
      seenUrls.push(String(input));
      return jsonResponse({
        data: [
          { id: "msg_idle", type: "idle", outcome: "interrupted", time: { created: 500 } },
          { id: "msg_skill", type: "skill", skill: "s1", name: "a2ui", text: "", time: { created: 450 } },
          { id: "msg_a2", type: "assistant", time: { created: 400, completed: 420 }, finish: "stop", agent: "build", model: { id: "m1", providerID: "p" }, content: [{ type: "text", text: "latest" }] },
          { id: "msg_u2", type: "user", time: { created: 350 }, text: "second" },
        ],
      });
    });
    const listClient = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, listFetcher);
    const msgs = await listClient.listMessages("ses_long");
    expect(seenUrls[0]).toContain("order=desc");
    expect(msgs.map(m => m.info.id)).toEqual(["msg_u2", "msg_a2", "msg_skill"]);
    expect(msgs[1]!.info.parentID).toBe("msg_u2");
    expect(msgs[2]!.info.v2Type).toBe("skill");
    expect(msgs[2]!.info.turnIdle).toEqual({ outcome: "interrupted", at: 500 });

    // 2. deliverInstructions disables instructions ONLY on 404/405/501 (not retrying every turn), and throws on 500.
    const calls: string[] = [];
    let status = 404;
    const instrFetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input)).pathname;
      calls.push(`${init?.method ?? "GET"} ${p}`);
      if (p.includes("/instructions/entries/")) return jsonResponse({ message: "err" }, status);
      return jsonResponse({ data: {} });
    });
    const c404 = new OpenCodeV2Adapter(
      { baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { instructions: true } },
      instrFetcher,
    );
    await c404.sendPrompt("s1", { messageID: "m1", text: "hi", instructions: [{ key: "k", value: "v" }] });
    expect(c404.capabilities.instructions).toBe(false);
    calls.length = 0;
    await c404.sendPrompt("s1", { messageID: "m2", text: "hi2", instructions: [{ key: "k", value: "v" }] });
    // Should go straight to /synthetic without retrying PUT /instructions/entries/
    expect(calls).toEqual(["POST /api/session/s1/synthetic", "POST /api/session/s1/prompt"]);

    status = 500;
    const c500 = new OpenCodeV2Adapter(
      { baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { instructions: true } },
      instrFetcher,
    );
    await expect(c500.sendPrompt("s1", { messageID: "m3", text: "hi", instructions: [{ key: "k", value: "v" }] })).rejects.toThrow(/500/);
    expect(c500.capabilities.instructions).toBe(true);

    // 3. detectCapabilities retries after transient error instead of locking empty capabilities forever.
    let probeCount = 0;
    const probeFetcher = vi.fn(async () => {
      probeCount++;
      if (probeCount === 1) throw new Error("network down");
      return jsonResponse({ paths: { "/api/experimental/session/{sessionID}/log": {} } });
    });
    const probeClient = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, probeFetcher);
    expect((await probeClient.detectCapabilities()).durableLog).toBeUndefined();
    expect((await probeClient.detectCapabilities()).durableLog).toBe(true);
  });

  it("reconnects followSessionLog after clean EOF with updated afterSeq and notifies onDisconnected", async () => {
    const controller = new AbortController();
    const afterValues: string[] = [];
    let attempt = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      afterValues.push(new URL(String(input)).searchParams.get("after") ?? "");
      attempt++;
      if (attempt === 1) {
        return sseResponse([
          `data: ${JSON.stringify({ id: "e1", type: "session.execution.started", durable: { aggregateID: "s1", seq: 3, version: 1 }, data: { sessionID: "s1" } })}\n\n`,
          `data: ${JSON.stringify({ id: "sync1", type: "log.synced", data: { seq: 3 } })}\n\n`,
        ]);
      }
      return sseResponse([
        `data: ${JSON.stringify({ id: "e2", type: "session.execution.succeeded", durable: { aggregateID: "s1", seq: 4, version: 1 }, data: { sessionID: "s1" } })}\n\n`,
        `data: ${JSON.stringify({ id: "sync2", type: "log.synced", data: { seq: 4 } })}\n\n`,
      ]);
    });
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher, { retryDelayMs: 5 });
    const types: string[] = [];
    let disconnects = 0;
    await client.followSessionLog(
      "s1",
      0,
      ev => {
        types.push(ev.type);
        if (ev.type === "session.execution.succeeded") controller.abort();
      },
      () => {},
      controller.signal,
      () => { disconnects++; },
    );
    expect(afterValues).toEqual(["0", "3"]);
    expect(disconnects).toBeGreaterThanOrEqual(1);
    expect(types).toEqual(["session.execution.started", "session.execution.succeeded"]);
  });

  it.each(["cancelled", "error", "completed"])("keeps a %s job terminal across an old list and a delayed update", status => {
    const running = { id: "job", sessionID: "child", status: "running", time: { started: 10 } };
    const terminal = { ...running, status, time: { started: 10, completed: 20 } };
    const update = (info: object) => ({ type: "event", event: { type: "experimental.job.updated", properties: { info } } });
    const list = (sessionID: string, jobs: object[]) => ({ type: "jobs", sessionID, jobs });
    let state = workbenchReducer(initialWorkbench, list("parent", [running]));
    state = workbenchReducer(state, update(terminal));
    state = workbenchReducer(state, list("parent", [running]));
    state = workbenchReducer(state, list("child", [running]));
    expect(state.jobs.parent).toEqual([terminal]);
    expect(state.jobs.child).toEqual([terminal]);
    state = workbenchReducer(state, update(running));
    expect(state.jobs.parent).toEqual([terminal]);
    expect(state.jobs.child).toEqual([terminal]);

    const restarted = { ...running, time: { started: 30 } };
    state = workbenchReducer(state, update(restarted));
    state = workbenchReducer(state, update(terminal));
    expect(state.jobs.parent).toEqual([restarted]);
    expect(state.jobs.child).toEqual([restarted]);
    state = workbenchReducer(state, list("parent", []));
    expect(state.jobs.parent).toEqual([]);
  });

  it("clears running compaction on terminal events, transitions retry->busy on step.started, and updates descendant jobs", () => {
    let state = initialWorkbench;
    state = workbenchReducer(state, { type: "event", event: { type: "session.compaction.started", properties: { sessionID: "s1", reason: "auto" } } });
    expect(state.compactions.s1?.status).toBe("running");
    state = workbenchReducer(state, { type: "event", event: { type: "session.execution.interrupted", properties: { sessionID: "s1" } } });
    expect(state.compactions.s1).toBeUndefined();

    state = workbenchReducer(state, { type: "event", event: { type: "session.retry.scheduled", properties: { sessionID: "s1", attempt: 2, at: Date.now() + 5000 } } });
    expect(state.statuses.s1?.type).toBe("retry");
    state = workbenchReducer(state, { type: "event", event: { type: "session.step.started", properties: { sessionID: "s1", assistantMessageID: "a1" } } });
    expect(state.statuses.s1?.type).toBe("busy");

    // Descendant job stored under parent session updates when experimental.job.updated arrives with child sessionID.
    state = workbenchReducer(state, { type: "jobs", sessionID: "parent", jobs: [{ id: "job_child", sessionID: "child", status: "running", title: "sub" }] });
    state = workbenchReducer(state, { type: "event", event: { type: "experimental.job.updated", properties: { info: { id: "job_child", sessionID: "child", status: "completed", title: "sub" } } } });
    expect(state.jobs.parent?.[0]?.status).toBe("completed");

    // v1 non-retryable session.error transitions busy -> idle.
    state = workbenchReducer(state, { type: "event", event: { type: "session.status", properties: { sessionID: "s2", status: { type: "busy" } } } });
    state = workbenchReducer(state, { type: "event", event: { type: "session.error", properties: { sessionID: "s2", error: { data: { message: "boom", isRetryable: false } } } } });
    expect(state.statuses.s2?.type).toBe("idle");
  });

  it("pages older messages back from the newest by following cursor.next, sending only cursor and limit", async () => {
    // Real 2.4.5/2.5.1: newest page with order=desc; then cursor (never with order); the last real page
    // still carries next; the page after it is empty with both cursors null.
    const user = (n: number) => ({ id: `msg_${String(n).padStart(4, "0")}`, type: "user", time: { created: n }, text: `질문 ${n}` });
    const pages: Record<string, { data: any[]; cursor: { previous: string | null; next: string | null } }> = {
      first: { data: [user(4), user(3)], cursor: { previous: "p1", next: "c1" } },
      c1: { data: [user(2), user(1)], cursor: { previous: "p2", next: "c2" } },
      c2: { data: [], cursor: { previous: null, next: null } },
    };
    const queries: Array<Record<string, string>> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const query = Object.fromEntries(new URL(String(input)).searchParams);
      queries.push(query);
      return jsonResponse(pages[query.cursor ?? "first"]);
    });
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work", apiVersion: "v2" }, fetcher);
    const newest = await client.listMessagesPage!("ses_1", { limit: 2 });
    expect(newest.messages.map(m => m.info.id)).toEqual(["msg_0003", "msg_0004"]);
    expect(newest.older).toBe("c1");
    const older = await client.listMessagesPage!("ses_1", { cursor: "c1", limit: 2 });
    expect(older.messages.map(m => m.info.id)).toEqual(["msg_0001", "msg_0002"]);
    expect(older.older).toBe("c2");
    const end = await client.listMessagesPage!("ses_1", { cursor: "c2", limit: 2 });
    expect(end).toEqual({ messages: [], older: null });
    expect(queries).toEqual([{ order: "desc", limit: "2" }, { cursor: "c1", limit: "2" }, { cursor: "c2", limit: "2" }]);
    // A short page is the oldest one: no further request is offered.
    pages.first = { data: [user(1)], cursor: { previous: "p1", next: "c9" } };
    expect((await client.listMessagesPage!("ses_1", { limit: 2 })).older).toBeNull();
    // The server takes 1-200 per page; the default page is the largest.
    queries.length = 0;
    await client.listMessagesPage!("ses_1", { limit: 500 });
    await client.listMessagesPage!("ses_1");
    expect(queries.map(q => q.limit)).toEqual(["200", "200"]);
  });

  it("keeps loaded older pages across the newest-page refresh, and resets them when the window moved past", () => {
    const msg = (id: string) => ({ info: { id, sessionID: "s", role: "user", time: { created: 1 } }, parts: [] });
    let state = workbenchReducer(initialWorkbench, { type: "messages", sessionID: "s", messages: [msg("m3"), msg("m4")], older: "c1" });
    expect(state.history.s).toMatchObject({ cursor: "c1", paged: false });
    state = workbenchReducer(state, { type: "older-messages", sessionID: "s", messages: [msg("m1"), msg("m2"), msg("m3")], cursor: "c2" });
    expect(state.messages.s!.map(m => m.info.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(state.history.s).toMatchObject({ cursor: "c2", paged: true });
    // The newest window moved forward by one message: the held older part stays, the deeper cursor too.
    state = workbenchReducer(state, { type: "messages", sessionID: "s", messages: [msg("m4"), msg("m5")], older: "c-new" });
    expect(state.messages.s!.map(m => m.info.id)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(state.history.s).toMatchObject({ cursor: "c2", paged: true });
    // An empty older page ends the history.
    state = workbenchReducer(state, { type: "older-messages", sessionID: "s", messages: [], cursor: null });
    expect(state.history.s).toMatchObject({ cursor: null, paged: true, ended: true });
    // The window no longer meets what is held (e.g. a long gap): start over from the snapshot.
    state = workbenchReducer(state, { type: "messages", sessionID: "s", messages: [msg("m9")], older: "c9" });
    expect(state.messages.s!.map(m => m.info.id)).toEqual(["m9"]);
    expect(state.history.s).toMatchObject({ cursor: "c9", paged: false });
    // v1 (no paging): a snapshot is the whole list, as before.
    state = workbenchReducer(state, { type: "messages", sessionID: "v1", messages: [msg("a"), msg("b")] });
    state = workbenchReducer(state, { type: "messages", sessionID: "v1", messages: [msg("b")] });
    expect(state.messages.v1!.map(m => m.info.id)).toEqual(["b"]);
    expect(state.history.v1).toBeUndefined();
  });

  describe("artifacts the server has turned off", () => {
    const forbidden = () => jsonResponse({ _tag: "ForbiddenError", message: "Artifacts are disabled; set experimental.artifacts in config" }, 403);
    const make = (respond: () => Response | Promise<Response>) => {
      const calls: string[] = [];
      const fetcher = vi.fn(async (input: RequestInfo | URL) => { calls.push(new URL(String(input)).pathname); return respond(); });
      const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { artifacts: true } }, fetcher);
      return { client, calls };
    };

    it("turns the capability off after a 403 and shows nothing", async () => {
      const { client, calls } = make(forbidden);
      await expect(client.listArtifacts("s1")).resolves.toEqual([]);
      expect(client.capabilities.artifacts).toBe(false);
      expect(calls).toEqual(["/api/experimental/artifacts"]);
    });

    it("stays off when the server's spec, read afterwards, still lists the path", async () => {
      const fetcher = vi.fn(async (input: RequestInfo | URL) => new URL(String(input)).pathname === "/openapi.json"
        ? jsonResponse({ paths: { "/api/experimental/artifacts": {} } }) : forbidden());
      const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { artifacts: true } }, fetcher);
      await client.listArtifacts("s1");
      expect((await client.detectCapabilities()).artifacts).toBe(false);
    });

    it("keeps the capability on after a 500 or a network failure, which still surface as errors", async () => {
      const server = make(() => jsonResponse({ message: "boom" }, 500));
      await expect(server.client.listArtifacts("s1")).rejects.toThrow(/500/);
      expect(server.client.capabilities.artifacts).toBe(true);
      const network = make(() => { throw new TypeError("Failed to fetch"); });
      await expect(network.client.listArtifacts("s1")).rejects.toThrow(/Failed to fetch/);
      expect(network.client.capabilities.artifacts).toBe(true);
    });

    it("keeps working when the server answers 200", async () => {
      const { client } = make(() => jsonResponse({ data: [{ id: "a1" }] }));
      await expect(client.listArtifacts("s1")).resolves.toEqual([{ id: "a1" }]);
      expect(client.capabilities.artifacts).toBe(true);
    });
  });

  // Shapes measured from OpenCode 2.5.1 Code Mode (synthetic script, no model): each progress event carries
  // every call so far, and the stored part keeps the final list.
  it("keeps a Code Mode execute part's nested browser calls from the stream and from the stored message", async () => {
    const call = (tool: string, status: string, input: unknown) => ({ tool: `agentbrowser.${tool}`, status, input });
    const controller = new AbortController();
    const at = { sessionID: "ses_1", assistantMessageID: "msg_a1", id: "call_exec_1" };
    const fetcher = vi.fn(async () => sseResponse([
      `data: ${JSON.stringify({ id: "e1", created: 1000, type: "session.execution.started", data: { sessionID: "ses_1" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e2", created: 1010, type: "session.tool.input.started", data: { ...at, name: "execute" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e3", created: 1020, type: "session.tool.called", data: { ...at, input: { code: "…" }, executed: true } })}\n\n`,
      `data: ${JSON.stringify({ id: "e4", created: 1030, type: "session.tool.progress", data: { ...at, metadata: { toolCalls: [call("browser_tabs", "running", { action: "list" })] } } })}\n\n`,
      `data: ${JSON.stringify({ id: "e5", created: 1040, type: "session.tool.progress", data: { ...at, metadata: { toolCalls: [call("browser_tabs", "completed", { action: "list" }), call("browser_click", "running", { find: "Synthetic" })] } } })}\n\n`,
      `data: ${JSON.stringify({ id: "e6", created: 1050, type: "session.execution.succeeded", data: { sessionID: "ses_1" } })}\n\n`,
    ]));
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher, { retryDelayMs: 10 });
    let state = initialWorkbench;
    await client.events(event => { state = workbenchReducer(state, { type: "event", event }); if (event.type === "session.execution.succeeded") controller.abort(); }, () => {}, controller.signal);
    const live = state.messages.ses_1?.[0]?.parts.find(p => p.type === "tool");
    expect(live?.tool).toBe("execute");
    expect(nestedToolCalls(live?.state).map(c => `${c.tool}:${c.status}`)).toEqual(["agentbrowser.browser_tabs:completed", "agentbrowser.browser_click:running"]);

    const [, stored] = normalizeMessages("ses_1", [
      { id: "msg_u1", type: "user", time: { created: 100 }, text: "합성 과제" },
      { id: "msg_a1", type: "assistant", time: { created: 110, completed: 300 }, agent: "build", model: { providerID: "opencode", id: "m1" }, content: [{
        type: "tool", id: "call_exec_1", name: "execute",
        state: { status: "completed", input: { code: "…" }, content: [{ type: "text", text: '{"aOk":false}' }], metadata: { toolCalls: [call("browser_tabs", "completed", { action: "list" }), call("browser_click", "completed", { find: "Synthetic" })], truncated: false } },
        time: { created: 150, ran: 155, completed: 210 },
      }] },
    ] as any);
    const part = stored!.parts.find(p => p.type === "tool");
    expect(nestedToolCalls(part?.state).map(c => `${c.tool}:${c.status}`)).toEqual(["agentbrowser.browser_tabs:completed", "agentbrowser.browser_click:completed"]);
  });

  it("rejects path traversal and absolute paths in readFileContent before fetching", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL) => new Response("ok", { status: 200, headers: { "content-type": "text/plain" } }));
    const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher);
    for (const bad of ["../../session/123", "../secret", "a/../b", "/etc/passwd", "C:\\Windows\\win.ini", "", "a//b"]) {
      await expect(client.readFileContent(bad)).rejects.toThrow(/상대 경로/);
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(client.readFileContent("src/app.ts")).resolves.toMatchObject({ content: "ok", mimeType: "text/plain" });
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("/api/fs/read/src/app.ts");
  });
});
