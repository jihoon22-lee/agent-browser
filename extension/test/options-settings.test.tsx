import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/options/App";

let root: Root, host: HTMLDivElement;
let stored: Record<string, unknown>, granted: Set<string>, bridge: { codeMode: boolean }, connected: boolean;
const listeners = new Set<(changes: Record<string, { newValue: unknown }>, area: string) => void>();
const request = vi.fn(), remove = vi.fn(), sent = vi.fn(), set = vi.fn();
const event = { addListener: vi.fn(), removeListener: vi.fn() };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stored = {}; granted = new Set(); bridge = { codeMode: false }; connected = true;
  listeners.clear();
  request.mockReset().mockImplementation(async ({ permissions: [name] }) => { granted.add(name); return true; });
  remove.mockReset().mockImplementation(async ({ permissions: [name] }) => { granted.delete(name); return true; });
  set.mockReset().mockImplementation(async (values: Record<string, unknown>) => {
    Object.assign(stored, values);
    for (const listener of listeners) listener(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), "local");
  });
  sent.mockReset().mockImplementation(async (message: { kind: string; method?: string; params?: { codeMode?: boolean } }) => {
    if (message.kind === "get-conn-status") return { state: connected ? "connected" : "disconnected" };
    if (message.method === "settings.set") bridge = { codeMode: message.params!.codeMode! };
    if (message.method?.startsWith("settings.")) return { ok: true, result: { ...bridge } };
    return { ok: true, result: message.method === "profile.list" ? { profiles: [], defaultProfileId: null } : {} };
  });
  vi.stubGlobal("chrome", {
    storage: { local: { get: vi.fn(async () => ({ ...stored })), set }, onChanged: { addListener: (fn: never) => listeners.add(fn), removeListener: (fn: never) => listeners.delete(fn) } },
    permissions: { contains: async ({ permissions: [name] }: { permissions: string[] }) => granted.has(name!), request, remove, onAdded: event, onRemoved: event },
    runtime: { sendMessage: sent, onMessage: event, getManifest: () => ({ version: "1.2.3" }) },
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); location.hash = ""; });

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const render = () => act(async () => { root.render(<App />); await settle(); });
const go = (hash: string) => act(async () => { location.hash = hash; dispatchEvent(new Event("hashchange")); await settle(); });
const named = <T extends HTMLElement>(role: string, name: string) => [...host.querySelectorAll<T>(role)].find(el => {
  const label = el.getAttribute("aria-labelledby");
  return (label ? document.getElementById(label)?.textContent : el.getAttribute("aria-label") ?? el.textContent) === name;
})!;
const toggle = (name: string) => named<HTMLInputElement>('[role="switch"]', name);
const press = (element: HTMLElement) => act(async () => { element.click(); await settle(); });
const row = (name: string) => toggle(name).closest(".setting")!;
const shown = () => [...host.querySelectorAll("main > section:not([hidden])")].map(section => section.querySelector("h2")!.textContent);

it("shows one group at a time and opens the one a link names", async () => {
  location.hash = "#work";
  await render();
  expect(shown()).toEqual(["작업 방식"]);
  expect([...host.querySelectorAll("nav a")].map(a => a.textContent)).toEqual(["연결", "작업 방식", "알림·권한", "화면", "다른 도구 연결", "문제 해결"]);
  expect(host.querySelector('nav [aria-current="page"]')?.textContent).toBe("작업 방식");
  await go("#help");
  expect(shown()).toEqual(["문제 해결"]);
  await go("#nowhere");
  expect(shown()).toEqual(["연결"]);
});

it("leaves the cursor where the user types while a new environment is filled in", async () => {
  sent.mockImplementation(async (message: { kind: string; method?: string }) => message.kind === "get-conn-status" ? { state: "connected" }
    : { ok: true, result: message.method === "profile.list" ? { profiles: [{ id: "work", name: "업무 PC", harness: "opencode", kind: "windows", directory: "C:\\Work", envKeys: [] }], defaultProfileId: "work" } : {} });
  await render();
  const input = (label: string) => [...host.querySelectorAll("label")].find(el => el.textContent?.startsWith(label))!.querySelector("input")!;
  await press(named("button", "프로필 추가"));
  expect(document.activeElement).toBe(input("이름"));
  const id = input("ID");
  id.focus();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(id, "h"); id.dispatchEvent(new Event("input", { bubbles: true })); await settle(); });
  expect([id.value, document.activeElement]).toEqual(["h", id]);
  await press(named("button", "편집"));
  expect([input("이름").value, document.activeElement]).toEqual(["업무 PC", input("이름")]);
});

it("turns precise input on and off as one switch", async () => {
  await render();
  expect(toggle("정밀 조작").checked).toBe(false);
  expect(row("정밀 조작").textContent).not.toContain("디버깅하는 중");
  await press(toggle("정밀 조작"));
  expect(stored).toEqual({ trustedInput: true, advancedBrowser: true });
  expect(toggle("정밀 조작").checked).toBe(true);
  expect(row("정밀 조작").textContent).toContain("디버깅하는 중");
  await press(toggle("정밀 조작"));
  expect(stored).toEqual({ trustedInput: false, advancedBrowser: false });
});

