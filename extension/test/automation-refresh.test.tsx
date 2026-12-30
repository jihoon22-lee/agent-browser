import { AuditReplayView } from "../src/canvas/AuditReplayView";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AutomationHub } from "../src/sidepanel/AutomationHub";
import { DomainContextBar } from "../src/sidepanel/DomainContextBar";

let root: Root;
let host: HTMLDivElement;
type Request = { method?: string; kind: string; params?: Record<string, unknown> };
const calls: Request[] = [];
const listeners = new Set<(ev: unknown) => void>();
const reply = vi.fn(async (_message: Request): Promise<unknown> => ({}));
const badge = vi.fn();
const hub = (visible: boolean) => <AutomationHub connected visible={visible} onInboxBadgeChange={badge} onDraftToChat={vi.fn()} onSendPromptToChat={vi.fn()} />;
const methods = () => calls.filter(x => x.kind === "bridge").map(x => x.method);
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); }); };
async function tab(label: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b => b.textContent?.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls.length = 0;
  badge.mockClear();
  reply.mockReset();
  reply.mockImplementation(async () => ({}));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("chrome", { runtime: {
    sendMessage: async (msg: Request) => {
      calls.push(msg);
      return { ok: true, result: await reply(msg) };
    },
    onMessage: { addListener: (fn: (e: unknown) => void) => listeners.add(fn), removeListener: (fn: (e: unknown) => void) => listeners.delete(fn) },
  } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  listeners.clear();
});

it("loads just the unread count when hidden and the requested lists on entry", async () => {
  reply.mockImplementation(async msg => msg.method === "inbox.list" ? { unread: 2, pending: 1 } : {});
  await act(async () => root.render(hub(false)));
  expect(methods()).toEqual(["inbox.list"]);
  expect(calls.find(c => c.method === "inbox.list")!.params).toEqual({ summary: true });
  expect(badge).toHaveBeenLastCalledWith(3);
  calls.length = 0;
  await act(async () => root.render(hub(true)));
  expect(methods()).toEqual(["playbook.list"]);
  calls.length = 0;
  await tab("배치");
  expect(methods()).toEqual(["batch.list"]);
  expect(calls.find(c => c.method === "batch.list")!.params).toEqual({ summary: true });
  calls.length = 0;
  await tab("인박스");
  expect(methods().sort()).toEqual(["audit.list", "handoff.list", "inbox.list"]);
  expect(calls.find(c => c.method === "audit.list")!.params).toEqual({ summary: true });
  calls.length = 0;
  await act(async () => root.render(hub(false)));
  expect(methods()).toEqual([]);
  await act(async () => {
    for (let i = 0; i < 20; i++) for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: { kind: "schedule.ran" } });
  });
  await flush();
  expect(methods()).toEqual(["inbox.list"]);
});

it("does not replace the new tab's approved notes with a late response from the previous tab", async () => {
  let finish!: (value: unknown) => void;
  const old = new Promise(resolve => { finish = resolve; });
  const context = vi.fn();
  reply.mockImplementation(async msg => {
    if (msg.method !== "sitenote.match") return {};
    return msg.params?.url === "https://old.test/" ? old : { notes: [{ id: "n", title: "새 탭" }], context: "new" };
  });
  const view = (id: number, site: string) => <DomainContextBar connected activeTabId={id} activeUrl={site} onSiteContextChange={context} />;
  await act(async () => root.render(view(1,"https://old.test/")));
  await act(async () => root.render(view(2,"https://new.test/")));
  expect(context).toHaveBeenLastCalledWith("new");
  await act(async () => finish({ notes: [], context: "old" }));
  expect(context).toHaveBeenLastCalledWith("new");
  expect(host.textContent).toContain("사이트 메모 1");
  calls.length = 0;
  await act(async () => {
    for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: {kind: "batch.changed"} });
  });
  expect(methods()).toEqual([]);
  await act(async () => root.render(view(3,"chrome://settings")));
  expect(context).toHaveBeenLastCalledWith("");
  expect(host.innerHTML).toBe("");
});

it("offers manual review when the worker stopped during a batch approval", async () => {
  const h = { id: "pending", batchId: "job", playbookId: "play", resumeStep: 3, resuming: true, title: "확인", resolved: false };
  reply.mockImplementation(async msg => {
    if (msg.method === "handoff.list") return { handoffs: [h] };
    if (msg.method === "handoff.resolve") {
      h.resolved = true;
      return { handoff: h };
    }
    return {};
  });
  await act(async () => root.render(hub(true)));
  await tab("인박스");
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "실행 없이 인계 종료");
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(calls.find(req => req.method === "handoff.resolve")?.params).toEqual({ id: "pending", review: true });
  expect(methods()).not.toContain("handoff.resume");
  expect(host.textContent).toContain("배치에서");
  expect(badge).toHaveBeenLastCalledWith(0);
});

