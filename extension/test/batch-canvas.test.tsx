import { act } from "react";
import { BatchRunnerView } from "../src/canvas/BatchRunnerView";
import { cleanPath, decodeText } from "../src/canvas/table-file";
import { button, calls, changed, click, field, host, methods, opened, params, pick, render, serve, setField, text } from "./automation-fixture";

const playbook = { id: "pb", name: "거래처 등록", steps: [{ id: "s1", tool: "click", find: "저장" }], variables: [{ name: "tag", label: "거래처", defaultValue: "", required: false, sensitive: false }] };
const other = { ...playbook, id: "new", name: "휴가 신청", variables: [{ name: "other", label: "사유", defaultValue: "연차", required: true, sensitive: false }] };
let job: Record<string, any>, answers: Record<string, any>;
/** Changes what the Bridge answers from now on. */
const bridge = (more: Record<string, unknown> = {}) => serve(Object.assign(answers, more));
const summary = () => { const { rows: _, ...rest } = job; return rest; };
beforeEach(() => {
  job = { id: "j", name: "12월 거래처", playbookId: "pb", total: 5000, succeeded: 0, failed: 0, needsReview: 0, paused: 0, currentRow: 0, status: "idle", revision: 1, columns: ["tag"] };
  answers = {
    "playbook.list": () => ({ playbooks: [playbook] }),
    "batch.list": () => ({ batches: [summary()] }),
    "batch.get": ({ offset, limit }: any) => ({ batch: { ...job, rows: job.rows ?? Array.from({ length: limit }, (_, i) => ({ index: offset + i, values: { tag: "item-" + (offset + i) }, status: "pending" })) } }),
    "batch.control": () => ({ batch: summary() }),
  };
  bridge();
});
const show = (id?: string, playbookId?: string) => render(<BatchRunnerView batchId={id} playbookId={playbookId} />);
const rows = () => [...host.querySelectorAll("tbody tr")];
const actions = () => calls.filter(call => call.method === "batch.control").map(call => call.params!.action);
const upload = (file: { name: string; size?: number; bytes?: () => Promise<Uint8Array> }) => act(async () => {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: file.name, size: file.size ?? 5, arrayBuffer: async () => (await (file.bytes?.() ?? new TextEncoder().encode("tag"))).buffer }] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
});

