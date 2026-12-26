import { test, expect, type Locator, type Page } from "@playwright/test";
import { startWorld, type World } from "./harness";
import { startOpenCodeV2Fixture } from "../fixtures/opencode-v2.mjs";

// Save as command or skill against synthetic v2 fixtures: preview first, confirmed write, copy-only fallback when fsWrite is absent.
let world: World, panel: Page;
let v2NoWrite: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
let v2: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const PROFILES = { noWrite: "save-v2-nowrite", v2: "save-v2" } as const;

async function openPanel(version: keyof typeof PROFILES, width = 440) {
  await world.adminPage.evaluate(id => (globalThis as any).chrome.storage.local.set({ lastProfileId: id }), PROFILES[version]);
  panel = await world.context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(panel.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
}
async function newSessionAndSend(text: string, reply: string) {
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  await panel.getByRole("button", { name: "새 세션", exact: true }).click();
  await panel.getByRole("textbox", { name: "메시지", exact: true }).fill(text);
  await panel.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(panel.getByText(reply, { exact: false }).last()).toBeVisible();
}
const section = () => panel.locator("details.save-section");
async function openSave() {
  await panel.getByRole("button", { name: "작업 도구", exact: true }).click();
  if (!await section().evaluate(element => (element as HTMLDetailsElement).open)) await panel.getByText("커맨드·스킬로 저장", { exact: true }).click();
  await expect(section().getByLabel("이름", { exact: true })).toBeVisible();
}
async function fill(kind: "커맨드" | "스킬", name: string, description: string, content?: string) {
  await section().getByRole("radio", { name: kind, exact: true }).check();
  await section().getByLabel("이름", { exact: true }).fill(name);
  await section().getByLabel("설명", { exact: true }).fill(description);
  if (content !== undefined) await section().getByLabel("내용", { exact: true }).fill(content);
}
const preview = () => section().getByRole("region", { name: "저장 미리 보기" });
const writes = () => v2.state.requests.filter(request => request.path === "/api/experimental/fs/write");
async function shown(target: Locator) { return (await target.locator("pre").textContent()) ?? ""; }
/** Horizontal fit at a width: the page, and every visible element in `selector`. */
async function fit(width: number, selector: string) {
  await panel.setViewportSize({ width, height: 820 });
  return panel.evaluate(selector => {
    const limit = document.documentElement.clientWidth, bad: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (!element.getClientRects().length || element.closest("[hidden]")) continue;
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      const name = `${element.tagName.toLowerCase()}.${element.className}(${element.textContent?.trim().slice(0, 24)})`;
      if (rect.right > limit + 0.5 || rect.left < -0.5) bad.push(`outside ${name}`);
      if (style.textOverflow !== "ellipsis" && !["auto", "scroll"].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 1) bad.push(`clipped ${name}`);
    }
    return { overflow: document.documentElement.scrollWidth - limit, bad };
  }, selector);
}

test.beforeAll(async () => {
  v2NoWrite = await startOpenCodeV2Fixture({ omitPaths: ["/api/experimental/fs/write"] });
  v2 = await startOpenCodeV2Fixture();
  world = await startWorld();
  await world.admin("profile.save", { profile: { id: PROFILES.noWrite, name: "합성 v2 복사 전용", kind: "external", baseUrl: v2NoWrite.origin, username: v2NoWrite.username, password: v2NoWrite.password, directory: v2NoWrite.directory }, makeDefault: false });
  await world.admin("profile.save", { profile: { id: PROFILES.v2, name: "합성 v2 저장", kind: "external", baseUrl: v2.origin, username: v2.username, password: v2.password, directory: v2.directory }, makeDefault: true });
});
test.afterEach(async ({}, info) => {
  if (panel && !panel.isClosed()) {
    const image = info.outputPath("panel-save.png");
    await panel.screenshot({ path: image, fullPage: true });
    await info.attach("panel-save", { path: image, contentType: "image/png" });
    await panel.close();
  }
});
test.afterAll(async () => { await world?.stop(); await v2NoWrite?.close(); await v2?.close(); });