const button = (title: string, index = 0) => [...host.querySelectorAll<HTMLButtonElement>("button")].filter(b =>
  b.textContent?.trim() === title || b.getAttribute("aria-label") === title)[index];
async function click(title: string, index = 0) {
  const b = button(title, index);
  expect(b, title).toBeDefined();
  await act(async () => b!.click());
}
async function setField(label: string, value: string) {
  const box = [...host.querySelectorAll("label")].find(l => l.textContent?.trim().startsWith(label));
  const el = box?.querySelector("input, textarea, select") ?? host.querySelector('[aria-label="' + label + '"]');
  expect(el, label).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const params = (method: string) => calls.filter(c => c.method === method).at(-1)?.params;
const routine = { id: "check", name: "정기 조회", steps: [{ tool: "snapshot" }], variables: [] };
const secure = { ...routine, id: "input", name: "파일 입력", variables: [{ name: "field", label: "항목", required: true, sensitive: true }] };
const recovery = { status: "needs_self_heal", summary: "확인이 필요합니다", tabId: 53, selfHeal: { prompt: "진단 요청", snapshot: { title: "fixture" } } };
const opened = vi.fn(async () => ({}));
const chat = vi.fn();
const renderHub = async () => {
  opened.mockClear(); chat.mockClear();
  Object.assign(chrome.runtime, { getURL: (url: string) => "chrome-extension://fixture/" + url });
  Object.assign(chrome, { tabs: { create: opened, update: vi.fn(async () => ({})) } });
  await act(async () => root.render(<AutomationHub connected visible onDraftToChat={chat} onSendPromptToChat={chat} onInboxBadgeChange={badge} />));
};

it("runs stored playbooks with explicit values, exports a skill and asks before moving recovery to chat", async () => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const url = URL;
  vi.stubGlobal("URL", class extends url {
    static override createObjectURL = vi.fn(() => "blob:fixture");
    static override revokeObjectURL = vi.fn();
  });
  reply.mockImplementation(async msg => {
    switch (msg.method) {
      case "playbook.list": return { playbooks: [routine, secure] };
      case "playbook.run": return recovery;
      case "playbook.exportSkill": return { markdown: "test", filename: "SKILL.md" };
      case "playbook.importSkill": return { playbook: routine };
      default: return {};
    }
  });
  try {
    await renderHub();
    await click("새로 고침");
    await click("고속 실행", 1);
    expect(host.querySelector("input[type=password]")).toBeTruthy();
    await click("취소");
    await click("고속 실행", 1);
    await setField("항목", "fixture");
    await click("실행");
    expect(params("playbook.run")).toMatchObject({ playbookId: secure.id, unattended: false, variables: { field: "fixture" } });
    expect(chat).not.toHaveBeenCalled();
    await click("AI 자가복구 시작");
    expect(chat).toHaveBeenCalledWith(expect.stringMatching(/진단 요청.*53.*fixture/s));
    await click("고속 실행");
    await click("닫기");
    await click("SKILL.md");
    expect(download).toHaveBeenCalledOnce();
    const area = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "skill");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("플레이북으로 가져오기");
    expect(params("playbook.importSkill")).toEqual({ markdown: "skill" });
    await click("삭제");
    expect(params("playbook.delete")).toMatchObject({ id: routine.id });
    reply.mockRejectedValueOnce(new Error("연결 중단"));
    await click("고속 실행");
    expect(host.textContent).toContain("연결 중단");
  } finally { download.mockRestore(); }
});

