import { conflictOf, latestUserText, projectPath, savePlan, type SaveForm } from "../src/sidepanel/save-as";
import type { AgentClient } from "../src/agents/types";

const form = (patch: Partial<SaveForm> = {}): SaveForm => ({ kind: "command", name: "weekly-report", description: "주간 보고서 정리", content: "이번 주 변경을 정리해줘", ...patch });

describe("save as command or skill: the plan", () => {
  it("puts a command in .opencode/command and a skill in .opencode/skill/<name>/SKILL.md, always behind frontmatter", () => {
    expect(savePlan(form(), "/repo/app")).toEqual({
      kind: "command", name: "weekly-report", relative: ".opencode/command/weekly-report.md", absolute: "/repo/app/.opencode/command/weekly-report.md",
      siblings: [".opencode/commands/weekly-report.md"],
      content: "---\ndescription: \"주간 보고서 정리\"\n---\n이번 주 변경을 정리해줘\n",
    });
    expect(savePlan(form({ kind: "skill", name: "page-check", description: "페이지 점검: \"제목\"과 링크", content: "---\n# 점검\n" }), "C:\\work\\app\\")).toEqual({
      kind: "skill", name: "page-check", relative: ".opencode/skill/page-check/SKILL.md", absolute: "C:\\work\\app\\.opencode\\skill\\page-check\\SKILL.md",
      siblings: [".opencode/skills/page-check/SKILL.md"],
      // A body that starts with --- stays the body: the file's own frontmatter always comes first.
      content: "---\nname: \"page-check\"\ndescription: \"페이지 점검: \\\"제목\\\"과 링크\"\n---\n---\n# 점검\n",
    });
    // A command needs no description; the frontmatter is still there.
    expect(savePlan(form({ description: "" }), undefined)).toMatchObject({ absolute: undefined, content: "---\ndescription: \"\"\n---\n이번 주 변경을 정리해줘\n" });
  });

  it("refuses names, descriptions and content the server or the panel cannot take", () => {
    const refused = (patch: Partial<SaveForm>) => { try { savePlan(form(patch), "/repo"); return ""; } catch (error) { return (error as Error).message; } };
    expect(refused({ name: "" })).toBe("이름을 입력하세요.");
    for (const name of ["Weekly", "weekly_report", "-weekly", "weekly-", "weekly--report", "주간", "a/b", "../x", "x".repeat(65)])
      expect(refused({ name }), name).toBe("이름은 영문 소문자·숫자와 하이픈(-)만 써서 64자 이하로 입력하세요. 예: weekly-report");
    expect(refused({ name: "x".repeat(64) })).toBe("");
    expect(refused({ name: "compact" })).toBe("compact는 패널이 대화 압축에 쓰는 이름입니다. 다른 이름을 고르세요.");
    // The composer answers these itself, so a command saved under one of them could never be run from the panel.
    for (const name of ["new", "sessions", "models", "skills", "commands", "ui", "export"]) {
      expect(refused({ name }), name).toBe(`/${name}은(는) 패널 내장 명령과 겹치는 이름입니다. 다른 이름을 고르세요.`);
      expect(refused({ name, kind: "skill", description: "설명" }), `skill ${name}`).toBe("");
    }
    // Windows device names resolve to a device, not a file, on a Windows server (also as a skill's folder).
    for (const name of ["con", "prn", "aux", "nul", "com1", "com9", "lpt1", "lpt9"])
      for (const kind of ["command", "skill"] as const)
        expect(refused({ name, kind, description: "설명" }), `${kind} ${name}`).toBe(`${name}은(는) Windows에서 장치 이름이라 파일 이름으로 쓸 수 없습니다. 다른 이름을 고르세요.`);
    for (const name of ["com0", "com10", "console", "nul-note", "lpt"]) expect(refused({ name }), name).toBe("");
    for (const description of ["첫 줄\n둘째 줄", "탭\t문자", "줄\u2028구분", "문단\u2029구분", "다음\u0085줄"])
      expect(refused({ description }), JSON.stringify(description)).toBe("설명은 줄바꿈이나 제어 문자 없이 한 줄로 입력하세요.");
    expect(refused({ description: "가".repeat(1025) })).toBe("설명은 1024자 이하로 입력하세요.");
    expect(refused({ kind: "skill", description: "  " })).toBe("스킬은 설명이 필요합니다. 언제 쓰는 스킬인지 한 줄로 적으세요.");
    expect(refused({ content: " \n " })).toBe("저장할 내용을 입력하세요.");
    expect(refused({ content: "가".repeat(40_000) })).toBe("내용은 64KB 이하로 입력하세요.");
  });

  it("joins the folder as the server writes it, and says nothing without one", () => {
    expect(projectPath("/", ".opencode/command/a.md")).toBe("/.opencode/command/a.md");
    expect(projectPath("/repo//", ".opencode/command/a.md")).toBe("/repo/.opencode/command/a.md");
    expect(projectPath("D:\\", ".opencode/skill/a/SKILL.md")).toBe("D:\\.opencode\\skill\\a\\SKILL.md");
    expect(projectPath(undefined, ".opencode/command/a.md")).toBeUndefined();
  });

  it("prefills from the latest user message's own text", () => {
    expect(latestUserText([
      { info: { role: "user" }, parts: [{ type: "text", text: "첫 요청" }] },
      { info: { role: "user" }, parts: [{ type: "text", text: "둘째 요청" }, { type: "file", filename: "a.txt" }, { type: "text", text: "덧붙임" }, { type: "text", text: "숨김", synthetic: true }] },
      { info: { role: "assistant" }, parts: [{ type: "text", text: "응답" }] },
    ])).toBe("둘째 요청\n덧붙임");
    expect(latestUserText([])).toBe("");
  });
});

