import { callAutomationBridge } from './automation-types';
import { isWeb } from '../background/tabs';
export type RequestTarget = { tabId: number; windowId: number };
export type RequestLease = { instance?:string; requestId: string; messageId: string; sessionId: string; profileId: string; directory: string; createdAt?: number; command?: boolean; vision?: {model:string;image:'supported'|'unsupported'|'unknown';toolcall:boolean};
  /** The request was begun to run beside other conversations', so it is begun again that way after the link drops. */
  concurrent?: true };
type LeaseScope = Pick<RequestLease, 'profileId' | 'directory' | 'sessionId'>;
/** Open panel requests in storage. One request is stored as before; several as a list. */
export function storedLeases(value: unknown): RequestLease[] {
  const valid = (lease: unknown): lease is RequestLease => !!lease && typeof lease === 'object' && typeof (lease as RequestLease).requestId === 'string';
  return Array.isArray(value) ? value.filter(valid) : valid(value) ? [value] : [];
}
export const leaseStorageValue = (leases: RequestLease[]): RequestLease | RequestLease[] | undefined => leases.length > 1 ? leases : leases[0];
export const sameLeaseScope = (lease: LeaseScope, scope: LeaseScope) => lease.profileId === scope.profileId && lease.directory === scope.directory && lease.sessionId === scope.sessionId;
/** The open request of one conversation, if any. */
export const leaseOf = (value: unknown, scope: LeaseScope) => storedLeases(value).find(lease => sameLeaseScope(lease, scope));
export async function captureRequestTarget(): Promise<RequestTarget | null> {
  try {
    const win=await chrome.windows.getLastFocused({populate:true,windowTypes:['normal','popup']});
    const active=win.tabs?.filter(tab=>tab.active) ?? [];
    if (!win.focused || active.length!==1 || !Number.isInteger(win.id)) return null;
    const tab=active[0]!;
    if (!tab.id || tab.pendingUrl || !isWeb(tab.url)) return null;
    return {tabId:tab.id,windowId:win.id!};
  } catch { return null; }
}
export const TARGET_UNAVAILABLE='선택한 대상 탭을 쓸 수 없습니다. 닫혔거나, 다른 페이지로 이동 중이거나, 일반 웹페이지가 아닙니다. 대상을 다시 고르세요.';
/** The tab a request works on. Nothing chosen: the automatic capture, unchanged. A chosen tab must still be an
 * ordinary web page at send time; it never falls back to another tab, so an unintended page is never operated. */
export async function resolveRequestTarget(chosen:number|null):Promise<RequestTarget|null> {
  if(chosen===null)return captureRequestTarget();
  let tab:chrome.tabs.Tab|undefined;
  try { tab=await chrome.tabs.get(chosen); } catch { throw new Error(TARGET_UNAVAILABLE); }
  if(!tab?.id||!Number.isInteger(tab.windowId)||tab.pendingUrl||!isWeb(tab.url))throw new Error(TARGET_UNAVAILABLE);
  return {tabId:tab.id,windowId:tab.windowId};
}
/** Note suggestions shown while composing are advisory. Only the captured
 * request tab is authoritative, and it must survive the asynchronous match. */
export async function requestSiteNotes(target: RequestTarget | null): Promise<string> {
  if (!target) return "";
  const url = async (): Promise<string> => {
    const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
    if (!tab || tab.id !== target.tabId || tab.windowId !== target.windowId || tab.pendingUrl || !isWeb(tab.url)) {
      throw new Error(TARGET_UNAVAILABLE);
    }
    return tab.url!;
  };
  const before = await url();
  const result = await callAutomationBridge<{ context?: string }>("sitenote.match", { url: before, maxBytes: 1024 });
  if (await url() !== before) throw new Error(TARGET_UNAVAILABLE);
  return result?.context ?? "";
}

export type TargetChoice={windowId:number;type:'normal'|'popup';focused:boolean;tabs:Array<{tabId:number;title:string;url:string;active:boolean}>};
/** Web tabs of normal and popup-type windows, grouped by window. Extension and Chrome pages are left out. */
export async function listRequestTargets():Promise<TargetChoice[]> {
  if(typeof chrome==='undefined'||!chrome.windows?.getAll)return [];
  const windows=await chrome.windows.getAll({populate:true,windowTypes:['normal','popup']});
  return windows.flatMap(win=>{
    const tabs=(win.tabs??[]).filter(tab=>Number.isInteger(tab.id)&&isWeb(tab.url)).map(tab=>({tabId:tab.id!,title:tab.title??'',url:tab.url!,active:!!tab.active}));
    return tabs.length&&Number.isInteger(win.id)?[{windowId:win.id!,type:win.type==='popup'?'popup' as const:'normal' as const,focused:!!win.focused,tabs}]:[];
  });
}
export function requestInstructions(requestId:string,target:RequestTarget|null,files:string[]=[],skipped:string[]=[]):string {
  const start=target?`The captured tab is ${target.tabId}; start with browser_snapshot or browser_tabs attach.`:`No tab was captured: call browser_tabs list, then attach an explicit tabId.`;
  return `Browser context: this user request is bound to browser tools, so omit requestId and operationId. ${start} An explicit tab named by the user wins. If a tool result asks for ids, use requestId=${requestId} and the returned operationId. Results include a snapshot and openTabs. Close tabs only when asked. Never reuse ids or refs from earlier requests.${uploadNote(files,skipped)}`;
}
const fileList=(names:string[])=>names.map(name=>name.slice(0,80)).join(', ');
function uploadNote(files:string[],skipped:string[]) {
  return (files.length?` Attached files you may upload with browser_upload: ${fileList(files)}.`:'')+
    (skipped.length?` Too large or too many to upload: ${fileList(skipped)}.`:'');
}
const isRealAssistant = (info: Record<string, any>) =>
  info.role === 'assistant' && (!info.v2Type || info.v2Type === 'assistant');