it("edits, reorders and checks recorded steps before persisting a reviewed playbook", async () => {
  const recorded = [
    { kind: "fill", name: "부서", value: "관리", url: "https://demo.test" },
    { kind: "click", name: "제출", url: "https://demo.test" },
    { kind: "fill", name: "비고", value: "미사용", url: "https://demo.test" },
  ];
  reply.mockImplementation(async msg => {
    if (msg.kind === "recorder-stop") return { events: recorded, overflow: true };
    if (msg.method === "playbook.save") return { playbook: msg.params!.playbook };
    return {};
  });
  await renderHub();
  await click("시연 녹화 시작");
  await act(async () => {
    for (const fn of listeners) fn({ kind: "recorder-updated", state: { active: true, count: 3, overflow: true } });
  });
  await click("녹화 중지 (3단계)");
  expect(host.textContent).toContain("처음 200단계");
  await click("아래로 이동", 0);
  expect(host.querySelector(".recorder-step-item")?.textContent).toContain("제출");
  await click("위로 이동", 1);
  await click("단계 삭제", 2);
  expect(host.textContent).not.toContain("미사용");
  await setField("플레이북 이름", "");
  await click("플레이북 저장");
  expect(host.textContent).toContain("이름을 입력");
  await setField("플레이북 이름", "Demo");
  await setField("설명", "테스트");
  await setField("시작 URL", "https://demo.test/");
  await setField("자동 추천 URL", "https://demo.test/*");
  await setField("부서 기본값", "개발");
  await act(async () => host.querySelector<HTMLInputElement>(".recorder-review-modal input[type=checkbox]")!.click());
  reply.mockRejectedValueOnce(new Error("저장 거절"));
  await click("플레이북 저장");
  expect(host.textContent).toContain("저장 거절");
  await click("플레이북 저장");
  expect(params("playbook.save")?.playbook).toMatchObject({ name: "Demo", description: "테스트", allowUnattendedWrite: true,
    variables: [{ name: "부서", defaultValue: "개발" }], urlPatterns: ["https://demo.test/*"] });
  expect(host.querySelector(".recorder-review-modal")).toBeNull();
});

it("saves the three triggers with the selected profile, updates existing schedules and checks watch conditions", async () => {
  reply.mockImplementation(async msg => {
    if (msg.method === "schedule.list") return { choices: [routine], schedules: [
      { id: "s", name: "일정", enabled: true, nextDueAt: 100, lastStatus: "dispatched", lastSummary: "지시 접수" },
      { id: "off", name: "중지됨", enabled: false, lastStatus: "partial_failure" },
    ] };
    if (msg.method === "watch.list") return { watches: [{ id: "w", name: "관찰", intervalMinutes: 15, url: "https://demo.test", lastSummary: "changed" }] };
    if (msg.method === "profile.list") return { profiles: [{ id: "local", name: "로컬" }] };
    if (msg.kind === "watch-check-now") return { summary: "업데이트 확인" };
    return {};
  });
  await renderHub();
  calls.length = 0;
  await tab("예약·감시");
  expect(methods()).toHaveLength(3);
  expect(host.textContent).toContain("지시 전달됨");
  expect(host.textContent).toContain("후속 작업 실패");
  await setField("이름", "점검");
  await setField("간격", "15");
  await setField("실행 하네스", "local");
  await setField("실행 플레이북", routine.id);
  await setField("지시 프롬프트", "점검 결과 요약");
  await setField("놓친 일정", "run_once");
  await setField("세션 격리", "dedicated");
  await click("예약 저장");
  expect(params("schedule.save")?.schedule).toMatchObject({ playbookId: routine.id, name: "점검", profileId: "local", prompt: "점검 결과 요약",
    trigger: { type: "every", minutes: 15 }, missedPolicy: "run_once", sessionIsolation: "dedicated" });
  await setField("실행 방식", "cron");
  await setField("cron 식", "0 8 * * 2");
  await click("예약 저장");
  expect(params("schedule.save")?.schedule).toMatchObject({ trigger: { type: "cron", expr: "0 8 * * 2" } });
  await setField("실행 방식", "at");
  await setField("시각", "2032-05-01T12:00");
  await click("예약 저장");
  expect(params("schedule.save")?.schedule).toMatchObject({ trigger: { type: "at", atMs: Date.parse("2032-05-01T12:00") } });
  await click("지금 실행");
  await click("중지");
  expect(params("schedule.toggle")).toEqual({ id: "s", enabled: false });
  await click("재개");
  expect(params("schedule.toggle")).toEqual({ id: "off", enabled: true });
  await click("삭제");
  expect(params("schedule.delete")).toEqual({ id: "s" });
  await setField("감시 이름", "변화");
  await setField("대상 URL", "https://demo.test");
  await setField("주기", "8");
  await setField("감지 조건", "keyword_added");
  await setField("키워드", "완료");
  await click("페이지 감시 추가");
  expect(params("watch.save")?.watch).toMatchObject({ name: "변화", intervalMinutes: 8, condition: { kind: "keyword_added", keyword: "완료" } });
  await setField("감지 조건", "number_threshold");
  await setField("항목 라벨", "수량");
  await setField("임계치", "7");
  await click("페이지 감시 추가");
  expect(params("watch.save")?.watch).toMatchObject({ condition: { kind: "number_threshold", threshold: 7 } });
  await setField("감지 조건", "table_row_added");
  await click("페이지 감시 추가");
  expect(params("watch.save")?.watch).toMatchObject({ condition: { kind: "table_row_added" } });
  await click("지금 확인");
  expect(host.textContent).toContain("업데이트 확인");
  await click("삭제", 2);
  expect(params("watch.delete")).toEqual({ id: "w" });
});

