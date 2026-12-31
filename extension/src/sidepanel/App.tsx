import { Suspense, lazy, useEffect, useReducer, useRef, useState } from "react";
import type { ConnStatus } from "../background/bridge-connection";
import { initialPanelState, reduceStatus } from "./status-store";
import "./style.css";
import { BrowserExtras, InterruptedInput, useAdvancedNotice } from "./BrowserExtras";
import { Workbench, type ChatRequest, type WorkspaceView } from "./Workbench";
import { ErrorNotice } from "./ErrorNotice";
import { friendlyError } from "./error-text";
import { outcomeLabel, recordText } from "./tool-names";
import { SettingsIcon, StopIcon } from "./Icons";
import { Questions, useQuestions } from "./Questions";
import { useAttentionCount } from "./automation-events";
import type { HubRequest } from "./automation/hub";

const LazyAutomationHub = lazy(() => import("./AutomationHub").then(m => ({ default: m.AutomationHub })));

function errorText(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { message?: string; code?: string };
    if (e.code === "BROWSER_BUSY") return "진행 중인 작업을 종료하거나 중단한 후 브라우저를 선택하세요.";
    return e.message || e.code || "요청을 완료하지 못했습니다.";
  }
  return String(error || "요청을 완료하지 못했습니다.");
}

async function request(method: string, params: Record<string, unknown> = {}) {
  const response = await chrome.runtime.sendMessage({ kind: "bridge", method, params });
  if (!response?.ok) throw response?.error ?? new Error("브리지 응답을 받지 못했습니다.");
  return response.result;
}

type TabInfo = { id: number; title: string; url?: string };

