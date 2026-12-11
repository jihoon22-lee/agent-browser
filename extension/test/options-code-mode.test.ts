import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CodeModeSetting } from "../src/options/CodeModeSetting";

let root: Root, host: HTMLDivElement;
let settings: { codeMode: boolean; codeModeDefault: boolean; codeModeChosen: boolean };
const sent: { method: string; params: Record<string, unknown> }[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  settings = { codeMode: false, codeModeDefault: false, codeModeChosen: false };
  sent.length = 0;
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async (message: { kind: string; method: string; params: Record<string, unknown> }) => {
    sent.push({ method: message.method, params: message.params });
    if (message.method === "settings.set") settings = { ...settings, codeMode: message.params.codeMode as boolean, codeModeChosen: true };
    return { ok: true, result: settings };
  }) } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const settle = () => new Promise(r => setTimeout(r, 0));

it("shows the Bridge's value and changes it through the Bridge", async () => {
  await act(async () => { root.render(createElement(CodeModeSetting, { connected: true })); await settle(); });
  expect(sent[0]).toEqual({ method: "settings.get", params: {} });
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  expect(box.disabled).toBe(false);
  expect(host.querySelector("label.check")?.textContent).toContain("코드 모드");
  expect(host.textContent).toContain("OpenCode 2.4 이상에서 모델이 여러 브라우저 동작을 스크립트 한 번으로 실행합니다. 다음 런타임 시작부터 적용됩니다.");
  await act(async () => { box.click(); await settle(); });
  expect(sent.at(-1)).toEqual({ method: "settings.set", params: { codeMode: true } });
  expect(box.checked).toBe(true);
});

it("follows a default the Bridge turned on and waits for the Bridge before it can be changed", async () => {
  settings = { codeMode: true, codeModeDefault: true, codeModeChosen: false };
  await act(async () => { root.render(createElement(CodeModeSetting, { connected: false })); await settle(); });
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.disabled).toBe(true);
  expect(sent).toHaveLength(0);
  await act(async () => { root.render(createElement(CodeModeSetting, { connected: true })); await settle(); });
  expect(box.checked).toBe(true);
  expect(box.disabled).toBe(false);
});

it("is laid out so the Korean text wraps instead of being cut", async () => {
  await act(async () => { root.render(createElement(CodeModeSetting, { connected: true })); await settle(); });
  // The label sits in the options page's wrapping check row, never in a button (which does not wrap).
  expect(host.querySelector("button")).toBeNull();
  const css = readFileSync(join(__dirname, "..", "src", "options", "style.css"), "utf8");
  const rule = css.match(/\.options \.check \{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toContain("display: flex");
  expect(rule).not.toMatch(/nowrap|overflow|ellipsis|height/);
  expect(css).toMatch(/word-break: keep-all; overflow-wrap: break-word/);
});
