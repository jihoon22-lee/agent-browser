import { act, type ComponentProps } from "react";
import { DomainContextBar } from "../src/sidepanel/DomainContextBar";
import { button, calls, changed, click, host, methods, params, render, serve, setField, text } from "./automation-fixture";

const context = vi.fn(), notice = vi.fn(), repair = vi.fn(), dismiss = vi.fn(), draft = vi.fn(), automation = vi.fn();
const bar = (props: Partial<ComponentProps<typeof DomainContextBar>> = {}) => <DomainContextBar connected activeTabId={17} activeUrl="https://demo.test/"
  onSiteContextChange={context} onNotice={notice} onSelfHealPrompt={repair} onDismissSuggestion={dismiss} onDraft={draft} onOpenAutomation={automation} {...props} />;
const routine = { id: "check", name: "정기 조회", steps: [{ tool: "snapshot" }], variables: [] };
const secure = { ...routine, id: "input", name: "파일 입력", variables: [
  { name: "field", label: "항목", defaultValue: "", required: true, sensitive: false }, { name: "pw", label: "비밀번호", defaultValue: "", required: true, sensitive: true },
  { name: "memo", label: "메모", defaultValue: "", required: false, sensitive: false },
] };
const suggestion = { origin: "https://demo.test", urlPattern: "https://demo.test/*", title: "기억", notes: "helper" };
const failed = { status: "needs_self_heal", summary: '2단계에서 실패했습니다. No enabled element is named "이번 주" was found and nothing ran. Use a ref from browser_snapshot.', tabId: 53, selfHeal: { prompt: "진단 요청", snapshot: { title: "fixture" } } };

beforeEach(() => { for (const mock of [context, notice, repair, dismiss, draft, automation]) mock.mockClear(); });

it("is not there until something matches, and saves a note only when the user says so", async () => {
  await render(bar());
  expect(host.innerHTML).toBe("");
  await render(bar({ pendingSuggestion: suggestion }));
  expect(methods()).not.toContain("sitenote.save");
  await click("승인 후 저장");
  expect(params("sitenote.save")!.note).toMatchObject({ approvedByUser: true, ...suggestion });
  expect(dismiss).toHaveBeenCalledOnce();
  await click("무시");
  expect(dismiss).toHaveBeenCalledTimes(2);
  serve({ "sitenote.save": () => { throw Error("site note title is required"); } });
  await click("승인 후 저장");
  await vi.waitFor(() => expect(notice).toHaveBeenLastCalledWith("이름을 입력하세요."));
});

it("does not replace the new tab's notes with a late answer about the previous one", async () => {
  let finish!: (value: unknown) => void;
  const old = new Promise(resolve => { finish = resolve; });
  serve({ "sitenote.match": ({ url }: any) => url === "https://old.test/" ? old : { notes: [{ id: "n", title: "새 탭", notes: "" }], context: "new" } });
  await render(bar({ activeTabId: 1, activeUrl: "https://old.test/" }));
  await render(bar({ activeTabId: 2, activeUrl: "https://new.test/" }));
  expect(context).toHaveBeenLastCalledWith("new");
  await act(async () => finish({ notes: [], context: "old" }));
  expect(context).toHaveBeenLastCalledWith("new");
  expect(text()).toContain("사이트 메모 1");
  calls.length = 0;
  await changed("batch.changed");
  expect(methods()).toEqual([]);
  await changed("playbook.saved");
  expect(methods()).toContain("playbook.match");
  await render(bar({ activeTabId: 3, activeUrl: "chrome://settings" }));
  expect(context).toHaveBeenLastCalledWith("");
  expect(host.innerHTML).toBe("");
});

it("runs a playbook on the page in front, asking for what is missing first", async () => {
  serve({ "playbook.match": { playbooks: [routine, secure] }, "sitenote.match": { notes: [{ id: "u", ...suggestion }], context: "fixture" }, "playbook.run": { status: "ok", summary: "마쳤습니다." } });
  await render(bar());
  await click("사이트 메모 1");
  expect(host.querySelector(".domain-notes-popover")!.textContent).toContain("helper");
  await click("파일 입력");
  await click("취소");
  await click("파일 입력");
  await click("실행");
  expect(notice).toHaveBeenLastCalledWith("‘항목’ 값을 입력하세요.");
  expect(methods()).not.toContain("playbook.run");
  expect(host.querySelector('[role="dialog"]')!.textContent).not.toContain("메모");
  await setField("항목", "fixture");
  await click("실행");
  expect(params("playbook.run")).toEqual({ playbookId: "input", tabId: 17, unattended: false, variables: { field: "fixture" } });
  expect(notice).toHaveBeenLastCalledWith("마쳤습니다.");
});

it("tells what came of a run even when the run has left the page it started on", async () => {
  let finish!: (value: unknown) => void;
  serve({ "playbook.match": { playbooks: [routine] }, "playbook.run": () => new Promise(resolve => { finish = resolve; }) });
  await render(bar());
  await click("정기 조회");
  expect(button("실행 중…")!.disabled).toBe(true);
  await render(bar({ activeUrl: "https://demo.test/next" }));
  await act(async () => finish(failed));
  await vi.waitFor(() => expect(notice).toHaveBeenLastCalledWith("2단계에서 실패했습니다. ‘이번 주’ 항목을 찾지 못했습니다."));
  expect(repair).not.toHaveBeenCalled();
  await click("대화에서 고치기");
  expect(repair).toHaveBeenCalledWith("진단 요청\n작업 탭 ID: 53");
  expect(button("대화에서 고치기")).toBeUndefined();
});

it("leads a run that waits to where it can go on, and an unreadable failure to words", async () => {
  serve({ "playbook.match": { playbooks: [routine, { ...routine, id: "prose", name: "글로 된 것", steps: [], markdown: "표를 정리합니다" }] },
    "playbook.run": { status: "paused_handoff", summary: "직접 로그인한 뒤 계속하세요.", handoff: { id: "h", reason: "login_redirect", title: "'정기 조회' — 로그인 화면 감지", detail: "직접 로그인하세요.", createdAt: 1 } } });
  await render(bar());
  await click("정기 조회");
  expect(text()).toContain("‘정기 조회’ · 로그인 화면에서 멈췄습니다.");
  expect(notice).not.toHaveBeenCalled();
  await click("자동화에서 이어가기");
  // The card that goes on is on the playbook's own page, whatever the automation tab showed last.
  expect(automation).toHaveBeenCalledExactlyOnceWith("check");
  expect(button("자동화에서 이어가기")).toBeUndefined();
  // Without steps there is nothing to replay; the agent does the work.
  await click("글로 된 것");
  expect(draft).toHaveBeenCalledWith(expect.stringContaining("표를 정리합니다"));
  serve({ "playbook.match": { playbooks: [routine] }, "playbook.run": () => { throw Error("Playbook not found: check"); } });
  await click("정기 조회");
  expect(notice).toHaveBeenLastCalledWith("플레이북을 찾지 못했습니다. 삭제됐는지 확인하세요.");
});
