import { useCallback, useEffect, useRef, useState } from "react";
import {
  callAutomationBridge,
  formatSelfHealPrompt,
  missingRequiredVariables,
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
  const [varPromptPb, setVarPromptPb] = useState<Playbook | null>(null);
  const [varValues, setVarValues] = useState<Record<string, string>>({});

  const generation = useRef(0);
  const refreshMatches = useCallback(async () => {
    const request = ++generation.current;
    if (!connected || !activeUrl || !/^https?:\/\//i.test(activeUrl)) {
      setPlaybooks([]);
      setNotes([]);
      onSiteContextChange?.("");
      return;
    }
    const [pbRes, noteRes] = await Promise.all([
      callAutomationBridge<{ playbooks: Playbook[] }>("playbook.match", { url: activeUrl }).catch(() => ({ playbooks: [] })),
      callAutomationBridge<{ notes: SiteNote[]; context: string }>("sitenote.match", { url: activeUrl, maxBytes: 1024 }).catch(() => ({ notes: [], context: "" })),
    ]);
    if (request !== generation.current) return;
    setPlaybooks(pbRes.playbooks ?? []);
    setNotes(noteRes.notes ?? []);
    onSiteContextChange?.(noteRes.context ?? "");
  }, [connected, activeUrl, onSiteContextChange]);

  useEffect(() => {
    setNotesOpen(false);
    setPlaybooks([]);
    setNotes([]);
    setVarValues({});
    onSiteContextChange?.("");
    setSelfHealPrompt("");
    setVarPromptPb(null);
    void refreshMatches();
    return () => { generation.current++; };
  }, [activeTabId, refreshMatches, onSiteContextChange]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;
    const listener = (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const m = msg as { kind?: string; event?: string; data?: { kind?: string } };
      const change = m.data?.kind;
      if (m.kind === "bridge-event" && m.event === "automation.event" &&
          (!change || change.startsWith("playbook.") || change.startsWith("sitenote."))) {
        void refreshMatches();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [refreshMatches]);

  const executePlaybook = async (pb: Playbook, variables: Record<string, string>) => {
    if (runningId) return;
    const request = generation.current;
    setRunningId(pb.id);
    setSelfHealPrompt("");
    try {
      const res = await callAutomationBridge<ReplayOutcome>("playbook.run", {
        playbookId: pb.id,
        unattended: false,
        ...(activeTabId ? { tabId: activeTabId } : {}),
        variables,
      });
      onNotice?.(res.summary);
      if (request === generation.current && res.status === "needs_self_heal" && res.selfHeal?.prompt) {
        setSelfHealPrompt(formatSelfHealPrompt(res));
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId("");
    }
  };

  const runPlaybook = (pb: Playbook) => {
    const missing = missingRequiredVariables(pb);
    if (missing.length > 0) {
      const init: Record<string, string> = {};
      for (const v of missing) init[v.name] = "";
      setVarValues(init);
      setVarPromptPb(pb);
      return;
    }
    void executePlaybook(pb, {});
  };

  const approveSuggestion = async () => {
    if (!pendingSuggestion || savingNote) return;
    const request = generation.current;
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
      if (request === generation.current) await refreshMatches();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNote(false);
    }
  };

  if (!playbooks.length && !notes.length && !pendingSuggestion && !selfHealPrompt && !varPromptPb) {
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
              disabled={!!runningId}
              title={`고속 플레이북 실행: ${pb.name}`}
              onClick={() => runPlaybook(pb)}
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

      {varPromptPb && (
        <div className="notice domain-inline-card" role="dialog" aria-label="플레이북 실행 변수 입력">
          <p><strong>{varPromptPb.name}</strong> 실행에 필요한 값을 입력하세요 (민감 값은 저장되지 않습니다):</p>
          <div className="auto-form-stack">
            {missingRequiredVariables(varPromptPb).map(v => (
              <label key={v.name}>
                {v.label || v.name}
                <input
                  type={v.sensitive ? "password" : "text"}
                  autoComplete="off"
                  value={varValues[v.name] ?? ""}
                  onChange={e => setVarValues(prev => ({ ...prev, [v.name]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <div className="domain-card-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                const pb = varPromptPb;
                const vals = { ...varValues };
                setVarPromptPb(null);
                setVarValues({});
                void executePlaybook(pb, vals);
              }}
            >
              실행
            </button>
            <button type="button" className="quiet" onClick={() => { setVarPromptPb(null); setVarValues({}); }}>취소</button>
          </div>
        </div>
      )}

      {selfHealPrompt && (
        <div className="notice domain-inline-card" role="status">
          <p>고속 재실행이 UI 변경으로 중단되었습니다. 현재 스냅샷과 함께 AI 자가복구를 대화로 요청할 수 있습니다.</p>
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
