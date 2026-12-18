import { extractToolFiles, extractToolText, normalizeForm, normalizePermission, parsePartialToolInput } from "../agents/opencode-v2/normalize.ts";

// View data stays keyed by server session/message/part IDs; it is never a second agent runtime.
export type Data = Record<string, any>;
export type UiMessage = { info: Data; parts: Data[] };
export type CompactionState = { status: "running" | "completed" | "failed"; reason?: string; text?: string; error?: string };
export type WorkbenchState = {
  messages: Record<string, UiMessage[]>;
  questions: Data[];
  permissions: Data[];
  statuses: Record<string, Data>;
  errors: Record<string, string>;
  compactions: Record<string, CompactionState>;
  inbox: Record<string, Data[]>;
  jobs: Record<string, Data[]>;
  /** Paged sessions only (v2): the cursor of the next older page, null at the start; `paged` once older pages are held. */
  history: Record<string, MessageHistory>;
};
export type MessageHistory = { cursor: string | null; paged: boolean; ended?: boolean };
/** Fills empty parentIDs on assistant messages across v2 pagination boundaries from the preceding user turn. */
function repairParentIds(messages: UiMessage[]): UiMessage[] {
  let lastUserId = "";
  let changed = false;
  const repaired = messages.map(message => {
    if (message.info?.role === "user" && typeof message.info.id === "string") {
      lastUserId = message.info.id;
      return message;
    }
    if (message.info?.role === "assistant" && !message.info.parentID && lastUserId) {
      changed = true;
      return { ...message, info: { ...message.info, parentID: lastUserId } };
    }
    return message;
  });
  return changed ? repaired : messages;
}

export const initialWorkbench: WorkbenchState = {
  history: {},
  messages: {},
  questions: [],
  permissions: [],
  statuses: {},
  errors: {},
  compactions: {},
  inbox: {},
  jobs: {},
};
const byId = <T extends Data>(items: T[]) => [...new Map(items.map(item => [item.id, item])).values()];

// A list can outlive a job event. A replay from the other stream can also arrive out of order.
// For one execution, never replace a terminal status with a running one.
function currentJob(held: Data | undefined, incoming: Data): Data {
  if (!held || held.sessionID !== incoming.sessionID) return incoming;
  const before = held.time?.started, after = incoming.time?.started;
  if (typeof before === "number" && typeof after === "number" && before !== after) return before > after ? held : incoming;
  if (["cancelled", "completed", "error"].includes(held.status) && incoming.status === "running") return held;
  return incoming;
}

function normalizeInboxItem(raw: Data, fallbackId?: string, fallbackSessionId?: string): Data | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw.item && typeof raw.item === "object" ? raw.item : raw;
  const id = typeof raw.id === "string" ? raw.id : typeof raw.inboxID === "string" ? raw.inboxID : fallbackId;
  if (!id) return null;
  const type = typeof item.type === "string" ? item.type : "user";
  const delivery = item.delivery === "queue" ? "queue" : "steer";
  const text =
    typeof item.payload?.text === "string"
      ? item.payload.text
      : typeof item.text === "string"
        ? item.text
        : type === "compaction"
          ? "컨텍스트 압축"
          : "";
  return {
    id,
    sessionID: typeof raw.sessionID === "string" ? raw.sessionID : fallbackSessionId ?? "",
    type,
    text,
    delivery,
    created: typeof raw.time?.created === "number" ? raw.time.created : typeof raw.created === "number" ? raw.created : Date.now(),
  };
}

export const DELTA_EVENT_TYPES = new Set([
  "message.part.delta",
  "session.text.delta",
  "session.reasoning.delta",
  "session.tool.input.delta",
  "session.compaction.delta",
]);

function deepEqual(a: unknown, b: unknown, skipKey?: string): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const oa = a as Record<string, unknown>, ob = b as Record<string, unknown>;
  const keysA = Object.keys(oa), keysB = Object.keys(ob);
  let countA = 0, countB = 0;
  for (const k of keysA) {
    if (k === skipKey || oa[k] === undefined) continue;
    countA++;
    if (!deepEqual(oa[k], ob[k])) return false;
  }
  for (const k of keysB) {
    if (k === skipKey || ob[k] === undefined) continue;
    countB++;
  }
  return countA === countB;
}

/** Whether a message fetched from the server is exactly what the view already holds. */
export function sameMessage(held: UiMessage | undefined, fetched: UiMessage, opts?: { ignoreParentID?: boolean }): boolean {
  if (!held) return false;
  const fetchedParts = byId(fetched.parts ?? []);
  // Fast-path structural checks avoid traversing deep payloads when messages obviously differ.
  if (held.info?.id !== fetched.info?.id) return false;
  if (held.info?.time?.completed !== fetched.info?.time?.completed) return false;
  if (held.info?.finish !== fetched.info?.finish) return false;
  if (Boolean(held.info?.error) !== Boolean(fetched.info?.error)) return false;
  if (held.parts.length !== fetchedParts.length) return false;
  for (let i = 0; i < held.parts.length; i++) {
    const a = held.parts[i]!, b = fetchedParts[i]!;
    if (a.id !== b.id || a.type !== b.type) return false;
    if (typeof a.text === "string" || typeof b.text === "string") {
      if (a.text !== b.text) return false;
    }
    if (a.state?.status !== b.state?.status) return false;
    if (typeof a.state?.output === "string" && typeof b.state?.output === "string" && a.state.output.length !== b.state.output.length) return false;
  }
  if (!deepEqual(held.info, fetched.info, opts?.ignoreParentID ? "parentID" : undefined)) return false;
  return deepEqual(held.parts, fetchedParts);
}

