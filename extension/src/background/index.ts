import { waitForQaReload } from './qa-reload';
import {inputRecovery} from './input-recovery';
import { advancedAvailable } from '../agents/capabilities';
import { advancedBrowser } from './advanced-browser';
import { debugReads } from './debug-reads';
import { frameInputTarget } from './frame-input';
import { downloads } from './downloads';
import { BridgeConnection, type ConnStatus } from "./bridge-connection";
import { attachmentForAsync, uploads } from "./uploads";
import { createHandlers } from "./handlers";
import { chromeSessionStore } from "./dedupe";
import { CONFIRM_CLICKS_KEYS, confirmClicksOf, type ConfirmClicks } from "../protocol/confirm-clicks";
import { ProtocolError } from "../protocol/errors";
import { chromeStorage, realChromeApi } from "./chrome-api";
import { isExtensionPage } from "./sender";
import { panelRequests } from './panel-requests';
import { watchPanelLifecycle } from './panel-lifecycle';
import { servePicker } from './element-picker';
import { chromeDebugger, trustedInput, trustedTargetsFor } from './trusted-input';
import { readToolSettings, settingTools } from './tool-availability';
import { storedLeases } from '../sidepanel/request-target';
import { concurrentRequestsOn } from './concurrency';
import { operationChanges, sameTargets, statusOperations, type LiveOperation } from './operations';
import { acceptTrustedRequest } from './trusted-message';
import { groupTargets, loadGroupState, saveGroupState, chromeGroups, syncGroup, type GroupState } from './tab-groups';
import { contextTab } from './context-tab';
import { PENDING_CONTEXT_ACTION_KEY, handleContextMenuClick, registerContextMenus } from './context-menus';
import { extractMultiTabContext, type MultiTabListEntry } from './multi-tab';
import { applyBadge, badgeFor } from './badge';
import { questions, type Question } from './questions';
import { markedBefore, markerScript, remarkInQueue, shouldRemark, syncMarkers } from './work-marker';
import { notifyAutomationEvent, registerNotificationClickHandler } from './notifications';
import { WATCH_ALARM_PREFIX, evaluateWatchCondition, loadCachedWatches, loadWatchBaseline, saveWatchBaseline, syncWatchAlarms, type StoredWatch, type WatchCondition } from './page-watch';
import type { RecordedEvent } from '../content/recorder';

// Trusted input (off by default): the debugger is attached only to this browser's operation tabs.
// Console and network records follow each attachment (advanced features only) and end with it.
let advancedEnabled=false;
const debugRecords=debugReads(chromeDebugger(),()=>advancedEnabled,tabId=>trusted.ensure(tabId,trustedState()));
const debuggerApi=debugRecords.api;
const recovery=inputRecovery(chrome.storage.session,realChromeApi.listFrames);
chrome.tabs.onRemoved.addListener(tabId=>{void recovery.removeTab(tabId).catch(()=>{});});
const trusted = trustedInput(debuggerApi,()=>advancedEnabled&&advancedAvailable(),recovery);
// Page WebMCP tools (experimental, off by default) have their own setting and need no debugger.
let trustedEnabled = false, webmcpEnabled = false, confirmClicks: ConfirmClicks = "payment", ownClientId: string | undefined;
const ready = chrome.storage.local.get(["trustedInput", "advancedBrowser", "webmcp", "clientId", ...CONFIRM_CLICKS_KEYS]).then(stored => {
  const { trustedInput: on, advancedBrowser: advanced, webmcp, clientId } = stored;
  advancedEnabled = advanced === true;
  trustedEnabled = on === true;
  webmcpEnabled = webmcp === true;
  confirmClicks = confirmClicksOf(stored);
  if (typeof clientId === "string") ownClientId = clientId;
}).catch(() => {});
// The person holding the browser (paused operation) gets every tab back, debugger detached.
const trustedState = () => trustedTargetsFor(liveOperations, ownClientId, trustedEnabled);
const syncTrusted = (known = true) => void trusted.sync(trustedState(), known).catch(() => {});
// Optional tab groups: serialized so status bursts cannot group a tab twice.
let everConnected = false, groups: GroupState | undefined, grouping: Promise<unknown> = Promise.resolve();
const syncGroups = () => { grouping = grouping.then(async () => {
  const targets = groupTargets({ connected: lastStatus.state === "connected", everConnected }, ownOperations().flatMap(op => op.tabs ?? []));
  if (targets === null) return;
  groups ??= await loadGroupState(chrome.storage.session);
  const granted = await chrome.permissions.contains({ permissions: ["tabGroups"] }).catch(() => false);
  groups = await syncGroup(chromeGroups(), granted, targets, groups);
  await saveGroupState(chrome.storage.session, groups);
}).catch(() => {}); };
// Allowing or revoking tab groups in the options applies now, not at the next status change.
chrome.permissions.onAdded.addListener(syncGroups);
chrome.permissions.onRemoved.addListener(syncGroups);
// The Bridge offers MCP clients only the tools this browser would run now. Reports wait for the stored
// settings (a report of the defaults first would flip the list twice) and go out in order.
let toolReport: Promise<unknown> = Promise.resolve();
const reportTools = () => { toolReport = toolReport.then(() => ready).then(async () => {
  conn.sendEvent("browser.tools", { tools: settingTools(await readToolSettings(advancedEnabled, trustedEnabled, webmcpEnabled)) });
}).catch(() => {}); };
chrome.permissions.onAdded.addListener(perms => {
  reportTools();
  if (perms.permissions?.includes("notifications")) registerNotificationClickHandler();
});
chrome.permissions.onRemoved.addListener(() => reportTools());
const advanced=advancedBrowser(realChromeApi,debuggerApi,trusted,()=>advancedEnabled,tabId=>trusted.ensure(tabId,trustedState()),(requestId,args)=>requests.vision(requestId,args),tabId=>ownOperations().find(op=>op.tabs?.includes(tabId))??null,tabId=>recovery.status(tabId));
// Chrome does not say which tab started a download: new downloads are kept only while one operation runs.
// savePdf prints through the debugger that trusted input attaches to operation tabs.
const downloadTracker=downloads(()=>{const mine=ownOperations();return mine.length===1?mine[0]!.id:undefined;},()=>advanced.enabled(),id=>ownOperations().some(op=>op.id===id),
  {ensure:tabId=>trusted.ensure(tabId,trustedState()),print:async tabId=>(await debuggerApi.send<{data?:string}>(tabId,'Page.printToPDF',{printBackground:true})).data??''});
