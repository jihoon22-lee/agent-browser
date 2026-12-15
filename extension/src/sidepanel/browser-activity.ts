import { ERROR_CODES } from "../protocol/errors";
import { nestedToolCalls, toolLabel } from "./tool-names";
import { toolOutcome, type Data, type UiMessage } from "./workbench-state";

export type StepState = "verified" | "reported" | "failed" | "unknown" | "skipped" | "pending";
type Step = { label: string; step?: number };
export type Issue = Step & { key: string; code: string; unknown: boolean; last?: Step; manualReload?: boolean };
export type Activity = {
  calls: number; verified: number; failed: number; unknown: number; rechecked: number;
  measured: number; totalMs: number; waits: number; measuredWaits: number; waitMs: number;
  errors: Record<string, number>; issue?: Issue;
};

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
  const totals: Activity = { calls:0, verified:0, failed:0, unknown:0, rechecked:0, measured:0, totalMs:0, waits:0, measuredWaits:0, waitMs:0, errors:{} };
  if (!sessionId) return totals;
  let last: Step | undefined, lastOperation: string | undefined, turnStart = 0;
  let unresolved: { operation?: string; name: string; rechecked: boolean } | undefined;
  function count(key:string, tool:unknown, state:Data) {
    const name = browserName(tool);
    if (!name || !toolLabel(name) || !["completed","error","interrupted","failed"].includes(state.status)) return;
    totals.calls++;
    const waiting = name === "browser_wait", {start,end} = state.time ?? {};
    if (waiting) totals.waits++;
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      totals.measured++;
      totals.totalMs += end - start;
      if (waiting) { totals.measuredWaits++; totals.waitMs += end - start; }
    }
    const result = reportedOutcome(state);
    let code = problem(result, state.status === "failed" ? "error" : state.status);
    const operation = typeof result?.operationId === "string" ? result.operationId : undefined;
    const steps = name === "browser_batch" && Array.isArray(result?.data?.steps) ? result.data.steps : undefined;
    let confirmed = false, manualReload = needsReload(result);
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
        manualReload ||= needsReload(entry);
        if (verdict === "unknown" && code !== "EXECUTION_UNKNOWN") code = "실행 불확실";
        else code ??= problem(entry);
      }
    }
    if (code) {
      const unknown = isUncertain(code);
      totals.failed++;
      if (unknown) totals.unknown++;
      totals.errors[code] = (totals.errors[code] ?? 0) + 1;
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
  return totals;
}
