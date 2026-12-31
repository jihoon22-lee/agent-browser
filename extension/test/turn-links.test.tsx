import type { Message, Page } from "../src/sidepanel/automation/hub";
import type { Playbook } from "../src/sidepanel/automation-types";
import { TurnLinks } from "../src/sidepanel/TurnLinks";
import { button, changed, click, host, methods, params, render, serve, text } from "./automation-fixture";
import { answer, call, page, read } from "./turn-fixture";

const go = vi.fn<(page: Page, message?: Message) => void>();
const links = (request: string, turn: ReturnType<typeof answer>[], { key, ...props }: { key?: string; acts?: boolean; profileId?: string } = {}) => <TurnLinks key={key} request={request} turn={turn} messages={turn} acts onAutomation={go} {...props} />;
const names = () => [...host.querySelectorAll("button")].map(el => el.textContent);
beforeEach(() => go.mockClear());

const LIST = "https://demo.test/list?dept=1";
const found = answer(read("https://demo.test/", "포털"), call("click", { find: "문서함" }, { data: { resolved: { name: "문서함", role: "link" }, snapshot: page(LIST, "문서함") } }));

describe("under a finished answer", () => {
  it("one can keep the work, repeat it every morning, or watch the page", async () => {
    await render(links("문서를 정리해 주세요", [found], { profileId: "work" }));
    expect(names()).toEqual(["플레이북으로 저장", "매일 아침 실행", "바뀌면 알림"]);
    await click("플레이북으로 저장");
    expect(go).toHaveBeenLastCalledWith({ name: "draft", draft: expect.objectContaining({ id: "", name: "문서를 정리해 주세요", startUrl: "https://demo.test/" }) }, undefined);
    await click("매일 아침 실행");
    expect(go).toHaveBeenLastCalledWith({ name: "schedule", preset: expect.objectContaining({ name: "문서를 정리해 주세요", prompt: "문서를 정리해 주세요\n\n시작할 페이지: https://demo.test/", profileId: "work" }) });
    await click("바뀌면 알림");
    expect(go).toHaveBeenLastCalledWith({ name: "watch", preset: { url: LIST, name: "문서함" } });
    expect(methods()).toEqual([]);
  });

  it("an answer that only read has nothing to keep as steps", async () => {
    await render(links("요약해 주세요", [answer(read(LIST, "문서함"))], { acts: false }));
    expect(names()).toEqual(["매일 아침 실행", "바뀌면 알림"]);
  });

  it("what could not be put into the playbook is told with it", async () => {
    await render(links("올려 주세요", [answer(call("click", { ref: "s4f0e4" }), call("upload", { ref: "s4f0e5", file: "a.pdf" }), call("click", { find: "확인" }), call("click", { ref: "s4f0e6" }))]));
    await click("플레이북으로 저장");
    expect(go.mock.lastCall![1]).toEqual({ text: "1·3단계의 항목 이름을 알 수 없어 비워 두었습니다. 이름을 적은 뒤 저장하세요.", detail: "플레이북이 다시 할 수 없는 동작은 넣지 않았습니다: 파일 올리기." });
  });
});

const saved = { id: "docs", name: "문서 찾기", description: "", startUrl: "https://demo.test/", urlPatterns: [], variables: [], markdown: "", allowUnattendedWrite: false, createdAt: 1, updatedAt: 2, steps: [
  { id: "a", tool: "click", find: "문서함", role: "link", highRisk: false }, { id: "b", tool: "click", find: "조회", role: "button", highRisk: false }, { id: "c", tool: "extract", kind: "table", highRisk: false },
] } satisfies Playbook;
const REPAIR = "‘문서 찾기’ 플레이북(docs)의 2단계가 실행 중에 멈췄습니다.\n단계: click \"조회\"";
const pressed = (name: string) => call("click", { find: name }, { data: { resolved: { name, role: "button" } } });

