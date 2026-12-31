import { focusTab } from "./focus-tab";

export type PlaybookVariable = {
  name: string;
  label: string;
  defaultValue: string;
  required: boolean;
  sensitive: boolean;
};

export type PlaybookStep = {
  id: string;
  tool: string;
  find?: string;
  role?: string;
  mode?: "click" | "double" | "right" | "hover";
  text?: string;
  option?: string;
  checked?: boolean;
  key?: string;
  url?: string;
  direction?: string;
  kind?: string;
  waitFor?: Record<string, unknown>;
  context?: string;
  optional?: boolean;
  saveAs?: string;
  repeatNext?: { nextFind: string; maxPages?: number };
  highRisk: boolean;
  note?: string;
};

export type Playbook = {
  id: string;
  name: string;
  description: string;
  startUrl: string;
  urlPatterns: string[];
  variables: PlaybookVariable[];
  steps: PlaybookStep[];
  markdown: string;
  allowUnattendedWrite: boolean;
  /** Which rules judged the stored steps; the Bridge fills it in. */
  riskRules?: number;
  createdAt: number;
  updatedAt: number;
};

export type SiteNote = {
  id: string;
  origin: string;
  urlPattern?: string;
  title: string;
  notes: string;
  approvedByUser: boolean;
  createdAt: number;
  updatedAt: number;
};

export type ScheduleTrigger =
  | { type: "every"; minutes: number }
  | { type: "cron"; expr: string; tzOffsetMinutes: number }
  | { type: "at"; atMs: number };

export type ScheduleJob = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: ScheduleTrigger;
  missedPolicy: "skip" | "run_once";
  sessionIsolation: "per_run" | "dedicated";
  profileId?: string;
  playbookId?: string;
  prompt: string;
  variables: Record<string, string>;
  allowUnattendedWrite: boolean;
  nextDueAt?: number;
  lastRunAt?: number;
  lastStatus: string;
  lastSummary: string;
  /** The conversation it keeps to, and the environment that holds it. */
  dedicatedSessionId?: string;
  dedicatedProfileId?: string;
  runCount: number;
  createdAt: number;
  updatedAt: number;
};

export type PageWatchRecord = {
  id: string;
  name: string;
  enabled: boolean;
  url: string;
  intervalMinutes: number;
  condition: Record<string, unknown>;
  profileId?: string;
  playbookId?: string;
  prompt: string;
  variables: Record<string, string>;
  allowUnattendedWrite: boolean;
  sessionIsolation: "per_run" | "dedicated";
  dedicatedSessionId?: string;
  dedicatedProfileId?: string;
  lastCheckedAt?: number;
  lastChangedAt?: number;
  lastStatus: string;
  lastSummary: string;
  triggerCount: number;
  createdAt: number;
  updatedAt: number;
};

export type InboxItem = {
  id: string;
  kind: string;
  title: string;
  summary: string;
  severity: "info" | "ok" | "warn" | "error" | string;
  createdAt: number;
  read: boolean;
  tabId?: number;
  url?: string;
  auditId?: string;
  handoffId?: string;
  playbookId?: string;
  sessionId?: string;
  /** The environment of that conversation. */
  profileId?: string;
};

export type HandoffPause = {
  id: string;
  reason: "login_redirect" | "captcha2fa" | "unapproved_write" | "payment" | "repeated_failure";
  title: string;
  detail: string;
  operationId?: string;
  tabId?: number;
  url?: string;
  playbookId?: string;
  batchId?: string;
  batchRowIndex?: number;
  resumeStep?: number;
  resumeVariables?: Record<string, string>;
  /** Going on means doing the step that waits, not only leaving the page as it is. */
  approveStep?: boolean;
  createdAt: number;
  resuming?: boolean;
  resolved: boolean;
  resolvedAt?: number;
};

