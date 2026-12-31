import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AgentClient, AutomationInfo } from "../agents/types";
import type { Data } from "./workbench-state";
import { AUTOMATION_OUTCOME, AUTOMATION_STATUS, automationInput, automationTime, clipOutput, localTimeZone, outputText, triggerText, type AutomationForm } from "./automation";
import "./panel-tools.css";

type Props = {
  /** The connected client; the panel only reads and changes automations through it and never starts a server. */
  api: AgentClient | undefined;
  /** Connection revision: a new connection drops what the old one listed. */
  revision: number;
  /** Sessions a prompt can go to; the current one is chosen first. */
  sessions: Data[];
  currentSessionId: string;
  /** The panel's folder; the client's own by default. Without one nothing is listed. */
  directory?: string;
  /** Whether the drawer holding this section is on screen. */
  visible?: boolean;
};

/** The server announces no change to its automations, so an open list is read again this often. */
const REREAD_MS = 15_000;

const blank = (sessionID: string, keep?: AutomationForm): AutomationForm => ({ name: "", kind: keep?.kind ?? "every", amount: keep?.amount ?? "1", unit: keep?.unit ?? "hour", cron: keep?.cron ?? "", at: "", tz: keep?.tz ?? localTimeZone(), sessionID, prompt: "" });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const tone = (item: AutomationInfo) => item.running || item.status === "active" ? "ok" : item.status === "paused" ? "wait" : "off";

/**
 * OpenCode v2 automations (`/api/experimental/automation`): make a prompt automation for a session, and list, pause,
 * resume, run now or delete them. They run inside the OpenCode server, so only while it is up.
 */
