import { createHmac, webcrypto } from "node:crypto";
import { BridgeConnection, compareVersions, type ConnStatus, type ConnDeps } from "../src/background/bridge-connection";
import { makeOk, makeErr, parseEnvelope } from "../src/protocol/envelope";

class FakeWs {
  static last: FakeWs;
  sent: string[] = [];
  readyState = 0;
  onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  constructor(public url: string) { FakeWs.last = this; }
  send(t: string) { this.sent.push(t); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  reply(env: unknown) { this.onmessage?.({ data: JSON.stringify(env) }); }
}

function setup(store: Record<string, unknown> = { pairingToken: "tok", clientId: "cli-1" }, overrides: Partial<ConnDeps> = {}) {
  vi.useFakeTimers();
  vi.stubGlobal("crypto", webcrypto);
  const statuses: ConnStatus[] = [];
  const requests: string[] = [];
  const onDisconnect = vi.fn();
  const conn = new BridgeConnection({
    WebSocketImpl: FakeWs as unknown as typeof WebSocket,
    storage: { get: async (k: string) => store[k], set: async (k: string, v: unknown) => { store[k] = v; } },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimer: (id) => clearTimeout(id),
    onRequest: async (req) => { requests.push(req.method); return { echoed: req.method }; },
    onStatus: (s) => statuses.push(s),
    onDisconnect,
    ...overrides,
  });
  return { conn, statuses, store, requests, onDisconnect };
}

describe("BridgeConnection", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("sends auth.hello first and never puts the token in the URL", async () => {
    const { conn } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    expect(FakeWs.last.url).toBe("ws://127.0.0.1:4317/extension");
    FakeWs.last.open();
    const hello = parseEnvelope(FakeWs.last.sent[0]!);
    expect(hello.type === "req" && hello.method).toBe("auth.hello");
    expect(hello.type === "req" && hello.params).toMatchObject({ authVersion: 1, role: "extension", clientId: "cli-1" });
    expect(hello.type === "req" && hello.params).not.toHaveProperty("token");
    expect(FakeWs.last.url).not.toContain("tok");
  });

  it("announces itself without a token but never accepts an uninvited token", async () => {
    const { conn, store, statuses } = setup({ clientId: "cli-1" });
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    expect(statuses.at(-1)?.state).toBe("unpaired");
    const ping = FakeWs.last; ping.open();
    const request = parseEnvelope(ping.sent[0]!);
    expect(request.type === "req" && request.method).toBe("pair.request");
    expect((request as any).params).not.toHaveProperty("code");
    ping.reply(makeOk((request as any).id, { token: "a".repeat(64) }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.pairingToken).toBeUndefined();
  });

  it("pairs with the code the installer shows and then authenticates", async () => {
    const { conn, store } = setup({ clientId: "cli-1" });
    const pairing = conn.pairWithCode("123456");
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last; ws.open();
    const request = parseEnvelope(ws.sent[0]!);
    expect((request as any).params).toEqual({ clientId: "cli-1", code: "123456" });
    ws.reply(makeOk((request as any).id, { token: "b".repeat(64) }));
    await pairing;
    expect(store.pairingToken).toBe("b".repeat(64));
    expect(store.repairPending).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    FakeWs.last.open();
    expect(parseEnvelope(FakeWs.last.sent[0]!)).toMatchObject({ method: "auth.hello" });
  });

  it("keeps a live connection intact when the same token is paired again", async () => {
    const token = "d".repeat(64);
    const { conn, store } = setup({ clientId: "cli-1", pairingToken: token });
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const live = FakeWs.last; live.open();
    await finishAuthentication(live, { authVersion: 1, selected: true }, token);
    await vi.advanceTimersByTimeAsync(0);
    const timers = vi.getTimerCount();
    const pairing = conn.pairWithCode("123456");
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last; ws.open();
    ws.reply(makeOk((parseEnvelope(ws.sent[0]!) as any).id, { token }));
    await pairing;
    await vi.advanceTimersByTimeAsync(0);
    expect(store.repairPending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(timers); // The heartbeat of the live connection is still armed.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(live.sent.map(parseEnvelope).some(env => env.type === "req" && env.method === "heartbeat")).toBe(true);
  });

  it("keeps the heartbeat of a live connection when a reconnect is scheduled", async () => {
    const token = "d".repeat(64);
    const { conn, store } = setup({ clientId: "cli-1", pairingToken: token });
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const live = FakeWs.last; live.open();
    await finishAuthentication(live, { authVersion: 1, selected: true }, token);
    await vi.advanceTimersByTimeAsync(0);
    const pairing = conn.pairWithCode("123456");
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last; ws.open();
    // A different token schedules a reconnect; that must replace only a pending reconnect timer.
    ws.reply(makeOk((parseEnvelope(ws.sent[0]!) as any).id, { token: "e".repeat(64) }));
    await pairing;
    expect(store.pairingToken).toBe("e".repeat(64));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(live.sent.map(parseEnvelope).some(env => env.type === "req" && env.method === "heartbeat")).toBe(true);
  });

  it("still times out a code pairing when the announcement poll reschedules meanwhile", async () => {
    const { conn } = setup({ clientId: "cli-1" });
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const announcement = FakeWs.last;
    let outcome: unknown = "pending";
    void conn.pairWithCode("123456").catch(error => { outcome = error; });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWs.last).not.toBe(announcement);
    // The announcement socket closes and schedules the next poll while the code request is unanswered.
    announcement.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(outcome).toMatchObject({ code: "TIMEOUT" });
  });

  it("reports a wrong pairing code without storing anything", async () => {
    const { conn, store } = setup({ clientId: "cli-1" });
    const pairing = conn.pairWithCode("000000");
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last; ws.open();
    ws.reply(makeErr((parseEnvelope(ws.sent[0]!) as any).id, { code: "AUTH_FAILED", message: "The pairing code is incorrect.", retry: "never" }));
    await expect(pairing).rejects.toThrow("pairing code is incorrect");
    expect(store.pairingToken).toBeUndefined();
  });

  it("does not store a token that arrives after the connection was stopped", async () => {
    const { conn, store } = setup({ clientId: "cli-1" });
    const pairing = conn.pairWithCode("123456").catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last; ws.open();
    const id = (parseEnvelope(ws.sent[0]!) as any).id;
    conn.stop();
    ws.reply(makeOk(id, { token: "c".repeat(64) }));
    await pairing;
    expect(store.pairingToken).toBeUndefined();
  });

  it("keeps asking every few seconds while no pairing window is open", async () => {
    const { conn } = setup({ clientId: "cli-1" });
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const first = FakeWs.last; first.open();
    first.reply(makeErr((parseEnvelope(first.sent[0]!) as any).id, { code: "AUTH_REQUIRED", message: "closed", retry: "never" }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(FakeWs.last).not.toBe(first);
    FakeWs.last.open();
    expect(parseEnvelope(FakeWs.last.sent[0]!)).toMatchObject({ method: "pair.request" });
  });

  it("does not retry after AUTH_FAILED", async () => {
    const { conn, statuses } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const ws = FakeWs.last;
    ws.open();
    const hello = parseEnvelope(ws.sent[0]!);
    ws.reply(makeErr(hello.type === "req" ? hello.id : "", { code: "AUTH_FAILED", message: "bad", retry: "never" }));
    ws.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWs.last).toBe(ws);
    expect(statuses.at(-1)?.state).toBe("auth_failed");
  });

  it("reconnects with backoff after an unexpected close", async () => {
    const { conn } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const first = FakeWs.last;
    first.open();
    first.close();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWs.last).not.toBe(first);
  });

  it("answers bridge requests through onRequest", async () => {
    const { conn } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const ws = FakeWs.last;
    ws.open();
    await finishAuthentication(ws);
    ws.reply({ v: 1, type: "req", id: "r1", method: "browser.tabs.list", params: {} });
    // Flush promises only; running timers would also fire the 20s heartbeat and bury the response.
    await vi.advanceTimersByTimeAsync(0);
    const res = ws.sent.map((t) => parseEnvelope(t)).find((e) => e.type === "res" && e.id === "r1");
    expect(res).toMatchObject({ type: "res", id: "r1", ok: true, result: { echoed: "browser.tabs.list" } });
  });

  it("closes and reconnects when heartbeat gets no answer", async () => {
    const { conn } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const ws = FakeWs.last;
    ws.open();
    await finishAuthentication(ws);
    await vi.advanceTimersByTimeAsync(20_000 + 10_000 + 1_000 + 1);
    expect(FakeWs.last).not.toBe(ws);
  });

  it("does not execute commands that arrive before auth.hello is acknowledged", async () => {
    const { conn, requests } = setup();
    conn.start();
    await vi.runOnlyPendingTimersAsync();
    const ws = FakeWs.last;
    ws.open();
    ws.reply({ v: 1, type: "req", id: "early", method: "browser.click", params: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([]);
    const refusal = ws.sent.map((t) => parseEnvelope(t)).find((e) => e.type === "res" && e.id === "early");
    expect(refusal).toMatchObject({ ok: false, error: { code: "AUTH_REQUIRED" } });
    // once the hello is acknowledged the same kind of command is served
    await finishAuthentication(ws);
    await vi.advanceTimersByTimeAsync(0);
    ws.reply({ v: 1, type: "req", id: "late", method: "browser.click", params: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual(["browser.click"]);
  });
});


function nodeProof(side: string, params: Record<string, unknown>, serverNonce: string, token = "tok") {
  return createHmac("sha256", token).update(JSON.stringify([
    "agent-browser-auth-v1", side, params.role, params.clientId, params.clientNonce, serverNonce, params.repair,
  ])).digest("hex");
}

async function finishAuthentication(ws: FakeWs, ack: Record<string, unknown> = { authVersion: 1, selected: true }, token = "tok") {
  const hello = parseEnvelope(ws.sent[0]!);
  if (hello.type !== "req") throw new Error("Expected hello request");
  const serverNonce = "22".repeat(32);
  ws.reply(makeOk(hello.id, { authVersion: 1, serverNonce, serverProof: nodeProof("server", hello.params, serverNonce, token) }));
  await vi.waitFor(() => expect(ws.sent.map(parseEnvelope).some((req) => req.type === "req" && req.method === "auth.prove")).toBe(true));
  const prove = ws.sent.map(parseEnvelope).find((req) => req.type === "req" && req.method === "auth.prove");
  if (prove?.type !== "req") throw new Error("Expected client proof");
  expect(prove.params).toEqual({ authVersion: 1, proof: nodeProof("client", hello.params, serverNonce, token) });
  ws.reply(makeOk(prove.id, ack));
}

async function authenticatedWith(conn: BridgeConnection, ack: Record<string, unknown>) {
  conn.start();
  await vi.advanceTimersByTimeAsync(0);
  const ws = FakeWs.last;
  ws.open();
  await finishAuthentication(ws, ack);
  await vi.advanceTimersByTimeAsync(0);
  return ws;
}

async function authenticated(conn: BridgeConnection) {
  conn.start();
  await vi.advanceTimersByTimeAsync(0);
  const ws = FakeWs.last;
  ws.open();
  await finishAuthentication(ws);
  return ws;
}

describe("BridgeConnection lifecycle", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("reports the manifest version in auth.hello and still completes the mutual proof", async () => {
    const { conn, statuses } = setup({ pairingToken: "tok", clientId: "cli-1" }, { extensionVersion: "0.4.1" });
    await authenticatedWith(conn, { authVersion: 1 });
    const hello = parseEnvelope(FakeWs.last.sent[0]!);
    expect(hello.type === "req" && hello.params.clientVersion).toBe("0.4.1");
    expect(statuses.at(-1)).toEqual({ state: "connected" });
  });

  it("reloads at most once per newer Bridge version", async () => {
    const reload = vi.fn();
    const { conn, store } = setup({ pairingToken: "tok", clientId: "cli-1" }, { extensionVersion: "0.1.11", reload });
    await authenticatedWith(conn, { authVersion: 1, serverVersion: "0.1.12" });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(store.reloadedForBridge).toBe("0.1.12");
    conn.stop();
    await authenticatedWith(conn, { authVersion: 1, serverVersion: "0.1.12" });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("never reloads for an equal or older Bridge", async () => {
    const reload = vi.fn();
    const { conn } = setup({ pairingToken: "tok", clientId: "cli-1" }, { extensionVersion: "0.1.11", reload });
    await authenticatedWith(conn, { authVersion: 1, serverVersion: "0.1.11" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("compares release versions numerically", () => {
    expect(compareVersions("0.1.12", "0.1.11")).toBeGreaterThan(0);
    expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("0.1.11", "0.1.11")).toBe(0);
    expect(compareVersions("0.2.0-beta", "0.2.0")).toBe(0);
  });

  it.each(["close", "stop"] as const)("rejects pending panel requests on %s and notifies once", async (action) => {
    const { conn, onDisconnect } = setup();
    const ws = await authenticated(conn);
    const result = conn.request("status.get", {}).catch((error: unknown) => error);
    if (action === "stop") conn.stop(); else ws.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject({ code: "BROWSER_DISCONNECTED" });
    expect(conn.status().state).toBe("disconnected");
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    ws.onclose?.();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("times out unanswered panel requests without disconnecting a healthy socket", async () => {
    const { conn } = setup();
    const ws = await authenticated(conn);
    const result = conn.request("status.get", {}).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await Promise.race([result, Promise.resolve("still pending")])).toMatchObject({ code: "TIMEOUT" });
    expect(ws.readyState).toBe(1);
    expect(conn.status().state).toBe("connected");
  });

  it.each([false, true])("reconnects if the socket never completes authentication (open=%s)", async (open) => {
    const { conn } = setup();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    if (open) ws.open();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(ws.readyState).toBe(3);
    expect(FakeWs.last).not.toBe(ws);
  });

  it("sends tab.closed only while authenticated", async () => {
    const { conn } = setup();
    expect(conn.sendEvent("tab.closed", { tabId: 7 })).toBe(false);
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    ws.open();
    expect(conn.sendEvent("tab.closed", { tabId: 7 })).toBe(false);
    await finishAuthentication(ws);
    expect(conn.sendEvent("tab.closed", { tabId: 7 })).toBe(true);
    expect(parseEnvelope(ws.sent.at(-1)!)).toEqual({ v: 1, type: "evt", event: "tab.closed", data: { tabId: 7 } });
    conn.stop();
    expect(conn.sendEvent("tab.closed", { tabId: 7 })).toBe(false);
  });

  it("ignores old socket replies, events, commands, open and close callbacks", async () => {
    const onEvent = vi.fn();
    const { conn, requests, onDisconnect } = setup(undefined, { onEvent });
    const old = await authenticated(conn);
    conn.stop();
    const current = await authenticated(conn);
    const request = conn.request("status.get", {});
    const outbound = parseEnvelope(current.sent.at(-1)!);
    const id = outbound.type === "req" ? outbound.id : "";
    let settled = false;
    void request.then(() => { settled = true; });
    old.open();
    old.reply(makeOk(id, { obsolete: true }));
    old.reply({ v: 1, type: "evt", event: "status.changed", data: {} });
    old.reply({ v: 1, type: "req", id: "stale", method: "browser.click", params: {} });
    old.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(requests).toEqual([]);
    expect(onEvent).not.toHaveBeenCalled();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(conn.status().state).toBe("connected");
    current.reply(makeOk(id, { current: true }));
    await expect(request).resolves.toEqual({ current: true });
    expect(old.sent).toHaveLength(2);
  });

  it("does not open a socket after stop during asynchronous storage reads", async () => {
    let release!: (value: unknown) => void;
    const previous = FakeWs.last;
    const { conn } = setup(undefined, { storage: { get: (key) => key === "pairingToken" ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(key === "clientId" ? "cli-1" : undefined), set: async () => {} } });
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    conn.stop();
    release("tok");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWs.last).toBe(previous);
    expect(conn.status().state).toBe("disconnected");
  });

  it("drops asynchronous browser results after stop even if close notification is delayed", async () => {
    let finish!: (value: unknown) => void;
    const { conn } = setup(undefined, { onRequest: () => new Promise((resolve) => { finish = resolve; }) });
    const ws = await authenticated(conn);
    ws.reply({ v: 1, type: "req", id: "running", method: "browser.wait", params: {} });
    ws.close = () => {}; // A close event need not be synchronous.
    conn.stop();
    finish({ done: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.sent.map(parseEnvelope).some((env) => env.type === "res" && env.id === "running")).toBe(false);
  });

  it("clears request deadlines on response and preserves structured server errors", async () => {
    const { conn } = setup();
    const ws = await authenticated(conn);
    const result = conn.request("operation.abort", {}).catch((error: unknown) => error);
    const req = parseEnvelope(ws.sent.at(-1)!);
    ws.reply(makeErr(req.type === "req" ? req.id : "", { code: "OPERATION_INVALID", message: "expired operation", retry: "never", details: { reason: "expired" } }));
    expect(await result).toMatchObject({ code: "OPERATION_INVALID", message: "expired operation", retry: "never", details: { reason: "expired" } });
    expect(vi.getTimerCount()).toBe(1); // Only the next heartbeat remains.
    conn.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects pending requests and reconnects after a synchronous send failure", async () => {
    const { conn, onDisconnect } = setup();
    const ws = await authenticated(conn);
    ws.send = () => { throw new Error("socket failed"); };
    await expect(conn.request("status.get", {})).rejects.toMatchObject({ code: "BROWSER_DISCONNECTED" });
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(ws.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWs.last).not.toBe(ws);
  });

  it("does not create duplicate sockets while storage is still loading", async () => {
    let release!: (value: unknown) => void;
    const get = vi.fn((key: string): Promise<unknown> => key === "pairingToken"
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve(key === "clientId" ? "cli-1" : undefined));
    const { conn } = setup(undefined, { storage: { get, set: async () => {} } });
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    conn.ensure();
    conn.ensure();
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    release("tok");
    await vi.advanceTimersByTimeAsync(0);
    expect(conn.status().state).toBe("connecting");
    conn.stop();
  });

});


describe("BridgeConnection mutual authentication", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("does not disclose a token or run browser commands for a squatting legacy server", async () => {
    const { conn, requests } = setup();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    ws.open();
    const hello = parseEnvelope(ws.sent[0]!);
    expect(hello.type === "req" && hello.params).not.toHaveProperty("token");
    ws.reply(makeOk(hello.type === "req" ? hello.id : "", { selected: true }));
    ws.reply({ v: 1, type: "req", id: "attack", method: "browser.click", params: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([]);
    expect(conn.status().state).toBe("auth_failed");
    expect(ws.readyState).toBe(3);
  });

  it("rejects an invalid server proof without sending a client proof", async () => {
    const { conn } = setup();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    ws.open();
    const hello = parseEnvelope(ws.sent[0]!);
    ws.reply(makeOk(hello.type === "req" ? hello.id : "", { authVersion: 1, serverNonce: "11".repeat(32), serverProof: "00".repeat(32) }));
    await vi.waitFor(() => expect(conn.status().state).toBe("auth_failed"));
    expect(ws.sent).toHaveLength(1);
    expect(ws.readyState).toBe(3);
  });

  it("does not execute requests until the verified client proof is acknowledged", async () => {
    const { conn, requests } = setup();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    ws.open();
    const hello = parseEnvelope(ws.sent[0]!);
    if (hello.type !== "req") throw new Error("Expected hello");
    const serverNonce = "22".repeat(32);
    ws.reply(makeOk(hello.id, { authVersion: 1, serverNonce, serverProof: nodeProof("server", hello.params, serverNonce) }));
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    ws.reply({ v: 1, type: "req", id: "too-early", method: "browser.click", params: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([]);
    expect(conn.status().state).toBe("connecting");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.readyState).toBe(3);
  });

  it("rejects a valid server proof replayed for a fresh client nonce", async () => {
    const { conn } = setup();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const old = FakeWs.last;
    old.open();
    const previous = parseEnvelope(old.sent[0]!);
    if (previous.type !== "req") throw new Error("Expected hello");
    const serverNonce = "22".repeat(32);
    const capturedProof = nodeProof("server", previous.params, serverNonce);
    conn.stop();
    conn.start();
    await vi.advanceTimersByTimeAsync(0);
    const ws = FakeWs.last;
    ws.open();
    const current = parseEnvelope(ws.sent[0]!);
    if (current.type !== "req") throw new Error("Expected hello");
    expect(current.params.clientNonce).not.toBe(previous.params.clientNonce);
    ws.reply(makeOk(current.id, { authVersion: 1, serverNonce, serverProof: capturedProof }));
    await vi.waitFor(() => expect(conn.status().state).toBe("auth_failed"));
    expect(ws.sent).toHaveLength(1);
  });

});

describe("management request deadlines", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  async function withHeartbeat() {
    const { conn } = setup();
    const ws = await authenticated(conn);
    const original = ws.send.bind(ws);
    ws.send = text => {
      original(text);
      const message = parseEnvelope(text);
      if (message.type === "req" && message.method === "heartbeat") ws.reply(makeOk(message.id, {}));
    };
    return { conn, ws };
  }
  it.each([["runtime.status", 60000], ["runtime.ensure", 150000], ["doctor.run", 120000], ["runtime.stop", 60000], ["profile.discover", 40000], ["profile.save", 30000], ["profile.delete", 60000]] as const)("allows %s its startup/management deadline", async (method, deadline) => {
    const { conn } = await withHeartbeat();
    let outcome: unknown;
    const pending = conn.request(method, { profileId: "fixture" }).then(value => { outcome = value; }, error => { outcome = error; });
    await vi.advanceTimersByTimeAsync(deadline - 1); expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1); await pending; expect(outcome).toMatchObject({ code: "TIMEOUT" }); conn.stop();
  });
  it.each(["runtime.stop", "profile.delete"])("accepts a late %s result without repeating the request", async method => {
    const { conn, ws } = await withHeartbeat();
    const result = method === "runtime.stop" ? { stopped: true } : { deleted: true };
    const pending = conn.request(method, { profileId: "fixture" }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(35_000);
    const requests = ws.sent.map(text => parseEnvelope(text)).filter(r => r.type === "req" && r.method === method);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    if (request.type !== "req") throw new Error("Expected management request");
    ws.reply(makeOk(request.id, result));
    expect(await pending).toEqual(result);
    conn.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejects a pending runtime startup immediately when its transport closes", async () => {
    const { conn } = setup(); const ws = await authenticated(conn);
    const pending = expect(conn.request("runtime.ensure", { profileId: "fixture" })).rejects.toMatchObject({ code: "BROWSER_DISCONNECTED" });
    ws.close(); await pending; conn.stop(); expect(vi.getTimerCount()).toBe(0);
  });
});
