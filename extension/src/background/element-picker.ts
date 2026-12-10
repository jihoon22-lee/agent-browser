import type { ChromeApi, FrameInfo } from './chrome-api';
import { isExtensionPage } from './sender';
import { isWeb } from './tabs';
import { PICKER_PORT, type PickAnswer, type PickReply, type PickResult } from '../protocol/picker';

type FrameAccess = { list(tabId: number): Promise<FrameInfo[]>; inject(tabId: number, frame: FrameInfo): Promise<FrameInfo> };
const POLL_MS = 1_000;
export const PICK_TIMEOUT_MS = 120_000;

/** The side panel's element picker, one pick at a time in every frame of one tab. While it runs the
 * frames are polled: a frame that appears later (or a child's next document) gets the picker too, a new
 * top document or a closed tab ends the pick, and the calls keep the worker awake while the person points. */
export function elementPicker(api: Pick<ChromeApi, 'sendToFrame'>, frames: FrameAccess) {
    let current: AbortController | undefined;
    function pickElement(tabId: number, signal?: AbortSignal, timeoutMs = PICK_TIMEOUT_MS): Promise<PickResult> {
        current?.abort();
        const mine = new AbortController();
        current = mine;
        const pickId = crypto.randomUUID(), started = new Map<string, FrameInfo>();
        return new Promise<PickResult>(resolve => {
            let done = false, syncing = false, top: string | undefined;
            const finish = (result: PickResult) => {
                if (done) return;
                done = true;
                clearTimeout(timer); clearInterval(poll);
                signal?.removeEventListener('abort', cancel);
                if (current === mine) current = undefined;
                // Every frame stops, whichever one answered; a frame that never got the picker ignores it.
                for (const frame of started.values()) void api.sendToFrame(tabId, frame, { kind: 'picker-stop', pickId }).catch(() => {});
                resolve(result);
            };
            const cancel = () => finish({ status: 'cancelled' });
            const start = async (frame: FrameInfo) => {
                // A child frame that cannot be injected (error page, sandbox) is left out; the top one decides.
                try { await frames.inject(tabId, frame); }
                catch { if (frame.frameId === 0) finish({ status: 'unavailable' }); return; }
                if (done) return;
                let reply: PickReply | undefined;
                try { reply = await api.sendToFrame(tabId, frame, { kind: 'picker-start', pickId, banner: frame.frameId === 0, timeoutMs }); }
                catch { return; } // The document went away; the poll decides whether the pick still stands.
                if (reply && 'picked' in reply) finish({ status: 'picked', element: reply.picked, frameId: frame.frameId });
                else if (reply && 'cancelled' in reply) finish({ status: 'cancelled' });
            };
            const sync = async () => {
                if (done || syncing) return;
                syncing = true;
                try {
                    const list = await frames.list(tabId);
                    if (done) return;
                    const main = list.find(f => f.frameId === 0);
                    if (!main) return;
                    top ??= main.documentId;
                    if (main.documentId !== top) { finish({ status: 'navigated' }); return; }
                    for (const frame of list) if (!started.has(frame.documentId)) { started.set(frame.documentId, frame); void start(frame); }
                }
                catch { finish({ status: 'closed' }); }
                finally { syncing = false; }
            };
            const timer = setTimeout(() => finish({ status: 'timeout' }), timeoutMs);
            const poll = setInterval(() => void sync(), POLL_MS);
            mine.signal.addEventListener('abort', cancel);
            if (signal?.aborted) { cancel(); return; }
            signal?.addEventListener('abort', cancel);
            void sync();
        });
    }
    return { pickElement, cancelPick: () => current?.abort() };
}

/** Serves the picker port to this extension's own pages. The tab is the one "현재 탭" reads; the pick
 * ends when the port disconnects (the panel closed, or the person cancelled there). */
export function servePicker(runtime: { id: string; onConnect: { addListener(fn: (port: chrome.runtime.Port) => void): void } }, deps: {
    tabFor(tabId: number | undefined, operationId: string | undefined): Promise<chrome.tabs.Tab | undefined>;
    pick(tabId: number, signal: AbortSignal): Promise<PickResult>;
}) {
    runtime.onConnect.addListener(port => {
        if (port.name !== PICKER_PORT) return;
        // A content script must never start a pick or read one.
        if (!port.sender || !isExtensionPage(port.sender, runtime.id)) { port.disconnect(); return; }
        const gone = new AbortController();
        let started = false;
        port.onDisconnect.addListener(() => gone.abort());
        const reply = (answer: PickAnswer) => { if (!gone.signal.aborted) try { port.postMessage(answer); } catch { /* The panel closed meanwhile. */ } };
        port.onMessage.addListener((message: { kind?: unknown; tabId?: unknown; operationId?: unknown }) => {
            if (started || message?.kind !== 'start') return;
            started = true;
            void (async () => {
                const tab = await deps.tabFor(Number.isInteger(message.tabId) ? message.tabId as number : undefined, typeof message.operationId === 'string' ? message.operationId : undefined);
                if (!tab?.id || !isWeb(tab.url)) throw new Error('일반 HTTP(S) 페이지에서만 요소를 선택할 수 있습니다.');
                const result = await deps.pick(tab.id, gone.signal);
                return { ...result, tabId: tab.id, ...(tab.title ? { tabTitle: tab.title } : {}), ...(tab.url ? { tabUrl: tab.url } : {}) };
            })().then(result => reply({ ok: true, result }), error => reply({ ok: false, error: { message: error instanceof Error ? error.message : '요소를 선택하지 못했습니다.' } }));
        });
    });
}
