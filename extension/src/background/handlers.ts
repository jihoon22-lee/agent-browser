import { NEEDS_PRECISE } from '../agents/capabilities';
import { frameSource } from '../protocol/overlay';
import type { InputRecovery } from './input-recovery';
import { advancedMethod, type AdvancedBrowser } from './advanced-browser';
import { isDebugKind } from './debug-reads';
import { watchesLateNavigation, type ActionResult } from './late-navigation';
import { ProtocolError, type Req, type RpcError } from '../protocol/envelope';
import type { SessionStore, Outcome } from './dedupe';
import type { ChromeApi, FrameInfo } from './chrome-api';
import { frameRouter } from './frames';
import { elementPicker } from './element-picker';
import { RefTable, snapshotToken } from '../content/refs';
import { clipText } from '../content/text';
import { getTab, describeTab, requireWeb, isWeb, loadedTab, aborted, interruptible } from './tabs';
import { readBookmarks } from './bookmarks';
import { trackCreatedTabs } from './tab-routing';
import type { ConfirmClicks } from '../protocol/confirm-clicks';
import { pageConditions, CONDITION_KEYS, FIELD_KEYS, pauseMs } from '../protocol/conditions';
import { readSnapshot, type LastSnapshotCache } from './snapshot-handler';
import { urlWait as runUrlWait, waitForConditions as runWaitForConditions } from './wait-handler';
import { forRecord } from './record-picture';
const WRITE = new Set(['browser.pointer', 'browser.dialog', 'browser.click', 'browser.upload', 'browser.fill', 'browser.select', 'browser.press', 'browser.scroll', 'browser.navigate', 'browser.tabs.create', 'browser.tabs.close', 'browser.downloads.savePdf', 'browser.webmcp.call']);
const CONTENT = new Set(['browser.replayCheck', 'browser.click', 'browser.upload', 'browser.fill', 'browser.select', 'browser.press', 'browser.scroll', 'browser.wait', 'browser.extract', 'browser.webmcp.list', 'browser.webmcp.call']);
/** How long a page's own WebMCP tool may run before its outcome is reported as unknown. */
const PAGE_TOOL_MS = 20_000;
/** How long a click or key press that changed nothing is watched for a script navigation. */
const LATE_NAVIGATION_MS = 1000;
const cancelled = () => new ProtocolError('CANCELLED', 'This browser command was stopped.');
/** The tab shows Chrome's own error page (unreachable host, refused connection): final, not a page still loading. */
const errorPage = (url: string | undefined, executed: boolean) => new ProtocolError('UNSUPPORTED_PAGE',
    'Chrome could not load this address and shows its own error page. Check the address or navigate elsewhere; another snapshot will not help.',
    'never', { errorPage: true, ...(url === undefined ? {} : { url: clipText(url, 2048) }), ...(executed ? { executed: true } : {}) });
const asError = (e: unknown) => e instanceof ProtocolError ? e : new ProtocolError('INTERNAL', String(e));
const unpack = (outcome: Outcome): unknown => { if (outcome.ok)
    return outcome.result; const e = outcome.error; throw new ProtocolError(e.code, e.message, e.retry, e.details); };
type Running = {
    req: Req;
    controller: AbortController;
    /** When this reply must be on its way so it reaches the Bridge before the Bridge stops waiting. */
    replyBy?: number;
    started: boolean;
    promise: Promise<unknown>;
    /** The action's confirmed result while only the late-navigation watch is still running. */
    confirmed?: unknown;
    frame?: FrameInfo;
    /** Top document before child-frame input, to distinguish navigation from iframe removal. */
    sourceTopDocument?: string;
};
/** Trusted input, when the user enabled it: decides per tab whether clicks and keys go through the debugger. */
export type TrustedHooks = { ensure(tabId: number): Promise<boolean>; screenshot(tabId: number): Promise<string>; stopping?(tabId:number):boolean };
/** The file of that name the person attached to the panel request now running, if any. */
export type AttachmentLookup = (name: string, panelRequestId: string | undefined) => Promise<{ name: string; mime: string; dataUrl: string } | undefined>;
const origin = (url: string | undefined) => { try { const value = url ? new URL(url).origin : "null"; return value === "null" ? undefined : value; } catch { return undefined; } };
const PAGE_REPLY_MS = 10_000;
/** Kept back from the Bridge's wait (replyWithinMs) so this reply reaches it first. After its page went
 * quiet, a click or key press still looks up to a second for the navigation it may have caused. */
const REPLY_MARGIN_MS = { read: 500, write: 1_500 };
/** A page given less than this had no fair chance to answer; its silence says nothing about a dialog. */
const FAIR_WAIT_MS = 1_000;
const UNRESPONSIVE = 'The page did not answer in time. Chrome may still be rendering a large page. A page dialog (alert, confirm or prompt) may be open: answer it in Chrome, then take a new browser_snapshot before repeating anything.';
const OUT_OF_TIME = 'The page did not answer before this request ran out of time. Take a new browser_snapshot before repeating anything.';
const OUT_OF_TIME_WRITE = 'No reply before this request ran out of time; the action may or may not have happened. Take a new browser_snapshot before repeating anything.';
/** Nothing reached the page: the request spent its time waiting (behind another write, or on Chrome). */
const spent = () => new ProtocolError('TIMEOUT', 'This request ran out of time before it reached the page; nothing was done. Take a new browser_snapshot before trying again.', 'safe', { reason: 'deadline' });
/** chrome.tabs.sendMessage found no receiver in the target document, so nothing ran there. */
const undelivered = (e: unknown) => /Receiving end does not exist/i.test(e instanceof Error ? e.message : String(e));
const unanswered = (e: unknown) => ['page-unresponsive', 'deadline'].includes(String((asError(e).details as { reason?: unknown } | undefined)?.reason));
/** Rejects when the content script has not replied within `ms`. The reply itself may still arrive later.
 * When `extend` returns true (e.g. a modal dialog is open), the deadline pauses until it clears. */
function answered<T>(work: Promise<T>, ms: number, write: boolean, extend?: () => boolean, signal?: AbortSignal): Promise<T> {
    const startedAt = Date.now();
    const fair = ms >= FAIR_WAIT_MS, reason = fair ? 'page-unresponsive' : 'deadline';
    return new Promise<T>((resolve, reject) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout>;
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
        const onAbort = () => {
            if (done) return;
            done = true;
            cleanup();
            reject(cancelled());
        };
        if (signal?.aborted) { done = true; reject(cancelled()); return; }
        signal?.addEventListener('abort', onAbort, { once: true });
        const onExpire = () => {
            if (done) return;
            if (extend?.()) {
                timer = setTimeout(onExpire, 1_000);
                return;
            }
            done = true;
            cleanup();
            reject(write
                ? new ProtocolError('EXECUTION_UNKNOWN', fair ? UNRESPONSIVE : OUT_OF_TIME_WRITE, 'unsafe', { reason, waitedMs: Date.now() - startedAt })
                : new ProtocolError('TIMEOUT', fair ? UNRESPONSIVE : OUT_OF_TIME, 'safe', { reason, waitedMs: Date.now() - startedAt }));
        };
        timer = setTimeout(onExpire, Math.max(0, ms));
        work.then(value => { if (!done) { done = true; cleanup(); resolve(value); } },
            error => { if (!done) { done = true; cleanup(); reject(error); } });
    });
}
/** Up to `ms`, cut to what is left before the Bridge stops waiting for this request. */
const within = (run: Running, ms: number) => run.replyBy === undefined ? ms : Math.min(ms, run.replyBy - Date.now());

