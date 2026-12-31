import { SessionNotFound } from "../agents/stdio";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { resolveCompatibility, type CompatibilityReport } from "../agents/compatibility";
import { OpenCodeApiError } from "../agents/errors";
import { createAgentClient } from "../agents/factory";
import type { AgentClient, ApiVersion, RuntimeCapabilities, VcsInfo } from "../agents/types";
import { DELTA_EVENT_TYPES, MAX_SESSION_PAGES, initialWorkbench, workbenchReducer, bridgeRequest, codeOf, loadSessionPages, operationBindings, publishedBindings, readPendingAndStatuses, sameMessage, toolOutcome, type Data, type UiMessage } from "./workbench-state";
import { extractToolText } from "../agents/opencode-v2/normalize";
import { bridgeUnavailable } from "./error-text";

// An event stream that stays down this long is treated as a restarted or stopped server.
const OFFLINE_RECOVERY_MS = 5_000;
const FULL_POLL_EVERY = 5;
const STREAM_LOST = "OpenCode 서버와 연결이 끊겼습니다. 서버 상태를 확인한 뒤 다시 시도하세요.";
// Measured on v2: the first GET /api/vcs after a location boots is empty and the branch is there about 3 s later.
const VCS_RETRY_MS = 3_000;
const SERVER_STOPPED = "설정에서 이 실행 환경의 서버를 중지했습니다. 다시 사용하려면 [다시 시도]를 누르세요.";
/** The conversation is not in this environment, or not any more. */
export const sessionGone = (value: unknown) => value instanceof SessionNotFound || (value instanceof OpenCodeApiError && value.status === 404);

