import { memo, useEffect, useState, type ReactNode } from "react";
import { SafeMarkdown, safeLink } from "./SafeMarkdown";
import { batchSteps, problem, reportedOutcome } from "./browser-activity";
import { download, type Data, type UiMessage } from "./workbench-state";
import { nestedToolCalls, targetText, toolLabel } from "./tool-names";
import { CopyButton } from "./CopyButton";
import { AlertIcon, CheckIcon, SparkleIcon, StepsIcon } from "./Icons";
import { ImagePreview, InteractiveTable } from "./RichResultViewers";
import type { A2uiActionEvent, A2uiActionResult } from "./a2ui/action";
import { FormCard } from "./a2ui/FormCard";
import { ConfirmationCard, isBrowserConfirmation } from "./BrowserConfirmation";

function ChoiceQuestionCard({ request, onReply }: { request: Data; onReply: (request: Data, answers?: string[][]) => Promise<void> }) {
  const [answers, setAnswers] = useState<string[][]>(() => (request.questions ?? []).map(() => []));
  const [custom, setCustom] = useState<string[]>(() => (request.questions ?? []).map(() => "")), [busy, setBusy] = useState(false);
  const submit = async (reject = false) => { if (busy) return; setBusy(true); try { await onReply(request, reject ? undefined : answers.map((answer, i) => custom[i]?.trim() ? [...answer, custom[i]!.trim()] : answer)); } finally { setBusy(false); } };
  return <article className="request-card" aria-label="질문"><h3><SparkleIcon size={14} /> 답변이 필요합니다</h3>{(request.questions ?? []).map((question: Data, index: number) => <fieldset key={index} disabled={busy}><legend>{question.header}</legend><p>{question.question}</p>
    {(question.options ?? []).map((option: Data) => <label className="choice" key={option.label}><input type={question.multiple ? "checkbox" : "radio"} name={`${request.id}-${index}`} checked={answers[index]?.includes(option.label) ?? false} onChange={event => { setAnswers(previous => previous.map((value, i) => i !== index ? value : question.multiple ? event.target.checked ? [...value, option.label] : value.filter(item => item !== option.label) : [option.label])); if (!question.multiple) setCustom(previous => previous.map((value, i) => i === index ? "" : value)); }} /><span>{option.label}{option.description && <small>{option.description}</small>}</span></label>)}
    {question.custom !== false && <label>직접 답변<input value={custom[index] ?? ""} onChange={event => { setCustom(previous => previous.map((value, i) => i === index ? event.target.value : value)); if (!question.multiple) setAnswers(previous => previous.map((value, i) => i === index ? [] : value)); }} /></label>}
  </fieldset>)}<div className="toolbar"><button className="primary" disabled={busy || answers.some((answer, i) => !answer.length && !custom[i]?.trim())} onClick={() => void submit()}>답변 제출</button><button disabled={busy} onClick={() => void submit(true)}>질문 취소</button></div></article>;
}
export function QuestionCard({ request, onReply, onReplyForm }: { request: Data; onReply: (request: Data, answers?: string[][]) => Promise<void>; onReplyForm?: (request: Data, answer: Record<string, unknown> | null) => Promise<void> }) {
  if (request.kind === "form" && Array.isArray(request.fields)) {
    const reply = (req: Data, answer: Record<string, unknown> | null) => (onReplyForm ? onReplyForm(req, answer) : onReply(req, answer === null ? undefined : []));
    return isBrowserConfirmation(request) ? <ConfirmationCard request={request} onReplyForm={reply} /> : <FormCard request={request} onReplyForm={reply} />;
  }
  return <ChoiceQuestionCard request={request} onReply={onReply} />;
}
export type PermissionOrigin = { tool?: string; detail?: string; callID?: string };
/**
 * The tool call that asked for a permission. v2 names it in `source` ({type:"tool", messageID, id});
 * v1 in `tool` ({messageID, callID}). Neither names an MCP server or command apart from the tool itself,
 * so only the loaded tool part's name and its target are shown; an unloaded call is named by its ID.
 */
