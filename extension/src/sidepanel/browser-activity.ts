import { ERROR_CODES } from "../protocol/errors";
import { nestedToolCalls, toolLabel } from "./tool-names";
import { toolOutcome, type Data, type UiMessage } from "./workbench-state";

export type StepState = "verified" | "reported" | "failed" | "unknown" | "skipped" | "pending";
type Step = { label: string; step?: number };
export type Issue = Step & { key: string; code: string; unknown: boolean; last?: Step; manualReload?: boolean; answered?: boolean };
type Latency = { measured: number; p50Ms: number | null; p95Ms: number | null };
export type ToolMetric = Latency & { calls: number; failed: number; totalMs: number };

/** Use the same nearest-rank convention as the browser metrics collector. */
function latency(samples: number[]): Latency {
  samples.sort((a,b) => a - b);
  const at = (p: number) => samples.length ? Math.round(samples[Math.ceil(samples.length * p) - 1]!) : null;
  return {measured:samples.length, p50Ms:at(.5), p95Ms:at(.95)};
}
export type Activity = {
  calls: number; verified: number; failed: number; unknown: number; rechecked: number;
  measured: number; totalMs: number; waits: number; measuredWaits: number; waitMs: number;
  latency: {calls: Latency; waits: Latency};
  errors: Record<string, number>; byTool: Record<string, ToolMetric>; causes: Record<string, number>; issue?: Issue;
};

/** Classifies a failed outcome into a stable bottleneck bucket using only protocol error codes and fixed metadata. */
function classifyCause(code: string, result: Data | null): string {
  if (isUncertain(code)) return "실행 불확실";
  if (result?.error?.details?.coveredBy) return "가림(오버레이)";
  if (code === "ELEMENT_NOT_FOUND") return "대상 없음";
  if (code === "STALE_ELEMENT") return "오래된 참조";
  if (code === "TIMEOUT" || code === "검증 불일치") return "조건·대기 미충족";
  if (code === "ELEMENT_NOT_INTERACTABLE") return "상호작용 불가";
  return "기타 오류";
}

/** Local-only masked diagnostic bundle (strictly aggregate counters & durations; zero URLs, tokens, or page content). */
export function maskedDiagnosticBundle(
  activity: Activity,
  opts: { sessionId: string; apiVersion?: string; tokens?: number; wholeSession: boolean; exportedAt?: string },
) {
  const sid = opts.sessionId ? "masked" : "none";
  const tools = Object.entries(activity.byTool)
    .map(([tool, m]) => ({
      tool,
      calls: m.calls,
      failed: m.failed,
      failRatePct: m.calls ? Math.round((m.failed / m.calls) * 1000) / 10 : 0,
      totalMs: Math.round(m.totalMs),
      avgMs: m.measured ? Math.round(m.totalMs / m.measured) : null,
      measured: m.measured, p50Ms: m.p50Ms, p95Ms: m.p95Ms,
    }))
    .sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls);
  return {
    schema: "agent-browser-local-diagnostics/v1",
    exportedAt: opts.exportedAt ?? new Date().toISOString(),
    redacted: true,
    sessionRef: sid,
    apiVersion: opts.apiVersion === "v2" ? "v2" : "unknown",
    summary: {
      calls: activity.calls,
      verified: activity.verified,
      failed: activity.failed,
      failRatePct: activity.calls ? Math.round((activity.failed / activity.calls) * 1000) / 10 : 0,
      unknown: activity.unknown,
      rechecked: activity.rechecked,
      measuredCalls: activity.measured,
      latency: activity.latency,
      totalMs: Math.round(activity.totalMs),
      waits: activity.waits,
      waitMs: Math.round(activity.waitMs),
      tokens: opts.tokens ?? null,
      wholeSessionTokens: opts.wholeSession,
    },
    causes: activity.causes,
    errors: activity.errors,
    byTool: tools,
  };
}

