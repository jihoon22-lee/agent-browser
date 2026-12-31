import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QaLoopPanel } from "../src/sidepanel/QaLoopPanel";
import { noticeOf, notifyAutomationEvent, registerNotificationClickHandler, hasNotificationsPermission } from "../src/background/notifications";
import type { Playbook } from "../src/sidepanel/automation-types";

let root: Root;
let host: HTMLDivElement;
let store: Record<string, unknown>;
let focus: ((id: string) => void) | undefined;
const contains = vi.fn(async () => true);
const request = vi.fn(async () => true);
const remove = vi.fn(async () => true);
const update = vi.fn(async (..._args: unknown[]) => ({}));
const openTab = vi.fn(async (..._args: unknown[]) => ({}));
const notify = vi.fn((id: string, _opts: unknown, done: (id: string) => void) => done(id));
const summary = { attached: true, tabId: 8, errors: [], failedRequests: [], totalConsole: 0, totalNetwork: 0, title: "QA", url: "https://fixture.test" };
const send = vi.fn(async (_msg: { kind: string; method?: string }): Promise<any> => ({ ok: true, result: summary }));
const attach = vi.fn();
const pb = { id: "p", name: "Test", variables: [] } as unknown as Playbook;
const play = (playbooks = [pb]) => root.render(<QaLoopPanel playbooks={playbooks} onAttachToChat={attach} />);
const click = async (text: string) => {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(text));
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = {};
  vi.clearAllMocks();
  contains.mockReset().mockResolvedValue(true);
  send.mockReset().mockResolvedValue({ ok: true, result: summary });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const event = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("chrome", {
    permissions: { contains, request, remove, onAdded: event, onRemoved: event },
    storage: { session: {
      get: async () => structuredClone(store),
      set: async (obj: Record<string, unknown>) => Object.assign(store, structuredClone(obj)),
    } },
    notifications: { create: notify, clear: vi.fn(), onClicked: { addListener: (fn: typeof focus) => { focus = fn; } } },
    tabs: { create: openTab, get: async (id: number) => id === 2 ? undefined : { id, windowId: 7 }, update },
    windows: { update }, runtime: { sendMessage: send },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("never reports a pass from the before-state after post-run collection failed or switched tabs", async () => {
  await act(async () => play());
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("PASS");
  for (const after of [{ ok: false, error: { message: "수집 실패" } }, { ok: true, result: { ...summary, tabId: 9 } }, { ok: true, result: { ...summary, complete: false } }]) {
    send.mockResolvedValueOnce({ ok: true, result: summary }).mockResolvedValueOnce(after);
    await click("QA 재검증 실행");
    expect(host.textContent).not.toContain("PASS");
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
  }
});

it("exports the actual post-reload records and distinguishes failure from an unobserved run", async () => {
  const links = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn() });
  const image = "data:image/png;base64,YQ==";
  let result: any = { ...summary, afterImg: image, errors: [{ level: "error", text: "Test", at: "t", url: "test", line: 2 }],
    failedRequests: [{ method: "GET", url: "test", status: 503, type: "fetch" }] };
  send.mockImplementation(async msg => {
    if (msg.kind === "qa-before-reload") return { ok: true, result: { ...summary, sinceMs: 100, beforeImg: image } };
    if (msg.method === "playbook.run") return { ok: true, result: { status: "ok", summary: "재생 완료" } };
    return { ok: true, result };
  });
  await act(async () => play());
  await click("새로 고침");
  await click("@에러로그");
  await click("@실패요청");
  expect(attach.mock.calls.map(c => c[0]).join(" ")).toMatch(/Test.*503/s);
  const select = host.querySelector("select")!;
  await act(async () => { select.value = pb.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("FAIL");
  expect(host.textContent).toContain("재생 완료");
  expect(send).toHaveBeenCalledWith({ kind: "qa-after-capture", tabId: 8, sinceMs: 100 });
  await click("버그 리포트 MD");
  await click("버그 리포트 HTML");
  expect(links).toHaveBeenCalledTimes(2);
  await click("대화에 분석 요청");
  expect(attach).toHaveBeenLastCalledWith(expect.stringContaining("503"));
  result = { ...summary, attached: false };
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("미수집");
  send.mockResolvedValueOnce({ ok: false, error: { message: "재로드 실패" } });
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("재로드 실패");
  await act(async () => play([{ ...pb, variables: [{ name: "id", required: true, sensitive: true, defaultValue: "", label: "" }] }]));
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("필수/민감");
});

it("shows nothing without the permission", async () => {
  contains.mockResolvedValue(false);
  expect(await hasNotificationsPermission()).toBe(false);
  expect(await notifyAutomationEvent({ id: "a", title: "", message: "" })).toBe(false);
  expect(notify).not.toHaveBeenCalled();
  vi.stubGlobal("chrome", undefined);
  expect(await hasNotificationsPermission()).toBe(false);
});

it("says once what happened to a run", () => {
  Object.assign(chrome.runtime, { getURL: (path: string) => "chrome-extension://fixture/" + path });
  const ran = (status: string, more = {}) => noticeOf({ kind: "schedule.ran", jobId: "daily", name: "아침 보고", status, summary: "3건", ...more });
  expect(ran("ok", { auditId: "a 1" })).toEqual({ id: "sched-daily", title: "예약 실행 완료 · 아침 보고", message: "3건", target: { canvasUrl: "chrome-extension://fixture/src/canvas/index.html?mode=audit&auditId=a%201" } });
  expect(ran("dispatched", { tabId: 7 })).toMatchObject({ title: "예약 지시 전달 · 아침 보고", target: { tabId: 7 } });
  expect(ran("failed")).toMatchObject({ title: "예약 결과 확인 · 아침 보고", target: undefined });
  // A run that waits is told by its pause, and one the user gave up is no news to them.
  expect(ran("paused_handoff")).toBeUndefined();
  expect(ran("cancelled")).toBeUndefined();
  expect(noticeOf({ kind: "handoff.paused", handoff: { id: "h1", title: "로그인 필요", detail: "로그인하세요", tabId: 3 } })).toEqual({ id: "handoff-h1", title: "로그인 필요", message: "로그인하세요", target: { tabId: 3, url: undefined } });
  for (const kind of ["schedule.saved", "watch.saved", "batch.changed", "handoff.resolved"]) expect(noticeOf({ kind })).toBeUndefined();
});

it("preserves concurrent notification destinations and never reports failed delivery as success", async () => {
  const msg = { title: "notice", message: "test" };
  const targets = [{ tabId: 1 }, { tabId: 2, url: "https://fallback.test/" }, { canvasUrl: "chrome-extension://fixture/result" }];
  await Promise.all(targets.map((target, i) => notifyAutomationEvent({ id: String(i), ...msg, target })));
  registerNotificationClickHandler();
  registerNotificationClickHandler();
  for (const key of ["other", "ab-auto:0", "ab-auto:1", "ab-auto:2", "ab-auto:absent"]) focus!(key);
  await vi.waitFor(() => expect(update).toHaveBeenCalledWith(1, { active: true }));
  expect(update).toHaveBeenCalledWith(7, { focused: true });
  expect(openTab).toHaveBeenCalledWith({ url: targets[1]!.url });
  expect(openTab).toHaveBeenCalledWith({ url: targets[2]!.canvasUrl });
  notify.mockImplementationOnce(() => { throw new Error("notification rejected"); });
  expect(await notifyAutomationEvent({ id: "failed", ...msg })).toBe(false);
  notify.mockImplementationOnce((_id, _opts, cb) => cb(""));
  expect(await notifyAutomationEvent({ id: "unknown", ...msg })).toBe(false);
});

it("requires the requested tab to finish a new load and reports timeouts", async () => {
  const { waitForQaReload } = await import("../src/background/qa-reload");
  const listeners = new Set<(tab: number, info: { status: string }) => void>();
  const emit = (tab: number, status: string) => { for (const fn of listeners) fn(tab, { status }); };
  const reload = vi.fn(async () => {});
  Object.assign(chrome.tabs, { reload, onUpdated: {
    addListener: (fn: any) => listeners.add(fn), removeListener: (fn: any) => listeners.delete(fn),
  } });
  const loading = waitForQaReload(7, 1000);
  emit(5, "loading"); emit(7, "complete");
  expect(listeners.size).toBe(1);
  emit(7, "loading"); emit(7, "complete");
  await loading;
  expect(listeners.size).toBe(0);
  await expect(waitForQaReload(7, 5)).rejects.toThrow("시간");
  expect(listeners.size).toBe(0);
  reload.mockRejectedValueOnce(new Error("닫힌 탭"));
  await expect(waitForQaReload(7, 1000)).rejects.toThrow("닫힌 탭");
  expect(listeners.size).toBe(0);
});

it("surfaces disconnects and unreachable responses with the original method and error", async () => {
  const { callAutomationBridge, formatSelfHealPrompt, missingRequiredVariables, openAutomationCanvas } =
    await import("../src/sidepanel/automation-types");
  for (const [response, reason] of [
    [undefined, "playbook.list"],
    [{ ok:false,error:{code:"BROWSER_BUSY"} }, "BROWSER_BUSY"],
    [{ ok:false,error:{code:"INTERNAL",message:"파일 읽기 실패"} }, "파일 읽기 실패"],
  ] as const) {
    send.mockResolvedValueOnce(response);
    await expect(callAutomationBridge("playbook.list")).rejects.toThrow(reason);
  }
  expect(formatSelfHealPrompt({} as any)).toBe("");
  expect(formatSelfHealPrompt({selfHeal:{prompt:"review",snapshot:{}}} as any)).toBe("review");
  expect(formatSelfHealPrompt({selfHeal:{prompt:"review"}} as any)).toBe("review");
  expect(missingRequiredVariables({} as Playbook)).toHaveLength(0);
  expect(missingRequiredVariables({ variables:[
    { name:"optional",required:false,defaultValue:"" },
    { name:"empty",required:true,defaultValue:" " },
    { name:"configured",required:true,defaultValue:"known" },
  ] } as Playbook).map(v=>v.name)).toEqual(["empty"]);
  openAutomationCanvas("batch");
  expect(openTab).not.toHaveBeenCalled();
});

it("clears a previous QA result when the selected routine disappears or the start is rejected", async()=>{
  await act(async () => play());
  const select=host.querySelector("select")!;
  await act(async () => { select.value=pb.id; select.dispatchEvent(new Event("change",{bubbles:true})); });
  send.mockResolvedValueOnce({ok:true,result:summary}).mockResolvedValueOnce({ok:true,result:{status:"failed",summary:"조회 실패"}})
    .mockResolvedValueOnce({ok:true,result:{...summary,title:undefined,url:undefined}});
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("FAIL");
  send.mockResolvedValueOnce({ok:true,result:{...summary,tabId:null}});
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("대상 탭");
  expect(host.textContent).not.toContain("FAIL");
  send.mockResolvedValueOnce({ok:true,result:summary}).mockResolvedValueOnce({ok:true,result:{status:"ok"}}).mockRejectedValueOnce(new Error("disconnected"));
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("QA 후속 수집");
  await act(async () => play([]));
  const previous = send.mock.calls.length;
  await click("QA 재검증 실행");
  expect(host.textContent).toContain("다시 선택");
  expect(send.mock.calls.length).toBe(previous);
});

it("keeps the notification module usable if the optional APIs or session store are unavailable", async()=>{
  const notice = {id:"x", title:"title", message:"text",target:{tabId:1}};
  contains.mockRejectedValueOnce(new Error("unavailable"));
  expect(await hasNotificationsPermission()).toBe(false);
  Object.assign(chrome.storage.session, { get: vi.fn(async()=>{throw Error("offline");}) });
  expect(await notifyAutomationEvent(notice)).toBe(true);
  Object.assign(chrome, {notifications:undefined});
  expect(await notifyAutomationEvent(notice)).toBe(false);
});