export function permissionOrigin(request: Data, messages: UiMessage[]): PermissionOrigin | undefined {
  const source = request.source?.type === "tool" ? { messageID: request.source.messageID, callID: request.source.id } : request.tool && typeof request.tool === "object" ? { messageID: request.tool.messageID, callID: request.tool.callID } : undefined;
  if (typeof source?.callID !== "string" || !source.callID) return undefined;
  const message = messages.find(item => item.info.id === source.messageID);
  const part = message?.parts.find(item => item.type === "tool" && (item.callID === source.callID || item.id === source.callID));
  if (!part) return { callID: source.callID };
  const input = part.state?.input && typeof part.state.input === "object" ? part.state.input as Data : {};
  const target = ["command", "url", "filePath", "path", "pattern", "query"].map(key => input[key]).find(value => typeof value === "string" && value.trim());
  return { tool: String(part.tool ?? ""), ...(target ? { detail: String(target).slice(0, 200) } : {}) };
}
export function PermissionCard({ request, onReply, origin }: { request: Data; onReply: (request: Data, reply: "once" | "always" | "reject") => Promise<void>; origin?: PermissionOrigin }) {
  const [busy, setBusy] = useState(false);
  const answer = async (reply: "once" | "always" | "reject") => { if (busy) return; setBusy(true); try { await onReply(request, reply); } finally { setBusy(false); } };
  const originText = origin?.tool ? `요청한 도구: ${toolLabel(origin.tool) ? `${toolLabel(origin.tool)} (${origin.tool})` : origin.tool}${origin.detail ? ` · ${origin.detail}` : ""}` : origin?.callID ? `요청한 도구 호출: ${origin.callID}` : "";
  return <article className="request-card permission-card" aria-label="권한 요청"><h3><AlertIcon size={14} /> 권한 확인 · {request.permission}</h3>{originText && <p className="permission-origin">{originText}</p>}{typeof request.message === "string" && request.message.trim() && <p className="permission-message">{request.message}</p>}<p>요청 대상</p><ul>{(request.patterns ?? []).map((pattern: string) => <li key={pattern}><code>{pattern}</code></li>)}</ul><details><summary>도구·명령과 세부 범위</summary><pre>{JSON.stringify({ tool: request.tool ?? request.source, metadata: request.metadata }, null, 2)}</pre></details>
    <div className="toolbar"><button className="primary" disabled={busy} onClick={() => void answer("once")}>한 번 허용</button>{!request.onceOnly && <button disabled={busy} onClick={() => void answer("always")}>이 규칙 기억</button>}<button disabled={busy} onClick={() => void answer("reject")}>거부</button></div>{request.onceOnly ? <small>결정은 이번 요청에만 적용됩니다.</small> : <small>기억할 범위: {(request.always ?? []).join(", ") || "서버가 정의한 요청 범위"}. OpenCode 정책의 always 응답이며 모든 작업의 영구 허용이 아닙니다.</small>}</article>;
}
function safeDownloadName(name: unknown): string {
  const cleaned = String(name ?? "attachment").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").trim();
  return cleaned || "attachment";
}
function FileResult({ part, onOpenFile }: { part: Data; onOpenFile?: (part: Data) => void }) {
  const url = String(part.url ?? ""), data = url.startsWith("data:"), href = data ? url : safeLink(url);
  const isImage = data && /^data:image\/(png|jpeg|webp|gif);/i.test(url);
  const downloadName = safeDownloadName(part.filename);
  return <div className="file-result">
    {isImage && <ImagePreview src={url} alt={part.filename ?? "첨부 이미지"} downloadName={downloadName} />}
    {href ? <a href={href} download={data ? downloadName : undefined} target={data ? undefined : "_blank"} rel="noopener noreferrer">{part.filename ?? "첨부 결과 열기"}</a> : <span>{part.filename ?? "파일 결과"} · 서버 경로: {url}{onOpenFile && (url.startsWith("file:") || part.source?.path) && <button onClick={() => onOpenFile(part)}>서버 파일 열기</button>}</span>}
  </div>;
}
export function formatDuration(start: unknown, end: unknown): string {
  if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const ms = Math.round(end - start);
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}초`;
  const min = Math.floor(ms / 60_000), sec = Math.round((ms % 60_000) / 1000);
  return `${min}분 ${sec}초`;
}
function BatchStepsPreview({ steps, outcome }: { steps: Data[]; outcome: Data | null }) {
  const states = batchSteps(outcome, steps.length);
  const labels = {verified:"검증됨",reported:"실행 보고",failed:"실패",unknown:"실행 불확실",skipped:"미실행",pending:"미확인"};
  return (
    <ol className="batch-steps" aria-label="묶음 실행 단계">
      {steps.map((step, index) => {
        const tool = typeof step?.tool === "string" ? step.tool : "단계";
        const name = toolLabel(tool) ?? toolLabel("browser_" + tool) ?? tool;
        const hint = toolHint(step);
        const status = states[index]!;
        return (
          <li key={index} className={status === "verified" ? "done" : status}>
            <span className="batch-step-index">{index + 1}</span>
            <strong>{name}</strong>
            {hint && <span className="batch-step-hint">{hint}</span>}
            <span className="batch-step-state">{labels[status]}</span>
          </li>
        );
      })}
    </ol>
  );
}
export function ToolCard({ part, autoExpandError = true, onOpenFile }: { part: Data; autoExpandError?: boolean; onOpenFile?: (part: Data) => void }) {
  const state = part.state ?? {}, raw = state.status === "error" ? state.error ?? state.output : state.output ?? state.error, outcome = reportedOutcome(state);
  const issue = problem(outcome);
  const status = issue ? "error" : outcome?.verified?.noEffect === true ? "unconfirmed" : state.status;
  const [open, setOpen] = useState(status === "error" && autoExpandError);
  // Auto-open a newly failed call ONLY when it isn't already superseded by a later completed step.
  useEffect(() => { if (status === "error" && autoExpandError) setOpen(true); }, [status, autoExpandError]);
  const hint = (typeof state.progress?.message === "string" && state.progress.message) || toolHint(state.input) || (state.streaming && typeof state.raw === "string" ? state.raw.trim().slice(0, 64) : "");
  const duration = formatDuration(state.time?.start, state.time?.end);
  const pct = typeof state.progress?.percent === "number" ? Math.max(0, Math.min(100, Math.round(state.progress.percent))) : undefined;
  const statusIcon = status === "completed"
    ? <CheckIcon size={12} className="tool-state-icon status-completed" />
    : status === "error"
      ? <AlertIcon size={12} className="tool-state-icon status-error" />
      : <span className={`tool-state-dot status-${status ?? "pending"}`} aria-hidden="true" />;
  const statusText = issue === "검증 불일치" || issue === "일부 중단" ? issue
    : issue === "EXECUTION_UNKNOWN" || issue === "실행 불확실" ? "실행 불확실"
    : status === "unconfirmed" ? "변화 미감지"
    : state.streaming && status === "pending"
    ? "인자 준비 중"
    : pct !== undefined && status === "running"
      ? `${pct}%`
      : status === "running" && part.tool === "execute"
        ? "코드 실행 중"
        : ({ pending: "대기", running: "실행 중", completed: "완료", error: "오류", interrupted: "중단" } as Data)[status] ?? status;
  const nested = nestedToolCalls(state);
  const card = <details className={`tool-card ${status ?? "pending"}`} open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary><span className="tool-summary-main">{statusIcon}<span className="tool-summary-text"><span className="tool-summary-title">{state.title || toolLabel(part.tool) || part.tool || "도구"}</span>{hint && <small className="tool-hint">{hint}</small>}</span></span><span className="tool-meta">{duration && <small className="tool-duration">{duration}</small>}<span className={`tool-status-badge status-${status ?? "pending"}`}>{statusText}</span></span></summary>
    {open && <ToolDetails part={part} raw={raw} outcome={outcome} onOpenFile={onOpenFile} />}
  </details>;
  if (!nested.length) return card;
  // A Code Mode script's browser calls: OpenCode reports their name, status and input, not their results.
  return <>{card}<div className={nested.length > 1 ? "nested-calls tool-step-rail multi" : "nested-calls tool-step-rail"} aria-label="코드가 실행한 브라우저 동작">
    {nested.map((call, index) => <div key={index} className="tool-step-node"><ToolCard part={{ id: `${part.id ?? "execute"}-${index}`, tool: call.tool, state: { status: call.status, input: call.input } }} autoExpandError={false} onOpenFile={onOpenFile} /></div>)}
  </div></>;
}
/** Snapshot text and screenshots become DOM only while the card is open; long conversations hold dozens of them. */
function ToolDetails({ part, raw, outcome, onOpenFile }: { part: Data; raw: unknown; outcome: Data | null; onOpenFile?: (part: Data) => void }) {
  const state = part.state ?? {}, output = raw === undefined ? "" : typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
  const table = outcome?.data && Array.isArray(outcome.data.rows) ? outcome.data : undefined;
  const batchSteps = Array.isArray(state.input?.steps) ? (state.input.steps as Data[]) : undefined;
  const covered = outcome?.error?.details?.coveredBy, target = outcome?.error?.details?.target;
  const controls: string[] = Array.isArray(covered?.controls)
    ? covered.controls.slice(0,5).flatMap((item:Data) => typeof item?.name === "string" && item.name ? [item.name.slice(0,80)] : []) : [];
  const error = outcome?.error ?? (state.status === "error" ? { message: typeof state.error === "string" ? state.error : "도구 실행에 실패했습니다." } : undefined);
  let details = output;
  if (error) { try { details = JSON.stringify(JSON.parse(output), null, 2); } catch { /* Plain OpenCode errors need no JSON decoding. */ } }
  return <>
    <p className="muted">{part.tool}</p>
    {batchSteps && batchSteps.length > 0 && <BatchStepsPreview steps={batchSteps} outcome={outcome} />}
    <details><summary>입력</summary><pre>{JSON.stringify(state.input ?? {}, null, 2)}</pre></details>
    {error && <><p role="alert">{error.code ? `${error.code}: ` : ""}{error.message}</p>{error.code === "UNSUPPORTED_PAGE" && <p>일반 HTTP/HTTPS 페이지를 열고 해당 탭의 URL이나 제목을 지정해 다시 요청하세요. Chrome 설정·새 탭·확장 프로그램 페이지는 브라우저 도구로 읽거나 조작할 수 없습니다.</p>}</>}
    {covered && <p className="covered-guidance">
      {typeof target?.name === "string" && target.name ? "‘"+target.name.slice(0,80)+"’" : "선택한 대상"} 위에 다른 요소가 있습니다.
      {controls.length > 0 && " 가린 영역의 버튼과 항목은 "+controls.join(", ")+"입니다."} 동의 또는 제출이 필요한지 직접 확인하세요. 화면을 다시 읽은 뒤 진행하세요.
    </p>}
    {table && <InteractiveTable columns={Array.isArray(table.header) ? table.header : undefined} rows={table.rows} markdown={typeof table.markdown === "string" ? table.markdown : undefined} />}
    {output && (error ? <details className="tool-error-details"><summary>오류 세부 정보</summary><pre>{details.slice(0, 20000)}</pre></details> : table ? <details className="tool-raw-details"><summary>원본 JSON 보기</summary><pre>{output.slice(0, 20000)}{output.length > 20000 ? "\n… 화면 표시가 잘렸습니다. 결과 내보내기로 전체를 확인하세요." : ""}</pre></details> : <pre>{output.slice(0, 20000)}{output.length > 20000 ? "\n… 화면 표시가 잘렸습니다. 결과 내보내기로 전체를 확인하세요." : ""}</pre>)}
    <div className="toolbar"><CopyButton text={output} label="결과 복사" /><button onClick={() => download("tool-result.txt", output)}>결과 내보내기</button></div>
    {(state.attachments ?? []).map((attachment: Data, index: number) => <FileResult key={attachment.id ?? index} part={attachment} onOpenFile={onOpenFile} />)}
  </>;
}
const HINT_KEYS = ["url", "ref", "find", "text", "query", "action", "selector", "command", "filePath", "path", "pattern", "description"];
// One short argument tells which page, element or file a call touched without opening the card.
function toolHint(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  for (const key of HINT_KEYS) { const value = (input as Data)[key]; if (typeof value === "string" && value.trim()) return targetText(key, value, 80); }
  return "";
}
const hasText = (part: Data) => typeof part.text === "string" && part.text.trim() !== "" && !part.synthetic && !part.ignored;
function parseA2uiActionText(text: string): Data | null {
  const trimmed = text.trim();
  const header = /^\[A2UI 액션:\s*([^\]]+)\](?:\r?\n([\s\S]*))?$/.exec(trimmed);
  if (!header) return null;
  const actionName = header[1]!.trim();
  const body = (header[2] ?? "").trim();
  let context: Record<string, unknown> | undefined;
  let summary = "";
  const jsonFence = /```json\s*\r?\n([\s\S]*?)\r?\n```/.exec(body);
  if (jsonFence) {
    try {
      const parsed = JSON.parse(jsonFence[1]!);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) context = parsed as Record<string, unknown>;
    } catch { /* ignore malformed echo */ }
    summary = body.replace(jsonFence[0], "").trim();
  } else {
    summary = body;
  }
  return { source: "a2ui", actionName, ...(context ? { context } : {}), ...(summary ? { summary } : {}) };
}

export type RenderPartOptions = {
  user: boolean;
  enableA2ui?: boolean;
  isStreaming?: boolean;
  autoExpandError?: boolean;
  onOpenFile?: (part: Data) => void;
  onA2uiAction?: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
  onPopOutA2ui?: (source: string, surfaceId: string) => void;
  onPinA2ui?: (source: string, surfaceId: string) => void;
  pinnedSurfaceIds?: Set<string>;
  onExportA2uiReport?: (source: string, surfaceId: string) => void;
};

export function renderMessagePart(
  part: Data,
  options: RenderPartOptions,
): ReactNode {
  switch (part.type) {
    case "text": return hasText(part) ? (
      <SafeMarkdown
        text={part.text}
        enableA2ui={!options.user && options.enableA2ui !== false}
        isStreaming={options.isStreaming}
        onA2uiAction={options.onA2uiAction}
        onSendPrompt={options.onSendPrompt}
        onDraftPrompt={options.onDraftPrompt}
        onPopOutA2ui={options.onPopOutA2ui}
        onPinA2ui={options.onPinA2ui}
        pinnedSurfaceIds={options.pinnedSurfaceIds}
        onExportA2uiReport={options.onExportA2uiReport}
      />
    ) : null;
    case "reasoning": {
      if (!hasText(part)) return null;
      const duration = formatDuration(part.time?.start, part.time?.end);
      const snippet = String(part.text).trim().split("\n").map(l => l.trim()).filter(Boolean).at(-1)?.slice(0, 72) ?? "";
      return (
        <details className="reasoning">
          <summary>
            <span className="reasoning-head"><SparkleIcon size={12} /><span>추론 과정</span>{duration && <small className="reasoning-duration">{duration}</small>}</span>
            {snippet && <small className="reasoning-preview" title={snippet}>{snippet}</small>}
          </summary>
          <SafeMarkdown text={part.text} />
        </details>
      );
    }
    case "tool": return <ToolCard part={part} autoExpandError={options.autoExpandError} onOpenFile={options.onOpenFile} />;
    case "file": return <FileResult part={part} onOpenFile={options.onOpenFile} />;
    case "subtask": return <details className="subtask-card" open><summary><StepsIcon size={12} /> 하위 작업 · <span className="chip">{part.agent}</span></summary><p>{part.description}</p><SafeMarkdown text={part.prompt ?? ""} /></details>;
    case "agent": return <span className="chip">@{part.name}</span>;
    case "skill": return <span className="chip">스킬 · {part.name ?? part.skillId}</span>;
    case "compaction": return <p className="notice">컨텍스트 압축{part.auto ? " · 자동" : ""}{part.status === "running" ? " · 진행 중" : part.status === "failed" ? " · 실패" : ""}</p>;
    case "patch": return <details className="patch-card"><summary>파일 변경</summary><pre>{JSON.stringify(part.files ?? part, null, 2)}</pre></details>;
    case "retry": return <p className="notice">재시도 {part.attempt}: {part.error?.data?.message ?? part.error?.message}</p>;
    default: return null;
  }
}
/** Step markers, snapshots and empty text/reasoning parts carry nothing to read. */
export function hasVisibleContent(message: UiMessage): boolean {
  return !!message.info.error || message.info.role === "user" || message.parts.some(part => ["text", "reasoning"].includes(part.type) ? hasText(part) : ["tool", "file", "subtask", "agent", "skill", "compaction", "patch", "retry"].includes(part.type));
}
export const messageText = (message: UiMessage) => message.parts.filter(part => part.type === "text" && !part.synthetic && !part.ignored).map(part => String(part.text ?? "")).join("\n");
const time = (message: UiMessage) => message.info.time?.created ? new Date(message.info.time.created).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "";
type CardProps = { canEditHistory?: boolean; message: UiMessage; continued?: boolean; enableA2ui?: boolean; isStreaming?: boolean; onFork: (messageID: string) => void; onRevert: (messageID: string) => void; onOpenFile?: (part: Data) => void; onA2uiAction?: (action: A2uiActionEvent) => A2uiActionResult | void; retryText?: string; onRetry?: (text: string) => void; commandLabel?: string };
/** Assistant steps of one reply share a header (`continued`); fork and revert belong to the user's prompt. */
export const MessageCard = memo(function MessageCard({ canEditHistory = true, message, continued, enableA2ui = true, isStreaming = false, onFork, onRevert, onOpenFile, onA2uiAction, retryText, onRetry, commandLabel }: CardProps) {
  const user = message.info.role === "user";
  const [confirmRevert, setConfirmRevert] = useState(false);
  const rendered: Array<{ key: string | number; type: string; node: ReactNode }> = [];
  // Only the last completed tool or visible answer can distinguish recovered
  // errors from ones still requiring attention. Compute that boundary once.
  let lastRecovery = message.parts.length - 1;
  for (; lastRecovery >= 0; lastRecovery--) {
    const part = message.parts[lastRecovery]!;
    if ((part.type === "tool" && part.state?.status === "completed") || (part.type === "text" && hasText(part))) break;
  }
  for (let index = 0; index < message.parts.length; index++) {
    const part = message.parts[index]!;
    const node = renderMessagePart(part, { user, enableA2ui, isStreaming, autoExpandError: index >= lastRecovery, onOpenFile, onA2uiAction });
    if (node !== null) rendered.push({ key: part.id ?? index, type: part.type, node });
  }
  // Group consecutive tool parts visually into a connected step rail.
  const grouped: ReactNode[] = [];
  for (let i = 0; i < rendered.length; i++) {
    if (rendered[i]!.type === "tool") {
      const run = [rendered[i]!];
      while (i + 1 < rendered.length && rendered[i + 1]!.type === "tool") run.push(rendered[++i]!);
      grouped.push(
        <div key={`rail-${run[0]!.key}`} className={run.length > 1 ? "tool-step-rail multi" : "tool-step-rail"}>
          {run.map(item => <div key={item.key} className="tool-step-node">{item.node}</div>)}
        </div>,
      );
    } else {
      grouped.push(<div key={rendered[i]!.key}>{rendered[i]!.node}</div>);
    }
  }
  const createdAt = message.info.time?.created;
  const firstTokenAt = message.info.time?.firstToken;
  const completedAt = message.info.time?.completed;
  const ttftLabel = !user && typeof createdAt === "number" && typeof firstTokenAt === "number" && firstTokenAt >= createdAt
    ? (firstTokenAt - createdAt < 1000 ? `첫 토큰 ${Math.round(firstTokenAt - createdAt)}ms` : `첫 토큰 ${((firstTokenAt - createdAt) / 1000).toFixed(1)}초`)
    : "";
  const totalDurLabel = !user && ttftLabel ? formatDuration(createdAt, completedAt) : "";
  const a2uiMeta = user
    ? (message.info.metadata?.source === "a2ui" ? (message.info.metadata as Data) : parseA2uiActionText(messageText(message)))
    : null;
  return <article className={`message ${user ? "user" : "assistant"}${continued ? " continued" : ""}${a2uiMeta ? " a2ui-action-msg" : ""}`} data-message-id={message.info.id}>
    {!continued && <header><strong className={user ? undefined : "assistant-name"}>{!user && <SparkleIcon size={12} />}{user ? "나" : message.info.agent ?? "OpenCode"}</strong>{user && commandLabel && <span className="command-badge" title="이 패널에서 보낸 커맨드">{commandLabel}</span>}<time>{time(message)}</time>
      {ttftLabel && <small className="message-timing" title="첫 토큰 응답 시간 및 단계 소요 시간">{ttftLabel}{totalDurLabel ? ` · ${totalDurLabel}` : ""}</small>}
      {user && canEditHistory && <span className="message-actions"><button onClick={() => onFork(message.info.id)}>여기서 분기</button><button onClick={() => setConfirmRevert(true)}>이전으로 되돌리기</button></span>}</header>}
    {confirmRevert && <div className="inline-confirm" role="group" aria-label="되돌리기 확인" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setConfirmRevert(false); } }}><p>이 메시지 이전으로 대화·서버 파일 변경을 되돌릴까요? 이미 완료된 웹사이트 작업은 되돌리지 않습니다.</p><div className="toolbar"><button className="stop" onClick={() => { setConfirmRevert(false); onRevert(message.info.id); }}>되돌리기 확인</button><button autoFocus onClick={() => setConfirmRevert(false)}>취소</button></div></div>}
    {a2uiMeta ? (
      <details className="a2ui-action-chip">
        <summary>
          <SparkleIcon size={12} />
          <span className="a2ui-badge tone-ai">A2UI 액션</span>
          <strong>{String(a2uiMeta.actionName ?? "action")}</strong>
          {typeof a2uiMeta.surfaceId === "string" && a2uiMeta.surfaceId && <small className="muted">({a2uiMeta.surfaceId})</small>}
        </summary>
        {a2uiMeta.context && Object.keys(a2uiMeta.context).length > 0 ? (
          <pre>{JSON.stringify(a2uiMeta.context, null, 2)}</pre>
        ) : (
          <p className="muted">{String(a2uiMeta.summary ?? messageText(message))}</p>
        )}
      </details>
    ) : grouped}
    {message.info.error && <div className="error" role="alert"><span>{message.info.error.data?.message ?? message.info.error.message ?? message.info.error.name}</span>{!user && retryText && onRetry && <div className="toolbar"><button type="button" onClick={() => onRetry(retryText)}>수정 후 재전송</button></div>}</div>}
  </article>;
});