it("opens only the chosen batch or audit and resumes a pending handoff once from the inbox", async () => {
  reply.mockImplementation(async msg => {
    switch (msg.method) {
      case "batch.list": return { batches: [{ id: "j", name: "배치", total: 5000, succeeded: 18, failed: 2, needsReview: 1 }] };
      case "audit.list": return { runs: [{ id: "a", title: "테스트 실행", source: "test", status: "ok", finishedAt: 2, stepCount: 27 }] };
      case "inbox.list": return { items: [{ id: "i", title: "알림", auditId: "a", summary: "체크", read: false, createdAt: 1 }] };
      case "handoff.list": return { handoffs: [{ id: "h", title: "인계", tabId: 17, playbookId: "p", resumeStep: 0 }, { id: "info", title: "확인" }] };
      case "handoff.resume": return recovery;
      default: return {};
    }
  });
  await renderHub();
  await tab("배치");
  expect(host.textContent).toContain("성공 18 / 실패 2 / 확인 필요 1 / 전체 5000행");
  await click("넓은 캔버스에서 새 배치 만들기");
  await click("캔버스 열기");
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=batch&batchId=j") });
  await click("삭제");
  expect(params("batch.delete")).toEqual({ id: "j" });
  await tab("인박스");
  expect(badge).toHaveBeenLastCalledWith(3);
  expect(host.textContent).toContain("27단계");
  await click("탭 보기");
  expect(chrome.tabs.update).toHaveBeenCalledWith(17, { active: true });
  await click("확인 완료 · 이어서 진행");
  expect(params("handoff.resume")).toEqual({ id: "h" });
  await click("AI 자가복구 시작");
  expect(chat).toHaveBeenCalledOnce();
  await click("확인 완료 · 이어서 진행", 1);
  expect(params("handoff.resolve")).toEqual({ id: "info" });
  await click("모두 읽음");
  await click("감사 보기");
  await click("전체 열기");
  await click("리플레이");
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=audit&auditId=a") });
  expect(opened).toHaveBeenCalledTimes(5);
});

it("keeps the recovery context when a resumed handoff needs repair, as a direct run does", async () => {
  reply.mockImplementation(async msg => {
    switch (msg.method) {
      case "playbook.list": return { playbooks: [routine] };
      case "playbook.run": case "handoff.resume": return recovery;
      case "handoff.list": return { handoffs: [{ id: "h", title: "인계", playbookId: "p", resumeStep: 0 }] };
      default: return {};
    }
  });
  await renderHub();
  const saved = vi.fn(async () => {});
  Object.assign(chrome, { storage: { session: { set: saved } } });
  await click("고속 실행");
  await click("AI 자가복구 시작");
  expect(saved).toHaveBeenLastCalledWith({ pendingSelfHeal: recovery.selfHeal });
  saved.mockClear();
  await tab("인박스");
  await click("확인 완료 · 이어서 진행");
  await click("AI 자가복구 시작");
  expect(saved).toHaveBeenLastCalledWith({ pendingSelfHeal: recovery.selfHeal });
});

it("brings a handoff tab forward even when it is in another Chrome window", async () => {
  reply.mockImplementation(async msg => msg.method === "handoff.list" ? { handoffs: [{ id: "h", title: "인계", tabId: 17 }] } : {});
  await renderHub();
  const focused = vi.fn(async () => ({}));
  Object.assign(chrome.tabs, { get: vi.fn(async () => ({ id: 17, windowId: 9 })) });
  Object.assign(chrome, { windows: { update: focused } });
  await tab("인박스");
  await click("탭 보기");
  expect(focused).toHaveBeenLastCalledWith(9, { focused: true });
  expect(chrome.tabs.update).toHaveBeenLastCalledWith(17, { active: true });
  focused.mockClear();
  await click("확인 완료 · 이어서 진행");
  expect(focused).toHaveBeenLastCalledWith(9, { focused: true });
});

