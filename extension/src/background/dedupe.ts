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
export function chromeSessionStore(): SessionStore {
    const sections = Object.keys(empty()) as (keyof State)[];
    const key = (section: keyof State) => KEY + '.' + section;
    let migrating = false;
    return storeOver(async () => {
        const items = await chrome.storage.session.get([KEY, ...sections.map(key)]);
        const previous = items[KEY] as State | undefined;
        migrating = !!previous;
        if (previous) return previous;
        const state = empty();
        for (const section of sections) {
            const value = items[key(section)];
            if (value !== undefined) Object.assign(state, { [section]: value });
        }
        return state;
    }, async (state, dirty) => {
        // Move a previous worker's ledger and its first update together. A failed
        // set leaves the old claims intact, with no gap where a write can replay.
        const updates: Record<string, unknown> = migrating ? { [KEY]: null } : {};
        for (const section of migrating ? sections : dirty) updates[key(section)] = state[section];
        await chrome.storage.session.set(updates);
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
    let cached: State | undefined, nextId: number | undefined;
    const transaction = <T>(fn: (s: State, dirty: Set<keyof State>) => T): Promise<T> => {
        const work = tail.then(async () => {
            if (!cached) cached = (await read()) ?? empty();
            const s = cached;
            const now = Date.now();
            const dirty = new Set<keyof State>();
            let doneCount = 0, inflightCount = 0;
            for (const [k, v] of Object.entries(s.requests)) {
                if ((v.state === 'done' && now - v.at > TTL) || (v.state === 'inflight' && now - v.at > INFLIGHT_TTL)) {
                    delete s.requests[k]; dirty.add('requests');
                } else if (v.state === 'done') doneCount++;
                else inflightCount++;
            }
            let bindingCount = 0;
            const fresh = keptWith(s, Object.keys(s.bindings).filter(k => now - s.bindings[k]!.at <= TTL));
            for (const k of Object.keys(s.bindings)) {
                if (!fresh.has(k)) {
                    delete s.bindings[k]; dirty.add('bindings');
                } else bindingCount++;
            }
            for (const [k, v] of Object.entries(s.cancelled))
                if (now - v > TTL) {
                    delete s.cancelled[k]; dirty.add('cancelled');
                }
            const result = fn(s, dirty);
            if (dirty.size) {
                // Recount only when the mutation may have pushed counts over the eviction cap.
                if (dirty.has('requests') && doneCount >= 200) {
                    const done = Object.entries(s.requests).filter(([, e]) => e.state === 'done').sort((a, b) => b[1].at - a[1].at);
                    for (const [k] of done.slice(200)) delete s.requests[k];
                }
                if (dirty.has('requests') && inflightCount >= INFLIGHT_CAP) {
                    const inflight = Object.entries(s.requests).filter(([, e]) => e.state === 'inflight').sort((a, b) => b[1].at - a[1].at);
                    for (const [k] of inflight.slice(INFLIGHT_CAP)) delete s.requests[k];
                }
                if (dirty.has('bindings') && bindingCount >= 200) {
                    const newest = Object.entries(s.bindings).sort((a, b) => b[1].at - a[1].at).slice(0, 200).map(([k]) => k);
                    const kept = keptWith(s, newest);
                    for (const k of Object.keys(s.bindings)) if (!kept.has(k)) delete s.bindings[k];
                }
                try { await write(s, dirty); }
                catch (error) { cached = undefined; nextId = undefined; throw error; }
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
            s.bindings[id] = { at: Date.now(), frames, ...(carries.length ? { carries } : {}) };
        }),
        binding: (id, frameId) => transaction(s => s.bindings[id]?.frames.find(f => f.frameId === frameId)),
    };
}
