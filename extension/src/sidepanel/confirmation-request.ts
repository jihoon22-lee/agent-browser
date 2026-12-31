import type { Data } from "./workbench-state";

import type { RequestLease } from "./request-target";
import { nestedToolCalls } from "./tool-names";

/**
 * The MCP server names AgentBrowser is registered under: `browser` by the installer and in the Bridge-run
 * OpenCode, `agentbrowser` when the Bridge starts a v2 runtime in Code Mode.
 */
const BROWSER_SERVERS = ["browser", "agentbrowser"];

/**
 * The Bridge's question before an action the browser refused for the user's sake: closing a tab with edited
 * input, leaving a page with unsaved changes, or a click or key press the user wants to be asked about. OpenCode v2 shows it
 * as a global form (sessionID "global", tied to no conversation) with one yes/no field.
 */
export function isBrowserConfirmation(request: Data): boolean {
  const fields = Array.isArray(request?.fields) ? request.fields : [];
  if (request?.kind === "form" && request.metadata?.kind === "browser-confirmation"
      && typeof request.sessionID === "string" && request.sessionID.startsWith("ag_"))
    return fields.length === 1 && fields[0]?.key === "confirm" && fields[0]?.type === "boolean";
  return request?.kind === "form" && request.sessionID === "global"
    && request.metadata?.kind === "mcp-elicitation" && BROWSER_SERVERS.includes(request.metadata?.server)
    && fields.length === 1 && fields[0]?.key === "confirm" && fields[0]?.type === "boolean";
}

/** A trailing separator never matters; a Windows path names the same folder in any case or slash. */
function place(directory: string): string {
  const trimmed = directory.replace(/[\\/]+$/, "");
  return /^[a-z]:([\\/]|$)/i.test(trimmed) ? trimmed.replace(/\//g, "\\").toLowerCase() : trimmed;
}

/** A confirmation asked in this project. A listed form carries no location: the list was already this project's. */
export function confirmationHere(request: Data, directory: string): boolean {
  const at = request?.location?.directory;
  return request?.sessionID === "global" && isBrowserConfirmation(request) && (typeof at !== "string" || place(at) === place(directory));
}

function requestedTool(form?: Data): string | undefined {
  // OpenCode forwards the Bridge message, but drops the call and session IDs.
  // Match the fixed question at the end, never a substring of a page-controlled name.
  const message = String(form?.metadata?.message ?? "").trim();
  return message.endsWith("이 클릭을 한 번 허용할까요?") ? "browser_click"
    : message.endsWith("이 키 입력을 한 번 허용할까요?") ? "browser_press"
    : message.endsWith("탭을 닫을까요?") ? "browser_tabs"
    : message.endsWith("페이지를 나갈까요?") ? "browser_dialog" : undefined;
}

export type PendingConfirmation = { requestId: string; tool: string; message: string };

export function pendingConfirmations(value: unknown): PendingConfirmation[] {
  const list = (value as Data | undefined)?.pending;
  return Array.isArray(list) ? list.filter(p => typeof p?.requestId === "string"
    && typeof p.tool === "string" && typeof p.message === "string") : [];
}

/** Correlate only a unique live request. Identical questions can occur on the same site. */
export function confirmationOwner(form: Data, scope: Pick<RequestLease, "profileId" | "directory">,
    leases: RequestLease[], pending: PendingConfirmation[], questions: Data[]): string | undefined {
  const tool = requestedTool(form);
  if (!tool || !confirmationHere(form, scope.directory)) return;
  const message = form.metadata.message;
  if (questions.some(other => other.id !== form.id && confirmationHere(other, scope.directory)
    && other.metadata.message === message)) return;
  const ids = pending.filter(p => p.tool === tool && p.message === message && leases.some(l =>
    l.requestId === p.requestId && l.profileId === scope.profileId && place(l.directory) === place(scope.directory)));
  return ids.length === 1 ? ids[0]!.requestId : undefined;
}

/**
 * Whether this conversation has the kind of call the Bridge asks about still in flight: closing a tab,
 * accepting a dialog, clicking a button or pressing a key. The form itself names no conversation, so several running in one project are told apart
 * by whose call is waiting.
 */
export function awaitsConfirmation(messages: Data[], form?: Data): boolean {
  const requested = requestedTool(form);
  const matches = (tool: string, input?: Data) => (!form || requested === tool) && asksFirst(tool, input);
  return messages.some(message => Array.isArray(message?.parts) && message.parts.some((part: Data) => {
    if (part?.type !== "tool" || !["pending", "running"].includes(part.state?.status)) return false;
    // A Code Mode script's calls are reported as `<server>.<tool>` while it runs.
    if (part.tool === "execute") return nestedToolCalls(part.state).some(call => call.status === "running" && matches(call.tool.replace(/^(?:agent)?browser\.(?=browser_)/, ""), call.input as Data | undefined));
    // OpenCode prefixes an MCP tool with its server's name.
    return matches(String(part.tool ?? "").replace(/^(?:agent)?browser_(?=browser_)/, ""), part.state?.input);
  }));
}
function asksFirst(tool: string, input: Data = {}): boolean {
  return (tool === "browser_click" && [undefined, null, "click", "double"].includes(input?.mode) && input?.newTab !== true)
    || tool === "browser_press" || (tool === "browser_tabs" && input?.action === "close") || (tool === "browser_dialog" && input?.action === "respond" && input?.accept === true);
}
