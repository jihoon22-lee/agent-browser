import type { Page } from '@playwright/test';
import type { World } from './harness';
declare const chrome:any;

/** Chrome tab id of a Playwright page by CDP target id (URL matching breaks when two tabs share a URL). */
export async function tabIdOf(world:World,page:Page,cache:WeakMap<Page,string>):Promise<number|null>{
  try{
    let targetId=cache.get(page);
    if(!targetId){const cdp=await world.context.newCDPSession(page);try{targetId=(await cdp.send('Target.getTargetInfo')).targetInfo.targetId as string;}finally{await cdp.detach().catch(()=>{});}cache.set(page,targetId);}
    const targets:any[]=await world.adminPage.evaluate(()=>chrome.debugger.getTargets());
    const hit=targets.find(t=>t.id===targetId);
    return Number.isInteger(hit?.tabId)?hit.tabId:null;
  }catch{return null;}
}
