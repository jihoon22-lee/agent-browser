import { useState } from "react";
import { callAutomationBridge, type Playbook, type PlaybookStep, type SelfHealContext } from "./automation-types";

export type ToolCallSample = {
  tool: string;
  input?: Record<string, unknown>;
  ok?: boolean;
};

export type SelfHealPatchProposal = {
  playbookId: string;
  playbookName: string;
  stepIndex: number;
  beforeStep: PlaybookStep;
  afterStep: PlaybookStep;
  summary: string;
};

/**
 * Inspects successful browser tool calls from an AI recovery turn and builds a 1-step playbook
 * patch proposal when the model replaced a broken target (`find`, `option`, `key`, or `url`).
 */
export function extractSelfHealPatchCandidate(
  selfHeal: SelfHealContext,
  calls: ToolCallSample[],
): SelfHealPatchProposal | null {
  const failedTool = selfHeal.failedStep.tool.replace(/^browser_/, "");
  const matching = [...calls]
    .reverse()
    .find(c => {
      if (c.ok === false) return false;
      const tool = c.tool.replace(/^browser_/, "");
      if (tool !== failedTool) return false;
      const input = c.input ?? {};
      const nextFind = typeof input.find === "string" ? input.find.trim() : "";
      const nextOpt = typeof input.option === "string" ? input.option.trim() : "";
      const nextUrl = typeof input.url === "string" ? input.url.trim() : "";
      return Boolean(
        (nextFind && nextFind !== (selfHeal.failedStep.find ?? "").trim()) ||
        (nextOpt && nextOpt !== (selfHeal.failedStep.option ?? "").trim()) ||
        (nextUrl && nextUrl !== (selfHeal.failedStep.url ?? "").trim()),
      );
    });
  if (!matching || !matching.input) return null;

  const afterStep: PlaybookStep = { ...selfHeal.failedStep };
  const changes: string[] = [];
  if (typeof matching.input.find === "string" && matching.input.find.trim() && matching.input.find.trim() !== afterStep.find) {
    changes.push(`대상: '${afterStep.find ?? "-"}' → '${matching.input.find.trim()}'`);
    afterStep.find = matching.input.find.trim();
  }
  if (typeof matching.input.option === "string" && matching.input.option.trim() && matching.input.option.trim() !== afterStep.option) {
    changes.push(`옵션: '${afterStep.option ?? "-"}' → '${matching.input.option.trim()}'`);
    afterStep.option = matching.input.option.trim();
  }
  if (typeof matching.input.url === "string" && matching.input.url.trim() && matching.input.url.trim() !== afterStep.url) {
    changes.push(`URL: '${afterStep.url ?? "-"}' → '${matching.input.url.trim()}'`);
    afterStep.url = matching.input.url.trim();
  }
  if (changes.length === 0) return null;

  return {
    playbookId: selfHeal.playbookId,
    playbookName: selfHeal.playbookName,
    stepIndex: selfHeal.failedStepIndex,
    beforeStep: selfHeal.failedStep,
    afterStep,
    summary: changes.join(" · "),
  };
}

export function SelfHealPatchCard({
  proposal,
  onApplied,
  onDismiss,
}: {
  proposal: SelfHealPatchProposal;
  onApplied?: (playbook: Playbook) => void;
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [appliedRev, setAppliedRev] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const applyPatch = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await callAutomationBridge<{ playbook: Playbook; revisionId: string }>(
        "playbook.applyPatch",
        {
          playbookId: proposal.playbookId,
          stepIndex: proposal.stepIndex,
          step: proposal.afterStep,
        },
      );
      setAppliedRev(res.revisionId);
      setStatusMsg(`'${proposal.playbookName}' ${proposal.stepIndex + 1}단계를 업데이트했습니다.`);
      onApplied?.(res.playbook);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const rollback = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await callAutomationBridge<{ playbook: Playbook }>(
        "playbook.rollback",
        { playbookId: proposal.playbookId, ...(appliedRev ? { revisionId: appliedRev } : {}) },
      );
      setAppliedRev(null);
      setStatusMsg(`'${proposal.playbookName}'을(를) 직전 버전으로 되돌렸습니다.`);
      onApplied?.(res.playbook);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="self-heal-patch-card" aria-label="플레이북 자가복구 패치 제안">
      <div className="section-heading">
        <strong>플레이북 자동 패치 제안 · {proposal.playbookName} ({proposal.stepIndex + 1}단계)</strong>
        <button type="button" className="quiet" onClick={onDismiss}>닫기</button>
      </div>
      <p className="muted">{proposal.summary}</p>
      <pre className="a2ui-diff-body">
        <span className="diff-del">- {proposal.beforeStep.tool} {proposal.beforeStep.find ?? proposal.beforeStep.url ?? ""}{"\n"}</span>
        <span className="diff-add">+ {proposal.afterStep.tool} {proposal.afterStep.find ?? proposal.afterStep.url ?? ""}{"\n"}</span>
      </pre>
      {statusMsg && <p className="notice" role="status">{statusMsg}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="toolbar">
        {!appliedRev ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void applyPatch()}>
            {busy ? "적용 중…" : "이 수정 저장"}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => void rollback()}>
            {busy ? "복원 중…" : "직전 버전으로 되돌리기"}
          </button>
        )}
      </div>
    </aside>
  );
}