export function formatDiagnosticMarkdown(
  activity: Activity,
  opts: { sessionId: string; apiVersion?: string; tokens?: number; wholeSession: boolean; exportedAt?: string },
): string {
  const b = maskedDiagnosticBundle(activity, opts);
  const lines = [
    "# AgentBrowser 로컬 작업 진단 보고서",
    "",
    `- 내보낸 시각: ${b.exportedAt}`,
    `- 세션 참조(마스킹): \`${b.sessionRef}\` · API: \`${b.apiVersion}\``,
    `- 개인정보·URL·페이지 원문·입력값은 포함하지 않습니다.`,
    "",
    "## 요약",
    "",
    "| 지표 | 수치 |",
    "| --- | ---: |",
    `| 브라우저 호출 | ${b.summary.calls}회 |`,
    `| 조건 검증 | ${b.summary.verified}건 |`,
    `| 실패·중단 | ${b.summary.failed}회 (${b.summary.failRatePct}%) |`,
    `| 실행 불확실 | ${b.summary.unknown}회 |`,
    `| 실패 후 재확인 | ${b.summary.rechecked}회 |`,
    `| 호출 시간 합계 | ${b.summary.totalMs}ms (${b.summary.measuredCalls}/${b.summary.calls}회 측정) |`,
    `| 조건 대기 합계 | ${b.summary.waitMs}ms (${b.summary.waits}회) |`,
    `| 호출 p50 / p95 (ms) | ${b.summary.latency.calls.p50Ms ?? "-"} / ${b.summary.latency.calls.p95Ms ?? "-"} |`,
    `| 대기 p50 / p95 (ms) | ${b.summary.latency.waits.p50Ms ?? "-"} / ${b.summary.latency.waits.p95Ms ?? "-"} |`,
    `| 토큰 | ${b.summary.tokens ?? "정보 없음"} |`,
  ];
  const causeEntries = Object.entries(b.causes).sort((a, c) => c[1] - a[1]);
  if (causeEntries.length) {
    lines.push("", "## 실패 원인 분류", "", "| 원인 | 건수 |", "| --- | ---: |");
    for (const [k, v] of causeEntries) lines.push(`| ${k} | ${v} |`);
  }
  if (b.byTool.length) {
    lines.push("", "## 도구별 호출 · 지연 · 실패", "", "| 도구 | 호출 | 실패 | 실패율 | 총 시간(ms) | 평균(ms) | p50(ms) | p95(ms) |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const t of b.byTool) {
      lines.push(`| ${t.tool} | ${t.calls} | ${t.failed} | ${t.failRatePct}% | ${t.totalMs} | ${t.avgMs ?? "-"} | ${t.p50Ms ?? "-"} | ${t.p95Ms ?? "-"} |`);
    }
  }
  return lines.join("\n") + "\n";
}

export function reportedOutcome(state: Data) {
  // v2 sometimes supplies a generic error.message and puts the Bridge response in content.
  const candidates = state.status === "error" ? [state.error,state.output] : [state.output,state.error];
  return toolOutcome(candidates[0]) ?? toolOutcome(candidates[1]);
}

const needsReload = (result:Data|null) => result?.verified?.inputRecoveryRequired === true || result?.error?.details?.inputRecoveryRequired === true;
const isUncertain = (issue:string) => issue === "EXECUTION_UNKNOWN" || issue === "실행 불확실";

export function problem(result: Data | null, status?: string): string | undefined {
  const v = result?.verified, code = result?.error?.code;
  if (result?.executed === "unknown" || code === "EXECUTION_UNKNOWN") return "EXECUTION_UNKNOWN";
  if (status === "interrupted" || v?.incomplete === true || v?.gestureIncomplete === true || v?.inputRecoveryUnknown === true || needsReload(result)) return "실행 불확실";
  if (v?.matches === false || v?.expectationMet === false || v?.stopped === "verificationMismatch") return "검증 불일치";
  if (result?.ok === false || status === "error") return ERROR_CODES.includes(code) ? code : "도구 오류";
  if (v?.stopped || v?.completed < v?.total || v?.dialogPending === true) return "일부 중단";
  return undefined;
}

function stepState(result: Data): StepState {
  const issue = problem(result);
  if (issue) return isUncertain(issue) ? "unknown" : "failed";
  const v = result.verified;
  if (result.ok && (v?.matches === true || v?.expectationMet === true || (typeof v?.met === "string" && v.met.length > 0))) return "verified";
  return "reported";
}

/** completed counts attempts, including a failed last step. No result is not proof of a skipped step. */
export function batchSteps(result: Data | null, count: number): StepState[] {
  const steps = Array.isArray(result?.data?.steps) ? result.data.steps : [];
  const attempted = result?.verified?.completed ?? result?.data?.completedSteps ?? (steps.length || undefined);
  return Array.from({length:count}, (_,i) => {
    if (result?.error?.code === "INVALID_PARAMS" && attempted === undefined) return "skipped";
    if (Number.isInteger(attempted) && i >= attempted) return "skipped";
    if (steps[i]) return stepState(steps[i]);
    if (i + 1 === attempted && result?.ok === false) return stepState(result);
    return i < attempted ? "reported" : "pending";
  });
}

const browserName = (tool: unknown) => typeof tool === "string" ? /(?:^|[._])(browser_[a-z]+)$/.exec(tool)?.[1] : undefined;
const label = (name: string | undefined) => toolLabel(name) ?? "브라우저 작업";

