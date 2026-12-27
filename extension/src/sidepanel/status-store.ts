import type { ConnStatus } from "../background/bridge-connection";

export type Operation = { id: string; tabs: number[]; currentTab: number; state: string; clientId?: string; currentTabClosed?: boolean; paused?: boolean; /** The OpenCode session that made it, when the Bridge knows (v2). */ sessionId?: string };
export type BrowserInfo = { clientId: string; connected: boolean; selected: boolean; browserName?: "chrome" | "edge" | "chromium" };
export type TimelineEntry = { atMs: number; operationId?: string | null; tool: string; summary: string; outcome: string };
export type PanelState = { conn: ConnStatus; operation: Operation | null; operations: Operation[]; browsers: BrowserInfo[]; mcpClients: string[]; timeline: TimelineEntry[]; stopping: boolean; stopped: boolean; error: string | null };
// Until the background answers, the connection is being established, not down.
export const initialPanelState: PanelState = { conn: { state: "connecting" }, operation: null, operations: [], browsers: [], mcpClients: [], timeline: [], stopping: false, stopped: false, error: null };

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
const isOperation = (value: unknown): value is Operation => object(value) && typeof value.id === "string" && Array.isArray(value.tabs) && value.tabs.every(Number.isInteger) && typeof value.currentTab === "number" && typeof value.state === "string";
const isBrowser = (value: unknown): value is BrowserInfo => object(value) && typeof value.clientId === "string" && typeof value.connected === "boolean" && typeof value.selected === "boolean";
const isEntry = (value: unknown): value is TimelineEntry => object(value) && typeof value.atMs === "number" && typeof value.tool === "string" && typeof value.summary === "string" && typeof value.outcome === "string";

export function reduceStatus(state: PanelState, message: unknown): PanelState {
  if (!object(message)) return state;
  if (message.kind === "conn-status" && object(message.status) && ["unpaired", "connecting", "connected", "auth_failed", "not_paired", "disconnected"].includes(String(message.status.state))) {
    const conn = message.status as ConnStatus;
    return { ...state, conn, ...(conn.state !== "connected" ? { operation: null, operations: [], browsers: [], mcpClients: [], stopping: false, stopped: false } : { error: null }) };
  }
  if (message.kind === "bridge-event" && message.event === "status.changed" && object(message.data)) {
    const data = message.data;
    if (!(data.operation === null || isOperation(data.operation)) || !Array.isArray(data.browsers) || !data.browsers.every(isBrowser) || !Array.isArray(data.timeline) || !data.timeline.every(isEntry)) return state;
    const operation = data.operation;
    // Every running operation; an older Bridge sends only the oldest.
    const operations = Array.isArray(data.operations) ? data.operations.filter(isOperation) : operation ? [operation] : [];
    const mcpClients = Array.isArray(data.mcpClients) ? data.mcpClients.filter((c): c is string => typeof c === "string" && c.length > 0) : state.mcpClients;
    return { ...state, operation, operations, browsers: data.browsers, mcpClients, timeline: data.timeline.slice(-20), stopping: !!operation && operation.id === state.operation?.id && state.stopping, stopped: operation ? false : state.stopped };
  }
  if (message.kind === "stop-requested") return { ...state, stopping: true, stopped: false, error: null };
  if (message.kind === "stop-completed") {
    const replacement = state.operation && state.operation.id !== message.operationId;
    return { ...state, operation: replacement ? state.operation : null, operations: state.operations.filter(op => op.id !== message.operationId), stopping: false, stopped: !replacement && message.confirmed !== false, error: null };
  }
  if (message.kind === "request-failed" && typeof message.message === "string") return { ...state, stopping: false, error: message.message };
  if (message.kind === "clear-error") return { ...state, error: null };
  return state;
}
