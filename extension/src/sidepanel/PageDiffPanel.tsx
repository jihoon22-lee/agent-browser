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
  onWatch,
}: {
  targetTabId?: number | null;
  onAnalyzeDiff?: (prompt: string) => void;
  onWatch?: (page: Pick<PageBaseline, "url" | "title">) => void;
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
      throw new Error(res?.error?.message ?? "지금 화면을 읽지 못했습니다.");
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
      setError(e instanceof Error ? e.message : "화면을 기억하지 못했습니다.");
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
      setError(e instanceof Error ? e.message : "화면을 비교하지 못했습니다.");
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
      <summary>페이지 전·후 비교</summary>
      <p className="muted">지금 화면의 글과 표를 기억해 두고 나중에 무엇이 바뀌었는지 비교합니다. 모델은 쓰지 않습니다. 기억한 화면은 브라우저를 닫으면 지워지고, 계속 보관을 누른 것만 남습니다.</p>
      <div className="toolbar">
        <button type="button" className="primary" disabled={busy} onClick={() => void handleCapture()}>
          {busy ? "읽는 중…" : "지금 화면 기억하기"}
        </button>
        {baselines.length > 0 && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void handleClear()}>
            모두 지우기
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {baselines.length === 0 ? (
        <p className="muted">기억해 둔 화면이 없습니다.</p>
      ) : (
        <ul className="page-diff-list">
          {baselines.map(item => (
            <li key={item.id} className="page-diff-item">
              <div className="page-diff-head">
                <strong title={item.title}>{item.title || item.url}</strong>
                <span className={`a2ui-badge ${item.persistent ? "tone-ai" : "tone-neutral"}`}>
                  {item.persistent ? "계속 보관" : "브라우저를 닫을 때까지"}
                </span>
              </div>
              <small className="muted">
                {new Date(item.capturedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} · 본문 {item.lines.length}줄 · 표 {item.tables.length}개
              </small>
              <div className="toolbar">
                <button type="button" disabled={busy} onClick={() => void handleCompare(item)}>현재 화면과 비교</button>
                {onWatch && <button type="button" onClick={() => onWatch({ url: item.url, title: item.title })}>바뀌면 알림 받기</button>}
                <button type="button" className="quiet" disabled={busy} onClick={() => void handleTogglePin(item.id)}>
                  {item.persistent ? "계속 보관 끄기" : "계속 보관"}
                </button>
                <button type="button" className="quiet" disabled={busy} onClick={() => void handleDelete(item.id)}>지우기</button>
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
            <CalloutWidget title="변경 없음" text="기억해 둔 화면과 글·표가 같습니다." tone="success" />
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
                        `다음 페이지 변경점(${comparison.baseline.title})에서 핵심 변화와 주의할 점을 요약해 주세요:\n\n\`\`\`diff\n${comparison.result.patch.slice(0, 6000)}\n\`\`\``,
                      )
                    }
                  >
                    에이전트에게 분석 요청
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
