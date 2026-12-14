import { debugReads } from "../src/background/debug-reads";
import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import { normalizeProviderCatalog } from "../src/agents/opencode-v2/normalize";
import { completedRequest } from "../src/sidepanel/request-target";
import type { DebuggerApi } from "../src/background/trusted-input";

function sseStream(chunks: string[]) {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

it("serializes debugReads start() enable calls and disables domains on reset()", async () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome/130.0.0.0" });
  try {
  const sent: Array<{ tabId: number; method: string }> = [];
  let releaseEnable!: () => void;
  const enableGate = new Promise<void>(resolve => { releaseEnable = resolve; });
  const raw: DebuggerApi = {
    attach: vi.fn(async () => {}),
    detach: vi.fn(async () => {}),
    send: vi.fn(async (tabId: number, method: string) => {
      sent.push({ tabId, method });
      if (method === "Runtime.enable") await enableGate;
      return {} as any;
    }) as DebuggerApi["send"],
    onDetach: () => () => {},
    onEvent: () => () => {},
    attachedTabs: async () => [],
  };
  const reads = debugReads(raw, () => true, async () => true);
  // attach triggers start(7) asynchronously; an immediate handle call must wait for the same enable promise.
  await reads.api.attach(7);
  const controller = new AbortController();
  let resolved = false;
  const handlePromise = reads.handle({ v: 1, type: "req", id: "r1", method: "browser.extract", params: { tabId: 7, kind: "console" } }, controller.signal).then(res => {
    resolved = true;
    return res;
  });
  await new Promise(r => setTimeout(r, 15));
  expect(resolved).toBe(false);
  releaseEnable();
  await handlePromise;
  expect(sent.filter(s => s.method === "Runtime.enable")).toHaveLength(1);

  reads.reset();
  const disableMethods = sent.map(s => s.method);
  expect(disableMethods).toContain("Runtime.releaseObjectGroup");
  expect(disableMethods).toContain("Runtime.disable");
  expect(disableMethods).toContain("Log.disable");
  expect(disableMethods).toContain("Network.disable");
  } finally { vi.unstubAllGlobals(); }
});

it("isolates onEvent errors from healthy v2 SSE transport and cancels non-SSE response bodies", async () => {
  const cancelled = vi.fn(async () => {});
  const badBody = new ReadableStream({ cancel: cancelled });
  const controller = new AbortController();
  const seen: string[] = [];
  let attempt = 0;
  const fetcher = vi.fn(async () => {
    attempt++;
    if (attempt === 1) return new Response(badBody, { status: 200, headers: { "content-type": "text/html" } });
    return sseStream([
      `data: ${JSON.stringify({ id: "e1", type: "session.execution.started", data: { sessionID: "s1" } })}\n\n`,
      `data: ${JSON.stringify({ id: "e2", type: "session.execution.succeeded", data: { sessionID: "s1" } })}\n\n`,
    ]);
  });
  const client = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher, { retryDelayMs: 5 });
  await client.events(ev => {
    seen.push(ev.type);
    if (ev.type === "session.execution.started") throw new Error("consumer boom");
    if (ev.type === "session.execution.succeeded") controller.abort();
  }, () => {}, controller.signal);
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(seen).toEqual(["session.execution.started", "session.execution.succeeded"]);
  expect(attempt).toBe(2);
});

it("handles invalid released timestamps in normalizeProviderCatalog without throwing", () => {
  const catalog = normalizeProviderCatalog(
    [{ id: "p1", name: "Provider", configured: true, connected: true } as any],
    [
      { id: "m-bad", providerID: "p1", name: "Bad Date", time: { released: "not-a-date" } } as any,
      { id: "m-huge", providerID: "p1", name: "Overflow Date", time: { released: 1e20 } } as any,
      { id: "m-ok", providerID: "p1", name: "Valid", time: { released: Date.UTC(2026, 11, 1) } } as any,
    ],
  );
  expect(catalog.all[0]!.models["m-bad"]!.release_date).toBe("");
  expect(catalog.all[0]!.models["m-huge"]!.release_date).toBe("");
  expect(catalog.all[0]!.models["m-ok"]!.release_date).toBe("2026-12-01");
});

it("recognizes completed v2 turns even when the user message scrolled past the 200-entry slice", () => {
  const lease = { messageId: "msg_u_old", sessionId: "ses_1", createdAt: 10_000 };
  const messages = [
    { info: { id: "msg_a201", sessionID: "ses_1", role: "assistant", parentID: "", time: { created: 12_000, completed: 12_500 }, finish: "stop", turnIdle: { outcome: "completed", at: 12_600 } }, parts: [] },
  ];
  expect(completedRequest(lease, messages, { idle: true })).toBe(true);
  // Must not claim completion for an idle marker from before this lease was created.
  const stale = [
    { info: { id: "msg_prev", sessionID: "ses_1", role: "assistant", parentID: "", time: { created: 1_000, completed: 2_000 }, finish: "stop", turnIdle: { outcome: "completed", at: 2_100 } }, parts: [] },
  ];
  expect(completedRequest(lease, stale, { idle: true })).toBe(false);
});
