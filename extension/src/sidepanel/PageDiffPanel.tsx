import { useEffect, useState } from "react";
import {
  clearAllBaselines,
  deleteBaseline,
  diffPageSnapshots,
  loadBaselines,
  saveBaseline,
  toggleBaselinePersistence,
  type PageBaseline,
  type PageDiffResult,
} from "../background/page-diff";
import { InteractiveTable } from "./RichResultViewers";
import { CalloutWidget } from "./a2ui/widgets/DocWidgets";
import { StatCardView } from "./a2ui/widgets/PanelSurface";

export function PageDiffPanel({
  targetTabId,
  onAnalyzeDiff,
}: {
  targetTabId?: number | null;
  onAnalyzeDiff?: (prompt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [baselines, setBaselines] = useState<PageBaseline[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [comparison, setComparison] = useState<{ baseline: PageBaseline; result: PageDiffResult } | null>(null);

  useEffect(() => {
    if (!open) return;
    void loadBaselines().then(setBaselines).catch(() => {});
  }, [open]);

  const captureCurrent = async (tabId?: number): Promise<Omit<PageBaseline, "id" | "capturedAt" | "persistent">> => {
    const res = await chrome.runtime.sendMessage({
      kind: "page-diff-capture",
      ...(typeof tabId === "number" && tabId > 0 ? { tabId } : typeof targetTabId === "number" && targetTabId > 0 ? { tabId: targetTabId } : {}),
    });
    if (!res?.ok || !res.result) {
      throw new Error(res?.error?.message ?? "현재 페이지를 캡처하지 못했습니다.");
    }
    return res.result as Omit<PageBaseline, "id" | "capturedAt" | "persistent">;
  };

  const handleCapture = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const snap = await captureCurrent();
      const baseline: PageBaseline = {
        ...snap,
        id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        capturedAt: Date.now(),
        persistent: false,
      };
      const next = await saveBaseline(baseline);
      setBaselines(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "기준점 저장 실패");
    } finally {
      setBusy(false);
    }
  };

  const handleCompare = async (baseline: PageBaseline) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const live = await captureCurrent(baseline.tabId);
      const result = diffPageSnapshots(baseline, live);
      setComparison({ baseline, result });
    } catch (e) {
      setError(e instanceof Error ? e.message : "변경점 비교 실패");
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePin = async (id: string) => {
    const next = await toggleBaselinePersistence(id);
    setBaselines(next);
  };

  const handleDelete = async (id: string) => {
    const next = await deleteBaseline(id);
    setBaselines(next);
    if (comparison?.baseline.id === id) setComparison(null);
  };

  const handleClear = async () => {
    await clearAllBaselines();
    setBaselines([]);
    setComparison(null);
  };

  return (
    <details className="workspace-section page-diff-section" data-surface-origin="panel" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>페이지 전·후 비교 (로컬 Diff)</summary>
      <p className="muted">현재 페이지의 본문·표를 로컬 기준점으로 저장하고 나중에 변경점을 LLM 호출 없이 비교합니다. 기본은 브라우저 세션 종료 시 자동 정리되며, 영구 고정한 항목만 로컬에 유지됩니다.</p>
      <div className="toolbar">
        <button type="button" className="primary" disabled={busy} onClick={() => void handleCapture()}>
          {busy ? "읽는 중…" : "현재 화면 기준점 저장"}
        </button>
        {baselines.length > 0 && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void handleClear()}>
            전체 삭제
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {baselines.length === 0 ? (
        <p className="muted">저장된 기준 스냅샷이 없습니다.</p>
      ) : (
        <ul className="page-diff-list">
          {baselines.map(item => (
            <li key={item.id} className="page-diff-item">
              <div className="page-diff-head">
                <strong title={item.title}>{item.title || item.url}</strong>
                <span className={`a2ui-badge ${item.persistent ? "tone-ai" : "tone-neutral"}`}>
                  {item.persistent ? "영구 고정" : "세션 보관"}
                </span>
              </div>
              <small className="muted">
                탭 #{item.tabId} · {new Date(item.capturedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} · 본문 {item.lines.length}줄 · 표 {item.tables.length}개
              </small>
              <div className="toolbar">
                <button type="button" disabled={busy} onClick={() => void handleCompare(item)}>현재 화면과 비교</button>
                <button type="button" className="quiet" disabled={busy} onClick={() => void handleTogglePin(item.id)}>
                  {item.persistent ? "세션 보관으로" : "영구 고정"}
                </button>
                <button type="button" className="quiet" disabled={busy} onClick={() => void handleDelete(item.id)}>삭제</button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {comparison && (
        <div className="page-diff-result">
          <div className="activity-stat-row">
            <StatCardView label="추가 줄" value={`+${comparison.result.addedLines.length}`} tone="success" />
            <StatCardView label="삭제 줄" value={`−${comparison.result.removedLines.length}`} tone="danger" />
            <StatCardView label="표 행 변경" value={`${comparison.result.tableChanges.length}건`} tone="accent" />
          </div>
          {comparison.result.unchanged ? (
            <CalloutWidget title="변경 없음" text="기준 스냅샷과 비교해 본문과 표에 변경된 내용이 없습니다." tone="success" />
          ) : (
            <>
              {comparison.result.tableChanges.length > 0 && (
                <InteractiveTable
                  title="변경된 표 행"
                  columns={["구분", "위치", "내용"]}
                  rows={comparison.result.tableChanges.map(r => [r[0] ?? "", r[1] ?? "", r.slice(2).join(" | ")])}
                />
              )}
              <pre className="a2ui-diff-body">
                {comparison.result.patch.split("\n").map((line, i) => {
                  const cls = line.startsWith("+") && !line.startsWith("+++")
                    ? "diff-add"
                    : line.startsWith("-") && !line.startsWith("---")
                      ? "diff-del"
                      : undefined;
                  return <span key={i} className={cls}>{line}{"\n"}</span>;
                })}
              </pre>
              {onAnalyzeDiff && (
                <div className="toolbar">
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      onAnalyzeDiff(
                        `다음 페이지 변경점(${comparison.baseline.title})을 분석해 핵심 변화와 주의할 점을 A2UI 카드로 요약해줘:\n\n\`\`\`diff\n${comparison.result.patch.slice(0, 6000)}\n\`\`\``,
                      )
                    }
                  >
                    이 변경점 에이전트에게 분석 요청
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