test("S01 v2 previews the exact file, writes it only when confirmed, and the new command and skill show up in the lists", async ({}, info) => {
  await openPanel("v2");
  await newSessionAndSend("이번 주 변경을 정리해줘", "합성 v2 응답입니다.");
  await openSave();
  await expect(section().getByLabel("내용", { exact: true })).toHaveValue("이번 주 변경을 정리해줘");
  await fill("커맨드", "weekly-report", "주간 보고 정리");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  const command = "---\ndescription: \"주간 보고 정리\"\n---\n이번 주 변경을 정리해줘\n";
  await expect(preview()).toContainText("저장할 파일: .opencode/command/weekly-report.md");
  await expect(preview()).toContainText(`전체 경로: ${v2.directory}/.opencode/command/weekly-report.md`);
  expect(await shown(preview())).toBe(command);
  for (const width of [320, 440]) {
    const check = await fit(width, ".save-section, .save-section :is(summary, p, label, input, textarea, pre, code, button, div)");
    expect(check.overflow, `${width}px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${width}px save section`).toEqual([]);
    await preview().evaluate(element => element.scrollIntoView({ block: "end" }));
    const shot = info.outputPath(`save-preview-${width}.png`);
    await panel.screenshot({ path: shot });
    await info.attach(`save-preview-${width}`, { path: shot, contentType: "image/png" });
  }
  await panel.setViewportSize({ width: 440, height: 900 });
  expect(writes()).toHaveLength(0);
  await preview().getByRole("button", { name: "취소", exact: true }).click();
  await expect(preview()).toHaveCount(0);
  expect(writes()).toHaveLength(0);

  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await preview().getByRole("button", { name: "이 내용으로 저장", exact: true }).click();
  await expect(section().getByRole("status")).toContainText(`저장했습니다: ${v2.directory}/.opencode/command/weekly-report.md`);
  await expect(section().getByRole("status")).toContainText("목록에 나타났습니다.");
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({ method: "POST", contentType: "application/octet-stream", body: command, query: { path: ".opencode/command/weekly-report.md", "location[directory]": v2.directory } });
  await expect(panel.locator(".command-list button", { hasText: /^\/weekly-report$/ })).toHaveCount(1);

  // The same name again is refused; so is a file that is there but not listed.
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(section().getByRole("alert")).toHaveText("같은 이름의 커맨드나 스킬이 이미 있습니다: weekly-report");
  v2.state.files.set(`${v2.directory}/.opencode/commands/stale-note.md`, "---\ndescription: \"남은 파일\"\n---\n합성\n");
  await fill("커맨드", "stale-note", "");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(section().getByRole("alert")).toHaveText("이미 있는 파일입니다: .opencode/commands/stale-note.md");

  // A skill needs its description; it is written under .opencode/skill/<name>/SKILL.md.
  await fill("스킬", "page-check", "", "페이지 제목과 링크를 점검한다.");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(section().getByRole("alert")).toHaveText("스킬은 설명이 필요합니다. 언제 쓰는 스킬인지 한 줄로 적으세요.");
  await section().getByLabel("설명", { exact: true }).fill("페이지 점검: \"제목\"과 링크");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  const skill = "---\nname: \"page-check\"\ndescription: \"페이지 점검: \\\"제목\\\"과 링크\"\n---\n페이지 제목과 링크를 점검한다.\n";
  expect(await shown(preview())).toBe(skill);
  await preview().getByRole("button", { name: "이 내용으로 저장", exact: true }).click();
  await expect(section().getByRole("status")).toContainText("목록에 나타났습니다.");
  expect(writes().at(-1)).toMatchObject({ body: skill, query: { path: ".opencode/skill/page-check/SKILL.md" } });
  await expect(panel.locator(".command-list")).toContainText("페이지 점검: \"제목\"과 링크");

  // A 64-character name has no break point: its preview, saved status and refusal still fit 320px. (The name field
  // scrolls its own text, like any one-line input, so it is left out.)
  const long = "abcdefghij".repeat(6) + "abcd";
  const fits = async (state: string) => {
    const check = await fit(320, ".save-section, .save-section :is(summary, p, label, textarea, pre, code, button, div)");
    expect(check.overflow, `${state}: 320px page overflow`).toBeLessThanOrEqual(0);
    expect(check.bad, `${state}: 320px save section`).toEqual([]);
  };
  await fill("커맨드", long, "긴 이름 점검", "합성 긴 이름 지시");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(preview()).toContainText(`저장할 파일: .opencode/command/${long}.md`);
  await fits("preview");
  await preview().getByRole("button", { name: "이 내용으로 저장", exact: true }).click();
  await expect(section().getByRole("status")).toContainText(`${long}.md. 목록에 나타났습니다.`);
  await fits("saved");
  await section().getByRole("status").evaluate(element => element.scrollIntoView({ block: "end" }));
  const shot = info.outputPath("save-long-320.png");
  await panel.screenshot({ path: shot });
  await info.attach("save-long-320", { path: shot, contentType: "image/png" });
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(section().getByRole("alert")).toHaveText(`같은 이름의 커맨드나 스킬이 이미 있습니다: ${long}`);
  await fits("refused");
  expect(v2.state.requests.some(request => /dispose/.test(request.path))).toBe(false);
});

