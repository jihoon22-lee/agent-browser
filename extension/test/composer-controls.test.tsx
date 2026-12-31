import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ConnStatus } from "../src/background/bridge-connection";
import { HeaderIdentity } from "../src/sidepanel/HeaderIdentity";
import { ModelPicker } from "../src/sidepanel/ModelPicker";
import { SessionMenu } from "../src/sidepanel/SessionActions";
import type { CompatibilityReport } from "../src/agents/compatibility";

let root: Root, host: HTMLDivElement;
const stored: Record<string, unknown> = {};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of Object.keys(stored)) delete stored[key];
  vi.stubGlobal("chrome", { storage: { local: { get: async () => stored, set: async (value: object) => { Object.assign(stored, value); } } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const named = (name: string) => [...host.querySelectorAll<HTMLElement>("button, select, input")].find(item => item.getAttribute("aria-label") === name || item.textContent === name);
const click = (name: string) => act(async () => { const item = named(name); expect(item, name).toBeDefined(); item!.click(); });

const models = [
  { providerID: "a", id: "one", name: "모델 하나", providerName: "공급자 A", variants: { high: {}, custom: {} } },
  { providerID: "b", id: "two", name: "모델 둘", providerName: "공급자 B" },
];
const agents = [{ name: "build", mode: "primary" }, { name: "plan", mode: "primary" }, { name: "helper", mode: "subagent" }];
const picker = (over: Partial<Parameters<typeof ModelPicker>[0]> = {}) => <ModelPicker models={models} modelKey="a/one" variant="high" agent="build" agents={agents} native={false} capability="이미지 입력 지원" onChoose={() => {}} openRef={{ current: null }} {...over} />;

it("names the next message's model on one button and keeps the choices behind it", async () => {
  const choose = vi.fn();
  await act(async () => root.render(picker({ onChoose: choose })));
  const button = host.querySelector<HTMLButtonElement>(".model-button")!, choices = host.querySelector<HTMLElement>(".composer-settings")!;
  expect(host.querySelector(".model-summary")!.textContent).toBe("모델 하나 · 추론 높음");
  expect(choices.hidden).toBe(true);
  await act(async () => button.click());
  expect(choices.hidden).toBe(false);
  expect(document.activeElement).toBe(named("모델"));
  const model = named("모델") as HTMLSelectElement;
  await act(async () => { model.value = "b/two"; model.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(choose).toHaveBeenCalledWith({ modelKey: "b/two", variant: "" });
  await act(async () => choices.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(choices.hidden).toBe(true);
  expect(document.activeElement).toBe(button);
});

it("names another agent, a provider's own reasoning level, and a missing model", async () => {
  await act(async () => root.render(picker({ agent: "plan", variant: "custom" })));
  expect(host.querySelector(".model-summary")!.textContent).toBe("모델 하나 · 추론 custom · plan");
  expect([...(named("에이전트") as HTMLSelectElement).options].map(option => option.value)).toEqual(["", "build", "plan"]);
  await act(async () => root.render(picker({ modelKey: "", variant: "", agent: "" })));
  expect(host.querySelector(".model-summary")!.textContent).toBe("모델 선택");
});

it("keeps favorites in their own group and finds a model by name", async () => {
  await act(async () => root.render(picker()));
  await act(async () => host.querySelector<HTMLButtonElement>(".model-button")!.click());
  await click("모델 검색·즐겨찾기");
  await click("즐겨찾기 추가");
  expect(stored.modelFavorites).toEqual(["a/one"]);
  expect([...host.querySelectorAll("optgroup")].map(group => group.label)).toEqual(["★ 즐겨찾기", "공급자 B"]);
  const search = named("모델 검색") as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "없는 이름"); search.dispatchEvent(new Event("input", { bubbles: true })); });
  // The model in use stays listed, so the closed select never shows an empty name.
  expect([...host.querySelectorAll("optgroup option")].map(option => option.textContent)).toEqual(["모델 하나 · 공급자 A"]);
  // The picker sits in the message's form: Enter here must not send the message.
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => { search.dispatchEvent(enter); });
  expect(enter.defaultPrevented).toBe(true);
});

const conn = (state: string): ConnStatus => ({ state }) as ConnStatus;
const header = (over: Partial<Parameters<typeof HeaderIdentity>[0]> = {}) => <HeaderIdentity conn={conn("connected")} profileName="업무 PC" directory="/work" harnessLabel="OpenCode" version="2.4.5" loading={false} connected compat={null} onEnvironment={() => {}} onCompatibility={() => {}} {...over} />;
it.each([
  ["everything is connected", {}, "online", "OpenCode 2.4.5 연결됨"],
  ["the harness is still starting", { connected: false, loading: true }, "waiting", "실행 환경 준비 중…"],
  ["only the Bridge answers", { connected: false }, "waiting", "OpenCode 연결 대기"],
  ["the Bridge is away", { conn: conn("disconnected"), connected: false }, "offline", "연결 끊김"],
  ["the pairing is missing", { conn: conn("not_paired"), connected: false }, "offline", "페어링 필요"],
])("says in one line when %s", async (_when, over, dot, line) => {
  await act(async () => root.render(header(over)));
  expect(host.querySelector(`.dot.${dot}`)).not.toBeNull();
  expect(host.querySelector(".connection-line")!.textContent).toBe(line);
  expect(host.querySelector(".control-chip > strong")!.textContent).toBe("업무 PC");
});
it("is connected, not waiting, while the Bridge only serves agents outside the panel", async () => {
  // No environment was registered: the browser tools work for MCP clients, and nothing is on its way.
  await act(async () => root.render(header({ profileName: undefined, connected: false })));
  expect(host.querySelector(".dot.online")).not.toBeNull();
  expect(host.querySelector(".connection-line")!.textContent).toBe("Bridge 연결됨");
});

it("shows a compatibility badge only for a version that has a problem", async () => {
  const report = (verdict: string) => ({ verdict, reason: "합성 사유" }) as CompatibilityReport;
  const open = vi.fn();
  for (const verdict of ["verified", "compatible"]) {
    await act(async () => root.render(header({ compat: report(verdict), onCompatibility: open })));
    expect(host.querySelector(".compat-pill"), verdict).toBeNull();
  }
  await act(async () => root.render(header({ compat: report("incompatible"), onCompatibility: open })));
  await act(async () => host.querySelector<HTMLButtonElement>("button.compat-pill")!.click());
  expect(open).toHaveBeenCalledTimes(1);
});

it("runs a menu action, and asks first for one that cannot be undone", async () => {
  const add = vi.fn(), remove = vi.fn();
  await act(async () => root.render(<SessionMenu label="대화 메뉴" actions={[{ label: "새 대화", run: add }, { label: "삭제", run: remove, confirm: "이 대화를 지울까요?" }]} />));
  await click("대화 메뉴"); await click("새 대화");
  expect(add).toHaveBeenCalledTimes(1);
  expect(named("새 대화")).toBeUndefined();
  await click("대화 메뉴"); await click("삭제");
  expect(remove).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("취소");
  await click("삭제 확인");
  expect(remove).toHaveBeenCalledTimes(1);
});