const handleBridgeRequest = createHandlers(realChromeApi, chromeSessionStore(), {
  ensure: tabId => trusted.ensure(tabId, trustedState()),
  screenshot: tabId => trusted.screenshot(tabId),
  stopping:tabId=>trusted.isStopping(tabId),
}, async (name, panelRequestId) => {
  // Only the panel request that holds the browser now; its files are forgotten when it ends.
  const { panelBrowserRequest } = await chrome.storage.local.get("panelBrowserRequest");
  return attachmentForAsync(uploads, storedLeases(panelBrowserRequest).find(lease => lease.requestId === panelRequestId), panelRequestId, name);
},advanced,downloadTracker,recovery,debugRecords,()=>webmcpEnabled,()=>confirmClicks);
let lastStatus: ConnStatus = { state: "connecting" };
// Toolbar badge inputs: the Bridge's current operation and whether the panel request awaits an answer.
let liveOperations: LiveOperation[] = [], waiting = false;
function ownOperations(clientId: unknown = ownClientId) { return typeof clientId === "string" ? liveOperations.filter(op => op.clientId === clientId) : []; }
/** The icon shows a hand-over first: the person is holding one of this browser's operations. */
const badgeOperation = (clientId: string | undefined) => { const mine = ownOperations(clientId); return mine.find(op => op.paused) ?? mine[0] ?? null; };
let marked: Set<number> | null = null, marking: Promise<unknown> = Promise.resolve();
const markerApi = { executeScript: (tabId: number, func: (active: boolean, color: string) => void, args: [boolean, string]) => chrome.scripting.executeScript({ target: { tabId }, func, args }) };
/** Frames this browser's operation tabs; serialized so quick status bursts cannot interleave. */
const refreshMarkers = () => { marking = marking.then(async () => {
  if (lastStatus.state !== "connected" && !everConnected) return;
  const { clientId } = await chrome.storage.local.get("clientId");
  const mine = ownOperations(clientId);
  const webTabs = async () => (await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })).map(tab => tab.id).filter((id): id is number => Number.isInteger(id));
  const previous = await markedBefore(chrome.storage.session, webTabs, marked);
  marked = await syncMarkers(markerApi, previous, mine.map(op => ({ tabs: op.tabs ?? [], paused: !!op.paused })));
  await chrome.storage.session.set({ markedTabs: [...marked] });
}).catch(() => {}); };
const refreshBadge = () => void chrome.storage.local.get("clientId")
  .then(({ clientId }) => applyBadge(badgeFor({ operation: badgeOperation(typeof clientId === "string" ? clientId : undefined), clientId: typeof clientId === "string" ? clientId : undefined, waiting: waiting || asking.list().length > 0 })))
  .catch(() => {});
/** Questions for programs that cannot ask their own user. The side panel shows them; with none in sight they
 * get a small window. It takes the focus but no button has it, so a key meant for another program answers nothing. */
let askWindow: number | undefined, placing: Promise<unknown> = Promise.resolve();
async function placeQuestions(list: Question[]): Promise<boolean> {
  const reply = await chrome.runtime.sendMessage({ kind: "browser-questions", questions: list }).catch(() => undefined) as { shown?: boolean; windowId?: number; focused?: boolean } | undefined;
  if (!list.length) {
    const done = askWindow; askWindow = undefined;
    if (done !== undefined) await chrome.windows.remove(done).catch(() => {});
    return true;
  }
  const attention = (id: number | undefined, focused?: true) => id === undefined ? undefined : chrome.windows.update(id, { drawAttention: true, ...(focused && { focused }) }).catch(() => {});
  if (reply?.shown) { if (reply.focused === false) await attention(reply.windowId); return true; }
  if (!list.some(question => question.waiting)) return true;
  if (askWindow !== undefined) { await attention(askWindow, true); return true; }
  askWindow = (await chrome.windows.create({ url: "src/ask/index.html", type: "popup", width: 440, height: 300, focused: true }))?.id;
  return askWindow !== undefined;
}
/** Commands that leave a page different from the one a question was asked about. */
const ACTS = new Set(["browser.click", "browser.fill", "browser.select", "browser.press", "browser.pointer", "browser.upload", "browser.navigate", "browser.webmcp.call"]);
const asking = questions(list => {
  refreshBadge();
  const placed = placing.then(() => placeQuestions(list));
  placing = placed.catch(() => {});
  return placed;
});
chrome.windows?.onRemoved?.addListener(id => {
  if (id !== askWindow) return;
  askWindow = undefined;
  // Closed without an answer: that is a no, unless the side panel still has the question.
  void chrome.runtime.sendMessage({ kind: "browser-questions", questions: asking.list() }).catch(() => undefined)
    .then((reply: { shown?: boolean } | undefined) => { if (!reply?.shown) for (const question of asking.list()) asking.answer(question.id, false); });
});
const pendingTabEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
const emitTabEvent = (event: string, data: Record<string, unknown>) => {
  if (lastStatus.state === "connected") conn.sendEvent(event, data);
  else {
    pendingTabEvents.push({ event, data });
    if (pendingTabEvents.length > 64) pendingTabEvents.shift();
  }
};
const conn = new BridgeConnection({
  WebSocketImpl: WebSocket,
  storage: chromeStorage,
  now: Date.now,
  setTimer: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clearTimer: (id) => clearTimeout(id),
  onRequest: (req) => {
    if (req.method === "browser.confirm") return asking.ask(req);
    if (req.method === "browser.cancel") asking.cancel(req.params);
    const reply = handleBridgeRequest(req);
    if (ACTS.has(req.method) && req.params.mode !== "hover") {
      const changed = () => asking.changed(String(req.params.operationId));
      void reply.then(changed, error => { if ((error?.details as { executed?: unknown } | undefined)?.executed !== false) changed(); });
    }
    return reply;
  },
  onDisconnect: () => { handleBridgeRequest.disconnect(); asking.disconnect(); },
  onStatus: (s) => { lastStatus = s; if (s.state === "connected") { everConnected = true; for (const queued of pendingTabEvents.splice(0)) conn.sendEvent(queued.event, queued.data); void requests.resume().catch(() => {}); reportTools(); syncAllWatches(); } if (s.state !== "connected") { liveOperations = []; waiting = false; refreshBadge(); refreshMarkers(); syncTrusted(s.state !== "connecting"); syncGroups(); } void chrome.runtime.sendMessage({ kind: "conn-status", status: s }).catch(() => {}); },
  extensionVersion: chrome.runtime.getManifest().version,
  reload: () => chrome.runtime.reload(),
  onEvent: (event, data) => {
    if (event === "automation.event" && data && typeof data === "object") {
      const ev = data as Record<string, unknown>;
      const kind = String(ev.kind ?? "");
      if (kind === "handoff.paused" && ev.handoff && typeof ev.handoff === "object") {
        const h = ev.handoff as { id?: string; title?: string; detail?: string; tabId?: number; url?: string };
        void notifyAutomationEvent({
          id: `handoff-${h.id ?? Date.now()}`,
          title: h.title || "AgentBrowser 자동 일시정지 — 확인 필요",
          message: h.detail || "Chrome 탭에서 직접 확인 후 이어서 진행하세요.",
          target: { tabId: h.tabId, url: h.url },
        });
      } else if (kind === "schedule.ran") {
        const auditId = typeof ev.auditId === "string" && ev.auditId ? ev.auditId : undefined;
        const tabId = typeof ev.tabId === "number" ? ev.tabId : undefined;
        void notifyAutomationEvent({
          id: `sched-${String(ev.jobId ?? Date.now())}`,
          title: `${ev.status === "ok" ? "예약 실행 완료" : ev.status === "dispatched" ? "예약 지시 전달" : "예약 결과 확인"} · ${String(ev.name ?? "")}`,
          message: String(ev.summary ?? "예약 작업이 실행되었습니다."),
          target: auditId
            ? { canvasUrl: chrome.runtime.getURL(`src/canvas/index.html?mode=audit&auditId=${encodeURIComponent(auditId)}`) }
            : tabId
              ? { tabId }
              : undefined,
        });
      }
    }
    if (event === "status.changed") {
      const next = statusOperations(data), { ended, moved } = operationChanges(liveOperations, next);
      // Each operation keeps its own screenshots and dialogs; only an ended or retargeted one loses them.
      if (!liveOperations.length || !next.length) advanced.reset(); else { for (const id of ended) advanced.forgetOperation(id); for (const id of moved) advanced.clear(id); }
      const update = !liveOperations.length || !sameTargets(liveOperations,next);
      liveOperations = next;
      asking.keepOnly(next.map(op => op.id));
      const mine = ownOperations(); void downloadTracker.observe(mine.length === 1 ? mine[0]!.id : undefined).catch(() => {});
      if (update) { refreshBadge(); refreshMarkers(); syncGroups(); }
      syncTrusted();
    }
    void chrome.runtime.sendMessage({ kind: "bridge-event", event, data }).catch(() => {});
  },
});

