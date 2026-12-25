import { useEffect, useState } from "react";
import { ScreenshotCompareWidget } from "./a2ui/widgets/InteractiveWidgets";
import {
  callAutomationBridge,
  missingRequiredVariables,
  type Playbook,
  type ReplayOutcome,
} from "./automation-types";

export type DebugSummary = {
  tabId: number | null;
  title?: string;
  url?: string;
  attached: boolean;
  recordingSince: string | null;
  complete?: boolean;
  errors: Array<{ level: string; text: string; at: string; url?: string; line?: number }>;
  failedRequests: Array<{ method: string; url: string; status: number | "failed" | "pending"; type: string }>;
  totalConsole: number;
  totalNetwork: number;
};

type QaRunResult = {
  title: string;
  url: string;
  beforeImg: string;
  afterImg: string;
  attached: boolean;
  errors: DebugSummary["errors"];
  failedRequests: DebugSummary["failedRequests"];
  playbookSummary?: string;
  passed: boolean;
};

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatErrorLogContext(summary: DebugSummary): string {
  const lines = [
    `[@에러로그] ${summary.title || ""} (${summary.url || ""})`,
    `콘솔 에러 ${summary.errors.length}건 (전체 로그 ${summary.totalConsole}건 · 헤더/본문 미수집):`,
  ];
  if (!summary.attached) {
    lines.push("- 디버거 미연결 상태(설정에서 고급 기능+신뢰 입력을 켜면 실시간 수집)");
  } else if (!summary.errors.length) {
    lines.push("- 기록된 콘솔 에러 없음");
  } else {
    for (const e of summary.errors.slice(-20)) {
      lines.push(`- [${e.level}] ${e.text}${e.url ? ` (${e.url}${e.line ? `:${e.line}` : ""})` : ""}`);
    }
  }
  return lines.join("\n");
}

export function formatFailedRequestsContext(summary: DebugSummary): string {
  const lines = [
    `[@실패요청] ${summary.title || ""} (${summary.url || ""})`,
    `실패/4xx/5xx 요청 ${summary.failedRequests.length}건 (전체 ${summary.totalNetwork}건 · 메서드·URL·상태코드만 수집):`,
  ];
  if (!summary.attached) {
    lines.push("- 디버거 미연결 상태(설정에서 고급 기능+신뢰 입력을 켜면 실시간 수집)");
  } else if (!summary.failedRequests.length) {
    lines.push("- 기록된 실패 요청 없음");
  } else {
    for (const r of summary.failedRequests.slice(-20)) {
      lines.push(`- ${r.method} ${r.url} -> ${String(r.status)} (${r.type})`);
    }
  }
  return lines.join("\n");
}

export function buildBugReportMarkdown(qa: QaRunResult): string {
  const verdict = !qa.attached
    ? "미수집 (디버거 미연결 — 콘솔/네트워크 검증 불가)"
    : qa.passed
      ? "PASS (에러 0건)"
      : "FAIL (에러/실패 요청 발견)";
  return [
    `# QA 검증 · 버그 리포트`,
    `- 페이지: ${qa.title} (${qa.url})`,
    `- 판정: ${verdict}`,
    ...(qa.playbookSummary ? [`- 실행한 플레이북: ${qa.playbookSummary}`] : []),
    "",
    `## 콘솔 에러 (${qa.errors.length}건)`,
    ...(qa.errors.length
      ? qa.errors.map(e => `- [${e.level}] ${e.text}${e.url ? ` (${e.url}${e.line ? `:${e.line}` : ""})` : ""}`)
      : ["- 없음"]),
    "",
    `## 실패 네트워크 요청 (${qa.failedRequests.length}건 · 헤더/본문 제외)`,
    ...(qa.failedRequests.length
      ? qa.failedRequests.map(r => `- \`${r.method}\` ${r.url} → **${String(r.status)}** (${r.type})`)
      : ["- 없음"]),
  ].join("\n");
}

