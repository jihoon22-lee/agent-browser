import { ProtocolError } from '../protocol/errors';
import { aborted, interruptible } from './tabs';
import { clipText } from '../content/text';
export type TrackedDownload={id:number;operationId:string;bound:boolean;at?:number};
export const downloadSummary=(d:chrome.downloads.DownloadItem)=>({id:d.id,filename:d.filename.split(/[\\/]/).at(-1)??'',state:d.state,complete:d.state==='complete',bytesReceived:d.bytesReceived,totalBytes:d.totalBytes>=0?d.totalBytes:null,error:d.error??null,paused:d.paused,danger:d.danger});
export function matchingDownload(items:TrackedDownload[],operationId:string,id:number) {
 const item=items.find(d=>d.operationId===operationId&&d.id===id);
 if(!item?.bound)throw new ProtocolError('ELEMENT_NOT_INTERACTABLE','Select this download in the browser panel first. Time or URL alone cannot prove which action created it.');
 return item;
}
const KEY='advancedDownloads',WINDOW='advancedDownloadWindow';
/** The largest PDF savePdf hands to Chrome as a data: URL (12 MiB is what that path was proven with). */
const PDF_LIMIT=12*1024*1024,PDF_WAIT_MS=10_000;
/** Reserved by Windows as file names, also before an extension (NUL.txt). */
const RESERVED=/^(con|prn|aux|nul|com\d|lpt\d)$/i;
/** A Downloads file name from the page title: no path or characters Windows refuses, never empty, always .pdf. */
export function pdfFileName(title:unknown){
 const base=clipText(String(title??'').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g,' ').replace(/\s+/g,' ').trim().replace(/\.pdf$/i,''),80).replace(/^[\s.]+|[\s.]+$/g,'');
 return `${!base||RESERVED.test(base.split('.')[0]!.trim())?'page':base}.pdf`;
}
/** Prints a tab through Chrome's debugger: `ensure` attaches it (trusted input), `print` returns base64 PDF data. */
export type PdfPrinter={ensure(tabId:number):Promise<boolean>;print(tabId:number):Promise<string>};
/** `active` names the operation a new download belongs to: only when exactly one of this browser's
 * operations runs, since Chrome does not say which tab started a download. `live` says whether an operation still runs. */
