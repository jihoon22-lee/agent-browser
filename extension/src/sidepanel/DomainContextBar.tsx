import { useEffect, useState } from "react";
import {
  callAutomationBridge,
  type Playbook,
  type ReplayOutcome,
  type SiteNote,
} from "./automation-types";

export type SiteNoteSuggestion = {
  origin: string;
  urlPattern?: string;
  title: string;
  notes: string;
};

type Props = {
  connected: boolean;
  activeTabId?: number;
  activeUrl?: string;
  pendingSuggestion?: SiteNoteSuggestion | null;
  onDismissSuggestion?: () => void;
  onSiteContextChange?: (context: string) => void;
  onSelfHealPrompt?: (prompt: string) => void;
  onNotice?: (text: string) => void;
};

/**
 * Slim single-line domain suggestion bar in the Chat view.
 * Renders `null` whenever no playbooks, approved site notes, or learning suggestions match
 * the active tab URL so narrow-panel W15 heights remain completely untouched.
 */
export function DomainContextBar({
  connected,
  activeTabId,
  activeUrl,
  pendingSuggestion,
  onDismissSuggestion,
  onSiteContextChange,
  onSelfHealPrompt,
  onNotice,
}: Props) {
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [notes, setNotes] = useState<SiteNote[]>([]);
  const [notesOpen, setNotesOpen] = useState(false);
  const [runningId, setRunningId] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [selfHealPrompt, setSelfHealPrompt] = useState("");

  useEffect(() => {
    if (!connected || !activeUrl || !/^https?:\/\//i.test(activeUrl)) {
      setPlaybooks([]);
      setNotes([]);
      onSiteContextChange?.("");
      return;
    }
    let live = true;
    void Promise.all([
      callAutomationBridge<{ playbooks: Playbook[] }>("playbook.match", { url: activeUrl }).catch(() => ({ playbooks: [] })),
      callAutomationBridge<{ notes: SiteNote[]; context: string }>("sitenote.match", { url: activeUrl, maxBytes: 1024 }).catch(() => ({ notes: [], context: "" })),
    ]).then(([pbRes, noteRes]) => {
      if (!live) return;
      setPlaybooks(pbRes.playbooks ?? []);
      setNotes(noteRes.notes ?? []);
      onSiteContextChange?.(noteRes.context ?? "");
    });
    return () => { live = false; };
  }, [connected, activeUrl]);

  const runPlaybook = async (pb: Playbook) => {
    if (runningId) return;
    setRunningId(pb.id);
    setSelfHealPrompt("");
    try {
      const res = await callAutomationBridge<ReplayOutcome>("playbook.run", {
        playbookId: pb.id,
        unattended: false,
        ...(activeTabId ? { tabId: activeTabId } : {}),
        variables: {},
      });
      onNotice?.(res.summary);
      if (res.status === "needs_self_heal" && res.selfHeal?.prompt) {
        setSelfHealPrompt(res.selfHeal.prompt);
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId("");
    }
  };

  const approveSuggestion = async () => {
    if (!pendingSuggestion || savingNote) return;
    setSavingNote(true);
    try {
      const id = `sn-${Date.now().toString(36)}`;
      await callAutomationBridge("sitenote.save", {
        note: {
          id,
          origin: pendingSuggestion.origin,
          ...(pendingSuggestion.urlPattern ? { urlPattern: pendingSuggestion.urlPattern } : {}),
          title: pendingSuggestion.title,
          notes: pendingSuggestion.notes,
          approvedByUser: true,
        },
      });
      onNotice?.(`사이트 메모를 저장했습니다: ${pendingSuggestion.title}`);
      onDismissSuggestion?.();
      if (activeUrl) {
        const refreshed = await callAutomationBridge<{ notes: SiteNote[]; context: string }>("sitenote.match", { url: activeUrl, maxBytes: 1024 });
        setNotes(refreshed.notes ?? []);
        onSiteContextChange?.(refreshed.context ?? "");
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNote(false);
    }
  };

  if (!playbooks.length && !notes.length && !pendingSuggestion && !selfHealPrompt) {
    return null;
  }

  return (
    <div className="domain-context-wrap">
      {(playbooks.length > 0 || notes.length > 0) && (
        <div className="domain-context-bar" role="region" aria-label="현재 사이트 자동화 제안">
          {playbooks.slice(0, 3).map(pb => (
            <button
              key={pb.id}
              type="button"
              className="domain-chip"
              disabled={runningId === pb.id}
              title={`고속 플레이북 실행: ${pb.name}`}
              onClick={() => void runPlaybook(pb)}
            >
              {runningId === pb.id ? "실행 중…" : `▶ ${pb.name}`}
            </button>
          ))}
          {notes.length > 0 && (
            <button
              type="button"
              className="domain-chip domain-chip-note"
              aria-expanded={notesOpen}
              onClick={() => setNotesOpen(v => !v)}
            >
              사이트 메모 {notes.length}
            </button>
          )}
        </div>
      )}

      {notesOpen && notes.length > 0 && (
        <div className="domain-notes-popover">
          {notes.map(n => (
            <p key={n.id}><strong>{n.title}:</strong> {n.notes}</p>
          ))}
        </div>
      )}

      {selfHealPrompt && (
        <div className="notice domain-inline-card" role="status">
          <p>고속 재실행이 UI 변경으로 중단되었습니다. AI 자가복구를 대화로 요청할 수 있습니다.</p>
          <div className="domain-card-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                onSelfHealPrompt?.(selfHealPrompt);
                setSelfHealPrompt("");
              }}
            >
              AI 자가복구 요청
            </button>
            <button type="button" className="quiet" onClick={() => setSelfHealPrompt("")}>닫기</button>
          </div>
        </div>
      )}

      {pendingSuggestion && (
        <div className="notice domain-inline-card" role="region" aria-label="사이트 메모 추가 승인">
          <p><strong>사이트 메모에 추가할까요?</strong> ({pendingSuggestion.origin})</p>
          <p>{pendingSuggestion.title}: {pendingSuggestion.notes}</p>
          <div className="domain-card-actions">
            <button type="button" className="primary" disabled={savingNote} onClick={() => void approveSuggestion()}>
              {savingNote ? "저장 중…" : "승인 후 저장"}
            </button>
            <button type="button" className="quiet" onClick={() => onDismissSuggestion?.()}>무시</button>
          </div>
        </div>
      )}
    </div>
  );
}