/** Only counters, protocol codes and fixed tool labels leave this function. Never store page data or tool inputs. */
export function sessionActivity(messages: UiMessage[], sessionId: string): Activity {
  const totals: Activity = { calls:0, verified:0, failed:0, unknown:0, rechecked:0, measured:0, totalMs:0, waits:0, measuredWaits:0, waitMs:0, errors:{}, byTool:{}, causes:{}, latency:{calls:latency([]), waits:latency([])} };
  if (!sessionId) return totals;
  const timings: Record<string,number[]> = {};
  let last: Step | undefined, lastOperation: string | undefined, turnStart = 0;
  let unresolved: { operation?: string; name: string; rechecked: boolean } | undefined;
  function count(key:string, tool:unknown, state:Data) {
    const name = browserName(tool);
    if (!name || !toolLabel(name) || !["completed","error","interrupted","failed"].includes(state.status)) return;
    totals.calls++;
    const toolStat = (totals.byTool[name] ??= { calls: 0, failed: 0, totalMs: 0, ...latency([]) });
    toolStat.calls++;
    const waiting = name === "browser_wait", {start,end} = state.time ?? {};
    if (waiting) totals.waits++;
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start && Number.isFinite(end - start)) {
      const elapsed = end - start;
      (timings[name] ??= []).push(elapsed);
      totals.measured++;
      totals.totalMs += elapsed;
      toolStat.measured++;
      toolStat.totalMs += elapsed;
      if (waiting) { totals.measuredWaits++; totals.waitMs += elapsed; }
    }
    const result = reportedOutcome(state);
    let code = problem(result, state.status === "failed" ? "error" : state.status);
    const operation = typeof result?.operationId === "string" ? result.operationId : undefined;
    const steps = name === "browser_batch" && Array.isArray(result?.data?.steps) ? result.data.steps : undefined;
    let confirmed = false, manualReload = needsReload(result);
    let failedResult = result;
    let failedAt: Step = { label:label(name) };
    for (const [index,entry] of (steps ?? [result]).entries()) {
      if (!entry || typeof entry !== "object") continue;
      const current = steps ? {label:label(browserName(entry.tool)),step:index+1} : failedAt;
      const verdict = stepState(entry);
      if (verdict === "verified" && (steps || !code)) {
        totals.verified++;
        last = current;
        lastOperation = operation;
        confirmed = true;
      } else if (verdict === "failed" || verdict === "unknown") {
        failedAt = current;
        failedResult = entry;
        manualReload ||= needsReload(entry);
        if (verdict === "unknown" && code !== "EXECUTION_UNKNOWN") code = "실행 불확실";
        else code ??= problem(entry);
      }
    }
    if (code) {
      const unknown = isUncertain(code);
      totals.failed++;
      toolStat.failed++;
      if (unknown) totals.unknown++;
      totals.errors[code] = (totals.errors[code] ?? 0) + 1;
      const cause = classifyCause(code, failedResult);
      totals.causes[cause] = (totals.causes[cause] ?? 0) + 1;
      // A failed follow-up read cannot settle an earlier write. Keep the
      // strongest warning in this turn, even if a later check succeeds.
      if (!totals.issue?.unknown || (unknown && (!totals.issue.manualReload || manualReload))) {
        totals.issue = {...failedAt,key,code,unknown,...(manualReload ? {manualReload} : {}),...(last && operation && lastOperation === operation ? {last} : {})};
      }
      unresolved = {operation,name,rechecked:false};
    } else if (operation && unresolved?.operation === operation && result?.ok && (confirmed || name === "browser_snapshot")) {
      // A fresh read is a recheck, not evidence that an interrupted write succeeded.
      if (!unresolved.rechecked) totals.rechecked++;
      unresolved.rechecked = true;
      if (confirmed && name === unresolved.name && !steps && !totals.issue?.unknown) {
        unresolved = undefined;
        delete totals.issue;
      }
    }
  }
  for (const {info,parts} of messages) {
    if (info.sessionID !== sessionId) continue;
    if (info.role === "user") { turnStart = totals.calls; last = undefined; unresolved = undefined; delete totals.issue; continue; }
    if (info.role !== "assistant") continue;
    const calls = new Map<string,Data>();
    for (const [i,part] of parts.entries()) {
      if (part.type !== "tool" || (part.sessionID && part.sessionID !== sessionId)) continue;
      calls.set(String(part.callID ?? part.id ?? i),part);
    }
    for (const [id,part] of calls) {
      const key = JSON.stringify([info.id,id]);
      if (part.tool === "execute") {
        nestedToolCalls(part.state).forEach((call,i) => count(key + "-" + i,call.tool,{status:call.status}));
      } else if (part.state) count(key,part.tool,part.state);
    }
    if (totals.calls > turnStart && !totals.issue && (info.error || ["failed","interrupted"].includes(info.turnIdle?.outcome))) {
      totals.issue = {key:JSON.stringify([info.id,"end"]), label:"에이전트", code:"응답 중단", unknown:false, last};
    }
  }
  // A known failure the agent went on to answer about needs no second look; an uncertain or broken-off one does.
  const end = messages.at(-1), said = end?.parts.filter(part => part.type === "tool" || (part.type === "text" && String(part.text ?? "").trim())).at(-1);
  if (totals.issue && !totals.issue.unknown && !totals.issue.manualReload && end?.info.role === "assistant" && !end.info.error
    && !["failed","interrupted"].includes(end.info.turnIdle?.outcome) && said?.type === "text") totals.issue.answered = true;
  totals.latency.calls = latency(Object.values(timings).flat());
  for (const [name, samples] of Object.entries(timings)) {
    const distribution = latency(samples);
    Object.assign(totals.byTool[name]!, distribution);
    if (name === "browser_wait") totals.latency.waits = distribution;
  }
  return totals;
}
