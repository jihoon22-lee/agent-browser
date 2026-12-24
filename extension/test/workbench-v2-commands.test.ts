import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

// A v2 panel against a stubbed fetch with the real 2.4.5/2.5.1 command behaviour (measured): right after a
// location boots GET /api/command lists only the built-ins; custom commands appear about 2 s later (announced by
// command.updated, which a panel can miss). POST /command answers a name it does not know with 404
// CommandNotFoundError.
let host: HTMLDivElement, root: Root;
let posts: Array<{ path: string; body: any }>, runtimeCalls: any[], storage: Record<string, any>, listed: string[], runnable: string[], listCalls: number, stored: any[];
const session = { id: "ses_v2", title: "v2 대화", projectID: "p", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 }, location: { directory: "/fixture" } };
const model = { id: "fixture", modelID: "fixture", providerID: "fixture", name: "합성 모델", status: "active", enabled: true, capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [], time: { released: 1 }, cost: [], limit: { context: 1000, output: 100 } };
const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fetchStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input)), path = url.pathname, method = init?.method ?? "GET";
  if (path === "/api/event") {
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"id":"evt_0","type":"server.connected","data":{}}\n\n'));
      init?.signal?.addEventListener("abort", () => { try { controller.close(); } catch { /* closed */ } });
    } });
    return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }
  if (method === "POST") {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    posts.push({ path, body });
    if (path === `/api/session/${session.id}/command`) {
      if (runnable.includes(body.name)) return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(json({ _tag: "CommandNotFoundError", command: body.name, message: `Command not found: ${body.name}` }, 404));
    }
    if (path === `/api/session/${session.id}/prompt`) {
      // The server stores the prompt as a user message and answers it at once.
      stored.push({ id: body.messageID ?? `msg_${stored.length}`, type: "user", text: body.text, time: { created: stored.length + 2 } });
      stored.push({ id: `msg_reply_${stored.length}`, type: "assistant", agent: "build", model: { providerID: "fixture", id: "fixture" }, time: { created: stored.length + 2, completed: stored.length + 2 }, content: [{ type: "text", text: "합성 응답" }] });
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(json({ data: session }));
  }
  const data: Record<string, unknown> = {
    "/api/provider": [{ id: "fixture", name: "합성", activation: "enabled", package: "x" }],
    "/api/model": [model],
    "/api/model/default": model,
    "/api/agent": [{ id: "build", name: "build", mode: "primary" }],
    "/api/session/active": {},
    "/api/session": [session],
    [`/api/session/${session.id}`]: session,
  };
  if (path === "/api/command") { listCalls++; return Promise.resolve(json({ data: listed.map(name => ({ name })) })); }
  if (path === `/api/session/${session.id}/message`) return Promise.resolve(json({ data: [...stored].reverse(), cursor: { previous: null, next: null } }));
  return Promise.resolve(json({ data: data[path] ?? [] }));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  posts = []; runtimeCalls = []; listCalls = 0; stored = [];
  listed = ["init", "review", "goal"]; runnable = ["init", "review", "goal", "cfgcmd", "gone"];
  storage = { clientId: "local", lastProfileId: "v2", "recentSession:v2": session.id };
  vi.stubGlobal("fetch", vi.fn(fetchStub));
  vi.stubGlobal("chrome", {
    runtime: { id: "extension", openOptionsPage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() }, sendMessage: vi.fn(async (message: any) => {
      runtimeCalls.push(message);
      if (message.kind === "get-conn-status") return { state: "connected" };
      if (message.method === "profile.list") return { ok: true, result: { profiles: [{ id: "v2", name: "v2 환경", kind: "external", directory: "/fixture" }], defaultProfileId: "v2" } };
      if (message.method === "runtime.ensure") return { ok: true, result: { profileId: "v2", state: "ready", baseUrl: "http://127.0.0.1:7788", directory: "/fixture", version: "2.4.5", apiVersion: "v2", capabilities: { inbox: true } } };
      if (message.kind === "request-prepare") { storage.panelBrowserRequest = message.lease; return { ok: true, result: { system: "ctx" } }; }
      if (message.kind === "request-discard") { delete storage.panelBrowserRequest; return { ok: true, result: undefined }; }
      return { ok: true, result: { operation: null, browsers: [], timeline: [] } };
    }) },
    storage: { local: { get: vi.fn(async () => structuredClone(storage)), set: vi.fn(async (value: any) => Object.assign(storage, value)), remove: vi.fn(async (key: string) => { delete storage[key]; }) } },
    windows: { getLastFocused: vi.fn(async () => ({ id: 4, focused: true, tabs: [{ id: 31, active: true, url: "https://mail.test" }] })) },
    tabs: { get: vi.fn(async () => ({ id: 31, windowId: 4, url: "https://mail.test" })), onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
async function render() { await act(async () => { root.render(createElement(App)); }); await settle(); }
async function submit(text: string) {
  await act(async () => { const el = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="메시지"]')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("보내기"))!.click());
  await settle();
}
const commandPosts = () => posts.filter(p => p.path === `/api/session/${session.id}/command`);

const draft = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="메시지"]')!.value;

it("a command the loaded list lacks is checked against a fresh list and sent when the server now lists it", async () => {
  await render();
  expect(host.textContent).toContain("v2 대화");
  const before = listCalls;
  listed = ["init", "review", "goal", "cfgcmd"]; // filled after the panel loaded; command.updated was missed
  await submit("/cfgcmd 설정 명령");
  expect(listCalls).toBe(before + 1);
  expect(commandPosts()).toEqual([expect.objectContaining({ body: expect.objectContaining({ name: "cfgcmd", text: "설정 명령" }) })]);
  expect(host.textContent).not.toContain("서버에 등록되지 않은 커맨드입니다");
});

it("a command still missing from the fresh list is refused before any send or lease, keeping the draft", async () => {
  await render();
  const before = listCalls;
  await submit("/nosuchcmd 인수");
  expect(listCalls).toBe(before + 1);
  expect(commandPosts()).toEqual([]);
  expect(host.textContent).toContain("서버에 등록되지 않은 커맨드입니다. /commands에서 확인하세요.");
  expect(draft()).toBe("/nosuchcmd 인수");
  expect(runtimeCalls.some(m => m.kind === "request-prepare")).toBe(false);
  expect(storage.panelBrowserRequest).toBeUndefined();
});

it("a listed command the server no longer knows (404) is refused, keeps the draft, releases the lease and labels nothing", async () => {
  listed = ["init", "review", "goal", "gone"];
  runnable = runnable.filter(name => name !== "gone"); // its file was removed after the list was read
  await render();
  await submit("/gone 인수");
  expect(commandPosts().map(p => p.body.name)).toEqual(["gone"]);
  expect(host.textContent).toContain("서버에 등록되지 않은 커맨드입니다. /commands에서 확인하세요.");
  expect(draft()).toBe("/gone 인수");
  const prepared = runtimeCalls.find(m => m.kind === "request-prepare");
  expect(runtimeCalls).toContainEqual({ kind: "request-discard", requestId: prepared.lease.requestId });
  expect(storage.panelBrowserRequest).toBeUndefined();
  expect(host.querySelector(".command-badge")).toBeNull();
});

it("a command whose send failed records no label, so the next prompt is not marked as that command", async () => {
  listed = ["init", "review", "goal", "gone"];
  runnable = runnable.filter(name => name !== "gone");
  await render();
  await submit("/gone 인수");
  expect(host.textContent).toContain("서버에 등록되지 않은 커맨드입니다");
  await submit("실패 뒤 일반 메시지");
  expect(posts.filter(p => p.path === `/api/session/${session.id}/prompt`).map(p => p.body.text)).toEqual(["실패 뒤 일반 메시지"]);
  await vi.waitFor(() => expect([...host.querySelectorAll("article.message.user")].some(el => el.textContent?.includes("실패 뒤 일반 메시지"))).toBe(true));
  expect(host.querySelector(".command-badge")).toBeNull();
});
