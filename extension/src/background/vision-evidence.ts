import { nestedToolCalls } from '../sidepanel/tool-names.ts';
import type { UiMessage } from '../agents/types';
/**
 * v1 MCP calls share a proxy. Correlate the exact running root tool row, not merely the selected model.
 * In Code Mode the root row is `execute` and the pointer call is one of its running nested calls.
 */
const POINTER=['browser_pointer','browser_browser_pointer','agentbrowser_browser_pointer'];
const NESTED_POINTER=['browser.browser_pointer','agentbrowser.browser_pointer'];
type ToolPart = { type?: string; tool?: string; state?: { status?: string; input?: Record<string, unknown>; metadata?: unknown; [k: string]: unknown } };
type VisionCatalog = { all?: Array<{ id?: string; models?: Record<string, { capabilities?: { input?: { image?: boolean }; toolcall?: boolean } }> }>; connected?: string[] };
function pointerCalls(part: ToolPart | undefined): Array<Record<string, unknown> | undefined> {
 if(part?.type!=='tool'||part.state?.status!=='running')return [];
 if(part.tool==='execute')return nestedToolCalls(part.state).filter(call=>call.status==='running'&&NESTED_POINTER.includes(call.tool)).map(call=>call.input as Record<string,unknown>|undefined);
 return POINTER.includes(part.tool??'')?[part.state.input]:[];
}
const fields=['captureId','mode','x','y','toX','toY','deltaX','deltaY'] as const;
function argumentsKey(input:Record<string,unknown>={}) {
 return JSON.stringify(fields.map(k=>[k,input[k]??(k==='mode'?'click':k==='deltaX'||k==='deltaY'?0:null)]));
}
export function visionEvidence(lease:{sessionId:string;messageId:string},args:Record<string,unknown>,messages:UiMessage[],catalogue:VisionCatalog|null|undefined,statuses:Record<string,{type?:string}>) {
 if(statuses?.[lease.sessionId]?.type!=='busy'||Object.entries(statuses??{}).some(([id,s])=>id!==lease.sessionId&&['busy','retry'].includes(s.type??'')))return false;
 const matches=messages.filter(m=>m.info?.role==='assistant'&&m.info.sessionID===lease.sessionId&&m.info.parentID===lease.messageId&&m.info.time?.completed==null)
  .flatMap(m=>(m.parts??[]).flatMap(p=>pointerCalls(p as ToolPart)).filter((input:Record<string,unknown>|undefined)=>argumentsKey(input)===argumentsKey(args)).map(()=>m.info));
 if(matches.length!==1)return false;
 const info=matches[0]!,provider=catalogue?.all?.find(p=>p.id===info.providerID),model=provider?.models?.[info.modelID];
 return catalogue?.connected?.includes(info.providerID)===true&&model?.capabilities?.input?.image===true&&model?.capabilities?.toolcall===true;
}
