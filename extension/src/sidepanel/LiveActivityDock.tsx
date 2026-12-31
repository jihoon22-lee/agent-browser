import { useEffect, useMemo, useState } from "react";
import type { ApiVersion } from "../agents/types";
import { callText, nestedToolCalls, toolLabel } from "./tool-names";
import { ChecklistIcon, CheckIcon, ChevronIcon, SparkleIcon, TabIcon } from "./Icons";
import type { Operation } from "./status-store";
import type { CompactionState, Data, UiMessage } from "./workbench-state";

export type LivePhase = {
  kind: "idle" | "waiting" | "thinking" | "tool-preparing" | "tool" | "compacting" | "responding" | "retry" | "paused" | "open";
  label: string;
  detail?: string;
  toolCount: number;
  completedTools: number;
  startedAt?: number;
  ttftMs?: number;
  progress?: { percent?: number; message?: string };
  canBackground?: boolean;
};

function extractProgress(state: Data | undefined): { percent?: number; message?: string } | undefined {
  const src = state?.progress ?? state?.metadata;
  if (!src || typeof src !== "object") return undefined;
  const rawPct = typeof src.percent === "number" ? src.percent
    : typeof src.progress === "number" && typeof src.total === "number" && src.total > 0
      ? (src.progress / src.total) * 100
      : undefined;
  const percent = rawPct !== undefined && Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : undefined;
  const message = typeof src.message === "string" && src.message.trim()
    ? src.message.trim().slice(0, 72)
    : typeof src.status === "string" && src.status.trim()
      ? src.status.trim().slice(0, 72)
      : undefined;
  if (percent === undefined && !message) return undefined;
  return { percent, message };
}