export type AuditStep = {
  index: number;
  atMs: number;
  kind: string;
  tool: string;
  target: string;
  outcome: string;
  url?: string;
  paramsRedacted?: unknown;
  diffSummary?: string;
  thumbnailDataUrl?: string;
};

export type AuditRun = {
  id: string;
  source: string;
  title: string;
  playbookId?: string;
  batchId?: string;
  operationId?: string;
  status: string;
  startedAt: number;
  finishedAt: number;
  summary: string;
  steps: AuditStep[];
};

export type AuditSummary = Omit<AuditRun, "operationId" | "steps"> & { stepCount: number };

export type TabularData = {
  columns: string[];
  rows: Array<Record<string, string>>;
  sheet?: string;
  sheets?: string[];
};

export type BatchRow = {
  index: number;
  values: Record<string, string>;
  status: "pending" | "running" | "succeeded" | "failed" | "paused_handoff" | "needs_review" | "skipped";
  error?: string;
  auditId?: string;
  attempts: number;
};

export type BatchJob = {
  id: string;
  name: string;
  playbookId: string;
  columnMap: Record<string, string>;
  allowUnattendedWrite: boolean;
  status: string;
  currentRow: number;
  tabId?: number;
  columns: string[];
  rows: BatchRow[];
  createdAt: number;
  updatedAt: number;
};

export type BatchSummary = Pick<BatchJob, "id" | "name" | "status" | "playbookId" | "currentRow" | "updatedAt"> & {
  total: number;
  succeeded: number;
  failed: number;
  paused: number;
  needsReview: number;
  revision: number;
};
export type BatchPage = BatchSummary & Pick<BatchJob, "columns" | "rows">;
export type SelfHealContext = {
  playbookId: string;
  playbookName: string;
  failedStepIndex: number;
  failedStep: PlaybookStep;
  errorCode: string;
  errorMessage: string;
  snapshot: unknown;
  prompt: string;
};

export type ReplayOutcome = {
  status: "ok" | "paused_handoff" | "needs_self_heal" | "execution_unknown" | "failed";
  completedSteps: number;
  totalSteps: number;
  operationId?: string;
  tabId?: number;
  auditId?: string;
  handoff?: HandoffPause;
  selfHeal?: SelfHealContext;
  extracted?: unknown[];
  summary: string;
};

export function missingRequiredVariables(pb: Playbook): PlaybookVariable[] {
  return (pb.variables ?? []).filter(v => v.required && (v.sensitive || !v.defaultValue.trim()));
}

/** What asks an agent to go on where a run failed; empty when there is nothing to ask. The agent reads the page itself. What the page said when the run stopped does not belong among the user's words. */
export const formatSelfHealPrompt = ({ status, selfHeal, tabId }: Partial<ReplayOutcome>): string =>
  status === "needs_self_heal" && selfHeal?.prompt ? selfHeal.prompt + (typeof tabId === "number" ? `\n작업 탭 ID: ${tabId}` : "") : "";

export async function callAutomationBridge<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const response = await chrome.runtime.sendMessage({ kind: "bridge", method, params });
  if (!response?.ok) {
    const err = response?.error;
    throw new Error(err?.message || err?.code || `Bridge 호출 실패: ${method}`);
  }
  return response.result as T;
}

/** Shows a record or a table job in a full tab; `playbookId` starts a new table job with that playbook.
 * The tab that has it already comes to the front: a table only runs in one. */
export async function openAutomationCanvas(mode: "audit" | "batch", id?: string, playbookId?: string): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.tabs?.create || !chrome.runtime?.getURL) return;
  const qp = new URLSearchParams({ mode });
  if (id) qp.set(mode === "audit" ? "auditId" : "batchId", id);
  if (playbookId) qp.set("playbookId", playbookId);
  const url = chrome.runtime.getURL(`src/canvas/index.html?${qp.toString()}`);
  const [there] = id ? await chrome.tabs.query({ url }).catch(() => []) : [];
  if (there?.id === undefined || !await focusTab(there.id)) await chrome.tabs.create({ url });
}