/**
 * Whether the request's turn is over. With `idle` (the session is known idle, read after these messages),
 * any reply in the turn settles it: a reply the server never stamped with a completion time, or one whose
 * last step asked for tools, still belongs to a run that has ended. Without a reply the run may not have begun.
 */
export function completedRequest(
  lease: Pick<RequestLease, 'messageId' | 'sessionId' | 'createdAt' | 'command'>,
  messages: Array<{ info: Record<string, any>; parts?: unknown[] }>,
  opts?: { idle?: boolean },
): boolean {
  const sessionMessages = messages.filter(({ info }) => info?.sessionID === lease.sessionId);
  if (!sessionMessages.length) return false;

  // Locate the submitted user turn. For v2 /command (where the server ignores client messageID),
  // match the first user message created at/after lease.createdAt (with small clock skew margin).
  let turnStart = sessionMessages.findIndex(({ info }) => info.role === 'user' && info.id === lease.messageId);
  if (turnStart < 0 && lease.command && typeof lease.createdAt === 'number') {
    turnStart = sessionMessages.findIndex(
      ({ info }) => info.role === 'user' && typeof info.time?.created === 'number' && info.time.created >= lease.createdAt! - 5_000,
    );
  }

  let turnMessages: Array<{ info: Record<string, any>; parts?: unknown[] }>;
  if (turnStart >= 0) {
    // Include everything after the submitted user turn so v2 steer/queue follow-ups and
    // trailing idle/skill markers from the same execution are evaluated together.
    turnMessages = sessionMessages.slice(turnStart);
  } else {
    // Fallback for fixtures/v1 slices that omit the user message and only include assistant steps.
    turnMessages = sessionMessages.filter(({ info }) => info.parentID === lease.messageId);
    // Long v2 turns (>200 raw messages) push the initial user message out of the newest slice,
    // leaving assistant steps with parentID "". When the session is idle and the slice ends with
    // an authoritative turnIdle marker created after lease.createdAt, treat the turn as completed.
    if (!turnMessages.length && opts?.idle && typeof lease.createdAt === 'number') {
      const sliceTail = sessionMessages.at(-1)?.info;
      const idleAt = typeof sliceTail?.turnIdle?.at === 'number' ? sliceTail.turnIdle.at : sliceTail?.time?.completed ?? sliceTail?.time?.created;
      if (sliceTail?.turnIdle && typeof sliceTail.turnIdle.outcome === 'string' && typeof idleAt === 'number' && idleAt >= lease.createdAt - 5_000) {
        return true;
      }
    }
  }

  if (!turnMessages.length) return false;

  // Authoritative OpenCode v2 `{ type: "idle", outcome }` settlement marker attached to the last visible message.
  const tail = turnMessages.at(-1)?.info;
  if (tail?.turnIdle && typeof tail.turnIdle.outcome === 'string') return true;

  const lastAssistant = turnMessages.filter(({ info }) => isRealAssistant(info)).at(-1)?.info;
  if (lastAssistant && opts?.idle) return true;
  return !!lastAssistant && typeof lastAssistant.time?.completed === 'number' &&
    (!!lastAssistant.error || !['tool-calls', 'unknown'].includes(lastAssistant.finish));
}

/** Waits between request-finish tries: growing, and bounded so a lost reply is asked again within seconds. */
export const FINISH_RETRY_DELAYS = [500, 1_000, 2_000, 4_000, 8_000] as const;
const FINISH_MAX_TRIES = 20;
/**
 * Tells the background a request finished and asks again while no reply arrives (a lost message, a closed
 * port, or an error reply). Any `ok` reply ends it: `result:false` means the background looked and the
 * request is not over, and the next state change or its own poll asks again. Stops when `control` is
 * cancelled (the panel unmounted or the state changed) or the stored lease is no longer this request.
 * Resolves to the background's answer, or undefined when it stopped without one.
 */
export async function finishRequest(
  send: () => Promise<{ ok?: boolean; result?: unknown } | undefined>,
  stillHeld: () => Promise<boolean>,
  control: { cancelled: boolean },
  delays: readonly number[] = FINISH_RETRY_DELAYS,
): Promise<boolean | undefined> {
  for (let attempt = 0; attempt < FINISH_MAX_TRIES && !control.cancelled; attempt++) {
    if (attempt > 0) {
      await new Promise(resolve => setTimeout(resolve, delays[Math.min(attempt - 1, delays.length - 1)]));
      if (control.cancelled) return undefined;
    }
    try { if (!(await stillHeld())) return undefined; } catch { /* storage unreadable: still ask */ }
    if (control.cancelled) return undefined;
    let reply: { ok?: boolean; result?: unknown } | undefined;
    try { reply = await send(); } catch { reply = undefined; }
    if (reply?.ok === true) return reply.result === true;
  }
  return undefined;
}
