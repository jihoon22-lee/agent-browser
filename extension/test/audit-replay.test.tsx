import { act } from "react";
import { AuditReplayView } from "../src/canvas/AuditReplayView";
import { button, click, host, opened, params, render, serve, setField, text } from "./automation-fixture";

const now = Date.now();
const first = {
  id: "a", startedAt: now - 7000, finishedAt: now, source: "batch", batchId: "table", status: "failed", title: "거래처 등록", summary: "3단계에서 실패했습니다. No enabled element is named \"저장\" was found and nothing ran. Use a ref from browser_snapshot.",
  steps: [
    { index: 0, atMs: now - 7000, kind: "navigate", tool: "tabs.new", target: "https://demo.test/customers?page=2", outcome: "ok" },
    { index: 2, atMs: now - 5000, kind: "write", tool: "fill", target: "비밀번호", outcome: "ok", paramsRedacted: { tool: "fill", find: "비밀번호", text: "[REDACTED]" }, thumbnailDataUrl: "https://invalid.test/image.png" },
    { index: 3, atMs: now, kind: "failure", tool: "click", target: "저장", outcome: "failed", url: "https://demo.test/customers", paramsRedacted: { tool: "click", find: "저장" }, diffSummary: "No enabled element is named \"저장\" was found and nothing ran. Use a ref from browser_snapshot.", thumbnailDataUrl: "data:image/png;base64,YQ==" },
  ],
};
const second = { ...first, id: "b", title: "사내 공지", source: "schedule", batchId: undefined, status: "ok", steps: [] };
const runs = { "audit.list": { runs: [first, second] }, "audit.get": ({ id }: { id: string }) => ({ run: [first, second].find(run => run.id === id) ?? null }) };
const listed = () => [...host.querySelectorAll<HTMLElement>("ol button")];
const detail = () => host.querySelector('[aria-label="고른 단계"]')!;

it("tells each step in words and starts with the one that failed", async () => {
  serve(runs);
  await render(<AuditReplayView auditId="" />);
  expect(params("audit.list")).toEqual({ summary: true });
  expect(params("audit.get")).toEqual({ id: "a" });
  expect(text()).toMatch(/실패 · 오늘 \d\d:\d\d · 표로 실행 · 7초/);
  expect(listed().map(el => el.textContent)).toEqual(["1demo.test/customers 열기", "2‘비밀번호’에 ‘●●●●’ 입력하기", "3‘저장’ 누르기실패"]);
  expect(detail().textContent).toContain("‘저장’ 항목을 찾지 못했습니다.");
  expect(detail().querySelector("img")).toBeTruthy();
  await act(async () => listed()[2]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(listed()[1]);
  // A picture from anywhere else would tell that place who looks at the record.
  expect(detail().querySelector("img")).toBeNull();
  expect(detail().textContent).not.toContain("화면을 남기지");
  await act(async () => listed()[0]!.click());
  expect(detail().querySelector("h3")!.textContent).toBe("1. demo.test/customers 열기");
  await click("표 열기");
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("batchId=table") });
});

it("saves a record in words and as data, and keeps two records apart", async () => {
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const saved: Blob[] = [], url = URL;
  vi.stubGlobal("URL", class extends url { static override createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return "blob:fixture"; }); static override revokeObjectURL = vi.fn(); });
  serve(runs);
  try {
    await render(<AuditReplayView auditId="a" />);
    await click("보고서 저장");
    await click("JSON 저장");
    expect(link).toHaveBeenCalledTimes(2);
    const words = await saved[0]!.text();
    expect(words).toContain("# 실행 기록: 거래처 등록");
    expect(words).toContain("3. ‘저장’ 누르기 — 실패: ‘저장’ 항목을 찾지 못했습니다.");
    expect(words).not.toMatch(/REDACTED|No enabled/);
    expect(JSON.parse(await saved[1]!.text())).toEqual(first);
    await setField("기록", "b");
    expect(text()).toContain("기록할 만한 단계가 없었습니다.");
    expect(text()).not.toContain("비밀번호");
    expect(button("표 열기")).toBeUndefined();
    serve({ ...runs, "audit.get": () => { throw Error("읽기 실패"); } });
    await setField("기록", "a");
    expect(text()).toContain("읽기 실패");
    expect(button("JSON 저장")).toBeUndefined();
  } finally { link.mockRestore(); }
});

it("says why there is no picture of the screen it stopped at, and where to change that", async () => {
  const unseen = { ...first, steps: [{ ...first.steps[2], thumbnailDataUrl: undefined }] }, done = { ...first, status: "ok", steps: [{ ...first.steps[2], outcome: "ok", kind: "write" }] };
  serve({ ...runs, "audit.get": { run: unseen } });
  await render(<AuditReplayView auditId="a" />);
  expect(detail().textContent).toContain("작업 탭이 뒤에 있으면 화면을 남기지 못합니다.");
  await click("설정 열기");
  expect(opened).toHaveBeenLastCalledWith({ url: expect.stringContaining("options/index.html#work") });
  // With it on, a tab in the background is photographed as well.
  await chrome.storage.local.set({ trustedInput: true, advancedBrowser: true });
  await render(<AuditReplayView key="on" auditId="a" />);
  expect(detail().textContent).not.toContain("화면을 남기지");
  serve({ ...runs, "audit.get": { run: done } });
  await render(<AuditReplayView key="done" auditId="a" />);
  expect(detail().querySelector("img")!.alt).toBe("마쳤을 때의 화면");
});

it("says why there is nothing to show", async () => {
  serve({ "audit.list": () => { throw Error("목록 실패"); } });
  await render(<AuditReplayView auditId="" />);
  expect(text()).toContain("목록 실패");
  serve({});
  await render(<AuditReplayView key="empty" auditId="" />);
  expect(text()).toContain("아직 기록이 없습니다.");
  serve({ "audit.list": { runs: [second] }, "audit.get": { run: null } });
  await render(<AuditReplayView key="gone" auditId="old" />);
  expect(text()).toContain("지워진 기록입니다.");
  expect(button("보고서 저장")).toBeUndefined();
});
