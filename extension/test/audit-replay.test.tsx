import { act } from "react";
import { AuditReplayView } from "../src/canvas/AuditReplayView";
import { button, click, host, params, render, serve, setField } from "./automation-fixture";

const first = {
  id: "a", startedAt: 10, finishedAt: 12, source: "qa", status: "failed", title: "검토", summary: "diff",
  steps: [
    { index: 1, atMs: 10, kind: "write", tool: "fill", target: "항목", outcome: "ok", paramsRedacted: { value: "[REDACTED]" }, thumbnailDataUrl: "data:image/png;base64,YQ==" },
    { index: 2, atMs: 11, kind: "failure", tool: "click", url: "https://demo.test/", outcome: "failed", diffSummary: "변경 설명", thumbnailDataUrl: "https://invalid.test/image.png" },
  ],
};
const second = { ...first, id: "b", title: "두번째", status: "ok", finishedAt: 0, steps: [] };
const runs = { "audit.list": { runs: [first, second] }, "audit.get": ({ id }: { id: string }) => ({ run: id === "a" ? first : second }) };

it("navigates and exports the selected audit without mixing steps across runs", async () => {
  const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const url = URL;
  vi.stubGlobal("URL", class extends url {
    static override createObjectURL = vi.fn(() => "blob:fixture");
    static override revokeObjectURL = vi.fn();
  });
  serve(runs);
  try {
    await render(<AuditReplayView auditId="" />);
    expect(params("audit.list")).toEqual({ summary: true });
    expect(host.textContent).toContain("[REDACTED]");
    expect(host.querySelector("img")).toBeTruthy();
    await click("다음");
    expect(host.textContent).toContain("변경 설명");
    // A picture from anywhere else would tell that place who looks at the record.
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
    serve({ ...runs, "audit.get": () => { throw Error("읽기 실패"); } });
    await setField("감사 이력 선택", "a");
    expect(host.textContent).toContain("읽기 실패");
    expect(button("JSON 내보내기")).toBeUndefined();
    serve({ "audit.list": () => { throw Error("목록 실패"); } });
    await render(<AuditReplayView key="retry" auditId="" />);
    expect(host.textContent).toContain("목록 실패");
    serve({});
    await render(<AuditReplayView key="empty" auditId="" />);
    expect(host.textContent).toContain("저장된 감사 이력이 없습니다");
  } finally { link.mockRestore(); }
});
