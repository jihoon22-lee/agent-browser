import { ProtocolError, type Req } from '../protocol/envelope';
import type { SessionStore } from './dedupe';
import type { ChromeApi, FrameInfo } from './chrome-api';
import type { FrameError } from './frames';
import { snapshotToken } from '../content/refs';
import { clipText } from '../content/text';
import { getTab, interruptible } from './tabs';

const SNAPSHOT_RESPONSE_BYTES = 28_000;
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

type FrameSnapRecord = {
    frameId?: number;
    elementsTotal?: number;
    elements?: unknown[];
    text?: { totalChars?: number; content?: string };
    limits?: string[];
    diff?: unknown;
    since?: { diff: boolean; reason?: SinceReason };
    carried?: unknown;
    [key: string]: unknown;
};

export type LastSnapshotCache = Map<string, { snapshotId: number; documentId: string }>;

export type SnapshotDeps = {
    api: ChromeApi;
    store: SessionStore;
    frames: { list(tabId: number): Promise<FrameInfo[]>; installed(tabId: number, frame: FrameInfo): boolean; inject(tabId: number, frame: FrameInfo): Promise<unknown> };
    check: (req: Req, signal: AbortSignal) => Promise<void>;
    onPage: <T>(work: () => Promise<T>) => Promise<T>;
    hasFrameBudget: () => boolean;
    sendFrameSnapshot: (tabId: number, frame: FrameInfo, params: Record<string, unknown>) => Promise<FrameSnapRecord | undefined>;
    asError: (e: unknown) => ProtocolError;
    unanswered: (e: unknown) => boolean;
    errorPage: (url: string | undefined, executed: boolean) => ProtocolError;
    retry: (nextAttempt: number, deadline: number) => Promise<unknown>;
    lastSnapshots?: LastSnapshotCache;
    supplementAx?: (tabId: number, existingElements: Array<{ role?: string; name?: string }>) => Promise<unknown[]>;
};