/** The content script marks a click that changed nothing it could see. A tab the click opened, or a
 * navigation found afterwards, is an effect only the background knows about. */
function effective<T extends { verified?: Record<string, unknown> }>(result: T): T {
    if (!result?.verified?.noEffect) return result;
    const { noEffect: _none, ...verified } = result.verified;
    return { ...result, verified };
}
const withEffect = (result: ActionResult | undefined) => result?.verified?.noEffect && (result.verified.navigated || result.verified.urlChanged || result.verified.domChanged || result.openedTabs?.length) ? effective(result) : result;

/** The user's confirmation covers closing this tab only while it holds exactly the documents the
 * confirmed refusal named: a reloaded page or a new frame is a different question. */
function confirmsClose(confirmed: unknown, documents: FrameInfo[]): boolean {
    const answer = confirmed as { kind?: unknown; documents?: unknown } | null | undefined;
    if (answer?.kind !== 'closeUnsaved' || !Array.isArray(answer.documents)) return false;
    const named = new Set(answer.documents);
    return named.size === answer.documents.length && named.size === documents.length && documents.every(frame => named.has(frame.documentId));
}

export function createHandlers(api: ChromeApi, store: SessionStore, trusted?: TrustedHooks, attachment?: AttachmentLookup, advanced?:AdvancedBrowser, download?:{handle(p:Record<string,unknown>,signal:AbortSignal):Promise<unknown>;savePdf?(p:Record<string,unknown>,page:{title?:string;topDocument():Promise<string|undefined>},signal:AbortSignal,started:()=>void):Promise<unknown>},recovery?:InputRecovery,debugReads?:{handle(req:Req,signal:AbortSignal):Promise<unknown>;supplementAx?(tabId:number,existingElements:Array<{role?:string;name?:string}>):Promise<unknown[]>},webmcp?:()=>boolean,confirmClicks?:()=>ConfirmClicks) {
    const frames = frameRouter(api, store), running = new Map<string, Running>(), lastSnapshots: LastSnapshotCache = new Map();
    /** Every message to a page is bounded: a page blocked by alert/confirm/prompt answers nothing,
     * not even the injection or probe before a command. Once the time is spent it is not started. */
    const onPage = <T>(run: Running, work: () => Promise<T>, write = false, ms = PAGE_REPLY_MS, extend?: () => boolean): Promise<T> => {
        const left = within(run, ms);
        return left <= 0 ? Promise.reject(spent()) : answered(work(), left, write, extend, run.controller.signal);
    };
    const writes=new Map<number,Promise<unknown>>();
    /** A link click may still be committing the next document; read the page it produced. Wait for
     * the commit, then give subresources only a short grace: slow ads must not delay a readable DOM. */
    async function settled(tabId: number, ms: number, run: Running) {
        const signal = run.controller.signal;
        const deadline = Date.now() + within(run, Math.min(ms, 6000));
        let committedAt: number | undefined;
        while (Date.now() < deadline) {
            const tab = await getTab(api, tabId);
            if (tab.status === 'complete' && !tab.pendingUrl) return;
            const topFrame = !tab.pendingUrl ? (await api.listFrames(tabId).catch(() => [] as FrameInfo[])).find(f => f.frameId === 0) : undefined;
            if (topFrame) {
                if (frames.installed(tabId, topFrame)) {
                    const remaining = deadline - Date.now();
                    if (remaining <= 0) return;
                    const probe = await onPage(run, () => api.sendToFrame(tabId, topFrame, { kind: 'ready-state' }), false, Math.min(200, remaining))
                        .catch(() => { aborted(signal); return undefined; }) as { readyState?: unknown } | undefined;
                    // An unresponsive frame must not accumulate outstanding readiness messages.
                    if (!probe) return;
                    if (probe?.readyState === 'interactive' || probe?.readyState === 'complete') return;
                }
                committedAt ??= Date.now();
                if (Date.now() - committedAt >= 1500) return;
            } else committedAt = undefined;
            await interruptible(new Promise(r => setTimeout(r, Math.min(100, deadline - Date.now()))), signal);
        }
    }
    /** Hard navigation destroys the document before it can reply. A replaced document right after
     * a dispatched click or key press is that navigation, not an unknown outcome. */
    async function navigatedAway(tabId: number, frame: FrameInfo, sourceTopDocument?: string) {
        const deadline = Date.now() + 1000;
        while (Date.now() < deadline) {
            const tab = await api.tabsGet(tabId).catch(() => undefined);
            if (!tab) return false;
            const documents = await api.listFrames(tabId).catch(() => [] as FrameInfo[]);
            const live = documents.find(f => f.frameId === frame.frameId), top = documents.find(f => f.frameId === 0);
            // A subframe can vanish for unrelated reasons (rerender, closed ad slot); only a replaced
            // document, a missing top frame mid-commit, or a pending tab URL is evidence of navigation.
            if (tab.pendingUrl || (sourceTopDocument && top && top.documentId !== sourceTopDocument)
                || (live ? live.documentId !== frame.documentId : frame.frameId === 0)) return true;
            await new Promise(r => setTimeout(r, 100));
        }
        return false;
    }
    async function check(req: Req, signal: AbortSignal) {
        aborted(signal);
        if (await store.isCancelled(req.id, req.params))
            throw cancelled();
        aborted(signal);
    }
    async function send(tabId: number, frame: FrameInfo, method: string, params: Record<string, unknown>, run: Running) {
        await check(run.req, run.controller.signal);
        const tracksTabs = ['browser.click','browser.press'].includes(run.req.method);
        const mayNavigate = tracksTabs || ['browser.upload', 'browser.select', 'browser.fill'].includes(run.req.method);
        const inputState = async (before: boolean) => {
            try {
                const value = await interruptible(onPage(run, () => api.sendToFrame(tabId,frame,{kind:'input-state'})),run.controller.signal) as { document?: unknown; epoch?: unknown } | undefined;
                return typeof value?.document === 'string' && Number.isSafeInteger(value?.epoch)
                    ? `${value.document}:${value.epoch}` : null;
            } catch (error) {
                aborted(run.controller.signal);
                // Nothing is sent yet: a page that cannot answer this probe would not run the input either.
                if (before && unanswered(error)) throw error;
                return null;
            }
        };
        const inputBefore = tracksTabs ? await inputState(true) : null;
        const startUrl = tracksTabs ? (await api.tabsGet(tabId).catch(() => undefined))?.url : undefined;
        if (mayNavigate && frame.frameId !== 0)
            run.sourceTopDocument=(await interruptible(frames.list(tabId),run.controller.signal)).find(f=>f.frameId===0)?.documentId;
        // Off by default: only an enabled, attached debugger turns the content command into trusted input.
        if ((tracksTabs || (advanced?.enabled() && WRITE.has(run.req.method))) && (frame.frameId === 0 || advanced?.enabled()) && trusted && await trusted.ensure(tabId).catch(() => false)) params = { ...params, trusted: true, ...(advanced?.enabled()?{trustedFrames:true}:{}) };
        await check(run.req, run.controller.signal);
        const own = Math.max(0, Number(params.timeoutMs) || 0, Number(params.settleMs) || 0, Number((params.waitFor as { timeoutMs?: unknown } | undefined)?.timeoutMs) || 0);
        // A write sent without the time to hear back would run unseen; keep it unsent instead.
        if (WRITE.has(run.req.method) && within(run, own + PAGE_REPLY_MS) < FAIR_WAIT_MS) throw spent();
        if (WRITE.has(run.req.method)) { advanced?.clear(typeof run.req.params.operationId === 'string' ? run.req.params.operationId : undefined); run.started = true; }
        const dispatchTime = Date.now();
        const tabs = tracksTabs ? trackCreatedTabs(api,tabId,frame.frameId,run.controller.signal) : undefined;
        let response: { ok?: boolean; result?: ActionResult; error?: RpcError; frameHit?: number } | undefined;
        run.frame=frame;
        try {
            // A page blocked by alert/confirm/prompt never answers. Give up after the request's own wait
            // budget plus 10 seconds, or sooner if the Bridge stops waiting first, and say so.
            // While an advanced modal dialog is tracked on this tab, keep the underlying work alive
            // so the debugger stays attached until browser_dialog responds.
            const extendForDialog = WRITE.has(run.req.method) && advanced ? () => !!advanced.pending(tabId) : undefined;
            // Full top-frame snapshots on freshly mutated 10k-row pages can face a ~10-12s browser
            // compositor stall on Windows before the renderer answers IPC; use the Bridge's full
            // replyWithinMs budget (minus read margin) when available.
            const replyLimit = method === "snapshot" && frame.frameId === 0 && run.replyBy !== undefined
                ? Math.max(own + PAGE_REPLY_MS, run.replyBy - Date.now())
                : own + PAGE_REPLY_MS;
            const work=()=>onPage(run, () => api.sendToFrame(tabId, frame, { kind: 'cmd', method, params: { ...params, requestId: run.req.id } }), WRITE.has(run.req.method), replyLimit, extendForDialog);
            if (method === "snapshot") {
                // A fresh worker does not assume a receiver. If a known receiver
                // vanished, retry only this undelivered, document-bound read.
                response = await interruptible(work().catch(async error => {
                    if (error instanceof ProtocolError || !undelivered(error)) throw error;
                    await check(run.req,run.controller.signal);
                    await onPage(run, () => frames.inject(tabId, frame));
                    await check(run.req,run.controller.signal);
                    return work();
                }),run.controller.signal);
            } else response = await interruptible(WRITE.has(run.req.method) && advanced ? advanced.race(run.req,work) : work(), run.controller.signal);
        }
        catch (e) {
            tabs?.dispose();
            if (e instanceof ProtocolError && e.code !== 'EXECUTION_UNKNOWN' && e.code !== 'TIMEOUT')
                throw e;
            // Chrome found no listener in that document: the command was never delivered, so a
            // navigation seen now was not caused by it (a lost reply after delivery is a different error).
            if (!(e instanceof ProtocolError) && undelivered(e))
                throw new ProtocolError('STALE_ELEMENT', 'The page changed before the command reached it; nothing was done. Take a fresh snapshot.', 'safe', { executed: false });
            // An upload, select or fill change handler may submit or navigate too.
            if (mayNavigate && await navigatedAway(tabId, frame, run.sourceTopDocument))
                return { executed: true, verified: { navigated: true, urlChanged: true } };
            if (e instanceof ProtocolError)
                throw e;
            if (WRITE.has(run.req.method))
                throw new ProtocolError('EXECUTION_UNKNOWN', 'The document stopped replying after the command was sent. Take a snapshot before retrying.', 'unsafe');
            throw new ProtocolError('STALE_ELEMENT', 'The frame stopped replying. Take a fresh snapshot.');
        }
        if (!response?.ok) {
            tabs?.dispose();
            const e = response?.error as RpcError | undefined;
            if (e) {
                const enriched = await enrichIframeOverlay(e, tabId, frame, run, response?.frameHit);
                throw new ProtocolError(enriched.code, enriched.message, enriched.retry, enriched.details);
            }
            throw new ProtocolError('INTERNAL', 'Invalid content response.');
        }
        const stripInternal = (value: ActionResult | undefined): ActionResult | undefined => {
            if (!value) return value;
            const { observedMs: _o, quietChanged: _q, ...clean } = value;
            return clean;
        };
        if(response?.result?.verified?.dialogPending||response?.result?.verified?.incomplete||response?.result?.verified?.inputRecoveryRequired){tabs?.dispose();return stripInternal(response.result);}
        if (tabs) {
            // Only Chrome lifecycle metadata may claim a new tab; content replies
            // cannot nominate arbitrary user tabs as an action's descendants.
            const rawObserved = typeof response.result?.observedMs === 'number' && Number.isFinite(response.result.observedMs) ? response.result.observedMs : undefined;
            const {openedTabs:_ignored,openedTabWarnings:_warnings,observedMs:_obs,...result} = response.result ?? {};
            const graceMs = rawObserved !== undefined ? Math.max(0, 100 - rawObserved) : 100;
            const finishStart = Date.now();
            const children = await tabs.finish(graceMs);
            const finishElapsed = Math.max(0, Date.now() - finishStart);
            if (children.openedTabs?.length) {
                // Check through the entire observation/load interval, even after
                // the action response. A user action in this frame is ambiguous.
                const inputAfter = await inputState(false);
                aborted(run.controller.signal);
                if (!inputBefore || inputBefore !== inputAfter) return stripInternal({...effective(result),openedTabWarnings:[
                    ...(children.openedTabWarnings ?? []),
                    ...children.openedTabs.map(tab => ({tabId:tab.tabId,reason:inputBefore && inputAfter ? 'user-intervention' : 'source-unavailable'})),
                ]});
            }
            const confirmed = children.openedTabs?.length ? {...effective(result),...children} : {...result,...children};
            if (tracksTabs) run.confirmed = stripInternal(confirmed);
            const observedPostDelivery = rawObserved !== undefined ? rawObserved + finishElapsed : undefined;
            return run.req.params.waitFor ? stripInternal(confirmed) : lateNavigation(tabId, startUrl, confirmed, run.controller.signal, method === "click" ? dispatchTime : undefined, observedPostDelivery).then(r => stripInternal(withEffect(r)));
        }
        return run.req.params.waitFor ? stripInternal(response.result) : lateNavigation(tabId, startUrl, response.result, run.controller.signal).then(r => stripInternal(withEffect(r)));
    }
    /** The original src can now belong to a sibling. Check the actual hit in the
     * parent and the child's place among its siblings on both sides of the read. */
    async function enrichIframeOverlay(error: RpcError, tabId: number, parent: FrameInfo, run: Running, frameHit?: number): Promise<RpcError> {
        if (error.code !== 'ELEMENT_NOT_INTERACTABLE' || run.controller.signal.aborted || frameHit === undefined) return error;
        const details = error.details as Record<string, unknown> | undefined;
        const cover = details?.coveredBy as Record<string, unknown> | undefined;
        if (!cover || (Array.isArray(cover.controls) && cover.controls.length)) return error;
        const src = typeof cover.iframeSrc === 'string' ? frameSource(cover.iframeSrc) : undefined;
        const place = (frame: FrameInfo, hit?: number): Promise<number> => onPage(run,
            () => api.sendToFrame(tabId, frame, { kind: 'overlay-place', frameHit: hit }), false, 1500);
        const currentChild = async (index: number, expected?: FrameInfo) => {
            const live = await onPage(run, () => frames.list(tabId), false, 1500);
            if (!live.some(f => f.frameId === parent.frameId && f.documentId === parent.documentId)) return;
            const matches = live.filter(f => f.parentFrameId === parent.frameId &&
                (src ? frameSource(f.url) === src : isWeb(f.url) || f.url === 'about:blank' || f.url === 'about:srcdoc'));
            if (src && matches.length !== 1) return;
            if (expected) {
                const same = matches.find(f => f.frameId === expected.frameId && f.documentId === expected.documentId);
                if (same && !same.errorOccurred && await place(same) === index && await place(parent, frameHit) === index) return same;
                return;
            }
            // A single candidate may need injection. For pages with many children,
            // ask only existing receivers for their position, in bounded groups.
            const single = matches.length === 1 ? matches[0] : undefined;
            if (single && !single.errorOccurred && !frames.installed(tabId, single))
                await onPage(run, () => frames.inject(tabId, single), false, 1500);
            const receivers = matches.filter(f => !f.errorOccurred && frames.installed(tabId, f));
            let found: FrameInfo | undefined;
            for (let offset = 0; offset < receivers.length; offset += 16) {
                const group = receivers.slice(offset, offset + 16);
                const positions = await Promise.all(group.map(f => place(f)));
                for (const [i, frame] of group.entries()) {
                    if (positions[i] !== index) continue;
                    if (found) return;
                    found = frame;
                }
            }
            return found;
        };
        try {
            const index = await place(parent, frameHit);
            if (!Number.isSafeInteger(index) || index < 0) return error;
            const child = await currentChild(index);
            if (!child) return error;
            const snapshotId = await store.nextSnapshotId();
            const operationId = String(run.req.params.operationId);
            const snap = await onPage(run, () => api.sendToFrame(tabId, child, {
                kind: 'cmd', method: 'snapshot', overlay: true, overlayIndex: index,
                params: { operationId, generation: run.req.params.generation, requestId: run.req.id, snapshotId,
                    frameId: child.frameId, includeText: false, maxChars: 200, maxElements: 48, offset: 0 },
            }), false, 1500);
            if (!snap?.ok || !Array.isArray(snap.result?.elements)) return error;
            const elements: {ref: string; role: string; name: string; disabled?: boolean}[] = snap.result.elements;
            const frameRef = `s${snapshotToken(snapshotId)}f${child.frameId}`;
            const controls = elements.filter(el => {
                const parsed = typeof el?.ref === 'string' && RefTable.parse(el.ref);
                return parsed && parsed.snapshotId === snapshotId && parsed.frameId === child.frameId
                    && !el.disabled && ['button', 'clickable', 'link'].includes(el.role);
            }).sort((a, b) => Number(b.role === 'button') - Number(a.role === 'button')).slice(0, 8)
                .map(({ref, role, name}) => ({ ref, role, name: name ?? '', frameId: child.frameId, frameRef }));
            if (!controls.length || !await currentChild(index, child)) return error;
            await check(run.req, run.controller.signal);
            await store.bind(snapshotId, [{ ...child, tabId, operationId }]);
            return {
                ...error,
                message: "Target is covered by an iframe. Inspect details.coveredBy.controls. Only dismiss if authorized. Do not assume consent. Then snapshot to verify the target.",
                details: { ...details, recovery: 'inspect-controls', coveredBy: { ...cover, controls } },
            };
        } catch {
            aborted(run.controller.signal);
            return error;
        }
    }
    /** A script may navigate a moment after the click's own observation window closed. Only a
     * reply that saw no change at all is checked, and only for this observable tab condition. */
    async function lateNavigation(tabId: number, startUrl: string | undefined, result: ActionResult | undefined, signal: AbortSignal, dispatchedAt?: number, observedPostDelivery?: number): Promise<ActionResult | undefined> {
        const verified = result?.verified;
        if (startUrl === undefined || !watchesLateNavigation(result)) return result;
        // Include the post-delivery DOM observation and new-tab grace in the click window.
        // Using observedPostDelivery applies accurately to both DOM and trusted clicks
        // without ever deducting debugger transit or time spent waiting on a page dialog.
        const overlap = observedPostDelivery !== undefined
            ? Math.min(500, Math.max(0, observedPostDelivery))
            : (dispatchedAt !== undefined && !verified?.trusted
                ? Math.min(500, Math.max(0, Date.now() - dispatchedAt)) : 0);
        const deadline = Date.now() + LATE_NAVIGATION_MS - overlap;
        let wake: (() => void) | undefined;
        let sawUpdate = false;
        const off = api.onTabUpdated((id, change, updated) => {
            if (id !== tabId) return;
            if (change.url || change.status === 'loading' || updated?.pendingUrl || (updated?.url && updated.url !== startUrl)) {
                sawUpdate = true;
                const fn = wake; wake = undefined; fn?.();
            }
        });
        try {
            while (!signal.aborted) {
                const tab = await api.tabsGet(tabId).catch(() => undefined);
                if (!tab) return result;
                if (tab.pendingUrl || tab.url !== startUrl) return { ...result, verified: { ...verified, urlChanged: true, navigated: true, lateNavigation: true } };
                if (sawUpdate) sawUpdate = false;
                // The action already ran: a cancel during this watch ends the watch, not the result.
                const left = deadline - Date.now();
                if (left <= 0) break;
                try {
                    await interruptible(new Promise<void>(resolve => {
                        let timer: ReturnType<typeof setTimeout> | undefined;
                        const done = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } if (wake === done) wake = undefined; resolve(); };
                        wake = done;
                        if (sawUpdate) { done(); return; }
                        timer = setTimeout(done, Math.min(left, 100));
                    }), signal);
                } catch { return result; }
            }
            return result;
        } finally {
            wake = undefined;
            off();
        }
    }
    async function requireSnapshot(p:Record<string,unknown>, tabId?:number, documentId?:string) {
        if (!(await store.hasSnapshot(String(p.operationId),tabId,documentId)))
            throw new ProtocolError('STALE_ELEMENT','Take a fresh browser_snapshot for this operation before writing.');
    }
    async function dispatch(run: Running, snapshotAttempt = 0, snapshotDeadline = Date.now()+2000): Promise<unknown> {
        const { req, controller } = run, p = req.params, signal = controller.signal;
        if (snapshotAttempt > 0) await check(req, signal);
        const expected = p.waitFor == null ? undefined : pageConditions(p.waitFor);
        if(expected && !['browser.click','browser.press'].includes(req.method))
            throw new ProtocolError('INVALID_PARAMS','waitFor is for click/press.');
        const extendedWait = req.method === "browser.wait" && ["ref","element","elementGone",...FIELD_KEYS].some(k => p[k] != null);
        if (extendedWait && p.refGone != null)
            throw new ProtocolError("INVALID_PARAMS","Wait for refGone separately from field or element checks.");
        if(req.method==='browser.wait'&&p.match==='all'&&p.refGone!==undefined)
            throw new ProtocolError('INVALID_PARAMS','match=all supports text, textGone and urlIncludes. Wait for refGone separately.');
        if(req.method==='browser.downloads'){
            if(!download)throw new ProtocolError('FORBIDDEN_METHOD','Downloads are not available here.');
            return download.handle(p,signal);
        }
        if (req.method.startsWith('browser.webmcp.') && !webmcp?.())
            throw new ProtocolError('FORBIDDEN_METHOD', 'Page WebMCP tools are an experimental setting that is off. Turn on page WebMCP tools in Settings.');
        if (req.method === 'browser.bookmarks') return readBookmarks(api.bookmarks,p);
        if (req.method === 'browser.tabs.list')
            return { tabs: (await api.tabsQuery(typeof p.windowId === 'number' ? {windowId:p.windowId} : {})).map(describeTab) };
        if (req.method === 'browser.windows.list')
            return {windows:(await api.windowsList?.() ?? []).map(w => ({windowId:w.id,focused:w.focused,state:w.state,type:w.type}))};
        if (req.method === 'browser.tabs.get') {
            const tab = await getTab(api, typeof p.tabId === 'number' ? p.tabId : undefined);
            return describeTab(tab);
        }
        if (req.method === 'browser.tabs.create') {
            const url = String(p.url ?? 'about:blank');
            if (url !== 'about:blank') requireWeb(url);
            const windowId = typeof p.windowId === 'number' ? p.windowId : typeof p.sourceTabId === 'number' ? (await getTab(api,p.sourceTabId)).windowId : undefined;
            await check(req, signal);
            run.started = true;
            const created = await api.tabsCreate({ url, active: false, ...(windowId === undefined ? {} : {windowId}) });
            if (!created.id)
                throw new ProtocolError('EXECUTION_UNKNOWN', 'Chrome did not return a new tab ID.', 'unsafe');
            try { return describeTab(await loadedTab(api, created.id, async () => { }, signal)); }
            catch (error) {
                // The tab exists: a slow page must not cost the operation its tab ID. Stop keeps its own outcome.
                if (signal.aborted || !(error instanceof ProtocolError) || error.code !== 'TIMEOUT') throw error;
                const current = await api.tabsGet(created.id).catch(() => undefined);
                if (!current?.id) throw error;
                return { ...describeTab(current), loadIncomplete: true, note: 'The tab is still loading after 30 seconds. Wait for its content or take a snapshot before acting.' };
            }
        }
        const tab = await getTab(api, Number(p.tabId));
        if (req.method === 'browser.hitlCheck') {
            if (!tab.id || !tab.url || tab.pendingUrl)
                throw new ProtocolError('FRAME_UNAVAILABLE','현재 화면을 확인할 수 없습니다.');
            const top = (await interruptible(frames.list(tab.id), signal)).find(f => f.frameId === 0);
            if (!top?.documentId) throw new ProtocolError('FRAME_UNAVAILABLE', '작업 문서를 확인할 수 없습니다.');
            // A blank tab and Chrome's own pages take no script, and ask nothing of the user.
            if (!isWeb(tab.url)) return { tabId: tab.id, url: tab.url, documentId: top.documentId, signal: null, signedIn: false };
            await onPage(run, () => frames.inject(tab.id!, top));
            const res = await onPage(run, () => api.sendToFrame(tab.id!, top, { kind: 'hitl-check', expectedUrl: p.expectedUrl })) as { ok?: boolean; signal?: unknown; signedIn?: unknown } | null;
            if (!res?.ok || res.signal === undefined)
                throw new ProtocolError('FRAME_UNAVAILABLE','현재 화면 검사를 마치지 못했습니다.');
            return { tabId: tab.id, url: tab.url, documentId: top.documentId, signal: res.signal, signedIn: res.signedIn === true };
        }
        const goto = req.method === 'browser.navigate' && (p.action ?? 'goto') === 'goto';
        if(req.method==='browser.snapshot'&&(tab.pendingUrl||(!isWeb(tab.url)&&tab.status==='loading'))){
            if(Date.now()>=snapshotDeadline)
                throw new ProtocolError('FRAME_UNAVAILABLE','Navigation has not committed. Wait for the destination document before taking a snapshot.','safe');
            await interruptible(new Promise(r=>setTimeout(r,50)),signal);
            return dispatch(run,snapshotAttempt,snapshotDeadline);
        }
        const blankClose = req.method === 'browser.tabs.close' && tab.url === 'about:blank';
        if (!goto && !blankClose) requireWeb(tab.url);
        await check(req, signal);
        const tabId = tab.id!;
        // Chrome unloaded the tab to save memory (Memory Saver): no document is left to read. A read
        // reloads it once, as activating the tab would; a write is not run and asks for that snapshot.
        // Going to an address or reloading loads a page itself, so those run.
        const loadsPage = req.method === 'browser.navigate' && (goto || p.action === 'reload');
        if (tab.discarded && WRITE.has(req.method) && !loadsPage)
            throw new ProtocolError('STALE_ELEMENT', 'Chrome unloaded this tab to save memory, so its page is gone. Take a fresh browser_snapshot (it reloads the tab) before acting.', 'safe', { executed: false });
        if (tab.discarded && !WRITE.has(req.method)) {
            if ((await loadedTab(api, tabId, () => api.tabsReload(tabId), signal, true)).discarded)
                throw new ProtocolError('FRAME_UNAVAILABLE', 'Chrome did not reload this unloaded tab. Activate it in Chrome, then take a snapshot.', 'safe');
            return dispatch(run, snapshotAttempt, snapshotDeadline);
        }
        if(WRITE.has(req.method)&&req.method!=='browser.dialog'){if(goto)await recovery?.assertWritable(tabId,true);else await recovery?.assertWritable(tabId);if(trusted?.stopping?.(tabId))throw new ProtocolError('BROWSER_BUSY','The previous debugger session is still stopping. Inspect the page manually.');}
        if(WRITE.has(req.method)&&req.method!=='browser.dialog'&&advanced?.busy(tabId))throw new ProtocolError('BROWSER_BUSY','The previous input is still settling. Observe before another action.','safe');
        if(advanced?.pending(tabId)&&req.method!=='browser.dialog'){
            // A dialog whose debugger detached sends no closed event. Reading the page is the way
            // back: a write is never let through on the strength of this probe alone.
            const recovered=!WRITE.has(req.method)&&await interruptible(advanced.recover(tabId),signal);
            if(!recovered)throw advanced.pending(tabId)?.detached
                ? new ProtocolError('BROWSER_BUSY','A browser dialog was open when the debugger detached. Respond in Chrome if it is still open, then take a snapshot before another action.','safe')
                : new ProtocolError('BROWSER_BUSY','A browser dialog is open. Use browser_dialog or respond in Chrome first.');
        }
        // savePdf prints this page through Chrome's debugger and saves it with Chrome's downloads.
        if (req.method === 'browser.downloads.savePdf') {
            if (!advanced?.enabled() || !download?.savePdf) throw new ProtocolError('FORBIDDEN_METHOD', NEEDS_PRECISE);
            const topDocument = async () => (await api.listFrames(tabId).catch(() => [] as FrameInfo[])).find(f => f.frameId === 0)?.documentId;
            return download.savePdf(p, { title: tab.title, topDocument }, signal, () => { run.started = true; });
        }
        const advancedCapture=advanced?.enabled()&&req.method==='browser.screenshot'&&await trusted?.ensure(tabId).catch(()=>false);
        if(advancedMethod(req.method,p,!!advancedCapture)) {
          if(!advanced?.enabled())throw new ProtocolError('FORBIDDEN_METHOD',NEEDS_PRECISE);
          return advanced.handle(req,signal,()=>{run.started=true;});
        }
        // Console, network and accessibility come from Chrome's debugger, not from the page.
        if (req.method === 'browser.extract' && isDebugKind(p.kind)) {
            if (!debugReads) throw new ProtocolError('FORBIDDEN_METHOD', 'console, network and accessibility are not available here.');
            return debugReads.handle(req, signal);
        }

        if (req.method === 'browser.tabs.close') {
            const documents = (await frames.list(tabId)).map(frame => ({...frame}));
            const top = documents.find(f => f.frameId === 0);
            if (!top) throw new ProtocolError('FRAME_UNAVAILABLE', 'Cannot check the document before closing.');
            // Chrome's own blank or error page takes no script, so nobody can have typed into it. A page
            // that wrote into a blank tab does take one, and is checked like any other below.
            const untouchable = (blankClose || top.errorOccurred) && !await onPage(run, () => frames.inject(tabId, top)).then(() => true, error => { if (unanswered(error)) throw error; return false; });
            if (!untouchable && !blankClose) await requireSnapshot(p, tabId, top.documentId);
            // Edited input refuses the close. The Bridge may ask the user (mayConfirm): the refusal
            // then names the documents this check saw, and a re-run the user confirmed
            // (userConfirmed) tolerates edited input in exactly those documents. A frame that
            // could not be checked always refuses, and is never offered to the user.
            const confirmed = confirmsClose(p.userConfirmed, documents);
            const refusal = (offer = false) => new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'A frame has edited controls or cannot be checked; preserve the tab.', 'never',
                offer && p.mayConfirm === true ? {confirm: {kind: 'closeUnsaved', url: tab.url, documents: documents.map(frame => frame.documentId)}} : undefined);
            const checkClean = async (frame: FrameInfo): Promise<'clean' | 'edited'> => {
                const response = await interruptible(onPage(run, () => api.sendToFrame(tabId, frame, {kind:'cmd', method:'close-check', params:{...p,requestId:req.id}})), signal);
                if (response?.ok) return 'clean';
                if (response?.error?.code === 'ELEMENT_NOT_INTERACTABLE' && response.error.details?.unsavedInput === true) return 'edited';
                throw refusal();
            };
            /** Edited input the user did not confirm refuses, once every frame has answered. */
            const settle = async (results: ('clean' | 'edited')[]) => {
                if (confirmed || !results.includes('edited')) return;
                // With no one to ask, edited input is the refusal, as it always was.
                if (p.mayConfirm !== true) throw refusal();
                await checkDocuments();
                throw refusal(true);
            };
            const checkDocuments = async () => {
                const liveDocuments = await frames.list(tabId);
                if (liveDocuments.length !== documents.length || documents.some(frame => !liveDocuments.some(live => live.frameId === frame.frameId && live.documentId === frame.documentId)))
                    throw new ProtocolError('FRAME_UNAVAILABLE', 'A document changed during the close check. Preserve the tab and inspect a fresh snapshot.');
            };
            // Chrome's error page (unreachable host) cannot be injected and holds nothing a person
            // could have edited. Only that case is skipped: a failed navigation that left the old
            // document in place still injects and is checked like any frame.
            const checkable: FrameInfo[] = [], first: ('clean' | 'edited')[] = [];
            for (const frame of documents) {
                if (untouchable && frame === top) continue;
                try { await onPage(run, () => frames.inject(tabId, frame)); }
                catch (error) { if (frame.frameId !== 0 && frame.errorOccurred) continue; throw error; }
                checkable.push(frame);
                const result = await checkClean(frame);
                // With no one to ask, the first edited frame decides. Asking needs every frame checked.
                if (result === 'edited' && !confirmed && p.mayConfirm !== true) throw refusal();
                first.push(result);
            }
            await settle(first);
            await checkDocuments();
            let resolve!: (value: unknown) => void;
            const removed = new Promise(r => { resolve = r; });
            const off = api.onTabRemoved(id => { if (id === tabId) resolve({closed:true}); });
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                await check(req, signal);
                // Earlier frames can become dirty while later frames are injected
                // and checked without changing documentId. Re-read every form once
                // after preflight, concurrently to avoid another sequential sweep.
                // This is bounded validation, never a retry of the close action.
                await settle(await Promise.all(checkable.map(checkClean)));
                await checkDocuments();
                aborted(signal);
                run.started = true;
                // Chrome's native close honors beforeunload even for existing
                // tabs and blank-created tabs with navigation history. Do not
                // await its promise (a cancelled dialog can leave it pending).
                // Only onRemoved confirms closure; never retry automatically.
                void api.tabsRemove(tabId).catch(()=>{});
                const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new ProtocolError('EXECUTION_UNKNOWN', 'Closure was not confirmed. A browser warning or another close restriction may be keeping the tab open. Inspect tabs; do not force-close or automatically retry.', 'unsafe')), 3000); });
                return await interruptible(Promise.race([removed, timeout]), signal);
            } finally { off(); clearTimeout(timer); }
        }
        if (req.method === 'browser.snapshot') {
            return readSnapshot({
                api, store, frames, check,
                onPage: work => onPage(run, work),
                hasFrameBudget: () => within(run, PAGE_REPLY_MS) > 0,
                sendFrameSnapshot: (id, frame, params) => send(id, frame, 'snapshot', params, run),
                asError, unanswered, errorPage,
                retry: (nextAttempt, deadline) => dispatch(run, nextAttempt, deadline),
                lastSnapshots,
                supplementAx: debugReads?.supplementAx,
            }, tab, tabId, req, signal, snapshotAttempt, snapshotDeadline);
        }
        if (req.method === 'browser.navigate') {
            const action = p.action ?? 'goto';
            if (action === 'goto')
                requireWeb(String(p.url ?? ''));
            const document = isWeb(tab.url) ? (await frames.list(tabId)).find(f=>f.frameId===0) : undefined;
            if (!document && !tab.discarded && (!goto || isWeb(tab.url))) throw new ProtocolError('FRAME_UNAVAILABLE', 'The top document is unavailable. Wait and take a fresh snapshot before navigating.');
            const actions: Record<string, () => Promise<unknown>> = { goto: () => api.tabsUpdate(tabId, { url: String(p.url) }), back: () => api.tabsGoBack(tabId, document?.documentId), forward: () => api.tabsGoForward(tabId, document?.documentId), reload: () => api.tabsReload(tabId) };
            const act = actions[String(action)];
            if (!act)
                throw new ProtocolError('INVALID_PARAMS', 'Unknown navigation action.');
            const result = await loadedTab(api, tabId, async () => { await check(req, signal); run.started = true; return act(); }, signal, true, action==='back'||action==='forward');
            // A load that "completed" on the error page did not reach the site. A failed navigation
            // that left a working document in place still injects, and is not an error page.
            const landed = (await api.listFrames(tabId).catch(() => [] as FrameInfo[])).find(f => f.frameId === 0);
            if (landed?.errorOccurred && !await interruptible(api.inject(tabId, landed).then(() => true, () => false), signal)) throw errorPage(result.url, true);
            return { executed: true, verified: { url: result.url, title: result.title } };
        }
        if (req.method === 'browser.screenshot') {
            if (!tab.active) {
                // Trusted input can capture a background tab without activating it.
                if (trusted && await trusted.ensure(tabId).catch(() => false)) {
                    const topDocument = async () => (await api.listFrames(tabId).catch(() => [])).find(f => f.frameId === 0)?.documentId;
                    const before = await topDocument();
                    const image = await interruptible(trusted.screenshot(tabId), signal), after = await getTab(api, tabId);
                    // Like the active-tab path: a page that changed during capture is never returned, even a same-address reload.
                    if (after.url !== tab.url || after.pendingUrl || after.windowId !== tab.windowId || before === undefined || await topDocument() !== before)
                        throw new ProtocolError('NEEDS_TAB_ACTIVATION', 'The tab changed during capture. The image was discarded.');
                    if (!image.startsWith('data:image/png;base64,')) throw new ProtocolError('INTERNAL', 'Chrome returned an invalid screenshot.');
                    return { mimeType: 'image/png', base64: image.slice('data:image/png;base64,'.length) };
                }
                throw new ProtocolError('NEEDS_TAB_ACTIVATION', 'Activate the operation tab before taking a screenshot.');
            }
            let changed = false;
            const off = api.onTabActivated(info => { if (info.windowId === tab.windowId && info.tabId !== tabId)
                changed = true; });
            const offUpdate = api.onTabUpdated((id, change) => { if (id === tabId && (change.url || change.status === 'loading'))
                changed = true; });
            try {
                const image = await interruptible(api.captureVisibleTab(tab.windowId), signal), after = await getTab(api, tabId);
                if (changed || !after.active || after.windowId !== tab.windowId || after.url !== tab.url)
                    throw new ProtocolError('NEEDS_TAB_ACTIVATION', 'The active tab changed during capture. The image was discarded.');
                if (!image.startsWith('data:image/png;base64,'))
                    throw new ProtocolError('INTERNAL', 'Chrome returned an invalid screenshot.');
                return { mimeType: 'image/png', base64: image.slice('data:image/png;base64,'.length) };
            }
            finally {
                off();
                offUpdate();
            }
        }
        const pause = req.method === 'browser.wait' ? pauseMs(p) : undefined;
        if (pause !== undefined) {
            // A wait naming no condition is a pause: no page is read, so a loading tab does not end it.
            const ms = Math.max(0, within(run, pause));
            let timer: ReturnType<typeof setTimeout> | undefined;
            try { await interruptible(new Promise(r => { timer = setTimeout(r, ms); }), signal); }
            finally { clearTimeout(timer); }
            return { executed: false, verified: { waitedMs: ms } };
        }
        if (CONTENT.has(req.method)) {
            // Resolve the attachment before touching the page: an unknown name never reaches it.
            const file = req.method === 'browser.upload' ? await attachment?.(String(p.file ?? ''), typeof p.panelRequestId === 'string' ? p.panelRequestId : undefined) : undefined;
            if (req.method === 'browser.upload' && !file)
                throw new ProtocolError('INVALID_PARAMS', `This request has no attachment named ${JSON.stringify(clipText(String(p.file ?? ''), 80))}; attach the file in the panel and send the request again.`);
            const ref = typeof p.ref === 'string' ? p.ref : typeof p.refGone === 'string' ? p.refGone : undefined;
            const frameRef=req.method==='browser.wait'&&typeof p.frameRef==='string'?p.frameRef:undefined;
            if(frameRef!==undefined)await frames.bound(tabId,ref,String(p.operationId),frameRef);
            if (typeof p.refGone === 'string') {
                const parsed = RefTable.parse(p.refGone);
                const binding = parsed ? await store.binding(parsed.snapshotId, parsed.frameId) : undefined;
                if (!binding || binding.operationId !== p.operationId || binding.tabId !== tabId)
                    throw new ProtocolError('STALE_ELEMENT', 'The ref does not belong to this tab.');
                const live = await frames.list(tabId);
                if (!live.some(f => f.frameId === binding.frameId && f.documentId === binding.documentId))
                    return { executed: false, verified: { met: 'refGone' } };
            }
            const prepare = async () => {
                const frame = await frames.resolve(tabId, ref, String(p.operationId),frameRef);
                if(WRITE.has(req.method))await requireSnapshot(p,tabId,frame.documentId);
                await onPage(run, () => frames.inject(tabId, frame));
                await check(req, signal);
                return frame;
            };
            if(req.method==='browser.wait' && (p.match==='all' || extendedWait)) {
                const conditions=pageConditions(Object.fromEntries([...CONDITION_KEYS,'ref','match','timeoutMs'].filter(k=>p[k]!==undefined).map(k=>[k,p[k]])),true);
                if(!extendedWait && conditions.text===undefined && conditions.textGone===undefined){
                    const result = await urlWait(tabId,{urlIncludes:conditions.urlIncludes,timeoutMs:conditions.timeoutMs},run,prepare) as ActionResult;
                    return {...result,verified:{...result.verified,met:'all',conditions:['urlIncludes']}};
                }
                const frame=await prepare();
                return waitForConditions(tabId,frame,conditions,run);
            }
            if (req.method === 'browser.wait' && typeof p.urlIncludes === 'string')
                return urlWait(tabId, p, run, prepare);
            const frame = await prepare();
            // A drag target is bound like the source ref: this operation and tab, and the same document.
            if (req.method === 'browser.click' && p.mode === 'drag' && typeof p.toRef === 'string') {
                const target = await frames.bound(tabId, p.toRef, String(p.operationId));
                if (target.frameId !== frame.frameId)
                    throw new ProtocolError('INVALID_PARAMS', 'toRef must be in the same frame as ref; dragging between frames is not supported.');
                if (target.documentId !== frame.documentId)
                    throw new ProtocolError('STALE_ELEMENT', 'toRef belongs to an old document. Take a new snapshot.');
            }
            // The person attached the file for the site they are on, not for an embedded frame from another site.
            if (file && (!origin(frame.url) || origin(frame.url) !== origin((await getTab(api, tabId)).url)))
                throw new ProtocolError('ELEMENT_NOT_INTERACTABLE', 'This file input is in a frame from another site; attachments are only uploaded to the page\'s own site.');
            if (req.method === 'browser.click' && p.newTab === true && p.mode !== undefined && p.mode !== 'click')
                throw new ProtocolError('INVALID_PARAMS', 'newTab opens a link with a plain click; omit mode.');
            if (req.method === 'browser.click' && p.newTab === true) {
                const link = await interruptible(onPage(run, () => api.sendToFrame(tabId,frame,{kind:'cmd',method:'link',params:{...p,requestId:req.id}})),signal);
                if (!link?.ok) { const e=link?.error; throw new ProtocolError(e?.code ?? 'ELEMENT_NOT_INTERACTABLE',e?.message ?? 'The ref is not an HTTP(S) anchor.'); }
                const url=String(link.result?.url ?? ''); requireWeb(url);
                await check(req,signal); run.started=true;
                const created=await api.tabsCreate({url,active:false,windowId:tab.windowId,openerTabId:tabId});
                if (!created.id) throw new ProtocolError('EXECUTION_UNKNOWN','New tab ID was not returned. Inspect tabs before retrying.','unsafe');
                // Register the created tab with the operation immediately. Loading
                // and page readiness are observed by later snapshot/wait calls.
                const opened = {executed:true,openedTabs:[{...describeTab(created),pendingUrl:created.pendingUrl??(!isWeb(created.url)?url:undefined),sourceTabId:tabId,sourceFrameId:frame.frameId}]};
                if (!expected) return opened;
                run.confirmed = opened;
                return waitInOpenedTab(created.id, expected, run, opened);
            }
            const baseParams = file ? { ...p, file: undefined, panelRequestId: undefined, name: file.name, mime: file.mime, dataUrl: file.dataUrl }
                : req.method === 'browser.webmcp.call' ? { ...p, timeoutMs: PAGE_TOOL_MS }
                : p;
            const clickParams = ['browser.click', 'browser.press', 'browser.replayCheck'].includes(req.method) ? { ...baseParams, confirmClicks: confirmClicks?.() } : baseParams;
            const result = await send(tabId, frame, req.method.slice('browser.'.length), clickParams, run);
            if(result?.verified?.dialogPending)return result;
            if(expected)run.confirmed=result;
            return expected ? waitForConditions(tabId,frame,expected,run,result,tab.url) : result;
        }
        throw new ProtocolError('FORBIDDEN_METHOD', `Unknown browser method ${req.method}.`);
    }
    const waitDeps = (run: Running) => ({
        api, frames,
        within: (ms: number) => within(run, ms),
        cancelled, asError,
        sendWait: (id: number, frame: FrameInfo, params: Record<string, unknown>) => send(id, frame, 'wait', params, run),
    });
    const waitForConditions = (tabId: number, original: FrameInfo, expected: ReturnType<typeof pageConditions>, run: Running, action?: ActionResult, sourceUrl?: string) =>
        runWaitForConditions(waitDeps(run), tabId, original, expected, run, action, sourceUrl);
    /** waitFor of a newTab click is about the page the link opened. Whatever the wait finds, the
     * result names the opened tab, so the operation still takes it and the model sees it. */
    async function waitInOpenedTab(tabId: number, expected: ReturnType<typeof pageConditions>, run: Running, opened: {executed: boolean; openedTabs: unknown[]}) {
        const signal = run.controller.signal, deadline = Date.now() + Math.max(50, within(run, expected.timeoutMs));
        try {
            // A new tab has no web address until its first navigation commits.
            while (!isWeb((await interruptible(getTab(api, tabId), signal)).url)) {
                if (Date.now() >= deadline) throw new ProtocolError('TIMEOUT', 'The new tab did not load in time.', 'never');
                await interruptible(new Promise(r => setTimeout(r, 100)), signal);
            }
            const top = (await interruptible(frames.list(tabId), signal)).find(f => f.frameId === 0);
            if (!top) throw new ProtocolError('FRAME_UNAVAILABLE', 'The new tab has no readable document yet.');
            // An empty documentId makes the waiter inject the content script into this document first.
            const waited = await waitForConditions(tabId, {...top, documentId: ''}, {...expected, timeoutMs: Math.max(50, deadline - Date.now())}, run, {executed: true});
            return {...opened, verified: {expectationMet: true, met: waited.verified?.met, conditions: waited.verified?.conditions}, elapsedMs: waited.elapsedMs};
        } catch (error) {
            aborted(signal);
            const e = asError(error);
            return {...opened, verified: {expectationMet: false}, waitError: {code: e.code, message: e.message}};
        }
    }
    const urlWait = (tabId: number, p: Record<string, unknown>, run: Running, prepare: () => Promise<FrameInfo>) =>
        runUrlWait(waitDeps(run), tabId, p, run, prepare);
    async function execute(run: Running) {
        const { req, controller } = run;
        let claimed = false;
        try {
            await check(req, controller.signal);
            if (WRITE.has(req.method)) {
                if(req.method!=='browser.pointer'&&req.method!=='browser.dialog')advanced?.clear(typeof req.params.operationId==='string'?req.params.operationId:undefined);
                const entry = await store.claim(req.id);
                if (entry?.state === 'done')
                    return unpack(entry.outcome);
                if (entry)
                    throw new ProtocolError('EXECUTION_UNKNOWN', 'This request was interrupted before. Check the page before retrying.', 'unsafe');
                claimed = true;
            }
            if (req.method === 'browser.snapshot' && typeof req.params.settleMs === 'number')
                await settled(Number(req.params.tabId), req.params.settleMs, run);
            let result = await interruptible(dispatch(run), controller.signal);
            if (req.method === 'browser.screenshot' && req.params.record === true)
                result = await interruptible(forRecord(result as { mimeType: string; base64: string }), controller.signal);
            if (claimed)
                await store.saveResult(req.id, { ok: true, result });
            return result;
        }
        catch (e) {
            let error = asError(e);
            // Cancelled while only watching for a late navigation: the action ran and was confirmed.
            if (error.code === 'CANCELLED' && run.confirmed !== undefined) {
                if(req.params.waitFor)error=new ProtocolError('CANCELLED','Stopped after the action, before its expected page state was confirmed.','never',{executed:true,expectationMet:false});
                else {
                    if (claimed) await store.saveResult(req.id, { ok: true, result: run.confirmed });
                    return run.confirmed;
                }
            }
            if (run.started && error.code === 'INTERNAL')
                error = new ProtocolError('EXECUTION_UNKNOWN', 'The action was dispatched but its outcome could not be confirmed. Inspect the page before retrying.', 'unsafe');
            const errDetails = error.details && typeof error.details === 'object' ? error.details as { executed?: unknown; deliveryKnown?: unknown } : undefined;
            if (run.started && error.code === 'CANCELLED' && !errDetails?.executed && !errDetails?.deliveryKnown)
                error = new ProtocolError('EXECUTION_UNKNOWN', 'Stopped after dispatch; the action may have happened. Inspect the page before retrying.', 'unsafe');
            if (claimed) {
                if (!run.started && error.retry === 'safe') await store.release(req.id);
                else await store.saveResult(req.id, { ok: false, error: error.toRpc() });
            }
            throw error;
        }
        finally {
            const terminal=advanced?.inflight(req.id);
            const retire=()=>{if(running.get(req.id)===run)running.delete(req.id);};
            if(terminal)void terminal.then(retire,retire);else retire();
        }
    }
    const handle = (req: Req): Promise<unknown> => {
        if (req.method === 'browser.cancel') {
            const p = req.params;
            const stored = store.cancel(p);
            for (const run of running.values())
                if ((p.requestId && p.requestId === run.req.id) || (p.operationId && p.operationId === run.req.params.operationId) || (!p.operationId && !p.requestId && typeof p.generation === 'number' && Number(run.req.params.generation) <= p.generation))
                    run.controller.abort(cancelled());
            frames.cancel(p);
            return stored.then(() => ({ ok: true }));
        }
        const duplicate = running.get(req.id);
        if (duplicate)
            return duplicate.promise;
        // The Bridge says how long it waits for this reply; the page never sees that number.
        const { replyWithinMs, ...params } = req.params, budget = Number(replyWithinMs);
        if (replyWithinMs !== undefined) req = { ...req, params };
        const replyBy = Number.isFinite(budget) && budget > 0 ? Date.now() + budget - (WRITE.has(req.method) ? REPLY_MARGIN_MS.write : REPLY_MARGIN_MS.read) : undefined;
        const run: Running = { req, controller: new AbortController(), started: false, promise: Promise.resolve(), ...(replyBy === undefined ? {} : { replyBy }) };
        running.set(req.id, run);
        const tabId=Number(req.params.tabId);
        if(WRITE.has(req.method)&&req.method!=='browser.dialog'&&Number.isFinite(tabId)) {
            const previous=writes.get(tabId);run.promise=previous?previous.then(()=>execute(run)):execute(run);
            const tail=run.promise.catch(()=>{});writes.set(tabId,tail);void tail.then(()=>{if(writes.get(tabId)===tail)writes.delete(tabId);});
        } else run.promise = execute(run);
        return run.promise;
    };
    const disconnect = () => {
        for (const run of running.values()) {
            // Cache unknown outcomes for dispatched writes; do not mark the ID CANCELLED before a replay can read them.
            frames.cancel({ requestId: run.req.id });
            run.controller.abort(new ProtocolError(run.started ? 'EXECUTION_UNKNOWN' : 'BROWSER_DISCONNECTED', 'Bridge disconnected during the command.', run.started ? 'unsafe' : 'safe'));
        }
    };
    /** Whether a click or key press with this request id is executing on this tab right now. */
    const isRunning = (tabId: number, requestId: string, method: string) => {
        const run = running.get(requestId);
        return !!run && !run.controller.signal.aborted && run.req.method === method && Number(run.req.params.tabId) === tabId;
    };
    const frameAllowed=(sender:{tab?:{id?:number};frameId?:number;documentId?:string},id:string)=>{const run=running.get(id);return !!run&&!!run.frame&&!!sender.documentId&&!run.controller.signal.aborted&&run.frame.documentId===sender.documentId&&run.frame.frameId===sender.frameId&&Number(run.req.params.tabId)===sender.tab?.id;};
    return Object.assign(handle, { disconnect, isRunning, frameAllowed }, elementPicker(api, frames));
}