function upsertAssistant(state: WorkbenchState, sessionID: string, messageID: string, mutate: (message: UiMessage) => void): WorkbenchState {
  const list = [...(state.messages[sessionID] ?? [])];
  let index = list.findIndex(m => m.info.id === messageID);
  if (index < 0) {
    const lastUser = [...list].reverse().find(m => m.info.role === "user");
    index = list.length;
    list.push({ info: { id: messageID, sessionID, role: "assistant", parentID: lastUser?.info.id ?? "", time: { created: Date.now() } }, parts: [] });
  }
  const message: UiMessage = { info: { ...list[index]!.info }, parts: [...list[index]!.parts] };
  mutate(message);
  list[index] = message;
  return { ...state, messages: { ...state.messages, [sessionID]: list } };
}

function shellEndedText(status: unknown, exit: unknown): string {
  return `셸 명령이 종료되었습니다 (상태: ${status ?? "error"}${exit !== undefined ? `, 코드 ${exit}` : ""})`;
}

function upsertPart(parts: Data[], id: string, create: () => Data, update: (part: Data) => Data): Data[] {
  const index = parts.findIndex(part => part.id === id);
  const current = index >= 0 ? { ...parts[index]! } : create();
  const next = update(current);
  if (index >= 0) parts[index] = next;
  else parts.push(next);
  return parts;
}

