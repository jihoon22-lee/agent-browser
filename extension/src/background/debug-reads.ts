import { advancedAvailable } from '../agents/capabilities';
import { ProtocolError } from '../protocol/errors';
import type { Req } from '../protocol/envelope';
import type { DebuggerApi } from './trusted-input';
import { aborted, interruptible } from './tabs';
import { clipText } from '../content/text';
import { collectMissingAxControls, type AxSupplementElement } from './ax-hybrid';

/** browser_extract kinds read through Chrome's debugger instead of the page. */
export const DEBUG_KINDS = new Set(['console', 'network', 'accessibility']);
export const isDebugKind = (kind: unknown) => typeof kind === 'string' && DEBUG_KINDS.has(kind);

type ConsoleRecord = { level: string; text: string; at: string; atMs?: number; url?: string; line?: number };
/** Only these fields: no header values, no bodies, nothing else from the event. */
type NetworkRecord = { method: string; url: string; status: number | 'failed' | 'pending'; type: string; atMs?: number };
type TabRecords = { since: number; droppedThrough?: number; console: ConsoleRecord[]; network: NetworkRecord[]; requests: Map<string, NetworkRecord>; owners: Map<NetworkRecord, string>; droppedConsole: number; droppedNetwork: number;
  /** A release of logged objects is in flight; `again` asks for one more after it. */
  releasing: boolean; again: boolean };

const RING = 500, TEXT = 1000, URL_CHARS = 1000, EXTRACT_BYTES = 28_000;
const RECORD_NOTE = 'Recorded only from when the debugger attached (recordingSince) on this tab; detaching it or restarting the extension clears the records.';
const AX_NOTE = "Chrome's accessibility tree of the top frame, read now through the debugger: not the DOM snapshot, and it has no refs. Use browser_snapshot refs to act.";
const NEEDS_ADVANCED = 'console, network and accessibility need advanced browser features in Settings (Chrome 125 or later) with trusted input on: they read through Chrome\'s debugger.';
const NEEDS_DEBUGGER = 'console, network and accessibility read through Chrome\'s debugger, which only trusted input attaches. Turn on trusted input in Settings, or Chrome\'s debugger is unavailable for this tab.';
/** Accessibility properties worth a word in the outline; the rest (focusable, url, …) is noise. */
const AX_PROPERTIES = new Set(['focused', 'disabled', 'checked', 'expanded', 'selected', 'pressed', 'required', 'invalid', 'level', 'readonly', 'modal']);
/** Roles that only group: without a name their children take their place. */
const AX_HOISTED = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'presentation']);

const encoder = new TextEncoder();
const iso = (ms: number) => new Date(ms).toISOString();
type CdpRemoteObject = { value?: unknown; description?: unknown; unserializableValue?: unknown; type?: unknown };
type AxProperty = { name: string; value?: { value?: unknown } };
type AxNode = { nodeId: string | number; parentId?: string | number; ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown }; value?: { value?: unknown }; properties?: AxProperty[]; childIds?: Array<string | number> };
type CdpDebugEvent = {
  timestamp?: number;
  type?: unknown;
  args?: unknown[];
  stackTrace?: { callFrames?: Array<{ url?: unknown; lineNumber?: unknown }> };
  exceptionDetails?: { exception?: { description?: unknown }; text?: unknown; url?: unknown; lineNumber?: unknown };
  entry?: { timestamp?: number; level?: unknown; text?: unknown; url?: unknown; lineNumber?: unknown };
  requestId?: string;
  redirectResponse?: { status?: unknown };
  request?: { method?: unknown; url?: unknown };
  response?: { status?: unknown };
};
const describe = (arg: unknown) => {
  if (arg === null || typeof arg !== 'object') return String(arg);
  const obj = arg as CdpRemoteObject;
  if ('value' in obj) return typeof obj.value === 'string' ? obj.value : JSON.stringify(obj.value);
  return String(obj.description ?? obj.unserializableValue ?? `[${obj.type ?? 'value'}]`);
};
const location = (url: unknown, line: unknown) => ({ ...(typeof url === 'string' && url ? { url: clipText(url, URL_CHARS) } : {}), ...(typeof line === 'number' ? { line: line + 1 } : {}) });

/**
 * Console and network records for the tabs Chrome's debugger is attached to, and Chrome's accessibility tree.
 * Recording starts when the debugger attaches while advanced features are on (or at the first such read) and
 * ends when it detaches: by the extension (trusted input off, operation over) or by Chrome. Records live in
 * this worker's memory only, so a worker restart clears them too.
 */