/** Derives a compact, live execution phase from the current turn's messages and session/operation status. */
export function deriveLivePhase(
  messages: UiMessage[],
  sessionStatus: Data | undefined,
  operation: Operation | null,
  compaction?: CompactionState,
): LivePhase {
  if (compaction?.status === "running") {
    const lastLine = compaction.text?.trim().split("\n").map(l => l.trim()).filter(Boolean).at(-1) ?? "";
    return {
      kind: "compacting",
      label: "컨텍스트 압축 중",
      detail: lastLine.slice(0, 72) || "대화 내용을 요약하고 있습니다",
      toolCount: 0,
      completedTools: 0,
    };
  }

  const running = sessionStatus?.type === "busy" || sessionStatus?.type === "retry";
  if (!running && !operation?.paused) {
    return { kind: "idle", label: "", toolCount: 0, completedTools: 0 };
  }

  // Collect assistant messages since the last user prompt.
  const assistantTurn: UiMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.info.role === "user") break;
    assistantTurn.unshift(messages[i]!);
  }

  const tools: Data[] = [];
  let latestReasoning = "";
  let hasStreamingText = false;
  let startedAt: number | undefined;
  let ttftMs: number | undefined;

  for (const msg of assistantTurn) {
    const created = msg.info.time?.created;
    const firstToken = msg.info.time?.firstToken;
    if (typeof created === "number" && created > 0 && (startedAt === undefined || created < startedAt)) {
      startedAt = created;
    }
    if (typeof created === "number" && typeof firstToken === "number" && firstToken >= created) {
      ttftMs = firstToken - created;
    }
    for (const part of msg.parts) {
      if (part.type === "tool") tools.push(part);
      else if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
        latestReasoning = part.text.trim();
      } else if (part.type === "text" && typeof part.text === "string" && part.text.trim() && !part.synthetic && !part.ignored) {
        hasStreamingText = true;
      }
    }
  }

  // A Code Mode script counts by the browser calls it made, which OpenCode reports while it runs.
  const steps = tools.flatMap(t => {
    const nested = nestedToolCalls(t.state);
    return nested.length ? nested.map(call => call.status) : [t.state?.status];
  });
  const toolCount = steps.length;
  const completedTools = steps.filter(status => status === "completed" || status === "error").length;

  if (operation?.paused) {
    return { kind: "paused", label: "브라우저를 직접 조작하는 중입니다", detail: "끝나면 [이어서 진행]을 누르세요. 그때까지 에이전트는 기다립니다.", toolCount, completedTools, startedAt, ttftMs };
  }
  if (sessionStatus?.type === "retry") {
    const attempt = sessionStatus.attempt ? ` (${sessionStatus.attempt}회)` : "";
    return {
      kind: "retry",
      label: `재시도 대기${attempt}`,
      detail: typeof sessionStatus.message === "string" ? sessionStatus.message.slice(0, 72) : undefined,
      toolCount,
      completedTools,
      startedAt,
      ttftMs,
    };
  }

  const activeTool = [...tools].reverse().find(t => t.state?.status === "running" || t.state?.status === "pending");
  if (activeTool) {
    // A record's title reads as something done ("탭 닫기"), so while it runs the tool is named and the title says which part.
    const tool = toolLabel(activeTool.tool) ?? activeTool.tool, name = activeTool.state?.title || tool || "도구 실행";
    const call = callText(activeTool.tool, activeTool.state?.input, 64), what = call.hint || (tool && call.title !== tool ? call.title : "");
    if (activeTool.state?.streaming === true || activeTool.state?.status === "pending") {
      const hint = what || (typeof activeTool.state?.raw === "string" ? activeTool.state.raw.trim().slice(0, 64) : "");
      return {
        kind: "tool-preparing",
        label: `${name} 인자 준비 중`,
        detail: hint || undefined,
        toolCount,
        completedTools,
        startedAt,
        ttftMs,
      };
    }
    if (activeTool.tool === "execute") {
      const nested = nestedToolCalls(activeTool.state);
      const inner = [...nested].reverse().find(c => c.status === "running") ?? nested.at(-1);
      const does = inner && callText(inner.tool, inner.input, 64);
      return {
        kind: "tool",
        label: "코드 실행 중",
        detail: [does?.title, does?.hint].filter(Boolean).join(" · ") || undefined,
        toolCount,
        completedTools,
        startedAt,
        ttftMs,
        canBackground: true,
      };
    }
    const progress = extractProgress(activeTool.state);
    const hint = progress?.message || what;
    return {
      kind: "tool",
      label: name.endsWith("실행") ? `${name} 중` : `${name} 실행 중`,
      detail: hint || undefined,
      toolCount,
      completedTools,
      startedAt,
      ttftMs,
      progress,
      canBackground: true,
    };
  }

  // If the last part in the latest assistant message is reasoning, show live thinking preview.
  const lastPart = assistantTurn.at(-1)?.parts.at(-1);
  if (lastPart?.type === "reasoning" && latestReasoning) {
    const lastLine = latestReasoning.split("\n").map(l => l.trim()).filter(Boolean).at(-1) ?? "";
    return { kind: "thinking", label: "추론 중", detail: lastLine.slice(0, 72) || undefined, toolCount, completedTools, startedAt, ttftMs };
  }

  if (hasStreamingText) {
    return { kind: "responding", label: "응답 작성 중", detail: toolCount ? `도구 ${completedTools}/${toolCount} 완료` : undefined, toolCount, completedTools, startedAt, ttftMs };
  }

  return { kind: "waiting", label: "응답을 준비하는 중", detail: toolCount ? `도구 ${completedTools}/${toolCount} 완료` : undefined, toolCount, completedTools, startedAt, ttftMs };
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}초`;
  return `${Math.floor(sec / 60)}분 ${sec % 60}초`;
}

function formatTtft(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `첫 토큰 ${Math.round(ms)}ms`;
  return `첫 토큰 ${(ms / 1000).toFixed(1)}초`;
}

const JOB_KIND_LABEL: Record<string, string> = {
  shell: "셸",
  subagent: "하위 작업",
  codemode: "코드",
  image: "이미지",
  video: "비디오",
};

const JOB_STATUS_LABEL: Record<string, string> = {
  pending: "대기",
  running: "실행 중",
  completed: "완료",
  failed: "실패",
  cancelled: "취소됨",
};

export function LiveActivityDock({
  sessionId,
  apiVersion = "v2",
  messages,
  sessionStatus,
  operation,
  todos,
  compaction,
  inbox = [],
  jobs = [],
  onFocusTab,
  onBackground,
  onToggleInboxDelivery,
  onCancelInbox,
  onOpenChildSession,
  onCancelJob,
  handoff,
}: {
  sessionId?: string;
  apiVersion?: ApiVersion;
  messages: UiMessage[];
  sessionStatus: Data | undefined;
  operation: Operation | null;
  todos: Data[];
  compaction?: CompactionState;
  inbox?: Data[];
  jobs?: Data[];
  onFocusTab?: (tabId: number) => void;
  onBackground?: () => void;
  onToggleInboxDelivery?: (item: Data) => void;
  onCancelInbox?: (item: Data) => void;
  onOpenChildSession?: (childSessionId: string) => void;
  onCancelJob?: (jobId: string) => void;
  /** The person can take the browser over from the running operation and give it back. */
  handoff?: { paused: boolean; busy: boolean; toggle: () => void };
}) {
  const derived = useMemo(() => deriveLivePhase(messages, sessionStatus, operation, compaction), [messages, sessionStatus, operation, compaction]);
  // An operation can be open without a running answer, such as another MCP client's: it is taken over here too.
  const phase: LivePhase = derived.kind === "idle" && handoff ? { ...derived, kind: "open", label: "브라우저 작업 중" } : derived;
  const [todosOpen, setTodosOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const active = phase.kind !== "idle";
  const [activeSince, setActiveSince] = useState<number | undefined>(() => (active ? Date.now() : undefined));

  useEffect(() => {
    setTodosOpen(false);
  }, [sessionId]);

  useEffect(() => {
    if (!active) {
      setActiveSince(undefined);
      return;
    }
    const started = Date.now();
    setActiveSince(started);
    setNow(started);
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(Date.now());
    };
    const id = setInterval(tick, 1000);
    const onVisibility = () => {
      if (!document.hidden) setNow(Date.now());
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [active, sessionId]);

  const todoStats = useMemo(() => {
    const total = todos.length;
    const done = todos.filter(t => t.status === "completed").length;
    const current = todos.find(t => t.status === "in_progress") ?? todos.find(t => t.status !== "completed");
    return { total, done, current };
  }, [todos]);

  const visibleJobs = useMemo(
    () => jobs.filter(j => j && typeof j.id === "string" && j.status !== "cancelled"),
    [jobs],
  );
  const showTodos = todoStats.total > 0;
  const showInbox = apiVersion === "v2" && inbox.length > 0;
  const showJobs = apiVersion === "v2" && visibleJobs.length > 0;

  if (!active && !showTodos && !showInbox && !showJobs) return null;

  const startedAt = phase.startedAt ?? activeSince;
  const elapsed = active && startedAt ? formatElapsed(Math.max(0, now - startedAt)) : "";

  return (
    <div className="live-dock" aria-label="실시간 작업 상태">
      {active && (
        <div className={`live-phase phase-${phase.kind}`}>
          <span className="live-pulse" aria-hidden="true" />
          <div className="live-phase-body">
            <div className="live-phase-head">
              <SparkleIcon size={13} className="live-phase-icon" />
              <strong role="status">{phase.label}</strong>
              {phase.toolCount > 0 && phase.kind !== "paused" && (
                <span className="live-chip">{phase.completedTools}/{phase.toolCount}단계</span>
              )}
              {phase.ttftMs !== undefined && phase.kind !== "waiting" && phase.kind !== "paused" && (
                <span className="live-chip live-ttft">{formatTtft(phase.ttftMs)}</span>
              )}
              {elapsed && phase.kind !== "paused" && <span className="live-elapsed" aria-live="off">{elapsed}</span>}
            </div>
            {phase.detail && <span className="live-phase-detail" title={phase.detail}>{phase.detail}</span>}
            {phase.progress?.percent !== undefined && (
              <div className="live-progress-row" aria-label={`도구 진행률 ${phase.progress.percent}%`}>
                <span className="live-progress-bar" aria-hidden="true">
                  <span style={{ width: `${phase.progress.percent}%` }} />
                </span>
                <span className="live-progress-pct">{phase.progress.percent}%</span>
              </div>
            )}
          </div>
          <div className="live-phase-actions">
            {apiVersion === "v2" && phase.canBackground && onBackground && (
              <button
                type="button"
                className="quiet live-bg-btn"
                title="현재 실행 중인 도구를 백그라운드로 전환"
                onClick={onBackground}
              >
                백그라운드로 보내기
              </button>
            )}
            {handoff && <button type="button" className={handoff.paused ? "primary live-handoff" : "live-handoff"} disabled={handoff.busy} onClick={handoff.toggle}>{handoff.paused ? "이어서 진행" : "잠시 넘겨받기"}</button>}
            {operation?.currentTab && onFocusTab && (
              <button
                type="button"
                className="quiet live-tab-jump"
                title="작업 중인 탭으로 이동"
                onClick={() => onFocusTab(operation.currentTab)}
              >
                <TabIcon size={12} />
                <span>탭 보기</span>
              </button>
            )}
          </div>
        </div>
      )}

      {showInbox && (
        <div className="live-tray live-inbox" aria-label="대기 중인 지시">
          <div className="live-tray-head">
            <strong>대기 중인 지시 {inbox.length}건</strong>
          </div>
          <ul className="live-chip-list">
            {inbox.map(item => {
              const isSteer = item.delivery !== "queue";
              return (
                <li key={item.id} className={`inbox-chip delivery-${isSteer ? "steer" : "queue"}`}>
                  <span className="inbox-badge">{isSteer ? "즉시 반영" : "순서 대기"}</span>
                  <span className="inbox-text" title={item.text}>{item.text || "(메시지)"}</span>
                  {onToggleInboxDelivery && (
                    <button
                      type="button"
                      className="quiet chip-action"
                      title={isSteer ? "순서 대기로 변경" : "즉시 반영으로 변경"}
                      onClick={() => onToggleInboxDelivery(item)}
                    >
                      {isSteer ? "대기로" : "즉시로"}
                    </button>
                  )}
                  {onCancelInbox && (
                    <button
                      type="button"
                      className="quiet chip-action"
                      aria-label={`대기 지시 취소: ${item.text || item.id}`}
                      onClick={() => onCancelInbox(item)}
                    >
                      ×
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {showJobs && (
        <div className="live-tray live-jobs" aria-label="백그라운드 작업">
          <div className="live-tray-head">
            <strong>백그라운드 작업 {visibleJobs.length}건</strong>
          </div>
          <ul className="live-chip-list">
            {visibleJobs.map(job => {
              const kind = JOB_KIND_LABEL[String(job.kind ?? "")] ?? String(job.kind ?? "작업");
              const status = JOB_STATUS_LABEL[String(job.status ?? "running")] ?? String(job.status ?? "");
              const label = job.title || job.label || job.description || job.command || job.agent || job.id;
              const isRunning = job.status === "running" || job.status === "pending";
              return (
                <li key={job.id} className={`job-chip status-${job.status ?? "running"}`}>
                  <span className="job-kind">{kind}</span>
                  {job.childSessionID && onOpenChildSession ? (
                    <button
                      type="button"
                      className="quiet job-link"
                      title="하위 세션 열기"
                      onClick={() => onOpenChildSession(job.childSessionID)}
                    >
                      {label}
                    </button>
                  ) : (
                    <span className="job-label" title={label}>{label}</span>
                  )}
                  <span className="job-status">{status}</span>
                  {isRunning && onCancelJob && (
                    <button
                      type="button"
                      className="quiet chip-action"
                      aria-label={`백그라운드 작업 취소: ${label}`}
                      onClick={() => onCancelJob(job.id)}
                    >
                      취소
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {showTodos && (
        <div className="live-todos">
          <button
            type="button"
            className="live-todos-toggle"
            aria-expanded={todosOpen}
            onClick={() => setTodosOpen(v => !v)}
          >
            <ChecklistIcon size={13} />
            <span className="live-todos-summary">
              <strong>할 일 {todoStats.done}/{todoStats.total}</strong>
              {todoStats.current?.content && <span className="live-todos-next">{String(todoStats.current.content)}</span>}
            </span>
            <span className="live-todos-bar" aria-hidden="true">
              <span style={{ width: `${Math.round((todoStats.done / todoStats.total) * 100)}%` }} />
            </span>
            <ChevronIcon size={12} className={todosOpen ? "rotated" : undefined} />
          </button>
          {todosOpen && (
            <ul className="live-todos-list">
              {todos.map((todo, idx) => {
                const status = String(todo.status ?? "pending");
                return (
                  <li key={idx} className={`todo-item todo-${status}`}>
                    <span className="todo-marker" aria-hidden="true">
                      {status === "completed" ? <CheckIcon size={11} /> : status === "in_progress" ? "●" : "○"}
                    </span>
                    <span className="todo-text">{String(todo.content ?? "")}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
