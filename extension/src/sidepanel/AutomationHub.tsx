import { useCallback, useEffect, useState } from "react";
import { buildPlaybookDraftFromEvents, type PlaybookDraft, type RecordedEvent } from "../content/recorder";
import {
  callAutomationBridge,
  openAutomationCanvas,
  type AuditRun,
  type BatchJob,
  type HandoffPause,
  type InboxItem,
  type PageWatchRecord,
  type Playbook,
  type ReplayOutcome,
  type ScheduleJob,
  type SiteNote,
} from "./automation-types";
import { RecorderReviewModal } from "./RecorderReviewModal";
import { QaLoopPanel } from "./QaLoopPanel";

type SubTab = "playbooks" | "schedules" | "batch" | "inbox" | "site-qa";

type Props = {
  connected: boolean;
  visible: boolean;
  onSendPromptToChat: (text: string) => void;
  onDraftToChat: (text: string) => void;
  onInboxBadgeChange?: (count: number) => void;
};

function fmtTime(ms?: number): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 4th top-level Side Panel tab ("자동화"):
 * Playbooks + Live Semantic Recorder, Bridge Unified Scheduler + Zero-LLM Page Watches,
 * Local File <-> Web Batch Runner launcher, Execution Inbox + HITL Auto-Handoff + Audit Replay,
 * Approved Site Memory, and Dev/QA Live Debugging Loop.
 */
