import { answerChallenge, authHello, AUTH_VERSION } from "../protocol/auth";
import { makeErr, makeEvt, makeOk, makeReq, parseEnvelope, ProtocolError, type Envelope, type Req, type Res } from "../protocol/envelope";

export type ConnStatus = {
  state: "unpaired" | "connecting" | "connected" | "auth_failed" | "not_paired" | "disconnected";
  detail?: string;
  retryInMs?: number;
  bridgeVersion?: string;
  extensionVersion?: string;
  versionMismatch?: boolean;
};
export interface KeyValueStore { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
export interface ConnDeps {
  WebSocketImpl: typeof WebSocket;
  storage: KeyValueStore;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  onRequest: (req: Req) => Promise<unknown>;
  onStatus: (s: ConnStatus) => void;
  onEvent?: (event: string, data: unknown) => void;
  /** Cancel browser work immediately when the current transport is lost or stopped. */
  onDisconnect?: () => void;
  /** This extension's manifest version and a reload hook: an unpacked extension loads from the
   * install folder, so reloading once after an update runs the new files. */
  extensionVersion?: string;
  reload?: () => void;
}

type Pending = { complete: (env: Res) => void; fail: (error: ProtocolError) => void };

export const DEFAULT_BRIDGE_URL = "ws://127.0.0.1:4317/extension";
const HEARTBEAT_MS = 20_000;
const RESPONSE_TIMEOUT_MS = 10_000;
const MANAGEMENT_TIMEOUT_MS: Record<string, number> = {
  "agent.create": 150_000,
  "agent.select": 150_000,
  "agent.send": 150_000,
  "agent.messages": 150_000,
  "agent.remove": 60_000,
  "runtime.status": 60_000,
  "runtime.ensure": 150_000,
  "doctor.run": 120_000,
  // Both operations wait for an owned WSL server and its keeper to stop.
  // A stalled signal and the next state read can each take 15 seconds.
  "runtime.stop": 60_000,
  "profile.delete": 60_000,
  // WSL discovery permits two read-only probes of up to 15 seconds each.
  "profile.discover": 40_000,
  "profile.save": 30_000,
  // Automation replay / batch / schedule execution can run multi-step browser_batch calls (75s+ budget).
  "playbook.run": 180_000,
  "handoff.resume": 180_000,
  "batch.runNext": 180_000,
  "schedule.runNow": 180_000,
  "watch.reportChange": 180_000,
  "batch.parseFile": 60_000,
  "batch.parseInline": 60_000,
};
const MAX_BACKOFF_MS = 30_000;
const PAIRING_POLL_MS = 3_000;

export class BridgeConnection {
  private ws?: WebSocket;
  private backoff = 1_000;
  private timers = new Set<number>();
  private reconnectTimer?: number;
  private pending = new Map<string, Pending>();
  private current: ConnStatus = { state: "disconnected" };
  private stopped = false;
  private halted = false; // auth failures wait for user action
  private connecting = false;
  private lifecycle = 0;
  private pairingSocket?: WebSocket;

  constructor(private deps: ConnDeps) {}

  status() { return this.current; }
  private setStatus(s: ConnStatus) { this.current = s; this.deps.onStatus(s); }

  start() {
    if (this.ws || this.connecting) this.stop();
    this.stopped = false;
    this.halted = false;
    this.schedule(0);
  }
  stop() {
    this.stopped = true;
    this.lifecycle += 1;
    this.connecting = false;
    this.clearTimers();
    this.pairingSocket?.close(); this.pairingSocket = undefined;
    const ws = this.ws;
    if (ws) this.closeSocket(ws);
    this.setStatus({ state: "disconnected" });
  }

  private pairingBackoff = PAIRING_POLL_MS;
  private lastDetail: string | undefined;

  /** Called from alarms/startup: reconnect unless connected or waiting for re-pairing. */
  ensure() {
    if (this.stopped || this.halted || this.connecting) return;
    if (this.ws && this.ws.readyState > 1) {
      this.closeSocket(this.ws);
      return;
    }
    if (!this.ws) this.schedule(0);
  }

  private clearTimers() { for (const t of this.timers) this.deps.clearTimer(t); this.timers.clear(); this.reconnectTimer = undefined; }
  private cancelTimer(id: number) { this.deps.clearTimer(id); this.timers.delete(id); }
  private later(fn: () => void, ms: number) {
    const id = this.deps.setTimer(() => { this.timers.delete(id); fn(); }, ms);
    this.timers.add(id);
    return id;
  }
  /** Replaces only a pending reconnect: heartbeat, request and pairing deadlines keep running. */
  private schedule(ms: number) {
    if (this.reconnectTimer !== undefined) this.cancelTimer(this.reconnectTimer);
    const id = this.later(() => { if (this.reconnectTimer === id) this.reconnectTimer = undefined; void this.connect(); }, ms);
    this.reconnectTimer = id;
  }

