// The panel around one automation component: a Bridge that answers what the test tells it to, and hands to use it with.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

export type Request = { kind: string; method?: string; params?: Record<string, any> } & Record<string, any>;
export const calls: Request[] = [];
export const reply = vi.fn(async (_message: Request): Promise<unknown> => ({}));
/** Answers by Bridge method or message kind; anything else gets an empty answer. */
export const serve = (answers: Record<string, unknown>) => reply.mockImplementation(async message => {
  const answer = answers[message.method ?? message.kind];
  return typeof answer === "function" ? answer(message.params ?? message) : answer ?? {};
});
export const methods = () => calls.filter(call => call.kind === "bridge").map(call => call.method!);
export const params = (method: string) => calls.filter(call => call.method === method).at(-1)?.params;

export const opened = vi.fn(async (_tab: unknown) => ({}));
export const updated = vi.fn(async (..._tab: unknown[]) => ({}));
export const focused = vi.fn(async (..._window: unknown[]) => ({}));
export const session: Record<string, unknown> = {};
export const local: Record<string, unknown> = {};
/** The page the user looks at, the tabs that are open, and pages of the extension among them. */
export const browser = { active: { id: 5, windowId: 1, url: "https://demo.test/board?page=2", title: "게시판" } as any, tabs: new Map<number, any>(), open: [] as any[] };

const activated = new Set<() => void>();
/** The user turns to another tab. */
export const turn = () => act(async () => { for (const fn of activated) fn(); });
const listeners = new Set<(message: unknown) => void>(), storage = new Set<(changes: unknown, area: string) => void>();
export let host: HTMLDivElement;
let root: Root;

const area = (name: "local" | "session", store: Record<string, unknown>) => ({
  get: async (key: string) => ({ [key]: store[key] }),
  set: vi.fn(async (values: Record<string, unknown>) => {
    Object.assign(store, values);
    for (const fn of storage) fn(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), name);
  }),
  remove: vi.fn(async (key: string) => { delete store[key]; }),
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls.length = 0;
  for (const store of [session, local]) for (const key of Object.keys(store)) delete store[key];
  browser.tabs = new Map([[17, { id: 17, windowId: 9 }]]);
  browser.open = [];
  for (const mock of [opened, updated, focused]) mock.mockClear();
  reply.mockReset();
  reply.mockImplementation(async () => ({}));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("chrome", {
    runtime: {
      getURL: (path: string) => "chrome-extension://fixture/" + path,
      sendMessage: async (message: Request) => {
        calls.push(message);
        try { return { ok: true, result: await reply(message) }; }
        catch (error) { return { ok: false, error: { message: (error as Error).message } }; }
      },
      onMessage: { addListener: (fn: any) => listeners.add(fn), removeListener: (fn: any) => listeners.delete(fn) },
    },
    storage: {
      local: area("local", local), session: area("session", session),
      onChanged: { addListener: (fn: any) => storage.add(fn), removeListener: (fn: any) => storage.delete(fn) },
    },
    tabs: {
      create: opened, update: updated,
      get: async (id: number) => { const tab = browser.tabs.get(id) ?? browser.open.find(page => page.id === id); if (!tab) throw Error("No tab"); return tab; },
      query: async ({ url }: { url?: string }) => url ? browser.open.filter(tab => tab.url === url) : [browser.active],
      onActivated: { addListener: (fn: any) => activated.add(fn), removeListener: (fn: any) => activated.delete(fn) },
    },
    windows: { update: focused },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  listeners.clear(); storage.clear(); activated.clear();
  vi.unstubAllGlobals();
});

export const render = (node: ReactNode) => act(async () => root.render(node));
/** Longer than the pause after which a burst of changes is read once. */
export const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
export const tell = (message: unknown) => act(async () => { for (const fn of listeners) fn(message); });
export const changed = async (...kinds: string[]) => {
  for (const kind of kinds) await tell({ kind: "bridge-event", event: "automation.event", data: { kind } });
  await settle();
};

export const text = () => host.textContent ?? "";
const named = (el: Element, name: string) => el.getAttribute("aria-label") === name || el.textContent?.trim() === name;
export const button = (name: string, index = 0) => [...host.querySelectorAll<HTMLButtonElement>("button")].filter(el => named(el, name))[index];
export async function click(name: string, index = 0) {
  const el = button(name, index);
  expect(el, `button ${name}`).toBeDefined();
  await act(async () => el!.click());
}
/** Opens a ⋯ (or "새로 만들기") and picks an entry; `sure` also answers its question. */
export async function pick(menu: string, entry: string, sure = false) {
  await click(menu);
  const popover = host.querySelector(".session-menu-popover")!;
  const el = [...popover.querySelectorAll("button")].find(item => item.textContent?.startsWith(entry));
  expect(el, `${menu} › ${entry}`).toBeDefined();
  await act(async () => el!.click());
  if (sure) await click(`${entry} 확인`);
}
export const field = (label: string) => {
  const box = [...host.querySelectorAll("label")].find(el => el.textContent?.trim().startsWith(label));
  const el = box?.querySelector("input, textarea, select") ?? host.querySelector(`[aria-label="${label}"]`);
  expect(el, `field ${label}`).toBeTruthy();
  return el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
};
export const setField = (label: string, value: string) => act(async () => {
  const el = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
export const check = (label: string) => act(async () => (field(label) as HTMLInputElement).click());