export function App() {
  const [state, dispatch] = useReducer(reduceStatus, initialPanelState);
  const [clientId, setClientId] = useState<string>();
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [view, setView] = useState<WorkspaceView>("chat");
  const [chatRequest, setChatRequest] = useState<ChatRequest>(), [hubRequest, setHubRequest] = useState<HubRequest>();
  const refresh = useRef<() => Promise<void>>(async () => {});
  const mounted = useRef(false);
  // The header shows the connected environment, which only the workbench knows: it draws it here.
  const [identitySlot, setIdentitySlot] = useState<HTMLElement | null>(null);
  const stopHandler = useRef<(operationId: string) => Promise<void>>(async () => {});

  useEffect(() => {
    mounted.current = true;
    let active = true, revision = 0, connectionRevision = 0;
    const load = async () => {
      const before = revision;
      try {
        const data = await request("status.get");
        if (active && before === revision) dispatch({ kind: "bridge-event", event: "status.changed", data });
      } catch (error) { if (active && before === revision) dispatch({ kind: "request-failed", message: errorText(error) }); }
    };
    refresh.current = load;
    const listener = (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const message = msg as { kind?: string; event?: string; status?: ConnStatus };
      if (message.kind !== "conn-status" && !(message.kind === "bridge-event" && message.event === "status.changed")) return;
      revision++;
      dispatch(message);
      if (message.kind === "conn-status") {
        connectionRevision++;
        setSelecting(false);
        if (message.status?.state === "connected") void load();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    void chrome.storage.local.get("clientId").then((saved) => { if (active && typeof saved.clientId === "string") setClientId(saved.clientId); })
      .catch((error) => { if (active) dispatch({ kind: "request-failed", message: errorText(error) }); });
    const before = connectionRevision;
    void chrome.runtime.sendMessage({ kind: "get-conn-status" }).then((status: ConnStatus) => {
      if (!active || before !== connectionRevision) return;
      dispatch({ kind: "conn-status", status });
      if (status.state === "connected") void load();
    }).catch((error) => { if (active) dispatch({ kind: "request-failed", message: errorText(error) }); });
    return () => { active = false; mounted.current = false; chrome.runtime.onMessage.removeListener(listener); };
  }, []);

  const op = state.operation;
  const localOperation = !!clientId && !!op && op.clientId === clientId;
  const tabKey = op ? [...new Set([...op.tabs, op.currentTab])].filter(id => Number.isInteger(id) && id > 0).join(",") : "";
  useEffect(() => {
    let active = true, revision = 0;
    setTabs([]);
    if (!localOperation || !tabKey) return;
    const ids = tabKey.split(",").map(Number);
    const load = async () => {
      const current = ++revision;
      const next = await Promise.all(ids.map(async (id): Promise<TabInfo> => {
        try { const tab = await chrome.tabs.get(id); return { id, title: tab.title || `탭 ${id}`, url: tab.url }; }
        catch { return { id, title: `닫힌 탭 (${id})` }; }
      }));
      if (active && current === revision) setTabs(next);
    };
    const changed = (tabId: number) => { if (ids.includes(tabId)) void load(); };
    chrome.tabs.onUpdated.addListener(changed);
    chrome.tabs.onRemoved.addListener(changed);
    void load();
    return () => { active = false; chrome.tabs.onUpdated.removeListener(changed); chrome.tabs.onRemoved.removeListener(changed); };
  }, [localOperation, tabKey, op?.id]);

  const stop = async () => {
    if (!op || state.stopping) return;
    dispatch({ kind: "stop-requested" });
    const targets = state.operations.length > 1 ? state.operations : [op];
    const errors: string[] = [];
    let lastConfirmed: { id: string; confirmed: boolean } | undefined;
    try {
      // The header stops every browser operation; do not let one failure skip remaining operations.
      for (const target of targets) {
        try {
          const result = await request("operation.abort", { operationId: target.id });
          if (!mounted.current) return;
          lastConfirmed = { id: target.id, confirmed: result?.aborted === true };
          if (result?.aborted === true) await stopHandler.current(target.id);
        } catch (error) {
          errors.push(errorText(error));
        }
      }
      if (!mounted.current) return;
      if (lastConfirmed) dispatch({ kind: "stop-completed", operationId: lastConfirmed.id, confirmed: lastConfirmed.confirmed });
      if (errors.length) dispatch({ kind: "request-failed", message: errors.join(" · ") });
      await refresh.current();
    } catch (error) { if (mounted.current) dispatch({ kind: "request-failed", message: errorText(error) }); }
  };
  const select = async () => {
    if (!clientId || selecting) return;
    setSelecting(true); dispatch({ kind: "clear-error" });
    try { const used = await request("browser.use", { clientId }) as { persisted?: boolean } | undefined; if (mounted.current) { await refresh.current(); if (used?.persisted === false) dispatch({ kind: "request-failed", message: "브라우저를 선택했지만 저장하지 못했습니다. Bridge를 다시 시작하면 선택이 풀립니다." }); } }
    catch (error) { if (mounted.current) dispatch({ kind: "request-failed", message: errorText(error) }); }
    finally { if (mounted.current) setSelecting(false); }
  };
  const connected = state.conn.state === "connected";
  const attention = useAttentionCount(connected), waiting = attention.unread + attention.pending;
  // The automation tab loads when it is first opened and keeps its place from then on.
  const automationSeen = useRef(false);
  automationSeen.current ||= view === "automation";
  const toChat = (what: Omit<ChatRequest, "id">) => { setChatRequest({ ...what, id: Date.now() }); setView("chat"); };
  const toAutomation = (page: HubRequest["page"], message?: HubRequest["message"]) => { setHubRequest({ page, message, id: Date.now() }); setView("automation"); };
  const selected = state.browsers.find((browser) => browser.clientId === clientId)?.selected;
  const advancedNotice = useAdvancedNotice(localOperation && op ? op.id : undefined, localOperation && !!op);
  const questions = useQuestions();

  return <main className="app-shell">
    <header className="app-header">
      <h1 className="sr-only">AgentBrowser</h1>
      <div className="header-identity" ref={setIdentitySlot} />
      <div className="header-actions">
        {(op || state.stopping) && <button className="stop icon-text-btn" aria-label="브라우저 작업 중단" title="브라우저 작업 중단" disabled={!connected || !op || state.stopping} onClick={() => void stop()}><StopIcon size={11} />{state.stopping ? "중단 중…" : "중단"}</button>}
        <button type="button" className="quiet icon-button" title="설정" onClick={() => void chrome.runtime.openOptionsPage()}><SettingsIcon size={17} /><span className="sr-only">설정</span></button>
      </div>
    </header>
    {(questions.length > 0 || state.conn.detail || state.conn.versionMismatch || state.error || state.stopped || (view !== "browser" && (advancedNotice.recovery || advancedNotice.dialog))) && <div className="global-notices">
      <Questions list={questions} />
      {state.conn.versionMismatch && <p className="notice" role="status">확장(v{state.conn.extensionVersion})과 Bridge(v{state.conn.bridgeVersion}) 버전이 다릅니다. 기본 브라우저 제어는 계속 동작합니다. <button type="button" className="quiet" onClick={() => chrome.runtime.reload?.()}>확장 새로고침</button></p>}
      {state.conn.detail && <p className="muted" title={state.conn.detail}>{friendlyError(state.conn.detail).text}</p>}
      {state.error && <ErrorNotice message={state.error} />}
      {state.stopped && <p className="notice" role="status">중단됨: 이후 브라우저 조작이 차단되었습니다. 이미 제출된 웹사이트 요청은 취소되지 않습니다.</p>}
      {view !== "browser" && advancedNotice.recovery && <InterruptedInput tabId={advancedNotice.tabId} />}
      {view !== "browser" && advancedNotice.dialog && <p className="notice" role="status">웹페이지 {advancedNotice.dialog.type}: {advancedNotice.dialog.message} · 에이전트가 응답하거나 Chrome에서 직접 처리할 수 있습니다.</p>}
    </div>}
    <nav className="app-tabs" role="tablist" aria-label="작업 공간 보기" onKeyDown={event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const views: WorkspaceView[] = ["chat", "automation", "sessions", "browser"], position = views.indexOf(view);
      const next = event.key === "Home" ? 0 : event.key === "End" ? views.length - 1 : (position + (event.key === "ArrowRight" ? 1 : views.length - 1)) % views.length;
      event.preventDefault(); setView(views[next]!); event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
    }}>
      {([["chat", "대화"], ["automation", "자동화"], ["sessions", "세션"], ["browser", "브라우저"]] as const).map(([id, label]) => <button key={id} id={`tab-${id}`} role="tab" aria-controls={`view-${id}`} aria-selected={view === id} tabIndex={view === id ? 0 : -1} data-ops={id === "browser" && state.operations.length > 0 ? String(state.operations.length) : id === "automation" && waiting > 0 ? String(waiting) : undefined} onClick={() => setView(id)}>{label}</button>)}
    </nav>
    <div className="app-content">
    <Workbench operation={op} operations={state.operations} stopHandler={stopHandler} view={view} onViewChange={setView} conn={state.conn} request={chatRequest} identitySlot={identitySlot} onAutomation={toAutomation} />
    <div id="view-automation" className="view-scroll" role="tabpanel" aria-labelledby="tab-automation" hidden={view !== "automation"}>
      {automationSeen.current && <Suspense fallback={null}>
        <LazyAutomationHub connected={connected} visible={view === "automation"} unread={attention.unread} request={hubRequest}
          onSendPromptToChat={text => toChat({ text, send: true })} onDraftToChat={text => toChat({ text })} onOpenSession={(sessionId, profileId) => toChat({ sessionId, profileId })} />
      </Suspense>}
    </div>
    <div id="view-browser" className="browser-view view-scroll" role="tabpanel" aria-labelledby="tab-browser" hidden={view !== "browser"}>
      <section aria-label="현재 작업">
        <h2>현재 작업</h2>
        {op ? <>
          <p className="muted" title={op.id}>작업 탭 {op.tabs.length}개{state.operations.length > 1 ? ` · 다른 대화의 작업 ${state.operations.length - 1}개도 진행 중입니다. 각 대화에서 확인하고 중단할 수 있습니다.` : ""}</p>
          {localOperation ? <ul className="tabs">{tabs.map(tab => <li key={tab.id}><strong>{tab.id === op.currentTab ? "현재 · " : ""}{tab.title}</strong>{tab.url && <span className="url">{tab.url}</span>}</li>)}</ul> : <p>다른 브라우저의 작업 탭 · {op.currentTab}</p>}
        </> : <p className="muted">{connected ? "진행 중인 작업이 없습니다." : "브리지 연결 후 작업 상태를 확인할 수 있습니다."}</p>}
      </section>
      {localOperation && op && <BrowserExtras operationId={op.id} visible={view === "browser"} notice={advancedNotice} />}
      {state.browsers.length > 1 && <section aria-label="브라우저 선택">
        <h2>연결된 브라우저</h2>
        <ul className="plain-list">{state.browsers.map(browser => {
          const brand = browser.browserName === "edge" ? "Microsoft Edge" : browser.browserName === "chrome" ? "Chrome" : browser.browserName === "chromium" ? "Chromium" : null;
          return <li key={browser.clientId}>{browser.clientId === clientId ? (brand ? `이 브라우저 (${brand})` : "이 브라우저") : (brand ? `${brand} · ${browser.clientId}` : browser.clientId)} · {browser.connected ? "연결됨" : "끊김"}{browser.selected ? " · 선택됨" : ""}</li>;
        })}</ul>
        <button onClick={() => void select()} disabled={!connected || !clientId || selected || selecting || !!op}>{selecting ? "선택 중…" : "이 브라우저 사용"}</button>
        {!!op && !selected && <p className="muted">작업을 종료하거나 중단한 후 선택할 수 있습니다.</p>}
      </section>}
      <section aria-label="최근 작업 기록">
        <h2>최근 작업 기록</h2>
        {state.timeline.length ? <ol className="timeline">{[...state.timeline].reverse().map((entry, index) => {
          const { title, detail } = recordText(entry.tool, entry.summary);
          return <li key={`${entry.atMs}-${index}`}>
            <time>{new Date(entry.atMs).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false })}</time>
            <span className="timeline-text"><strong title={entry.tool}>{title}</strong>{detail && <small>{detail}</small>}</span>
            {entry.outcome !== "ok" && <span className="outcome failed">{outcomeLabel(entry.outcome)}</span>}
          </li>;
        })}</ol> : <p className="muted">아직 기록이 없습니다.</p>}
      </section>
      {state.mcpClients.length > 0 && <section aria-label="연결된 MCP 클라이언트">
        <h2>최근 MCP 클라이언트</h2>
        <p className="muted">{state.mcpClients.join(" · ")}</p>
      </section>}
    </div>
    </div>
  </main>;
}
