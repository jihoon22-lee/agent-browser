import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/sidepanel/App";

let root: Root;
let host: HTMLDivElement;
const listeners = new Set<(message: any) => void>();
const status = { operation: { id: "op-panel", tabs: [7], currentTab: 7, state: "active", clientId: "local" }, browsers: [{ clientId: "local", connected: true, selected: true }], timeline: [{ atMs: 1, tool: "browser_click", summary: "<img src=x onerror=alert(1)>", outcome: "ok" }] };
let sendMessage: ReturnType<typeof vi.fn>;
let getTab: ReturnType<typeof vi.fn>;

beforeEach(() => {
  listeners.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sendMessage = vi.fn(async (msg) => msg.kind === "get-conn-status" ? { state: "connected" } : { ok: true, result: status });
  getTab = vi.fn(async () => ({ id: 7, title: "작업 페이지", url: "https://example.test/work" }));
  vi.stubGlobal("chrome", { runtime: { id: "local-extension", sendMessage, openOptionsPage: vi.fn(async () => {}), onMessage: { addListener: (f: any) => listeners.add(f), removeListener: (f: any) => listeners.delete(f) } }, storage: { local: { get: vi.fn(async () => ({ clientId: "local" })) } }, tabs: { get: getTab, onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = () => act(async () => { root.render(createElement(App)); });
function stopButton() { return [...host.querySelectorAll("button")].find((button) => button.textContent === "중단")!; }

it("renders tab details and timeline as text, and unsubscribes on close", async () => {
  await render();
  expect(host.textContent).toContain("작업 페이지");
  expect(host.textContent).toContain("https://example.test/work");
  expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(host.querySelector("img")).toBeNull();
  expect(listeners.size).toBeGreaterThan(0);
  await act(async () => root.unmount());
  expect(listeners.size).toBe(0);
  expect(sendMessage.mock.calls.some(([msg]) => msg.method === "operation.abort")).toBe(false);
});

it("recovers the stop button after a failed request and shows confirmed stop", async () => {
  await render();
  sendMessage.mockImplementation(async (msg) => msg.method === "operation.abort" ? { ok: false, error: { code: "TIMEOUT", message: "중단 응답을 받지 못했습니다." } } : { ok: true, result: status });
  await act(async () => stopButton().click());
  expect(host.textContent).toContain("중단 응답을 받지 못했습니다.");
  expect(stopButton().disabled).toBe(false);
  sendMessage.mockImplementation(async (msg) => ({ ok: true, result: msg.method === "operation.abort" ? { aborted: true } : { ...status, operation: null } }));
  await act(async () => stopButton().click());
  expect(host.textContent).toContain("이미 제출된 웹사이트 요청은 취소되지 않습니다.");
  // With no operation left there is nothing to stop, so the header button is removed.
  expect(stopButton()).toBeUndefined();
});

it("lists the files a task downloaded by itself, once download access is on, and takes the user's word for one", async () => {
  let granted = false;
  const added: Array<() => void> = [], event = { addListener: (f: () => void) => added.push(f), removeListener: vi.fn() };
  (chrome as any).permissions = { contains: async () => granted, onAdded: event, onRemoved: { ...event, addListener: vi.fn() } };
  const file = { id: 3, filename: "보고서.xlsx", state: "in_progress", bound: false };
  sendMessage.mockImplementation(async msg => {
    if (msg.kind === "get-conn-status") return { state: "connected" };
    if (msg.kind === "download-bind") { file.bound = true; return { ok: true, result: { bound: true } }; }
    return { ok: true, result: msg.kind === "downloads-list" ? { downloads: [{ ...file }] } : status };
  });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await render();
    await act(async () => host.querySelector<HTMLElement>('[role="tab"][data-ops], [role="tab"]:last-child')!.click());
    expect(sendMessage.mock.calls.some(([msg]) => msg.kind === "downloads-list")).toBe(false);
    granted = true;
    await act(async () => { for (const listener of added) listener(); });
    expect(host.textContent).toContain("보고서.xlsx 받는 중");
    file.state = "complete";
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(host.textContent).toContain("보고서.xlsx 다 받음");
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "이 파일이에요")!.click());
    expect(sendMessage).toHaveBeenCalledWith({ kind: "download-bind", operationId: "op-panel", downloadId: 3 });
    expect(host.textContent).toContain("이 작업의 파일");
  } finally { vi.useRealTimers(); }
});

it("does not look up another browser's tab IDs in the local profile", async () => {
  sendMessage.mockImplementation(async (msg) => msg.kind === "get-conn-status" ? { state: "connected" } : { ok: true, result: { ...status, operation: { ...status.operation, clientId: "remote" } } });
  await render();
  expect(getTab).not.toHaveBeenCalled();
  expect(host.textContent).toContain("다른 브라우저의 작업 탭");
});

it("refreshes status after reconnect and shows a closed tab without failing", async () => {
  getTab.mockRejectedValue(new Error("No tab"));
  await render();
  expect(host.textContent).toContain("닫힌 탭");
  const before = sendMessage.mock.calls.length;
  await act(async () => { for (const listener of listeners) listener({ kind: "conn-status", status: { state: "disconnected" } }); });
  await act(async () => { for (const listener of listeners) listener({ kind: "conn-status", status: { state: "connected" } }); });
  expect(sendMessage.mock.calls.slice(before).some(([msg]) => msg.method === "status.get")).toBe(true);
});

it("keeps connection state when a status event arrives before initial connection reply", async () => {
  let answer!: (value: unknown) => void;
  sendMessage.mockImplementation(async (msg) => msg.kind === "get-conn-status" ? new Promise((resolve) => { answer = resolve; }) : { ok: true, result: status });
  await render();
  await act(async () => {
    for (const listener of listeners) listener({ kind: "bridge-event", event: "status.changed", data: status });
    answer({ state: "connected" });
  });
  expect(stopButton().disabled).toBe(false);
});

it("does not claim a successful stop if the operation already ended", async () => {
  await render();
  sendMessage.mockImplementation(async (msg) => ({ ok: true, result: msg.method === "operation.abort" ? { aborted: false } : { ...status, operation: null } }));
  await act(async () => stopButton().click());
  expect(host.textContent).not.toContain("중단됨:");
  expect(stopButton()).toBeUndefined();
});