export function AutomationHub({
  connected,
  visible,
  onSendPromptToChat,
  onDraftToChat,
  onInboxBadgeChange,
}: Props) {
  const [sub, setSub] = useState<SubTab>("playbooks");
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [siteNotes, setSiteNotes] = useState<SiteNote[]>([]);
  const [schedules, setSchedules] = useState<ScheduleJob[]>([]);
  const [watches, setWatches] = useState<PageWatchRecord[]>([]);
  const [batches, setBatches] = useState<BatchJob[]>([]);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffPause[]>([]);
  const [audits, setAudits] = useState<AuditRun[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Live Recorder state
  const [recording, setRecording] = useState(false);
  const [recordedCount, setRecordedCount] = useState(0);
  const [reviewDraft, setReviewDraft] = useState<PlaybookDraft | null>(null);
  const [skillImportText, setSkillImportText] = useState("");
  const [selfHealOffer, setSelfHealOffer] = useState("");

  // Schedule form state
  const [schName, setSchName] = useState("");
  const [schKind, setSchKind] = useState<"every" | "cron" | "at">("every");
  const [schMinutes, setSchMinutes] = useState("60");
  const [schCron, setSchCron] = useState("0 9 * * 1-5");
  const [schAt, setSchAt] = useState("");
  const [schPlaybookId, setSchPlaybookId] = useState("");
  const [schPrompt, setSchPrompt] = useState("");
  const [schMissed, setSchMissed] = useState<"skip" | "run_once">("skip");
  const [schIsolation, setSchIsolation] = useState<"per_run" | "dedicated">("per_run");

  // Page watch form state
  const [wName, setWName] = useState("");
  const [wUrl, setWUrl] = useState("");
  const [wInterval, setWInterval] = useState("15");
  const [wCondKind, setWCondKind] = useState("any_change");
  const [wKeyword, setWKeyword] = useState("");
  const [wNumLabel, setWNumLabel] = useState("");
  const [wNumThreshold, setWNumThreshold] = useState("10");

  // Site note form state
  const [snOrigin, setSnOrigin] = useState("");
  const [snPattern, setSnPattern] = useState("");
  const [snTitle, setSnTitle] = useState("");
  const [snNotes, setSnNotes] = useState("");

  const refreshAll = useCallback(async () => {
    if (!connected) return;
    setError("");
    try {
      const [pb, sn, sc, wt, bt, inb, ho, au] = await Promise.all([
        callAutomationBridge<{ playbooks: Playbook[] }>("playbook.list"),
        callAutomationBridge<{ notes: SiteNote[] }>("sitenote.list"),
        callAutomationBridge<{ schedules: ScheduleJob[] }>("schedule.list"),
        callAutomationBridge<{ watches: PageWatchRecord[] }>("watch.list"),
        callAutomationBridge<{ batches: BatchJob[] }>("batch.list"),
        callAutomationBridge<{ items: InboxItem[] }>("inbox.list"),
        callAutomationBridge<{ handoffs: HandoffPause[] }>("handoff.list"),
        callAutomationBridge<{ runs: AuditRun[] }>("audit.list"),
      ]);
      setPlaybooks(pb.playbooks ?? []);
      setSiteNotes(sn.notes ?? []);
      setSchedules(sc.schedules ?? []);
      setWatches(wt.watches ?? []);
      setBatches(bt.batches ?? []);
      const inboxItems = inb.items ?? [];
      const activeHandoffs = (ho.handoffs ?? []).filter(h => !h.resolved);
      setInbox(inboxItems);
      setHandoffs(ho.handoffs ?? []);
      setAudits(au.runs ?? []);
      const unread = inboxItems.filter(i => !i.read).length + activeHandoffs.length;
      onInboxBadgeChange?.(unread);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [connected, onInboxBadgeChange]);

  useEffect(() => {
    if (connected) void refreshAll();
  }, [connected, visible, refreshAll]);

  useEffect(() => {
    void chrome.runtime.sendMessage({ kind: "recorder-status" }).then(res => {
      if (res?.ok && res.result) {
        setRecording(res.result.active === true);
        setRecordedCount(Array.isArray(res.result.events) ? res.result.events.length : 0);
      }
    }).catch(() => {});
    const listener = (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const m = msg as { kind?: string; event?: string; state?: { active?: boolean; events?: RecordedEvent[] } };
      if (m.kind === "recorder-updated" && m.state) {
        setRecording(m.state.active === true);
        setRecordedCount(Array.isArray(m.state.events) ? m.state.events.length : 0);
      }
      if (m.kind === "bridge-event" && m.event === "automation.event") {
        void refreshAll();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [refreshAll]);

  const toggleRecording = async () => {
    setError("");
    setNotice("");
    if (!recording) {
      const res = await chrome.runtime.sendMessage({ kind: "recorder-start" });
      if (!res?.ok) {
        setError(res?.error?.message ?? "녹화를 시작하지 못했습니다.");
        return;
      }
      setRecording(true);
      setRecordedCount(0);
      setNotice("시연 녹화가 시작되었습니다. Chrome 탭에서 원하는 작업을 직접 수행한 뒤 [녹화 중지]를 누르세요.");
    } else {
      const res = await chrome.runtime.sendMessage({ kind: "recorder-stop" });
      setRecording(false);
      const events = (res?.result?.events ?? []) as RecordedEvent[];
      setReviewDraft(buildPlaybookDraftFromEvents("새 시연 플레이북", events));
    }
  };

  const runPlaybook = async (pb: Playbook) => {
    setError("");
    setNotice("");
    setSelfHealOffer("");
    try {
      const out = await callAutomationBridge<ReplayOutcome>("playbook.run", {
        playbookId: pb.id,
        unattended: false,
        variables: {},
      });
      setNotice(out.summary);
      if (out.status === "needs_self_heal" && out.selfHeal?.prompt) {
        setSelfHealOffer(out.selfHeal.prompt);
      }
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const exportSkill = async (pb: Playbook) => {
    try {
      const res = await callAutomationBridge<{ markdown: string; filename: string }>("playbook.exportSkill", { id: pb.id });
      downloadText(res.filename, res.markdown, "text/markdown;charset=utf-8");
      setNotice(`SKILL.md 내보내기 완료: ${res.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const importSkill = async () => {
    if (!skillImportText.trim()) return;
    try {
      const res = await callAutomationBridge<{ playbook: Playbook }>("playbook.importSkill", { markdown: skillImportText });
      setSkillImportText("");
      setNotice(`SKILL.md에서 플레이북을 가져왔습니다: ${res.playbook.name}`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const createSchedule = async () => {
    setError("");
    setNotice("");
    try {
      const tzOffsetMinutes = -new Date().getTimezoneOffset();
      const trigger =
        schKind === "every"
          ? { type: "every", minutes: Math.max(1, Number(schMinutes) || 60) }
          : schKind === "cron"
            ? { type: "cron", expr: schCron.trim(), tzOffsetMinutes }
            : { type: "at", atMs: Date.parse(schAt) || 0 };
      await callAutomationBridge("schedule.save", {
        schedule: {
          id: "",
          name: schName.trim(),
          enabled: true,
          trigger,
          missedPolicy: schMissed,
          sessionIsolation: schIsolation,
          ...(schPlaybookId ? { playbookId: schPlaybookId } : {}),
          prompt: schPrompt.trim(),
          variables: {},
          allowUnattendedWrite: false,
        },
      });
      setSchName("");
      setSchPrompt("");
      setNotice("Bridge 통합 예약을 저장했습니다.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const createWatch = async () => {
    setError("");
    setNotice("");
    try {
      const condition =
        wCondKind === "keyword_added" || wCondKind === "keyword_removed"
          ? { kind: wCondKind, keyword: wKeyword.trim() }
          : wCondKind === "number_threshold"
            ? { kind: "number_threshold", label: wNumLabel.trim(), operator: ">=", threshold: Number(wNumThreshold) || 0 }
            : { kind: wCondKind };
      await callAutomationBridge("watch.save", {
        watch: {
          id: "",
          name: wName.trim(),
          enabled: true,
          url: wUrl.trim(),
          intervalMinutes: Math.max(1, Number(wInterval) || 15),
          condition,
          prompt: "",
          sessionIsolation: "per_run",
        },
      });
      setWName("");
      setWUrl("");
      setNotice("Zero-LLM 페이지 감시를 등록했습니다.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const createSiteNote = async () => {
    setError("");
    setNotice("");
    try {
      await callAutomationBridge("sitenote.save", {
        note: {
          id: `sn-${Date.now().toString(36)}`,
          origin: snOrigin.trim(),
          ...(snPattern.trim() ? { urlPattern: snPattern.trim() } : {}),
          title: snTitle.trim(),
          notes: snNotes.trim(),
          approvedByUser: true,
        },
      });
      setSnTitle("");
      setSnNotes("");
      setNotice("사용자 승인 사이트 메모를 저장했습니다.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const focusAndResumeHandoff = async (h: HandoffPause) => {
    if (h.tabId) {
      await chrome.tabs.update(h.tabId, { active: true }).catch(() => {});
    }
    await callAutomationBridge("handoff.resolve", { id: h.id });
    if (h.playbookId && h.resumeStep !== undefined) {
      const out = await callAutomationBridge<ReplayOutcome>("playbook.run", {
        playbookId: h.playbookId,
        unattended: false,
        resumeFromStep: h.resumeStep,
        allowWriteOnce: true,
        ...(h.tabId ? { tabId: h.tabId } : {}),
        ...(h.operationId ? { operationId: h.operationId } : {}),
        variables: {},
      });
      setNotice(out.summary);
    } else {
      setNotice("인계 확인 완료 처리했습니다.");
    }
    await refreshAll();
  };

  const activeHandoffs = handoffs.filter(h => !h.resolved);
  const unreadInbox = inbox.filter(i => !i.read).length;

  return (
    <div id="view-automation" className="automation-view view-scroll" role="tabpanel" aria-labelledby="tab-automation" hidden={!visible}>
      <div className="view-heading">
        <div>
          <span className="eyebrow">AUTOMATION</span>
          <h2>자동화 · 워크플로</h2>
        </div>
        <button type="button" className="quiet" disabled={!connected} onClick={() => void refreshAll()}>새로 고침</button>
      </div>

      {!connected && <p className="muted">Bridge에 연결되면 플레이북·예약·감시·배치·감사를 관리할 수 있습니다.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      {selfHealOffer && (
        <div className="notice">
          <p>고속 재실행이 실패했습니다. 현재 스냅샷과 함께 AI 자가복구를 실행할까요?</p>
          <div className="domain-card-actions">
            <button type="button" className="primary" onClick={() => { onSendPromptToChat(selfHealOffer); setSelfHealOffer(""); }}>
              AI 자가복구 시작
            </button>
            <button type="button" className="quiet" onClick={() => setSelfHealOffer("")}>닫기</button>
          </div>
        </div>
      )}

      <div className="auto-subtabs" role="tablist" aria-label="자동화 세부 보기">
        {([
          ["playbooks", `플레이북 (${playbooks.length})`],
          ["schedules", `예약·감시 (${schedules.length + watches.length})`],
          ["batch", `배치 (${batches.length})`],
          ["inbox", `인박스·감사${unreadInbox + activeHandoffs.length > 0 ? ` (${unreadInbox + activeHandoffs.length})` : ""}`],
          ["site-qa", "사이트·QA"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={sub === id}
            className={`auto-subtab ${sub === id ? "active" : ""}`}
            onClick={() => setSub(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {sub === "playbooks" && (
        <div className="auto-section-stack">
          <div className="auto-card">
            <div className="section-heading">
              <h3>시연 녹화 (Record by Demonstration)</h3>
              <button
                type="button"
                className={recording ? "stop" : "primary"}
                onClick={() => void toggleRecording()}
              >
                {recording ? `녹화 중지 (${recordedCount}단계)` : "시연 녹화 시작"}
              </button>
            </div>
            <p className="muted">직접 클릭·입력하면 시맨틱 요소 이름으로 기록하며 비밀번호·OTP는 자동 마스킹합니다.</p>
          </div>

          {reviewDraft && (
            <RecorderReviewModal
              initialDraft={reviewDraft}
              onSaved={pb => {
                setReviewDraft(null);
                setNotice(`플레이북 '${pb.name}' 저장 완료`);
                void refreshAll();
              }}
              onCancel={() => setReviewDraft(null)}
            />
          )}

          <div className="auto-card">
            <h3>저장된 플레이북 ({playbooks.length})</h3>
            {playbooks.length === 0 ? (
              <p className="muted">저장된 플레이북이 없습니다. 시연 녹화 또는 SKILL.md 가져오기로 시작하세요.</p>
            ) : (
              <ul className="auto-item-list">
                {playbooks.map(pb => (
                  <li key={pb.id} className="auto-item-row">
                    <div>
                      <strong>{pb.name}</strong>
                      <small>{pb.steps.length}단계 · {pb.startUrl || "URL 미지정"}</small>
                    </div>
                    <div className="auto-row-actions">
                      <button type="button" className="primary" onClick={() => void runPlaybook(pb)}>고속 실행</button>
                      <button type="button" onClick={() => void exportSkill(pb)}>SKILL.md</button>
                      <button type="button" className="quiet" onClick={() => void callAutomationBridge("playbook.delete", { id: pb.id }).then(() => refreshAll())}>삭제</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <details className="workspace-section">
            <summary>SKILL.md 가져오기</summary>
            <div className="auto-form-stack">
              <textarea
                rows={4}
                placeholder="OpenCode/Pi/OMP SKILL.md 내용을 붙여 넣으세요"
                value={skillImportText}
                onChange={e => setSkillImportText(e.target.value)}
              />
              <button type="button" disabled={!skillImportText.trim()} onClick={() => void importSkill()}>플레이북으로 가져오기</button>
            </div>
          </details>
        </div>
      )}

      {sub === "schedules" && (
        <div className="auto-section-stack">
          <details className="workspace-section" open>
            <summary>Bridge 통합 예약 (OpenCode v2 · Pi · OMP 공통)</summary>
            <p className="muted">Chrome 연결 시 백그라운드 탭으로 조용히 실행됩니다. 미연결로 놓친 작업은 선택한 정책을 따릅니다.</p>
            <div className="auto-form-stack">
              <label>이름<input value={schName} onChange={e => setSchName(e.target.value)} placeholder="예: 매일 아침 대시보드 요약" /></label>
              <label>실행 방식
                <select value={schKind} onChange={e => setSchKind(e.target.value as "every" | "cron" | "at")}>
                  <option value="every">일정 간격 (분)</option>
                  <option value="cron">cron 일정 (5칸)</option>
                  <option value="at">정한 시각 1회</option>
                </select>
              </label>
              {schKind === "every" && <label>간격(분)<input type="number" min={1} value={schMinutes} onChange={e => setSchMinutes(e.target.value)} /></label>}
              {schKind === "cron" && <label>cron 식<input value={schCron} onChange={e => setSchCron(e.target.value)} placeholder="0 9 * * 1-5" /></label>}
              {schKind === "at" && <label>시각<input type="datetime-local" value={schAt} onChange={e => setSchAt(e.target.value)} /></label>}
              <label>실행 플레이북 (선택)
                <select value={schPlaybookId} onChange={e => setSchPlaybookId(e.target.value)}>
                  <option value="">프롬프트 직접 실행</option>
                  {playbooks.map(pb => <option key={pb.id} value={pb.id}>{pb.name}</option>)}
                </select>
              </label>
              <label>지시 프롬프트 (플레이북 미선택 또는 후속 분석용)<textarea rows={2} value={schPrompt} onChange={e => setSchPrompt(e.target.value)} /></label>
              <div className="auto-inline-pair">
                <label>놓친 일정
                  <select value={schMissed} onChange={e => setSchMissed(e.target.value as "skip" | "run_once")}>
                    <option value="skip">건너뛰기</option>
                    <option value="run_once">재연결 시 1회 실행</option>
                  </select>
                </label>
                <label>세션 격리
                  <select value={schIsolation} onChange={e => setSchIsolation(e.target.value as "per_run" | "dedicated")}>
                    <option value="per_run">매 실행 새 세션</option>
                    <option value="dedicated">작업 전용 스레드</option>
                  </select>
                </label>
              </div>
              <button type="button" className="primary" onClick={() => void createSchedule()}>예약 저장</button>
            </div>
            <ul className="auto-item-list">
              {schedules.map(s => (
                <li key={s.id} className="auto-item-row">
                  <div>
                    <strong>{s.name}</strong>
                    <small>{s.enabled ? "활성" : "일시정지"} · 다음: {fmtTime(s.nextDueAt)} · 최근: {s.lastStatus || "미실행"}</small>
                  </div>
                  <div className="auto-row-actions">
                    <button type="button" onClick={() => void callAutomationBridge("schedule.runNow", { id: s.id }).then(() => refreshAll())}>지금 실행</button>
                    <button type="button" onClick={() => void callAutomationBridge("schedule.toggle", { id: s.id, enabled: !s.enabled }).then(() => refreshAll())}>
                      {s.enabled ? "중지" : "재개"}
                    </button>
                    <button type="button" className="quiet" onClick={() => void callAutomationBridge("schedule.delete", { id: s.id }).then(() => refreshAll())}>삭제</button>
                  </div>
                </li>
              ))}
            </ul>
          </details>

          <details className="workspace-section" open>
            <summary>Zero-LLM 페이지 감시 ({watches.length})</summary>
            <p className="muted">LLM 호출 없이 로컬 스냅샷 Diff로 감시하다가 조건이 맞을 때만 알립니다.</p>
            <div className="auto-form-stack">
              <label>감시 이름<input value={wName} onChange={e => setWName(e.target.value)} placeholder="예: 사내 공지·결재함 감시" /></label>
              <label>대상 URL<input value={wUrl} onChange={e => setWUrl(e.target.value)} placeholder="https://..." spellCheck={false} /></label>
              <div className="auto-inline-pair">
                <label>주기(분)<input type="number" min={1} max={1440} value={wInterval} onChange={e => setWInterval(e.target.value)} /></label>
                <label>감지 조건
                  <select value={wCondKind} onChange={e => setWCondKind(e.target.value)}>
                    <option value="any_change">모든 변경</option>
                    <option value="keyword_added">키워드 출현</option>
                    <option value="keyword_removed">키워드 삭제</option>
                    <option value="table_row_added">표 새 행 추가</option>
                    <option value="number_threshold">수치 임계치 이상</option>
                  </select>
                </label>
              </div>
              {(wCondKind === "keyword_added" || wCondKind === "keyword_removed") && (
                <label>키워드<input value={wKeyword} onChange={e => setWKeyword(e.target.value)} placeholder="예: 긴급" /></label>
              )}
              {wCondKind === "number_threshold" && (
                <div className="auto-inline-pair">
                  <label>항목 라벨<input value={wNumLabel} onChange={e => setWNumLabel(e.target.value)} placeholder="예: 대기 티켓" /></label>
                  <label>임계치(이상)<input type="number" value={wNumThreshold} onChange={e => setWNumThreshold(e.target.value)} /></label>
                </div>
              )}
              <button type="button" className="primary" onClick={() => void createWatch()}>페이지 감시 추가</button>
            </div>
            <ul className="auto-item-list">
              {watches.map(w => (
                <li key={w.id} className="auto-item-row">
                  <div>
                    <strong>{w.name}</strong>
                    <small>{w.intervalMinutes}분마다 · {w.url}</small>
                    {w.lastSummary && <small>최근: {w.lastSummary}</small>}
                  </div>
                  <div className="auto-row-actions">
                    <button
                      type="button"
                      onClick={() => void chrome.runtime.sendMessage({ kind: "watch-check-now", watch: w }).then(r => {
                        setNotice(r?.result?.summary ?? "감시 확인 완료");
                        void refreshAll();
                      })}
                    >
                      지금 확인
                    </button>
                    <button type="button" className="quiet" onClick={() => void callAutomationBridge("watch.delete", { id: w.id }).then(() => refreshAll())}>삭제</button>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      {sub === "batch" && (
        <div className="auto-section-stack">
          <div className="auto-card">
            <h3>로컬 파일 ↔ 웹 배치 러너</h3>
            <p className="muted">CSV·JSON·XLSX 컬럼 매핑과 행별 순차 실행 진행표는 넓은 캔버스 탭에서 조작할 수 있습니다.</p>
            <button type="button" className="primary" onClick={() => openAutomationCanvas("batch")}>
              넓은 캔버스에서 새 배치 만들기
            </button>
          </div>
          <div className="auto-card">
            <h3>최근 배치 작업 ({batches.length})</h3>
            {batches.length === 0 ? (
              <p className="muted">생성된 배치 작업이 없습니다.</p>
            ) : (
              <ul className="auto-item-list">
                {batches.map(b => {
                  const ok = b.rows.filter(r => r.status === "succeeded").length;
                  const fail = b.rows.filter(r => r.status === "failed").length;
                  return (
                    <li key={b.id} className="auto-item-row">
                      <div>
                        <strong>{b.name}</strong>
                        <small>{b.status} · 성공 {ok} / 실패 {fail} / 전체 {b.rows.length}행</small>
                      </div>
                      <div className="auto-row-actions">
                        <button type="button" className="primary" onClick={() => openAutomationCanvas("batch", b.id)}>캔버스 열기</button>
                        <button type="button" className="quiet" onClick={() => void callAutomationBridge("batch.delete", { id: b.id }).then(() => refreshAll())}>삭제</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {sub === "inbox" && (
        <div className="auto-section-stack">
          {activeHandoffs.length > 0 && (
            <div className="auto-card auto-handoff-alert" role="alert">
              <h3>사용자 확인 · 인계 대기 ({activeHandoffs.length})</h3>
              {activeHandoffs.map(h => (
                <div key={h.id} className="auto-item-row">
                  <div>
                    <strong>{h.title}</strong>
                    <small>{h.detail}</small>
                  </div>
                  <div className="auto-row-actions">
                    {h.tabId && (
                      <button type="button" onClick={() => void chrome.tabs.update(h.tabId!, { active: true })}>탭 보기</button>
                    )}
                    <button type="button" className="primary" onClick={() => void focusAndResumeHandoff(h)}>
                      확인 완료 · 이어서 진행
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="auto-card">
            <div className="section-heading">
              <h3>실행 인박스 ({inbox.length})</h3>
              {unreadInbox > 0 && (
                <button type="button" className="quiet" onClick={() => void callAutomationBridge("inbox.markRead", {}).then(() => refreshAll())}>
                  모두 읽음
                </button>
              )}
            </div>
            {inbox.length === 0 ? (
              <p className="muted">도착한 알림이 없습니다.</p>
            ) : (
              <ul className="auto-item-list">
                {inbox.slice(0, 30).map(item => (
                  <li key={item.id} className={`auto-item-row ${item.read ? "" : "unread"}`}>
                    <div>
                      <strong>{item.title}</strong>
                      <small>{fmtTime(item.createdAt)} · {item.summary}</small>
                    </div>
                    <div className="auto-row-actions">
                      {item.auditId && (
                        <button type="button" onClick={() => openAutomationCanvas("audit", item.auditId)}>감사 보기</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="auto-card">
            <div className="section-heading">
              <h3>시각 감사 리플레이 ({audits.length})</h3>
              <button type="button" className="quiet" onClick={() => openAutomationCanvas("audit")}>전체 열기</button>
            </div>
            {audits.length === 0 ? (
              <p className="muted">기록된 감사 이력이 없습니다.</p>
            ) : (
              <ul className="auto-item-list">
                {audits.slice(0, 15).map(run => (
                  <li key={run.id} className="auto-item-row">
                    <div>
                      <strong>{run.title}</strong>
                      <small>{run.status} · {run.source} · {fmtTime(run.finishedAt)} · {run.steps.length}단계</small>
                    </div>
                    <button type="button" onClick={() => openAutomationCanvas("audit", run.id)}>리플레이</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {sub === "site-qa" && (
        <div className="auto-section-stack">
          <details className="workspace-section" open>
            <summary>승인된 사이트 메모 ({siteNotes.length})</summary>
            <div className="auto-form-stack">
              <label>사이트 Origin<input value={snOrigin} onChange={e => setSnOrigin(e.target.value)} placeholder="https://erp.example.com" spellCheck={false} /></label>
              <label>URL 경로 패턴 (선택)<input value={snPattern} onChange={e => setSnPattern(e.target.value)} placeholder="https://erp.example.com/expense*" spellCheck={false} /></label>
              <label>제목<input value={snTitle} onChange={e => setSnTitle(e.target.value)} placeholder="예: 검색 버튼 필수" /></label>
              <label>메모 내용<textarea rows={2} value={snNotes} onChange={e => setSnNotes(e.target.value)} placeholder="해당 사이트 작업 시 에이전트가 참고할 주의사항" /></label>
              <button type="button" className="primary" onClick={() => void createSiteNote()}>승인 후 사이트 메모 저장</button>
            </div>
            <ul className="auto-item-list">
              {siteNotes.map(n => (
                <li key={n.id} className="auto-item-row">
                  <div>
                    <strong>{n.title}</strong>
                    <small>{n.urlPattern || n.origin}</small>
                    <small>{n.notes}</small>
                  </div>
                  <button type="button" className="quiet" onClick={() => void callAutomationBridge("sitenote.delete", { id: n.id }).then(() => refreshAll())}>삭제</button>
                </li>
              ))}
            </ul>
          </details>

          <QaLoopPanel playbooks={playbooks} onAttachToChat={onDraftToChat} />
        </div>
      )}
    </div>
  );
}
