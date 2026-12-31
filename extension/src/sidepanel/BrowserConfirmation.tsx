import { useState } from "react";
import { AlertIcon } from "./Icons";
import type { Data } from "./workbench-state";

export { awaitsConfirmation, confirmationHere, isBrowserConfirmation } from "./confirmation-request";

/** Yes or no before one browser action. Render the site and quoted control name as plain text. */
export function AskCard({ message, note, onAnswer }: { message: string; note: string; onAnswer: (accepted: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answer = async (accepted: boolean) => { if (busy) return; setBusy(true); try { await onAnswer(accepted); } finally { setBusy(false); } };
  return <article className="request-card permission-card" aria-label="브라우저 작업 확인"><h3><AlertIcon size={14} /> 브라우저 작업 확인</h3><p className="permission-message">{message}</p>
    <div className="toolbar"><button className="primary" disabled={busy} onClick={() => void answer(true)}>진행 허용</button><button disabled={busy} onClick={() => void answer(false)}>거부</button></div><small>{note}</small></article>;
}

/** The Bridge's question as the harness shows it in this conversation. */
export function ConfirmationCard({ request, onReplyForm }: { request: Data; onReplyForm: (request: Data, answer: Record<string, unknown> | null) => Promise<void> }) {
  const message = typeof request.metadata?.message === "string" && request.metadata.message.trim() ? request.metadata.message : "AgentBrowser가 되돌릴 수 없는 브라우저 작업을 하려고 합니다. 진행할까요?";
  return <AskCard message={message} note="거부하면 이 작업은 실행되지 않고, 에이전트에게 확인받지 못했다고 전달됩니다." onAnswer={confirm => onReplyForm(request, { confirm })} />;
}