export async function readSnapshot(
    deps: SnapshotDeps,
    tab: chrome.tabs.Tab,
    tabId: number,
    req: Req,
    signal: AbortSignal,
    snapshotAttempt: number,
    snapshotDeadline: number,
): Promise<unknown> {
    const p = req.params;
    const explicitSince = typeof p.since === 'number' ? p.since : undefined;
    if (explicitSince !== undefined && typeof p.query === 'string' && p.query.trim())
        throw new ProtocolError('INVALID_PARAMS', 'since reads what changed in the whole page; omit query.');
    // A slow subresource must not prevent reading an already available DOM.
    const [snapshotId, initialFrames] = await Promise.all([deps.store.nextSnapshotId(), deps.frames.list(tabId)]);
    const allFrames = initialFrames.map(f => ({ ...f })).sort((a, b) => a.frameId - b.frameId);
    const topInitial = allFrames.find(f => f.frameId === 0);
    const opKey = `${String(p.operationId ?? '')}:${tabId}`;
    const wantsAutoDelta = (p.scope === 'auto' || p.autoDelta === true) && p.full !== true && explicitSince === undefined
        && !(typeof p.query === 'string' && p.query.trim()) && !p.offset && !p.elementOffset && !p.frameOffset;
    const previousSnap = wantsAutoDelta && topInitial?.documentId ? deps.lastSnapshots?.get(opKey) : undefined;
    const autoSince = previousSnap && previousSnap.documentId === topInitial?.documentId ? previousSnap.snapshotId : undefined;
    const since = explicitSince ?? autoSince;
    const results: FrameSnapRecord[] = [], errors: FrameError[] = [], bindings: FrameInfo[] = [], carried: number[] = [];
    /** Why a frame is read in full although `since` was given, or undefined when it can be compared:
     * only the same document of this operation's tab, as the earlier snapshot read it, is. */
    const fullReason = async (f: FrameInfo): Promise<SinceReason | undefined> => {
        const earlier = await deps.store.binding(since!, f.frameId);
        if (!earlier || earlier.operationId !== String(p.operationId) || earlier.tabId !== tabId) return f.frameId === 0 ? 'unknown-snapshot' : 'not-in-snapshot';
        return earlier.documentId === f.documentId ? undefined : 'document-changed';
    };
    type Read = { frame: FrameInfo; size: number } & (
        { result: FrameSnapRecord; carried: number[] } | { error: FrameError }
    );
    const unavailable = (frame: FrameInfo, message: string): Read => {
        const error: FrameError = { frameId: frame.frameId, url: clipText(frame.url, 2048), code: 'FRAME_UNAVAILABLE', message: clipText(message, 500) };
        return { frame, error, size: jsonBytes(error) };
    };
    const read = async (f: FrameInfo): Promise<Read> => {
        await deps.check(req, signal);
        try {
            // Injection into a page blocked by a dialog never returns either.
            if (!deps.frames.installed(tabId,f)) await deps.onPage(() => deps.frames.inject(tabId, f));
            const reason = since === undefined ? undefined : await fullReason(f);
            const { since: _since, ...rest } = p;
            const { carried: frameCarried, ...result } = (await deps.sendFrameSnapshot(tabId, f, {
                ...rest, snapshotId, frameId: f.frameId, maxChars: p.maxChars ?? (f.frameId === 0 ? 4000 : 1000),
                offset: p.offset ?? 0, elementOffset: p.elementOffset ?? 0,
                ...(since !== undefined && !reason ? { since } : {}),
            })) ?? {};
            // The page itself may no longer hold that snapshot (restored from the back/forward cache, or five newer ones).
            const frameSince = since === undefined || result?.diff ? undefined : { diff: false, reason: reason ?? 'expired' };
            const withDocument = { ...result, frameId: f.frameId, documentId: f.documentId, frameRef: `s${snapshotToken(snapshotId)}f${f.frameId}`, ...(frameSince ? { since: frameSince } : {}) };
            const length = jsonBytes(withDocument);
            if (length > SNAPSHOT_RESPONSE_BYTES) throw new ProtocolError('FRAME_UNAVAILABLE', 'The frame exceeded the snapshot response budget.');
            return {
                frame: f, result: withDocument, size: length,
                carried: Array.isArray(frameCarried) ? frameCarried.filter((id: unknown): id is number => Number.isSafeInteger(id)) : [],
            };
        } catch (e) {
            if (signal.aborted || deps.asError(e).code === 'CANCELLED') throw e;
            if (f.frameId === 0 && f.errorOccurred) throw deps.errorPage(tab.url, false);
            // A top document that does not answer at all will not answer a second attempt either.
            if (f.frameId === 0 && deps.unanswered(e)) throw e;
            return unavailable(f, deps.asError(e).message);
        }
    };
    const frameOffset = Math.max(0, Number(p.frameOffset ?? 0));
    const reads: Read[] = [];
    let used = 0, framesNextOffset: number | null = null;
    for (let index = frameOffset; index < allFrames.length; index++) {
        if (reads.length >= 20 || (reads.length > 0 && !deps.hasFrameBudget())) { framesNextOffset = index; break; }
        const item = await read(allFrames[index]!);
        if (used + item.size > SNAPSHOT_RESPONSE_BYTES) { framesNextOffset = index; break; }
        reads.push(item);
        used += item.size;
    }
    if (frameOffset === 0 && !reads.some(r => r.frame.frameId === 0 && 'result' in r)) {
        if (tab.status === 'loading' && Date.now() < snapshotDeadline) {
            await interruptible(new Promise(r => setTimeout(r, 50)), signal);
            return deps.retry(snapshotAttempt, snapshotDeadline);
        }
        if (snapshotAttempt < 2) return deps.retry(snapshotAttempt + 1, snapshotDeadline);
        throw new ProtocolError('FRAME_UNAVAILABLE', 'The top document could not be read.', 'safe', {
            frameErrors: reads.flatMap(r => 'error' in r ? [r.error] : []),
        });
    }
    const top = allFrames.find(f => f.frameId === 0);
    const validate = async () => {
        const live = new Map((await deps.frames.list(tabId)).map(f => [f.frameId, { ...f }]));
        const current = await getTab(deps.api, tabId);
        const topChanged = (top && live.get(0)?.documentId !== top.documentId) || current.url !== tab.url || !!current.pendingUrl;
        return { live, current, topChanged };
    };
    let checked = await validate();
    if (!checked.topChanged) {
        // Keep stable frames. A child can navigate during injection or while a sibling is
        // being read. Try its new document once and revalidate the whole set before binding.
        let retried = false;
        for (const [index, item] of reads.entries()) {
            const next = checked.live.get(item.frame.frameId);
            if (!next || next.frameId === 0 || next.documentId === item.frame.documentId) continue;
            if (!deps.hasFrameBudget() || Date.now() >= snapshotDeadline) break;
            reads[index] = await read(next);
            retried = true;
        }
        if (retried) checked = await validate();
    }
    if (checked.topChanged) {
        if (snapshotAttempt < 2) return deps.retry(snapshotAttempt + 1, snapshotDeadline);
        throw new ProtocolError('FRAME_UNAVAILABLE', 'Navigation changed the snapshot repeatedly. Wait for the expected page state and take a fresh snapshot.', 'safe');
    }
    const { live, current } = checked;
    // The replacement's size can differ. Publish only the bindings and carried
    // refs for the actual page of results, never the discarded first attempt.
    used = 0;
    for (const [index, original] of reads.entries()) {
        const frame = original.frame;
        const item = 'result' in original && live.get(frame.frameId)?.documentId !== frame.documentId
            ? unavailable(frame, 'Subframe document changed during snapshot.') : original;
        if (used + item.size > SNAPSHOT_RESPONSE_BYTES) { framesNextOffset = frameOffset + index; break; }
        used += item.size;
        if ('error' in item) errors.push(item.error);
        else {
            results.push(item.result);
            bindings.push(frame);
            carried.push(...item.carried);
        }
    }
    await deps.store.bind(snapshotId, bindings.map(f => ({ ...f, tabId, operationId: String(p.operationId) })), carried);
    const boundTop = bindings.find(f => f.frameId === 0);
    if (deps.lastSnapshots && boundTop?.documentId && p.includeText !== false && !(typeof p.query === 'string' && p.query.trim())) {
        deps.lastSnapshots.set(opKey, { snapshotId, documentId: boundTop.documentId });
        if (deps.lastSnapshots.size > 64) {
            const oldest = deps.lastSnapshots.keys().next().value;
            if (oldest !== undefined) deps.lastSnapshots.delete(oldest);
        }
    }
    // A query answers for the whole page: a match in any frame clears every frame's "no match".
    const queryMatched = typeof p.query === 'string' && p.query.trim()
        // Totals count every match, not just the page returned (elementOffset/offset).
        ? results.some(f => (f.elementsTotal ?? f.elements?.length ?? 0) > 0 || (f.text?.totalChars ?? (f.text?.content ? 1 : 0)) > 0) : undefined;
    if (queryMatched) for (const f of results) if (Array.isArray(f.limits)) f.limits = f.limits.filter(l => l !== 'query-no-match');
    // The answer follows the top document (or the first frame of a later page of frames): compared with
    // the earlier snapshot, or read in full and saying why.
    const lead = results.find(f => f.frameId === 0) ?? results[0];
    if (lead && deps.supplementAx && (p.axHybrid === true || p.scope === 'auto') && !p.query && since === undefined) {
        const existing = Array.isArray(lead.elements) ? (lead.elements as Array<{ role?: string; name?: string }>) : [];
        const axExtras = await deps.supplementAx(tabId, existing).catch(() => []);
        if (axExtras.length > 0) lead.axControls = axExtras;
    }
    const autoDeltaApplied = autoSince !== undefined && Boolean(lead?.diff);
    const sinceInfo = since === undefined ? undefined : lead?.diff ? { snapshotId: since, diff: true } : (explicitSince !== undefined ? { snapshotId: since, diff: false, reason: lead?.since?.reason ?? 'expired' } : undefined);
    return {
        snapshotId, ...(lead?.scope ? { scope: lead.scope } : {}), ...(queryMatched === undefined ? {} : { queryMatched }), ...(sinceInfo ? { since: sinceInfo } : {}), ...(autoDeltaApplied ? { autoDelta: true } : {}), loading: current.status === 'loading',
        url: tab.url === undefined ? undefined : clipText(tab.url, 2048), title: tab.title === undefined ? undefined : clipText(tab.title, 256),
        tabId, frames: results, frameErrors: errors,
        framesOffset: frameOffset, framesTotal: allFrames.length, framesNextOffset, framesTruncated: framesNextOffset !== null,
        limits: [...(Number(tab.url?.length) > 2048 ? ['url-truncated'] : []), ...(Number(tab.title?.length) > 256 ? ['title-truncated'] : [])],
        note: sinceInfo?.diff ? DIFF_NOTE(since!) : (sinceInfo ? `since was ignored (${sinceInfo.reason}): this is a full snapshot. ` : '') + FULL_NOTE,
    };
}
type SinceReason = 'unknown-snapshot' | 'not-in-snapshot' | 'document-changed' | 'expired';
const FULL_NOTE = 'DOM refs. After page changes use fresh refs or find by name, never guess indices. query filters; continue via frameOffset, elementOffset or text offset.';
const DIFF_NOTE = (since: number) => `Only changes since snapshot ${since} of this document. Unseen counts as added; unchanged refs still work. Text +/-; continue with the same since and offsets. since.diff=false means a full frame.`;