export function downloads(active:()=>string|undefined,enabled:()=>boolean,live:(operationId:string)=>boolean=operationId=>active()===operationId,printer?:PdfPrinter) {
 let queue:Promise<unknown>=Promise.resolve();
 const serial=<T>(fn:()=>Promise<T>)=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;};
 const read=async():Promise<TrackedDownload[]>=>{const data=(await chrome.storage.session.get(KEY))[KEY];return Array.isArray(data)?data.filter(d=>Date.now()-d.at<3600000).slice(-30):[];};
 const save=(items:TrackedDownload[])=>chrome.storage.session.set({[KEY]:items.slice(-30)});
 const granted=async()=>{if(!enabled()||!await chrome.permissions.contains({permissions:['downloads']}))throw new ProtocolError('FORBIDDEN_METHOD','Enable advanced browser features and allow download access in Settings.');};
 const created=(item:chrome.downloads.DownloadItem)=>{const op=active();if(!op||!enabled())return;void serial(async()=>{await granted();const items=await read();if(!items.some(d=>d.id===item.id)){items.push({id:item.id,operationId:op,bound:false,at:Date.now()});await save(items);}}).catch(()=>{});};
 let source:typeof chrome.downloads.onCreated|undefined;
 const listen=()=>{const next=chrome.downloads?.onCreated;if(next&&next!==source){source?.removeListener(created);next.addListener(created);source=next;}};
 listen();chrome.permissions.onAdded?.addListener(listen);
 const reconcile=()=>serial(async()=>{
   await granted();const window=(await chrome.storage.session.get(WINDOW))[WINDOW] as {operationId:string;at:number}|undefined;
   const op=active();if(!window||window.operationId!==op||Date.now()-window.at>3600000)return;
   const recent=await chrome.downloads.search({startedAfter:new Date(window.at).toISOString(),orderBy:['-startTime'],limit:30});
   const items=await read();for(const item of recent)if(!items.some(d=>d.id===item.id))items.push({id:item.id,operationId:op!,bound:false,at:Date.now()});
   if(active()===op)await save(items);
 });

 return {
  observe:(operationId:string|undefined)=>serial(async()=>{if(!operationId){await chrome.storage.session.remove?.(WINDOW).catch(()=>chrome.storage.session.set({[WINDOW]:undefined}));return;}const old=(await chrome.storage.session.get(WINDOW))[WINDOW] as {operationId?:string}|undefined;if(old?.operationId!==operationId)await chrome.storage.session.set({[WINDOW]:{operationId,at:Date.now()}});}),
  async list(operationId:string) {await granted();await queue;await reconcile();const items=(await read()).filter(d=>d.operationId===operationId);const result=[];
   for(const item of items){const [d]=await chrome.downloads.search({id:item.id});if(d)result.push({...downloadSummary(d),bound:item.bound});}await granted();return {downloads:result,note:'Unbound items are candidates, not proof of this task completing. Select the matching file in the browser panel.'};},
  bind:(operationId:string,id:number)=>serial(async()=>{await granted();if(!live(operationId))throw new ProtocolError('OPERATION_INVALID','The operation is no longer active.');const items=await read(),item=items.find(d=>d.operationId===operationId&&d.id===id);if(!item)throw new ProtocolError('INVALID_PARAMS','Unknown download candidate.');item.bound=true;await save(items);return {bound:true};}),
  async handle(p:Record<string,unknown>,signal:AbortSignal) {
   const op=String(p.operationId);if(p.action==='list'||p.action===undefined)return this.list(op);
   await granted();await queue;matchingDownload(await read(),op,Number(p.downloadId));
   const timeout=p.action==='wait'?Math.min(30000,Math.max(100,Number(p.timeoutMs??5000))):0,deadline=Date.now()+timeout;
   do {aborted(signal);await granted();if(!live(op))throw new ProtocolError('OPERATION_INVALID','The operation ended.');
     const [item]=await chrome.downloads.search({id:Number(p.downloadId)});if(!item)throw new ProtocolError('ELEMENT_NOT_FOUND','Chrome no longer has this download.');
     const data=downloadSummary(item);if(item.paused||!['safe','accepted','allowlistedByPolicy','deepScannedSafe'].includes(item.danger))return {...data,bound:true,userDecisionRequired:true};if(p.action!=='wait'||item.state!=='in_progress')return {...data,bound:true};
     await interruptible(new Promise(r=>setTimeout(r,Math.min(250,Math.max(0,deadline-Date.now())))),signal);
   }while(Date.now()<deadline);
   aborted(signal);throw new ProtocolError('TIMEOUT','Download is still pending. It was not restarted or cancelled.','safe');
  },
  /** Prints the operation's page and saves it to Downloads as one PDF. Nothing is saved when the page
   * changed while printing; once Chrome has the file it is never saved again, finished or not. */
  async savePdf(p:Record<string,unknown>,page:{title?:string;topDocument():Promise<string|undefined>},signal:AbortSignal,started:()=>void,waitMs=PDF_WAIT_MS) {
   const op=String(p.operationId),tabId=Number(p.tabId);
   await granted();
   if(!printer||!await printer.ensure(tabId))throw new ProtocolError('FORBIDDEN_METHOD','savePdf prints through Chrome\'s debugger, which only trusted input attaches. Turn on trusted input in Settings, or Chrome\'s debugger is unavailable for this tab.');
   aborted(signal);
   const before=await page.topDocument();
   const data=await interruptible(printer.print(tabId),signal);
   if(!before||await page.topDocument()!==before)throw new ProtocolError('STALE_ELEMENT','The page changed while it was printed, so nothing was saved. Take a fresh browser_snapshot, then save again.','safe',{executed:false});
   // base64 of "%PDF-"; anything else is not what Chrome prints.
   if(typeof data!=='string'||!data.startsWith('JVBERi0'))throw new ProtocolError('INTERNAL','Chrome did not return a PDF. Nothing was saved.');
   const size=Math.floor(data.length*3/4)-(data.endsWith('==')?2:data.endsWith('=')?1:0);
   if(size>PDF_LIMIT)throw new ProtocolError('UNSUPPORTED_PAGE',`This page prints to a ${(size/1048576).toFixed(1)} MiB PDF; savePdf saves up to 12 MiB. Nothing was saved.`);
   aborted(signal);await granted();
   if(!live(op))throw new ProtocolError('OPERATION_INVALID','The operation ended.');
   started();
   // A refused call starts nothing, so one more try under a plain name cannot save the page twice.
   const saveAs=(filename:string)=>chrome.downloads.download({url:`data:application/pdf;base64,${data}`,filename,conflictAction:'uniquify',saveAs:false});
   const id=await saveAs(pdfFileName(page.title)).catch(()=>saveAs('page.pdf')).catch((error:unknown)=>{
     throw new ProtocolError('UNSUPPORTED_PAGE',`Chrome refused to save the PDF (${clipText(String((error as Error)?.message??error),200)}). Nothing was saved.`);
   });
   // This operation made the file, so it is bound here, whichever of this and Chrome's onCreated runs first.
   await serial(async()=>{const items=await read(),item=items.find(d=>d.id===id);if(item){item.operationId=op;item.bound=true;}else items.push({id,operationId:op,bound:true,at:Date.now()});await save(items);});
   const deadline=Date.now()+waitMs;
   let item:chrome.downloads.DownloadItem|undefined;
   // Bounded and never a second save: a cancel now ends the wait, not the saved file.
   while(true){[item]=await chrome.downloads.search({id});if(!item||item.state!=='in_progress'||Date.now()>=deadline||signal.aborted)break;await new Promise(r=>setTimeout(r,100));}
   if(!item)throw new ProtocolError('EXECUTION_UNKNOWN','Chrome started saving the PDF but no longer lists the download. Check Downloads before saving again.','unsafe');
   const saved={...downloadSummary(item),bound:true,size};
   return saved.complete?saved:{...saved,note:'Chrome has not finished saving this PDF (it may be asking where to save it). Check it with status/wait and this downloadId; it was not saved again.'};
  },
 };
}