test("S02 v2 drops the preview when the project changes, and writes the confirmed bytes into the new project's folder", async () => {
  await openPanel("v2");
  await openSave();
  await fill("커맨드", "other-note", "다른 폴더 메모", "다른 프로젝트에서 쓰는 지시");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(preview()).toContainText(`${v2.directory}/.opencode/command/other-note.md`);
  // Switch the panel's project (environment drawer) while the preview is shown.
  await panel.getByRole("button", { name: "실행 설정", exact: true }).click();
  await panel.getByText("프로젝트 전환", { exact: true }).click();
  await panel.getByRole("button", { name: "other-v2 프로젝트로 전환", exact: true }).click();
  await expect(panel.getByRole("button", { name: "실행 설정", exact: true })).toHaveAttribute("title", /\/synthetic\/other-v2$/);
  await panel.keyboard.press("Escape");
  await openSave();
  // The form is kept; only the preview, which named a file in the old folder, is gone.
  await expect(preview()).toHaveCount(0);
  await expect(section().getByLabel("이름", { exact: true })).toHaveValue("other-note");
  expect(writes().filter(request => request.query.path === ".opencode/command/other-note.md")).toHaveLength(0);
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(preview()).toContainText("전체 경로: /synthetic/other-v2/.opencode/command/other-note.md");
  const bytes = await shown(preview());
  await preview().getByRole("button", { name: "이 내용으로 저장", exact: true }).click();
  await expect(section().getByRole("status")).toContainText("저장했습니다: /synthetic/other-v2/.opencode/command/other-note.md");
  const written = writes().filter(request => request.query.path === ".opencode/command/other-note.md");
  expect(written).toHaveLength(1);
  expect(written[0]).toMatchObject({ body: bytes, contentType: "application/octet-stream", query: { "location[directory]": "/synthetic/other-v2" } });
  expect(v2.state.files.get("/synthetic/other-v2/.opencode/command/other-note.md")).toBe(bytes);
});

test("S03 a v2 server without fs/write falls back to copy-only preview with path and content", async ({}, info) => {
  await openPanel("noWrite");
  // The copy goes to a recorder, not the machine's clipboard; the button must hand over exactly the previewed file.
  await panel.evaluate(() => {
    const copied: string[] = (window as unknown as { copied: string[] }).copied = [];
    navigator.clipboard.writeText = async (text: string) => { copied.push(text); };
  });
  await openSave();
  await fill("커맨드", "weekly-report", "주간 보고 정리", "이번 주 변경을 정리해줘");
  await section().getByRole("button", { name: "미리 보기", exact: true }).click();
  await expect(preview()).toContainText(`전체 경로: ${v2NoWrite.directory}/.opencode/command/weekly-report.md`);
  await expect(preview()).toContainText("이 OpenCode 서버에서 파일 쓰기 API를 확인하지 못해 패널이 저장하지 않습니다.");
  await expect(preview().getByRole("button", { name: "이 내용으로 저장", exact: true })).toHaveCount(0);
  await preview().getByRole("button", { name: "내용 복사", exact: true }).click();
  await expect(preview().getByRole("button", { name: "복사됨", exact: true })).toBeVisible();
  await preview().getByRole("button", { name: "경로 복사", exact: true }).click();
  expect(await panel.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual(["---\ndescription: \"주간 보고 정리\"\n---\n이번 주 변경을 정리해줘\n", `${v2NoWrite.directory}/.opencode/command/weekly-report.md`]);
  const check = await fit(320, ".save-section, .save-section :is(summary, p, label, input, textarea, pre, code, button, div)");
  expect(check.overflow, "320px page overflow").toBeLessThanOrEqual(0);
  expect(check.bad, "320px save section").toEqual([]);
  await preview().evaluate(element => element.scrollIntoView({ block: "end" }));
  const shot = info.outputPath("save-nowrite-320.png");
  await panel.screenshot({ path: shot });
  await info.attach("save-nowrite-320", { path: shot, contentType: "image/png" });
  expect(v2NoWrite.state.requests.filter(request => /dispose|write/.test(request.path))).toEqual([]);
});

test("S04 completion checks invalidate a preview on edit and are included in the confirmed file", async()=>{
  await openPanel("v2",320);
  await openSave();
  await fill("스킬","verified-check","완료 확인","항목을 선택하고 확인한다.");
  await section().getByLabel("예상 결과",{exact:true}).fill("상품 상태가 완료로 변경");
  await section().getByLabel("검증 조건",{exact:true}).selectOption("option");
  await section().getByLabel("대상 필드 이름").fill("상품 상태");
  await section().getByLabel("확인할 값").fill("판매 중");
  await section().getByRole("button",{name:"미리 보기",exact:true}).click();
  await expect(preview()).toContainText('{"option":"판매 중"}');
  await section().getByLabel("확인할 값").fill("완료");
  await expect(preview()).toHaveCount(0);
  await section().getByRole("button",{name:"미리 보기",exact:true}).click();
  await expect(preview()).toContainText('{"option":"완료"}');
  const text = await shown(preview());
  expect(await fit(320,".save-check, .save-check :is(input, select, label, p)")).toEqual({overflow:0,bad:[]});
  const before = writes().length;
  await preview().getByRole("button",{name:"이 내용으로 저장"}).click();
  await expect.poll(()=>writes().length).toBe(before+1);
  expect(writes().at(-1)?.body).toBe(text);
});