export function useWorkbench() {
  const [state, dispatch] = useReducer(workbenchReducer, initialWorkbench);
  const [profiles, setProfiles] = useState<Data[]>([]), [profilesLoaded, setProfilesLoaded] = useState(false), [profileId, setProfileId] = useState("");
  const [runtime, setRuntime] = useState<Data>(), [directory, setDirectory] = useState("");
  const [apiVersion, setApiVersion] = useState<ApiVersion | undefined>("v2"), [capabilities, setCapabilities] = useState<RuntimeCapabilities>({});
  const [compatibility, setCompatibility] = useState<CompatibilityReport | null>(null);
  const [sessions, setSessions] = useState<Data[]>([]), [sessionId, setSessionId] = useState("");
  const [knownSessions, setKnownSessions] = useState<Record<string, Data>>({}), [sessionsLoading, setSessionsLoading] = useState(false), [hasMoreSessions, setHasMoreSessions] = useState(false);
  const sessionQuery = useRef({ search: "", limit: 50, cursor: null as string | null, pages: 1 }), sessionListRevision = useRef(0), knownRef = useRef(knownSessions);
  knownRef.current = knownSessions;
  const deletedSessions = useRef(new Set<string>());
  const [catalog, setCatalog] = useState<Data>({ all: [], connected: [], default: {} });
  const [agents, setAgents] = useState<Data[]>([]), [commands, setCommands] = useState<Data[]>([]), [skills, setSkills] = useState<Data[]>([]);
  const [todos, setTodos] = useState<Data[]>([]), [children, setChildren] = useState<Data[]>([]), [diff, setDiff] = useState<Data[]>([]), [mcp, setMcp] = useState<Data>({});
  // When each MCP server last announced a changed tool list (v1 `mcp.tools.changed`; v1 sends nothing on connect).
  const [mcpToolsChanged, setMcpToolsChanged] = useState<Record<string, number>>({});
  const [vcs, setVcs] = useState<VcsInfo | null>(null);
  const [usageLimits, setUsageLimits] = useState<Data | null>(null);
  const [savedPermissions, setSavedPermissions] = useState<Data[]>([]);
  const [artifacts, setArtifacts] = useState<Data[]>([]);
  const [durableSynced, setDurableSynced] = useState(false);
  const durableSyncedRef = useRef(false);
  const lastSeqBySession = useRef(new Map<string, number>());
  const seenEventIds = useRef(new Set<string>());
  const capabilitiesRef = useRef<RuntimeCapabilities>({});
  capabilitiesRef.current = capabilities;
  const [connected, setConnected] = useState(false), [loading, setLoading] = useState(false), [error, setErrorText] = useState(""), [errorCode, setErrorCode] = useState<string>();
  // The Bridge protocol code of the shown error, when it has one; error-text classifies by it.
  const shownError = useRef({ message: "", code: undefined as string | undefined });
  const setError = useCallback((message: string, code?: string) => { shownError.current = { message, code: message ? code : undefined }; setErrorText(message); setErrorCode(message ? code : undefined); }, []);
  const client = useRef<AgentClient | undefined>(undefined), epoch = useRef(0), stream = useRef<AbortController | undefined>(undefined), selected = useRef("");
  const syncing = useRef(false), buffered = useRef<Data[]>([]), refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), pendingRefreshDetails = useRef(false), listTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingDeltas = useRef<Data[]>([]), deltaFrame = useRef<number | undefined>(undefined);
  const clearDeltas = useCallback(() => {
    if (deltaFrame.current !== undefined) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(deltaFrame.current);
      else clearTimeout(deltaFrame.current);
      deltaFrame.current = undefined;
    }
    pendingDeltas.current = [];
  }, []);
  const flushDeltas = useCallback(() => {
    if (deltaFrame.current !== undefined) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(deltaFrame.current);
      else clearTimeout(deltaFrame.current);
      deltaFrame.current = undefined;
    }
    if (!pendingDeltas.current.length) return;
    const batch = pendingDeltas.current; pendingDeltas.current = [];
    dispatch({ type: "events", events: batch });
  }, []);
  const queueDelta = useCallback((event: Data) => {
    pendingDeltas.current.push(event);
    if (deltaFrame.current !== undefined) return;
    if (typeof requestAnimationFrame === "function") deltaFrame.current = requestAnimationFrame(() => { deltaFrame.current = undefined; flushDeltas(); });
    else deltaFrame.current = setTimeout(() => { deltaFrame.current = undefined; flushDeltas(); }, 16) as unknown as number;
  }, [flushDeltas]);
  const bindings = useRef(new Map<string, { client: AgentClient; sessionID: string; profileId: string; directory: string }>());
  const recentSessions = useRef(new Map<string, string>()), metadataRevision = useRef(0);
  const responseWatch = useRef({ epoch: 0, sessionID: "", until: 0 }), latestState = useRef(state), lightPolls = useRef(0);
  latestState.current = state;
  const [watchRevision, setWatchRevision] = useState(0);
  // Child lists keyed by parent ID. A missing key means "not checked yet", so the tree shows no toggle.
  const [childIndex, setChildIndex] = useState<Record<string, Data[]>>({});
  const childGeneration = useRef(0), [childFreshness, setChildFreshness] = useState(0);
  const childQueue = useRef<string[]>([]), childRequested = useRef(new Set<string>()), childActive = useRef(0);
  const lastMessageEvent = useRef(new Map<string, number>()), rerunDetails = useRef(false), previousStatus = useRef({ id: "", type: undefined as string | undefined });
  const currentProfile = useRef(""), selectionRevision = useRef(0);
  const opening = useRef<{active:boolean; workdir?:string}>({active:false});
  // A failed event stream gets one automatic runtime.ensure; a second failure before the stream is back waits for the user.
  const autoRecovered = useRef(false), offlineTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), streamOnline = useRef(false);
  const reconnect = useRef<(id: string, workdir?: string, restoreId?: string, automatic?: boolean) => Promise<void>>(async () => {});
  const streamEventHandler = useRef<(event: Data) => void>(() => {});
  const captureScope = useCallback(() => { const revision = epoch.current, selection = selectionRevision.current; return () => revision === epoch.current && selection === selectionRevision.current; }, []);
  const fail = useCallback((value: unknown) => setError(value instanceof Error ? value.message : String(value), codeOf(value)), [setError]);
  // The folder's branch. `retryEmpty` reads once more VCS_RETRY_MS after an empty answer (v2 right after boot).
  // The newest read wins over a slower earlier one; a reconnect discards both and the pending re-read.
  const vcsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), vcsRead = useRef(0);
  const readVcs = useCallback(async (retryEmpty = false): Promise<void> => {
    const api = client.current, revision = epoch.current, read = ++vcsRead.current;
    if (!api?.getVcsInfo) return;
    const next = await api.getVcsInfo().catch(() => null);
    if (revision !== epoch.current || read !== vcsRead.current) return;
    setVcs(next);
    if (retryEmpty && !next?.branch) {
      clearTimeout(vcsTimer.current);
      vcsTimer.current = setTimeout(() => { vcsTimer.current = undefined; if (revision === epoch.current) void readVcs(); }, VCS_RETRY_MS);
    }
  }, []);
  const mergeSessions = (items: Data[]) => setKnownSessions(previous => { const next = { ...previous }; for (const item of items) if (typeof item?.id === "string" && !deletedSessions.current.has(item.id)) next[item.id] = item; return next; });
  const refreshSessions = useCallback(async (search?: string, appendCursor?: string | null) => {
    const api = client.current, revision = epoch.current; if (!api) return;
    if (search !== undefined) sessionQuery.current = { search, limit: 50, cursor: null, pages: 1 };
    const query = { ...sessionQuery.current }, request = ++sessionListRevision.current;
    setSessionsLoading(true);
    try {
      const page = (cursor?: string) => api.listSessions({ limit: query.limit, search: query.search || undefined, cursor });
      // A refresh of a cursor-paged list (v2) reloads every page "more" had brought in; v1 grows `limit` instead.
      const result = appendCursor ? await page(appendCursor) : await loadSessionPages(page, query.pages);
      if (revision !== epoch.current || request !== sessionListRevision.current) return;
      if (appendCursor) sessionQuery.current.pages = Math.min(sessionQuery.current.pages + 1, MAX_SESSION_PAGES);
      const roots = result.sessions.filter(session => !session.parentID && !deletedSessions.current.has(session.id));
      sessionQuery.current.cursor = result.nextCursor;
      if (appendCursor) {
        setSessions(previous => [...new Map([...previous, ...roots].map(item => [item.id, item])).values()]);
      } else {
        setSessions(roots);
      }
      mergeSessions(roots);
      setHasMoreSessions(result.hasMore);
    } finally { if (revision === epoch.current && request === sessionListRevision.current) setSessionsLoading(false); }
  }, []);
  const loadMoreSessions = useCallback(async () => {
    const api = client.current;
    if (api?.apiVersion === "v2" && sessionQuery.current.cursor) {
      await refreshSessions(undefined, sessionQuery.current.cursor);
      return;
    }
    sessionQuery.current = { ...sessionQuery.current, limit: sessionQuery.current.limit + 50 };
    await refreshSessions();
  }, [refreshSessions]);
  const loadChildren = useCallback(async (id: string) => {
    const api = client.current, revision = epoch.current, generation = childGeneration.current; if (!api) return [];
    const list = (await api.listChildren(id)).filter(child => !deletedSessions.current.has(child.id));
    if (revision !== epoch.current || generation !== childGeneration.current || deletedSessions.current.has(id)) return [];
    mergeSessions(list); setChildIndex(previous => ({ ...previous, [id]: list })); return list;
  }, []);
  const pumpChildren = useCallback(() => {
    while (childActive.current < 4 && childQueue.current.length) {
      const id = childQueue.current.shift()!, api = client.current, revision = epoch.current, generation = childGeneration.current;
      if (!api) return;
      childActive.current++;
      void api.listChildren(id).then(list => {
        if (revision !== epoch.current || generation !== childGeneration.current || deletedSessions.current.has(id)) return;
        list = list.filter(child => !deletedSessions.current.has(child.id));
        mergeSessions(list);
        // Merge with any early session.created children instead of letting a single SSE event truncate the full list.
        setChildIndex(previous => {
          const existing = previous[id] ?? [];
          const merged = [...new Map([...list, ...existing].filter(child => !deletedSessions.current.has(child.id)).map(child => [child.id, child])).values()];
          return { ...previous, [id]: merged };
        });
      }).catch(() => {
        if (revision === epoch.current && generation === childGeneration.current) childRequested.current.delete(id);
      }).finally(() => {
        // Old generations still occupy a slot until their HTTP requests settle.
        childActive.current--; pumpChildren();
      });
    }
  }, []);
  // Sessions have no inline child count, so only rendered rows are checked, a few at a time, once per connection.
  const ensureChildren = useCallback((ids: string[]) => {
    for (const id of ids) if (!childRequested.current.has(id)) { childRequested.current.add(id); childQueue.current.push(id); }
    pumpChildren();
  }, [pumpChildren, childFreshness]);
  const invalidateChildren = useCallback(() => {
    childGeneration.current++; childQueue.current = []; childRequested.current.clear();
    setChildIndex({}); setChildFreshness(value => value + 1);
  }, []);
  const isSelectedOrAncestor = (id: string) => {
    for (let current = selected.current, depth = 0; current && depth < 50; current = knownRef.current[current]?.parentID ?? "", depth++) if (current === id) return true;
    return false;
  };
  const updateSession = useCallback((info: Data) => {
    if (typeof info?.id !== "string" || deletedSessions.current.has(info.id)) return;
    mergeSessions([info]);
    // Events carry the full Session, so replace rather than merge: a cleared `revert` must disappear.
    setSessions(previous => previous.map(session => session.id === info.id ? info : session));
    if (info.parentID) setChildIndex(previous => previous[info.parentID] ? { ...previous, [info.parentID]: previous[info.parentID]!.map(child => child.id === info.id ? info : child) } : previous);
  }, []);
  const patchSession = useCallback((id: string, mutate: (session: Data) => Data) => {
    if (!id || deletedSessions.current.has(id)) return;
    const existing = knownRef.current[id];
    if (!existing) return;
    updateSession(mutate(existing));
  }, [updateSession]);
  const removeSession = useCallback((id: string) => {
    deletedSessions.current.add(id);
    if (recentSessions.current.get(currentProfile.current) === id) recentSessions.current.delete(currentProfile.current);
    const clearSelection = isSelectedOrAncestor(id);
    setSessions(previous => previous.filter(session => session.id !== id));
    setKnownSessions(previous => { const next = { ...previous }; delete next[id]; return next; });
    setChildIndex(previous => { const next: Record<string, Data[]> = {}; for (const [parent, list] of Object.entries(previous)) if (parent !== id) next[parent] = list.filter(child => child.id !== id); return next; });
    setChildren(previous => previous.filter(child => child.id !== id));
    dispatch({ type: "forget", sessionID: id });
    if (clearSelection) {
      selectionRevision.current++; selected.current = ""; setSessionId(""); setTodos([]); setChildren([]); setDiff([]); setArtifacts([]);
      void chrome.storage.local.set({ [`recentSession:${currentProfile.current}`]: "" }).catch(() => {});
    }
  }, []);
  const remember = (messages: UiMessage[], api: AgentClient) => {
    for (const [operationID, sessionID] of Object.entries(operationBindings(messages))) {
      bindings.current.set(operationID, { client: api, sessionID, profileId: currentProfile.current, directory: api.directory });
    }
  };
  const jobRead = useRef(0);
  const refreshJobs = useCallback(async () => {
    const api = client.current, id = selected.current, current = captureScope();
    if (!id || !api?.listJobs) return;
    const request = ++jobRead.current;
    const jobs = await api.listJobs(id);
    if (current() && request === jobRead.current && id === selected.current) dispatch({ type: "jobs", sessionID: id, jobs });
  }, [captureScope]);

  // `light` is the poll of a running response: it reads the status and the last message, and fetches the
  // whole conversation only when one of them changed or, as a safeguard, on every FULL_POLL_EVERY-th poll.
  const resync = useCallback(async (refreshDetails = true, light = false) => {
    const api = client.current, revision = epoch.current, id = selected.current;
    if (!api) return;
    // A detailed refresh requested mid-sync (e.g. the run just finished) must not be dropped.
    if (syncing.current) { if (refreshDetails) rerunDetails.current = true; return; }
    flushDeltas();
    syncing.current = true; buffered.current = [];
    let replacedMessages = false;
    try {
      if (refreshDetails) void refreshSessions().catch(value => { if (revision === epoch.current) fail(value); });
      // One failed read is reported but does not stop the others or the message snapshot below:
      // a finished run must not stay "running" because a pending list could not be read.
      const { questions, permissions, statuses, error: readError } = await readPendingAndStatuses(api);
      if (revision !== epoch.current) return;
      if (readError !== undefined) fail(readError);
      dispatch({ type: "pending", questions, permissions });
      let statusChanged = false;
      // An unread status map says nothing; only a map the server returned may turn a running session idle.
      if (statuses) {
        // Both v1 (/session/status) and v2 (/api/session/active) omit idle sessions from the map.
        // Preserve active v2 retry metadata when /api/session/active only reports generic "busy".
        const authoritative: Data = { ...statuses };
        const now = Date.now();
        for (const [session, status] of Object.entries(latestState.current.statuses)) {
          if (!(session in statuses) && (status.type === "busy" || status.type === "retry")) authoritative[session] = { type: "idle" };
          else if (authoritative[session]?.type === "busy" && status.type === "retry" && typeof status.next === "number" && status.next > now) {
            authoritative[session] = status;
          }
        }
        statusChanged = !!id && authoritative[id]?.type !== latestState.current.statuses[id]?.type;
        dispatch({ type: "statuses", statuses: authoritative });
      }
      if (id) {
        let snapshot: UiMessage[] | undefined;
        if (light && !statusChanged && ++lightPolls.current % FULL_POLL_EVERY !== 0) {
          const latest = await api.listMessages(id, { limit: 1 });
          if (revision !== epoch.current || id !== selected.current) return;
          const held = latestState.current.messages[id] ?? [], last = latest[0];
          // More than one message means the server ignored the limit: that answer is the whole conversation.
          if (latest.length > 1) snapshot = latest;
          else if (last ? sameMessage(held.find(message => message.info.id === last.info?.id), last, { ignoreParentID: api.apiVersion === "v2" }) : !held.length) return;
        }
        // Optional metadata must not hold the message snapshot or the SSE buffer open.
        const metadata = refreshDetails ? ++metadataRevision.current : metadataRevision.current;
        if (refreshDetails) void api.getSession(id).then(info => {
          if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current && info?.id === id) mergeSessions([info]);
        }).catch(value => {
          if (revision !== epoch.current || id !== selected.current || metadata !== metadataRevision.current) return;
          if (value instanceof SessionNotFound) removeSession(id);
          else fail(value);
        });
        if (refreshDetails) {
          void api.getTodos(id).then(value => {
            if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) setTodos(value);
          }).catch(value => { if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) fail(value); });
          void api.listChildren(id).then(value => {
            if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) setChildren(value.filter(child => !deletedSessions.current.has(child.id)));
          }).catch(value => { if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) fail(value); });
          void api.getDiff(id).then(value => {
            if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) setDiff(value);
          }).catch(value => { if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) fail(value); });
          if (api.apiVersion === "v2") {
            const caps = capabilitiesRef.current;
            if (caps.inbox && api.listInbox) {
              void api.listInbox(id).then(items => {
                if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) dispatch({ type: "inbox", sessionID: id, items });
              }).catch(() => {});
            }
            if (caps.jobs) void refreshJobs().catch(() => {});
            if (api.capabilities.artifacts && api.listArtifacts) {
              void api.listArtifacts(id).then(list => {
                if (revision === epoch.current && id === selected.current && metadata === metadataRevision.current) setArtifacts(list);
              }).catch(() => {});
            }
          }
        }
        // A paging server (v2) answers with its newest page and the cursor of the page before it.
        let messages: UiMessage[], older: string | null | undefined;
        if (snapshot) messages = snapshot;
        else if (api.listMessagesPage) ({ messages, older } = await api.listMessagesPage(id));
        else messages = await api.listMessages(id);
        if (revision !== epoch.current || id !== selected.current) return;
        dispatch({ type: "messages", sessionID: id, messages, ...(older !== undefined ? { older } : {}) }); remember(messages, api);
        replacedMessages = true;
      }
    } catch (value) {
      if (revision === epoch.current && id === selected.current) {
        if (value instanceof SessionNotFound) removeSession(id);
        else fail(value);
      }
    } finally {
      if (revision === epoch.current) {
        const events = buffered.current; buffered.current = []; syncing.current = false;
        if (!replacedMessages) {
          // Messages were not overwritten (e.g. light-poll early return): replay every buffered event including deltas.
          for (const event of events) {
            if (DELTA_EVENT_TYPES.has(event.type)) queueDelta(event);
            else { flushDeltas(); dispatch({ type: "event", event }); }
          }
        } else {
          // Snapshot timing cannot establish whether a delta for the replaced session is already included.
          // Preserve deltas for other (concurrent/child) sessions; reconcile replaced session deltas via refresh.
          for (const event of events) {
            if (!DELTA_EVENT_TYPES.has(event.type)) {
              dispatch({ type: "event", event });
            } else {
              const eventSid = event.properties?.sessionID ?? event.properties?.part?.sessionID ?? event.properties?.info?.sessionID;
              if (eventSid && eventSid !== id) queueDelta(event);
            }
          }
        }
        const rerun = rerunDetails.current; rerunDetails.current = false;
        const scheduleResync = (details: boolean, delayMs: number) => {
          pendingRefreshDetails.current = pendingRefreshDetails.current || details;
          clearTimeout(refreshTimer.current);
          refreshTimer.current = setTimeout(() => {
            const wantDetails = pendingRefreshDetails.current;
            pendingRefreshDetails.current = false;
            void resync(wantDetails, false);
          }, delayMs);
        };
        if (rerun) {
          scheduleResync(true, 50);
        } else if (replacedMessages && events.some(event => {
          if (!DELTA_EVENT_TYPES.has(event.type)) return false;
          const eventSid = event.properties?.sessionID ?? event.properties?.part?.sessionID ?? event.properties?.info?.sessionID;
          return !eventSid || eventSid === id;
        })) {
          scheduleResync(false, 600);
        }
      }
    }
  }, [refreshSessions, refreshJobs, queueDelta, flushDeltas, removeSession]);
  const watchResponse = useCallback(() => {
    responseWatch.current = { epoch: epoch.current, sessionID: selected.current, until: Date.now() + 15_000 };
    setWatchRevision(value => value + 1);
  }, []);
  useEffect(() => {
    const revision = epoch.current, id = sessionId;
    const needsRefresh = () => {
      const status = latestState.current.statuses[id]?.type, watch = responseWatch.current;
      return !!id && (status === "busy" || status === "retry" || watch.epoch === revision && watch.sessionID === id && watch.until > Date.now());
    };
    if (!client.current || !needsRefresh()) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!active || revision !== epoch.current || id !== selected.current) return;
      // Poll when the stream has gone quiet; even if v2 durable log reports synced, fall back
      // after 8s of silence while busy/retry so half-open streams never hide completion.
      const silentMs = Date.now() - (lastMessageEvent.current.get(id) ?? 0);
      if (document.visibilityState !== "hidden" && ((!durableSyncedRef.current && silentMs > 1_500) || silentMs > 8_000)) {
        await resync(false, true);
      }
      if (active && needsRefresh()) timer = setTimeout(() => void tick(), 2_000);
    };
    timer = setTimeout(() => void tick(), 2_000);
    return () => { active = false; clearTimeout(timer); };
  }, [sessionId, runtime, state.statuses[sessionId]?.type, watchRevision, resync]);
  // When the selected run ends, fetch once with details: the final message, todos and the file diff
  // are only guaranteed after completion, and the busy poll does not fetch them.
  const selectedStatus = state.statuses[sessionId]?.type;
  useEffect(() => {
    const previous = previousStatus.current; previousStatus.current = { id: sessionId, type: selectedStatus };
    if (previous.id === sessionId && (previous.type === "busy" || previous.type === "retry") && selectedStatus === "idle" && client.current) {
      clearTimeout(refreshTimer.current); refreshTimer.current = setTimeout(() => void resync(), 50);
    }
  }, [sessionId, selectedStatus, resync]);
  useEffect(() => {
    const restore = () => {
      if (document.visibilityState === "hidden" || !client.current) return;
      if (selected.current) void resync(false);
    };
    document.addEventListener("visibilitychange", restore); window.addEventListener("focus", restore);
    return () => { document.removeEventListener("visibilitychange", restore); window.removeEventListener("focus", restore); };
  }, [resync, readVcs]);
  const connect = useCallback(async (id: string, workdir?: string, restoreId?: string, automatic = false) => {
    let restored = restoreId ?? (id !== currentProfile.current ? recentSessions.current.get(id) : undefined) ?? "";
    if (currentProfile.current && selected.current) recentSessions.current.set(currentProfile.current, selected.current);
    const revision = ++epoch.current; stream.current?.abort(); clearTimeout(refreshTimer.current); clearTimeout(listTimer.current); clearTimeout(vcsTimer.current); clearDeltas(); syncing.current = false; buffered.current = [];
    opening.current = { active: true, workdir };
    bindings.current.clear();
    clearTimeout(offlineTimer.current); offlineTimer.current = undefined; streamOnline.current = false; if (!automatic) autoRecovered.current = false;
    setLoading(true); setConnected(false); setError(""); setProfileId(id); currentProfile.current = id;
    sessionQuery.current = { search: "", limit: 50, cursor: null, pages: 1 }; sessionListRevision.current++; setKnownSessions({}); setHasMoreSessions(false); setSessionsLoading(false);
    invalidateChildren(); deletedSessions.current.clear(); lastMessageEvent.current.clear();
    lastSeqBySession.current.clear(); seenEventIds.current.clear(); durableSyncedRef.current = false; setDurableSynced(false);
    selected.current = restored; setSessionId(restored); dispatch({ type: "reset" }); setSessions([]); setTodos([]); setChildren([]); setDiff([]); setCatalog({ all: [], connected: [], default: {} }); setAgents([]); setCommands([]); setSkills([]); setMcp({}); setMcpToolsChanged({}); setVcs(null); setUsageLimits(null); setSavedPermissions([]); setArtifacts([]); setRuntime(undefined); setCapabilities({}); setCompatibility(null); client.current = undefined;
    try {
      const info = await bridgeRequest("runtime.ensure", { profileId: id });
      if (revision !== epoch.current) return;
      const stdio = info.harness === "pi" || info.harness === "omp";
      if (info.state !== "ready" || (!stdio && !info.baseUrl)) throw new Error(info.error ?? "실행 환경을 준비하지 못했습니다.");
      if (!stdio && (info.apiVersion === "v1" || (typeof info.version === "string" && info.version.startsWith("1.")))) {
        throw new Error("OpenCode v1은 지원이 종료되었습니다. OpenCode v2.2 이상으로 업데이트하세요.");
      }
      const versionTag: ApiVersion | undefined = stdio ? undefined : "v2";
      let actualDirectory = stdio ? info.directory : workdir || info.directory;
      const makeClient = () => createAgentClient({
        baseUrl: info.baseUrl ?? "",
        harness: info.harness, profileId: id, instance: info.instance, rpc: bridgeRequest,
        username: info.username,
        password: info.password,
        directory: actualDirectory,
        apiVersion: versionTag,
        capabilities: info.capabilities,
      });
      let api = makeClient();
      if (restored && !workdir) {
        const session = await api.getSession(restored).catch(value => {
          if (!sessionGone(value)) throw value;
          return undefined;
        });
        if (revision !== epoch.current) return;
        if (!session) { restored = ""; selected.current = ""; setSessionId(""); recentSessions.current.delete(id); }
        if (session?.id === restored && session.directory) { actualDirectory = session.directory; api = makeClient(); mergeSessions([session]); }
      }
      client.current = api;
      setApiVersion(api.apiVersion);
      setCapabilities(api.capabilities);
      capabilitiesRef.current = api.capabilities;
      setDirectory(actualDirectory);
      setRuntime({ profileId: id, instance: info.instance, harness: info.harness ?? "opencode", state: info.state, baseUrl: info.baseUrl, version: info.version, apiVersion: api.apiVersion, owned: info.owned, attachCommand: info.attachCommand, compatibility: info.compatibility });
      setCompatibility(resolveCompatibility(info.harness, info, api.capabilities));
      void api.detectCapabilities().then(caps => {
        if (revision !== epoch.current) return;
        setCapabilities(caps);
        if (!info.compatibility) setCompatibility(resolveCompatibility(info.harness, info, caps));
        if (api.apiVersion === "v2") {
          if (caps.vcs) void readVcs(true);
          if (caps.usageLimits && api.getUsageLimits) void api.getUsageLimits().then(next => { if (revision === epoch.current) setUsageLimits(next); }).catch(() => {});
          if (caps.savedPermissions && api.listSavedPermissions) void api.listSavedPermissions().then(next => { if (revision === epoch.current) setSavedPermissions(next); }).catch(() => {});
          const sid = selected.current;
          if (sid && caps.inbox && api.listInbox) void api.listInbox(sid).then(items => { if (revision === epoch.current && sid === selected.current) dispatch({ type: "inbox", sessionID: sid, items }); }).catch(() => {});
          if (sid && caps.jobs) void refreshJobs().catch(() => {});
          if (sid && api.capabilities.artifacts && api.listArtifacts) void api.listArtifacts(sid).then(list => { if (revision === epoch.current && sid === selected.current) setArtifacts(list); }).catch(() => {});
        }
      }).catch(() => {});
      // Keys the Bridge did not report (e.g., synthetic fixtures) come from the server's spec later; the reads above never wait.
      if (api.detectPanelCapabilities) void api.detectPanelCapabilities().then(() => { if (revision === epoch.current) { setCapabilities(api.capabilities); if (!info.compatibility) setCompatibility(resolveCompatibility(info.harness, info, api.capabilities)); } }).catch(() => {});
      const controller = new AbortController(); stream.current = controller;
      const recover = (reason: unknown) => {
        if (revision !== epoch.current || controller.signal.aborted) return;
        clearTimeout(offlineTimer.current); offlineTimer.current = undefined;
        if (autoRecovered.current) { controller.abort(); streamOnline.current = false; setConnected(false); fail(reason); return; }
        autoRecovered.current = true;
        void reconnect.current(id, api.directory, selected.current || undefined, true);
      };
      const sameDirectory = (a: unknown, b: unknown): boolean => {
        if (typeof a !== "string" || typeof b !== "string" || !a || !b) return true;
        const norm = (p: string) => {
          const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
          return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
        };
        return norm(a) === norm(b);
      };
      const scheduleResync = (details: boolean, delayMs: number) => {
        pendingRefreshDetails.current = pendingRefreshDetails.current || details;
        clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(() => {
          const wantDetails = pendingRefreshDetails.current;
          pendingRefreshDetails.current = false;
          void resync(wantDetails, false);
        }, delayMs);
      };
      const DIRECTORY_SCOPED = new Set([
        "vcs.branch.updated", "session.created", "provider.updated", "model.updated",
        "agent.updated", "command.updated", "skill.updated", "mcp.status.changed", "mcp.tools.changed",
      ]);
      const handleStreamEvent = (event: Data) => {
        if (revision !== epoch.current) return;
        if (event.type === "agent.refresh") {
          const { sessions, questions, permissions } = event.properties;
          dispatch({ type: "pending", questions, permissions });
          dispatch({ type: "statuses", statuses: sessions });
          const current = sessions[selected.current];
          if (current) scheduleResync(current.type === "idle", 20);
          return;
        }
        const eventDir = event.location?.directory ?? event.properties?.location?.directory;
        const isGlobalError = event.type === "session.error" && !event.properties?.sessionID;
        if (eventDir && (DIRECTORY_SCOPED.has(event.type) || isGlobalError) && !sameDirectory(eventDir, api.directory)) return;
        if (event.id) {
          if (seenEventIds.current.has(event.id)) return;
          seenEventIds.current.add(event.id);
          if (seenEventIds.current.size > 4096) seenEventIds.current.delete(seenEventIds.current.values().next().value!);
        }
        if (event.durable?.aggregateID && typeof event.durable.seq === "number") {
          const prev = lastSeqBySession.current.get(event.durable.aggregateID) ?? 0;
          if (event.durable.seq > prev) lastSeqBySession.current.set(event.durable.aggregateID, event.durable.seq);
        }
        if (syncing.current) buffered.current.push(event);
        else if (DELTA_EVENT_TYPES.has(event.type)) queueDelta(event);
        else { flushDeltas(); dispatch({ type: "event", event }); }
        const properties = event.properties as Data, part = properties.part;
        if (part?.type === "tool") remember([{ info: { sessionID: part.sessionID }, parts: [part] }], api);
        if (event.type === "session.tool.success" && typeof properties.sessionID === "string") {
          // Extract attach binding directly from the event payload without waiting for React state commit.
          const outcome = toolOutcome(extractToolText(properties.content));
          if (outcome?.ok === true && outcome.tool === "browser_tabs" && typeof outcome.operationId === "string") {
            bindings.current.set(outcome.operationId, { client: api, sessionID: properties.sessionID, profileId: currentProfile.current, directory: api.directory });
          } else {
            remember(latestState.current.messages[properties.sessionID] ?? [], api);
          }
        }
        if (
          event.type.startsWith("message.") ||
          event.type.startsWith("session.text.") ||
          event.type.startsWith("session.reasoning.") ||
          event.type.startsWith("session.tool.") ||
          event.type.startsWith("session.step.") ||
          event.type.startsWith("session.shell.") ||
          event.type === "session.message.content.updated"
        ) {
          const sid = properties.sessionID ?? properties.info?.sessionID ?? part?.sessionID;
          if (sid) lastMessageEvent.current.set(sid, Date.now());
        }
        const terminalSid =
          event.type === "session.idle" ||
          event.type === "session.execution.succeeded" ||
          event.type === "session.execution.failed" ||
          event.type === "session.execution.interrupted" ||
          (event.type === "session.status" && properties.status?.type === "idle")
            ? properties.sessionID
            : undefined;
        if (typeof terminalSid === "string" && terminalSid === selected.current) {
          scheduleResync(true, 60);
        }
        const info = properties.info;
        if (event.type === "session.updated") {
          updateSession(info);
          if (info && !info.parentID) { clearTimeout(listTimer.current); listTimer.current = setTimeout(() => void refreshSessions().catch(() => {}), 1_000); }
        }
        if (event.type === "session.diff" && properties.sessionID === selected.current && Array.isArray(properties.diff)) setDiff(properties.diff);
        if (event.type === "session.created") {
          const created = info?.id ? info : typeof properties.sessionID === "string"
            ? { id: properties.sessionID, parentID: properties.parentID, title: properties.title ?? "", directory: properties.location?.directory ?? api.directory, agent: properties.agent, model: properties.model, time: { created: event.created ?? Date.now(), updated: event.created ?? Date.now() } }
            : null;
          if (created?.id) {
            mergeSessions([created]);
            if (created.parentID) {
              setChildIndex(previous => ({ ...previous, [created.parentID]: [...(previous[created.parentID] ?? []).filter(child => child.id !== created.id), created] }));
              if (created.parentID === selected.current) setChildren(previous => [...previous.filter(child => child.id !== created.id), created]);
            } else { clearTimeout(listTimer.current); listTimer.current = setTimeout(() => void refreshSessions().catch(() => {}), 120); }
          }
        }
        if (event.type === "session.deleted") {
          const deletedId = info?.id ?? properties.sessionID;
          if (typeof deletedId === "string" && deletedId) removeSession(deletedId);
        }
        if (event.type === "session.renamed" && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => ({ ...session, title: properties.title }));
        }
        if (event.type === "session.agent.selected" && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => ({ ...session, agent: properties.agent }));
          api.syncSessionSelection?.(properties.sessionID, { agent: typeof properties.agent === "string" ? properties.agent : undefined });
        }
        if (event.type === "session.model.selected" && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => ({ ...session, model: properties.model }));
          const m = properties.model;
          api.syncSessionSelection?.(properties.sessionID, {
            model: m?.providerID && (m?.id ?? m?.modelID) ? { providerID: m.providerID, modelID: m.id ?? m.modelID, variant: m.variant } : undefined,
          });
        }
        if (event.type === "session.usage.updated" && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => ({ ...session, cost: properties.cost, tokens: properties.tokens }));
        }
        if (event.type === "session.revert.staged" && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => ({ ...session, revert: properties.revert }));
        }
        if ((event.type === "session.revert.cleared" || event.type === "session.revert.committed") && typeof properties.sessionID === "string") {
          patchSession(properties.sessionID, session => { const copy = { ...session }; delete copy.revert; return copy; });
          if (event.type === "session.revert.committed" && properties.sessionID === selected.current) void resync(true);
        }
        if (event.type === "session.inbox.delivered" && properties.sessionID === selected.current) {
          scheduleResync(false, 150);
        }
        if (event.type === "todo.updated" && properties.sessionID === selected.current && Array.isArray(properties.todos)) setTodos(properties.todos);
        // v2 announces status changes; v1 announces only a changed tool list, which also follows a (re)connect.
        if (event.type === "mcp.status.changed" || event.type === "mcp.tools.changed") void api.getMcpStatus().then(next => { if (revision === epoch.current) setMcp(next); }).catch(() => {});
        if (event.type === "mcp.tools.changed" && typeof properties.server === "string" && properties.server) {
          const server = properties.server, at = Date.now();
          setMcpToolsChanged(previous => ({ ...previous, [server]: at }));
        }
        if (event.type === "provider.updated" || event.type === "model.updated") void api.getProviderCatalog().then(next => { if (revision === epoch.current) setCatalog(next); }).catch(() => {});
        if (event.type === "agent.updated") void api.getAgents().then(next => { if (revision === epoch.current) setAgents(next); }).catch(() => {});
        if (event.type === "command.updated") void api.getCommands().then(next => { if (revision === epoch.current) setCommands(next); }).catch(() => {});
        if (event.type === "skill.updated") void api.getSkills().then(next => { if (revision === epoch.current) setSkills(next); }).catch(() => {});
        if (event.type === "vcs.branch.updated") {
          const nextBranch =
            typeof properties.branch === "string"
              ? properties.branch
              : typeof properties.branch?.current === "string"
                ? properties.branch.current
                : undefined;
          setVcs(previous => (nextBranch ? { ...(previous ?? {}), branch: nextBranch } : previous));
          void readVcs();
        }
        if (event.type === "session.permissions" && api.listSavedPermissions && capabilitiesRef.current.savedPermissions) {
          void api.listSavedPermissions().then(next => { if (revision === epoch.current) setSavedPermissions(next); }).catch(() => {});
        }
        if (event.type === "session.execution.succeeded" && api.getUsageLimits && capabilitiesRef.current.usageLimits) {
          void api.getUsageLimits().then(next => { if (revision === epoch.current) setUsageLimits(next); }).catch(() => {});
        }
        if (event.type === "artifact.updated" && api.listArtifacts && api.capabilities.artifacts) {
          const sid = selected.current;
          if (sid) void api.listArtifacts(sid).then(list => { if (revision === epoch.current && sid === selected.current) setArtifacts(list); }).catch(() => {});
        }
      };
      streamEventHandler.current = handleStreamEvent;
      let syncedOnOnline = false;
      void api.events(handleStreamEvent, online => {
        if (revision !== epoch.current || controller.signal.aborted) return;
        setConnected(online); streamOnline.current = online;
        if (online) {
          clearTimeout(offlineTimer.current); offlineTimer.current = undefined; autoRecovered.current = false;
          syncedOnOnline = true; invalidateChildren(); void resync();
        }
        else offlineTimer.current ??= setTimeout(() => recover(new Error(STREAM_LOST)), OFFLINE_RECOVERY_MS);
      }, controller.signal).catch(value => recover(value));
      const results = await Promise.allSettled([api.getProviderCatalog(), api.getAgents(), api.getCommands(), api.getSkills(), api.getMcpStatus()]);
      if (revision !== epoch.current) return;
      const [catalogRes, agentsRes, commandsRes, skillsRes, mcpRes] = results;
      if (catalogRes?.status === "fulfilled") setCatalog(catalogRes.value as Parameters<typeof setCatalog>[0]); else if (catalogRes) fail(catalogRes.reason);
      if (agentsRes?.status === "fulfilled") setAgents(agentsRes.value as Data[]); else if (agentsRes) fail(agentsRes.reason);
      if (commandsRes?.status === "fulfilled") setCommands(commandsRes.value as Data[]); else if (commandsRes) fail(commandsRes.reason);
      if (skillsRes?.status === "fulfilled") setSkills(skillsRes.value as Data[]); else if (skillsRes) fail(skillsRes.reason);
      if (mcpRes?.status === "fulfilled") setMcp(mcpRes.value as Data); else if (mcpRes) fail(mcpRes.reason);
      if (!automatic) await chrome.storage.local.set({ lastProfileId: id, [`recentSession:${id}`]: selected.current });
      if (revision !== epoch.current) return;
      if (!syncedOnOnline) await resync();
    } catch (value) { if (revision === epoch.current) fail(value); }
    finally { if (revision === epoch.current) { opening.current.active = false; setLoading(false); } }
  }, [resync, refreshSessions, refreshJobs, updateSession, patchSession, removeSession, invalidateChildren, clearDeltas, readVcs]);
  reconnect.current = connect;
  const selectSession = useCallback(async (session: Data) => {
    const rev = ++selectionRevision.current, ep = epoch.current;
    if (session.directory && session.directory !== client.current?.directory) { await connect(currentProfile.current, session.directory, session.id); return; }
    mergeSessions([session]); selected.current = session.id; setSessionId(session.id); setTodos([]); setChildren([]); setDiff([]); setArtifacts([]); setError("");
    if (rev !== selectionRevision.current || ep !== epoch.current) return;
    await chrome.storage.local.set({ [`recentSession:${currentProfile.current}`]: session.id });
    if (rev !== selectionRevision.current || ep !== epoch.current) return;
    // Any in-flight resync finishes without committing a different session; then retry.
    while (syncing.current) {
      await new Promise(resolve => setTimeout(resolve, 20));
      if (rev !== selectionRevision.current || ep !== epoch.current) return;
    }
    if (rev !== selectionRevision.current || ep !== epoch.current) return;
    await resync();
  }, [connect, resync, readVcs]);
  useEffect(() => {
    let active = true, loadRevision = 0;
    const load = async (changedId?: string, metadataOnly = false) => {
      const rev = ++loadRevision;
      try {
        const result = await bridgeRequest("profile.list"); if (!active || rev !== loadRevision) return;
        const list = result.profiles ?? []; setProfiles(list); setProfilesLoaded(true);
        if (metadataOnly) return;
        // A worker reconnect can interrupt the stdio event stream while this
        // panel still has a selected session. Another panel owns its own choice.
        const panelId = currentProfile.current;
        if (panelId && list.some((profile: Data) => profile.id === panelId)) {
          if (changedId === panelId && client.current) await connect(panelId);
          else if (!client.current && !opening.current.active)
            await connect(panelId, opening.current.workdir, selected.current || undefined, true);
          return;
        }
        if (panelId) {
          epoch.current++; stream.current?.abort(); clearDeltas(); clearTimeout(refreshTimer.current); clearTimeout(listTimer.current); client.current = undefined; selected.current = ""; currentProfile.current = "";
          opening.current = { active: false }; setLoading(false);
          setConnected(false); setRuntime(undefined); setCompatibility(null); setProfileId(""); setSessionId(""); setSessions([]); setCatalog({ all: [], connected: [], default: {} }); dispatch({ type: "reset" });
        }
        const saved = await chrome.storage.local.get("lastProfileId");
        if (!active || rev !== loadRevision || currentProfile.current) return;
        const id = list.some((p: Data) => p.id === saved.lastProfileId) ? saved.lastProfileId : result.defaultProfileId;
        if (!id) return;
        const recent = await chrome.storage.local.get(`recentSession:${id}`);
        if (active && rev === loadRevision && !currentProfile.current)
          await connect(id, undefined, typeof recent[`recentSession:${id}`] === "string" ? recent[`recentSession:${id}`] as string : undefined);
      } catch (value) { if (active && rev === loadRevision) fail(value); }
    };
    void load();
    const listener = (message: Data) => {
      if (message.kind === "conn-status" && message.status?.state === "connected") { if (bridgeUnavailable(shownError.current.message, shownError.current.code)) setError(""); void load(); }
      if (message.kind === "profiles-changed" && message.runtime) {
        if (message.profileId !== currentProfile.current || !client.current) return;
        if (message.runtime === "stopped") {
          stream.current?.abort(); clearTimeout(offlineTimer.current); offlineTimer.current = undefined; streamOnline.current = false;
          setConnected(false); setError(SERVER_STOPPED);
        } else if (!streamOnline.current) void connect(currentProfile.current, client.current.directory, selected.current || undefined);
        return;
      }
      if (message.kind === "profiles-changed") void load(message.profileId, message.metadataOnly === true);
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => { active = false; epoch.current++; stream.current?.abort(); clearDeltas(); clearTimeout(refreshTimer.current); clearTimeout(listTimer.current); clearTimeout(offlineTimer.current); clearTimeout(vcsTimer.current); chrome.runtime.onMessage.removeListener(listener); };
  }, [connect, clearDeltas]);
  // The Bridge's own record of who made an operation fills in what the messages did not show. Only
  // sessions this runtime has are taken: another profile's session is not this client's to stop.
  const notePublished = useCallback((operations: Array<{ id: string; sessionId?: unknown }> | undefined) => {
    const api = client.current; if (!api) return;
    const knows = (id: string) => id === selected.current || id in knownRef.current || id in latestState.current.messages || id in latestState.current.statuses;
    for (const [operationID, sessionID] of Object.entries(publishedBindings(operations, knows))) {
      if (!bindings.current.has(operationID)) bindings.current.set(operationID, { client: api, sessionID, profileId: currentProfile.current, directory: api.directory });
    }
  }, []);
  // Which panel session owns a browser operation: its session ID, "other" for a different runtime, or undefined if unproven.
  const operationOwner = useCallback((operationId: string): string | undefined => {
    const binding = bindings.current.get(operationId); if (!binding) return undefined;
    return binding.client === client.current ? binding.sessionID : "other";
  }, []);
  const abortKnown = useCallback(async (operationId: string) => {
    const binding = bindings.current.get(operationId); if (!binding) return false;
    await binding.client.abortSession(binding.sessionID); return true;
  }, []);
  // Subscribe to v2 durable session log for zero-loss reconnect replay when supported.
  useEffect(() => {
    const api = client.current;
    const revision = epoch.current;
    if (!api || api.apiVersion !== "v2" || !capabilities.durableLog || !api.followSessionLog || !connected || !sessionId) {
      durableSyncedRef.current = false;
      setDurableSynced(false);
      return;
    }
    const controller = new AbortController();
    const afterSeq = lastSeqBySession.current.get(sessionId) ?? 0;
    // On first open of a session (afterSeq === 0), skip replaying historical events before `log.synced`
    // because authoritative hydration already happens via listMessages()/resync().
    let initialHydrating = afterSeq === 0;
    // Until `log.synced`, a follow from a later sequence replays what this panel may already hold: the
    // snapshot that a reconnect fetched can include the text those deltas carry, and appending them again
    // would show it twice. Replayed deltas are dropped; once synced, one message refresh takes their text.
    let replaying = true;
    durableSyncedRef.current = false;
    setDurableSynced(false);
    const markDisconnected = () => {
      replaying = true;
      if (revision === epoch.current) {
        durableSyncedRef.current = false;
        setDurableSynced(false);
      }
    };
    void api.followSessionLog(
      sessionId,
      afterSeq,
      event => {
        if (revision !== epoch.current || controller.signal.aborted) return;
        if (event.durable?.aggregateID && typeof event.durable.seq === "number") {
          const prev = lastSeqBySession.current.get(event.durable.aggregateID) ?? 0;
          if (event.durable.seq > prev) lastSeqBySession.current.set(event.durable.aggregateID, event.durable.seq);
        }
        if (initialHydrating) return;
        if (replaying && DELTA_EVENT_TYPES.has(event.type)) return;
        streamEventHandler.current(event);
      },
      seq => {
        if (revision !== epoch.current || controller.signal.aborted) return;
        const prev = lastSeqBySession.current.get(sessionId) ?? 0;
        if (seq > prev) lastSeqBySession.current.set(sessionId, seq);
        const wasInitial = initialHydrating, wasReplaying = replaying;
        initialHydrating = false;
        replaying = false;
        durableSyncedRef.current = true;
        setDurableSynced(true);
        if ((wasInitial || wasReplaying) && selected.current === sessionId) {
          pendingRefreshDetails.current = pendingRefreshDetails.current || false;
          clearTimeout(refreshTimer.current);
          refreshTimer.current = setTimeout(() => {
            const wantDetails = pendingRefreshDetails.current;
            pendingRefreshDetails.current = false;
            void resync(wantDetails, false);
          }, 60);
        }
      },
      controller.signal,
      markDisconnected,
    ).catch(() => {}).finally(markDisconnected);
    return () => {
      controller.abort();
      durableSyncedRef.current = false;
      setDurableSynced(false);
    };
  }, [apiVersion, capabilities.durableLog, connected, sessionId, resync]);

  const refreshSavedPermissions = useCallback(async () => {
    const api = client.current, revision = epoch.current;
    if (!api?.listSavedPermissions) return;
    const next = await api.listSavedPermissions();
    if (revision === epoch.current) setSavedPermissions(next);
  }, []);
  // The server's command list fills asynchronously (v2 lists only its built-ins until `command.updated`), and the
  // panel may have missed that event; a name the cached list lacks is checked against a fresh list before refusing.
  const refreshCommands = useCallback(async (): Promise<Data[] | undefined> => {
    const api = client.current, revision = epoch.current;
    if (!api) return undefined;
    const next = await api.getCommands();
    if (revision !== epoch.current) return undefined;
    setCommands(next);
    return next;
  }, []);
  // v1 sends no event for a (re)connect and v2's events may lag, so the status is read again here either way;
  // a refused connect still refreshes the row (a dead server stays `failed`) before the error is shown.
  const reconnectMcp = useCallback(async (name: string) => {
    const api = client.current, revision = epoch.current;
    if (!api) throw new Error("먼저 실행 환경을 연결하세요.");
    try { await api.connectMcp(name); }
    finally {
      if (revision === epoch.current) {
        const next = await api.getMcpStatus().catch(() => undefined);
        if (next && revision === epoch.current) setMcp(next);
      }
    }
  }, []);
  const refreshUsageLimits = useCallback(async () => {
    const api = client.current, revision = epoch.current;
    if (!api?.getUsageLimits) return;
    const next = await api.getUsageLimits();
    if (revision === epoch.current) setUsageLimits(next);
  }, []);

  // Older messages of a paged (v2) session, one page per request, in front of what is held.
  const [olderLoad, setOlderLoad] = useState({ sessionID: "", loading: false, error: "" });
  const loadOlderMessages = useCallback(async () => {
    const api = client.current, revision = epoch.current, id = selected.current;
    const cursor = latestState.current.history[id]?.cursor;
    if (!api?.listMessagesPage || !id || !cursor) return;
    setOlderLoad({ sessionID: id, loading: true, error: "" });
    try {
      const page = await api.listMessagesPage(id, { cursor });
      if (revision !== epoch.current || id !== selected.current) return;
      dispatch({ type: "older-messages", sessionID: id, messages: page.messages, cursor: page.older, from: cursor });
      remember(page.messages, api);
      setOlderLoad({ sessionID: id, loading: false, error: "" });
    } catch (value) {
      if (revision !== epoch.current || id !== selected.current) return;
      setOlderLoad({ sessionID: id, loading: false, error: value instanceof Error ? value.message : String(value) });
    }
  }, []);
  const clearSessionError = useCallback(() => { dispatch({ type: "clear-error", sessionID: selected.current }); }, []);
  return { olderLoad: olderLoad.sessionID === sessionId ? olderLoad : { sessionID: sessionId, loading: false, error: "" }, loadOlderMessages, notePublished, state, dispatch, profiles, profilesLoaded, profileId, runtime, apiVersion, capabilities, compatibility, directory, sessions, sessionId, session: knownSessions[sessionId], knownSessions, sessionsLoading, hasMoreSessions, loadMoreSessions, loadChildren, childIndex, ensureChildren, updateSession, removeSession, connectionRevision: epoch.current, catalog, agents, commands, skills, todos, children, diff, mcp, mcpToolsChanged, reconnectMcp, vcs, usageLimits, savedPermissions, artifacts, durableSynced, refreshSavedPermissions, refreshUsageLimits, refreshCommands, connected, loading, error, errorCode, setError, clearSessionError, fail, client, captureScope, watchResponse, connect, selectSession, resync, refreshSessions, refreshJobs, abortKnown, operationOwner };
}