export function debugReads(raw: DebuggerApi, enabled: () => boolean, ensure: (tabId: number) => Promise<boolean>, now: () => number = Date.now) {
  const tabs = new Map<number, TabRecords>();
  const starting = new Map<number, Promise<TabRecords>>();
  /** Appends, and returns the oldest item when the ring was full. */
  const ring = <T>(list: T[], item: T): T | undefined => { list.push(item); return list.length > RING ? list.shift() : undefined; };
  function start(tabId: number): Promise<TabRecords> {
    const existing = starting.get(tabId);
    if (existing) return existing;
    const ready = tabs.get(tabId);
    if (ready) return Promise.resolve(ready);
    const records: TabRecords = { since: now(), console: [], network: [], requests: new Map(), owners: new Map(), droppedConsole: 0, droppedNetwork: 0, releasing: false, again: false };
    tabs.set(tabId, records);
    // We never read bodies: zero buffers (accepted by Chrome 156 and 158) keep none for Network.getResponseBody,
    // and post data is not attached to events.
    const promise = Promise.all([raw.send(tabId, 'Runtime.enable'), raw.send(tabId, 'Log.enable'), raw.send(tabId, 'Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 })])
      .then(
        () => { if (starting.get(tabId) === promise) starting.delete(tabId); return records; },
        error => { if (starting.get(tabId) === promise) starting.delete(tabId); if (tabs.get(tabId) === records) tabs.delete(tabId); throw error; },
      );
    starting.set(tabId, promise);
    return promise;
  }
  const clear = (tabId: number) => { starting.delete(tabId); tabs.delete(tabId); };
  /**
   * Each console event holds its arguments for this debugger session until released, past the 1,000
   * messages Chrome itself keeps: the text is already recorded, so let them go. Only this session's
   * handles are released (not Runtime.discardConsoleEntries, which would empty the console DevTools
   * shows). One release in flight per tab, and one more if messages arrived meanwhile.
   */
  function release(tabId: number, records: TabRecords) {
    if (records.releasing) { records.again = true; return; }
    records.releasing = true; records.again = false;
    void raw.send(tabId, 'Runtime.releaseObjectGroup', { objectGroup: 'console' }).catch(() => {}).finally(() => {
      records.releasing = false;
      if (records.again && tabs.get(tabId) === records) release(tabId, records);
    });
  }
  raw.onDetach(tabId => clear(tabId));
  raw.onEvent((tabId, method, params) => {
    const p = (params ?? {}) as CdpDebugEvent;
    const records = tabs.get(tabId);
    if (!records) return;
    const fresh = (at: unknown) => typeof at !== 'number' || at >= records.since;
    const dropped = (at?: number) => { records.droppedThrough = Math.max(records.droppedThrough ?? 0, at ?? now()); };
    const add = (record: ConsoleRecord) => {
      const evicted = ring(records.console, record);
      if (evicted) { records.droppedConsole++; dropped(evicted.atMs); }
    };
    // Replayed messages from before the attach hold objects too, so every console event triggers a release.
    if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown') release(tabId, records);
    if (method === 'Runtime.consoleAPICalled' && fresh(p?.timestamp)) {
      const frame = p.stackTrace?.callFrames?.[0];
      const ts = typeof p.timestamp === 'number' ? p.timestamp : now();
      add({ level: String(p.type ?? 'log'), text: clipText((p.args ?? []).map(describe).join(' '), TEXT), at: iso(ts), atMs: ts, ...location(frame?.url, frame?.lineNumber) });
    } else if (method === 'Runtime.exceptionThrown' && fresh(p?.timestamp)) {
      const d = p.exceptionDetails ?? {};
      const ts = typeof p.timestamp === 'number' ? p.timestamp : now();
      add({ level: 'error', text: clipText(String(d.exception?.description ?? d.text ?? 'Uncaught exception'), TEXT), at: iso(ts), atMs: ts, ...location(d.url, d.lineNumber) });
    } else if (method === 'Log.entryAdded' && p.entry && fresh(p.entry.timestamp)) {
      const e = p.entry;
      const ts = typeof e.timestamp === 'number' ? e.timestamp : now();
      add({ level: String(e.level ?? 'info'), text: clipText(String(e.text ?? ''), TEXT), at: iso(ts), atMs: ts, ...location(e.url, e.lineNumber) });
    } else if (method === 'Network.requestWillBeSent') {
      const previous = p.requestId ? records.requests.get(p.requestId) : undefined;
      if (previous && typeof p.redirectResponse?.status === 'number') previous.status = p.redirectResponse.status;
      const record: NetworkRecord = { method: String(p.request?.method ?? ''), url: clipText(String(p.request?.url ?? ''), URL_CHARS), status: 'pending', type: String(p.type ?? 'Other'), atMs: now() };
      const id = String(p.requestId);
      records.requests.set(id, record); records.owners.set(record, id);
      if (previous) records.owners.delete(previous);
      const evicted = ring(records.network, record);
      if (evicted) {
        records.droppedNetwork++;
        dropped(evicted.atMs);
        const owner = records.owners.get(evicted);
        if (owner !== undefined && records.requests.get(owner) === evicted) records.requests.delete(owner);
        records.owners.delete(evicted);
      }
    } else if (method === 'Network.responseReceived') {
      const record = p.requestId ? records.requests.get(p.requestId) : undefined;
      if (record) { if (typeof p.response?.status === 'number') record.status = p.response.status; if (p.type) record.type = String(p.type); }
    } else if (method === 'Network.loadingFailed') {
      const record = p.requestId ? records.requests.get(p.requestId) : undefined;
      if (record) record.status = 'failed';
    }
  });
  /** One page of records from `offset`, within maxChars and the extract byte budget; at least one record moves the cursor. */
  function page<T>(list: T[], offset: number, maxChars: number) {
    const out: T[] = [];
    let usedChars = 2, usedBytes = 2; // "[]"
    for (let i = offset; i < list.length; i++) {
      const item = list[i]!;
      const serialized = JSON.stringify(item);
      const sep = out.length ? 1 : 0;
      const itemBytes = encoder.encode(serialized).length;
      if (out.length && (usedChars + sep + serialized.length > maxChars || usedBytes + sep + itemBytes > EXTRACT_BYTES)) break;
      out.push(item);
      usedChars += sep + serialized.length;
      usedBytes += sep + itemBytes;
    }
    const next = offset + out.length;
    return { records: out, offset, nextOffset: next < list.length ? next : null, total: list.length };
  }
  async function accessibility(tabId: number, offset: number, maxChars: number, signal: AbortSignal) {
    const { nodes = [] } = await interruptible(raw.send<{ nodes?: AxNode[] }>(tabId, 'Accessibility.getFullAXTree', {}), signal);
    const byId = new Map(nodes.map(node => [String(node.nodeId), node]));
    const root = nodes.find(node => !node.parentId) ?? nodes[0];
    const lines: string[] = [];
    const quote = (value: unknown) => JSON.stringify(clipText(String(value), 100));
    const visit = (node: AxNode | undefined, depth: number, parentName: string, seen: Set<string>) => {
      if (!node || seen.has(String(node.nodeId)) || lines.length >= 20_000) return;
      seen.add(String(node.nodeId));
      const role = String(node.role?.value ?? ''), name = String(node.name?.value ?? '').replace(/\s+/g, ' ').trim();
      const skip = node.ignored || (AX_HOISTED.has(role) && !name) || (role === 'StaticText' && (!name || name === parentName));
      if (!skip) {
        const value = node.value?.value;
        const props = (node.properties ?? []).filter(p => AX_PROPERTIES.has(p.name) && p.value?.value !== false && p.value?.value !== 'false' && p.value?.value !== undefined)
          .map(p => p.value?.value === true || p.value?.value === 'true' ? p.name : `${p.name}=${p.value?.value}`);
        lines.push(`${'  '.repeat(depth)}- ${role}${name ? ` ${quote(name)}` : ''}${value !== undefined && value !== '' ? ` value=${quote(value)}` : ''}${props.length ? ` ${props.join(' ')}` : ''}`);
      }
      for (const id of node.childIds ?? []) visit(byId.get(String(id)), skip ? depth : depth + 1, skip ? parentName : name, seen);
    };
    visit(root, 0, '', new Set());
    const out: string[] = [];
    let usedChars = 0, usedBytes = 0;
    for (let i = offset; i < lines.length; i++) {
      const rawLine = lines[i]!;
      const line = out.length === 0 && rawLine.length > maxChars ? clipText(rawLine, maxChars) : rawLine;
      const sep = out.length ? 1 : 0;
      // JSON.stringify length for a string adds quotes and escaping; bytes(text) matches JSON payload bytes.
      const lineBytes = encoder.encode(JSON.stringify(line)).length - 2;
      if (out.length && (usedChars + sep + line.length > maxChars || usedBytes + sep + lineBytes + 2 > EXTRACT_BYTES)) break;
      out.push(line);
      usedChars += sep + line.length;
      usedBytes += sep + lineBytes;
    }
    const next = offset + out.length;
    return { source: 'chrome-accessibility-tree', text: { content: out.join('\n'), totalNodes: lines.length, offset, returnedNodes: out.length, truncated: next < lines.length, nextOffset: next < lines.length ? next : null }, note: AX_NOTE };
  }
  return {
    /** The debugger as trusted input and advanced features use it: attaching starts recording in
     * advanced mode, the extension's own detach (which raises no event) clears it. */
    api: {
      ...raw,
      attach: async (tabId: number) => { await raw.attach(tabId); if (enabled() && advancedAvailable()) void start(tabId).catch(() => {}); },
      detach: async (tabId: number) => { clear(tabId); return raw.detach(tabId); },
      attachedTabs: raw.attachedTabs ? async () => {
        const list = await raw.attachedTabs!();
        if (enabled() && advancedAvailable()) {
          for (const tabId of list) if (!tabs.has(tabId)) void start(tabId).catch(() => {});
        }
        return list;
      } : undefined,
    } satisfies DebuggerApi,
    /** Advanced features were turned off: disable domains and release V8 console handles on still-attached tabs. */
    reset: () => {
      const tabIds = new Set<number>([...tabs.keys(), ...starting.keys()]);
      starting.clear();
      tabs.clear();
      for (const tabId of tabIds) {
        void raw.send(tabId, 'Runtime.releaseObjectGroup', { objectGroup: 'console' }).catch(() => {});
        void raw.send(tabId, 'Runtime.disable').catch(() => {});
        void raw.send(tabId, 'Log.disable').catch(() => {});
        void raw.send(tabId, 'Network.disable').catch(() => {});
      }
    },
    /** Returns a bounded summary of console errors and failed/4xx/5xx network requests (no headers/bodies). */
    summarize(tabId: number, sinceMs?: number) {
      const records = tabs.get(tabId);
      if (!records) {
        return { attached: false, recordingSince: null as string | null, errors: [] as ConsoleRecord[], failedRequests: [] as NetworkRecord[], totalConsole: 0, totalNetwork: 0 };
      }
      const afterCutoff = (atMs?: number) => sinceMs === undefined || atMs === undefined || atMs >= sinceMs;
      const consoleList = records.console.filter(r => afterCutoff(r.atMs));
      const networkList = records.network.filter(r => afterCutoff(r.atMs));
      const errors = consoleList
        .filter(r => r.level === 'error' || r.level === 'assert')
        .slice(-40)
        .map(({ atMs: _drop, ...rest }) => rest);
      const failedRequests = networkList
        .filter(r => r.status === 'failed' || (typeof r.status === 'number' && r.status >= 400))
        .slice(-40)
        .map(({ atMs: _drop, ...rest }) => rest);
      return {
        attached: true,
        complete: sinceMs === undefined || (sinceMs >= records.since && (records.droppedThrough ?? -1) < sinceMs),
        recordingSince: iso(Math.max(sinceMs ?? 0, records.since)),
        errors,
        failedRequests,
        totalConsole: consoleList.length,
        totalNetwork: networkList.length,
      };
    },
    async handle(req: Req, signal: AbortSignal) {
      const p = req.params, tabId = Number(p.tabId), kind = String(p.kind);
      if (!advancedAvailable() || !enabled()) throw new ProtocolError('FORBIDDEN_METHOD', NEEDS_ADVANCED);
      if (!await ensure(tabId)) throw new ProtocolError('FORBIDDEN_METHOD', NEEDS_DEBUGGER);
      aborted(signal);
      const maxChars = Math.max(200, Math.min(50000, Number(p.maxChars ?? 8000))), offset = Math.max(0, Math.floor(Number(p.offset ?? 0)));
      if (kind === 'accessibility') return { executed: false, verified: {}, kind, ...await accessibility(tabId, offset, maxChars, signal) };
      const records = await interruptible(start(tabId), signal);
      const listed = kind === 'console'
        ? page<Omit<ConsoleRecord, 'atMs'>>(records.console.map(({ atMs: _drop, ...rest }) => rest), offset, maxChars)
        : page<Omit<NetworkRecord, 'atMs'>>(records.network.map(({ atMs: _drop, ...rest }) => rest), offset, maxChars);
      return { executed: false, verified: {}, kind, ...listed, dropped: kind === 'console' ? records.droppedConsole : records.droppedNetwork, recordingSince: iso(records.since), note: RECORD_NOTE };
    },
    /** When the debugger is already attached on this tab, supplements missing interactive AX controls. */
    async supplementAx(tabId: number, existingElements: Array<{ role?: string; name?: string }>): Promise<AxSupplementElement[]> {
      if (!advancedAvailable() || !enabled() || !tabs.has(tabId)) return [];
      try {
        return await collectMissingAxControls(raw, tabId, existingElements);
      } catch {
        return [];
      }
    },
  };
}
export type DebugReads = ReturnType<typeof debugReads>;