describe("save as command or skill: what may be written", () => {
  const client = (names: { commands?: string[]; skills?: string[] }, files: string[] = [], failing?: Error) => ({
    getCommands: vi.fn(async () => (names.commands ?? []).map(name => ({ name }))),
    getSkills: vi.fn(async () => (names.skills ?? []).map(name => ({ name }))),
    projectFileExists: vi.fn(async (path: string) => { if (failing) throw failing; return files.includes(path); }),
  }) as unknown as AgentClient;
  const plan = savePlan(form(), "/repo");

  it("re-reads both lists and refuses a name either one has", async () => {
    expect(await conflictOf(client({ commands: ["init"], skills: ["weekly-report"] }), plan, true)).toBe("같은 이름의 커맨드나 스킬이 이미 있습니다: weekly-report");
    expect(await conflictOf(client({ commands: ["weekly-report"] }), plan, false)).toBe("같은 이름의 커맨드나 스킬이 이미 있습니다: weekly-report");
  });

  it("refuses a file that exists at the path or at the folder name the server also reads; a missing location is an error", async () => {
    expect(await conflictOf(client({}, [".opencode/command/weekly-report.md"]), plan, true)).toBe("이미 있는 파일입니다: .opencode/command/weekly-report.md");
    expect(await conflictOf(client({}, [".opencode/commands/weekly-report.md"]), plan, true)).toBe("이미 있는 파일입니다: .opencode/commands/weekly-report.md");
    expect(await conflictOf(client({}), plan, true)).toBeUndefined();
    await expect(conflictOf(client({}, [], new Error("OpenCode HTTP 404: Location not found")), plan, true)).rejects.toThrow("Location not found");
    // Without file access (copy only), the lists are all that is checked.
    const copyOnly = client({});
    expect(await conflictOf(copyOnly, plan, false)).toBeUndefined();
    expect(copyOnly.projectFileExists).not.toHaveBeenCalled();
  });
});

describe("reusable completion checks",()=>{
  it.each(["command","skill"] as const)("adds the expected result and action-time newText to a %s",kind=>{
    const text = savePlan(form({kind, expected:"결과 배너 표시",check:"newText",comparison:"저장 완료"}),"/repo").content;
    expect(text).toContain("예상 결과");
    expect(text).toContain("결과 배너 표시");
    expect(text).toContain('waitFor');
    expect(text).toContain('{"newText":"저장 완료"}');
    expect(text).toContain("반복하지");
  });
  it("checks field state with a freshly identified ref and escapes embedded command syntax",()=>{
    const text = savePlan(form({expected:"수량 유지",check:"value",field:"수량",comparison:"!`sample`$ARGUMENTS"}),"/").content;
    expect(text).toMatch(/browser_snapshot.*수량.*ref/);
    expect(text).toContain("browser_wait");
    expect(text).not.toMatch(/!`|\$ARGUMENTS/);
    expect(text).toContain('"value"');
    const check = savePlan(form({expected:"체크 해제",check:"unchecked",field:"옵션"}),"/").content;
    expect(check).toContain('"checked":false');
  });
  it("requires a complete condition and counts all generated text against the budget",()=>{
    for (const settings of [
      {check:"text",comparison:"결과"}, {expected:"목록 표시",check:"element"}, {expected:"목록 표시",check:"option",comparison:"확정"},
      {expected:"완료",check:"urlIncludes",comparison:"a".repeat(2001)},
      {expected:"완료",content:"x".repeat(65499)},
    ] as const) expect(()=>savePlan(form(settings),"/repo")).toThrow();
  });
});
