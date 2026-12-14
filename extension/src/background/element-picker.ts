import type { ChromeApi, FrameInfo } from './chrome-api';
import { isExtensionPage } from './sender';
import { isWeb } from './tabs';
import { PICKER_PORT, PICKER_SINK_PATH, type PickAnswer, type PickAtAction, type PickAtReply, type PickResult, type PickStartReply, type SinkInput } from '../protocol/picker';

type FrameAccess = { list(tabId: number): Promise<FrameInfo[]>; inject(tabId: number, frame: FrameInfo): Promise<FrameInfo> };
type Event<T extends unknown[]> = { addListener(fn: (...args: T) => void): void; removeListener(fn: (...args: T) => void): void };
/** Where the pick ends by itself: the person moved to another tab of that window, the tab closed, or its
 * top document committed a navigation. */
export type PickEvents = {
    activated?: Event<[{ tabId: number; windowId: number }]>;
    removed?: Event<[number]>;
    committed?: Event<[{ tabId: number; frameId: number }]>;
};
type Sender = { id?: string; url?: string; tab?: { id?: number } };
const POLL_MS = 1_000;
const MAX_DEPTH = 8;
/** How long the agent's input waits for the frames to take the sink away. */
const STOP_WAIT_MS = 1_000;
export const PICK_TIMEOUT_MS = 120_000;

const chromeEvents = (): PickEvents => typeof chrome === 'undefined' ? {} : { activated: chrome.tabs?.onActivated, removed: chrome.tabs?.onRemoved, committed: chrome.webNavigation?.onCommitted };

/** The side panel's element picker, one pick at a time in one tab. The top frame lays a sink over the
 * tab; the sink reports the pointer here, and each point is asked down the frames: the frame that owns
 * the element there outlines or picks it. The frames are polled while it runs, so a frame that appears
 * later (or a child's next document) can answer too, and the calls keep the worker awake while the
 * person points. The agent's own input never meets a sink: no pick starts while it is being delivered
 * in that tab, and a pick ends when it starts. */
