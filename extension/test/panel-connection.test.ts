import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

import { OpenCodeApiError } from "../src/agents/errors";
import { StubAgentClient } from "./helpers/stub-agent-client";
// A v2 panel over a stubbed client: MCP status rows, reconnect and branch badge updates.
const test = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), stream: undefined as undefined | ((event: any) => void) }));
vi.mock("../src/agents/factory", () => ({
  createAgentClient: (value: any) => new StubAgentClient({
    directory: value.directory,
    baseUrl: value.baseUrl,
    get: (path: string, query?: any) => test.get(path, query),
    findFiles: async () => [],
    post: (path: string, body?: any) => test.post(path, body),
    patch: (path: string, body?: any) => test.post(path, body),
    delete: (path: string) => test.post(path),
    request: (_method: string, path: string, options?: any) => test.get(path, options?.query),
    events(event: any, online: any, signal: AbortSignal) {
      test.stream = event;
      online(true);
      return new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  }, { vcs: true, inbox: false }),
}));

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
      if (message.method === "runtime.ensure") return { ok: true, result: { profileId: "native", state: "ready", baseUrl: "http://127.0.0.1:7777", directory: "/fixture", version: "2.6.7", apiVersion: "v2", capabilities: { vcs: true }, owned: true } };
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
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="대화 메뉴"]')!);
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

it("shows the v2 branch badge and updates it on vcs.branch.updated events", async () => {
  await render();
  const pill = () => host.querySelector(".vcs-pill");
  expect(pill()?.textContent).toBe("main-work");
  expect(pill()?.getAttribute("title")).toContain("기본 브랜치: main");
  const reads = () => test.get.mock.calls.filter(([path]) => path === "/vcs").length;
  const before = reads();
  vcs = { branch: "feat/next", default_branch: "main" };
  await act(async () => test.stream!({ id: "evt_branch", type: "vcs.branch.updated", properties: { branch: "feat/next" } }));
  await settle();
  expect(reads()).toBeGreaterThanOrEqual(before + 1);
  expect(pill()?.textContent).toBe("feat/next");
  vcs = {};
  await act(async () => test.stream!({ id: "evt_branch_clear", type: "vcs.branch.updated", properties: { branch: "" } }));
  await settle();
  expect(pill()).toBeNull();
});

it("opens a schedule's conversation in the environment that holds it, and says so when it is gone", async () => {
  const send = vi.mocked(chrome.runtime.sendMessage as (message: any) => Promise<any>), answer = send.getMockImplementation()!;
  Object.assign(chrome.storage, { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } });
  const job = { id: "daily", name: "아침 공지", enabled: true, trigger: { type: "every", minutes: 60 }, missedPolicy: "skip", sessionIsolation: "dedicated", prompt: "정리", variables: {}, runCount: 1, lastStatus: "", lastSummary: "", dedicatedSessionId: "ses-two", dedicatedProfileId: "work" };
  let gone = false, environment = "native";
  send.mockImplementation(async (message: any) => {
    if (message.method === "profile.list") return { ok: true, result: { profiles: [{ id: "native", name: "업무 Windows", kind: "windows", directory: "/fixture" }, { id: "work", name: "집 PC", kind: "windows", directory: "/fixture" }], defaultProfileId: "native" } };
    if (message.method === "schedule.list") return { ok: true, result: { schedules: [{ ...job, dedicatedSessionId: gone ? "ses-three" : "ses-two" }], choices: [] } };
    if (message.method === "runtime.ensure") environment = message.params.profileId;
    return answer(message);
  });
  const get = test.get.getMockImplementation()!;
  test.get.mockImplementation(async (path: string, query?: any) => {
    if (path === "/session/ses-two" && environment === "work") return { id: "ses-two", title: "예약 대화", directory: "/fixture", time: { updated: 2 } };
    if (/^\/session\/ses-(two|three)$/.test(path)) throw new OpenCodeApiError(404, { message: "Session not found" });
    return get(path, query);
  });
  const open = async () => {
    await click(host.querySelector<HTMLButtonElement>("#tab-automation")!);
    await vi.waitFor(async () => { await settle(); expect(host.querySelector("#hub-tab-schedules")).not.toBeNull(); }, { timeout: 20_000 });
    await click(host.querySelector<HTMLButtonElement>("#hub-tab-schedules")!);
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="아침 공지 메뉴"]')!);
    await click(button("대화 열기"));
  };
  await render();
  await open();
  expect(send).toHaveBeenCalledWith({ kind: "bridge", method: "runtime.ensure", params: { profileId: "work" } });
  expect(host.querySelector("#tab-chat")!.getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector(".conversation h2")!.textContent).toBe("예약 대화");
  gone = true;
  await open();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("대화를 찾지 못했습니다. 삭제됐거나 다른 실행 환경에 있는 대화입니다.");
});
