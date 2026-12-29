import { visionEvidence } from './vision-evidence';
import { confirmationHere, confirmationOwner, pendingConfirmations, type PendingConfirmation } from '../sidepanel/confirmation-request';
import { advancedAvailable } from '../agents/capabilities';
import { OpenCodeApiError } from '../agents/errors';
import { createAgentClient } from '../agents/factory';
import type { AgentClient, Data } from '../agents/types';
import { completedRequest, leaseOf, leaseStorageValue, requestInstructions, sameLeaseScope, storedLeases, type RequestLease, type RequestTarget } from '../sidepanel/request-target';
import { uploads } from './uploads';
type Call=(method:string,params:Record<string,unknown>)=>Promise<unknown>;
type RuntimeStatusInfo = Parameters<typeof createAgentClient>[0] & { state?: string; reason?: string };
const errorCodeOf = (error: unknown): string | undefined => (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') ? (error as { code: string }).code : undefined;
const errorRetryOf = (error: unknown): string | undefined => (error && typeof error === 'object' && 'retry' in error && typeof (error as { retry?: unknown }).retry === 'string') ? (error as { retry: string }).retry : undefined;
const KEY='panelBrowserRequest';
const ORPHAN_IDLE_GRACE_MS = 30_000;
const isSelectionInProgress = (error: unknown): boolean => {
  const err = error as { code?: string; message?: string; details?: { reason?: string } } | undefined;
  if (err?.details?.reason === 'selection_in_progress') return true;
  return err?.message === 'Browser selection is in progress.' || err?.message === 'Browser selection or attach is in progress.';
};
const leases=async()=>storedLeases((await chrome.storage.local.get(KEY))[KEY]);
/** Writes are serialized by the caller's queue: only this worker writes the leases. */
const saveLeases=async(list:RequestLease[])=>{const value=leaseStorageValue(list);if(value)await chrome.storage.local.set({[KEY]:value});else await chrome.storage.local.remove(KEY);};
const forgetLease=async(requestId:string)=>saveLeases((await leases()).filter(lease=>lease.requestId!==requestId));
const beginParams=(lease:RequestLease,clientId:string,tabId:number|null)=>({requestId:lease.requestId,clientId,tabId,profileId:lease.profileId,sessionId:lease.sessionId,directory:lease.directory,...(lease.concurrent?{concurrent:true}:{})});
const TABS='panelRequestTabs';
/** A tab id only means something within one browser session, so the pinned tabs live where a browser restart clears them. */
const pinnedTabs=async():Promise<Record<string,number>>=>{
  try { const value=(await chrome.storage.session.get(TABS))[TABS];return value&&typeof value==='object'?value as Record<string,number>:{}; } catch { return {}; }
};
const pinTab=async(requestId:string,tabId:number|undefined)=>{
  try {
    const open=new Set((await leases()).map(lease=>lease.requestId));
    const tabs=Object.fromEntries(Object.entries(await pinnedTabs()).filter(([id])=>open.has(id)));
    if(tabId!==undefined)tabs[requestId]=tabId;
    await chrome.storage.session.set({[TABS]:tabs});
  } catch { /* Without the pin a request is begun again without a tab; nothing else depends on it. */ }
};
/** `concurrent` says whether conversations may run browser requests side by side; otherwise any open request blocks a new one, as before. */
export function panelRequests(call:Call,concurrent:()=>boolean|Promise<boolean>=()=>false,
  publish?:(reasons:Record<string,"permission"|"question">)=>void) {
  let tail:Promise<unknown>=Promise.resolve();
  const serial=<T>(work:()=>Promise<T>)=>{const next=tail.then(work);tail=next.catch(()=>{});return next;};
  const probes=new Map<string,Promise<RuntimeStatusInfo|null>>();
  const management=new Map<string,{generation:number;active:number}>();
  const state=(id:string)=>{let value=management.get(id);if(!value){value={generation:0,active:0};management.set(id,value);}return value;};
  const check=(id:string,generation:number)=>{const current=state(id);if(current.active||current.generation!==generation)throw Error('실행 환경 설정이 변경 중이거나 변경됐습니다. 상태를 확인한 뒤 다시 요청하세요.');};
  const runtimeStatus=(profileId:string,shared:boolean)=>{
    const generation=state(profileId).generation;check(profileId,generation);
    const pending=shared?probes.get(profileId):undefined;
    if(pending)return pending;
    const lookup=call('runtime.status',{profileId,includeConnection:true}).catch(error=>{
      if(errorCodeOf(error)==='INVALID_PARAMS'&&(error as {message?:unknown})?.message==='Unknown runtime profile')return null;
      throw error;
    }).then(value=>{check(profileId,generation);return value as RuntimeStatusInfo|null;});
    if(!shared)return lookup;
    const tracked=lookup.finally(()=>{if(probes.get(profileId)===tracked)probes.delete(profileId);});
    probes.set(profileId,tracked);return tracked;
  };
  type Discovery={kind:'gone'}|{kind:'error'}|{kind:'ready';api:AgentClient};
  const discover=async(lease:RequestLease,shared=true):Promise<Discovery>=>{
    // Concurrent completion/prepare reads must not contend for the Bridge's
    // runtime lock and mistake the other read for a starting runtime.
    let runtime=await runtimeStatus(lease.profileId,shared);
    for(let attempt=0;attempt<4&&runtime?.state==='starting'&&runtime?.reason==='PROFILE_OPERATION_IN_PROGRESS';attempt++){
      await new Promise(resolve=>setTimeout(resolve,250));
      runtime=await runtimeStatus(lease.profileId,shared);
    }
    if(runtime===null||runtime?.state==='stopped')return {kind:'gone'};
    if(runtime?.state==='error')return lease.instance?{kind:'gone'}:{kind:'error'};
    if(lease.instance && runtime?.state==='ready' && lease.instance!==runtime.instance)return {kind:'gone'};
    if(runtime?.state!=='ready')throw Error('실행 환경의 상태를 아직 확인하지 못했습니다. 잠시 후 다시 시도하세요.');
    return {kind:'ready',api:createAgentClient({...runtime,directory:lease.directory,rpc:call})};
  };
  const client=async(lease:RequestLease,shared=true)=>{const found=await discover(lease,shared);return found.kind==='ready'?found.api:null;};
  async function end(lease:RequestLease,clientId:string,abort=false) {
    try { await call('request.end',{requestId:lease.requestId,clientId,...(abort?{abort:true}:{})}); }
    catch(error) { if(errorCodeOf(error)!=='OPERATION_INVALID')throw error; }
    uploads.forget(lease.requestId);
    await forgetLease(lease.requestId);
  }
  async function completion(saved:RequestLease,unattended=false):Promise<{abort:boolean}|null> {
    const found=await discover(saved);
    // A removed or stopped profile must not hold all other profiles hostage. Closing
    // the Bridge gate is still mandatory before forgetting its durable lease.
    if(found.kind==='gone')return {abort:true};
    // A live runtime can fail one readiness probe while its session is still working.
    // Only a user-initiated new request may clear it; background polling retains it.
    if(found.kind==='error')return unattended?null:{abort:true};
    const api=found.api;
    if (api.getDelivery) {
      const receipt=await api.getDelivery(saved.sessionId,saved.messageId);
      if (receipt==="completed") return {abort:false};
      if (receipt==="gone" || receipt==="interrupted") return {abort:true};
      // A cold native load can take longer than OpenCode's orphan grace
      // window. Keep the owner until the full agent.send deadline has elapsed.
      if (receipt==="unseen" && typeof saved.createdAt==="number" && Date.now()-saved.createdAt>=150_000) return {abort:true};
      return null;
    }
    // Messages first, then the state: idle read after a reply proves that run ended. Read the other way
    // round, an idle state from before the run began could be paired with its first, unfinished reply.
    const messages=await api.listMessages(saved.sessionId).catch(error=>{
      if(error instanceof OpenCodeApiError&&error.status===404)return null;
      throw error;
    });
    const statuses=await api.getSessionStatuses();
    if(['busy','retry'].includes(statuses[saved.sessionId]?.type))return null;
    if(messages===null||completedRequest(saved,messages))return {abort:false};
    // `unread` is what a list that cannot be read counts as.
    const waitsOnUser=async(unread:boolean)=>{
      const [questions,permissions,inbox]=await Promise.all([
        api.listPendingQuestions().catch(()=>null),
        api.listPendingPermissions().catch(()=>null),
        api.listInbox?api.listInbox(saved.sessionId).catch(()=>null):Promise.resolve([]),
      ]);
      if(questions===null||permissions===null||inbox===null)return unread;
      const hasPending=(items:Data[])=>Array.isArray(items)&&items.some(item=>item?.sessionID===saved.sessionId);
      return hasPending(questions)||hasPending(permissions)||(Array.isArray(inbox)&&inbox.length>0);
    };
    // Idle with a reply in this turn: the run ended even if the reply never got a completion time. Ended at
    // once, so an unreadable pending list keeps the lease rather than counting as nothing pending.
    if(completedRequest(saved,messages,{idle:true}))return await waitsOnUser(true)?null:{abort:false};
    // Safe orphan recovery: no reply at all, idle past the grace window, and nothing pending: release the deadlocked lease.
    if(typeof saved.createdAt==='number'&&Date.now()-saved.createdAt>=ORPHAN_IDLE_GRACE_MS&&!await waitsOnUser(false))return {abort:true};
    return null;
  }
  async function complete(saved:RequestLease,clientId:string) {
    const result=await completion(saved);
    if(!result)return false;
    await end(saved,clientId,result.abort);return true;
  }
  async function observeCompletion(scope?:Pick<RequestLease,'profileId'|'directory'|'sessionId'>) {
    const data=await chrome.storage.local.get([KEY,'clientId']);
    if(typeof data.clientId!=='string')return false;
    const saved=storedLeases(data[KEY]).filter(lease=>!scope||sameLeaseScope(lease,scope));
    let ended=false,failure:unknown,failed=false;
    // One conversation that cannot be read must not keep the finished requests of the others open.
    for(const lease of saved){
      try { if(await observeOne(lease,data.clientId))ended=true; }
      catch(error) { if(!failed){failed=true;failure=error;} }
    }
    if(failed)throw failure;
    return ended;
  }
  async function observeOne(saved:RequestLease,clientId:string) {
    const generation=state(saved.profileId).generation;check(saved.profileId,generation);
    // Network probes must never hold the mutation queue needed by Stop.
    const result=await completion(saved,true);
    if(!result)return false;
    return serial(async()=>{
      check(saved.profileId,generation);
      const current=await chrome.storage.local.get([KEY,'clientId']);
      const active=storedLeases(current[KEY]).find(lease=>lease.requestId===saved.requestId);
      if(current.clientId!==clientId||!active||active.requestId!==saved.requestId||active.messageId!==saved.messageId||active.profileId!==saved.profileId||active.directory!==saved.directory||active.sessionId!==saved.sessionId)return false;
      await end(saved,clientId,result.abort);return true;
    });
  }
  let polling=false,again=false;
  return {
    vision:async(requestId:unknown,args:Record<string,unknown>)=>{
      if(typeof requestId!=='string')return false;
      try{
        const saved=(await leases()).find(lease=>lease.requestId===requestId);
        if(!saved||saved.vision?.image!=='supported'||!saved.vision.toolcall)return false;
        const generation=state(saved.profileId).generation;check(saved.profileId,generation);
        const api=await client(saved);if(!api||api.capabilities?.pointerEvidence===false)return false;
        const before=await api.getSessionStatuses({timeoutMs:2000});
        const [messages,catalogue]=await Promise.all([api.listMessages(saved.sessionId,{timeoutMs:2000}),api.getProviderCatalog({timeoutMs:2000})]);
        const after=await api.getSessionStatuses({timeoutMs:2000});
        check(saved.profileId,generation);
        const current=(await leases()).find(lease=>lease.requestId===requestId);
        return JSON.stringify(current)===JSON.stringify(saved)&&visionEvidence(saved,args,messages,catalogue,before)&&visionEvidence(saved,args,messages,catalogue,after);
      }catch{return false;}
    },
    manageProfile:async<T>(profileId:string,work:()=>Promise<T>)=>{
      const current=state(profileId);current.generation++;current.active++;probes.delete(profileId);
      try{return await work();}finally{current.generation++;current.active--;probes.delete(profileId);}
    },
    discard:(requestId:string)=>serial(async()=>{
      const saved=(await leases()).find(lease=>lease.requestId===requestId);
      if(!saved)return;
      const {clientId}=await chrome.storage.local.get('clientId');
      if(typeof clientId!=='string')throw Error('Browser client unavailable');
      await end(saved,clientId);
    }),
    prepare:(lease:RequestLease,target:RequestTarget|null,previousOperationId?:string,files?:unknown,skippedFiles?:unknown)=>{
      const generation=state(lease.profileId).generation;
      return serial(async()=>{
      check(lease.profileId,generation);
      const {clientId}=await chrome.storage.local.get('clientId');
      if(typeof clientId!=='string')throw Error('브라우저 연결을 먼저 확인하세요.');
      // A conversation runs one request at a time; without concurrency every open request must finish first.
      const open=await leases(),side=await concurrent();
      const blocking=side?open.filter(saved=>sameLeaseScope(saved,lease)):open;
      for(const saved of blocking)if(!await complete(saved,clientId))throw Error('이전 요청이 아직 실행 중이거나 완료를 확인하지 못했습니다. 완료를 기다리거나 해당 세션에서 응답을 중단하세요.');
      // Other conversations keep running, but a finished request or one whose profile is gone is let go, as before.
      if(side)for(const saved of open.filter(saved=>!sameLeaseScope(saved,lease)))await complete(saved,clientId).catch(()=>false);
      if(!blocking.length&&previousOperationId) {
        const api=await client(lease);
        if(!api)throw Error('이전 작업의 실행 상태를 확인하지 못했습니다. 해당 작업을 중단한 뒤 다시 시도하세요.');
        const statuses=await api.getSessionStatuses();
        if(Object.values(statuses).some(s=>['busy','retry'].includes(s?.type)))throw Error('실행 중인 요청이 있어 이전 작업 탭을 해제하지 않았습니다.');
        await call('operation.abort',{operationId:previousOperationId});
      }
      check(lease.profileId,generation);
      const begun:RequestLease={...lease,...(side?{concurrent:true as const}:{})};
      await saveLeases([...(await leases()).filter(saved=>saved.requestId!==lease.requestId),begun]);
      await pinTab(lease.requestId,target?.tabId);
      try {
        check(lease.profileId,generation);
        // Another conversation's attach briefly holds browser selection; wait for it instead of failing the send.
        for(let attempt=0;;attempt++){try{await call('request.begin',beginParams(begun,clientId,target?.tabId??null));break;}
          catch(error){if(!side||attempt>=15||!isSelectionInProgress(error))throw error;await new Promise(resolve=>setTimeout(resolve,200));check(lease.profileId,generation);}}
        check(lease.profileId,generation);
      }
      catch(error){
        if(state(lease.profileId).generation!==generation||state(lease.profileId).active){await end(lease,clientId,true);throw error;}
        // A lost acknowledgement may have reserved the request. Keep its identity
        // so Stop can release it instead of silently forgetting the owner.
        const errCode=errorCodeOf(error), errRetry=errorRetryOf(error);
        if((errCode&&['BROWSER_BUSY','OPERATION_INVALID','INVALID_PARAMS','FORBIDDEN_METHOD'].includes(errCode))||(errCode==='BROWSER_DISCONNECTED'&&errRetry==='safe'))await forgetLease(lease.requestId);
        throw error;
      }
      const attached=uploads.register(lease.requestId,files);
      const leftOut=Array.isArray(skippedFiles)?skippedFiles.filter((name):name is string=>typeof name==='string').slice(0,20):[];
      const features=await chrome.storage.local.get(['advancedBrowser','trustedInput']);
      return {requestId:lease.requestId,system:requestInstructions(lease.requestId,target,attached.accepted,[...leftOut,...attached.skipped])+` Advanced browser features: ${advancedAvailable()&&features.advancedBrowser===true?"enabled":"disabled"}; debugger input: ${features.trustedInput===true?"enabled":"disabled"}. Image input for this request: ${lease.vision?.image??"unknown"}. Visual coordinate actions require image input and tool calling; do not guess coordinates without reading a screenshot. browser_dialog handles pending page dialogs. browser_downloads lists candidates; unbound downloads must be selected by the user in the panel.`};
    });},
    finish:(scope:Pick<RequestLease,'profileId'|'directory'|'sessionId'>)=>observeCompletion(scope),
    /** Once the Bridge link (re)opens: the Bridge reclaims a request whose browser stayed away past its grace, so
     *  every request still running is begun again (a live one is unchanged); a finished one is ended as polling would.
     *  One the Bridge says already ended is let go; any other refusal keeps the lease for polling or Stop, without retrying. */
    resume:async()=>{
      const {clientId}=await chrome.storage.local.get('clientId');
      if(typeof clientId!=='string')return;
      for(const saved of await leases()){
        // A profile being stopped, restarted or removed settles its own requests: never begin one again under it.
        const generation=state(saved.profileId).generation;
        if(state(saved.profileId).active)continue;
        // Network probes stay outside the queue Stop needs; a state that cannot be read counts as still running.
        const result=await completion(saved,true).catch(()=>null);
        await serial(async()=>{
          if(state(saved.profileId).active||state(saved.profileId).generation!==generation)return;
          if(!(await leases()).some(lease=>lease.requestId===saved.requestId))return;
          if(result){await end(saved,clientId,result.abort);return;}
          try { await call('request.begin',beginParams(saved,clientId,(await pinnedTabs())[saved.requestId]??null)); }
          catch(error) { if(errorCodeOf(error)==='OPERATION_INVALID'){uploads.forget(saved.requestId);await forgetLease(saved.requestId);} }
        }).catch(()=>{});
      }
    },
    /** A saved request whose session waits for the user's answer; only a hint, so it never throws. */
    attention:(()=>{
      let inflight:Promise<{waiting:boolean;kind?:'question'|'permission'}>|null=null;
      return ():Promise<{waiting:boolean;kind?:'question'|'permission'}>=>{
        if(inflight)return inflight;
        const run=(async():Promise<{waiting:boolean;kind?:'question'|'permission'}>=>{
          try {
            const reasons: Record<string,"permission"|"question"> = {};
            const open = await leases();
            let pending: Promise<PendingConfirmation[]> | undefined;
            const hints = await Promise.all(open.map(async saved=>{
              try {
                const api = await client(saved);
                if (!api) return;
                const [questions,permissions] = await Promise.all([api.listPendingQuestions(),api.listPendingPermissions()]);
                const mine=(items:Data[])=>Array.isArray(items)&&items.some(item=>item?.sessionID===saved.sessionId);
                let ownsForm = false;
                for (const form of Array.isArray(questions) ? questions : []) {
                  if (!confirmationHere(form,saved.directory)) continue;
                  pending ??= call("confirmation.pending",{}).then(pendingConfirmations).catch(()=>[]);
                  const owner = confirmationOwner(form,saved,open,await pending,questions);
                  if (!owner) reasons.$global = "question";
                  else if (owner === saved.requestId) ownsForm = true;
                }
                if (mine(questions)) return "question" as const;
                if (mine(permissions)) return "permission" as const;
                if (ownsForm) return "question" as const;
              } catch { /* Another profile may still need an answer. */ }
            }));
            for (const [index,item] of open.entries()) {
              const reason=hints[index];
              if (reason) reasons[item.requestId]=reason;
            }
            publish?.(reasons);
            const kind=hints.find(Boolean) ?? reasons.$global;
            return kind?{waiting:true,kind}:{waiting:false};
          } catch { return {waiting:false}; }
        })().finally(()=>{ if(inflight===run)inflight=null; });
        inflight=run;
        return run;
      };
    })(),
    reconcile:async()=>{
      // Asked again while a pass runs (the panel closing mid-pass): one more pass follows, so the request is not lost.
      if(polling){again=true;return false;}
      polling=true;
      let ended=false,failed=false,failure:unknown;
      try {
        do {
          again=false;
          try { if(await observeCompletion())ended=true; }
          catch(error) { if(!failed){failed=true;failure=error;} }
        } while(again);
      } finally { polling=false; }
      if(failed)throw failure;
      return ended;
    },
    removeProfile:(profileId:string)=>serial(async()=>{
      const data=await chrome.storage.local.get([KEY,'clientId']);
      if(typeof data.clientId!=='string')return;
      for(const saved of storedLeases(data[KEY]))if(saved.profileId===profileId)await end(saved,data.clientId,true);
    }),
    cancel:(scope:Pick<RequestLease,'profileId'|'directory'|'sessionId'> & {requestId?:string})=>serial(async()=>{
      const open=await leases();
      if(!open.length)return false;
      const saved=leaseOf(open,scope);
      if(!saved)return;
      if(scope.requestId&&scope.requestId!==saved.requestId)return;
      const {clientId}=await chrome.storage.local.get('clientId');
      if(typeof clientId!=="string")throw Error("Browser client unavailable");
      await end(saved,clientId,true);
      // User Stop already closed the gate and cleared the lease. The panel also
      // attempts /abort using its captured connection if discovery is unavailable.
      // Stop never waits for a shared completion probe. A busy discovery falls
      // back to the panel's already captured connection after closing the gate.
      const api=await client(saved,false).catch(()=>null);
      if(!api)return {handled:true,abortSent:false};
      try { await api.abortSession(saved.sessionId); }
      catch(error) { if(!(error instanceof OpenCodeApiError && error.status===404))throw error; }
      return {handled:true,abortSent:true};
    }),
  };
}
