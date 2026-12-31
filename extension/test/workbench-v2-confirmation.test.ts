import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

// A v2 panel against a stubbed fetch with the measured 2.4.5/2.5.1 shapes: the Bridge's question becomes a
// global form (sessionID "global"), announced by form.created with the project's location, listed by GET /api/form
// for that location, and answered with POST /api/session/global/form/{id}/reply.
let host: HTMLDivElement, root: Root;
let posts: Array<{ path: string; body: any }>, storage: Record<string, any>, pending: any[], history: any[], sse: ReadableStreamDefaultController<Uint8Array> | undefined;
const storageListeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>();
const session = { id: "ses_v2", title: "v2 대화", projectID: "p", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 }, location: { directory: "/fixture" } };
const model = { id: "fixture", modelID: "fixture", providerID: "fixture", name: "합성 모델", status: "active", enabled: true, capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [], time: { released: 1 }, cost: [], limit: { context: 1000, output: 100 } };
const MESSAGE = "AgentBrowser가 example.test 탭을 닫으려고 합니다. 이 탭에는 저장하지 않은 입력이 있을 수 있고, 닫으면 사라집니다. 탭을 닫을까요?";
const browserForm = (id = "frm_browser", server = "browser") => ({ id, sessionID: "global", title: `${server} is requesting input`, metadata: { kind: "mcp-elicitation", server, message: MESSAGE }, fields: [{ key: "confirm", title: "진행 허용", required: true, type: "boolean" }] });
const lease = { requestId: "req-1", messageId: "msg_1", sessionId: session.id, profileId: "v2", directory: "/fixture", createdAt: 1 };
const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fetchStub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input)), path = url.pathname, method = init?.method ?? "GET";
  if (path === "/api/event") {
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      sse = controller;
      controller.enqueue(new TextEncoder().encode('data: {"id":"evt_0","type":"server.connected","data":{}}\n\n'));
      init?.signal?.addEventListener("abort", () => { try { controller.close(); } catch { /* closed */ } });
    } });
    return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }
  if (method === "POST") {
    posts.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.startsWith("/api/session/global/form/")) { pending = pending.filter(form => !path.includes(form.id)); return Promise.resolve(new Response(null, { status: 204 })); }
    return Promise.resolve(json({ data: session }));
  }
  if (path === "/api/form") return Promise.resolve(json({ location: { directory: url.searchParams.get("location[directory]") }, data: pending }));
  const data: Record<string, unknown> = {
    "/api/provider": [{ id: "fixture", name: "합성", activation: "enabled", package: "x" }],
    "/api/model": [model], "/api/model/default": model,
    "/api/agent": [{ id: "build", name: "build", mode: "primary" }],
    "/api/session/active": {}, "/api/session": [session], [`/api/session/${session.id}`]: session,
    [`/api/session/${session.id}/message`]: history,
  };
  return Promise.resolve(json({ data: data[path] ?? [] }));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  posts = []; pending = []; history = []; sse = undefined; storageListeners.clear();
  storage = { clientId: "local", lastProfileId: "v2", "recentSession:v2": session.id };
  vi.stubGlobal("fetch", vi.fn(fetchStub));
  vi.stubGlobal("chrome", {
    runtime: { id: "extension", openOptionsPage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() }, sendMessage: vi.fn(async (message: any) => {
      if (message.kind === "get-conn-status") return { state: "connected" };
      if (message.method === "confirmation.pending") return {ok:true,result:{pending:pending.map(form => ({
        requestId:lease.requestId, message:form.metadata.message, tool:form.id==="frm_click"?"browser_click":"browser_tabs",
      }))}};
      if (message.method === "profile.list") return { ok: true, result: { profiles: [{ id: "v2", name: "v2 환경", kind: "external", directory: "/fixture" }], defaultProfileId: "v2" } };
      if (message.method === "runtime.ensure") return { ok: true, result: { profileId: "v2", state: "ready", baseUrl: "http://127.0.0.1:7788", directory: "/fixture", version: "2.5.1", apiVersion: "v2", capabilities: {} } };
      return { ok: true, result: { operation: null, browsers: [], timeline: [] } };
    }) },
    storage: { local: { get: vi.fn(async () => structuredClone(storage)), set: vi.fn(async (value: any) => Object.assign(storage, value)), remove: vi.fn(async (key: string) => { delete storage[key]; }) }, onChanged: { addListener: vi.fn(fn => storageListeners.add(fn)), removeListener: vi.fn(fn => storageListeners.delete(fn)) } },
    windows: { getLastFocused: vi.fn(async () => ({ id: 4, focused: true, tabs: [{ id: 31, active: true, url: "https://mail.test" }] })) },
    tabs: { get: vi.fn(async () => ({ id: 31, windowId: 4, url: "https://mail.test" })), onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
async function render() {
  await act(async () => { root.render(createElement(App)); });
  // A busy machine opens the event stream later than ten turns of the loop.
  do await settle(); while (!sse);
}
let seq = 0;
async function emit(type: string, data: unknown, location: unknown = { directory: "/fixture" }) {
  await act(async () => { sse!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: `evt_${++seq}`, type, location, data })}\n\n`)); });
  await settle();
}
const card = () => host.querySelector('article[aria-label="브라우저 작업 확인"]');
// The call the Bridge asks about, as the server streams it: this conversation's close is still running.
const closing = { sessionID: session.id, assistantMessageID: "msg_a", id: "call_close" };
async function closeInFlight() {
  await emit("session.tool.input.started", { ...closing, name: "browser_browser_tabs" });
  await emit("session.tool.called", { ...closing, input: { action: "close" } });
}
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(element => element.textContent === text);

it("asks in the conversation whose request is live, and answers the global form", async () => {
  storage.panelBrowserRequest = lease;
  await render();
  await closeInFlight();
  pending = [browserForm()];
  await emit("form.created", { form: browserForm() });
  expect(card()?.textContent).toContain(MESSAGE);
  await act(async () => button("진행 허용")!.click());
  await settle();
  expect(posts).toContainEqual({ path: "/api/session/global/form/frm_browser/reply", body: { answer: { confirm: true } } });
  await emit("form.replied", { id: "frm_browser", sessionID: "global", answer: { confirm: true } });
  expect(card()).toBeNull();
});

it("a question still pending when the panel opens is shown from the project's list", async () => {
  storage.panelBrowserRequest = lease;
  pending = [browserForm()];
  history = [{ id: "msg_a", type: "assistant", time: { created: 1 }, agent: "build", model: { providerID: "fixture", id: "fixture" },
    content: [{ type: "tool", id: "call_close", name: "browser_browser_tabs", state: { status: "running", input: { action: "close" }, metadata: {} }, time: { created: 1, ran: 1 } }] }];
  await render();
  expect(card()?.textContent).toContain(MESSAGE);
});

it("is not shown in a conversation whose own request has no close or dialog call waiting", async () => {
  // Another conversation of this project asked: this one also has a live request, but nothing of its own to confirm.
  storage.panelBrowserRequest = lease;
  await render();
  pending = [browserForm()];
  await emit("form.created", { form: browserForm() });
  expect(card()).toBeNull();
  await emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: "msg_a", id: "call_click", name: "browser_browser_click" });
  await emit("session.tool.called", { sessionID: session.id, assistantMessageID: "msg_a", id: "call_click", input: { ref: "e1" } });
  expect(card()).toBeNull();
  await closeInFlight();
  expect(card()?.textContent).toContain(MESSAGE);
});

it("is not shown in a conversation without a live request, for another project, or for another server", async () => {
  await render();
  await closeInFlight();
  pending = [browserForm()];
  await emit("form.created", { form: browserForm() });
  expect(card()).toBeNull();
  // The request starts: the question already asked now shows here, and only that one.
  await act(async () => { storage.panelBrowserRequest = lease; for (const listener of [...storageListeners]) listener({ panelBrowserRequest: { newValue: lease } }, "local"); });
  await settle();
  expect(card()?.textContent).toContain(MESSAGE);
  await emit("form.created", { form: browserForm("frm_elsewhere") }, { directory: "/other" });
  await emit("form.created", { form: browserForm("frm_probe", "probe") });
  expect(host.querySelectorAll('article[aria-label="브라우저 작업 확인"]').length).toBe(1);
  expect(posts.filter(post => post.path.includes("/form/"))).toEqual([]);
});

it("shows a high-risk click question only for a running click, never for a pending close", async () => {
  storage.panelBrowserRequest = lease;
  await render();
  await closeInFlight();
  const highRisk = browserForm("frm_click");
  highRisk.metadata.message = "AgentBrowser가 example.test 페이지에서 삭제·제거 성격의 버튼 (페이지에 표시된 이름 「삭제」)을 클릭하려고 합니다. 이 클릭을 한 번 허용할까요?";
  pending = [highRisk];
  await emit("form.created", {form: highRisk});
  expect(card()).toBeNull();
  const action = {sessionID:session.id, assistantMessageID:"msg_a", id:"call_click"};
  await emit("session.tool.input.started", {...action, name:"browser_browser_click"});
  await emit("session.tool.called", {...action, input:{find:"삭제"}});
  expect(card()?.textContent).toContain(highRisk.metadata.message);
  await act(async () => button("거부")!.click());
  await settle();
  expect(posts).toContainEqual({path:"/api/session/global/form/frm_click/reply",body:{answer:{confirm:false}}});
});

it("does not duplicate the same pending close across two conversations running that tool",async()=>{
  storage.panelBrowserRequest=[lease,{...lease,sessionId:"other",requestId:"req-2"}];
  const send=chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
  const original=send.getMockImplementation() as (message:any)=>Promise<any>;
  let owner="req-2";
  send.mockImplementation(async m=>m.method==="confirmation.pending"?{ok:true,result:{pending:[{requestId:owner,message:MESSAGE,tool:"browser_tabs"}]}}:original(m));
  await render();
  await closeInFlight();
  pending=[browserForm()];
  await emit("form.created",{form:browserForm()});
  expect(card()).toBeNull();
  await emit("form.replied",{id:"frm_browser",sessionID:"global",answer:{confirm:false}});
  owner="req-1";
  pending=[browserForm("frm_new")];
  await emit("form.created",{form:browserForm("frm_new")});
  expect(card()?.textContent).toContain(MESSAGE);
});