  private async connect() {
    if (this.stopped || this.halted || this.connecting || this.ws) return;
    this.connecting = true;
    const lifecycle = this.lifecycle;
    const valid = () => lifecycle === this.lifecycle && !this.stopped;
    try {
      const token = (await this.deps.storage.get("pairingToken")) as string | undefined;
      if (!valid()) return;
      const url = ((await this.deps.storage.get("bridgeUrl")) as string | undefined) ?? DEFAULT_BRIDGE_URL;
      if (!valid()) return;
      let clientId = (await this.deps.storage.get("clientId")) as string | undefined;
      if (!valid()) return;
      if (!clientId) { clientId = `cli-${crypto.randomUUID()}`; await this.deps.storage.set("clientId", clientId); }
      if (!valid()) return;
      if (!token) { this.setStatus({ state: "unpaired" }); this.requestPairing(url, clientId, lifecycle); return; }
      this.pairingBackoff = PAIRING_POLL_MS;
      const repair = Boolean(await this.deps.storage.get("repairPending"));
      if (!valid()) return;
      this.setStatus({ state: "connecting" });
      const ws = new this.deps.WebSocketImpl(url);
      this.ws = ws;
      // Bound the entire connect/hello phase, including sockets that never open.
      const authDeadline = this.later(() => this.closeSocket(ws), RESPONSE_TIMEOUT_MS);
      ws.onopen = () => {
        if (this.ws !== ws || this.stopped) return;
        const helloParams = authHello(clientId!, repair, this.deps.extensionVersion ?? "unknown");
        const hello = makeReq("auth.hello", helloParams);
        this.pending.set(hello.id, {
          fail: () => {},
          complete: (res) => {
            if (!res.ok) { this.authRejected(ws, res); return; }
            void answerChallenge(token, helloParams, res.result).then((proof) => {
              if (this.ws !== ws || this.stopped || ws.readyState !== 1) return;
              const prove = makeReq("auth.prove", { authVersion: AUTH_VERSION, proof });
              this.pending.set(prove.id, {
                fail: () => {},
                complete: (ack) => {
                  if (!ack.ok) { this.authRejected(ws, ack); return; }
                  if ((ack.result as { authVersion?: number } | undefined)?.authVersion !== AUTH_VERSION) {
                    this.authFailed(ws, "Bridge did not acknowledge mutual authentication v1");
                    return;
                  }
                  this.cancelTimer(authDeadline);
                  this.backoff = 1_000;
                  if (repair) void this.deps.storage.set("repairPending", false);
                  const ackResult = ack.result as { bridgeVersion?: unknown; serverVersion?: unknown } | undefined;
                  const bridgeVersion = typeof ackResult?.bridgeVersion === "string"
                    ? ackResult.bridgeVersion
                    : typeof ackResult?.serverVersion === "string"
                      ? ackResult.serverVersion
                      : undefined;
                  const extensionVersion = this.deps.extensionVersion;
                  const versionMismatch = Boolean(
                    bridgeVersion &&
                    extensionVersion &&
                    extensionVersion !== "unknown" &&
                    compareVersions(bridgeVersion, extensionVersion) !== 0,
                  );
                  this.setStatus({
                    state: "connected",
                    ...(bridgeVersion ? { bridgeVersion } : {}),
                    ...(bridgeVersion && extensionVersion && extensionVersion !== "unknown" ? { extensionVersion } : {}),
                    ...(versionMismatch ? { versionMismatch: true } : {}),
                  });
                  this.startHeartbeat(ws);
                  void this.reloadIfOutdated(bridgeVersion);
                },
              });
              this.send(ws, prove);
            }).catch((error: unknown) => {
              this.authFailed(ws, error instanceof ProtocolError ? error.message : "Bridge authentication verification failed");
            });
          },
        });
        this.send(ws, hello);
      };
      ws.onmessage = (e) => void this.onMessage(ws, String(e.data));
      ws.onclose = () => this.onClose(ws);
      ws.onerror = () => this.closeSocket(ws);
    } catch {
      // Configuration and constructor errors must not strand the reconnect loop.
      if (valid()) this.retry();
    } finally {
      if (lifecycle === this.lifecycle) this.connecting = false;
    }
  }