let previousAttention: string | undefined;
const requests=panelRequests((method,params)=>conn.request(method,params),()=>chrome.storage.local.get('concurrentRequests').then(concurrentRequestsOn,()=>false), reasons=>{
  const key = JSON.stringify(reasons);
  if (key === previousAttention) return;
  previousAttention=key;
  const write=Object.keys(reasons).length
    ? chrome.storage.session.set({panelRequestAttention:reasons})
    : chrome.storage.session.remove("panelRequestAttention");
  void write.catch(()=>{previousAttention=undefined;});
});
const AUTOMATION_BRIDGE_METHODS = new Set([
  "playbook.list", "playbook.get", "playbook.save", "playbook.delete", "playbook.match",
  "playbook.exportSkill", "playbook.importSkill", "playbook.run", "playbook.applyPatch", "playbook.rollback",
  "sitenote.list", "sitenote.save", "sitenote.delete", "sitenote.match",
  "schedule.list", "schedule.save", "schedule.delete", "schedule.toggle", "schedule.runNow",
  "watch.list", "watch.save", "watch.delete", "watch.reportChange",
  "inbox.list", "inbox.markRead",
  "audit.list", "audit.get", "audit.record",
  "handoff.list", "handoff.report", "handoff.resolve", "handoff.resume",
  "batch.parseFile", "batch.parseInline", "batch.list", "batch.get", "batch.create",
  "batch.delete", "batch.runNext", "batch.control", "batch.exportFailedCsv",
  "batch.exportWorkdir", "batch.handoffDownload", "batch.readUploadFile",
]);
const RECORDER_STATE_KEY = "liveRecorderState";
type RecorderSessionState = { active: boolean; tabId: number | null; startedAt: number; events: RecordedEvent[]; overflow?: boolean };
let recorderQueue: Promise<void> = Promise.resolve();

function serializeRecorder<T>(fn: () => Promise<T>): Promise<T> {
  const next = recorderQueue.catch(() => {}).then(fn);
  recorderQueue = next.then(() => {}, () => {});
  return next;
}

async function readRecorderState(): Promise<RecorderSessionState> {
  const raw = (await chrome.storage.session.get(RECORDER_STATE_KEY)) as Record<string, unknown>;
  const saved = raw[RECORDER_STATE_KEY] as RecorderSessionState | undefined;
  return saved && typeof saved === "object"
    ? { active: saved.active === true, overflow: !!saved.overflow, tabId: typeof saved.tabId === "number" ? saved.tabId : null, startedAt: Number(saved.startedAt) || 0, events: Array.isArray(saved.events) ? saved.events : [] }
    : { active: false, tabId: null, startedAt: 0, events: [] };
}

async function writeRecorderState(next: RecorderSessionState): Promise<void> {
  await chrome.storage.session.set({ [RECORDER_STATE_KEY]: next });
  const state = { active: next.active, count: next.events.length, overflow: !!next.overflow };
  void chrome.runtime.sendMessage({ kind: "recorder-updated", state }).catch(() => {});
}

function recorderError() {
  const message = "녹화 기록을 저장하거나 읽지 못했습니다. 녹화를 중지하고 단계를 확인하세요.";
  void chrome.runtime.sendMessage({ kind: "recorder-error", message }).catch(() => {});
  return { ok: false, error: { message } };
}

function mergeRecording(st: RecorderSessionState, ev: RecordedEvent) {
  if (st.overflow) return;
  const last = st.events.at(-1);
  if (last && ev.kind === "fill" && last.kind === "fill" && ev.fieldKey && last.fieldKey === ev.fieldKey && last.url === ev.url) {
    st.events[st.events.length - 1] = ev;
  } else if (st.events.length >= 200) {
    st.overflow = true;
  } else {
    st.events.push(ev);
  }
}

async function appendRecording(st: RecorderSessionState, ev: RecordedEvent) {
  if (st.overflow) return;
  mergeRecording(st,ev);
  await writeRecorderState(st);
}