it.each([{ trustedInput: true }, { advancedBrowser: true, trustedInput: false }])("leaves %j from an earlier version as it is until the user chooses", async old => {
  stored = { ...old };
  await render();
  expect(set).not.toHaveBeenCalled();
  expect(toggle("정밀 조작").checked).toBe(false);
  expect(row("정밀 조작").textContent).toContain("일부만 켜져");
  await press([...row("정밀 조작").querySelectorAll("button")].find(b => b.textContent === "모두 켜기")!);
  expect(stored).toEqual({ trustedInput: true, advancedBrowser: true });
  expect(row("정밀 조작").textContent).not.toContain("일부만 켜져");
});

it("keeps the experiments off and other conversations on until told otherwise", async () => {
  await render();
  expect(toggle("페이지가 알린 도구 사용").checked).toBe(false);
  expect(toggle("여러 대화 동시에 진행").checked).toBe(true);
  await press(toggle("페이지가 알린 도구 사용"));
  await press(toggle("여러 대화 동시에 진행"));
  expect(stored).toEqual({ webmcp: true, concurrentRequests: false });
  // A page declares its tools only where Chrome has WebMCP, so the switch alone can look like it does nothing.
  expect(row("페이지가 알린 도구 사용").textContent).toMatch(/WebMCP를 지원하는 Chrome/);
});

it("says so and goes back when a setting cannot be saved, and follows a change made elsewhere", async () => {
  await render();
  set.mockRejectedValueOnce(new Error("QUOTA"));
  await press(toggle("여러 대화 동시에 진행"));
  expect(toggle("여러 대화 동시에 진행").checked).toBe(true);
  expect(row("여러 대화 동시에 진행").querySelector('[role="alert"]')?.textContent).toContain("저장하지 못했습니다");
  await act(async () => { await chrome.storage.local.set({ concurrentRequests: false }); await settle(); });
  expect(toggle("여러 대화 동시에 진행").checked).toBe(false);
});

it("changes code mode through the Bridge, which has to be there for it", async () => {
  bridge.codeMode = true;
  await render();
  expect(toggle("코드 모드").checked).toBe(true);
  await press(toggle("코드 모드"));
  expect(sent).toHaveBeenLastCalledWith({ kind: "bridge", method: "settings.set", params: { codeMode: false } });
  expect(toggle("코드 모드").checked).toBe(false);
  await act(async () => root.unmount());
  connected = false; root = createRoot(host);
  await render();
  expect(toggle("코드 모드").disabled).toBe(true);
  expect(row("코드 모드").textContent).toContain("Bridge에 연결하면");
});

it.each([["데스크톱 알림", "notifications"], ["다운로드 확인", "downloads"], ["즐겨찾기 찾아보기", "bookmarks"], ["작업 탭 묶기", "tabGroups"]])("asks Chrome for %s only from its switch", async (name, permission) => {
  await render();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(false);
  await press(toggle(name));
  expect(toggle(name).checked).toBe(false);
  expect(row(name).querySelector('[role="alert"]')?.textContent).toContain("허용하지 않아");
  await press(toggle(name));
  expect(request).toHaveBeenLastCalledWith({ permissions: [permission] });
  expect(toggle(name).checked).toBe(true);
  expect(row(name).querySelector('[role="alert"]')).toBeNull();
  await press(toggle(name));
  expect(remove).toHaveBeenCalledExactlyOnceWith({ permissions: [permission] });
  expect(toggle(name).checked).toBe(false);
});

it("keeps the theme and how answers look in one place", async () => {
  stored = { theme: "mocha", a2uiEnabled: false };
  await render();
  const theme = named<HTMLSelectElement>("select", "테마"), answers = named<HTMLSelectElement>("select", "답변을 카드로 보기");
  // Up to 0.8 there was only on and off.
  expect([theme.value, answers.value]).toEqual(["mocha", "off"]);
  const choose = (select: HTMLSelectElement, value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); await settle(); });
  await choose(answers, "always");
  expect(stored).toMatchObject({ a2uiMode: "always", a2uiEnabled: true });
  await choose(answers, "off");
  expect(stored).toMatchObject({ a2uiMode: "off", a2uiEnabled: false });
  await choose(theme, "latte");
  expect(stored.theme).toBe("latte");
});

it("lets the Korean text wrap instead of cutting it", () => {
  const css = readFileSync(join(__dirname, "..", "src", "options", "style.css"), "utf8");
  expect(css).toMatch(/word-break: keep-all; overflow-wrap: break-word/);
  for (const rule of css.match(/\.options \.(setting|choices)[^{]*\{[^}]*\}/g)!) expect(rule).not.toMatch(/nowrap|overflow|ellipsis/);
});