export function workbenchReducer(state: WorkbenchState, action: Data): WorkbenchState {
  if (action.type === "events") {
    let next = state;
    for (const event of action.events as Data[]) next = workbenchReducer(next, { type: "event", event });
    return next;
  }
  if (action.type === "reset") return initialWorkbench;
  if (action.type === "messages") {
    // Snapshots are refetched while a response runs; keep unchanged messages identical so memoized cards skip rendering.
    const previous = new Map((state.messages[action.sessionID] ?? []).map(message => [message.info.id, message]));
    const next = action.messages.map((m: UiMessage) => {
      const message = { ...m, parts: byId(m.parts ?? []) }, old = previous.get(m.info?.id);
      return old && sameMessage(old, message) ? old : message;
    });
    // A paged session's snapshot is only its newest page. Older pages the user loaded stay in front of it
    // while the page still meets what is held; otherwise paging starts over from this snapshot.
    if (action.older === undefined) return { ...state, messages: { ...state.messages, [action.sessionID]: next } };
    const held = state.messages[action.sessionID] ?? [], history = state.history[action.sessionID];
    const meet = next.length ? held.findIndex(message => message.info.id === next[0]!.info.id) : -1;
    const fresh = new Set(next.map((message: UiMessage) => message.info.id));
    const keep = history?.paged && meet >= 0 ? held.slice(0, meet).filter(message => !fresh.has(message.info.id)) : [];
    const nextHistory: MessageHistory = history?.paged && meet >= 0 ? history : { cursor: action.older ?? null, paged: false };
    return { ...state, messages: { ...state.messages, [action.sessionID]: repairParentIds([...keep, ...next]) }, history: { ...state.history, [action.sessionID]: nextHistory } };
  }
  if (action.type === "older-messages") {
    // A page asked for from a cursor the newest snapshot has since replaced belongs to a history no longer shown.
    if (typeof action.from === "string" && state.history[action.sessionID]?.cursor !== action.from) return state;
    const held = state.messages[action.sessionID] ?? [], have = new Set(held.map(message => message.info.id));
    const older = (action.messages as UiMessage[]).filter(message => !have.has(message.info.id)).map(message => ({ ...message, parts: byId(message.parts ?? []) }));
    const cursor = typeof action.cursor === "string" && action.cursor ? action.cursor : null;
    return {
      ...state,
      messages: { ...state.messages, [action.sessionID]: repairParentIds([...older, ...held]) },
      history: { ...state.history, [action.sessionID]: { cursor, paged: true, ...(cursor ? {} : { ended: true }) } },
    };
  }
  if (action.type === "forget") {
    const messages = { ...state.messages }, statuses = { ...state.statuses }, errors = { ...state.errors }, compactions = { ...state.compactions }, inbox = { ...state.inbox }, jobs = { ...state.jobs }, history = { ...state.history };
    delete history[action.sessionID];
    delete messages[action.sessionID];
    delete statuses[action.sessionID];
    delete errors[action.sessionID];
    delete compactions[action.sessionID];
    delete inbox[action.sessionID];
    delete jobs[action.sessionID];
    return {
      ...state,
      messages,
      statuses,
      errors,
      compactions,
      inbox,
      jobs,
      history,
      questions: state.questions.filter(q => q.sessionID !== action.sessionID),
      permissions: state.permissions.filter(p => p.sessionID !== action.sessionID),
    };
  }
  if (action.type === "inbox") {
    const items = (action.items as Data[])
      .map(item => normalizeInboxItem(item, undefined, action.sessionID))
      .filter((item): item is Data => item !== null && item.type !== "synthetic");
    return { ...state, inbox: { ...state.inbox, [action.sessionID]: byId(items) } };
  }
  if (action.type === "jobs") {
    const held = new Map((state.jobs[action.sessionID] ?? []).map(job => [job.id, job]));
    const jobs = (action.jobs as Data[]).filter(job => typeof job?.id === "string").map(job => currentJob(held.get(job.id), job));
    return { ...state, jobs: { ...state.jobs, [action.sessionID]: byId(jobs) } };
  }
  // A list that could not be read (undefined) leaves the requests already on screen alone.
  if (action.type === "pending") return { ...state, questions: action.questions ? byId(action.questions) : state.questions, permissions: action.permissions ? byId(action.permissions) : state.permissions };
  if (action.type === "statuses") {
    let compactions = state.compactions;
    for (const [sid, comp] of Object.entries(state.compactions)) {
      if (comp.status === "running" && action.statuses?.[sid]?.type === "idle") {
        if (compactions === state.compactions) compactions = { ...state.compactions };
        delete compactions[sid];
      }
    }
    return { ...state, statuses: action.statuses, compactions };
  }
  if (action.type === "clear-error") {
    const errors = { ...state.errors };
    if (action.sessionID) delete errors[action.sessionID];
    delete errors.global;
    return { ...state, errors };
  }
  if (action.type !== "event") return state;
  const event = action.event, p = event.properties ?? {};
  // Replayed events are dropped by event ID in the stream client, not here.
  const next = state;

  // --- Shared / v1 status, error, question, permission events ---
  if (event.type === "session.status" && typeof p.sessionID === "string" && p.status) {
    const errors = { ...state.errors }; if (p.status?.type === "busy") delete errors[p.sessionID];
    const compactions = p.status?.type === "idle" && state.compactions[p.sessionID]?.status === "running"
      ? (() => { const copy = { ...state.compactions }; delete copy[p.sessionID]; return copy; })()
      : state.compactions;
    return { ...next, errors, compactions, statuses: { ...state.statuses, [p.sessionID]: p.status } };
  }
  if (event.type === "session.idle" && typeof p.sessionID === "string") {
    const compactions = state.compactions[p.sessionID]?.status === "running"
      ? (() => { const copy = { ...state.compactions }; delete copy[p.sessionID]; return copy; })()
      : state.compactions;
    return { ...next, compactions, statuses: { ...state.statuses, [p.sessionID]: { type: "idle" } } };
  }
  if (event.type === "session.error") {
    const sid = p.sessionID ?? "global";
    const isRetryable = p.error?.data?.isRetryable === true || p.error?.isRetryable === true;
    const statuses = typeof p.sessionID === "string" && !isRetryable && ["busy", "retry"].includes(state.statuses[p.sessionID]?.type)
      ? { ...state.statuses, [p.sessionID]: { type: "idle" } }
      : state.statuses;
    return { ...next, statuses, errors: { ...state.errors, [sid]: String(p.error?.data?.message ?? p.error?.message ?? p.error?.name ?? "OpenCode 작업에 실패했습니다.").slice(0, 1000) } };
  }
  if (event.type === "question.asked" && typeof p.id === "string") return { ...next, questions: byId([...state.questions, p]) };
  if (event.type === "permission.asked") return { ...next, permissions: byId([...state.permissions, normalizePermission(p)]) };
  if (["question.replied", "question.rejected"].includes(event.type)) return { ...next, questions: state.questions.filter(q => q.id !== p.requestID) };
  if (event.type === "permission.replied") return { ...next, permissions: state.permissions.filter(q => q.id !== p.requestID) };

  // --- v2 form events ---
  if (event.type === "form.created" && p.form?.id) {
    // A global form (an MCP server's question) belongs to no conversation; the project it was asked in places it.
    const form = event.location && typeof event.location === "object" ? { ...p.form, location: event.location } : p.form;
    return { ...next, questions: byId([...state.questions, normalizeForm(form)]) };
  }
  if ((event.type === "form.replied" || event.type === "form.cancelled") && typeof p.id === "string") {
    return { ...next, questions: state.questions.filter(q => q.id !== p.id) };
  }

  // --- v2 session execution & retry lifecycle ---
  if (event.type === "session.execution.started" && typeof p.sessionID === "string") {
    const errors = { ...state.errors }; delete errors[p.sessionID];
    return { ...next, errors, statuses: { ...state.statuses, [p.sessionID]: { type: "busy" } } };
  }
  if ((event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted") && typeof p.sessionID === "string") {
    const compactions = state.compactions[p.sessionID]?.status === "running"
      ? (() => { const copy = { ...state.compactions }; delete copy[p.sessionID]; return copy; })()
      : state.compactions;
    return { ...next, compactions, statuses: { ...state.statuses, [p.sessionID]: { type: "idle" } } };
  }
  if (event.type === "session.execution.failed" && typeof p.sessionID === "string") {
    const msg = String(p.error?.message ?? p.error?.type ?? "OpenCode 작업에 실패했습니다.").slice(0, 1000);
    const compactions = state.compactions[p.sessionID]?.status === "running"
      ? (() => { const copy = { ...state.compactions }; delete copy[p.sessionID]; return copy; })()
      : state.compactions;
    return { ...next, compactions, statuses: { ...state.statuses, [p.sessionID]: { type: "idle" } }, errors: { ...state.errors, [p.sessionID]: msg } };
  }
  if (event.type === "session.retry.scheduled" && typeof p.sessionID === "string") {
    return {
      ...next,
      statuses: {
        ...state.statuses,
        [p.sessionID]: { type: "retry", attempt: p.attempt, next: p.at, message: p.error?.message ?? "" },
      },
    };
  }

  // --- v2 compaction lifecycle ---
  if (event.type === "session.compaction.started" && typeof p.sessionID === "string") {
    return { ...next, compactions: { ...state.compactions, [p.sessionID]: { status: "running", reason: p.reason, text: "" } } };
  }
  if (event.type === "session.compaction.delta" && typeof p.sessionID === "string") {
    const prev = state.compactions[p.sessionID] ?? { status: "running", text: "" };
    return { ...next, compactions: { ...state.compactions, [p.sessionID]: { ...prev, status: "running", text: (prev.text ?? "") + String(p.text ?? "") } } };
  }
  if (event.type === "session.compaction.ended" && typeof p.sessionID === "string") {
    return { ...next, compactions: { ...state.compactions, [p.sessionID]: { status: "completed", reason: p.reason, text: String(p.text ?? "") } } };
  }
  if (event.type === "session.compaction.failed" && typeof p.sessionID === "string") {
    return { ...next, compactions: { ...state.compactions, [p.sessionID]: { status: "failed", reason: p.reason, error: String(p.error?.message ?? "압축에 실패했습니다.") } } };
  }

  // --- v2 inbox lifecycle ---
  if (event.type === "session.inbox.enqueued" && typeof p.sessionID === "string") {
    const entry = normalizeInboxItem(p.item ?? p, typeof p.inboxID === "string" ? p.inboxID : undefined, p.sessionID);
    if (!entry || entry.type === "synthetic") return next;
    return { ...next, inbox: { ...state.inbox, [p.sessionID]: byId([...(state.inbox[p.sessionID] ?? []), entry]) } };
  }
  if (event.type === "session.inbox.delivery.changed" && typeof p.sessionID === "string") {
    const inboxId = typeof p.inboxID === "string" ? p.inboxID : typeof p.item?.id === "string" ? p.item.id : "";
    const delivery = p.delivery === "queue" || p.item?.delivery === "queue" ? "queue" : "steer";
    if (!inboxId) return next;
    const list = (state.inbox[p.sessionID] ?? []).map(item => item.id === inboxId ? { ...item, delivery } : item);
    return { ...next, inbox: { ...state.inbox, [p.sessionID]: list } };
  }
  if ((event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled") && typeof p.sessionID === "string") {
    const inboxId = typeof p.inboxID === "string" ? p.inboxID : typeof p.id === "string" ? p.id : "";
    if (!inboxId) return next;
    const list = (state.inbox[p.sessionID] ?? []).filter(item => item.id !== inboxId);
    return { ...next, inbox: { ...state.inbox, [p.sessionID]: list } };
  }

  // --- v2 background jobs lifecycle ---
  if (event.type === "experimental.job.updated") {
    const info = p.info ?? p.job;
    if (info && typeof info.id === "string" && typeof info.sessionID === "string") {
      const owned = state.jobs[info.sessionID] ?? [];
      const updated = currentJob(owned.find(item => item.id === info.id), info);
      const jobs: Record<string, Data[]> = { ...state.jobs, [info.sessionID]: byId([...owned, updated]) };
      // Also update descendant copies tracked under parent sessions (loaded via listJobs(parentId, descendants=true)).
      for (const [sid, list] of Object.entries(state.jobs)) {
        if (sid === info.sessionID) continue;
        const item = list.find(item => item.id === info.id && item.sessionID === info.sessionID);
        if (item) jobs[sid] = byId([...list, currentJob(item, updated)]);
      }
      return { ...next, jobs };
    }
  }

  // --- v2 assistant step, text, reasoning, tool, shell, skill streaming ---
  const v2Sid = typeof p.sessionID === "string" ? p.sessionID : "";
  const v2Mid = typeof p.assistantMessageID === "string" ? p.assistantMessageID : "";
  const ts = typeof event.created === "number" ? event.created : Date.now();

  if (v2Sid && v2Mid) {
    if (event.type === "session.step.started") {
      const clearedRetry = next.statuses[v2Sid]?.type === "retry"
        ? { ...next, statuses: { ...next.statuses, [v2Sid]: { type: "busy" } } }
        : next;
      return upsertAssistant(clearedRetry, v2Sid, v2Mid, m => {
        m.info = {
          ...m.info,
          agent: p.agent ?? m.info.agent,
          providerID: p.model?.providerID ?? m.info.providerID,
          modelID: p.model?.id ?? m.info.modelID,
          variant: p.model?.variant ?? m.info.variant,
          time: { ...m.info.time, created: typeof p.started === "number" ? p.started : ts },
        };
      });
    }
    if (event.type === "session.step.first-token") {
      const clearedRetry = next.statuses[v2Sid]?.type === "retry"
        ? { ...next, statuses: { ...next.statuses, [v2Sid]: { type: "busy" } } }
        : next;
      return upsertAssistant(clearedRetry, v2Sid, v2Mid, m => {
        m.info.time = { ...m.info.time, firstToken: ts };
      });
    }
    if (event.type === "session.step.streamed") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        m.info.time = { ...m.info.time, streamed: ts };
      });
    }
    if (event.type === "session.step.ended") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        m.info = {
          ...m.info,
          finish: p.finish ?? m.info.finish,
          tokens: p.tokens ?? m.info.tokens,
          cost: p.cost ?? m.info.cost,
          time: { ...m.info.time, completed: ts },
        };
      });
    }
    if (event.type === "session.step.failed") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        m.info = {
          ...m.info,
          finish: p.finish ?? "error",
          tokens: p.tokens ?? m.info.tokens,
          cost: p.cost ?? m.info.cost,
          error: p.error ? { name: p.error.type ?? "Error", data: { message: p.error.message ?? "요청에 실패했습니다." } } : m.info.error,
          time: { ...m.info.time, completed: ts },
        };
      });
    }
    if (event.type === "session.text.started" || event.type === "session.text.delta" || event.type === "session.text.ended") {
      const ordinal = typeof p.ordinal === "number" ? p.ordinal : 0;
      const partId = `${v2Mid}:text:${ordinal}`;
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          partId,
          () => ({ id: partId, sessionID: v2Sid, messageID: v2Mid, type: "text", text: "" }),
          part => ({
            ...part,
            text: event.type === "session.text.delta"
              ? String(part.text ?? "") + String(p.delta ?? "")
              : event.type === "session.text.ended"
                ? String(p.text ?? part.text ?? "")
                : String(part.text ?? ""),
          }),
        );
      });
    }
    if (event.type === "session.reasoning.started" || event.type === "session.reasoning.delta" || event.type === "session.reasoning.ended") {
      const ordinal = typeof p.ordinal === "number" ? p.ordinal : 0;
      const partId = `${v2Mid}:reasoning:${ordinal}`;
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          partId,
          () => ({ id: partId, sessionID: v2Sid, messageID: v2Mid, type: "reasoning", text: "", time: { start: ts } }),
          part => ({
            ...part,
            text: event.type === "session.reasoning.delta"
              ? String(part.text ?? "") + String(p.delta ?? "")
              : event.type === "session.reasoning.ended"
                ? String(p.text ?? part.text ?? "")
                : String(part.text ?? ""),
            time: event.type === "session.reasoning.ended"
              ? { ...(part.time ?? { start: ts }), end: ts }
              : (part.time ?? { start: ts }),
          }),
        );
      });
    }
    if (event.type === "session.tool.input.started" && typeof p.id === "string") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: String(p.name ?? ""), state: { status: "pending", streaming: true, raw: "", input: {}, time: { start: ts } } }),
          part => ({ ...part, tool: String(p.name ?? part.tool ?? "") }),
        );
      });
    }
    if (event.type === "session.tool.input.delta" && typeof p.id === "string") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "pending", streaming: true, raw: "", input: {}, time: { start: ts } } }),
          part => {
            const raw = String(part.state?.raw ?? "") + String(p.delta ?? "");
            return { ...part, state: { ...(part.state ?? {}), status: "pending", streaming: true, raw, input: parsePartialToolInput(raw) } };
          },
        );
      });
    }
    if (event.type === "session.tool.input.ended" && typeof p.id === "string") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "pending", streaming: false, raw: String(p.text ?? ""), input: parsePartialToolInput(String(p.text ?? "")), time: { start: ts } } }),
          part => ({ ...part, state: { ...(part.state ?? {}), streaming: false, raw: String(p.text ?? part.state?.raw ?? ""), input: parsePartialToolInput(String(p.text ?? part.state?.raw ?? "")) } }),
        );
      });
    }
    if (event.type === "session.tool.called" && typeof p.id === "string") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "running", input: p.input ?? {}, metadata: {}, time: { start: ts } } }),
          part => ({ ...part, state: { ...(part.state ?? {}), status: "running", streaming: false, input: p.input ?? part.state?.input ?? {}, time: { start: part.state?.time?.start ?? ts } } }),
        );
      });
    }
    if (event.type === "session.tool.progress" && typeof p.id === "string") {
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "running", input: {}, metadata: p.metadata ?? {}, progress: p.metadata ?? {}, time: { start: ts } } }),
          part => ({
            ...part,
            state: {
              ...(part.state ?? {}),
              metadata: { ...(part.state?.metadata ?? {}), ...(p.metadata ?? {}) },
              progress: p.metadata ?? part.state?.progress,
              ...(typeof p.metadata?.title === "string" ? { title: p.metadata.title } : {}),
            },
          }),
        );
      });
    }
    if (event.type === "session.tool.success" && typeof p.id === "string") {
      const attachments = extractToolFiles(p.content);
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "completed", input: {}, output: extractToolText(p.content), metadata: p.metadata ?? {}, ...(attachments.length ? { attachments } : {}), time: { start: ts, end: ts } } }),
          part => ({
            ...part,
            state: {
              ...(part.state ?? {}),
              status: "completed",
              streaming: false,
              output: extractToolText(p.content),
              metadata: { ...(part.state?.metadata ?? {}), ...(p.metadata ?? {}) },
              ...(typeof p.metadata?.title === "string" ? { title: p.metadata.title } : {}),
              ...(attachments.length ? { attachments } : {}),
              time: { start: part.state?.time?.start ?? ts, end: ts },
            },
          }),
        );
      });
    }
    if (event.type === "session.tool.failed" && typeof p.id === "string") {
      const attachments = extractToolFiles(p.content);
      return upsertAssistant(next, v2Sid, v2Mid, m => {
        upsertPart(
          m.parts,
          p.id,
          () => ({ id: p.id, callID: p.id, sessionID: v2Sid, messageID: v2Mid, type: "tool", tool: "", state: { status: "error", input: {}, error: p.error?.message ?? "도구 실행에 실패했습니다.", output: extractToolText(p.content), metadata: p.metadata ?? {}, ...(attachments.length ? { attachments } : {}), time: { start: ts, end: ts } } }),
          part => ({
            ...part,
            state: {
              ...(part.state ?? {}),
              status: "error",
              streaming: false,
              error: p.error?.message ?? "도구 실행에 실패했습니다.",
              output: extractToolText(p.content),
              metadata: { ...(part.state?.metadata ?? {}), ...(p.metadata ?? {}) },
              ...(attachments.length ? { attachments } : {}),
              time: { start: part.state?.time?.start ?? ts, end: ts },
            },
          }),
        );
      });
    }
  }

  if (v2Sid && event.type === "session.skill.activated" && typeof p.id === "string") {
    const skillMsgId = `skill_${event.id ?? p.id}`;
    return upsertAssistant(next, v2Sid, skillMsgId, m => {
      m.info = { ...m.info, v2Type: "skill" };
      upsertPart(
        m.parts,
        `${skillMsgId}:skill`,
        () => ({ id: `${skillMsgId}:skill`, sessionID: v2Sid, messageID: skillMsgId, type: "skill", skillId: p.id, name: String(p.name ?? p.id) }),
        part => part,
      );
    });
  }
  if (v2Sid && (event.type === "session.shell.started" || event.type === "session.shell.ended")) {
    // The server sends the command under `shell` ({ id, status, command, exit, ... }) and its output beside it.
    const shell: Data = p.shell && typeof p.shell === "object" && !Array.isArray(p.shell) ? p.shell : {};
    const shellID = typeof shell.id === "string" ? shell.id : typeof p.shellID === "string" ? p.shellID : "";
    const command = shell.command ?? p.command, shellStatus = shell.status ?? p.status, exit = shell.exit ?? p.exit;
    // A card already loaded from the message list carries the server's message ID; the event names only the shell.
    const loaded = shellID ? (next.messages[v2Sid] ?? []).find(m => m.parts.some(part => part.type === "tool" && part.callID === shellID)) : undefined;
    const shellMsgId = typeof p.messageID === "string" ? p.messageID : loaded ? String(loaded.info.id) : shellID ? `shell_${shellID}` : "";
    if (shellMsgId) {
      const isEnd = event.type === "session.shell.ended";
      const status = !isEnd ? "running" : shellStatus === "exited" && (exit === undefined || exit === 0) ? "completed" : "error";
      return upsertAssistant(next, v2Sid, shellMsgId, m => {
        // The event is the only notice of the end: without a completion time the card would count as still streaming.
        m.info = { ...m.info, v2Type: "shell", agent: "shell", ...(isEnd ? { time: { ...(m.info.time ?? {}), completed: ts } } : {}) };
        upsertPart(
          m.parts,
          `${shellMsgId}:shell`,
          () => ({
            id: `${shellMsgId}:shell`,
            callID: shellID || shellMsgId,
            sessionID: v2Sid,
            messageID: shellMsgId,
            type: "tool",
            tool: "bash",
            state: {
              status,
              input: { command: String(command ?? "") },
              output: String(p.output?.output ?? ""),
              ...(status === "error" ? { error: shellEndedText(shellStatus, exit) } : {}),
              title: String(command ?? ""),
              metadata: shell.metadata ?? p.metadata ?? {},
              time: { start: ts, ...(isEnd ? { end: ts } : {}) },
            },
          }),
          part => ({
            ...part,
            state: {
              ...(part.state ?? {}),
              status,
              ...(command ? { input: { command: String(command) }, title: String(command) } : {}),
              ...(p.output?.output !== undefined ? { output: String(p.output.output) } : {}),
              ...(status === "error" ? { error: shellEndedText(shellStatus, exit) } : {}),
              time: { start: part.state?.time?.start ?? ts, ...(isEnd ? { end: ts } : {}) },
            },
          }),
        );
      });
    }
  }

  // --- v1 message & part events ---
  if (!["message.updated", "message.removed", "message.part.updated", "message.part.removed", "message.part.delta"].includes(event.type)) return next;
  const sessionID = p.sessionID ?? p.info?.sessionID ?? p.part?.sessionID;
  const messageID = p.messageID ?? p.info?.id ?? p.part?.messageID;
  if (!sessionID || !messageID) return next;
  const list = [...(state.messages[sessionID] ?? [])];
  if (event.type === "message.removed") return { ...next, messages: { ...state.messages, [sessionID]: list.filter(m => m.info.id !== messageID) } };
  if (event.type === "message.updated" && (!p.info || typeof p.info !== "object" || typeof p.info.id !== "string")) return next;
  let index = list.findIndex(m => m.info.id === messageID);
  if (index < 0) { index = list.length; list.push({ info: { id: messageID, sessionID, role: "assistant", time: { created: 0 } }, parts: [] }); }
  const message = { ...list[index]!, parts: [...list[index]!.parts] };
  if (event.type === "message.updated") message.info = p.info;
  if (event.type === "message.part.updated" && p.part && typeof p.part === "object") message.parts = byId([...message.parts, p.part]);
  if (event.type === "message.part.removed") message.parts = message.parts.filter(part => part.id !== p.partID);
  if (event.type === "message.part.delta") {
    if (typeof p.partID !== "string" || !p.partID) return next;
    const i = message.parts.findIndex(part => part.id === p.partID);
    const part = i >= 0 ? { ...message.parts[i]! } : { id: p.partID, messageID, sessionID, type: p.part?.type ?? "text", text: "" };
    // Only text fields are appended; arbitrary event properties cannot rewrite object prototypes.
    if (p.field === "text" && typeof p.delta === "string") part.text = String(part.text ?? "") + p.delta;
    if (i >= 0) message.parts[i] = part; else message.parts.push(part);
  }
  list[index] = message;
  return { ...next, messages: { ...state.messages, [sessionID]: list } };
}
/** The configured server is authoritative. Never supplement it from an external model catalogue. */
export function availableModels(catalog: Data): Data[] {
  const connected = new Set(catalog.connected ?? []);
  return (catalog.all ?? []).filter((provider: Data) => connected.has(provider.id)).flatMap((provider: Data) => Object.entries(provider.models ?? {}).map(([id, model]) => ({ ...(model as Data), id: (model as Data).id ?? id, providerID: provider.id, providerName: provider.name ?? provider.id }))).filter((model: Data) => model.status !== "deprecated");
}
export function toolOutcome(output: unknown): Data | null {
  try {
    const value = typeof output === "string" ? JSON.parse(output) : output;
    if (value && typeof value === "object" && Array.isArray((value as Data).content)) {
      for (const part of (value as Data).content) if (part.type === "text") { const parsed = toolOutcome(part.text); if (parsed) return parsed; }
    }
    return value && typeof value === "object" && typeof (value as Data).ok === "boolean" && typeof (value as Data).tool === "string" ? value as Data : null;
  } catch { return null; }
}
export function operationBindings(messages: UiMessage[]): Record<string, string> {
  const bindings: Record<string, string> = {};
  for (const message of messages) for (const part of message.parts) {
    if (part.type !== "tool" || !["browser_tabs", "browser_browser_tabs", "agentbrowser_browser_tabs"].includes(part.tool) || part.state?.status !== "completed" || part.state?.input?.action !== "attach") continue;
    const outcome = toolOutcome(part.state.output);
    if (outcome?.ok === true && outcome.tool === "browser_tabs" && typeof outcome.operationId === "string") bindings[outcome.operationId] = message.info.sessionID;
  }
  return bindings;
}
/** Operations whose session the Bridge published (OpenCode v2 names the session on every call) and
 * this runtime knows. A conversation whose browser calls run inside a Code Mode script shows the panel
 * no attach result, so `operationBindings` finds nothing for it. */