export function buildBugReportHtml(qa: QaRunResult): string {
  const safeBefore = SAFE_DATA_IMAGE_RE.test(qa.beforeImg.trim()) ? escapeHtml(qa.beforeImg.trim()) : "";
  const safeAfter = SAFE_DATA_IMAGE_RE.test(qa.afterImg.trim()) ? escapeHtml(qa.afterImg.trim()) : "";
  const verdict = !qa.attached ? "UNVERIFIED (디버거 미연결)" : qa.passed ? "PASS" : "FAIL";
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>QA 버그 리포트</title><style>body{font-family:system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#1e293b}pre{background:#f1f5f9;padding:12px;border-radius:8px;overflow:auto}.shots{display:grid;grid-template-columns:1fr 1fr;gap:12px}img{max-width:100%;border:1px solid #cbd5e1;border-radius:8px}</style></head><body><h1>${escapeHtml(qa.title || "QA 버그 리포트")}</h1><p>${escapeHtml(qa.url)} · <strong>${escapeHtml(verdict)}</strong></p><pre>${escapeHtml(buildBugReportMarkdown(qa))}</pre>${safeBefore || safeAfter ? `<div class="shots">${safeBefore ? `<figure><figcaption>수정 전</figcaption><img src="${safeBefore}" alt="before"/></figure>` : ""}${safeAfter ? `<figure><figcaption>수정 후</figcaption><img src="${safeAfter}" alt="after"/></figure>` : ""}</div>` : ""}</body></html>`;
}

type Props = {
  playbooks: Playbook[];
  onAttachToChat: (text: string) => void;
};

export function QaLoopPanel({ playbooks, onAttachToChat }: Props) {
  const [summary, setSummary] = useState<DebugSummary | null>(null);
  const [playbookId, setPlaybookId] = useState("");
  const [running, setRunning] = useState(false);
  const [qaResult, setQaResult] = useState<QaRunResult | null>(null);
  const [error, setError] = useState("");

  const refresh = async () => {
    setError("");
    const res = await chrome.runtime.sendMessage({ kind: "debug-summary" }).catch(() => null);
    if (res?.ok && res.result) setSummary(res.result as DebugSummary);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const runQaLoop = async () => {
    if (running) return;
    setQaResult(null);
    const selectedPb = playbookId ? playbooks.find(p => p.id === playbookId) : undefined;
    if (playbookId && !selectedPb) {
      setError("선택한 플레이북이 변경됐습니다. 다시 선택하세요.");
      return;
    }
    if (selectedPb && missingRequiredVariables(selectedPb).length > 0) {
      setError(`선택한 플레이북 '${selectedPb.name}'에 필수/민감 변수가 있어 플레이북 탭에서 직접 실행해야 합니다.`);
      return;
    }
    setRunning(true);
    setError("");
    try {
      // Step 1: Capture before-image, mark reload timestamp, and wait for tab reload.
      const cap = await chrome.runtime.sendMessage({ kind: "qa-before-reload" });
      if (!cap?.ok) throw new Error(cap?.error?.message ?? "QA 새로고침·캡처에 실패했습니다.");
      const data = cap.result as DebugSummary & { beforeImg: string; sinceMs?: number };
      if (!data?.tabId) throw new Error("QA 대상 탭을 확인할 수 없습니다.");
      let playbookSummary: string | undefined;
      let pbOk = true;
      // Step 2: Run verification playbook (if selected) BEFORE taking after-image.
      if (playbookId) {
        const replay = await callAutomationBridge<ReplayOutcome>("playbook.run", {
          playbookId,
          unattended: false,
          tabId: data.tabId,
          variables: {},
        });
        playbookSummary = replay.summary;
        pbOk = replay.status === "ok";
      }
      // Step 3: Capture after-image and collect ONLY console/network records after reload (`sinceMs`).
      const afterRes = await chrome.runtime
        .sendMessage({ kind: "qa-after-capture", tabId: data.tabId, sinceMs: data.sinceMs })
        .catch(() => null);
      if (!afterRes?.ok) throw new Error(afterRes?.error?.message ?? "QA 후속 수집에 실패했습니다.");
      const finalSum = afterRes.result as DebugSummary & { afterImg?: string };
      if (!finalSum || finalSum.tabId !== data.tabId || !Array.isArray(finalSum.errors) || !Array.isArray(finalSum.failedRequests)) {
        throw new Error("같은 탭의 QA 결과를 확인할 수 없습니다.");
      }
      if (finalSum.complete === false) throw new Error("기록이 일부 누락되어 QA 결과를 확인할 수 없습니다. 다시 검증하세요.");
      setSummary(finalSum);
      const errors = finalSum.errors ?? [];
      const failedRequests = finalSum.failedRequests ?? [];
      const attached = data.attached === true && finalSum.attached === true;
      setQaResult({
        title: finalSum.title || data.title || "현재 탭",
        url: finalSum.url || data.url || "",
        beforeImg: data.beforeImg || "",
        afterImg: finalSum.afterImg || "",
        attached,
        errors,
        failedRequests,
        playbookSummary,
        passed: attached && pbOk && errors.length === 0 && failedRequests.length === 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="qa-loop-panel" aria-label="개발 · QA 라이브 디버깅 루프">
      <div className="section-heading">
        <h3>개발 · QA 라이브 디버깅 루프</h3>
        <button type="button" className="quiet" onClick={() => void refresh()}>새로 고침</button>
      </div>
      <p className="muted">
        기존 보안 경계(요청/응답 헤더·본문 비수집)를 유지한 채 작업 탭의 콘솔 에러와 4xx/5xx 실패 요청을 수집하고 수정 후 회귀를 검증합니다.
      </p>
      {error && <p className="error" role="alert">{error}</p>}

      {summary && (
        <div className="qa-summary-card">
          <p>
            <strong>에러 {summary.errors.length}건</strong> · <strong>실패 요청 {summary.failedRequests.length}건</strong>
            {!summary.attached && <span className="muted"> (디버거 미연결 — 설정에서 고급 기능+신뢰 입력을 켜면 실시간 수집됩니다)</span>}
          </p>
          <div className="domain-card-actions">
            <button type="button" onClick={() => onAttachToChat(formatErrorLogContext(summary))}>@에러로그 첨부</button>
            <button type="button" onClick={() => onAttachToChat(formatFailedRequestsContext(summary))}>@실패요청 첨부</button>
          </div>
        </div>
      )}

      <div className="auto-form-stack">
        <label>
          새로고침 후 재실행할 검증 플레이북 (선택)
          <select disabled={running} value={playbookId} onChange={e => setPlaybookId(e.target.value)}>
            <option value="">플레이북 없이 새로고침 + 에러 0건 확인만</option>
            {playbooks.map(pb => (
              <option key={pb.id} value={pb.id}>{pb.name}</option>
            ))}
          </select>
        </label>
        <button type="button" className="primary" disabled={running} onClick={() => void runQaLoop()}>
          {running ? "QA 재검증 실행 중…" : "수정 후 QA 재검증 실행"}
        </button>
      </div>

      {qaResult && (
        <div className="qa-result-box">
          <p className={!qaResult.attached ? "notice" : qaResult.passed ? "notice" : "error"} role="status">
            {!qaResult.attached
              ? "미수집 · 디버거가 연결되지 않아 콘솔/네트워크 에러를 검증할 수 없습니다 (설정에서 고급 기능+신뢰 입력 활성화 필요)"
              : qaResult.passed
                ? "PASS · 콘솔 에러 및 실패 요청 0건"
                : `FAIL · 에러 ${qaResult.errors.length}건, 실패 요청 ${qaResult.failedRequests.length}건`}
            {qaResult.playbookSummary ? ` · ${qaResult.playbookSummary}` : ""}
          </p>
          {qaResult.beforeImg && qaResult.afterImg && (
            <ScreenshotCompareWidget
              title="수정 전 / 후 화면 비교"
              before={{ src: qaResult.beforeImg, label: "수정 전" }}
              after={{ src: qaResult.afterImg, label: "수정 후" }}
            />
          )}
          <div className="domain-card-actions">
            <button type="button" onClick={() => downloadFile("qa-bug-report.md", buildBugReportMarkdown(qaResult), "text/markdown;charset=utf-8")}>
              버그 리포트 MD
            </button>
            <button type="button" onClick={() => downloadFile("qa-bug-report.html", buildBugReportHtml(qaResult), "text/html;charset=utf-8")}>
              버그 리포트 HTML
            </button>
            <button type="button" onClick={() => onAttachToChat(buildBugReportMarkdown(qaResult))}>
              대화에 분석 요청
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
