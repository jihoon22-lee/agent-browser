import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { NoteIcon, PlayIcon } from "./Icons";
import {
  callAutomationBridge,
  formatSelfHealPrompt,
  missingRequiredVariables,
  type Playbook,
  type ReplayOutcome,
  type SiteNote,
} from "./automation-types";
import { onAutomationChange } from "./automation-events";
import { given, missingValue, ValueFields, type Values } from "./automation/ValueFields";

/** The words of the automation screens; they come with the first run, not with the panel. */
const words = () => import("./automation/text");

export type SiteNoteSuggestion = {
  origin: string;
  urlPattern?: string;
  title: string;
  notes: string;
};

type Props = {
  /** Shown first on the same line, whether or not anything matches: the page the next message works on. */
  lead?: ReactNode;
  connected: boolean;
  activeTabId?: number;
  activeUrl?: string;
  pendingSuggestion?: SiteNoteSuggestion | null;
  onDismissSuggestion?: () => void;
  onSiteContextChange?: (context: string) => void;
  onSelfHealPrompt?: (prompt: string) => void;
  onNotice?: (text: string) => void;
  /** Where a run of this playbook that waits for the user goes on. */
  onOpenAutomation?: (playbookId: string) => void;
  /** Leaves a text in the input for the user to send. */
  onDraft?: (text: string) => void;
};

/**
 * One line above the message: the page it works on, then the playbooks and site notes that match this page.
 * Without a `lead` it renders nothing until something matches.
 */
export function DomainContextBar({
  lead,
  connected,
  activeTabId,
  activeUrl,
  pendingSuggestion,
  onDismissSuggestion,
  onSiteContextChange,
  onSelfHealPrompt,
  onNotice,
  onOpenAutomation,
  onDraft,
}: Props) {
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [notes, setNotes] = useState<SiteNote[]>([]);
  const [notesOpen, setNotesOpen] = useState(false);
  const [runningId, setRunningId] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [selfHeal, setSelfHeal] = useState("");
  const [waiting, setWaiting] = useState<{ id: string; text: string }>();
  const [asking, setAsking] = useState<Playbook | null>(null);
  const [values, setValues] = useState<Values>({});
  const asked = asking ? missingRequiredVariables(asking) : [], ask = (pb: Playbook | null) => { setAsking(pb); setValues({}); };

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
    onSiteContextChange?.("");
    ask(null);
    void refreshMatches();
    return () => { generation.current++; };
  }, [activeTabId, refreshMatches, onSiteContextChange]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;
    return onAutomationChange(what => { if (["", "playbook", "sitenote"].includes(what)) void refreshMatches(); });
  }, [refreshMatches]);

  const fail = async (error: unknown) => onNotice?.((await words()).explain(error instanceof Error ? error.message : String(error)).text);
  const executePlaybook = async (pb: Playbook, variables: Values) => {
    if (runningId) return;
    setRunningId(pb.id);
    setSelfHeal("");
    setWaiting(undefined);
    try {
      const res = await callAutomationBridge<ReplayOutcome>("playbook.run", {
        playbookId: pb.id,
        unattended: false,
        ...(activeTabId ? { tabId: activeTabId } : {}),
        variables,
      });
      const { runText, stopText } = await words();
      // Most runs leave the page they were started on. What came of one is told wherever the user is by then.
      if (res.handoff) {
        const { name, why, detail } = stopText(res.handoff);
        setWaiting({ id: pb.id, text: `‘${name}’ · ${why}. ${detail ?? ""}`.trim() });
        return;
      }
      onNotice?.(runText(res.summary));
      setSelfHeal(formatSelfHealPrompt(res));
    } catch (err) { await fail(err); }
    finally { setRunningId(""); }
  };

  const runPlaybook = (pb: Playbook) => {
    if (!pb.steps.length) void words().then(({ proseRequest }) => onDraft?.(proseRequest(pb)));
    else if (missingRequiredVariables(pb).length > 0) ask(pb);
    else void executePlaybook(pb, {});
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
    } catch (err) { await fail(err); }
    finally { setSavingNote(false); }
  };

  const matches = playbooks.length > 0 || notes.length > 0;
  if (!lead && !matches && !pendingSuggestion && !selfHeal && !waiting && !asking) return null;

  return (
    <div className="domain-context-wrap">
      {(lead || matches) && <div className="composer-context">
        {lead}
        {matches && <div className="domain-context-bar" role="region" aria-label="이 사이트의 자동화">
          {playbooks.slice(0, 3).map(pb => (
            <button key={pb.id} type="button" className="context-chip" disabled={!!runningId} title={`플레이북 실행: ${pb.name}`} onClick={() => runPlaybook(pb)}>
              <PlayIcon size={11} /><span>{runningId === pb.id ? "실행 중…" : pb.name}</span>
            </button>
          ))}
          {notes.length > 0 && <button type="button" className="context-chip" aria-expanded={notesOpen} onClick={() => setNotesOpen(v => !v)}><NoteIcon size={11} /><span>사이트 메모 {notes.length}</span></button>}
        </div>}
      </div>}

      {notesOpen && notes.length > 0 && (
        <div className="domain-notes-popover">
          {notes.map(n => (
            <p key={n.id}><strong>{n.title}:</strong> {n.notes}</p>
          ))}
        </div>
      )}

      {asking && (
        <form className="notice domain-inline-card" role="dialog" aria-label="플레이북 입력값" noValidate onSubmit={event => {
          event.preventDefault();
          const missing = missingValue(asked, values);
          if (missing) { onNotice?.(missing); return; }
          ask(null);
          void executePlaybook(asking, given(values));
        }}>
          <p><strong>{asking.name}</strong>에 넣을 값을 입력하세요. 비밀번호는 저장하지 않습니다.</p>
          <div className="domain-values"><ValueFields variables={asked} values={values} change={setValues} /></div>
          <div className="domain-card-actions">
            <button type="submit" className="primary">실행</button>
            <button type="button" className="quiet" onClick={() => ask(null)}>취소</button>
          </div>
        </form>
      )}

      {waiting && (
        <div className="notice domain-inline-card" role="status">
          <p>{waiting.text}</p>
          <div className="domain-card-actions">
            <button type="button" className="primary" onClick={() => { setWaiting(undefined); onOpenAutomation?.(waiting.id); }}>자동화에서 이어가기</button>
            <button type="button" className="quiet" onClick={() => setWaiting(undefined)}>닫기</button>
          </div>
        </div>
      )}

      {selfHeal && (
        <div className="notice domain-inline-card" role="status">
          <p>페이지가 바뀌어 플레이북이 멈췄습니다. 멈춘 단계를 대화로 보내 고칠 수 있습니다.</p>
          <div className="domain-card-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                onSelfHealPrompt?.(selfHeal);
                setSelfHeal("");
              }}
            >
              대화에서 고치기
            </button>
            <button type="button" className="quiet" onClick={() => setSelfHeal("")}>닫기</button>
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