  /** Without a token, announce this extension so the installer can show it was loaded. The Bridge
   * never grants a token to such a request; a reply that carries one anyway is ignored. */
  private requestPairing(url: string, clientId: string, lifecycle: number) {
    if (this.pairingSocket) return;
    const ws = new this.deps.WebSocketImpl(url);
    this.pairingSocket = ws;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true; if (this.pairingSocket === ws) this.pairingSocket = undefined; this.cancelTimer(deadline);
      if (lifecycle === this.lifecycle && !this.stopped) {
        const wait = this.pairingBackoff;
        this.pairingBackoff = Math.min(this.pairingBackoff * 2, MAX_BACKOFF_MS);
        this.schedule(wait);
      }
    };
    const deadline = this.later(() => { ws.close(); finish(); }, RESPONSE_TIMEOUT_MS);
    ws.onopen = () => { try { ws.send(JSON.stringify(makeReq("pair.request", { clientId }))); } catch { ws.close(); } };
    ws.onmessage = () => { ws.onclose = null; ws.close(); finish(); };
    ws.onerror = () => ws.close();
    ws.onclose = () => finish();
  }

  /** Exchange the code shown by AgentBrowser setup for the existing token. Only the user can see the
   * code, so a forged Origin from another local account cannot obtain the token. */
  async pairWithCode(code: string): Promise<void> {
    if (!/^\d{6}$/.test(code)) throw new ProtocolError("INVALID_PARAMS", "페어링 코드는 설치 마법사에 표시된 6자리 숫자입니다.");
    const lifecycle = this.lifecycle;
    const url = ((await this.deps.storage.get("bridgeUrl")) as string | undefined) ?? DEFAULT_BRIDGE_URL;
    let clientId = (await this.deps.storage.get("clientId")) as string | undefined;
    if (!clientId) { clientId = `cli-${crypto.randomUUID()}`; await this.deps.storage.set("clientId", clientId); }
    const token = await new Promise<string>((resolve, reject) => {
      const ws = new this.deps.WebSocketImpl(url);
      // Keep the pairing deadline independent of main-socket clearTimers() so a reconnect/stop cannot silence timeout.
      const deadline = this.deps.setTimer(() => { ws.onclose = null; ws.close(); reject(new ProtocolError("TIMEOUT", "Bridge가 페어링 요청에 응답하지 않았습니다.")); }, RESPONSE_TIMEOUT_MS);
      ws.onopen = () => { try { ws.send(JSON.stringify(makeReq("pair.request", { clientId, code }))); } catch { ws.close(); } };
      ws.onmessage = (event) => {
        this.deps.clearTimer(deadline); ws.onclose = null; ws.close();
        let env: Envelope;
        try { env = parseEnvelope(String(event.data)); } catch { reject(new ProtocolError("INTERNAL", "Bridge의 페어링 응답을 읽지 못했습니다.")); return; }
        const granted = env.type === "res" && env.ok ? (env.result as { token?: unknown } | undefined)?.token : undefined;
        if (typeof granted === "string" && /^[a-f0-9]{64}$/.test(granted)) { resolve(granted); return; }
        const error = env.type === "res" ? env.error : undefined;
        reject(new ProtocolError(error?.code ?? "AUTH_FAILED", error?.message ?? "Bridge가 페어링을 거부했습니다."));
      };
      ws.onerror = () => ws.close();
      ws.onclose = () => { this.deps.clearTimer(deadline); reject(new ProtocolError("BROWSER_DISCONNECTED", "Bridge에 연결할 수 없습니다. 설치 마법사에서 Bridge를 시작하세요.")); };
    });
    // A stop or settings change while waiting means the user moved on: never store a late token.
    if (lifecycle !== this.lifecycle) throw new ProtocolError("CANCELLED", "페어링이 중단되었습니다. 다시 시도하세요.");
    // Already connected with this very token: rescheduling would only clear the live heartbeat.
    if (this.ws && token === await this.deps.storage.get("pairingToken")) return;
    await this.deps.storage.set("repairPending", true);
    await this.deps.storage.set("pairingToken", token);
    if (lifecycle !== this.lifecycle) return;
    this.stopped = false; this.halted = false;
    this.schedule(0);
  }

  private async reloadIfOutdated(serverVersion: unknown) {
    const own = this.deps.extensionVersion, reload = this.deps.reload;
    if (typeof serverVersion !== "string" || !own || !reload || compareVersions(serverVersion, own) <= 0) return;
    if ((await this.deps.storage.get("reloadedForBridge")) === serverVersion) return;
    await this.deps.storage.set("reloadedForBridge", serverVersion);
    reload();
  }

  private authRejected(ws: WebSocket, response: Res) {
    if (this.ws !== ws) return;
    const code = response.error?.code;
    this.halted = code === "AUTH_FAILED" || code === "NOT_PAIRED";
    this.lastDetail = response.error?.message;
    this.setStatus({ state: code === "NOT_PAIRED" ? "not_paired" : code === "AUTH_FAILED" ? "auth_failed" : "disconnected", detail: response.error?.message });
    this.closeSocket(ws);
  }

