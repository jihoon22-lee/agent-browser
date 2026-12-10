import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

// A v1 panel over a stubbed client: MCP status rows, reconnect and the v1 tool-change event.
const test = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), stream: undefined as undefined | ((event: any) => void) }));
vi.mock("../src/agents/opencode-v1/client", async importOriginal => ({ ...(await importOriginal<typeof import("../src/agents/opencode-v1/client")>()), OpenCodeV1Client: class {
  directory: string; baseUrl: string; constructor(value: any) { this.directory = value.directory; this.baseUrl = value.baseUrl; }
  get = (path: string, query?: any) => test.get(path, query);
  findFiles = async () => [];
  post = (path: string, body?: any) => test.post(path, body);
  patch = (path: string, body?: any) => test.post(path, body);
  delete = (path: string) => test.post(path);
  request = (_method: string, path: string, options?: any) => test.get(path, options?.query);
  events(event: any, online: any, signal: AbortSignal) { test.stream = event; online(true); return new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); }
} }));

let host: HTMLDivElement, root: Root, mcp: Record<string, any>, sessions: any[], vcs: Record<string, any>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mcp = { browser: { status: "connected" }, notes: { status: "failed", error: "process exited" } };
  vcs = { branch: "main-work", default_branch: "main" };
  sessions = [{ id: "ses-one", title: "기존 대화", directory: "/fixture", time: { updated: 1 } }];
  test.get.mockReset().mockImplementation(async (path: string) => {
    if (path === "/provider") return { all: [{ id: "p", name: "업무", models: { m: { id: "m", providerID: "p", name: "모델", limit: { context: 1000 } } } }], connected: ["p"], default: { p: "m" } };
    if (path === "/agent") return [{ name: "build", mode: "primary" }];
    if (path === "/session") return sessions;
    if (path === "/session/ses-one") return sessions[0];
    if (path === "/session/status") return {};
    if (path === "/mcp") return structuredClone(mcp);
    if (path === "/vcs") return structuredClone(vcs);
    if (path.startsWith("/session/") && path.split("/").length === 3) return sessions.find(session => path === `/session/${session.id}`);
    return [];
  });
  test.post.mockReset().mockResolvedValue(true);
  const storage: Record<string, any> = { clientId: "local", lastProfileId: "native", "recentSession:native": "ses-one" };
  vi.stubGlobal("chrome", {
    runtime: { id: "extension", openOptionsPage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() }, sendMessage: vi.fn(async (message: any) => {
      if (message.kind === "get-conn-status") return { state: "connected" };
      if (message.method === "profile.list") return { ok: true, result: { profiles: [{ id: "native", name: "업무 Windows", kind: "windows", directory: "/fixture" }], defaultProfileId: "native" } };
      if (message.method === "runtime.ensure") return { ok: true, result: { profileId: "native", state: "ready", baseUrl: "http://127.0.0.1:7777", directory: "/fixture", version: "1.19.6", owned: true } };
      return { ok: true, result: { operation: null, browsers: [], timeline: [] } };
    }) },
    storage: { local: { get: vi.fn(async () => storage), set: vi.fn(async (value: any) => Object.assign(storage, value)) } },
    tabs: { get: vi.fn(), onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
async function render() { await act(async () => { root.render(createElement(App)); }); await settle(); }
const click = async (element: HTMLElement | undefined) => { expect(element).toBeTruthy(); await act(async () => element!.click()); await settle(); };
const button = (text: string, scope: ParentNode = host) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find(element => element.textContent === text);
const row = (name: string) => [...host.querySelectorAll<HTMLLIElement>("li.mcp-row")].find(item => item.querySelector(".mcp-name")?.textContent === name);
async function openMcp() {
  await click(button("작업 도구"));
  const section = [...host.querySelectorAll("summary")].find(summary => summary.textContent === "커맨드·스킬·MCP")!;
  await click(section as HTMLElement);
}

it("lists each MCP server as a status row instead of raw JSON", async () => {
  await render(); await openMcp();
  expect(row("browser")?.querySelector(".mcp-status")?.textContent).toBe("연결됨");
  expect(row("notes")?.querySelector(".mcp-status")?.textContent).toBe("실패");
  expect(row("notes")?.textContent).toContain("process exited");
  expect(host.querySelector(".workspace-section pre")?.textContent ?? "").not.toContain('"status"');
});

it("re-reads the status on the v1 tool-change event and shows when the tools changed", async () => {
  await render(); await openMcp();
  const before = test.get.mock.calls.filter(([path]) => path === "/mcp").length;
  mcp.notes = { status: "connected" };
  await act(async () => test.stream!({ id: "evt_tools", type: "mcp.tools.changed", properties: { server: "notes" } }));
  await settle();
  expect(test.get.mock.calls.filter(([path]) => path === "/mcp").length).toBe(before + 1);
  expect(row("notes")?.querySelector(".mcp-status")?.textContent).toBe("연결됨");
  expect(row("notes")?.textContent).toContain("도구 목록 갱신");
  expect(row("browser")?.textContent).not.toContain("도구 목록 갱신");
});

it("reconnects a failed server through POST /mcp/{name}/connect and re-reads the status itself", async () => {
  await render(); await openMcp();
  test.post.mockImplementation(async (path: string) => { if (path === "/mcp/notes/connect") mcp.notes = { status: "connected" }; return true; });
  await click(button("다시 연결", row("notes")));
  expect(test.post).toHaveBeenCalledWith("/mcp/notes/connect", undefined);
  expect(row("notes")?.querySelector(".mcp-status")?.textContent).toBe("연결됨");
});

it("keeps a server that stays dead as failed and still refreshes its row after a refused reconnect", async () => {
  await render(); await openMcp();
  test.post.mockImplementation(async (path: string) => { if (path === "/mcp/notes/connect") { mcp.notes = { status: "failed", error: "still dead" }; throw new Error("OpenCode HTTP 500: connect failed"); } return true; });
  await click(button("다시 연결", row("notes")));
  expect(row("notes")?.querySelector(".mcp-status")?.textContent).toBe("실패");
  expect(row("notes")?.textContent).toContain("still dead");
  expect(row("notes")?.querySelector("[role=alert]")?.textContent).toContain("connect failed");
});

it("shows the v1 branch badge and reads it again on a session switch and when the panel regains focus", async () => {
  sessions.push({ id: "ses-two", title: "둘째 대화", directory: "/fixture", time: { updated: 2 } });
  await render();
  const pill = () => host.querySelector(".vcs-pill");
  expect(pill()?.textContent).toBe("main-work");
  expect(pill()?.getAttribute("title")).toContain("기본 브랜치: main");
  const reads = () => test.get.mock.calls.filter(([path]) => path === "/vcs").length;
  // v1 sends no branch event, so the panel reads it again when another session is opened...
  let before = reads();
  vcs = { branch: "feat/next", default_branch: "main" };
  await click([...host.querySelectorAll<HTMLButtonElement>("button")].find(element => element.querySelector("strong")?.textContent === "둘째 대화"));
  expect(reads()).toBe(before + 1);
  expect(pill()?.textContent).toBe("feat/next");
  // ...and when the panel comes back into focus.
  before = reads();
  vcs = { branch: "fix/after-focus", default_branch: "main" };
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(reads()).toBe(before + 1);
  expect(pill()?.textContent).toBe("fix/after-focus");
  // A folder that is not a repository has no badge.
  vcs = {};
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(pill()).toBeNull();
});