it("refreshes approved notes and QA choices on entry and drops late list failures", async () => {
  let reject!: (e: unknown) => void;
  const old = new Promise((_, fail) => { reject = fail; });
  reply.mockImplementation(async msg => {
    if (msg.method === "batch.list") return old;
    if (msg.method === "playbook.list") return { playbooks: [routine] };
    if (msg.method === "sitenote.list") return { notes: [{ id: "n", title: "오늘", notes: "확인" }] };
    if (msg.kind === "debug-summary") return { errors: [], failedRequests: [], attached: false };
    return {};
  });
  await renderHub();
  await tab("배치");
  await tab("사이트");
  await act(async () => reject(new Error("이전 오류")));
  expect(host.textContent).not.toContain("이전 오류");
  expect(host.textContent).toContain(routine.name);
  await setField("사이트 Origin", "https://demo.test");
  await setField("URL 경로 패턴", "https://demo.test/projects/*");
  await setField("제목", "필터");
  await setField("메모 내용", "오른쪽");
  await click("승인 후 사이트 메모 저장");
  expect(params("sitenote.save")?.note).toMatchObject({ origin: "https://demo.test", title: "필터", notes: "오른쪽", approvedByUser: true });
  await click("삭제");
  expect(params("sitenote.delete")).toEqual({ id: "n" });
  await click("@에러로그 첨부");
  expect(chat).toHaveBeenCalledOnce();
  reply.mockRejectedValueOnce(new Error("목록 갱신 실패"));
  await click("새로 고침");
  expect(host.textContent).toContain("목록 갱신 실패");
});

it("limits actions to the active tab and asks before sending a recovery prompt or saving a suggestion", async () => {
  const notice = vi.fn(), recover = vi.fn(), dismiss = vi.fn();
  const suggestion = { origin: "https://demo.test", urlPattern: "https://demo.test/*", title: "기억", notes: "helper" };
  reply.mockImplementation(async msg => {
    if (msg.method === "playbook.match") return { playbooks: [routine, secure] };
    if (msg.method === "sitenote.match") return { notes: [{ id: "u", ...suggestion }], context: "fixture" };
    if (msg.method === "playbook.run") return recovery;
    return {};
  });
  await act(async () => root.render(<DomainContextBar connected activeUrl="https://demo.test" activeTabId={17}
    onSelfHealPrompt={recover} onNotice={notice} onDismissSuggestion={dismiss} pendingSuggestion={suggestion} />));
  await click("사이트 메모 1");
  expect(host.querySelector(".domain-notes-popover")!.textContent).toContain("helper");
  await click("▶ 파일 입력");
  await click("취소");
  expect(methods()).not.toContain("playbook.run");
  await click("▶ 파일 입력");
  await setField("항목", "fixture");
  await click("실행");
  expect(params("playbook.run")).toMatchObject({ playbookId: "input", tabId: 17, variables: { field: "fixture" } });
  expect(recover).not.toHaveBeenCalled();
  const saved = vi.fn(async () => {});
  Object.assign(chrome, { storage: { session: { set: saved } } });
  await click("AI 자가복구 요청");
  expect(recover).toHaveBeenCalledOnce();
  expect(saved).toHaveBeenCalledWith({ pendingSelfHeal: recovery.selfHeal });
  await click("▶ 정기 조회");
  await click("닫기");
  reply.mockRejectedValueOnce(new Error("대상 없음"));
  await click("▶ 정기 조회");
  expect(notice).toHaveBeenLastCalledWith("대상 없음");
  reply.mockRejectedValueOnce(new Error("저장 실패"));
  await click("승인 후 저장");
  expect(notice).toHaveBeenLastCalledWith("저장 실패");
  await click("무시");
  expect(dismiss).toHaveBeenCalledOnce();
  await click("승인 후 저장");
  expect(params("sitenote.save")?.note).toMatchObject({ approvedByUser: true, ...suggestion });
  await act(async () => {
    for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: { kind: "playbook.saved" } });
  });
  expect(methods().at(-1)).toBe("sitenote.match");
});

