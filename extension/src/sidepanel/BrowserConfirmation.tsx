import { useState } from "react";
import { AlertIcon } from "./Icons";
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

/** Yes or no to the Bridge's question. The question is the Bridge's own text (it names only the site), shown as text. */
export function ConfirmationCard({ request, onReplyForm }: { request: Data; onReplyForm: (request: Data, answer: Record<string, unknown> | null) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answer = async (confirm: boolean) => { if (busy) return; setBusy(true); try { await onReplyForm(request, { confirm }); } finally { setBusy(false); } };
  const message = typeof request.metadata?.message === "string" && request.metadata.message.trim() ? request.metadata.message : "AgentBrowser가 되돌릴 수 없는 브라우저 작업을 하려고 합니다. 진행할까요?";
  return <article className="request-card permission-card" aria-label="브라우저 작업 확인"><h3><AlertIcon size={14} /> 브라우저 작업 확인</h3><p className="permission-message">{message}</p>
    <div className="toolbar"><button className="primary" disabled={busy} onClick={() => void answer(true)}>진행 허용</button><button disabled={busy} onClick={() => void answer(false)}>거부</button></div><small>거부하면 이 작업은 실행되지 않고, 에이전트에게 확인받지 못했다고 전달됩니다.</small></article>;
}
