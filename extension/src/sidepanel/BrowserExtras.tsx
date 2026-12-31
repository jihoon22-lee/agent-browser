import {useEffect,useState} from 'react';
import {friendlyError} from './error-text';
import {focusTab} from './focus-tab';
type Item={id:number;filename:string;state:string;bound:boolean;complete:boolean};
export type AdvancedNotice={recovery:boolean;tabId?:number;dialog?:{message:string;type:string}};
/** The user has seen what the page made of an interrupted input: nothing holds its next one back. */
export const letInputGoOn=(tabId:number)=>chrome.runtime.sendMessage({kind:'input-recovery-clear',tabId}).then(r=>r?.ok===true,()=>false);
export function useAdvancedNotice(operationId:string|undefined,active:boolean):AdvancedNotice {
 const [notice,setNotice]=useState<AdvancedNotice>({recovery:false});
 useEffect(()=>{
  setNotice({recovery:false});
  if(!operationId||!active)return;
  let live=true;
  const poll=()=>void chrome.runtime.sendMessage({kind:'advanced-status',operationId}).then(r=>{
   if(!live||!r?.ok)return;
   const nextRecovery=r.result.inputRecoveryRequired===true;
   const nextDialog=r.result.dialog as {message:string;type:string}|undefined,tabId=r.result.tabId as number|undefined;
   setNotice(prev=>prev.recovery===nextRecovery&&prev.tabId===tabId&&prev.dialog?.type===nextDialog?.type&&prev.dialog?.message===nextDialog?.message?prev:{recovery:nextRecovery,tabId,dialog:nextDialog});
  }).catch(()=>{});
  poll();
  const timer=setInterval(poll,1500);
  return()=>{live=false;clearInterval(timer);};
 },[operationId,active]);
 return notice;
}
export function InterruptedInput({tabId}:{tabId?:number}) {
 const [state,setState]=useState<'open'|'done'|'failed'>('open');
 useEffect(()=>setState('open'),[tabId]);
 if(!tabId||state==='done')return null;
 return <div className="notice interrupted-input" role="alert">
  <p>입력이 중간에 멈춰 이 페이지의 자동 조작을 잠시 멈췄습니다. 어디까지 입력됐는지 페이지에서 확인해 주세요.</p>
  {state==='failed'&&<p>이어가지 못했습니다. 다시 누르거나 페이지를 새로고침하세요.</p>}
  <div className="toolbar"><button type="button" className="primary" onClick={()=>void letInputGoOn(tabId).then(ok=>setState(ok?'done':'failed'))}>확인했어요, 계속</button><button type="button" onClick={()=>void focusTab(tabId)}>탭 보기</button></div>
 </div>;
}
const DOWNLOAD_STATE:Record<string,string>={in_progress:'받는 중',complete:'다 받음',interrupted:'중단됨'};
/** Files saved while this operation ran. Chrome does not say which tab saved one, so the user points it out. */
function TaskDownloads({operationId}:{operationId:string}) {
 const [items,setItems]=useState<Item[]>([]),[message,setMessage]=useState('');
 const ask=async(kind:string,extra={})=>{
  const reply=await chrome.runtime.sendMessage({kind,operationId,...extra}).catch((error:unknown)=>({ok:false,error}));
  if(reply?.ok)return reply.result;
  setMessage(friendlyError(reply?.error?.message??'다운로드를 확인하지 못했습니다.').text);
 };
 const load=async()=>{const found=await ask('downloads-list');if(found){setItems(found.downloads);setMessage('');}};
 useEffect(()=>{setItems([]);void load();const timer=setInterval(()=>void load(),2000);return()=>clearInterval(timer);},[operationId]);
 if(!items.length&&!message)return null;
 return <><h3>작업 중 받은 파일</h3><p className="muted">이 작업이 받은 파일을 고르면 에이전트가 다 받아졌는지 확인합니다.</p>
  {message&&<p role="status">{message}</p>}
  <ul className="task-downloads">{items.map(d=><li key={d.id}><span><strong>{d.filename}</strong> {DOWNLOAD_STATE[d.state]??d.state}</span>{d.bound?<span className="muted">이 작업의 파일</span>:<button type="button" onClick={()=>void ask('download-bind',{downloadId:d.id}).then(load)}>이 파일이에요</button>}</li>)}</ul></>;
}
export function BrowserExtras({operationId,visible,notice}:{operationId:string;visible:boolean;notice?:AdvancedNotice}) {
 const [downloads,setDownloads]=useState(false);
 useEffect(()=>{
  const permissions=chrome.permissions;
  if(!permissions)return;
  let live=true;
  const read=()=>void permissions.contains({permissions:['downloads']}).then(on=>{if(live)setDownloads(on);}).catch(()=>{});
  read();permissions.onAdded?.addListener(read);permissions.onRemoved?.addListener(read);
  return()=>{live=false;permissions.onAdded?.removeListener(read);permissions.onRemoved?.removeListener(read);};
 },[]);
 const polled=useAdvancedNotice(operationId,visible&&!notice);
 const {recovery,dialog,tabId}=notice??polled;
 return <>{recovery&&<InterruptedInput tabId={tabId}/>}{dialog&&<p className="notice" role="status">웹페이지 {dialog.type}: {dialog.message} · 에이전트가 응답하거나 Chrome에서 직접 처리할 수 있습니다.</p>}
 {downloads&&visible&&<TaskDownloads operationId={operationId}/>}</>;
}
