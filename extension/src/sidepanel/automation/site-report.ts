// What a page check found, as a report to keep or to hand to someone.
import type { DebugSummary } from "../qa-context";

export type CheckResult = Pick<DebugSummary, "attached" | "errors" | "failedRequests"> & {
  title: string; url: string; before: string; after: string;
  /** The playbook that ran after the reload, and whether it got through. */
  played?: { name: string; summary: string; ok: boolean };
};

/** Nothing recorded is not the same as nothing wrong. */
export function verdict({ attached, played, errors, failedRequests }: CheckResult): { ok?: boolean; text: string } {
  const wrong = [...(played && !played.ok ? ["플레이북을 끝내지 못함"] : []), ...(errors.length ? [`오류 ${errors.length}건`] : []), ...(failedRequests.length ? [`실패한 요청 ${failedRequests.length}건`] : [])];
  if (wrong.length) return { ok: false, text: `문제 있음: ${wrong.join(", ")}` };
  return attached ? { ok: true, text: "문제 없음" } : { text: "확인하지 못함: 정밀 조작이 꺼져 있어 오류를 모으지 못했습니다." };
}

export function reportMarkdown(result: CheckResult): string {
  const { errors, failedRequests, played } = result;
  return [
    "# 화면 점검 결과",
    `- 페이지: ${result.title} (${result.url})`,
    `- 결과: ${verdict(result).text}`,
    ...(played ? [`- 실행한 플레이북: ${played.name} (${played.summary})`] : []),
    "",
    `## 콘솔 오류 ${errors.length}건`,
    ...(errors.length ? errors.map(e => `- [${e.level}] ${e.text}${e.url ? ` (${e.url}${e.line ? `:${e.line}` : ""})` : ""}`) : ["- 없음"]),
    "",
    `## 실패한 요청 ${failedRequests.length}건 (헤더와 본문은 모으지 않음)`,
    ...(failedRequests.length ? failedRequests.map(r => `- \`${r.method}\` ${r.url} → **${String(r.status)}** (${r.type})`) : ["- 없음"]),
  ].join("\n");
}

const IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const escapeHtml = (raw: string) => raw.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

export function reportHtml(result: CheckResult): string {
  const shots = ([["새로 고치기 전", result.before], ["새로 고친 뒤", result.after]] as const).filter(([, src]) => IMAGE.test(src.trim()))
    .map(([label, src]) => `<figure><figcaption>${label}</figcaption><img src="${src.trim()}" alt="${label}"></figure>`).join("");
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>화면 점검 결과</title><style>body{font-family:system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#1e293b}pre{background:#f1f5f9;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap}.shots{display:grid;grid-template-columns:1fr 1fr;gap:12px}figure{margin:0}img{max-width:100%;border:1px solid #cbd5e1;border-radius:8px}</style></head><body><h1>${escapeHtml(result.title || "화면 점검 결과")}</h1><p>${escapeHtml(result.url)} · <strong>${escapeHtml(verdict(result).text)}</strong></p><pre>${escapeHtml(reportMarkdown(result))}</pre>${shots && `<div class="shots">${shots}</div>`}</body></html>`;
}
