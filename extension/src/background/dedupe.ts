import type { RpcError } from '../protocol/errors';
export type Outcome = {
    ok: true;
    result: unknown;
} | {
    ok: false;
    error: RpcError;
};
export type Entry = {
    state: 'inflight';
    at: number;
} | {
    state: 'done';
    at: number;
    outcome: Outcome;
};
export type Binding = {
    operationId: string;
    tabId: number;
    frameId: number;
    documentId: string;
};
export interface SessionStore {
    getResult(id: string): Promise<Entry | undefined>;
    claim(id: string): Promise<Entry | undefined>;
    release(id: string): Promise<void>;
    markInFlight(id: string): Promise<void>;
    saveResult(id: string, outcome: Outcome): Promise<void>;
    cancel(params: Record<string, unknown>): Promise<void>;
    isCancelled(id: string, params: Record<string, unknown>): Promise<boolean>;
    nextSnapshotId(): Promise<number>;
    hasSnapshot(operationId:string, tabId?:number, documentId?:string):Promise<boolean>;
    /** `carried` names earlier snapshots whose refs this one (a diff) reported as still valid: each lives
     * as long as this one, if it read the same operation, tab, frame and document. */
    bind(snapshotId: number, frames: Binding[], carried?: number[]): Promise<void>;
    binding(snapshotId: number, frameId: number): Promise<Binding | undefined>;
}
const KEY = 'commandSession';
const TTL = 10 * 60000;
const INFLIGHT_TTL = 4 * 60 * 60_000;
const INFLIGHT_CAP = 500;
const SNAPSHOT_EPOCH_MS = Date.UTC(2026, 0, 1);
const LEGACY_SEQUENCE = 1e12;
type State = {
    requests: Record<string, Entry>;
    cancelled: Record<string, number>;
    legacyGeneration: number;
    sequence: number;
    bindings: Record<string, {
        at: number;
        frames: Binding[];
        /** Snapshots this one keeps alive; a diff names every snapshot it carries, so one level is enough. */
        carries?: number[];
    }>;
};
const empty = (): State => ({ requests: {}, cancelled: {}, legacyGeneration: 0, sequence: 0, bindings: {} });
export function memorySessionStore(backing = new Map<string, unknown>()): SessionStore {
    return storeOver(async () => structuredClone(backing.get(KEY) as State | undefined), async (s) => { backing.set(KEY, structuredClone(s)); });
}
// Keep a single atomic set() per transaction, but send only changed partitions.
// Every entry is immutable once assigned. The previous map can share its values.
const PARTS = 32;
type Table = "requests" | "bindings";
const partition = (id: string) => {
    let n = 0;
    for (let i = 0; i < id.length; i++) n = (n * 131 + id.charCodeAt(i)) | 0;
    return (n ^ (n >>> 7)) & (PARTS - 1);
};