describe("a job", () => {
  it("is read in pages, run row by row, and never paints every row", async () => {
    await show("j");
    expect(params("batch.list")).toEqual({ summary: true });
    expect(rows()).toHaveLength(50);
    expect(text()).toContain("시작 전 · 5,000행 중 0행 처리");
    expect(text()).toContain("1–50 / 5,000행");
    await click("다음");
    expect(text()).toContain("item-50");
    await click("이전");
    job = { ...job, succeeded: 1, revision: 2, status: "completed" };
    bridge({ "batch.runNext": () => ({ batch: summary(), row: { index: 0, status: "succeeded", auditId: "aud" }, done: true }) });
    await click("시작");
    expect(actions()).toEqual(["resume"]);
    expect(params("batch.runNext")).toEqual({ id: "j", delta: true });
    expect(text()).toContain("마침");
    expect(text()).toContain("모든 행을 마쳤습니다.");
    expect(button("이어서 실행")).toBeUndefined();
  });

  it("shows the running row on its page, and what a finished row kept", async () => {
    job.status = "running"; job.revision = 2; job.succeeded = 49;
    let index = 49;
    const next: Array<(value: unknown) => void> = [];
    bridge({ "batch.runNext": () => new Promise(resolve => next.push(resolve)) });
    await show("j");
    await click("이어서 실행");
    expect(text()).toContain("실행 중");
    expect(text()).toContain("이 탭을 닫으면 멈춥니다");
    expect(host.querySelector("select")!.disabled).toBe(true);
    await act(async () => next.shift()!({ batch: { ...summary(), succeeded: 50, revision: 3 }, row: { index: index++, status: "succeeded", auditId: "aud" } }));
    expect(text()).toContain("item-50");
    expect(text()).toContain("5,000행 중 50행 처리");
    // The user may look elsewhere meanwhile; the table then stays where they went.
    await click("이전");
    expect(rows()[49]!.textContent).toContain("성공");
    await click("기록 보기");
    expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("mode=audit&auditId=aud") });
    await act(async () => next.shift()!({ batch: { ...summary(), succeeded: 51, revision: 4 }, row: { index: index++, status: "succeeded" } }));
    expect(text()).toContain("item-0");
  });

  it("says that it waits while something else uses the browser, and then goes on", async () => {
    job.status = "running"; job.revision = 2;
    const next: Array<(value: unknown) => void> = [];
    bridge({ "batch.runNext": () => new Promise(resolve => next.push(resolve)) });
    await show("j");
    await click("시작");
    await act(async () => next.shift()!({ batch: summary(), busy: true, done: false }));
    expect(text()).toContain("다른 작업이 브라우저를 쓰고 있어 기다립니다.");
    expect(button("잠시 멈춤")).toBeDefined();
    await act(async () => next.shift()!({ batch: { ...summary(), succeeded: 1, revision: 3 }, row: { index: 0, status: "succeeded" } }));
    expect(text()).not.toContain("기다립니다");
    expect(next).toHaveLength(1);
  });

  it("pauses at once, and a row that ends later no longer changes the page", async () => {
    let finish!: (value: unknown) => void;
    bridge({ "batch.runNext": () => new Promise(resolve => { finish = resolve; }), "batch.control": ({ action }: any) => { if (action === "pause") Object.assign(job, { status: "paused", revision: 3 }); return { batch: summary() }; } });
    await show("j");
    await click("시작");
    await click("잠시 멈춤");
    await act(async () => finish({ batch: { ...summary(), status: "running", revision: 2 }, done: false }));
    expect(methods().filter(method => method === "batch.runNext")).toHaveLength(1);
    expect(text()).toContain("멈춤");
    expect(button("시작")).toBeDefined();
    // The Bridge tells when that row is done.
    Object.assign(job, { succeeded: 1, revision: 4 });
    await changed("batch.changed");
    expect(text()).toContain("5,000행 중 1행 처리");
    bridge({ "batch.runNext": () => { throw Error("Batch job not found"); } });
    await click("이어서 실행");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("표 작업을 찾지 못했습니다.");
  });

  it("is paused when its page is closed or left for another job", async () => {
    bridge({ "batch.runNext": () => new Promise(() => {}) });
    await show("j");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(actions()).toEqual([]);
    await click("시작");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(actions()).toEqual(["resume", "pause"]);
  });

  it("asks what became of a row nobody knows about, before it goes on", async () => {
    Object.assign(job, { needsReview: 1, failed: 1, status: "paused", rows: [{ index: 0, values: { tag: "a" }, status: "needs_review", error: "작업이 중단됐습니다. 실제 처리 여부를 확인하세요." }, { index: 1, values: { tag: "b" }, status: "failed", error: "2단계에서 실패했습니다. No enabled element is named \"저장\" was found and nothing ran. Use a ref from browser_snapshot." }] });
    await show("j");
    expect(text()).toContain("결과를 확인할 행이 1개 있습니다.");
    expect(rows()[0]!.textContent).toContain("결과 확인 필요");
    expect(rows()[1]!.textContent).toContain("2단계에서 실패했습니다. ‘저장’ 항목을 찾지 못했습니다.");
    expect(button("이어서 실행") ?? button("실패한 1행 다시 실행")).toBeUndefined();
    await click("처리됐음");
    expect(params("batch.control")).toEqual({ id: "j", action: "reviewSkip", rowIndex: 0, summary: true });
    await click("다시 실행");
    expect(params("batch.control")).toMatchObject({ action: "reviewRetry", rowIndex: 0 });
  });

  it("tells what became of a row beside its state, before the user's own columns", async () => {
    const columns = ["이름", "비고", "전화", "주소", "금액", "담당", "메모"];
    Object.assign(job, { columns, total: 1, failed: 1, status: "completed", rows: [{ index: 0, values: Object.fromEntries(columns.map(column => [column, column + " 값"])), status: "failed", error: "작업 탭이 없습니다.", auditId: "aud" }] });
    await show("j");
    expect([...host.querySelectorAll("th")].map(th => th.textContent)).toEqual(["행", "상태", "이름", "비고", "전화", "주소", "금액", "담당", "외 1열"]);
    const [, state, name] = [...rows()[0]!.querySelectorAll("td")];
    expect(state!.textContent).toBe("실패작업 탭이 없습니다.기록 보기");
    // A long value is cut to one line; pointing at it shows the rest.
    expect(name!.title).toBe("이름 값");
  });

  it("runs failed rows again with one button, and lists only those that went wrong", async () => {
    Object.assign(job, { failed: 2, succeeded: 4998, status: "completed" });
    await show("j");
    await click("문제 있는 행만 보기 (2)");
    expect(params("batch.get")).toEqual({ id: "j", offset: 0, limit: 50, only: "trouble" });
    await click("모든 행 보기");
    expect(params("batch.get")).toEqual({ id: "j", offset: 0, limit: 50 });
    bridge({ "batch.runNext": () => ({ batch: { ...summary(), status: "completed", failed: 1, revision: 5 }, row: { index: 7, status: "failed", error: "작업 탭이 없습니다." }, done: true }) });
    await click("실패한 2행 다시 실행");
    expect(actions()).toEqual(["retryFailed", "resume"]);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("끝까지 했습니다. 1행은 실패했습니다.");
  });

  it("shows the card of the run that waits, and goes on with the rest once it is done", async () => {
    const pause = { id: "h", batchId: "j", batchRowIndex: 123, playbookId: "pb", resumeStep: 1, tabId: 17, reason: "login_redirect", title: "'거래처 등록' — 로그인 필요", detail: "직접 로그인하세요.", createdAt: Date.now(), resolved: false };
    const left = [
      () => { Object.assign(job, { status: "paused", paused: 1, currentRow: 123, revision: 3 }); return { batch: summary(), row: { index: 123, status: "paused_handoff" } }; },
      () => { Object.assign(job, { status: "completed", succeeded: 5000, revision: 9 }); return { batch: summary(), row: { index: 124, status: "succeeded" }, done: true }; },
    ];
    bridge({
      "batch.runNext": () => left.shift()!(),
      "handoff.list": { handoffs: [pause, { ...pause, id: "else", batchId: "other", title: "'다른 표' — 로그인 필요" }] },
      "handoff.resume": () => { Object.assign(job, { paused: 0, succeeded: 1, revision: 5 }); return { status: "ok", summary: "마쳤습니다." }; },
    });
    await show("j");
    await click("시작");
    expect(params("batch.get")!.offset).toBe(100);
    expect(text()).toContain("로그인 화면에서 멈췄습니다");
    expect(text()).not.toContain("다른 표");
    expect(button("이어서 실행")).toBeUndefined();
    await click("로그인했어요, 계속");
    expect(params("handoff.resume")).toEqual({ id: "h" });
    await vi.waitFor(() => expect(text()).toContain("모든 행을 마쳤습니다."));
    expect(left).toEqual([]);
  });

  const stopped = { id: "h", batchId: "j", batchRowIndex: 0, playbookId: "pb", resumeStep: 1, tabId: 17, reason: "login_redirect", title: "'거래처 등록' — 로그인 필요", detail: "직접 로그인하세요.", createdAt: Date.now(), resolved: false };
  const ran = () => methods().filter(method => method === "batch.runNext").length;
  /** A run whose first row stops for the user. */
  const stops = () => bridge({
    "batch.runNext": () => { Object.assign(job, { status: "paused", paused: 1, revision: job.revision + 1 }); return { batch: summary(), row: { index: 0, status: "paused_handoff" } }; },
    "handoff.list": () => ({ handoffs: job.paused ? [stopped] : [] }),
  });

  it("goes on by itself when the row that waited was settled in the side panel", async () => {
    stops();
    await show("j");
    await click("시작");
    expect(text()).toContain("로그인 화면에서 멈췄습니다");
    // The row is on its way again; until it is done nothing else may start.
    await changed("handoff.updated");
    expect(ran()).toBe(1);
    bridge({ "batch.runNext": () => { Object.assign(job, { status: "completed", succeeded: 5000, revision: 9 }); return { batch: summary(), row: { index: 1, status: "succeeded" }, done: true }; } });
    Object.assign(job, { paused: 0, succeeded: 1, revision: 5 });
    await changed("handoff.updated");
    await vi.waitFor(() => expect(text()).toContain("모든 행을 마쳤습니다."));
    expect(ran()).toBe(2);
  });

  it.each([
    ["the user has given the row up", { needsReview: 1 }],
    ["the job was ended", { status: "cancelled" }],
  ])("stays where it is when %s", async (_why, outcome) => {
    stops();
    await show("j");
    await click("시작");
    Object.assign(job, { paused: 0, revision: 5 }, outcome);
    await changed("handoff.updated");
    // Settling that row later is no reason to go on either.
    Object.assign(job, { needsReview: 0, revision: 6 });
    await changed("batch.changed");
    expect(ran()).toBe(1);
  });

  it("does not go on with a job the user has paused, or never started here", async () => {
    let finish!: (value: unknown) => void;
    bridge({ "batch.runNext": () => new Promise(resolve => { finish = resolve; }), "handoff.list": { handoffs: [] } });
    await show("j");
    Object.assign(job, { status: "paused", paused: 1, revision: 2 });
    await changed("handoff.paused");
    Object.assign(job, { paused: 0, revision: 3 });
    await changed("handoff.updated");
    expect(ran()).toBe(0);
    await click("시작");
    await click("잠시 멈춤");
    Object.assign(job, { status: "paused", paused: 1, revision: 4 });
    await act(async () => finish({ batch: summary(), row: { index: 0, status: "paused_handoff" } }));
    Object.assign(job, { paused: 0, revision: 5 });
    await changed("handoff.updated");
    expect(ran()).toBe(1);
  });

  it("does not go on out of sight when another job is opened meanwhile", async () => {
    let finish!: (value: unknown) => void;
    stops();
    bridge({ "batch.list": () => ({ batches: [summary(), { ...summary(), id: "k", name: "다른 표" }] }), "handoff.resume": () => new Promise(resolve => { finish = resolve; }) });
    await show("j");
    await click("시작");
    await click("로그인했어요, 계속");
    await setField("작업", "k");
    Object.assign(job, { paused: 0, revision: 5 });
    await act(async () => finish({ status: "ok", summary: "마쳤습니다." }));
    expect(actions()).toEqual(["resume"]);
    expect(ran()).toBe(1);
  });

  it("keeps the list of rows that went wrong when a run ends", async () => {
    const next: Array<(value: unknown) => void> = [];
    Object.assign(job, { status: "running", failed: 2, succeeded: 200, currentRow: 202 });
    bridge({ "batch.runNext": () => new Promise(resolve => next.push(resolve)) });
    await show("j");
    await click("이어서 실행");
    await click("문제 있는 행만 보기 (2)");
    Object.assign(job, { status: "completed", failed: 3, revision: 9 });
    await act(async () => next.shift()!({ batch: summary(), row: { index: 202, status: "failed" }, done: true }));
    expect(params("batch.get")).toEqual({ id: "j", offset: 0, limit: 50, only: "trouble" });
    expect(rows().length).toBeGreaterThan(0);
  });

  it("can be ended for good, and says what the Bridge has against it", async () => {
    await show("j");
    bridge({ "batch.control": () => { throw Error("중단 실패"); } });
    await pick("작업 메뉴", "그만두기", true);
    expect(actions()).toEqual(["cancel"]);
    expect(text()).toContain("중단 실패");
    Object.assign(job, { status: "cancelled", revision: 6 });
    bridge();
    await changed("batch.changed");
    expect(text()).toContain("그만둠");
    expect(button("시작") ?? button("작업 메뉴")).toBeUndefined();
  });

  it("saves the rows that went wrong, and tells when the job is gone", async () => {
    job.failed = 3;
    bridge({ "batch.exportFailedCsv": { csv: "tag\nrow", filename: "failed.csv" } });
    const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const url = URL;
    vi.stubGlobal("URL", class extends url { static override createObjectURL = vi.fn(() => "blob:fixture"); static override revokeObjectURL = vi.fn(); });
    try {
      await show("j");
      await click("문제 있는 행 저장 (CSV)");
      expect(link).toHaveBeenCalledOnce();
      expect(params("batch.exportFailedCsv")).toEqual({ id: "j" });
      bridge({ "batch.exportFailedCsv": () => { throw Error("내보내기 실패"); } });
      await click("문제 있는 행 저장 (CSV)");
      expect(text()).toContain("내보내기 실패");
      bridge({ "batch.get": { batch: null } });
      await changed("batch.changed");
      expect(text()).toContain("삭제된 작업입니다.");
    } finally { link.mockRestore(); }
  });

  it("shows a failure to read it instead of old progress", async () => {
    bridge({ "batch.get": () => { throw Error("읽기 오류"); } });
    await show("unreadable");
    expect(text()).toContain("읽기 오류");
    expect(button("시작")).toBeUndefined();
  });
});