async function captureWatchSnapshot(tabId: number) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      // Read rendered `document.body.innerText` directly (never detached clone, which falls back to raw `<script>`/`<style>` textContent).
      // `innerText` never exposes `<input type="password">` values.
      const rawText = document.body?.innerText ?? "";
      const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 400);
      const tables = [...document.querySelectorAll("table")].slice(0, 10).map(table => {
        const trs = [...table.querySelectorAll("tr")];
        const firstRow = trs[0];
        const columns = firstRow
          ? [...firstRow.querySelectorAll("th,td")].slice(0, 20).map(c => (c.textContent ?? "").trim().slice(0, 120))
          : [];
        const rows = trs.slice(1, 81).map(tr =>
          [...tr.querySelectorAll("td,th")].slice(0, 20).map(c => (c.textContent ?? "").trim().slice(0, 200)),
        );
        return { columns, rows };
      });
      return { title: document.title, url: location.href, lines, tables };
    },
  });
  return res?.result ?? null;
}

const isBridgeConnected = () => lastStatus.state === "connected";

async function waitForBridgeConnected(maxMs = 8_000): Promise<boolean> {
  if (isBridgeConnected()) return true;
  await ready.catch(() => {});
  conn.ensure();
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (isBridgeConnected()) return true;
    await new Promise(r => setTimeout(r, 250));
  }
  return isBridgeConnected();
}

const activeWatches = new Map<string, Promise<{ triggered: boolean; summary: string }>>();
function runZeroLlmPageWatch(watch: StoredWatch) {
  const existing = activeWatches.get(watch.id);
  if (existing) return existing;
  const task = checkPageWatch(watch).finally(() => activeWatches.delete(watch.id));
  activeWatches.set(watch.id, task);
  return task;
}