describe("under an answer that went on with a stopped run", () => {
  it("one renamed button is put right at once, and can be put back", async () => {
    serve({ "playbook.get": { playbook: saved }, "playbook.applyPatch": { playbook: saved, revisionId: "r1" }, "playbook.rollback": { playbook: saved } });
    await render(links(REPAIR, [answer(pressed("검색"))]));
    expect(params("playbook.get")).toEqual({ id: "docs" });
    expect(text()).toContain("‘문서 찾기’ 2단계를 이렇게 고칠까요?");
    expect([...host.querySelectorAll("dd")].map(el => el.textContent)).toEqual(["‘조회’ 누르기", "‘검색’ 누르기"]);
    expect(names()).toEqual(["이대로 고치기"]);

    await click("이대로 고치기");
    expect(params("playbook.applyPatch")).toEqual({ playbookId: "docs", stepIndex: 1, step: { id: "b", tool: "click", find: "검색", role: "button", highRisk: false } });
    await changed("playbook.saved");
    expect(text()).toBe("‘문서 찾기’ 2단계를 고쳤습니다.되돌리기");

    await click("되돌리기");
    expect(params("playbook.rollback")).toEqual({ playbookId: "docs", revisionId: "r1" });
    expect(names()).toEqual(["이대로 고치기"]);
  });

  it("a step that is no longer there may be skipped from now on", async () => {
    serve({ "playbook.get": { playbook: saved } });
    await render(links(REPAIR, [answer(call("extract", { kind: "table" }))]));
    expect([...host.querySelectorAll("dd")].map(el => el.textContent)).toEqual(["‘조회’ 누르기", "‘조회’ 누르기 · 없으면 건너뛰기"]);
  });

  it("more than that is shown as the whole playbook before it is saved", async () => {
    serve({ "playbook.get": { playbook: saved } });
    await render(links(REPAIR, [answer(pressed("공지 닫기"), pressed("조회"))]));
    expect(names()).toEqual(["‘문서 찾기’에 반영"]);
    await click("‘문서 찾기’에 반영");
    const [shown, message] = go.mock.lastCall!;
    expect(shown).toMatchObject({ name: "draft", draft: { id: "docs", steps: [{ id: "a" }, { find: "공지 닫기" }, { id: "b" }, { id: "c" }] } });
    expect(message).toEqual({ text: "답변에서 한 일을 단계에 반영했습니다.", detail: "확인하고 저장하세요. 저장하기 전에는 바뀌지 않습니다." });
  });

  it("a step whose target has no name is never saved as it is", async () => {
    serve({ "playbook.get": { playbook: saved } });
    await render(links(REPAIR, [answer(call("click", { ref: "s4f0e4" }))]));
    expect(names()).toEqual(["‘문서 찾기’에 반영"]);
    await click("‘문서 찾기’에 반영");
    expect(go.mock.lastCall![1]!.detail).toContain("2단계의 항목 이름을 알 수 없어 비워 두었습니다.");
  });

  it("a step that may be skipped already is not offered as skippable again", async () => {
    serve({ "playbook.get": { playbook: { ...saved, steps: [saved.steps[0], { ...saved.steps[1], optional: true }, saved.steps[2]] } } });
    await render(links(REPAIR, [answer(call("extract", { kind: "table" }))]));
    expect(host.innerHTML).toBe("");
  });

  it("nothing is offered when there is nothing to change, or no playbook any more", async () => {
    serve({ "playbook.get": { playbook: saved } });
    await render(links(REPAIR, [answer(pressed("조회"))]));
    expect(host.innerHTML).toBe("");
    // The playbook was changed meanwhile: what was offered is not true any more.
    await render(links(REPAIR, [answer(pressed("검색"))], { key: "again" }));
    expect(button("이대로 고치기")).toBeDefined();
    serve({ "playbook.get": { playbook: { ...saved, steps: [saved.steps[0], { ...saved.steps[1], find: "검색" }, saved.steps[2]] } } });
    await changed("playbook.saved");
    expect(host.innerHTML).toBe("");
    serve({ "playbook.get": () => { throw Error("Playbook not found"); } });
    await render(links(REPAIR, [answer(pressed("검색"))], { key: "gone" }));
    expect(host.innerHTML).toBe("");
  });

  it("a refused change is explained", async () => {
    serve({ "playbook.get": { playbook: saved }, "playbook.applyPatch": () => { throw Error("Playbook not found"); } });
    await render(links(REPAIR, [answer(pressed("검색"))]));
    await click("이대로 고치기");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("플레이북을 찾지 못했습니다.");
    expect(button("이대로 고치기")!.disabled).toBe(false);
  });
});
