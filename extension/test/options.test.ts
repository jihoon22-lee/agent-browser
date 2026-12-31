import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/options/App";
let root: Root, host: HTMLDivElement;
let send: ReturnType<typeof vi.fn>, save: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  send = vi.fn(async message => message.kind === "get-conn-status" ? { state: "connected" } : message.method === "profile.list" ? { ok: true, result: { profiles: [{ id: "native", name: "기존 환경", kind: "windows", directory: "C:\\work", executable: "C:\\opencode.exe", hasPassword: true, envKeys: ["PRIVATE_KEY"] }], defaultProfileId: "native" } } : { ok: true, result: {} });
  save = vi.fn(async () => {});
  vi.stubGlobal("chrome", { runtime: { sendMessage: send, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } }, storage: { local: { get: vi.fn(async () => ({})), set: save } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (label: string) => [...host.querySelectorAll("button")].find(element => element.textContent === label)!;
async function render() { await act(async () => root.render(createElement(App))); }
/** The form for another profile stays out of the way until it is asked for. */
async function addProfile() { expect(host.querySelector(".profile-form")).toBeNull(); await act(async () => button("프로필 추가").click()); }
it("edits a profile without exposing or replacing saved secrets", async () => {
  await render(); await act(async () => button("편집").click());
  await fill("작업 디렉터리", "C:\\changed");
  await act(async () => button("프로필 저장").click());
  const call = send.mock.calls.find(([message]) => message.method === "profile.save")![0];
  expect(call.params.profile.id).toBe("native"); expect(call.params.profile).not.toHaveProperty("password"); expect(call.params.profile).not.toHaveProperty("env");
  expect(host.textContent).not.toContain("PRIVATE_KEY");
});
it("reports pairing storage failure without claiming it was saved", async () => {
  save.mockRejectedValue(new Error("저장소 오류")); await render(); await act(async () => button("저장 후 연결").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("저장소 오류");
  expect(host.textContent).not.toContain("저장했습니다. 연결 상태를 확인하세요.");
  expect(send.mock.calls.some(([message]) => message.kind === "reconnect")).toBe(false);
});
async function fill(label: string, value: string) {
  const input = [...host.querySelectorAll("label")].find(element => element.firstChild?.textContent === label)!.querySelector<HTMLInputElement>("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
it("folds pairing away once connected and puts the cursor in the code field when unpaired", async () => {
  await render();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Bridge에 연결되었습니다");
  expect(host.querySelector<HTMLDetailsElement>("details.pairing-change")?.open).toBe(false);
  await act(async () => root.unmount()); root = createRoot(host);
  send.mockImplementation(async message => message.kind === "get-conn-status" ? { state: "unpaired" } : { ok: false, error: { code: "BROWSER_DISCONNECTED", message: "Bridge is not connected" } });
  await render(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.querySelector("details.pairing-change")).toBeNull();
  expect(document.activeElement).toBe([...host.querySelectorAll("label")].find(element => element.firstChild?.textContent === "페어링 코드")!.querySelector("input"));
});
it("keeps pairing folded until the status arrives and points a stopped Bridge to its start command", async () => {
  let answer!: (value: unknown) => void;
  send.mockImplementation(async message => message.kind === "get-conn-status" ? new Promise(resolve => { answer = resolve; }) : message.kind === "reconnect" ? { ok: true } : { ok: false, error: { code: "BROWSER_DISCONNECTED", message: "Bridge is not connected" } });
  await render();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("연결하는 중");
  expect(host.querySelector<HTMLDetailsElement>("details.pairing-change")?.open).toBe(false);
  // A paired browser whose Bridge is stopped needs the Bridge started, not a new pairing code.
  await act(async () => answer({ state: "disconnected", retryInMs: 4000 }));
  expect(host.querySelector<HTMLDetailsElement>("details.pairing-change")?.open).toBe(false);
  expect(host.textContent).toContain("start-bridge.cmd");
  await act(async () => button("다시 연결").click());
  expect(send.mock.calls.some(([message]) => message.kind === "reconnect")).toBe(true);
});

it("creates a profile ID when the field is left empty", async () => {
  await render();
  await addProfile();
  await fill("이름", "새 환경"); await fill("OpenCode 실행 파일의 절대 경로", "C:\\Tools\\opencode.exe"); await fill("작업 디렉터리", "C:\\Work");
  await act(async () => button("프로필 저장").click());
  const call = send.mock.calls.find(([message]) => message.method === "profile.save")![0];
  expect(call.params.profile.id).toMatch(/^windows-[a-f0-9]{8}$/);
  expect(send.mock.calls.find(([message]) => message.kind === "profiles-changed")![0].profileId).toBe(call.params.profile.id);
});
it("shows diagnostics as a checklist with the raw result folded", async () => {
  send.mockImplementation(async message => message.kind === "get-conn-status" ? { state: "connected" } : message.method === "doctor.run" ? { ok: true, result: { ok: true, checks: [{ id: "bridge", status: "ok", message: "Authenticated Bridge" }] } } : message.method === "profile.list" ? { ok: true, result: { profiles: [], defaultProfileId: null } } : { ok: true, result: {} });
  await render(); await act(async () => button("진단 실행").click());
  expect(host.querySelector(".doctor-checks")?.textContent).toContain("인증된 Bridge가 실행 중입니다");
  expect(host.querySelector<HTMLDetailsElement>("details.doctor-raw")?.open).toBe(false);
});
it("tells an open side panel when a profile's server was stopped or started", async () => {
  const original = send.getMockImplementation() as (message: any) => Promise<any>;
  let stopped = true;
  send.mockImplementation(async message => message.method === "runtime.stop" ? { ok: true, result: { stopped } } : message.method === "runtime.ensure" ? { ok: true, result: { state: "ready", version: "1.18.29" } } : original(message));
  const notices = () => send.mock.calls.map(([message]) => message).filter(message => message.kind === "profiles-changed");
  await render();
  await act(async () => button("서버 중지").click());
  expect(notices()).toEqual([{ kind: "profiles-changed", profileId: "native", runtime: "stopped" }]);
  await act(async () => button("시작·연결 확인").click());
  expect(notices().at(-1)).toEqual({ kind: "profiles-changed", profileId: "native", runtime: "started" });
  // An external server that was not stopped leaves the panel's connection alone.
  stopped = false;
  await act(async () => button("서버 중지").click());
  expect(notices()).toHaveLength(2);
});

it("uses inline confirmation for profile deletion and supports canceling profile edit", async () => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  await render();
  expect(host.textContent).toContain("비밀번호 저장됨");
  expect(host.textContent).toContain("환경변수 1개");
  expect(host.textContent).not.toContain("PRIVATE_KEY");

  await act(async () => button("편집").click());
  expect(button("편집 취소")).toBeDefined();
  await act(async () => button("편집 취소").click());
  expect(button("편집 취소")).toBeUndefined();

  await act(async () => button("삭제").click());
  expect(confirm).not.toHaveBeenCalled();
  expect(host.querySelector(".inline-confirm")).not.toBeNull();
  await act(async () => button("취소").click());
  expect(host.querySelector(".inline-confirm")).toBeNull();
  expect(send.mock.calls.some(([message]) => message.method === "profile.delete")).toBe(false);

  await act(async () => button("삭제").click());
  await act(async () => button("삭제 확인").click());
  expect(send.mock.calls.some(([message]) => message.method === "profile.delete" && message.params.profileId === "native")).toBe(true);
});

it("selects a local Pi or OMP harness without any OpenCode server credentials",async()=>{
  await render();
  await addProfile();
  const select=host.querySelector<HTMLSelectElement>('[aria-label="하네스"]')!;
  expect(select?.value).toBe("opencode");
  for(const harness of ["omp","pi"]){
    await act(async()=>{select.value=harness;select.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(host.querySelector('option[value="external"]')).toBeNull();
    expect(host.querySelector('input[type="password"][autocomplete="new-password"]')).toBeNull();
  }
  await fill("이름","조사");
  await fill("Pi 실행 파일의 절대 경로","C:\\Tools\\pi.exe");
  await fill("작업 디렉터리","C:\\Work");
  await act(async()=>button("프로필 저장").click());
  const saved=send.mock.calls.find(([msg])=>msg.method==="profile.save")![0].params.profile;
  expect(saved.harness).toBe("pi");
  expect(saved).not.toHaveProperty("username");
});

it("shows discovered harnesses for selection and never overwrites a path during a search", async()=>{
  await render();
  await addProfile();
  const picker=host.querySelector<HTMLSelectElement>('[aria-label="하네스"]')!;
  await act(async()=>{picker.value="pi";picker.dispatchEvent(new Event("change",{bubbles:true}));});
  await fill("Pi 실행 파일의 절대 경로","C:\\Custom\\pi.exe");
  const path=host.querySelector<HTMLInputElement>('input[placeholder="C:\\\\Tools\\\\pi.exe"]')!;
  send.mockResolvedValueOnce({ok:true,result:{executables:["C:\\Tools\\pi.exe"]}});
  await act(async()=>button("Pi 실행 파일 찾기").click());
  expect(send).toHaveBeenCalledWith(expect.objectContaining({method:"profile.discover",params:{harness:"pi",kind:"windows"}}));
  expect(path.value).toBe("C:\\Custom\\pi.exe");
  await act(async()=>button("C:\\Tools\\pi.exe").click());
  expect(path.value).toBe("C:\\Tools\\pi.exe");
  await act(async()=>{picker.value="omp";picker.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(host.textContent).not.toContain("C:\\Tools\\pi.exe");
  expect(send.mock.calls.some(([msg])=>msg.method==="profile.save")).toBe(false);
});

it.each(["omp", "pi"])("labels stopping a %s profile as a harness action", async harness => {
  const original = send.getMockImplementation() as (message: any) => Promise<any>;
  send.mockImplementation(async message => {
    const answer = await original(message);
    if (message.method === "profile.list") answer.result.profiles[0].harness = harness;
    return answer;
  });
  await render();
  expect(button("서버 중지")).toBeUndefined();
  await act(async () => button("하네스 중지").click());
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ method: "runtime.stop", params: { profileId: "native" } }));
});

it("renames live profiles and selects a default without resending any runtime fields",async()=>{
  await render();
  await act(async()=>button("편집").click());
  await fill("이름","  조사 환경  ");
  await act(async()=>button("프로필 저장").click());
  expect(send).toHaveBeenCalledWith({kind:"bridge",method:"profile.updateMetadata",params:{profileId:"native",name:"조사 환경",makeDefault:true}});
  expect(send).toHaveBeenCalledWith({kind:"profiles-changed",profileId:"native",metadataOnly:true});
  expect(send.mock.calls.some(([msg])=>msg.method==="profile.save"||msg.method==="runtime.stop")).toBe(false);
});

it.each([["인증 사용자","user"],["새 비밀번호","fixture"],["포트(선택)","5224"],["OpenCode 실행 파일의 절대 경로","C:\\other.exe"]])(
  "keeps the existing save path for a change to %s",async(label,value)=>{
    await render();
    await act(async()=>button("편집").click());
    await fill(label,value);
    await act(async()=>button("프로필 저장").click());
    expect(send.mock.calls.some(([msg])=>msg.method==="profile.save")).toBe(true);
    expect(send.mock.calls.some(([msg])=>msg.method==="profile.updateMetadata")).toBe(false);
  });