export function elementPicker(api: Pick<ChromeApi, 'sendToFrame'>, frames: FrameAccess, events: PickEvents = chromeEvents()) {
    type Session = { tabId: number; pickId: string; ready: Map<number, FrameInfo>; lit?: number; finish(result: PickResult): void };
    let session: Session | undefined;
    const stopping = new Map<number, Promise<void>>();
    const inputs = new Map<number, number>();

    function pickElement(tabId: number, signal?: AbortSignal, timeoutMs = PICK_TIMEOUT_MS, windowId?: number): Promise<PickResult> {
        session?.finish({ status: 'cancelled' });
        if ((inputs.get(tabId) ?? 0) > 0) return Promise.resolve({ status: 'busy' });
        const pickId = crypto.randomUUID(), started = new Map<string, FrameInfo>(), ready = new Map<number, FrameInfo>();
        return new Promise<PickResult>(resolve => {
            let done = false, syncing = false, top: string | undefined;
            const finish = (result: PickResult) => {
                if (done) return;
                done = true;
                clearTimeout(timer); clearInterval(poll);
                signal?.removeEventListener('abort', cancel);
                events.activated?.removeListener(activated); events.removed?.removeListener(removed); events.committed?.removeListener(committed);
                if (session === mine) session = undefined;
                // Every frame stops, whichever one answered; a frame that never got the picker ignores it.
                const stops = [...started.values()].map(frame => api.sendToFrame(tabId, frame, { kind: 'picker-stop', pickId }).catch(() => {}));
                const doneStopping = Promise.all(stops).then(() => {}).finally(() => { if (stopping.get(tabId) === doneStopping) stopping.delete(tabId); });
                stopping.set(tabId, doneStopping);
                resolve(result);
            };
            const mine: Session = { tabId, pickId, ready, finish };
            const cancel = () => finish({ status: 'cancelled' });
            const activated = (info: { tabId: number; windowId: number }) => { if (info.windowId === windowId && info.tabId !== tabId) finish({ status: 'switched' }); };
            const removed = (closed: number) => { if (closed === tabId) finish({ status: 'closed' }); };
            const committed = (info: { tabId: number; frameId: number }) => { if (info.tabId === tabId && info.frameId === 0) finish({ status: 'navigated' }); };
            const start = async (frame: FrameInfo) => {
                // The sink itself is a frame of this tab: the extension's own page, never the page's.
                if (frame.url.startsWith('chrome-extension:')) return;
                // A child frame that cannot be injected (error page, sandbox) is picked as its frame element.
                try { await frames.inject(tabId, frame); }
                catch { if (frame.frameId === 0) finish({ status: 'unavailable' }); return; }
                if (done) return;
                let reply: PickStartReply | { stopped: true } | undefined;
                try { reply = await api.sendToFrame(tabId, frame, { kind: 'picker-start', pickId, top: frame.frameId === 0, timeoutMs }); }
                catch { if (frame.frameId === 0) finish({ status: 'unavailable' }); return; }
                if (done) { void api.sendToFrame(tabId, frame, { kind: 'picker-stop', pickId }).catch(() => {}); return; }
                if (reply && 'busy' in reply) finish({ status: 'busy' });
                else if (reply && 'started' in reply) ready.set(frame.frameId, frame);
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
            session = mine;
            if (signal?.aborted) { cancel(); return; }
            signal?.addEventListener('abort', cancel);
            events.activated?.addListener(activated); events.removed?.addListener(removed); events.committed?.addListener(committed);
            void sync();
        });
    }

    const ask = async (s: Session, frameId: number, message: Record<string, unknown>): Promise<PickAtReply | undefined> => {
        const frame = s.ready.get(frameId);
        try { return frame ? await api.sendToFrame(s.tabId, frame, message) : undefined; } catch { return undefined; }
    };
    /** The child frame of `parentId` in place `index` among its frames: each child that took the picker is
     * asked, and only the one in that place answers. */
    async function askChild(s: Session, parentId: number, message: Record<string, unknown> & { index: number }) {
        const children = [...s.ready.values()].filter(frame => frame.parentFrameId === parentId && frame.frameId !== parentId);
        const replies = await Promise.all(children.map(async frame => ({ frameId: frame.frameId, reply: await ask(s, frame.frameId, message) })));
        const found = replies.filter(item => item.reply && !('elsewhere' in item.reply));
        return found.length === 1 ? found[0] as { frameId: number; reply: PickAtReply } : undefined;
    }

    /** Asks the frames, top down, what is at a point of the sink; the frame that owns it outlines or picks it. */
    async function resolveAt(s: Session, fx: number, fy: number, action: PickAtAction) {
        let frameId = 0, message: Record<string, unknown> = { kind: 'picker-at', pickId: s.pickId, action, fx, fy };
        let reply = await ask(s, frameId, message);
        for (let depth = 0; reply && 'child' in reply && session === s && depth <= MAX_DEPTH; depth++) {
            const next = { kind: 'picker-at', pickId: s.pickId, action, x: reply.x, y: reply.y, index: reply.child };
            const child = depth < MAX_DEPTH ? await askChild(s, frameId, next) : undefined;
            if (session !== s) return;
            if (child) { frameId = child.frameId; message = next; reply = child.reply; continue; }
            // No child frame took it (one the picker cannot enter, or one that went away): this frame
            // picks its frame element.
            message = { ...message, descend: false };
            reply = await ask(s, frameId, message);
        }
        if (!reply || session !== s || 'child' in reply) return;
        if (action !== 'pick') {
            const lit = 'hovered' in reply ? frameId : undefined;
            if (s.lit !== undefined && s.lit !== lit) { const old = s.ready.get(s.lit); if (old) void api.sendToFrame(s.tabId, old, { kind: 'picker-at', pickId: s.pickId, action: 'clear' }).catch(() => {}); }
            s.lit = lit;
            return;
        }
        if ('picked' in reply) s.finish({ status: 'picked', element: reply.picked, frameId });
    }

    /** The sink's reports and the frames' Esc or agent input, for the pick running now. */
    async function pickerMessage(message: { kind?: unknown; pickId?: unknown; type?: unknown; fx?: unknown; fy?: unknown }, sender: Sender, runtimeId: string): Promise<boolean> {
        const s = session;
        if (!s || message.pickId !== s.pickId || sender.tab?.id !== s.tabId || sender.id !== runtimeId) return false;
        if (message.kind === 'picker-cancel' || message.kind === 'picker-interrupt') {
            // From this tab's content scripts only.
            if (typeof sender.url === 'string' && sender.url.startsWith('chrome-extension:')) return false;
            s.finish({ status: message.kind === 'picker-cancel' ? 'cancelled' : 'interrupted' });
            return true;
        }
        if (message.kind !== 'picker-input' || sender.url?.startsWith(`chrome-extension://${runtimeId}/${PICKER_SINK_PATH}`) !== true) return false;
        const input = message as SinkInput;
        const fraction = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1 ? value : undefined;
        if (input.type === 'cancel') { s.finish({ status: 'cancelled' }); return true; }
        if (input.type === 'leave') {
            const old = s.lit === undefined ? undefined : s.ready.get(s.lit);
            s.lit = undefined;
            if (old) await api.sendToFrame(s.tabId, old, { kind: 'picker-at', pickId: s.pickId, action: 'clear' }).catch(() => {});
            return true;
        }
        const fx = fraction(input.fx), fy = fraction(input.fy);
        if (fx === undefined || fy === undefined) return false;
        await resolveAt(s, fx, fy, input.type === 'press' ? 'pick' : 'hover');
        return true;
    }

    /** The agent's own input is about to reach this tab: a pick there ends first, and its sink is gone
     * before the input is sent. No pick starts until the returned function is called. */
    async function beginAgentInput(tabId: number): Promise<() => void> {
        inputs.set(tabId, (inputs.get(tabId) ?? 0) + 1);
        if (session?.tabId === tabId) session.finish({ status: 'interrupted' });
        const stop = stopping.get(tabId);
        if (stop) await Promise.race([stop, new Promise(resolve => setTimeout(resolve, STOP_WAIT_MS))]);
        let ended = false;
        return () => { if (ended) return; ended = true; const left = (inputs.get(tabId) ?? 1) - 1; if (left > 0) inputs.set(tabId, left); else inputs.delete(tabId); };
    }

    return { pickElement, cancelPick: () => session?.finish({ status: 'cancelled' }), pickerMessage, beginAgentInput };
}

/** Serves the picker port to this extension's own pages, and the sink's and frames' messages. The pick runs
 * in the tab the person is looking at: the active tab of the panel's window. It ends when the port
 * disconnects (the panel closed, or the person cancelled there). */
export function servePicker(runtime: {
    id: string;
    onConnect: { addListener(fn: (port: chrome.runtime.Port) => void): void };
    onMessage?: { addListener(fn: (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => boolean | void): void };
}, deps: {
    activeTab(windowId: number | undefined): Promise<chrome.tabs.Tab | undefined>;
    pick(tabId: number, windowId: number | undefined, signal: AbortSignal): Promise<PickResult>;
    message?(message: { kind?: unknown; pickId?: unknown; type?: unknown; fx?: unknown; fy?: unknown }, sender: Sender): Promise<boolean>;
}) {
    runtime.onMessage?.addListener((message, sender, sendResponse) => {
        const msg = (message && typeof message === 'object' ? message : null) as { kind?: unknown; pickId?: unknown; type?: unknown; fx?: unknown; fy?: unknown } | null;
        if (!deps.message || typeof msg?.kind !== 'string' || !['picker-input', 'picker-cancel', 'picker-interrupt'].includes(msg.kind)) return;
        void deps.message(msg, sender).then(handled => sendResponse({ ok: handled }), () => sendResponse({ ok: false }));
        return true;
    });
    runtime.onConnect.addListener(port => {
        if (port.name !== PICKER_PORT) return;
        // A content script (or the sink) must never start a pick or read one.
        if (!port.sender || !isExtensionPage(port.sender, runtime.id)) { port.disconnect(); return; }
        const gone = new AbortController();
        let started = false;
        port.onDisconnect.addListener(() => gone.abort());
        const reply = (answer: PickAnswer) => { if (!gone.signal.aborted) try { port.postMessage(answer); } catch { /* The panel closed meanwhile. */ } };
        port.onMessage.addListener((message: { kind?: unknown; windowId?: unknown }) => {
            if (started || message?.kind !== 'start') return;
            started = true;
            void (async () => {
                const windowId = Number.isInteger(message.windowId) ? message.windowId as number : undefined;
                const tab = await deps.activeTab(windowId);
                if (!tab?.id || !isWeb(tab.url)) throw new Error('일반 HTTP(S) 페이지에서만 요소를 선택할 수 있습니다. 고를 페이지의 탭을 연 채로 다시 시도하세요.');
                const result = await deps.pick(tab.id, windowId ?? tab.windowId, gone.signal);
                return { ...result, tabId: tab.id, ...(tab.title ? { tabTitle: tab.title } : {}), ...(tab.url ? { tabUrl: tab.url } : {}) };
            })().then(result => reply({ ok: true, result }), error => reply({ ok: false, error: { message: error instanceof Error ? error.message : '요소를 선택하지 못했습니다.' } }));
        });
    });
}
