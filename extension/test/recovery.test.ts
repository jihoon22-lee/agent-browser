import { afterEach, expect, it, vi } from "vitest";
import { reviewPage, reviewedTarget } from "../src/sidepanel/recovery";
afterEach(()=>vi.unstubAllGlobals());
it.each([
  ["주문 현황","(23) 주문 현황","주문 A","주문 A",true],
  ["(1) 주문","(2) 주문","현재 시각 11:03:00\n처리 중","현재 시각 11:03:01\n처리 중",true],
  ["주문","주문","타이머 12:00","타이머 11:59",true],
  ["주문","주문","도착 11:03:00","도착 11:03:01",false],
  ["주문","주문","현재 시각 11:03:00\n1,000원","현재 시각 11:03:01\n2,000원",false],
  ["주문 1","주문 2","처리 중","처리 중",false],
  ["주문","주문","배송 중","배송 완료",false],
] as const)("revalidates %s -> %s and %s -> %s",async (title,next,excerpt,text,allowed)=>{
  const tab={id:2,windowId:1,url:"https://shop.example/"};
  const result={title,excerpt,url:tab.url};
  vi.stubGlobal("chrome",{tabs:{get:async()=>tab},scripting:{executeScript:async()=>[{documentId:"doc",frameId:0,result:{...result}}]}});
  const first=await reviewPage(2);
  Object.assign(result,{title:next,excerpt:text});
  const checking=reviewedTarget(2,first);
  if(allowed) await expect(checking).resolves.toEqual({tabId:2,windowId:1});
  else await expect(checking).rejects.toThrow(/바뀌/);
});
