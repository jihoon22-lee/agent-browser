import { isWeb } from '../background/tabs';
export type RequestTarget = { tabId: number; windowId: number };
export type RequestLease = { requestId: string; messageId: string; sessionId: string; profileId: string; directory: string; createdAt?: number; command?: boolean; vision?: {model:string;image:'supported'|'unsupported'|'unknown';toolcall:boolean};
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

export function completedRequest(
  lease: Pick<RequestLease, 'messageId' | 'sessionId' | 'createdAt' | 'command'>,
  messages: Array<{ info: Record<string, any>; parts?: unknown[] }>,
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
  }

  if (!turnMessages.length) return false;

  // Authoritative OpenCode v2 `{ type: "idle", outcome }` settlement marker attached to the last visible message.
  const tail = turnMessages.at(-1)?.info;
  if (tail?.turnIdle && typeof tail.turnIdle.outcome === 'string') return true;

  const lastAssistant = turnMessages.filter(({ info }) => isRealAssistant(info)).at(-1)?.info;
  return !!lastAssistant && typeof lastAssistant.time?.completed === 'number' &&
    (!!lastAssistant.error || !['tool-calls', 'unknown'].includes(lastAssistant.finish));
}