export function publishedBindings(operations: Array<{ id: string; sessionId?: unknown }> | undefined, knows: (sessionID: string) => boolean): Record<string, string> {
  const bindings: Record<string, string> = {};
  for (const operation of operations ?? []) if (typeof operation.sessionId === "string" && knows(operation.sessionId)) bindings[operation.id] = operation.sessionId;
  return bindings;
}
export const shouldSubmit = (event: { key: string; isComposing?: boolean; shiftKey?: boolean; keyCode?: number }) => event.key === "Enter" && !event.isComposing && !event.shiftKey && event.keyCode !== 229;
export function dataUrlBytes(url: unknown): number | null {
  if (typeof url !== "string" || !url.startsWith("data:")) return null;
  const comma = url.indexOf(",");
  if (comma < 0) return null;
  const meta = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  if (meta.includes(";base64")) {
    const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  }
  try { return new TextEncoder().encode(decodeURIComponent(payload)).length; } catch { return null; }
}
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
export async function filePart(file: File): Promise<Data> {
  if (file.size > 10 * 1024 * 1024) throw new Error("첨부 파일은 각각 10MB 이하로 선택하세요.");
  const url = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error("첨부 파일을 읽지 못했습니다.")); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(file); });
  return { type: "file", mime: file.type || "application/octet-stream", filename: file.name, url };
}
export const textFilePart = (name: string, text: string) => filePart(new File([text], name, { type: "text/plain" }));
/**
 * Reads what a resync needs first. Each read stands alone: a pending list or the status map that
 * fails is left out and its error returned, so the rest of the resync (messages included) still runs.
 */