it("navigates and exports the selected audit without mixing steps across runs", async () => {
  const a = {
    id: "a", startedAt: 10, finishedAt: 12, source: "qa", status: "failed", title: "검토", summary: "diff",
    steps: [
      { index: 1, atMs: 10, kind: "write", tool: "fill", target: "항목", outcome: "ok", paramsRedacted: { value: "[REDACTED]" }, thumbnailDataUrl: "data:image/png;base64,YQ==" },
      { index: 2, atMs: 11, kind: "failure", tool: "click", url: "https://demo.test/", outcome: "failed", diffSummary: "변경 설명", thumbnailDataUrl: "https://invalid.test/image.png" },
    ],
  };
  const b = { ...a, id: "b", title: "두번째", status: "ok", finishedAt: 0, steps: [] };
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const url = URL;
  vi.stubGlobal("URL", class extends url {
    static override createObjectURL = vi.fn(() => "blob:fixture");
    static override revokeObjectURL = vi.fn();
  });
  reply.mockImplementation(async msg => msg.method === "audit.list" ? { runs: [a, b] } : { run: msg.params!.id === "a" ? a : b });
  try {
    await act(async () => root.render(<AuditReplayView auditId="" />));
    expect(params("audit.list")).toEqual({ summary: true });
    expect(host.textContent).toContain("[REDACTED]");
    expect(host.querySelector("img")).toBeTruthy();
    await click("다음");
    expect(host.textContent).toContain("변경 설명");
    expect(host.querySelector("img")).toBeNull();
    await click("이전");
    await setField("감사 타임라인 위치", "1");
    expect(host.textContent).toContain("2 / 2");
    await act(async () => host.querySelector<HTMLButtonElement>(".audit-step-btn")!.click());
    await click("Markdown 내보내기");
    await click("JSON 내보내기");
    expect(link).toHaveBeenCalledTimes(2);
    await setField("감사 이력 선택", "b");
    expect(host.textContent).toContain("기록된 쓰기·전환·실패 단계가 없습니다");
    expect(host.textContent).not.toContain("[REDACTED]");
    reply.mockRejectedValueOnce(new Error("읽기 실패"));
    await setField("감사 이력 선택", "a");
    expect(host.textContent).toContain("읽기 실패");
    expect(button("JSON 내보내기")).toBeUndefined();
    reply.mockRejectedValueOnce(new Error("목록 실패"));
    await act(async () => root.render(<AuditReplayView key="retry" auditId="" />));
    expect(host.textContent).toContain("목록 실패");
    reply.mockResolvedValueOnce({});
    await act(async () => root.render(<AuditReplayView key="empty" auditId="" />));
    expect(host.textContent).toContain("저장된 감사 이력이 없습니다");
  } finally { link.mockRestore(); }
});

it("shows recorder and list errors and ignores refreshes after disconnect", async () => {
  reply.mockImplementation(async msg => {
    if (msg.kind === "recorder-status") return { active: false, events: [] };
    if (msg.method === "inbox.list") throw new Error("인박스 연결 실패");
    return {};
  });
  await renderHub();
  await act(async () => {
    for (const fn of listeners) fn({ kind: "recorder-error", message: "녹화 경고" });
  });
  expect(host.textContent).toContain("녹화 경고");
  calls.length = 0;
  await act(async () => {
    for (const fn of listeners) {
      fn({ kind: "bridge-event", event: "automation.event", data: { kind: "playbook.saved" } });
      fn({ kind: "bridge-event", event: "automation.event", data: { kind: "audit.failed" } });
    }
  });
  await flush();
  expect(methods()).toEqual(["playbook.list"]);
  expect(host.textContent).toContain("감사 기록 실패");
  await act(async () => root.render(<AutomationHub visible connected={false} onInboxBadgeChange={badge} onDraftToChat={chat} onSendPromptToChat={chat} />));
  expect(badge).toHaveBeenLastCalledWith(0);
  expect(button("새로 고침")!.disabled).toBe(true);
});

it("keeps a rejected handoff explanation across the automatic list refresh", async () => {
  reply.mockImplementation(async msg => {
    if (msg.method === "handoff.list") return {handoffs:[{id:"hold",playbookId:"pb",resumeStep:0,title:"인계"}]};
    if (msg.method === "handoff.resume") throw Error("문서가 변경됐습니다.");
    return {};
  });
  await act(async () => root.render(hub(true)));
  await tab("인박스");
  await click("확인 완료 · 이어서 진행");
  expect(host.textContent).toContain("문서가 변경됐습니다.");
  for (const fn of listeners) fn({ kind: "bridge-event", event: "automation.event", data: {kind: "handoff.updated"} });
  await flush();
  expect(host.textContent).toContain("문서가 변경됐습니다.");
});