async function checkPageWatch(watch: StoredWatch): Promise<{ triggered: boolean; summary: string }> {
  if (!watch.url || !/^https?:\/\//i.test(watch.url)) return { triggered: false, summary: "지원하지 않는 URL" };
  let tabId: number | undefined;
  let done = false;
  let resolveWait!: () => void;
  const loaded = new Promise<void>(r => { resolveWait = r; });
  const finish = () => { if (!done) { done = true; chrome.tabs.onUpdated.removeListener(onUpd); clearTimeout(t); resolveWait(); } };
  const onUpd = (id: number, info: chrome.tabs.OnUpdatedInfo) => { if (tabId !== undefined && id === tabId && info.status === "complete") finish(); };
  const t = setTimeout(finish, 12_000);
  chrome.tabs.onUpdated.addListener(onUpd);
  try {
    const tab = await chrome.tabs.create({ url: watch.url, active: false });
    if (!tab.id) { finish(); return { triggered: false, summary: "백그라운드 탭 생성 실패" }; }
    tabId = tab.id;
    if (tab.status === "complete") finish();
    await loaded;
    const captured = await captureWatchSnapshot(tabId);
    if (!captured) return { triggered: false, summary: "스냅샷 캡처 실패" };
    const current = { id: watch.id, tabId, url: captured.url, title: captured.title, capturedAt: Date.now(), persistent: true, lines: captured.lines, tables: captured.tables };
    const prev = await loadWatchBaseline(watch.id);
    if (!prev) {
      await saveWatchBaseline(watch.id, current);
      return { triggered: false, summary: "초기 기준 스냅샷 저장됨" };
    }
    const condition: WatchCondition = watch.condition ?? { kind: "any_change" };
    const result = evaluateWatchCondition(prev, current, condition);
    if (result.triggered) {
      const bridgeReady = await waitForBridgeConnected(6_000);
      // A retry for the same baseline has the same event ID, including after an MV3 restart.
      const eventId = "change-" + prev.capturedAt;
      const ack = bridgeReady ? await conn.request("watch.reportChange", {
        id: watch.id, url: watch.url, eventId, condition: watch.condition, summary: result.summary,
      }).catch(() => null) as { duplicate?: boolean; inboxItem?: { summary?: string } } | null : null;
      if (!ack?.duplicate) {
        await notifyAutomationEvent({
          id: "watch-" + watch.id + "-" + eventId,
          title: "페이지 변화 감지 · " + watch.name,
          message: ack?.inboxItem?.summary ?? result.summary,
          target: { url: watch.url },
        }).catch(() => false);
      }
      if (!ack) return { triggered: true, summary: "변경 보고 대기 중 · 다음 검사에서 다시 확인합니다." };
      await saveWatchBaseline(watch.id, current);
      return { triggered: true, summary: ack.inboxItem?.summary ?? result.summary };
    } else {
      await saveWatchBaseline(watch.id, current);
    }
    return { triggered: result.triggered, summary: result.summary };
  } finally {
    finish();
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

registerNotificationClickHandler();

let watchSync = 0;
const syncAllWatches = () => {
  const version = ++watchSync;
  if (lastStatus.state !== "connected") return;
  void conn.request("watch.list", {}).then((res: unknown) => {
    const watches = ((res as { watches?: StoredWatch[] } | null)?.watches) ?? [];
    if (version === watchSync) return syncWatchAlarms(watches);
  }).catch(() => {});
};

chrome.alarms?.onAlarm?.addListener(alarm => {
  if (!alarm.name.startsWith(WATCH_ALARM_PREFIX)) return;
  const watchId = alarm.name.slice(WATCH_ALARM_PREFIX.length);
  void (async () => {
    const bridgeUp = await waitForBridgeConnected(8_000);
    let watches: StoredWatch[] = [];
    if (bridgeUp) {
      const res = await conn.request("watch.list", {}).catch(() => null);
      if (res) watches = (res as { watches?: StoredWatch[] }).watches ?? [];
      else watches = await loadCachedWatches();
    } else {
      watches = await loadCachedWatches();
    }
    const target = watches.find(w => w.id === watchId && w.enabled);
    if (target) await runZeroLlmPageWatch(target);
  })().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => { registerContextMenus(); void ready.then(() => conn.ensure()); });
chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.create("bridge-keepalive", { periodInMinutes: 1 });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  registerContextMenus();
  void ready.then(() => conn.ensure());
});
chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  void handleContextMenuClick(info, tab, {
    openPanel: async windowId => {
      if (windowId !== undefined && chrome.sidePanel?.open) {
        await chrome.sidePanel.open({ windowId });
      }
    },
    executeScript: async (tabId, reference) =>
      chrome.scripting.executeScript({
        target: { tabId },
        args: [reference],
        func: (ref: string) => {
          const text = ref === "selection" ? getSelection()?.toString() ?? "" : document.body?.innerText ?? "";
          return { title: document.title, url: location.href, text: text.slice(0, 16000), length: text.length };
        },
      }),
    setSession: async payload => {
      await chrome.storage.session.set({ [PENDING_CONTEXT_ACTION_KEY]: payload });
    },
    sendMessage: async message => {
      await chrome.runtime.sendMessage(message);
    },
  }).catch(() => {});
});
// Alarms wake a suspended worker; the timer makes completion prompt while the
// WebSocket keeps it alive. Neither path starts an unavailable OpenCode profile.
const reconcile=()=>{
  if(lastStatus.state!=='connected')return;
  // Repair markers lost to page replacement and pick up changed group permissions.
  if (liveOperations.length) { refreshMarkers(); syncGroups(); }
  void requests.reconcile().catch(()=>{});
  void requests.attention().then(found=>{ if(found.waiting!==waiting){ waiting=found.waiting; refreshBadge(); } });
};
// Keep alarms compatible with the existing minimum Chrome 116 and recover only if missing
// (unconditional create() on every SW wake-up resets the next fire time and can starve alarms).
const ensureAlarm = (name: string) => void chrome.alarms.get(name).then(existing => {
  if (!existing) void chrome.alarms.create(name, { periodInMinutes: 1 });
}).catch(() => {});
ensureAlarm("bridge-keepalive");
ensureAlarm('panel-request-reconcile');
setInterval(reconcile,15_000);
// Chrome 141+/142+: the same cleanup right when the side panel opens or closes; the polling above stays on.
watchPanelLifecycle(reconcile);
// The composer's element picker, in the tab the person is looking at. Registered now: a port can wake the worker.
servePicker(chrome.runtime, { pick: (tabId, windowId, signal) => handleBridgeRequest.pickElement(tabId, signal, undefined, windowId), message: (message, sender) => handleBridgeRequest.pickerMessage(message, sender, chrome.runtime.id), activeTab: async windowId => (await chrome.tabs.query(windowId === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId }))[0] });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "bridge-keepalive") void ready.then(() => conn.ensure());
  if (a.name === 'panel-request-reconcile') reconcile();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.trustedInput || changes.advancedBrowser || changes.clientId)) {
    if(changes.advancedBrowser){advancedEnabled=changes.advancedBrowser.newValue===true;if(advancedEnabled)advanced.clear();else{advanced.reset();debugRecords.reset();}}
    if (changes.trustedInput) trustedEnabled = changes.trustedInput.newValue === true;
    if (changes.clientId) ownClientId = typeof changes.clientId.newValue === "string" ? changes.clientId.newValue : undefined;
    syncTrusted(); syncGroups(); refreshMarkers(); reportTools();
  }
  if (area === "local" && changes.webmcp) { webmcpEnabled = changes.webmcp.newValue === true; reportTools(); }
  if (area === "local" && CONFIRM_CLICKS_KEYS.some(key => changes[key]))
    void chrome.storage.local.get(CONFIRM_CLICKS_KEYS).then(stored => { confirmClicks = confirmClicksOf(stored); });
  if (area === "local" && (changes.pairingToken || changes.bridgeUrl)) { void ready.then(() => { conn.stop(); conn.start(); }); }
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // The one content-script request: trusted input for the click or key it is executing right now.
  if (msg?.kind === "trusted-input") {
    void ready.then(async () => {
      const active = () => handleBridgeRequest.isRunning(sender.tab?.id ?? -1, msg.requestId, msg.action === 'text'?'browser.fill':msg.action === 'key' ? 'browser.press' : 'browser.click');
      const ok = acceptTrustedRequest(msg, sender, { runtimeId: chrome.runtime.id, running: handleBridgeRequest.isRunning, enabled: trustedEnabled, attached: tabId => trusted.isAttached(tabId), frameAllowed: (sender,id)=>advanced.enabled()&&handleBridgeRequest.frameAllowed(sender,id) });
      if (!ok) { sendResponse({ ok: false, reason: trusted.cancelledReason(sender.tab?.id ?? -1) ?? "not-allowed", dispatched: false, cancelled: !active() }); return; }
      const tabId = sender.tab!.id!;
      // A pick in this tab ends, and its sink is gone, before the agent's own input is checked or sent.
      const inputDone = await handleBridgeRequest.beginAgentInput(tabId);
      try {
        let from={x:msg.x,y:msg.y},to={x:msg.toX,y:msg.toY};
        try { if(advanced.enabled()&&sender.documentId){
          const focus=msg.action==='key'||msg.action==='text';
          if(msg.ref){const valid=await chrome.tabs.sendMessage(tabId,{kind:'trusted-verify',ref:msg.ref,focus},{documentId:sender.documentId});if(!valid?.ok)throw Object.assign(Error('stale-target'),{dispatched:false,cancelled:true});}
          const point=await frameInputTarget(tabId,sender.documentId,focus?undefined:from,active);if(point)from=point;
          if(msg.action==='drag')to=(await frameInputTarget(tabId,sender.documentId,to,active))!;
          if(!active())throw Object.assign(Error('cancelled'),{dispatched:false,cancelled:true});
        }
        }catch(error){throw Object.assign(error as object,{dispatched:false,verificationFailed:true});}
        const checked=async(phase?:string)=>{
          if(!active())return false;
          if(phase==='continue'||phase==='release')return active();
          // Hover may reveal a separate action between mouseMoved and mousePressed.
          // The top frame needs this guard even with advanced frame input off.
          const pointer = msg.action === 'click' || msg.action === 'drag';
          if (msg.ref && (pointer || advanced.enabled())) {
            const verify = async (ref: string, point?: {x:number; y:number}) => {
              const response = sender.documentId && await chrome.tabs.sendMessage(tabId,
                {kind:'trusted-verify',ref,focus:!pointer,point},{documentId:sender.documentId}).catch(()=>null);
              if (!response?.ok) throw Object.assign(Error('The input target changed'),{dispatched:false,verificationFailed:true});
            };
            await verify(msg.ref, pointer ? {x:msg.x, y:msg.y} : undefined);
            if (msg.action === 'drag') await verify(msg.toRef, {x:msg.toX,y:msg.toY});
          }
          if(advanced.enabled()&&sender.documentId){
            try {
              const mapped=await frameInputTarget(tabId,sender.documentId,msg.action==='text'||msg.action==='key'?undefined:{x:msg.x,y:msg.y},active);
              if(mapped&&(mapped.x!==from.x||mapped.y!==from.y))throw Error('Frame geometry changed');
              if(msg.action==='drag'){
                const end=await frameInputTarget(tabId,sender.documentId,{x:msg.toX,y:msg.toY},active);
                if(end?.x!==to.x||end?.y!==to.y)throw Error('Drag target changed');
              }
            }catch(error){throw Object.assign(error as object,{dispatched:false,verificationFailed:true});}
            const documents=await chrome.webNavigation.getAllFrames({tabId});if(!documents?.some(f=>f.documentId===sender.documentId))throw Object.assign(Error('Frame document changed'),{dispatched:false,verificationFailed:true});
          }
          return active();
        };
        const result = await (msg.action==='text'?trusted.text(tabId,msg.text,checked,sender.documentId):msg.action==='click'?trusted.click(tabId,from.x,from.y,msg.mode,checked,sender.documentId):msg.action==='drag'?trusted.drag(tabId,from,to,checked,sender.documentId):trusted.key(tabId,msg.key,msg.modifiers,checked,sender.documentId));
        sendResponse({ok:true,...result});
      } catch (error) {
        const err = error as { dispatched?: unknown; cancelled?: unknown; verificationFailed?: unknown; inputRecoveryRequired?: unknown } | null | undefined;
        sendResponse({ok:false,reason:trusted.cancelledReason(tabId)??'debugger-error',dispatched:err?.dispatched!==false,cancelled:err?.cancelled===true,verificationFailed:err?.verificationFailed===true,inputRecoveryRequired:err?.inputRecoveryRequired===true});
      } finally { inputDone(); }
    });
    return true;
  }
  // Content-script live recorder events arrive from web pages (not extension pages), so validate sender.id + tab.id
  // BEFORE the `isExtensionPage` guard and serialize updates to prevent concurrent RMW races.
  if (msg?.kind === "recorder-event" && msg.event && sender.id === chrome.runtime.id && typeof sender.tab?.id === "number") {
    const senderTabId = sender.tab.id;
    const ev = msg.event as RecordedEvent;
    void serializeRecorder(async () => {
      const st = await readRecorderState();
      if (!st.active) return;
      if (st.tabId !== null && senderTabId !== st.tabId) return;
      await appendRecording(st, ev);
    }).then(() => sendResponse({ ok: true }), () => sendResponse(recorderError()));
    return true;
  }
  // Extension pages only; a content script must never be able to reach the bridge or read its status.
  if (!isExtensionPage(sender, chrome.runtime.id)) return;
  if(msg?.kind==='advanced-status'){
    void ready.then(()=>{
      const op=ownOperations().find(op=>op.id===msg.operationId);
      if(!op){sendResponse({ok:false});return;}
      const tabId=op.currentTab;
      if(typeof tabId!=='number'||tabId<=0){sendResponse({ok:true,result:{dialog:null,inputRecoveryRequired:false}});return;}
      return recovery.status(tabId).then(status=>sendResponse({ok:true,result:{dialog:advanced.pending(tabId),inputRecoveryRequired:status.required}}),()=>sendResponse({ok:false}));
    });
    return true;
  }
  if(msg?.kind==='downloads-list'||msg?.kind==='download-bind'){
    void ready.then(()=>{
      const op=ownOperations().find(op=>op.id===msg.operationId)?.id;
      if(!op){sendResponse({ok:false,error:{message:'현재 브라우저 작업이 아닙니다.'}});return;}
      const work=msg.kind==='downloads-list'?downloadTracker.list(op):downloadTracker.bind(op,Number(msg.downloadId));
      return work.then(result=>sendResponse({ok:true,result}),error=>sendResponse({ok:false,error:{message:String(error.message)}}));
    });
    return true;
  }
  if (msg?.kind === "request-attention") {
    void requests.attention().then(sendResponse);
    return true;
  }
  if(['request-prepare','request-cancel','request-finish','request-discard'].includes(msg?.kind)) {
    const work=msg.kind==='request-prepare'?requests.prepare(msg.lease,msg.target,msg.previousOperationId,msg.files,msg.skippedFiles):msg.kind==='request-discard'?requests.discard(msg.requestId):msg.kind==='request-finish'?requests.finish(msg.scope):requests.cancel(msg.scope);
    work.then(result=>sendResponse({ok:true,result}),error=>sendResponse({ok:false,error:{message:error instanceof Error?error.message:String(error)}}));
    return true;
  }
  if (msg?.kind === "pair-with-code" && typeof msg.code === "string") {
    conn.pairWithCode(msg.code).then(() => sendResponse({ ok: true }), (error) => sendResponse({ ok: false, error: error instanceof ProtocolError ? error.toRpc() : { code: "INTERNAL", message: String(error), retry: "never" } }));
    return true;
  }
  if (msg?.kind === "reconnect") { void ready.then(() => { conn.stop(); conn.start(); }); sendResponse({ ok: true }); return; }
  if (msg?.kind === "profiles-changed") { sendResponse({ ok: true }); return; }
  if (msg?.kind === "get-conn-status") { sendResponse(lastStatus); return; }
  if (msg?.kind === "browser-questions-get") { sendResponse({ questions: asking.list() }); return; }
  if (msg?.kind === "browser-question-answer") { asking.answer(String(msg.id), msg.accepted === true); sendResponse({ ok: true }); return; }
  if (msg?.kind === "highlight-element") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && Number.isInteger(msg.tabId) && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id || !tab.url || !["http:", "https:"].includes(new URL(tab.url).protocol)) {
        sendResponse({ ok: false });
        return;
      }
      if (tab.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      let res = await chrome.tabs.sendMessage(tab.id, {
        kind: "highlight-element",
        ...(typeof msg.ref === "string" ? { ref: msg.ref } : {}),
        ...(typeof msg.query === "string" ? { query: msg.query } : {}),
      }).catch(() => null);
      if (!res) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
        res = await chrome.tabs.sendMessage(tab.id, {
          kind: "highlight-element",
          ...(typeof msg.ref === "string" ? { ref: msg.ref } : {}),
          ...(typeof msg.query === "string" ? { query: msg.query } : {}),
        }).catch(() => null);
      }
      sendResponse({ ok: res?.ok === true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.kind === "page-diff-capture") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && Number.isInteger(msg.tabId) && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id || !tab.url || !["http:", "https:"].includes(new URL(tab.url).protocol)) {
        throw new Error("일반 HTTP(S) 페이지에서만 스냅샷 비교를 사용할 수 있습니다.");
      }
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const rawText = document.body?.innerText ?? "";
          const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 400);
          const tables = [...document.querySelectorAll("table")].slice(0, 10).map(table => {
            const trs = [...table.querySelectorAll("tr")];
            const firstRow = trs[0];
            const columns = firstRow
              ? [...firstRow.querySelectorAll("th,td")].slice(0, 20).map(c => (c.textContent ?? "").trim().slice(0, 120))
              : [];
            const rows = trs.slice(1, 81).map(tr =>
              [...tr.querySelectorAll("td,th")].slice(0, 20).map(c => (c.textContent ?? "").trim().slice(0, 200)),
            );
            return { columns, rows };
          });
          return { tabId: 0, title: document.title, url: location.href, lines, tables };
        },
      });
      if (!res?.result) throw new Error("페이지 내용을 읽지 못했습니다.");
      sendResponse({ ok: true, result: { ...res.result, tabId: tab.id } });
    })().catch(error => sendResponse({ ok: false, error: { message: error instanceof Error ? error.message : "페이지 캡처 실패" } }));
    return true;
  }
  if (msg?.kind === "multi-tab-list") {
    void (async () => {
      const allTabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
      const groupTitles = new Map<number, string>();
      const hasGroups = await chrome.permissions.contains({ permissions: ["tabGroups"] }).catch(() => false);
      if (hasGroups && chrome.tabGroups?.query) {
        const groupsList = await chrome.tabGroups.query({}).catch(() => []);
        for (const g of groupsList) {
          if (typeof g.id === "number" && g.title) groupTitles.set(g.id, g.title);
        }
      }
      const tabs: MultiTabListEntry[] = allTabs
        .filter((t): t is chrome.tabs.Tab & { id: number; url: string } => typeof t.id === "number" && typeof t.url === "string")
        .map(t => ({
          id: t.id,
          title: t.title || t.url,
          url: t.url,
          windowId: t.windowId,
          groupId: typeof t.groupId === "number" && t.groupId >= 0 ? t.groupId : undefined,
          groupTitle: typeof t.groupId === "number" ? groupTitles.get(t.groupId) : undefined,
          active: t.active,
        }));
      sendResponse({ ok: true, result: { tabs } });
    })().catch(error => sendResponse({ ok: false, error: { message: error instanceof Error ? error.message : "탭 목록 조회 실패" } }));
    return true;
  }
  if (msg?.kind === "multi-tab-extract" && Array.isArray(msg.tabIds)) {
    void (async () => {
      const result = await extractMultiTabContext(msg.tabIds as number[], {
        getTab: id => chrome.tabs.get(id),
        readTabText: async id => {
          const [res] = await chrome.scripting.executeScript({
            target: { tabId: id },
            func: () => {
              const clone = document.body?.cloneNode(true) as HTMLElement | null;
              if (clone) {
                for (const pw of clone.querySelectorAll('input[type="password"]')) pw.remove();
              }
              return { title: document.title, url: location.href, text: clone?.innerText ?? document.body?.innerText ?? "" };
            },
          });
          return res?.result ?? null;
        },
      });
      sendResponse({ ok: true, result });
    })().catch(error => sendResponse({ ok: false, error: { message: error instanceof Error ? error.message : "멀티탭 읽기 실패" } }));
    return true;
  }
  if (msg?.kind === "browser-context" && ["current-tab", "selection"].includes(msg.reference)) {
    void (async () => {
      const status = lastStatus.state === "connected" ? await conn.request("status.get", {}) as Parameters<typeof contextTab>[0] : undefined;
      const clientId = (await chrome.storage.local.get("clientId")).clientId;
      const tab = await contextTab(status, clientId, typeof msg.tabId === "number" ? msg.tabId : undefined,
        { get: id => chrome.tabs.get(id), active: async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] },
        typeof msg.operationId === "string" ? msg.operationId : undefined);
      if (!tab?.id || !tab.url || !["http:", "https:"].includes(new URL(tab.url).protocol)) throw new Error("일반 HTTP(S) 페이지에서만 브라우저 참조를 첨부할 수 있습니다.");
      const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [msg.reference], func: (reference: string) => { const text = reference === "selection" ? getSelection()?.toString() ?? "" : document.body?.innerText ?? ""; return { title: document.title, url: location.href, text: text.slice(0, text.length > 16000 && /[\ud800-\udbff]/.test(text[15999]!) ? 15999 : 16000), length: text.length }; } });
      if (!result?.result || (msg.reference === "selection" && !result.result.text)) throw new Error("선택한 텍스트가 없습니다.");
      sendResponse({ ok: true, result: { ...result.result, tabId: tab.id, reference: msg.reference } });
    })().catch(error => sendResponse({ ok: false, error: { code: "UNSUPPORTED_PAGE", message: error instanceof Error ? error.message : "페이지 참조를 읽지 못했습니다.", retry: "never" } }));
    return true;
  }
  if (msg?.kind === "recorder-start") {
    void serializeRecorder(async () => {
      const tab = typeof msg.tabId === "number" && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) throw new Error("일반 HTTP(S) 탭에서만 시연 녹화를 시작할 수 있습니다.");
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
      await chrome.tabs.sendMessage(tab.id, { kind: "recorder-start" });
      const next: RecorderSessionState = { active: true, tabId: tab.id, startedAt: Date.now(), events: [] };
      try { await writeRecorderState(next); }
      catch (error) {
        await chrome.tabs.sendMessage(tab.id, { kind: "recorder-stop" }).catch(() => {});
        throw error;
      }
      return next;
    }).then(
      result => sendResponse({ ok: true, result }),
      e => sendResponse({ ok: false, error: { message: e instanceof Error ? e.message : "녹화를 시작하지 못했습니다." } }),
    );
    return true;
  }
  if (msg?.kind === "recorder-stop") {
    void serializeRecorder(async () => {
      const st = await readRecorderState();
      if (st.active && st.tabId) {
        const stopped = await chrome.tabs.sendMessage(st.tabId, { kind: "recorder-stop" }).catch(() => null);
        if (stopped?.finalInput?.kind === "fill") mergeRecording(st, stopped.finalInput);
      }
      const next: RecorderSessionState = { ...st, active: false };
      await writeRecorderState(next);
      return next;
    }).then(
      result => sendResponse({ ok: true, result }),
      e => sendResponse({ ok: false, error: { message: e instanceof Error ? e.message : "녹화를 중지하지 못했습니다." } }),
    );
    return true;
  }
  if (msg?.kind === "recorder-status") {
    void serializeRecorder(readRecorderState).then(st => sendResponse({ ok: true, result: st }), () => sendResponse(recorderError()));
    return true;
  }
  if (msg?.kind === "watch-check-now" && msg.watch) {
    void runZeroLlmPageWatch(msg.watch as StoredWatch)
      .then(result => sendResponse({ ok: true, result }))
      .catch(e => sendResponse({ ok: false, error: { message: e instanceof Error ? e.message : "감시 확인 실패" } }));
    return true;
  }
  if (msg?.kind === "hitl-check") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) { sendResponse({ ok: true, result: { signal: null } }); return; }
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
      const res = await chrome.tabs.sendMessage(tab.id, { kind: "hitl-check", expectedUrl: msg.expectedUrl }).catch(() => ({ signal: null }));
      sendResponse({ ok: true, result: { tabId: tab.id, url: tab.url, signal: res?.signal ?? null } });
    })();
    return true;
  }
  if (msg?.kind === "debug-summary") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id) { sendResponse({ ok: true, result: { tabId: null, attached: false, errors: [], failedRequests: [], totalConsole: 0, totalNetwork: 0 } }); return; }
      const sinceMs = typeof msg.sinceMs === "number" ? msg.sinceMs : undefined;
      const summary = debugRecords.summarize(tab.id, sinceMs);
      sendResponse({ ok: true, result: { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "", ...summary } });
    })();
    return true;
  }
  if (msg?.kind === "qa-before-reload" || msg?.kind === "qa-reload-capture") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) throw new Error("일반 HTTP(S) 탭에서만 QA 재검증을 실행할 수 있습니다.");
      const tabId = tab.id;
      const beforeImg = tab.active ? await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => "") : "";
      const sinceMs = Date.now();
      await waitForQaReload(tabId);
      await new Promise(r => setTimeout(r, 350));
      const refreshed = await chrome.tabs.get(tabId);
      const afterImg = msg.kind === "qa-reload-capture" && refreshed.active
        ? await chrome.tabs.captureVisibleTab(refreshed.windowId, { format: "png" }).catch(() => "")
        : "";
      const summary = debugRecords.summarize(tabId, sinceMs);
      sendResponse({ ok: true, result: { tabId, sinceMs, title: refreshed.title ?? "", url: refreshed.url ?? "", beforeImg, afterImg, ...summary } });
    })().catch(e => sendResponse({ ok: false, error: { message: e instanceof Error ? e.message : "QA 재검증 실패" } }));
    return true;
  }
  if (msg?.kind === "qa-after-capture") {
    void (async () => {
      const tab = typeof msg.tabId === "number" && msg.tabId > 0
        ? await chrome.tabs.get(msg.tabId).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!tab?.id) throw new Error("대상 탭을 찾지 못했습니다.");
      const afterImg = tab.active ? await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => "") : "";
      const sinceMs = typeof msg.sinceMs === "number" ? msg.sinceMs : undefined;
      const summary = debugRecords.summarize(tab.id, sinceMs);
      sendResponse({ ok: true, result: { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "", afterImg, ...summary } });
    })().catch(e => sendResponse({ ok: false, error: { message: e instanceof Error ? e.message : "QA 후속 캡처 실패" } }));
    return true;
  }
  if (msg?.kind === "bridge" && (["status.get", "confirmation.pending", "operation.abort", "operation.pause", "operation.resume", "browser.use", "profile.list", "profile.discover", "profile.save", "profile.updateMetadata", "profile.delete", "runtime.ensure", "runtime.status", "runtime.stop", "doctor.run", "settings.get", "settings.set",
    "agent.catalog", "agent.sessions", "agent.create", "agent.rename", "agent.remove", "agent.select",
    "agent.messages", "agent.send", "agent.cancel", "agent.events", "agent.state", "agent.reply"].includes(msg.method) || AUTOMATION_BRIDGE_METHODS.has(msg.method))) {
    const work=()=>conn.request(msg.method, msg.params ?? {}).then(async r => {
      if((msg.method==='profile.delete'||msg.method==='runtime.stop')&&typeof msg.params?.profileId==='string')await requests.removeProfile(msg.params.profileId);
      if (msg.method === "watch.save" || msg.method === "watch.delete") syncAllWatches();
      return r;
    });
    const profileId=msg.method==='profile.save'?msg.params?.profile?.id:msg.params?.profileId;
    const result=['profile.save','profile.delete','runtime.stop'].includes(msg.method)&&typeof profileId==='string'
      ? requests.manageProfile(profileId,work):work();
    result.then((r) => sendResponse({ ok: true, result: r }), (e) => sendResponse({ ok: false, error: e instanceof ProtocolError ? e.toRpc() : { code: "INTERNAL", message: String(e), retry: "never" } }));
    return true;
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  emitTabEvent("tab.closed", { tabId });
  void serializeRecorder(async () => {
    const st = await readRecorderState();
    if (st.active && st.tabId === tabId) {
      await writeRecorderState({ ...st, active: false });
    }
  }).catch(recorderError);
});
// Chrome swaps a tab for a new id when it unloads it to save memory; the Bridge moves the operation along.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => { emitTabEvent("tab.replaced", { removedTabId, addedTabId }); });
// A navigation replaces the document and its marker; put it back on a tab that is still marked.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url, transitionQualifiers }) => {
  if (frameId !== 0) return;
  if (url && /^https?:\/\//i.test(url)) {
    void serializeRecorder(async () => {
      const st = await readRecorderState();
      if (!st.active || st.tabId !== tabId) return;
      const last = st.events.at(-1);
      if (!last || last.url !== url) {
        await appendRecording(st, { at: Date.now(), kind: "navigate", url });
      }
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).catch(() => {});
      await chrome.tabs.sendMessage(tabId, { kind: "recorder-start" });
    }).catch(recorderError);
  }
  if (marked === null || !shouldRemark(tabId, frameId, marked)) {
    if (marked === null) refreshMarkers();
    // A page restored from the back/forward cache still shows the marker it had when it was left.
    if (transitionQualifiers.includes("forward_back")) marking = marking.then(() => marked?.has(tabId) ? undefined
      : chrome.scripting.executeScript({ target: { tabId }, func: markerScript, args: [false, ""] })).catch(() => {});
    return;
  }
  marking = remarkInQueue(marking, tabId, frameId, () => marked, tabId => {
    const label = ownOperations().find(op => op.tabs?.includes(tabId))?.paused ? "AgentBrowser · 사용자가 조작 중" : "AgentBrowser 작업 중";
    return chrome.scripting.executeScript({ target: { tabId }, func: markerScript, args: [true, label] });
  });
});
void ready.then(() => { conn.start(); });