  private authFailed(ws: WebSocket, detail: string) {
    if (this.ws !== ws) return;
    this.halted = true;
    this.setStatus({ state: "auth_failed", detail });
    this.closeSocket(ws);
  }

  private send(ws: WebSocket, env: Envelope): boolean {
    if (this.ws !== ws || this.stopped || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(env)); return true; }
    catch { this.closeSocket(ws); return false; }
  }

  private startHeartbeat(ws: WebSocket) {
    const beat = () => {
      if (this.ws !== ws || ws.readyState !== 1) return;
      const req = makeReq("heartbeat", {});
      const deadline = this.later(() => this.closeSocket(ws), RESPONSE_TIMEOUT_MS);
      this.pending.set(req.id, {
        fail: () => {},
        complete: (res) => {
          this.cancelTimer(deadline);
          if (res.ok) this.later(beat, HEARTBEAT_MS);
          else this.closeSocket(ws);
        },
      });
      if (!this.send(ws, req)) {
        this.cancelTimer(deadline);
        this.pending.delete(req.id);
        this.closeSocket(ws);
      }
    };
    this.later(beat, HEARTBEAT_MS);
  }

  private closeSocket(ws: WebSocket) {
    if (this.ws !== ws) return;
    // Detach and reject before close(): a browser may deliver onclose much later.
    this.onClose(ws);
    ws.close();
  }

  private onClose(ws: WebSocket) {
    if (this.ws !== ws) return;
    this.ws = undefined;
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.clearTimers();
    for (const request of pending) request.fail(new ProtocolError("BROWSER_DISCONNECTED", "Bridge connection closed", "safe"));
    this.deps.onDisconnect?.();
    if (!this.stopped && !this.halted) this.retry();
  }

  private retry() {
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    const detail = this.lastDetail;
    this.lastDetail = undefined;
    this.setStatus({ state: "disconnected", retryInMs: wait, ...(detail ? { detail } : {}) });
    this.schedule(wait);
  }

  private async onMessage(ws: WebSocket, text: string) {
    // Even responses must belong to the current socket. A stale socket cannot
    // complete a new socket's pending request or resurrect an old handshake.
    if (this.ws !== ws || this.stopped || ws.readyState !== 1) return;
    let env: Envelope;
    try { env = parseEnvelope(text); } catch { return; }
    if (env.type === "res") { const request = this.pending.get(env.id); this.pending.delete(env.id); request?.complete(env); return; }
    if (this.current.state !== "connected") {
      if (env.type === "req") this.send(ws, makeErr(env.id, { code: "AUTH_REQUIRED", message: "auth.hello has not completed", retry: "never" }));
      return;
    }
    if (env.type === "evt") { this.deps.onEvent?.(env.event, env.data); return; }
    try {
      const result = await this.deps.onRequest(env);
      this.send(ws, makeOk(env.id, result));
    } catch (e) {
      const err = e instanceof ProtocolError ? e.toRpc() : { code: "INTERNAL" as const, message: String(e), retry: "never" as const };
      this.send(ws, makeErr(env.id, err));
    }
  }

  /** Events are best-effort and are never queued across reconnects. */
  sendEvent(event: string, data: unknown): boolean {
    const ws = this.ws;
    return !!ws && this.current.state === "connected" && this.send(ws, makeEvt(event, data));
  }

  /** Request to serve (status.get, operation.abort, browser.use). */
  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || this.current.state !== "connected" || this.stopped) {
      return Promise.reject(new ProtocolError("BROWSER_DISCONNECTED", "Bridge is not connected", "safe"));
    }
    const req = makeReq(method, params);
    return new Promise((resolve, reject) => {
      const deadline = this.later(() => {
        this.pending.delete(req.id);
        reject(new ProtocolError("TIMEOUT", `Bridge did not answer ${method}`, method === "status.get" ? "safe" : "unsafe"));
      }, MANAGEMENT_TIMEOUT_MS[method] ?? RESPONSE_TIMEOUT_MS);
      this.pending.set(req.id, {
        fail: (error) => { this.cancelTimer(deadline); reject(error); },
        complete: (res) => {
          this.cancelTimer(deadline);
          if (res.ok) resolve(res.result);
          else if (res.error) reject(new ProtocolError(res.error.code, res.error.message, res.error.retry, res.error.details));
          else reject(new ProtocolError("INTERNAL", "Bridge returned an error without details"));
        },
      });
      if (!this.send(ws, req)) {
        this.cancelTimer(deadline);
        this.pending.delete(req.id);
        this.closeSocket(ws);
        reject(new ProtocolError("BROWSER_DISCONNECTED", "Bridge connection closed before sending request", "safe"));
      }
    });
  }
}

export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => value.split(/[-+]/)[0]!.split(".").slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
