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

export type SnapshotDeps = {
    api: ChromeApi;
    store: SessionStore;
    frames: { list(tabId: number): Promise<FrameInfo[]>; inject(tabId: number, frame: FrameInfo): Promise<unknown> };
    check: (req: Req, signal: AbortSignal) => Promise<void>;
    onPage: <T>(work: () => Promise<T>) => Promise<T>;
    hasFrameBudget: () => boolean;
    sendFrameSnapshot: (tabId: number, frame: FrameInfo, params: Record<string, unknown>) => Promise<FrameSnapRecord | undefined>;
    asError: (e: unknown) => ProtocolError;
    unanswered: (e: unknown) => boolean;
    errorPage: (url: string | undefined, executed: boolean) => ProtocolError;
    retry: (nextAttempt: number, deadline: number) => Promise<unknown>;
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
    const since = typeof p.since === 'number' ? p.since : undefined;
    if (since !== undefined && typeof p.query === 'string' && p.query.trim())
        throw new ProtocolError('INVALID_PARAMS', 'since reads what changed in the whole page; omit query.');
    // A slow subresource must not prevent reading an already available DOM.
    const snapshotId = await deps.store.nextSnapshotId(), results: FrameSnapRecord[] = [], errors: FrameError[] = [], bindings: FrameInfo[] = [], carried: number[] = [];
    const allFrames = (await deps.frames.list(tabId)).map(f => ({ ...f })).sort((a, b) => a.frameId - b.frameId);
    /** Why a frame is read in full although `since` was given, or undefined when it can be compared:
     * only the same document of this operation's tab, as the earlier snapshot read it, is. */
    const fullReason = async (f: FrameInfo): Promise<SinceReason | undefined> => {
        const earlier = await deps.store.binding(since!, f.frameId);
        if (!earlier || earlier.operationId !== String(p.operationId) || earlier.tabId !== tabId) return f.frameId === 0 ? 'unknown-snapshot' : 'not-in-snapshot';
        return earlier.documentId === f.documentId ? undefined : 'document-changed';
    };
    const frameOffset = Math.max(0, Number(p.frameOffset ?? 0));
    let used = 0, framesNextOffset: number | null = null;
    for (let index = frameOffset; index < allFrames.length; index++) {
        const f = allFrames[index]!;
        if (index - frameOffset >= 20) { framesNextOffset = index; break; }
        // Out of time after the first frame: hand back what was read; frameOffset reads on.
        if (index > frameOffset && !deps.hasFrameBudget()) { framesNextOffset = index; break; }
        await deps.check(req, signal);
        try {
            // Injection into a page blocked by a dialog never returns either.
            await deps.onPage(() => deps.frames.inject(tabId, f));
            const reason = since === undefined ? undefined : await fullReason(f);
            const { since: _since, ...rest } = p;
            const { carried: frameCarried, ...result } = (await deps.sendFrameSnapshot(tabId, f, {
                ...rest, snapshotId, frameId: f.frameId, maxChars: p.maxChars ?? (f.frameId === 0 ? 4000 : 1000),
                offset: p.offset ?? 0, elementOffset: p.elementOffset ?? 0,
                ...(since !== undefined && !reason ? { since } : {}),
            })) ?? {};
            // The page itself may no longer hold that snapshot (restored from the back/forward cache, or five newer ones).
            const frameSince = since === undefined || result?.diff ? undefined : { diff: false, reason: reason ?? 'expired' };
            const withDocument = { ...result, documentId: f.documentId, frameRef: `s${snapshotToken(snapshotId)}f${f.frameId}`, ...(frameSince ? { since: frameSince } : {}) };
            const length = jsonBytes(withDocument);
            if (length > SNAPSHOT_RESPONSE_BYTES) throw new ProtocolError('FRAME_UNAVAILABLE', 'The frame exceeded the snapshot response budget.');
            if (used + length > SNAPSHOT_RESPONSE_BYTES) { framesNextOffset = index; break; }
            results.push(withDocument); bindings.push(f); used += length;
            // Earlier snapshots whose refs this diff reported as still valid: the store keeps them as long as this one.
            if (Array.isArray(frameCarried)) carried.push(...frameCarried.filter((id: unknown): id is number => Number.isSafeInteger(id)));
        } catch (e) {
            if (signal.aborted || deps.asError(e).code === 'CANCELLED') throw e;
            if (f.frameId === 0 && f.errorOccurred) throw deps.errorPage(tab.url, false);
            // A top document that does not answer at all will not answer a second attempt either.
            if (f.frameId === 0 && deps.unanswered(e)) throw e;
            const error: FrameError = { frameId: f.frameId, url: clipText(f.url, 2048), code: 'FRAME_UNAVAILABLE', message: clipText(deps.asError(e).message, 500) };
            const errorSize = jsonBytes(error);
            if (used + errorSize > SNAPSHOT_RESPONSE_BYTES) { framesNextOffset = index; break; }
            errors.push(error); used += errorSize;
        }
    }
    if (frameOffset === 0 && !bindings.some(f => f.frameId === 0)) {
        if (tab.status === 'loading' && Date.now() < snapshotDeadline) {
            await interruptible(new Promise(r => setTimeout(r, 50)), signal);
            return deps.retry(snapshotAttempt, snapshotDeadline);
        }
        if (snapshotAttempt < 2) return deps.retry(snapshotAttempt + 1, snapshotDeadline);
        throw new ProtocolError('FRAME_UNAVAILABLE', 'The top document could not be read.', 'safe', { frameErrors: errors });
    }
    const live = await deps.frames.list(tabId);
    const current = await getTab(deps.api, tabId);
    if (bindings.some(f => !live.some(now => now.frameId === f.frameId && now.documentId === f.documentId)) || current.url !== tab.url || current.pendingUrl) {
        if (snapshotAttempt < 2) return deps.retry(snapshotAttempt + 1, snapshotDeadline);
        throw new ProtocolError('FRAME_UNAVAILABLE', 'Navigation changed the snapshot repeatedly. Wait for the expected page state and take a fresh snapshot.', 'safe');
    }
    await deps.store.bind(snapshotId, bindings.map(f => ({ ...f, tabId, operationId: String(p.operationId) })), carried);
    // A query answers for the whole page: a match in any frame clears every frame's "no match".
    const queryMatched = typeof p.query === 'string' && p.query.trim()
        // Totals count every match, not just the page returned (elementOffset/offset).
        ? results.some(f => (f.elementsTotal ?? f.elements?.length ?? 0) > 0 || (f.text?.totalChars ?? (f.text?.content ? 1 : 0)) > 0) : undefined;
    if (queryMatched) for (const f of results) if (Array.isArray(f.limits)) f.limits = f.limits.filter(l => l !== 'query-no-match');
    // The answer follows the top document (or the first frame of a later page of frames): compared with
    // the earlier snapshot, or read in full and saying why.
    const lead = results.find(f => f.frameId === 0) ?? results[0];
    const sinceInfo = since === undefined ? undefined : lead?.diff ? { snapshotId: since, diff: true } : { snapshotId: since, diff: false, reason: lead?.since?.reason ?? 'expired' };
    return {
        snapshotId, ...(queryMatched === undefined ? {} : { queryMatched }), ...(sinceInfo ? { since: sinceInfo } : {}), loading: current.status === 'loading',
        url: tab.url === undefined ? undefined : clipText(tab.url, 2048), title: tab.title === undefined ? undefined : clipText(tab.title, 256),
        tabId, frames: results, frameErrors: errors,
        framesOffset: frameOffset, framesTotal: allFrames.length, framesNextOffset, framesTruncated: framesNextOffset !== null,
        limits: [...(Number(tab.url?.length) > 2048 ? ['url-truncated'] : []), ...(Number(tab.title?.length) > 256 ? ['title-truncated'] : [])],
        note: sinceInfo?.diff ? DIFF_NOTE(since!) : (sinceInfo ? `since was ignored (${sinceInfo.reason}): this is a full snapshot. ` : '') + FULL_NOTE,
    };
}
type SinceReason = 'unknown-snapshot' | 'not-in-snapshot' | 'document-changed' | 'expired';
const FULL_NOTE = 'DOM element list, not the accessibility tree. After navigation, sorting, pagination, or rerender, wait for expected text then snapshot again and identify the target by name/href; never reuse an element index. Use frameOffset, elementOffset, or text offset to continue truncated results. Pass query to read only matching lines, rows and elements.';
const DIFF_NOTE = (since: number) => `Only changes since snapshot ${since} of this document: elements added or changed (marked change, with new refs; one that snapshot did not list counts as added), removed elements by their old ref, and text lines added (+) or removed (-). Refs you hold for unchanged elements still work. Continue with elementOffset or offset and the same since; a frame marked since.diff=false is read in full.`;
