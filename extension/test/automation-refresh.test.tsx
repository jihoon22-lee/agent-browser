import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AutomationHub } from "../src/sidepanel/AutomationHub";
import { DomainContextBar } from "../src/sidepanel/DomainContextBar";

let root: Root;
let host: HTMLDivElement;
type Request = { method?: string; kind: string; params?: Record<string, unknown> };
const calls: Request[] = [];
const listeners = new Set<(ev: unknown) => void>();
const reply = vi.fn(async (_message: Request): Promise<unknown> => ({}));
const badge = vi.fn();
const hub = (visible: boolean) => <AutomationHub connected visible={visible} onInboxBadgeChange={badge} onDraftToChat={vi.fn()} onSendPromptToChat={vi.fn()} />;
const methods = () => calls.filter(x => x.kind === "bridge").map(x => x.method);
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); }); };
async function tab(label: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b => b.textContent?.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls.length = 0;
  badge.mockClear();
  reply.mockReset();
  reply.mockImplementation(async () => ({}));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("chrome", { runtime: {
    sendMessage: async (msg: Request) => {
      calls.push(msg);
      return { ok: true, result: await reply(msg) };
    },
    onMessage: { addListener: (fn: (e: unknown) => void) => listeners.add(fn), removeListener: (fn: (e: unknown) => void) => listeners.delete(fn) },
  } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  listeners.clear();
});

it("loads just the unread count when hidden and the requested lists on entry", async () => {
  reply.mockImplementation(async msg => msg.method === "inbox.list" ? { unread: 2, pending: 1 } : {});
  await act(async () => root.render(hub(false)));
  expect(methods()).toEqual(["inbox.list"]);
  expect(calls.find(c => c.method === "inbox.list")!.params).toEqual({ summary: true });
  expect(badge).toHaveBeenLastCalledWith(3);
  calls.length = 0;
  await act(async () => root.render(hub(true)));
  expect(methods()).toEqual(["playbook.list"]);
  calls.length = 0;
  await tab("배치");
  expect(methods()).toEqual(["batch.list"]);
  expect(calls.find(c => c.method === "batch.list")!.params).toEqual({ summary: true });
  calls.length = 0;
  await tab("인박스");
  expect(methods().sort()).toEqual(["audit.list", "handoff.list", "inbox.list"]);
  expect(calls.find(c => c.method === "audit.list")!.params).toEqual({ summary: true });
  calls.length = 0;
  await act(async () => root.render(hub(false)));
  expect(methods()).toEqual([]);
  await act(async () => {
    for (let i = 0; i < 20; i++) for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: { kind: "schedule.ran" } });
  });
  await flush();
  expect(methods()).toEqual(["inbox.list"]);
});

it("does not replace the new tab's approved notes with a late response from the previous tab", async () => {
  let finish!: (value: unknown) => void;
  const old = new Promise(resolve => { finish = resolve; });
  const context = vi.fn();
  reply.mockImplementation(async msg => {
    if (msg.method !== "sitenote.match") return {};
    return msg.params?.url === "https://old.test/" ? old : { notes: [{ id: "n", title: "새 탭" }], context: "new" };
  });
  const view = (id: number, site: string) => <DomainContextBar connected activeTabId={id} activeUrl={site} onSiteContextChange={context} />;
  await act(async () => root.render(view(1,"https://old.test/")));
  await act(async () => root.render(view(2,"https://new.test/")));
  expect(context).toHaveBeenLastCalledWith("new");
  await act(async () => finish({ notes: [], context: "old" }));
  expect(context).toHaveBeenLastCalledWith("new");
  expect(host.textContent).toContain("사이트 메모 1");
  calls.length = 0;
  await act(async () => {
    for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: {kind: "batch.changed"} });
  });
  expect(methods()).toEqual([]);
  await act(async () => root.render(view(3,"chrome://settings")));
  expect(context).toHaveBeenLastCalledWith("");
  expect(host.innerHTML).toBe("");
});

it("offers manual review when the worker stopped during a batch approval", async () => {
  const h = { id: "pending", batchId: "job", playbookId: "play", resumeStep: 3, resuming: true, title: "확인", resolved: false };
  reply.mockImplementation(async msg => {
    if (msg.method === "handoff.list") return { handoffs: [h] };
    if (msg.method === "handoff.resolve") {
      h.resolved = true;
      return { handoff: h };
    }
    return {};
  });
  await act(async () => root.render(hub(true)));
  await tab("인박스");
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "실행 없이 인계 종료");
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(calls.find(req => req.method === "handoff.resolve")?.params).toEqual({ id: "pending", review: true });
  expect(methods()).not.toContain("handoff.resume");
  expect(host.textContent).toContain("배치에서");
  expect(badge).toHaveBeenLastCalledWith(0);
});
