import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./automation/hub.css";
import { buildPlaybookDraftFromEvents, type RecordedEvent } from "../content/recorder";
import { Attention } from "./automation/Attention";
import { BatchList } from "./automation/Batches";
import { messageOf, needs, SUB_TABS, trouble, useLists, type Hub, type HubRequest, type Message, type Page, type SourceName, type SubTab } from "./automation/hub";
import { Notice, PageHead } from "./automation/parts";
import { PlaybookForm } from "./automation/PlaybookForm";
import { ImportPage, PlaybookList, PlaybookPage, RunPage } from "./automation/Playbooks";
import { RecordList } from "./automation/Records";
import { ScheduleForm, ScheduleList, WatchForm } from "./automation/Schedules";
import { NoteForm, SiteView } from "./automation/Site";
import { explain, outcome, proseRequest } from "./automation/text";
import { onAutomationChange } from "./automation-events";
import { callAutomationBridge, formatSelfHealPrompt, missingRequiredVariables, openAutomationCanvas } from "./automation-types";
import { focusTab } from "./focus-tab";
import { RecordIcon } from "./Icons";

type Props = {
  connected: boolean;
  visible: boolean;
  /** News not seen yet, marked on the records tab. */
  unread: number;
  request?: HubRequest;
  /** Sends at once. */
  onSendPromptToChat: (text: string) => void;
  /** Leaves the text in the chat's input. */
  onDraftToChat: (text: string) => void;
  onOpenSession?: (sessionId: string, profileId?: string) => void;
};

