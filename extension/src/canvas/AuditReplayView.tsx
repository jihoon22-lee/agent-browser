import { useEffect, useState } from "react";
import { callAutomationBridge, type AuditRun, type AuditSummary } from "../sidepanel/automation-types";

const SAFE_THUMB_RE = /^data:image\/(?:png|jpeg|webp);base64,/i;

function formatTime(ms: number): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AuditReplayView({ auditId }: { auditId: string }) {
  const [runs, setRuns] = useState<AuditSummary[]>([]);
  const [selectedId, setSelectedId] = useState(auditId);
  const [run, setRun] = useState<AuditRun | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    void callAutomationBridge<{ runs: AuditSummary[] }>("audit.list", { summary: true })
      .then(res => {
        if (!live) return;
        const list = res.runs ?? [];
        setRuns(list);
        const id = selectedId || list[0]?.id || "";
        if (id && id !== selectedId) setSelectedId(id);
        if (!id) setLoading(false);
      })
      .catch(err => {
        if (live) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    let live = true;
    setLoading(true);
    setRun(null);
    setError("");
    void callAutomationBridge<{ run: AuditRun | null }>("audit.get", { id: selectedId })
      .then(res => {
        if (!live) return;
        setRun(res.run ?? null);
        setStepIdx(0);
        setLoading(false);
      })
      .catch(err => {
        if (live) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => { live = false; };
  }, [selectedId]);

  const steps = run?.steps ?? [];
  const activeStep = steps[Math.min(stepIdx, Math.max(0, steps.length - 1))];

  const exportMarkdown = () => {
    if (!run) return;
    const lines = [
      `# 감사 리플레이: ${run.title}`,
      `- 상태: ${run.status} (${run.source})`,
      `- 시작: ${formatTime(run.startedAt)} / 종료: ${formatTime(run.finishedAt)}`,
      `- 요약: ${run.summary}`,
      "",
      "## 단계별 기록",
      ...run.steps.map(
        s => `- [${s.index}] (${s.kind}) ${s.tool} ${s.target} — ${s.outcome}${s.diffSummary ? ` · ${s.diffSummary}` : ""}`,
      ),
    ];
    downloadText(`${run.id}-audit.md`, lines.join("\n"), "text/markdown;charset=utf-8");
  };

  return (
    <section className="audit-replay-root" aria-label="시각 감사 리플레이">
      <div className="canvas-toolbar">
        <label className="canvas-select-label">
          감사 이력 선택
          <select value={selectedId} onChange={e => setSelectedId(e.target.value)}>
            {runs.map(r => (
              <option key={r.id} value={r.id}>
                [{r.status}] {r.title} · {formatTime(r.finishedAt)}
              </option>
            ))}
          </select>
        </label>
        {run && (
          <div className="canvas-toolbar-actions">
            <button type="button" onClick={exportMarkdown}>Markdown 내보내기</button>
            <button
              type="button"
              onClick={() => downloadText(`${run.id}-audit.json`, JSON.stringify(run, null, 2), "application/json")}
            >
              JSON 내보내기
            </button>
          </div>
        )}
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {loading && <p className="muted">감사 이력을 불러오는 중…</p>}
      {!loading && !run && (
        <div className="canvas-empty">
          <h2>저장된 감사 이력이 없습니다</h2>
          <p className="muted">플레이북 재실행, 예약 작업, 배치 작업이 실행되면 쓰기·전환·실패 시점이 자동으로 기록됩니다 (최근 50회 · 7일 · 100MB 보관).</p>
        </div>
      )}

      {run && (
        <div className="audit-replay-body">
          <div className="audit-summary-bar">
            <strong>{run.title}</strong>
            <span className={`status-pill ${run.status === "ok" ? "" : "busy"}`}>{run.status}</span>
            <span className="muted">출처: {run.source} · {Math.max(0, run.finishedAt - run.startedAt)}ms · 주요 단계 {steps.length}건</span>
            <p>{run.summary}</p>
          </div>

          {steps.length > 0 ? (
            <>
              <div className="audit-scrubber">
                <button type="button" disabled={stepIdx <= 0} onClick={() => setStepIdx(i => Math.max(0, i - 1))}>이전</button>
                <input
                  type="range"
                  aria-label="감사 타임라인 위치"
                  min={0}
                  max={Math.max(0, steps.length - 1)}
                  value={Math.min(stepIdx, Math.max(0, steps.length - 1))}
                  onChange={e => setStepIdx(Number(e.target.value))}
                />
                <span>{stepIdx + 1} / {steps.length}</span>
                <button type="button" disabled={stepIdx >= steps.length - 1} onClick={() => setStepIdx(i => Math.min(steps.length - 1, i + 1))}>다음</button>
              </div>

              <div className="audit-split">
                <ol className="audit-step-list">
                  {steps.map((s, idx) => (
                    <li key={`${s.index}-${idx}`}>
                      <button
                        type="button"
                        className={`audit-step-btn ${idx === stepIdx ? "active" : ""}`}
                        onClick={() => setStepIdx(idx)}
                      >
                        <span className="audit-step-badge">{s.kind}</span>
                        <strong>{s.tool}</strong>
                        <span className="muted">{s.target || s.url || "-"}</span>
                        <span className={s.outcome === "ok" ? "outcome" : "outcome failed"}>{s.outcome}</span>
                      </button>
                    </li>
                  ))}
                </ol>

                {activeStep && (
                  <div className="audit-detail-card">
                    <h3>단계 #{activeStep.index} · {activeStep.tool} ({activeStep.outcome})</h3>
                    <p className="muted">{formatTime(activeStep.atMs)}{activeStep.url ? ` · ${activeStep.url}` : ""}</p>
                    {activeStep.target && <p><strong>대상:</strong> {activeStep.target}</p>}
                    {activeStep.diffSummary && (
                      <div className="audit-diff-box">
                        <strong>변경 · 결과 요약</strong>
                        <pre>{activeStep.diffSummary}</pre>
                      </div>
                    )}
                    {activeStep.paramsRedacted !== undefined && (
                      <div className="audit-params-box">
                        <strong>실행 파라미터 (비밀정보 마스킹됨)</strong>
                        <pre>{JSON.stringify(activeStep.paramsRedacted, null, 2)}</pre>
                      </div>
                    )}
                    {activeStep.thumbnailDataUrl && SAFE_THUMB_RE.test(activeStep.thumbnailDataUrl) && (
                      <figure className="audit-thumb-figure">
                        <img src={activeStep.thumbnailDataUrl} alt={`단계 ${activeStep.index} 캡처`} />
                        <figcaption className="muted">쓰기/전환 시점 경량 썸네일</figcaption>
                      </figure>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <p className="muted">이 실행에는 기록된 쓰기·전환·실패 단계가 없습니다.</p>
          )}
        </div>
      )}
    </section>
  );
}
