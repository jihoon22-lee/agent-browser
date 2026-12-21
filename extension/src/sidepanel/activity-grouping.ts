import { problem, reportedOutcome } from "./browser-activity";
import { nestedToolCalls, toolLabel } from "./tool-names";
import type { Data, UiMessage } from "./workbench-state";

export type TurnPartItem = {
  key: string;
  messageId: string;
  partIndex: number;
  part: Data;
  message: UiMessage;
  autoExpandError: boolean;
  isShortNarration?: boolean;
};

export type ActivityGroupSummary = {
  toolCount: number;
  completedCount: number;
  runningCount: number;
  errorCount: number;
  reasoningCount: number;
  narrationCount: number;
  unrecoveredError: boolean;
  hasRunning: boolean;
  totalDurationMs?: number;
  toolBreakdown: Array<{ label: string; count: number }>;
  tableCount: number;
  screenshotCount: number;
  hasBrowserTool: boolean;
  activeItems: TurnPartItem[];
};

export type TurnSegment =
  | { kind: "activity-group"; id: string; items: TurnPartItem[]; summary: ActivityGroupSummary }
  | { kind: "single-tool"; id: string; item: TurnPartItem }
  | { kind: "part"; id: string; item: TurnPartItem };

const VISIBLE_TYPES = new Set([
  "text",
  "reasoning",
  "tool",
  "file",
  "subtask",
  "agent",
  "skill",
  "compaction",
  "patch",
  "retry",
]);

export function hasVisiblePartText(part: Data): boolean {
  return typeof part.text === "string" && part.text.trim() !== "" && !part.synthetic && !part.ignored;
}

/**
 * Classifies short 1-2 line plain-text progress narrations (e.g. "이제 검색 버튼을 눌러보겠습니다.")
 * emitted right before further tool calls or reasoning. Substantive structured content (tables, code,
 * A2UI fences, lists, headings, blockquotes, or longer paragraphs) always splits the activity group.
 */