export function chromeSessionStore(): SessionStore {
    const sections = Object.keys(empty()) as (keyof State)[];
    const key = (section: keyof State) => KEY + '.' + section;
    const tables: Table[] = ["requests", "bindings"];
    const keys = (section: Table) => Array.from({ length: PARTS }, (_, n) => key(section) + "." + n);
    const readKeys = [KEY, ...sections.map(key), ...tables.flatMap(keys)];
    let migrating = false;
    const previous: Record<Table, Record<string, unknown>> = { requests: {}, bindings: {} };
    return storeOver(async () => {
        const items = await chrome.storage.session.get(readKeys);
        const legacy = items[KEY] as State | undefined;
        migrating = !!legacy || tables.some(t => !!items[key(t)]);
        const state = legacy ?? empty();
        if (!legacy) {
            for (const section of sections) {
                const value = items[key(section)];
                if (value != null) Object.assign(state, { [section]: value });
            }
            for (const table of tables) {
                if (!items[key(table)]) {
                    for (const part of keys(table)) Object.assign(state[table], items[part]);
                }
            }
        }
        for (const table of tables) previous[table] = { ...state[table] };
        return state;
    }, async (state, dirty) => {
        // Migrate either prior layout and the first update together. A failed
        // set leaves the old claims intact, with no gap where a write can replay.
        const updates: Record<string, unknown> = migrating ? { [KEY]: null } : {};
        for (const section of migrating ? sections : dirty) {
            if (section !== "requests" && section !== "bindings") {
                updates[key(section)] = state[section];
                continue;
            }
            const next: Record<string, unknown> = state[section], before = previous[section];
            const parts = new Map<number, Record<string, unknown>>();
            if (migrating) {
                updates[key(section)] = null;
                for (let i = 0; i < PARTS; i++) parts.set(i, {});
            } else {
                for (const id in next) if (next[id] !== before[id]) parts.set(partition(id), {});
                for (const id in before) if (!Object.hasOwn(next, id)) parts.set(partition(id), {});
            }
            for (const id in next) {
                const part = parts.get(partition(id));
                if (part) part[id] = next[id];
            }
            for (const [n, part] of parts) updates[key(section) + "." + n] = part;
        }
        await chrome.storage.session.set(updates);
        for (const t of tables) if (migrating || dirty.has(t)) previous[t] = { ...state[t] };
        migrating = false;
    });
}
/** The given snapshots and the ones they carry. */
function keptWith(s: State, keys: string[]): Set<string> {
    const kept = new Set(keys);
    for (const k of keys) for (const c of s.bindings[k]?.carries ?? []) kept.add(String(c));
    return kept;
}
function storeOver(read: () => Promise<State | undefined>, write: (s: State, dirty: ReadonlySet<keyof State>) => Promise<void>): SessionStore {
    let tail: Promise<unknown> = Promise.resolve();
    let checkAfter = -Infinity;
    let cached: State | undefined, nextId: number | undefined;
    const transaction = <T>(fn: (s: State, dirty: Set<keyof State>) => T): Promise<T> => {
        const work = tail.then(async () => {
            if (!cached) cached = (await read()) ?? empty();
            const s = cached;
            const now = Date.now();
            const dirty = new Set<keyof State>();
            // Reads are much more frequent than writes. Only scan once the
            // earliest retained entry may actually have expired.
            if (now > checkAfter) {
                checkAfter = Infinity;
                for (const [k, v] of Object.entries(s.requests)) {
                    const expiry = v.at + (v.state === 'done' ? TTL : INFLIGHT_TTL);
                    if (now > expiry) {
                        delete s.requests[k]; dirty.add('requests');
                    } else checkAfter = Math.min(checkAfter, expiry);
                }
                const fresh = keptWith(s, Object.keys(s.bindings).filter(k => now - s.bindings[k]!.at <= TTL));
                for (const [k, v] of Object.entries(s.bindings)) {
                    if (!fresh.has(k)) {
                        delete s.bindings[k]; dirty.add('bindings');
                    } else if (v.at + TTL >= now) checkAfter = Math.min(checkAfter, v.at + TTL);
                }
                for (const [k, at] of Object.entries(s.cancelled)) {
                    if (now - at > TTL) {
                        delete s.cancelled[k]; dirty.add('cancelled');
                    } else checkAfter = Math.min(checkAfter, at + TTL);
                }
            }
            const result = fn(s, dirty);
            if (dirty.size) {
                checkAfter = Math.min(checkAfter, now + TTL);
                if (dirty.has('requests') && Object.keys(s.requests).length > 200) {
                    const entries = Object.entries(s.requests).reverse().sort((a, b) => b[1].at - a[1].at);
                    let done = 0, inflight = 0;
                    for (const [k, entry] of entries) {
                        if (entry.state === 'done' ? ++done > 200 : ++inflight > INFLIGHT_CAP) delete s.requests[k];
                    }
                }
                if (dirty.has('bindings') && Object.keys(s.bindings).length > 200) {
                    // Several snapshots may share a clock tick. Their numeric ids are monotone.
                    const newest = Object.entries(s.bindings).sort((a, b) =>
                        b[1].at - a[1].at || Number(b[0]) - Number(a[0])).slice(0, 200).map(([k]) => k);
                    const kept = keptWith(s, newest);
                    for (const k of Object.keys(s.bindings)) if (!kept.has(k)) delete s.bindings[k];
                }
                try { await write(s, dirty); }
                catch (error) { cached = undefined; nextId = undefined; checkAfter = -Infinity; throw error; }
            }
            return result;
        });
        tail = work.catch(() => { });
        return work;
    };
    return {
        getResult: id => transaction(s => s.requests[id]),
        claim: id => transaction((s, dirty) => {
            const previous = s.requests[id];
            if (!previous) {
                s.requests[id] = { state: 'inflight', at: Date.now() };
                dirty.add('requests');
            }
            return previous;
        }),
        release: id => transaction((s, dirty) => {
            if (s.requests[id]?.state === 'inflight') {
                delete s.requests[id];
                dirty.add('requests');
            }
        }),
        markInFlight: id => transaction((s, dirty) => {
            s.requests[id] = { state: 'inflight', at: Date.now() };
            dirty.add('requests');
        }),
        saveResult: (id, outcome) => transaction((s, dirty) => {
            s.requests[id] = { state: 'done', at: Date.now(), outcome };
            dirty.add('requests');
        }),
        cancel: p => transaction((s, dirty) => {
            if (typeof p.operationId === 'string') {
                s.cancelled['op:' + p.operationId] = Date.now();
                dirty.add('cancelled');
            }
            if (typeof p.requestId === 'string') {
                s.cancelled['req:' + p.requestId] = Date.now();
                dirty.add('cancelled');
            }
            if (!p.operationId && !p.requestId && typeof p.generation === 'number' && p.generation > s.legacyGeneration) {
                s.legacyGeneration = p.generation;
                dirty.add('legacyGeneration');
            }
        }),
        isCancelled: (id, p) => transaction(s => !!s.cancelled['req:' + id] || !!s.cancelled['op:' + p.operationId] || (!p.operationId && typeof p.generation === 'number' && p.generation <= s.legacyGeneration)),
        hasSnapshot: (operationId,tabId,documentId) => transaction(s => Object.values(s.bindings).some(b => b.frames.some(f => f.operationId === operationId && (tabId === undefined || f.tabId === tabId) && (documentId === undefined || f.documentId === documentId)))),
        // Deciseconds since 2026 stay short in base 36 and still increase after session storage is cleared.
        // Reserve the high-water mark before exposing any id. A restart skips
        // the unused part of this block. Bindings and write claims still persist
        // individually before the caller receives a result.
        nextSnapshotId: () => transaction((s, dirty) => {
            const floor = Math.floor((Date.now() - SNAPSHOT_EPOCH_MS) / 100);
            const id = Math.max(nextId ?? (s.sequence >= LEGACY_SEQUENCE ? floor : s.sequence + 1), floor);
            if (id > s.sequence || s.sequence >= LEGACY_SEQUENCE) {
                s.sequence = id + 31;
                dirty.add('sequence');
            }
            nextId = id + 1;
            return id;
        }),
        bind: (id, frames, carried = []) => transaction((s, dirty) => {
            dirty.add('bindings');
            // A page reports what it carried; only snapshots of the very same frame and document qualify.
            const same = (f: Binding) => frames.some(g => g.operationId === f.operationId && g.tabId === f.tabId && g.frameId === f.frameId && g.documentId === f.documentId);
            const carries = [...new Set(carried)].filter(c => c !== id && s.bindings[c]?.frames.some(same));
            const bound = frames.map(({ operationId, tabId, frameId, documentId }) => ({ operationId, tabId, frameId, documentId }));
            s.bindings[id] = { at: Date.now(), frames: bound, ...(carries.length ? { carries } : {}) };
        }),
        binding: (id, frameId) => transaction(s => s.bindings[id]?.frames.find(f => f.frameId === frameId)),
    };
}