/** The automation tab: five lists, with a page over them for whatever is opened from one. */
export function AutomationHub({ connected, visible, unread, request, onSendPromptToChat, onDraftToChat, onOpenSession }: Props) {
  const [sub, setSub] = useState<SubTab>("playbooks"), [pages, setPages] = useState<Page[]>([]), [asked, setAsked] = useState(0), page = pages.at(-1);
  const { lists, failed, reload } = useLists(connected && visible, needs(sub, page));
  const [message, setMessage] = useState<Message>(), [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const root = useRef<HTMLDivElement>(null), places = useRef<number[]>([]), depth = useRef(0), met = useRef(false);
  met.current ||= connected;

  // --- Where the user is -----------------------------------------------------------------------
  const scroller = () => root.current?.closest(".view-scroll");
  /** What was said belongs to the screen it was said on; a run's result also stays in the list and the records. */
  const moveOn = () => setMessage(undefined);
  const open = (next: Page, instead = false) => {
    if (!instead) places.current[pages.length] = scroller()?.scrollTop ?? 0;
    const same = (a?: Page) => a?.name === next.name && "id" in next && "id" in a && a.id === next.id;
    setPages(old => { const rest = instead ? old.slice(0, -1) : old; return same(rest.at(-1)) ? rest : [...rest, next]; });
    moveOn();
  };
  const back = () => { setPages(old => old.slice(0, -1)); moveOn(); };
  const show = (tab: SubTab) => { setSub(tab); moveOn(); };
  useEffect(() => {
    if (!request) return;
    // It takes the place of whatever was open; behind it is the list it will be saved to.
    setSub(["schedule", "watch"].includes(request.page.name) ? "schedules" : "playbooks");
    setPages([request.page]);
    setAsked(request.id);
    setMessage(request.message);
  }, [request?.id]);
  useLayoutEffect(() => {
    const view = scroller(), returned = pages.length < depth.current;
    depth.current = pages.length;
    if (view) view.scrollTop = returned ? places.current[pages.length] ?? 0 : 0;
    if (returned && !pages.length) root.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }, [page, sub]);

  // --- What is done from here ------------------------------------------------------------------
  const act: Hub["act"] = async (action, ...ids) => {
    setMessage(undefined);
    setBusy(old => new Set([...old, ...ids]));
    try { await action(); } catch (error) { setMessage(trouble(error)); }
    finally { setBusy(old => new Set([...old].filter(id => !ids.includes(id)))); }
  };
  const tell: Hub["tell"] = out => {
    // The card at the top says that it waits, and for what.
    if (out.status === "paused_handoff") { scroller()?.scrollTo?.({ top: 0 }); return; }
    const repair = formatSelfHealPrompt(out), { auditId, sessionId, profileId, batchId, summary = "실행했습니다." } = out;
    setMessage({ ...(batchId && out.status === "ok" ? { text: "이 행을 마쳤습니다.", detail: "표를 실행하던 탭이 열려 있으면 남은 행도 이어서 합니다." } : explain(summary)), bad: outcome(out.status).tone === "bad", actions: [
      ...(batchId ? [{ label: "표 열기", run: () => openAutomationCanvas("batch", batchId) }] : []),
      ...(repair ? [{ label: "대화에서 고치기", primary: true, run: () => { setMessage(undefined); onSendPromptToChat(repair); } }] : []),
      ...(auditId ? [{ label: "기록 보기", run: () => openAutomationCanvas("audit", auditId) }] : []),
      ...(sessionId && onOpenSession ? [{ label: "대화 열기", run: () => onOpenSession(sessionId, profileId) }] : []),
    ] });
  };
  // --- Recording -------------------------------------------------------------------------------
  /** How many steps the running recording has; nothing while there is none. */
  const [recorded, setRecorded] = useState<number>();
  useEffect(() => {
    void recorder("recorder-status").then(state => { if (state.active) setRecorded(state.events?.length ?? 0); }, () => {});
    const listener = (event: { kind?: string; message?: string; state?: RecorderState }) => {
      if (event?.kind === "recorder-error" && event.message) setMessage({ text: event.message, bad: true });
      if (event?.kind === "recorder-updated" && event.state) setRecorded(event.state.active ? event.state.count ?? 0 : undefined);
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  const finish = () => act(async () => {
    const { events = [], overflow } = await recorder("recorder-stop");
    setRecorded(undefined);
    if (!events.length) { setMessage({ text: "녹화된 동작이 없습니다. 녹화를 시작한 뒤 페이지에서 직접 누르거나 입력하세요." }); return; }
    const draft = buildPlaybookDraftFromEvents("", events);
    open({ name: "draft", draft: { ...draft, name: "", description: "" } });
    if (overflow) setMessage({ text: "녹화는 처음 200단계까지만 담았습니다.", detail: "그 뒤에 한 일은 들어 있지 않습니다." });
  });

  const hub: Hub = {
    lists, reload, act, busy, say: setMessage, tell, open, back, draft: onDraftToChat, openSession: onOpenSession,
    from: pages.length > 1 ? "이전 화면" : SUB_TABS.find(([id]) => id === sub)![1],
    run: (playbook, values) => {
      if (!playbook.steps.length) { onDraftToChat(proseRequest(playbook)); return; }
      if (!values && missingRequiredVariables(playbook).length) { open({ name: "run", id: playbook.id }); return; }
      void act(async () => {
        tell(await callAutomationBridge("playbook.run", { playbookId: playbook.id, unattended: false, variables: values ?? {} }));
        await reload("handoffs", "audits");
      }, playbook.id);
    },
    recording: recorded !== undefined,
    record: () => void (recorded !== undefined ? finish() : act(async () => { setRecorded((await recorder("recorder-start")).events?.length ?? 0); })),
    showTab: tabId => void act(async () => { if (!await focusTab(tabId)) throw Error("탭이 닫혀 있습니다."); }),
  };

  useEffect(() => onAutomationChange((_, kind) => { if (kind === "audit.failed") setMessage({ text: "실행 기록을 남기지 못했습니다.", detail: "저장 공간이 남아 있는지 확인하세요.", bad: true }); }), []);

  if (!met.current) return <p className="hub-empty">Bridge에 연결되면 플레이북과 예약을 만들고 실행할 수 있습니다.</p>;
  const troubles = Object.keys(failed) as SourceName[], why = troubles[0] && explain(messageOf(failed[troubles[0]]));
  return <div className="hub" ref={root}>
    <div className="hub-messages">
      {!connected && <Notice message={{ text: "Bridge 연결이 끊겼습니다. 다시 연결되면 이어서 쓸 수 있습니다." }} />}
      {why && <Notice message={{ text: "목록을 불러오지 못했습니다.", detail: why.text, original: why.original, bad: true, actions: [{ label: "다시 시도", run: () => void reload(...troubles) }] }} />}
      {message && <Notice message={message} onClose={() => setMessage(undefined)} />}
      {recorded !== undefined && <div className="hub-recording"><RecordIcon size={15} /><span><strong>녹화 중 · {recorded}단계</strong><small>Chrome 탭에서 평소처럼 해 보이세요.</small></span><button type="button" className="stop" onClick={() => void finish()}>녹화 중지</button></div>}
    </div>
    {page ? <OpenPage key={[asked, pages.length, page.name, "id" in page && page.id].join()} hub={hub} page={page} /> : <>
      <h2 className="sr-only">자동화</h2>
      <Attention hub={hub} />
      <div className="hub-tabs" role="tablist" aria-label="자동화 보기" onKeyDown={event => {
        const at = SUB_TABS.findIndex(([id]) => id === sub), last = SUB_TABS.length - 1;
        const next = { ArrowLeft: at ? at - 1 : last, ArrowRight: at < last ? at + 1 : 0, Home: 0, End: last }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        show(SUB_TABS[next]![0]);
        event.currentTarget.querySelectorAll<HTMLElement>("button")[next]?.focus();
      }}>{SUB_TABS.map(([id, label]) => <button key={id} id={`hub-tab-${id}`} type="button" role="tab" aria-controls="hub-list" aria-selected={sub === id} tabIndex={sub === id ? 0 : -1} onClick={() => show(id)}>
        {label}{id === "records" && unread > 0 && <span className="hub-dot"><span className="sr-only"> 새 소식 {unread}개</span></span>}
      </button>)}</div>
      <div id="hub-list" role="tabpanel" aria-labelledby={`hub-tab-${sub}`}>
        {sub === "playbooks" ? <PlaybookList hub={hub} /> : sub === "schedules" ? <ScheduleList hub={hub} /> : sub === "batch" ? <BatchList hub={hub} />
          : sub === "records" ? <RecordList hub={hub} /> : <SiteView hub={hub} />}
      </div>
    </>}
  </div>;
}

type RecorderState = { active?: boolean; count?: number; events?: RecordedEvent[]; overflow?: boolean };
async function recorder(kind: "recorder-start" | "recorder-stop" | "recorder-status"): Promise<RecorderState> {
  const answer = await chrome.runtime.sendMessage({ kind });
  if (!answer?.ok) throw Error(answer?.error?.message ?? "녹화하지 못했습니다.");
  return answer.result ?? {};
}

/** The open page with the record it is about, as the lists hold it now. */
function OpenPage({ hub, page }: { hub: Hub; page: Page }) {
  const { playbooks, schedules, watches, notes } = hub.lists;
  function about<T extends { id: string }>(list: T[] | undefined, id: string | undefined, screen: (record: T) => ReactNode): ReactNode {
    const record = list?.find(item => item.id === id);
    return record ? screen(record) : <PageHead key={String(!list)} hub={hub} title={list ? "삭제된 항목입니다" : "불러오는 중…"} />;
  }
  switch (page.name) {
    case "playbook": return about(playbooks, page.id, playbook => <PlaybookPage hub={hub} playbook={playbook} />);
    case "run": return about(playbooks, page.id, playbook => <RunPage hub={hub} playbook={playbook} />);
    case "edit": return about(playbooks, page.id, playbook => <PlaybookForm hub={hub} first={playbook} />);
    case "draft": return <PlaybookForm hub={hub} first={page.draft} />;
    case "import": return <ImportPage hub={hub} />;
    case "schedule": return page.id ? about(schedules, page.id, record => <ScheduleForm hub={hub} record={record} />) : <ScheduleForm hub={hub} preset={page.preset} />;
    case "watch": return page.id ? about(watches, page.id, record => <WatchForm hub={hub} record={record} />) : <WatchForm hub={hub} preset={page.preset} />;
    case "note": return page.id ? about(notes, page.id, record => <NoteForm hub={hub} record={record} />) : <NoteForm hub={hub} preset={page.preset} />;
  }
}