export function AutomationPanel({ api, revision, sessions, currentSessionId, directory, visible = true }: Props) {
  // Without a folder the server lists every project's automations, so the panel lists none.
  const folder = (directory ?? api?.directory ?? "").trim();
  const fallback = sessions.some(session => session.id === currentSessionId) ? currentSessionId : sessions[0]?.id ?? "";
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AutomationInfo[]>([]);
  const [loaded, setLoaded] = useState(false), [loading, setLoading] = useState(false);
  const [form, setForm] = useState<AutomationForm>(() => blank(fallback));
  const [making, setMaking] = useState(false), [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<Record<string, true>>({});
  const [confirming, setConfirming] = useState("");
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const live = useRef(revision);
  live.current = revision;

  useEffect(() => { setItems([]); setLoaded(false); setError(""); setNotice(""); setConfirming(""); setMaking(false); }, [revision]);
  // Keep the chosen session valid as the session list changes.
  useEffect(() => { setForm(previous => sessions.some(session => session.id === previous.sessionID) ? previous : { ...previous, sessionID: fallback }); }, [sessions, fallback]);

  const load = useCallback(async () => {
    if (!api?.listAutomations || !folder) return;
    const at = revision;
    setLoading(true);
    try {
      const list = await api.listAutomations();
      if (live.current === at) { setItems(list); setLoaded(true); }
    } catch (failure) { if (live.current === at) setError(`자동화 목록을 읽지 못했습니다. ${message(failure)}`); }
    finally { if (live.current === at) setLoading(false); }
  }, [api, revision, folder]);
  useEffect(() => {
    if (!open || !visible) return;
    void load();
    const again = () => { if (document.visibilityState === "visible") void load(); };
    const timer = setInterval(again, REREAD_MS);
    window.addEventListener("focus", again);
    return () => { clearInterval(timer); window.removeEventListener("focus", again); };
  }, [open, visible, load]);

  const change = <K extends keyof AutomationForm>(key: K, value: AutomationForm[K]) => setForm(previous => ({ ...previous, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(""); setNotice("");
    const checked = automationInput(form);
    if ("error" in checked) { setError(checked.error); return; }
    if (!api?.createAutomation) return;
    const at = revision;
    setCreating(true);
    try {
      const made = await api.createAutomation(checked.input);
      if (live.current !== at) return;
      setNotice(`자동화를 만들었습니다: ${made?.name ?? checked.input.name}`);
      setForm(previous => blank(previous.sessionID, previous));
      setMaking(false);
      await load();
    } catch (failure) { if (live.current === at) setError(`자동화를 만들지 못했습니다. ${message(failure)}`); }
    finally { if (live.current === at) setCreating(false); }
  }
  async function act(item: AutomationInfo, action: "pause" | "resume" | "run" | "delete") {
    const at = revision;
    setConfirming(""); setError(""); setNotice("");
    setBusy(previous => ({ ...previous, [item.id]: true }));
    try {
      if (action === "delete") await api?.deleteAutomation?.(item.id);
      else await api?.controlAutomation?.(item.id, action);
      if (live.current !== at) return;
      setNotice({ pause: `일시 정지했습니다: ${item.name}`, resume: `다시 실행되도록 했습니다: ${item.name}`, run: `지금 실행을 요청했습니다: ${item.name}`, delete: `삭제했습니다: ${item.name}` }[action]);
      await load();
    } catch (failure) { if (live.current === at) setError(`${item.name}: ${message(failure)}`); }
    finally { if (live.current === at) setBusy(previous => { const next = { ...previous }; delete next[item.id]; return next; }); }
  }
  const sessionTitle = (id?: string) => id ? sessions.find(session => session.id === id)?.title || id : "세션 없음";

  return <details className="workspace-section automation-section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>OpenCode 서버 예약</summary>
    <p className="automation-note">OpenCode 서버가 켜져 있는 동안만 실행되는 예약입니다. Bridge가 실행하는 예약은 자동화 탭에 있습니다.</p>
    <div className="automation-list-head">
      <span className="muted">{items.length}개</span>
      {!making && <button type="button" onClick={() => { setError(""); setNotice(""); setMaking(true); }}>새로 만들기</button>}
    </div>
    {making && <form className="automation-form" aria-label="새 자동화" noValidate onSubmit={event => void submit(event)}>
      <h4 className="automation-heading">새 자동화</h4>
      <label>이름<input aria-label="자동화 이름" value={form.name} maxLength={80} onChange={event => change("name", event.target.value)} /></label>
      <label>실행 방식<select aria-label="실행 방식" value={form.kind} onChange={event => change("kind", event.target.value as AutomationForm["kind"])}>
        <option value="every">일정 간격으로 반복</option>
        <option value="cron">cron 일정</option>
        <option value="at">정한 시각에 한 번</option>
      </select></label>
      {form.kind === "every" && <div className="automation-every">
        <input aria-label="반복 간격" type="number" min={1} step={1} inputMode="numeric" value={form.amount} onChange={event => change("amount", event.target.value)} />
        <select aria-label="반복 단위" value={form.unit} onChange={event => change("unit", event.target.value as AutomationForm["unit"])}><option value="minute">분마다</option><option value="hour">시간마다</option></select>
      </div>}
      {form.kind === "cron" && <label>cron 식 <small>(분 시 일 월 요일)</small><input aria-label="cron 식" placeholder="0 9 * * 1-5" spellCheck={false} value={form.cron} onChange={event => change("cron", event.target.value)} /></label>}
      {form.kind === "at" && <label>실행 시각<input aria-label="실행 시각" type="datetime-local" value={form.at} onChange={event => change("at", event.target.value)} /></label>}
      {form.kind !== "every" && <label>시간대<input aria-label="시간대" placeholder="Asia/Seoul" spellCheck={false} value={form.tz} onChange={event => change("tz", event.target.value)} /></label>}
      <label>대상 세션<select aria-label="지시를 받을 세션" value={form.sessionID} disabled={!sessions.length} onChange={event => change("sessionID", event.target.value)}>
        {sessions.map(session => <option key={session.id} value={session.id}>{session.title || session.id}</option>)}
      </select></label>
      {!sessions.length && <p className="muted automation-hint">먼저 세션을 만드세요. 자동화는 고른 세션에 지시를 이어 보냅니다.</p>}
      <label>보낼 지시<textarea aria-label="보낼 지시" rows={3} value={form.prompt} onChange={event => change("prompt", event.target.value)} /></label>
      <div className="automation-submit"><button type="submit" className="primary" disabled={creating || !sessions.length || !api?.createAutomation}>자동화 만들기</button><button type="button" onClick={() => { setMaking(false); setError(""); }}>취소</button></div>
    </form>}
    {error && <p role="alert" className="error automation-message">{error}</p>}
    {notice && <p role="status" className="muted automation-message">{notice}</p>}
    {!folder && <p className="muted automation-hint">작업 폴더가 정해지지 않아 자동화 목록을 표시하지 않습니다. 폴더 없이 읽으면 서버의 모든 프로젝트 자동화가 섞여 나옵니다. 실행 설정에서 작업 디렉터리를 정하세요.</p>}
    {loading && !loaded && <p className="muted automation-hint">불러오는 중…</p>}
    {loaded && !items.length && <p className="muted automation-hint">만든 자동화가 없습니다.</p>}
    {items.length > 0 && <ul className="automation-list" aria-label="자동화 목록">
      {items.map(item => {
        const working = !!busy[item.id], outcome = item.lastOutcome ? AUTOMATION_OUTCOME[item.lastOutcome] ?? item.lastOutcome : "결과 없음";
        return <li key={item.id} className="automation-row">
          <div className="automation-row-head">
            <strong className="automation-name" title={item.name}>{item.name}</strong>
            <span className={`automation-status tone-${tone(item)}`}>{AUTOMATION_STATUS[item.status] ?? item.status}{item.running ? " · 실행 중" : ""}</span>
          </div>
          <p className="automation-meta">{triggerText(item.trigger, item.tz)}</p>
          <p className="automation-meta">대상: {item.action?.type === "prompt" ? sessionTitle(item.sessionID) : `${item.action?.type === "shell" ? "셸 명령" : item.action?.type === "code" ? "Code Mode 코드" : "기타 동작"} (패널 밖에서 만든 자동화)`}</p>
          <p className="automation-meta">다음 실행: {item.status === "active" && typeof item.nextDueAt === "number" ? automationTime(item.nextDueAt) : "없음"}</p>
          <p className="automation-meta">마지막 결과: {typeof item.lastRunAt === "number" ? `${outcome} · ${automationTime(item.lastRunAt)}` : "아직 실행하지 않음"}{item.runCount ? ` · 총 ${item.runCount}회` : ""}</p>
          {item.lastOutput && <p className="automation-output">{clipOutput(outputText(item.lastOutput, sessions))}</p>}
          {confirming === item.id
            ? <div className="automation-confirm" role="group" aria-label={`${item.name} 삭제 확인`}>
              <p>이 자동화를 지웁니다. 되돌릴 수 없습니다.</p>
              <div className="automation-actions"><button type="button" className="stop" onClick={() => void act(item, "delete")}>삭제 확인</button><button type="button" onClick={() => setConfirming("")}>취소</button></div>
            </div>
            : <div className="automation-actions">
              {item.status === "active" && <button type="button" aria-label={`${item.name} 일시 정지`} disabled={working} onClick={() => void act(item, "pause")}>일시 정지</button>}
              {item.status === "paused" && <button type="button" aria-label={`${item.name} 재개`} disabled={working} onClick={() => void act(item, "resume")}>재개</button>}
              <button type="button" aria-label={`${item.name} 지금 실행`} disabled={working} onClick={() => void act(item, "run")}>지금 실행</button>
              <button type="button" aria-label={`${item.name} 삭제`} disabled={working} onClick={() => setConfirming(item.id)}>삭제</button>
            </div>}
        </li>;
      })}
    </ul>}
  </details>;
}
