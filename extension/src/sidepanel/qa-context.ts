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
