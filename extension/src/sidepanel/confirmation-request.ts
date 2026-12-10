import type { Data } from "./workbench-state";

/** The MCP server name AgentBrowser is registered under, by the installer and in the Bridge-run OpenCode. */
const BROWSER_SERVER = "browser";

/**
 * The Bridge's question before an action the browser refused for the user's sake: closing a tab with edited
 * input, or leaving a page through the leave-page warning the agent's own action raised. OpenCode v2 shows it
 * as a global form (sessionID "global", tied to no conversation) with one yes/no field.
 */
export function isBrowserConfirmation(request: Data): boolean {
  const fields = Array.isArray(request?.fields) ? request.fields : [];
  return request?.kind === "form" && request.sessionID === "global"
    && request.metadata?.kind === "mcp-elicitation" && request.metadata?.server === BROWSER_SERVER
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
  return isBrowserConfirmation(request) && (typeof at !== "string" || place(at) === place(directory));
}

/**
 * Whether this conversation has the kind of call the Bridge asks about still in flight: closing a tab, or
 * accepting a dialog. The form itself names no conversation, so several running in one project are told apart
 * by whose call is waiting.
 */
export function awaitsConfirmation(messages: Data[]): boolean {
  return messages.some(message => Array.isArray(message?.parts) && message.parts.some((part: Data) => {
    if (part?.type !== "tool" || !["pending", "running"].includes(part.state?.status)) return false;
    // OpenCode prefixes an MCP tool with its server's name.
    const tool = String(part.tool ?? "").replace(/^browser_(?=browser_)/, ""), input = part.state?.input ?? {};
    return (tool === "browser_tabs" && input.action === "close") || (tool === "browser_dialog" && input.action === "respond" && input.accept === true);
  }));
}