export async function readPendingAndStatuses(api: {
  listPendingQuestions: () => Promise<Data[]>;
  listPendingPermissions: () => Promise<Data[]>;
  getSessionStatuses: () => Promise<Data>;
}): Promise<{ questions?: Data[]; permissions?: Data[]; statuses?: Data; error?: unknown }> {
  const [questions, permissions, statuses] = await Promise.allSettled([
    api.listPendingQuestions(),
    api.listPendingPermissions(),
    api.getSessionStatuses(),
  ]);
  const failed = [questions, permissions, statuses].find((result): result is PromiseRejectedResult => result.status === "rejected");
  return {
    ...(questions.status === "fulfilled" ? { questions: questions.value } : {}),
    ...(permissions.status === "fulfilled" ? { permissions: permissions.value } : {}),
    ...(statuses.status === "fulfilled" ? { statuses: statuses.value } : {}),
    ...(failed ? { error: failed.reason } : {}),
  };
}
/** A session list that pages by cursor can be reloaded this far in one refresh (20 pages of 50). */
export const MAX_SESSION_PAGES = 20;
/**
 * Loads the first `pages` pages of a cursor-paged session list as one list, so the sessions a user
 * brought in with "more" are still there after a refresh. Stops at the last page.
 */
export async function loadSessionPages(
  list: (cursor?: string) => Promise<{ sessions: Data[]; nextCursor: string | null; hasMore: boolean }>,
  pages: number,
): Promise<{ sessions: Data[]; nextCursor: string | null; hasMore: boolean }> {
  let page = await list();
  const sessions = new Map<unknown, Data>(page.sessions.map(session => [session.id, session]));
  for (let loaded = 1; loaded < Math.min(pages, MAX_SESSION_PAGES) && page.nextCursor; loaded++) {
    page = await list(page.nextCursor);
    for (const session of page.sessions) if (!sessions.has(session.id)) sessions.set(session.id, session);
  }
  return { sessions: [...sessions.values()], nextCursor: page.nextCursor, hasMore: page.hasMore };
}
export async function respondOnce(inflight: Set<string>, id: string, list: () => Promise<unknown[]>, submit: () => Promise<unknown>): Promise<boolean> {
  if (inflight.has(id)) return false;
  inflight.add(id);
  try { if (!(await list()).some(value => (value as Data).id === id)) return false; await submit(); return true; }
  catch (error) { if (error && typeof error === "object" && "status" in error && error.status === 404) return false; throw error; }
  finally { inflight.delete(id); }
}
/** A failed Bridge request with its protocol code and retry class, so callers classify it without reading the English text. */
export class BridgeRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly retry?: string) { super(message); this.name = "BridgeRequestError"; }
}
export const codeOf = (error: unknown): string | undefined => error instanceof BridgeRequestError ? error.code : undefined;
export async function bridgeRequest<T = any>(method: string, params: Data = {}): Promise<T> {
  const response = await chrome.runtime.sendMessage({ kind: "bridge", method, params });
  if (!response?.ok) { const error = response?.error; throw new BridgeRequestError(error?.message ?? error?.code ?? "Bridge 응답을 받지 못했습니다.", typeof error?.code === "string" ? error.code : undefined, typeof error?.retry === "string" ? error.retry : undefined); }
  return response.result;
}
export function download(name: string, content: string, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type: mime })), link = document.createElement("a");
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const csv = (rows: unknown[][]) => rows.map(row => row.map(value => '"' + String(value ?? "").replaceAll('"', '""') + '"').join(",")).join("\r\n");