describe("a new job", () => {
  const parsed = (columns: string[], ...rows: Record<string, string>[]) => ({ data: { columns, rows } });

  it("takes a path as Explorer copies it, and forgets the table when the next one cannot be read", async () => {
    bridge({ "batch.parseFile": parsed(["tag"], { tag: "alpha" }), "batch.create": () => ({ batch: summary() }) });
    await show();
    expect(button("읽기")!.disabled).toBe(true);
    await setField("파일 경로", ' "\\\\서버\\업무\\거래처 12월.xlsx" ');
    await click("읽기");
    expect(params("batch.parseFile")).toEqual({ path: "\\\\서버\\업무\\거래처 12월.xlsx" });
    expect(text()).toContain("1행 · 1열");
    expect(text()).toContain("alpha");
    bridge({ "batch.parseFile": () => { throw Error("Selected path is not a regular file"); } });
    await setField("파일 경로", "D:\\없는 파일.csv");
    await act(async () => field("파일 경로").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(text()).toContain("경로에 파일이 없습니다.");
    expect(text()).not.toContain("alpha");
    await click("작업 만들기");
    expect(text()).toContain("표 파일을 고르세요.");
    expect(methods()).not.toContain("batch.create");
    bridge({ "batch.parseFile": parsed(["tag"], { tag: "alpha" }) });
    await click("읽기");
    await click("1행으로 작업 만들기");
    expect(params("batch.create")).toMatchObject({ name: "없는 파일", playbookId: "pb", columnMap: { tag: "tag" }, allowUnattendedWrite: false });
    // The job takes the place of the form.
    expect(host.querySelector("h2")!.textContent).toBe("12월 거래처");
    expect(location.search).toContain("batchId=j");
  });

  it("keeps the file picked last, its sheet and the columns the user chose", async () => {
    let finishOld!: (bytes: Uint8Array) => void;
    bridge({
      "batch.parseInline": ({ text: body, sheet }: any) => body === "old" ? parsed(["tag"]) : { data: { ...parsed(["tag", "next"], { tag: "x", next: "y" }).data, sheet: sheet ?? "1월", sheets: ["1월", "2월"] } },
      "batch.create": () => ({ batch: summary() }),
    });
    await show();
    await upload({ name: "old.csv", bytes: () => new Promise(resolve => { finishOld = resolve; }) });
    await upload({ name: "rows.xlsx", bytes: async () => new Uint8Array([1, 2, 3]) });
    expect(params("batch.parseInline")).toEqual({ format: "xlsx", base64: "AQID" });
    await act(async () => finishOld(new TextEncoder().encode("old")));
    expect(text()).toContain("1행 · 2열");
    await setField("시트", "2월");
    expect(params("batch.parseInline")).toEqual({ format: "xlsx", base64: "AQID", sheet: "2월" });
    await setField("거래처", "next");
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await setField("작업 이름", "첫 작업");
    await click("1행으로 작업 만들기");
    expect(params("batch.create")).toMatchObject({ name: "첫 작업", summary: true, allowUnattendedWrite: true, data: { rows: [{ tag: "x", next: "y" }] }, columnMap: { tag: "next" } });
  });

  it("refuses other files and large ones without reading them", async () => {
    bridge({ "batch.parseInline": parsed(["tag"], { tag: "a" }) });
    await show();
    await upload({ name: "x.TSV" });
    expect(params("batch.parseInline")).toEqual({ format: "tsv", text: "tag" });
    await upload({ name: "skip.doc" });
    expect(text()).toContain("파일만 읽을 수 있습니다");
    expect(button("1행으로 작업 만들기")).toBeUndefined();
    await upload({ name: "skip.csv", size: 11 * 1024 * 1024 });
    expect(text()).toContain("10MB");
    expect(methods().filter(method => method === "batch.parseInline")).toHaveLength(1);
  });

  it("uses the playbook chosen while the file was read, asks for what it needs, and says why it could not be made", async () => {
    let finish!: (value: unknown) => void;
    bridge({
      "playbook.list": { playbooks: [playbook, { ...other, variables: [{ ...other.variables[0], defaultValue: "" }] }] },
      "batch.parseFile": () => new Promise(resolve => { finish = resolve; }), "batch.create": () => { throw Error("Store item limit reached (200)"); },
    });
    await show();
    await setField("파일 경로", "C:\\a.csv");
    await click("읽기");
    await setField("실행할 플레이북", "new");
    await act(async () => finish(parsed(["tag", "비고"], { tag: "a", 비고: "b" })));
    await click("1행으로 작업 만들기");
    expect(text()).toContain("‘사유’에 넣을 열을 고르세요.");
    await setField("사유", "비고");
    await click("1행으로 작업 만들기");
    expect(params("batch.create")).toMatchObject({ playbookId: "new", columnMap: { other: "비고" } });
    expect(text()).toContain("200개까지 저장할 수 있습니다.");
  });

  it("starts with the playbook it was opened for, and leaves out those an agent has to do", async () => {
    bridge({ "playbook.list": { playbooks: [playbook, other, { ...playbook, id: "prose", name: "글로 된 것", steps: [] }] } });
    await show("", "new");
    const choice = field("실행할 플레이북") as HTMLSelectElement;
    expect(choice.value).toBe("new");
    expect([...choice.options].map(option => option.textContent)).toEqual(["거래처 등록", "휴가 신청"]);
    bridge({ "playbook.list": { playbooks: [] } });
    await changed("playbook.deleted");
    expect(text()).toContain("먼저 플레이북이 있어야 합니다.");
  });

  it("keeps the playbook it shows while others are saved, and asks again when that one changes or goes", async () => {
    const allow = () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    bridge({ "playbook.list": { playbooks: [playbook, other] }, "batch.parseFile": parsed(["tag"], { tag: "a" }), "batch.create": () => ({ batch: summary() }) });
    await show();
    await setField("파일 경로", "C:\\a.csv");
    await click("읽기");
    await act(async () => allow().click());
    // The panel saved another one just now: it comes first in the list from then on.
    bridge({ "playbook.list": { playbooks: [{ ...other, updatedAt: 9 }, playbook] } });
    await changed("playbook.saved");
    expect(field("실행할 플레이북").value).toBe("pb");
    expect(allow().checked).toBe(true);
    // Leave to write was given for the steps as they were.
    bridge({ "playbook.list": { playbooks: [{ ...playbook, updatedAt: 10 }, other] } });
    await changed("playbook.saved");
    expect(allow().checked).toBe(false);
    await act(async () => allow().click());
    bridge({ "playbook.list": { playbooks: [other] } });
    await changed("playbook.deleted");
    expect(field("실행할 플레이북").value).toBe("");
    await click("1행으로 작업 만들기");
    expect(text()).toContain("실행할 플레이북을 고르세요.");
    expect(methods()).not.toContain("batch.create");
    await setField("실행할 플레이북", "new");
    await setField("사유", "tag");
    await click("1행으로 작업 만들기");
    expect(params("batch.create")).toMatchObject({ playbookId: "new", columnMap: { other: "tag" }, allowUnattendedWrite: false });
  });

  it("prefers the exact name of a value and does not guess between columns that differ in case", async () => {
    bridge({ "batch.parseInline": ({ text: body }: any) => parsed(body === "exact" ? ["TAG", "tag"] : ["TAG", "Tag"], {}) });
    await show();
    await upload({ name: "a.csv", bytes: async () => new TextEncoder().encode("exact") });
    expect(field("거래처").value).toBe("tag");
    await upload({ name: "b.csv", bytes: async () => new TextEncoder().encode("ambiguous") });
    expect(field("거래처").value).toBe("");
  });
});

it("reads a table in the encoding Excel saved it in", () => {
  const bytes = (...codes: number[]) => new Uint8Array(codes);
  expect(decodeText(new TextEncoder().encode("\ufeff부서"))).toBe("부서");
  // Syllables beyond KS X 1001 are left to the browser spec: Node knows a narrower EUC-KR than Chrome.
  expect(decodeText(bytes(0xba, 0xce, 0xbc, 0xad, 0x2c, 0xb1, 0xdd))).toBe("부서,금");
  expect(decodeText(bytes(0xff, 0xfe, 0x80, 0xbd, 0x1c, 0xc1))).toBe("부서");
  expect(() => decodeText(bytes(0x61, 0xff, 0xff))).toThrow("UTF-8");
  expect(cleanPath("  C:\\a b.csv ")).toBe("C:\\a b.csv");
});
