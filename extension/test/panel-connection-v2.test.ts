import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

// A v2 panel against a stubbed fetch shaped like real 2.4.5/2.5.1 answers.
let host: HTMLDivElement, root: Root, vcsAnswers: unknown[], vcsReads: number, requests: Array<{ method: string; path: string; query: URLSearchParams; body?: any }>;
const session = { id: "ses_v2", title: "v2 대화", projectID: "p", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 }, location: { directory: "/fixture" } };
const model = { id: "fixture", modelID: "fixture", providerID: "fixture", name: "합성 모델", status: "active", enabled: true, capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [], time: { released: 1 }, cost: [], limit: { context: 1000, output: 100 } };
const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fetchStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input)), path = url.pathname, method = init?.method ?? "GET";
  requests.push({ method, path, query: url.searchParams, ...(typeof init?.body === "string" && init.body ? { body: JSON.parse(init.body) } : {}) });
  if (path === "/api/event") {
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"id":"evt_0","type":"server.connected","data":{}}\n\n'));
      init?.signal?.addEventListener("abort", () => { try { controller.close(); } catch { /* closed */ } });
    } });
    return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }
  if (path === "/api/vcs") { const answer = vcsAnswers[Math.min(vcsReads, vcsAnswers.length - 1)]; vcsReads++; return Promise.resolve(json(answer)); }
  if (path === `/api/session/${session.id}/message`) return Promise.resolve(json({ data: [], cursor: { previous: null, next: null } }));
  const data: Record<string, unknown> = {
    "/api/provider": [{ id: "fixture", name: "합성", activation: "enabled", package: "x" }],
    "/api/model": [model],
    "/api/model/default": model,
    "/api/agent": [{ id: "build", name: "build", mode: "primary" }],
    "/api/session/active": {},
    "/api/session": [session],
    [`/api/session/${session.id}`]: session,
    "/api/mcp": [{ name: "browser", status: { status: "connected" } }],
  };
  return Promise.resolve(json({ data: data[path] ?? [] }));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = []; vcsReads = 0;
  // Measured: right after a location boots, GET /api/vcs is empty; the branch is there about 3 s later.
  vcsAnswers = [{ location: { directory: "/fixture" }, data: { branch: {} } }, { location: { directory: "/fixture" }, data: { provider: "git", branch: { current: "feat/late", default: "main" } } }];
  const storage: Record<string, any> = { clientId: "local", lastProfileId: "v2", "recentSession:v2": session.id };
  vi.stubGlobal("fetch", vi.fn(fetchStub));
  vi.stubGlobal("chrome", {
    runtime: { id: "extension", openOptionsPage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() }, sendMessage: vi.fn(async (message: any) => {
      if (message.kind === "get-conn-status") return { state: "connected" };
      if (message.method === "profile.list") return { ok: true, result: { profiles: [{ id: "v2", name: "v2 환경", kind: "external", directory: "/fixture" }], defaultProfileId: "v2" } };
      if (message.method === "runtime.ensure") return { ok: true, result: { profileId: "v2", state: "ready", baseUrl: "http://127.0.0.1:7788", directory: "/fixture", version: "2.5.1", apiVersion: "v2", capabilities: { inbox: true, vcs: true } } };
      return { ok: true, result: { operation: null, browsers: [], timeline: [] } };
    }) },
    storage: { local: { get: vi.fn(async () => structuredClone(storage)), set: vi.fn(async (value: any) => Object.assign(storage, value)), remove: vi.fn(async () => {}) } },
    tabs: { get: vi.fn(), onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
async function render() { await act(async () => { root.render(createElement(App)); }); await settle(); }

it("reads the v2 branch once more about 3 s after an empty first answer, and only once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  await render();
  expect(vcsReads).toBe(1);
  expect(host.querySelector(".vcs-pill")).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
  expect(vcsReads).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  await settle();
  expect(vcsReads).toBe(2);
  expect(host.querySelector(".vcs-pill")?.textContent).toBe("feat/late");
  vcsAnswers.push({ data: { branch: {} } });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(vcsReads).toBe(2);
});

it("does not re-read a v2 branch that was there on the first answer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vcsAnswers = [{ data: { provider: "git", branch: { current: "main", default: "main" } } }];
  await render();
  expect(host.querySelector(".vcs-pill")?.textContent).toBe("main");
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(vcsReads).toBe(1);
});