/** A slash command this panel sent, with the user messages that already existed when it was sent. */
export type SentCommand = { messageID: string; name: string; arguments: string; before: string[]; after?: string };
/** What a command's message is told apart from: the user messages held when it was sent, and the last message then. */
export const commandBaseline = (messages: UiMessage[]) => messages.filter(message => message.info.role === "user").map(message => String(message.info.id));
export const commandAnchor = (messages: UiMessage[]) => messages.length ? String(messages.at(-1)!.info.id) : undefined;
/**
 * Which user message each command produced. No server marks a command message: v1 keeps the client's
 * message ID, v2 ignores it and stores only the expanded template. So v2 takes the first new user message
 * after the last message held when the command was sent (older pages loaded later go in front of that
 * anchor and never count); a message's text is never read for a slash.
 */
export function commandMessageLabels(sent: SentCommand[], messages: UiMessage[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const entry of sent) {
    const known = new Set(entry.before);
    const anchor = entry.after === undefined ? -1 : messages.findIndex(message => message.info.id === entry.after);
    // The anchor is gone (reverted or out of the window): nothing proves which message is the command's.
    const users = entry.after !== undefined && anchor < 0 ? [] : messages.filter((message, index) => message.info.role === "user" && index > anchor);
    const match = messages.find(message => message.info.role === "user" && message.info.id === entry.messageID) ?? users.find(message => !known.has(String(message.info.id)) && !labels.has(String(message.info.id)));
    if (match) labels.set(String(match.info.id), `/${entry.name}${entry.arguments.trim() ? ` ${entry.arguments.trim()}` : ""}`);
  }
  return labels;
}

export function activeMention(text: string): string | undefined {
  const match = /(?:^|\s)@(?:"([^"]*)"?|([^\s]*))$/.exec(text);
  return match ? match[1] ?? match[2] : undefined;
}
export function replaceMention(text: string, replacement: string): string { return text.replace(/@(?:"[^"]*"?|[^\s]*)$/, replacement); }
