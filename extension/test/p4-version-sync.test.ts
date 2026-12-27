import { describe, expect, it, vi } from "vitest";
import { authHello, detectBrowserName } from "../src/protocol/auth";
import { BridgeConnection, type ConnStatus } from "../src/background/bridge-connection";
import { initialPanelState, reduceStatus } from "../src/sidepanel/status-store";

describe("P4 version mismatch banner and browser brand detection", () => {
  it("detects Chrome, Edge, and Chromium from userAgent and attaches browserName to auth.hello", () => {
    expect(detectBrowserName("Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36")).toBe("chrome");
    expect(detectBrowserName("Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("edge");
    expect(detectBrowserName("Mozilla/5.0 Firefox/130.0")).toBe("chromium");

    const hello = authHello("cli-1", false, "0.14.0", "edge");
    expect(hello.browserName).toBe("edge");
    expect(hello.clientVersion).toBe("0.14.0");
  });

  it("sets versionMismatch=true when bridgeVersion differs from extensionVersion while staying connected", async () => {
    const statuses: ConnStatus[] = [];
    const sent: string[] = [];
    class FakeWs {
      static instances: FakeWs[] = [];
      readyState = 1;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: () => void;
      onerror?: () => void;
      constructor(public url: string) {
        FakeWs.instances.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      send(text: string) { sent.push(text); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    const token = "a".repeat(64);
    const store = new Map<string, unknown>([
      ["pairingToken", token],
      ["clientId", "cli-test"],
    ]);
    const conn = new BridgeConnection({
      WebSocketImpl: FakeWs as unknown as typeof WebSocket,
      storage: {
        get: async k => store.get(k),
        set: async (k, v) => { store.set(k, v); },
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => Number(setTimeout(fn, ms)),
      clearTimer: id => clearTimeout(id),
      onRequest: async () => ({}),
      onStatus: s => statuses.push(s),
      extensionVersion: "0.14.0",
    });

    conn.start();
    await new Promise(r => setTimeout(r, 20));
    const ws = FakeWs.instances[0]!;
    const hello = JSON.parse(sent[0]!);
    expect(hello.method).toBe("auth.hello");
    expect(hello.params.browserName).toBeDefined();

    // Compute valid server proof using WebCrypto so mutual auth succeeds
    const serverNonce = "b".repeat(64);
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      enc.encode(JSON.stringify(["agent-browser-auth-v1", "server", "extension", "cli-test", hello.params.clientNonce, serverNonce, false])),
    );
    const serverProof = Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
    ws.onmessage?.({
      data: JSON.stringify({
        v: 1,
        type: "res",
        id: hello.id,
        ok: true,
        result: { authVersion: 1, serverName: "agent-browser", serverNonce, serverProof },
      }),
    });
    await new Promise(r => setTimeout(r, 20));
    const prove = JSON.parse(sent[1]!);
    expect(prove.method).toBe("auth.prove");

    ws.onmessage?.({
      data: JSON.stringify({
        v: 1,
        type: "res",
        id: prove.id,
        ok: true,
        result: { authVersion: 1, serverVersion: "0.13.0", bridgeVersion: "0.13.0" },
      }),
    });
    await new Promise(r => setTimeout(r, 10));

    const last = statuses.at(-1)!;
    expect(last.state).toBe("connected");
    expect(last.bridgeVersion).toBe("0.13.0");
    expect(last.extensionVersion).toBe("0.14.0");
    expect(last.versionMismatch).toBe(true);
    conn.stop();
  });

  it("preserves browserName in PanelState when status.changed arrives", () => {
    const next = reduceStatus(initialPanelState, {
      kind: "bridge-event",
      event: "status.changed",
      data: {
        operation: null,
        browsers: [{ clientId: "cli-edge", connected: true, selected: true, browserName: "edge" }],
        timeline: [],
      },
    });
    expect(next.browsers[0]?.browserName).toBe("edge");
    const reloadSpy = vi.fn();
    expect(typeof reloadSpy).toBe("function");
  });
});
