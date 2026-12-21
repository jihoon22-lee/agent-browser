import { memo, useMemo, useState } from "react";
import { buildTurnSegments, formatMsCompact, type TurnPartItem, type TurnSegment } from "./activity-grouping";
import { ToolCard, formatDuration, renderMessagePart } from "./MessageCards";
import { AlertIcon, CheckIcon, ChevronIcon, SparkleIcon } from "./Icons";
import type { A2uiActionEvent, A2uiActionResult } from "./a2ui/action";
import type { Data, UiMessage } from "./workbench-state";

type ActivityGroupSegment = Extract<TurnSegment, { kind: "activity-group" }>;

const ActivityGroupCard = memo(function ActivityGroupCard({
  segment,
  isTurnStreaming,
  isLastSegment,
  forceOpen = false,
  onOpenFile,
  onExtractWorkflow,
}: {
  segment: ActivityGroupSegment;
  isTurnStreaming: boolean;
  isLastSegment: boolean;
  forceOpen?: boolean;
  onOpenFile?: (part: Data) => void;
  onExtractWorkflow?: (items: TurnPartItem[]) => void;
}) {
  const { summary, items } = segment;
  // null = auto mode; true/false = explicit user preference preserved across streaming completion.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);

  const expanded = forceOpen
    ? true
    : userExpanded !== null
      ? userExpanded
      : summary.unrecoveredError;

  const showLivePreview = !expanded && (summary.hasRunning || (isTurnStreaming && isLastSegment && summary.toolCount > 0));
  const durationLabel = formatMsCompact(summary.totalDurationMs);

  const statusTone = summary.unrecoveredError
    ? "error"
    : summary.hasRunning
      ? "running"
      : summary.errorCount > 0
        ? "warn"
        : "completed";

  const headline = summary.hasRunning
    ? `작업 진행 중 · ${summary.completedCount}/${summary.toolCount}단계`
    : summary.errorCount > 0
      ? `작업 ${summary.toolCount}단계 · 오류 ${summary.errorCount}건`
      : `작업 ${summary.toolCount}단계 완료`;

  const breakdownText = summary.toolBreakdown.map(b => `${b.label} ${b.count}`).join(" · ");

  const statusIcon = statusTone === "completed"
    ? <CheckIcon size={12} className="tool-state-icon status-completed" />
    : statusTone === "error" || statusTone === "warn"
      ? <AlertIcon size={12} className="tool-state-icon status-error" />
      : <span className="tool-state-dot status-running" aria-hidden="true" />;

  return (
    <section className={`activity-group tone-${statusTone}${expanded ? " open" : ""}`} aria-label={headline}>
      <button
        type="button"
        className="activity-group-toggle"
        aria-expanded={expanded}
        onClick={() => setUserExpanded(!expanded)}
      >
        <span className="activity-group-main">
          <ChevronIcon size={12} className={expanded ? "activity-group-chevron rotated" : "activity-group-chevron"} />
          {statusIcon}
          <span className="activity-group-titles">
            <strong className="activity-group-headline">{headline}</strong>
            {breakdownText && <small className="activity-group-breakdown">{breakdownText}</small>}
          </span>
        </span>
        <span className="activity-group-meta">
          {summary.tableCount > 0 && <span className="activity-group-pill">표 {summary.tableCount}</span>}
          {summary.screenshotCount > 0 && <span className="activity-group-pill">캡처 {summary.screenshotCount}</span>}
          {durationLabel && <small className="tool-duration">{durationLabel}</small>}
        </span>
      </button>

      {showLivePreview && summary.activeItems.length > 0 && (
        <div className="activity-group-live-preview" aria-label="현재 진행 단계">
          {summary.activeItems.map(item => (
            <ToolCard
              key={item.key}
              part={item.part}
              autoExpandError={item.autoExpandError}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      )}

      {expanded && (
        <div className="activity-group-body">
          <div className="tool-step-rail multi">
            {items.map(item => (
              <div key={item.key} className="tool-step-node">
                {item.part.type === "tool" ? (
                  <ToolCard part={item.part} autoExpandError={item.autoExpandError} onOpenFile={onOpenFile} />
                ) : item.isShortNarration ? (
                  <p className="activity-narration">{String(item.part.text ?? "").trim()}</p>
                ) : (
                  renderMessagePart(item.part, {
                    user: false,
                    enableA2ui: false,
                    isStreaming: false,
                    autoExpandError: item.autoExpandError,
                    onOpenFile,
                  })
                )}
              </div>
            ))}
          </div>
          {!summary.hasRunning && !isTurnStreaming && summary.hasBrowserTool && onExtractWorkflow && (
            <div className="activity-group-footer">
              <button
                type="button"
                className="quiet activity-extract-btn"
                onClick={() => onExtractWorkflow(items)}
              >
                이 작업 흐름을 스킬·커맨드로 저장
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
});

const formatTime = (message: UiMessage) =>
  message.info.time?.created
    ? new Date(message.info.time.created).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })
    : "";

export type AssistantTurnViewProps = {
  messages: UiMessage[];
  enableA2ui?: boolean;
  isStreaming?: boolean;
  forceOpenGroupIds?: Set<string>;
  onFork: (messageID: string) => void;
  onRevert: (messageID: string) => void;
  onOpenFile?: (part: Data) => void;
  onA2uiAction?: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
  onPopOutA2ui?: (source: string, surfaceId: string) => void;
  onPinA2ui?: (source: string, surfaceId: string) => void;
  pinnedSurfaceIds?: Set<string>;
  onExportA2uiReport?: (source: string, surfaceId: string) => void;
  onExtractWorkflow?: (items: TurnPartItem[]) => void;
  retryText?: string;
  onRetry?: (text: string) => void;
};

/**
 * Renders an assistant turn (one or more sequential assistant messages) with turn-level
 * collapsible activity grouping across OpenCode v1/v2, Pi, and OMP.
 */
export const AssistantTurnView = memo(function AssistantTurnView({
  messages,
  enableA2ui = true,
  isStreaming = false,
  forceOpenGroupIds,
  onOpenFile,
  onA2uiAction,
  onSendPrompt,
  onDraftPrompt,
  onPopOutA2ui,
  onPinA2ui,
  pinnedSurfaceIds,
  onExportA2uiReport,
  onExtractWorkflow,
  retryText,
  onRetry,
}: AssistantTurnViewProps) {
  const segments = useMemo(() => buildTurnSegments(messages), [messages]);
  const first = messages[0];
  if (!first) return null;

  const last = messages[messages.length - 1]!;
  const createdAt = first.info.time?.created;
  const firstTokenAt = first.info.time?.firstToken;
  const completedAt = last.info.time?.completed ?? first.info.time?.completed;
  const ttftLabel = typeof createdAt === "number" && typeof firstTokenAt === "number" && firstTokenAt >= createdAt
    ? (firstTokenAt - createdAt < 1000
      ? `첫 토큰 ${Math.round(firstTokenAt - createdAt)}ms`
      : `첫 토큰 ${((firstTokenAt - createdAt) / 1000).toFixed(1)}초`)
    : "";
  const totalDurLabel = ttftLabel ? formatDuration(createdAt, completedAt) : "";
  const turnErrors = messages.filter(m => m.info.error).map(m => ({ id: m.info.id, error: m.info.error }));

  return (
    <article
      className="message assistant"
      data-message-id={first.info.id}
      data-message-ids={messages.length > 1 ? messages.map(m => m.info.id).join(" ") : undefined}
    >
      <header>
        <strong className="assistant-name">
          <SparkleIcon size={12} />
          {first.info.agent ?? "OpenCode"}
        </strong>
        <time>{formatTime(first)}</time>
        {ttftLabel && (
          <small className="message-timing" title="첫 토큰 응답 시간 및 단계 소요 시간">
            {ttftLabel}{totalDurLabel ? ` · ${totalDurLabel}` : ""}
          </small>
        )}
      </header>

      {segments.map((segment, index) => {
        if (segment.kind === "activity-group") {
          return (
            <ActivityGroupCard
              key={segment.id}
              segment={segment}
              isTurnStreaming={isStreaming}
              isLastSegment={index === segments.length - 1}
              forceOpen={forceOpenGroupIds?.has(segment.id) ?? false}
              onOpenFile={onOpenFile}
              onExtractWorkflow={onExtractWorkflow}
            />
          );
        }
        if (segment.kind === "single-tool") {
          return (
            <div key={segment.id} className="tool-step-rail">
              <div className="tool-step-node">
                <ToolCard
                  part={segment.item.part}
                  autoExpandError={segment.item.autoExpandError}
                  onOpenFile={onOpenFile}
                />
              </div>
            </div>
          );
        }
        const isLastStreamingPart = isStreaming && index === segments.length - 1;
        return (
          <div key={segment.id}>
            {renderMessagePart(segment.item.part, {
              user: false,
              enableA2ui,
              isStreaming: isLastStreamingPart,
              autoExpandError: segment.item.autoExpandError,
              onOpenFile,
              onA2uiAction,
              onSendPrompt,
              onDraftPrompt,
              onPopOutA2ui,
              onPinA2ui,
              pinnedSurfaceIds,
              onExportA2uiReport,
            })}
          </div>
        );
      })}

      {turnErrors.map(({ id, error }) => (
        <div key={id} className="error" role="alert">
          <span>{error.data?.message ?? error.message ?? error.name}</span>
          {retryText && onRetry && (
            <div className="toolbar">
              <button type="button" onClick={() => onRetry(retryText)}>수정 후 재전송</button>
            </div>
          )}
        </div>
      ))}
    </article>
  );
});