export function isShortNarration(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 200) return false;
  const lines = trimmed.replaceAll("\r\n", "\n").split("\n").map(line => line.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > 2) return false;
  for (const line of lines) {
    if (/^(`{3,}|~{3,})/.test(line)) return false;
    if (/^#{1,6}\s+/.test(line)) return false;
    if (/^([-*+]|\d+\.)\s+/.test(line)) return false;
    if (/^>\s?/.test(line)) return false;
    if (/^(?:-(?:\s*-){2,}|\*(?:\s*\*){2,}|_(?:\s*_){2,})$/.test(line)) return false;
    if (line.includes("|") && (/^\s*\|/.test(line) || line.split("|").length >= 3)) return false;
  }
  if (/```|~~~/.test(trimmed)) return false;
  return true;
}

function isPartVisible(part: Data): boolean {
  if (!VISIBLE_TYPES.has(part.type)) return false;
  if (part.type === "text" || part.type === "reasoning") return hasVisiblePartText(part);
  return true;
}

function toolProblemStatus(part: Data): "running" | "error" | "unconfirmed" | "completed" | "other" {
  const state = part.state ?? {};
  const outcome = reportedOutcome(state);
  const issue = problem(outcome);
  if (issue || state.status === "error") return "error";
  if (outcome?.verified?.noEffect === true) return "unconfirmed";
  if (state.status === "running" || state.status === "pending") return "running";
  if (state.status === "completed") return "completed";
  return "other";
}

function isBrowserToolName(name: unknown): boolean {
  if (typeof name !== "string") return false;
  return name.startsWith("browser_") || name.includes("_browser_") || name.includes(".browser_");
}

function computeSummary(items: TurnPartItem[]): ActivityGroupSummary {
  let toolCount = 0;
  let completedCount = 0;
  let runningCount = 0;
  let errorCount = 0;
  let reasoningCount = 0;
  let narrationCount = 0;
  let unrecoveredError = false;
  let tableCount = 0;
  let screenshotCount = 0;
  let hasBrowserTool = false;
  let earliestStart: number | undefined;
  let latestEnd: number | undefined;
  let summedMs = 0;
  let measuredSum = false;
  const counts = new Map<string, number>();

  for (const item of items) {
    const part = item.part;
    if (part.type === "reasoning") {
      reasoningCount++;
      const s = part.time?.start;
      const e = part.time?.end;
      if (typeof s === "number" && Number.isFinite(s)) earliestStart = earliestStart === undefined ? s : Math.min(earliestStart, s);
      if (typeof e === "number" && Number.isFinite(e)) latestEnd = latestEnd === undefined ? e : Math.max(latestEnd, e);
      continue;
    }
    if (part.type === "text") {
      narrationCount++;
      continue;
    }
    if (part.type !== "tool") continue;

    const state = part.state ?? {};
    const status = toolProblemStatus(part);
    const nested = nestedToolCalls(state);

    if (isBrowserToolName(part.tool) || nested.some(call => isBrowserToolName(call.tool))) {
      hasBrowserTool = true;
    }

    if (nested.length > 0) {
      for (const call of nested) {
        toolCount++;
        const label = toolLabel(call.tool) || call.tool;
        counts.set(label, (counts.get(label) ?? 0) + 1);
        if (call.status === "running" || call.status === "pending") runningCount++;
        else if (call.status === "error") errorCount++;
        else completedCount++;
      }
    } else {
      toolCount++;
      const label = (typeof state.title === "string" && state.title.trim()) || toolLabel(part.tool) || String(part.tool || "도구");
      counts.set(label, (counts.get(label) ?? 0) + 1);
      if (status === "running") runningCount++;
      else if (status === "error") errorCount++;
      else completedCount++;
    }

    if (status === "error" && item.autoExpandError) {
      unrecoveredError = true;
    }

    const start = state.time?.start;
    const end = state.time?.end;
    if (typeof start === "number" && Number.isFinite(start)) {
      earliestStart = earliestStart === undefined ? start : Math.min(earliestStart, start);
    }
    if (typeof end === "number" && Number.isFinite(end)) {
      latestEnd = latestEnd === undefined ? end : Math.max(latestEnd, end);
    }
    if (typeof start === "number" && typeof end === "number" && Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      summedMs += end - start;
      measuredSum = true;
    }

    const outcome = reportedOutcome(state);
    if (outcome?.data && Array.isArray(outcome.data.rows)) {
      tableCount++;
    }
    const attachments: Data[] = Array.isArray(state.attachments) ? state.attachments : [];
    const imageAttachments = attachments.filter(
      att => typeof att?.url === "string" && /^data:image\/(png|jpeg|webp|gif);/i.test(att.url),
    ).length;
    if (imageAttachments > 0) {
      screenshotCount += imageAttachments;
    } else if (status === "completed" && typeof part.tool === "string" && part.tool.endsWith("browser_screenshot")) {
      screenshotCount++;
    }
  }

  const toolBreakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"))
    .slice(0, 3)
    .map(([label, count]) => ({ label, count }));

  const spanMs = earliestStart !== undefined && latestEnd !== undefined && latestEnd >= earliestStart
    ? latestEnd - earliestStart
    : undefined;
  const totalDurationMs = spanMs !== undefined ? spanMs : measuredSum ? summedMs : undefined;

  const toolItems = items.filter(i => i.part.type === "tool");
  const runningItems = toolItems.filter(i => toolProblemStatus(i.part) === "running");
  const activeItems = runningItems.length > 0
    ? toolItems.slice(-2)
    : toolItems.slice(-1);

  return {
    toolCount,
    completedCount,
    runningCount,
    errorCount,
    reasoningCount,
    narrationCount,
    unrecoveredError,
    hasRunning: runningCount > 0,
    totalDurationMs,
    toolBreakdown,
    tableCount,
    screenshotCount,
    hasBrowserTool,
    activeItems,
  };
}

/**
 * Flattens all visible parts across an assistant turn's messages and groups consecutive
 * tool calls, reasoning blocks, and short 1-2 line progress narrations into collapsible
 * activity groups.
 */
export function buildTurnSegments(messages: UiMessage[]): TurnSegment[] {
  const flat: Array<{ key: string; messageId: string; partIndex: number; part: Data; message: UiMessage }> = [];
  for (const message of messages) {
    const parts = Array.isArray(message.parts) ? message.parts : [];
    for (let idx = 0; idx < parts.length; idx++) {
      const part = parts[idx]!;
      if (!isPartVisible(part)) continue;
      flat.push({
        key: `${message.info.id}:${part.id ?? idx}`,
        messageId: message.info.id,
        partIndex: idx,
        part,
        message,
      });
    }
  }

  // Last completed non-error tool or substantive visible text marks the turn recovery boundary.
  let lastRecovery = flat.length - 1;
  for (; lastRecovery >= 0; lastRecovery--) {
    const part = flat[lastRecovery]!.part;
    if (part.type === "tool" && toolProblemStatus(part) === "completed") break;
    if (part.type === "text" && hasVisiblePartText(part)) break;
  }

  // Precompute whether any activity core (tool or reasoning) appears after each index.
  const hasLaterActivity = new Array<boolean>(flat.length).fill(false);
  let seenActivity = false;
  for (let i = flat.length - 1; i >= 0; i--) {
    hasLaterActivity[i] = seenActivity;
    const type = flat[i]!.part.type;
    if (type === "tool" || type === "reasoning") seenActivity = true;
  }

  const segments: TurnSegment[] = [];
  let buffer: TurnPartItem[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      const only = buffer[0]!;
      if (only.part.type === "tool") {
        segments.push({ kind: "single-tool", id: only.key, item: only });
      } else {
        segments.push({ kind: "part", id: only.key, item: only });
      }
    } else {
      const hasTool = buffer.some(item => item.part.type === "tool");
      if (!hasTool) {
        // Pure reasoning/narration without any tool call renders individually without a tool-group wrapper.
        for (const item of buffer) {
          segments.push({ kind: "part", id: item.key, item });
        }
      } else {
        segments.push({
          kind: "activity-group",
          id: `grp-${buffer[0]!.key}`,
          items: buffer,
          summary: computeSummary(buffer),
        });
      }
    }
    buffer = [];
  };

  for (let i = 0; i < flat.length; i++) {
    const entry = flat[i]!;
    const autoExpandError = i >= lastRecovery;
    const type = entry.part.type;

    if (type === "tool" || type === "reasoning") {
      buffer.push({ ...entry, autoExpandError });
      continue;
    }

    if (type === "text" && hasLaterActivity[i] && isShortNarration(entry.part.text)) {
      buffer.push({ ...entry, autoExpandError, isShortNarration: true });
      continue;
    }

    flush();
    segments.push({ kind: "part", id: entry.key, item: { ...entry, autoExpandError } });
  }
  flush();

  return segments;
}

export function formatMsCompact(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded}ms`;
  if (rounded < 60_000) return `${(rounded / 1000).toFixed(1)}초`;
  const min = Math.floor(rounded / 60_000);
  const sec = Math.round((rounded % 60_000) / 1000);
  return `${min}분 ${sec}초`;
}
