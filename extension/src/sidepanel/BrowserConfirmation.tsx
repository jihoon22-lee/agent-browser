import { useState } from "react";
import { AlertIcon } from "./Icons";
import type { Data } from "./workbench-state";

export { awaitsConfirmation, confirmationHere, isBrowserConfirmation } from "./confirmation-request";

/** Yes or no to the Bridge's question. The question is the Bridge's own text (it names only the site), shown as text. */
export function ConfirmationCard({ request, onReplyForm }: { request: Data; onReplyForm: (request: Data, answer: Record<string, unknown> | null) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answer = async (confirm: boolean) => { if (busy) return; setBusy(true); try { await onReplyForm(request, { confirm }); } finally { setBusy(false); } };
  const message = typeof request.metadata?.message === "string" && request.metadata.message.trim() ? request.metadata.message : "AgentBrowser가 되돌릴 수 없는 브라우저 작업을 하려고 합니다. 진행할까요?";
  return <article className="request-card permission-card" aria-label="브라우저 작업 확인"><h3><AlertIcon size={14} /> 브라우저 작업 확인</h3><p className="permission-message">{message}</p>
    <div className="toolbar"><button className="primary" disabled={busy} onClick={() => void answer(true)}>진행 허용</button><button disabled={busy} onClick={() => void answer(false)}>거부</button></div><small>거부하면 이 작업은 실행되지 않고, 에이전트에게 확인받지 못했다고 전달됩니다.</small></article>;
}
