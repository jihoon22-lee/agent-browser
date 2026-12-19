import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentClient } from "../src/agents/types";
import { SaveAsPanel } from "../src/sidepanel/SaveAsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const COMMAND = "---\ndescription: \"주간 보고 정리\"\n---\n이번 주 변경을 정리해줘\n";

function fakeApi(options: { fsWrite?: boolean | "unknown"; commands?: string[]; skills?: string[]; files?: string[] } = {}) {
  const files = new Set(options.files ?? []);
  const state = { commands: options.commands ?? ["init"], skills: options.skills ?? [] };
  const capabilities = options.fsWrite === "unknown" ? {} : { fsWrite: options.fsWrite ?? true };
  const api = {
    capabilities,
    detectPanelCapabilities: vi.fn(async () => capabilities),
    getCommands: vi.fn(async () => state.commands.map(name => ({ name }))),
    getSkills: vi.fn(async () => state.skills.map(name => ({ name }))),
    projectFileExists: vi.fn(async (path: string) => files.has(path)),
    writeProjectFile: vi.fn(async (path: string) => ({ path: `/repo/app/${path}` })),
  };
  return { api: api as unknown as AgentClient & typeof api, files, state };
}

describe("save as command or skill", () => {
  let root: Root, container: HTMLDivElement;
  beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

  type Props = Parameters<typeof SaveAsPanel>[0];
  const props = (api: AgentClient | undefined, patch: Partial<Props> = {}): Props => ({ api, apiVersion: "v2", revision: 1, directory: "/repo/app", lastUserText: "이번 주 변경을 정리해줘", commands: [], skills: [], refreshCommands: async () => undefined, ...patch });
  const render = (value: Props) => act(() => root.render(createElement(SaveAsPanel, value)));
  const $ = <T extends Element>(selector: string) => container.querySelector<T>(selector);
  const field = (label: string) => [...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find(element => element.getAttribute("aria-label") === label)!;
  const button = (text: string) => [...container.querySelectorAll("button")].find(element => element.textContent === text)!;
  const type = (label: string, value: string) => act(() => {
    const element = field(label);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = async (text: string) => { await act(async () => { button(text).click(); }); };
  const open = () => act(() => { const details = $<HTMLDetailsElement>("details")!; details.open = true; details.dispatchEvent(new Event("toggle")); });
  const chooseSkill = () => act(() => { [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")].find(radio => radio.value === "skill")!.click(); });
  const preview = () => $("[aria-label='저장 미리 보기']");

  it("seeds a picked control in a skill draft, keeps edits and invalidates the old preview", async () => {
    const { api } = fakeApi();
    const pickRef = { current: null as null | ((text: string) => void) };
    render(props(api, {pickRef}));
    open();
    chooseSkill();
    type("이름","find-invoices");
    type("설명","청구서 확인");
    await press("미리 보기");
    expect(preview()).toBeTruthy();
    act(() => { pickRef.current!("선택한 버튼 정보"); });
    expect(field("내용").value).toBe("이번 주 변경을 정리해줘\n\n선택한 버튼 정보");
    expect(preview()).toBeNull();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
    await press("미리 보기");
    expect(preview()!.textContent).toContain(".opencode/skill/find-invoices/SKILL.md");
    expect(preview()!.textContent).toContain("선택한 버튼 정보");
  });

  it("v2: previews the exact path and content, then writes exactly that after one more check", async () => {
    const { api } = fakeApi();
    render(props(api));
    expect($("summary")!.textContent).toBe("커맨드·스킬로 저장");
    open();
    expect(field("내용").value).toBe("이번 주 변경을 정리해줘");
    type("이름", "weekly-report"); type("설명", "주간 보고 정리");
    await press("미리 보기");
    expect(preview()!.textContent).toContain(".opencode/command/weekly-report.md");
    expect(preview()!.textContent).toContain("/repo/app/.opencode/command/weekly-report.md");
    expect(preview()!.querySelector("pre")!.textContent).toBe(COMMAND);
    expect(api.projectFileExists.mock.calls.map(call => call[0])).toEqual([".opencode/command/weekly-report.md", ".opencode/commands/weekly-report.md"]);
    expect(api.writeProjectFile).not.toHaveBeenCalled();
    await press("취소");
    expect(preview()).toBeNull();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
    await press("미리 보기");
    await press("이 내용으로 저장");
    expect(api.projectFileExists).toHaveBeenCalledTimes(6);
    expect(api.writeProjectFile.mock.calls).toEqual([[".opencode/command/weekly-report.md", COMMAND]]);
    expect(preview()).toBeNull();
    expect($("[role=status]")!.textContent).toContain("저장했습니다: /repo/app/.opencode/command/weekly-report.md");
    expect($("[role=status]")!.textContent).toContain("목록에 나타나기를 기다리는 중");
    render(props(api, { commands: [{ name: "weekly-report" }] }));
    expect($("[role=status]")!.textContent).toContain("목록에 나타났습니다.");
  });

  it("v2: a skill needs a description and goes to .opencode/skill/<name>/SKILL.md", async () => {
    const { api } = fakeApi();
    render(props(api));
    open();
    chooseSkill();
    type("이름", "page-check");
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toBe("스킬은 설명이 필요합니다. 언제 쓰는 스킬인지 한 줄로 적으세요.");
    type("설명", "페이지 점검");
    expect($("[role=alert]")).toBeNull();
    await press("미리 보기");
    expect(preview()!.querySelector("pre")!.textContent).toBe("---\nname: \"page-check\"\ndescription: \"페이지 점검\"\n---\n이번 주 변경을 정리해줘\n");
    await press("이 내용으로 저장");
    expect(api.writeProjectFile.mock.calls[0]![0]).toBe(".opencode/skill/page-check/SKILL.md");
    render(props(api, { skills: [{ name: "page-check" }] }));
    expect($("[role=status]")!.textContent).toContain("목록에 나타났습니다.");
  });

  it("v2: refuses an existing name, an existing file, a missing folder, and a file that appeared after the preview", async () => {
    const { api, files, state } = fakeApi({ commands: ["init", "weekly-report"] });
    render(props(api));
    open();
    type("이름", "weekly-report");
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toBe("같은 이름의 커맨드나 스킬이 이미 있습니다: weekly-report");
    expect(preview()).toBeNull();
    state.commands = ["init"];
    files.add(".opencode/commands/weekly-report.md");
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toBe("이미 있는 파일입니다: .opencode/commands/weekly-report.md");
    files.clear();
    api.projectFileExists.mockRejectedValueOnce(new Error("OpenCode HTTP 404: Location not found"));
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toContain("Location not found");
    await press("미리 보기");
    expect(preview()).not.toBeNull();
    files.add(".opencode/command/weekly-report.md");
    await press("이 내용으로 저장");
    expect($("[role=alert]")!.textContent).toBe("이미 있는 파일입니다: .opencode/command/weekly-report.md");
    expect(preview()).toBeNull();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
  });

  it("an edit while a name check is in flight cannot bring the old preview back", async () => {
    const {api} = fakeApi();
    let finish!: () => void;
    const held = new Promise<void>(resolve=>{finish=resolve;});
    api.getCommands.mockImplementationOnce(async()=>{await held;return [];});
    render(props(api));
    open(); type("이름","weekly-report");
    await press("미리 보기");
    type("내용","새로 입력한 내용");
    await act(async()=>{finish(); await held;});
    expect(preview()).toBeNull();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
  });

  it("drops the preview on any edit and when the connection changes, so nothing confirmed goes elsewhere", async () => {
    const { api } = fakeApi();
    render(props(api));
    open();
    type("이름", "weekly-report");
    await press("미리 보기");
    expect(preview()).not.toBeNull();
    type("내용", "바뀐 내용");
    expect(preview()).toBeNull();
    await press("미리 보기");
    expect(preview()).not.toBeNull();
    // A project switch reconnects: a new revision (and a new client) for another folder.
    const other = fakeApi();
    render(props(other.api, { revision: 2, directory: "/repo/other" }));
    expect(preview()).toBeNull();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
    await press("미리 보기");
    expect(preview()!.textContent).toContain("/repo/other/.opencode/command/weekly-report.md");
    await press("이 내용으로 저장");
    expect(other.api.writeProjectFile).toHaveBeenCalledTimes(1);
    expect(api.writeProjectFile).not.toHaveBeenCalled();
  });

  it("drops a preview still loading when the project switches, so the old folder's path is never shown under the new one", async () => {
    for (const apiVersion of ["v1", "v2"] as const) {
      const { api } = fakeApi();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      api.getCommands.mockImplementationOnce(async () => { await gate; return [{ name: "init" }]; });
      render(props(api, { apiVersion }));
      open();
      type("이름", "weekly-report");
      await press("미리 보기");
      expect(preview()).toBeNull();
      // The switch lands while the old client is still answering.
      const other = fakeApi();
      render(props(other.api, { apiVersion, revision: 2, directory: "/repo/other" }));
      await act(async () => { release(); await gate; });
      for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
      expect(preview(), apiVersion).toBeNull();
      expect(container.textContent).not.toContain("/repo/app");
      expect(button("미리 보기").disabled).toBe(false);
      act(() => root.render(createElement("div")));
    }
  });

  it("clears the saved status and an error when the connection changes", async () => {
    const { api } = fakeApi({ commands: ["init", "taken"] });
    render(props(api));
    open();
    type("이름", "taken");
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toContain("같은 이름의 커맨드나 스킬이 이미 있습니다");
    render(props(api, { revision: 2 }));
    expect($("[role=alert]")).toBeNull();
    type("이름", "weekly-report");
    await press("미리 보기");
    await press("이 내용으로 저장");
    expect($("[role=status]")!.textContent).toContain("저장했습니다");
    render(props(fakeApi().api, { revision: 3, directory: "/repo/other" }));
    expect($("[role=status]")).toBeNull();
  });

  it("v2 without the write API (or with it still unknown after the probe) shows the file to make by hand", async () => {
    for (const fsWrite of [false, "unknown"] as const) {
      const { api } = fakeApi({ fsWrite });
      render(props(api, { directory: undefined }));
      open();
      type("이름", "weekly-report");
      await press("미리 보기");
      expect(api.detectPanelCapabilities).toHaveBeenCalled();
      expect(preview()!.textContent).toContain("서버의 기본 작업 위치 기준");
      expect(preview()!.textContent).toContain("약 1초 안에 목록에 나타납니다");
      expect(button("경로 복사")).toBeDefined();
      expect(button("내용 복사")).toBeDefined();
      expect(button("이 내용으로 저장")).toBeUndefined();
      expect(api.projectFileExists).not.toHaveBeenCalled();
      expect(api.writeProjectFile).not.toHaveBeenCalled();
      act(() => root.render(createElement("div")));
    }
  });

  it("v1 has no file-write API: path and content to copy, and the note that v1 lists new files only after a restart", async () => {
    const { api } = fakeApi();
    const v1 = { getCommands: api.getCommands, getSkills: api.getSkills } as unknown as AgentClient;
    render(props(v1, { apiVersion: "v1" }));
    open();
    type("이름", "weekly-report");
    await press("미리 보기");
    expect(preview()!.querySelector("pre")!.textContent).toBe("---\ndescription: \"\"\n---\n이번 주 변경을 정리해줘\n");
    expect(preview()!.textContent).toContain("OpenCode v1에는 파일을 쓰는 API가 없어");
    expect(preview()!.textContent).toContain("OpenCode를 다시 시작한 뒤에야 목록에 나타납니다");
    expect(button("이 내용으로 저장")).toBeUndefined();
  });

  it("says when a saved file has not shown up in the list a few seconds later, after reading it once more", async () => {
    vi.useFakeTimers();
    const { api } = fakeApi();
    render(props(api));
    open();
    type("이름", "weekly-report");
    await press("미리 보기");
    await press("이 내용으로 저장");
    expect(api.getCommands).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    // One more read (the panel's own refresh found nothing to refresh, so the server's list).
    expect(api.getCommands).toHaveBeenCalledTimes(3);
    expect($("[role=status]")!.textContent).toBe("저장했지만 아직 목록에 없습니다: /repo/app/.opencode/command/weekly-report.md 잠시 뒤 커맨드·스킬 목록을 다시 확인하세요.");
  });

  it("fills the content from the latest message on request, and needs a connection", async () => {
    render(props(undefined, { lastUserText: "" }));
    open();
    expect(button("최근 내 메시지 가져오기").disabled).toBe(true);
    type("이름", "weekly-report"); type("내용", "직접 쓴 내용");
    await press("미리 보기");
    expect($("[role=alert]")!.textContent).toBe("먼저 실행 환경을 연결하세요.");
    const { api } = fakeApi();
    render(props(api, { lastUserText: "다시 가져온 요청" }));
    await press("최근 내 메시지 가져오기");
    expect(field("내용").value).toBe("다시 가져온 요청");
  });
});
