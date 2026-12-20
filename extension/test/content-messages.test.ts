let listener: (msg: any, sender: any, response: (value: any) => void) => boolean | undefined;
beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = "<p>ready</p>";
  delete window.__agentBrowserContent;
  vi.stubGlobal("chrome", { runtime: { id: "test-extension", getURL: (path: string) => `chrome-extension://test-extension/${path}`, sendMessage: vi.fn(async () => ({})), onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } } });
  await import("../src/content/index");
});
afterEach(() => { vi.unstubAllGlobals(); });

function command(msg: unknown): Promise<any> {
  return new Promise((resolve) => { listener(msg, { id: "test-extension" }, resolve); });
}

it("handles operation cancellation and rejects subsequent snapshots for that operation", async () => {
  const waiting = command({ kind: "cmd", method: "wait", params: { operationId: "stop", generation: 5, text: "missing" } });
  listener({ kind: "cancel", operationId: "stop", generation: 5 }, { id: "test-extension" }, () => {});
  expect(await waiting).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
  expect(await command({ kind: "cmd", method: "snapshot", params: { operationId: "stop", generation: 5, snapshotId: 1, frameId: 0, maxChars: 100, offset: 0 } })).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
  expect(await command({ kind: "cmd", method: "wait", params: { operationId: "new", generation: 1, text: "ready" } })).toMatchObject({ ok: true });
});

it("ignores cancellation from a different extension", async () => {
  listener({ kind: "cancel", operationId: "allowed", generation: 5 }, { id: "other-extension" }, () => {});
  expect(await command({ kind: "cmd", method: "wait", params: { operationId: "allowed", generation: 1, text: "ready" } })).toMatchObject({ ok: true });
});

it("never reads overlay candidates in the top frame, even if sent a stale child index", async () => {
  expect(await command({ kind: "overlay-place" })).toBe(-1);
  expect(await command({ kind: "overlay-place", frameHit: 1 })).toBe(-1);
  for (const index of [0, -1, undefined]) {
    const response = await command({ kind: "cmd", method: "snapshot", overlay: true, overlayIndex: index,
      params: { operationId: "overlay", generation: 1, frameId: 0, snapshotId: 1, maxChars: 100, offset: 0 } });
    expect(response).toEqual({ ok: true, result: { elements: [] } });
  }
});

it('pagehide invalidates references even if BFCache preserves the connected nodes', async () => {
  const {newTable,resolveRef}=await import('../src/content/refs');
  const button=document.createElement('button');button.textContent='Read';document.body.append(button);
  const ref=newTable(99,0).add(button);expect(resolveRef(ref)).toBe(button);
  window.dispatchEvent(new Event('pagehide'));
  expect(button.isConnected).toBe(true);
  expect(()=>resolveRef(ref)).toThrowError(expect.objectContaining({code:'STALE_ELEMENT'}));
});

it("starts the picker for this extension only, answers picker-at for that pick, and stops it on picker-stop", async () => {
  const replies: unknown[] = [];
  expect(listener({ kind: "picker-start", pickId: "other", top: true }, { id: "other-extension" }, value => replies.push(value))).toBeUndefined();
  expect(document.getElementById("agent-browser-picker")).toBeNull();
  listener({ kind: "picker-start", pickId: "p1", top: true, timeoutMs: 1_000 }, { id: "test-extension" }, value => replies.push(value));
  expect(replies).toEqual([{ started: true }]);
  expect(document.getElementById("agent-browser-picker")).not.toBeNull();
  listener({ kind: "picker-at", pickId: "p2", action: "pick", x: 1, y: 1 }, { id: "test-extension" }, value => replies.push(value));
  expect(replies.at(-1)).toEqual({ none: true });
  listener({ kind: "picker-stop", pickId: "p1" }, { id: "test-extension" }, value => replies.push(value));
  expect(replies.at(-1)).toEqual({ ok: true });
  expect(document.getElementById("agent-browser-picker")).toBeNull();
});

it("the agent's input command ends a running pick first; a read does not", async () => {
  listener({ kind: "picker-start", pickId: "p3", top: false }, { id: "test-extension" }, () => {});
  listener({ kind: "cmd", method: "snapshot", params: { snapshotId: 1, frameId: 0, maxChars: 100, offset: 0 } }, { id: "test-extension" }, () => {});
  expect(document.getElementById("agent-browser-picker")).not.toBeNull();
  listener({ kind: "cmd", method: "scroll", params: { direction: "down" } }, { id: "test-extension" }, () => {});
  expect(document.getElementById("agent-browser-picker")).toBeNull();
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ kind: "picker-interrupt", pickId: "p3" });
});

it("listing the page's WebMCP tools is a read and leaves a running pick; calling one ends it", async () => {
  listener({ kind: "picker-start", pickId: "p4", top: false }, { id: "test-extension" }, () => {});
  await command({ kind: "cmd", method: "webmcp.list", params: {} });
  expect(document.getElementById("agent-browser-picker")).not.toBeNull();
  await command({ kind: "cmd", method: "webmcp.call", params: { name: "any" } });
  expect(document.getElementById("agent-browser-picker")).toBeNull();
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ kind: "picker-interrupt", pickId: "p4" });
});
