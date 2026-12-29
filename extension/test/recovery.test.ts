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

it("compares the rendered status past the preview limit without retaining full content",async()=>{
  const {webcrypto}=await import("node:crypto");
  vi.stubGlobal("crypto",webcrypto);
  const tab={id:2,windowId:1,url:location.href};
  Object.defineProperty(document.body,"innerText",{configurable:true,writable:true,value:"공지 ".repeat(150)+"배송 준비"});
  vi.stubGlobal("chrome",{tabs:{get:async()=>tab},scripting:{executeScript:async({func}:any)=>[{documentId:"doc",frameId:0,result:await func()}]}});
  try {
    const first=await reviewPage(2);
    expect(first.excerpt.length).toBeLessThanOrEqual(320);
    expect(JSON.stringify(first)).not.toContain("배송 준비");
    document.body.innerText="공지 ".repeat(150)+"배송 중";
    const refresh=vi.fn();
    await expect(reviewedTarget(2,first,refresh)).rejects.toThrow(/바뀌/);
    expect(refresh).toHaveBeenCalledTimes(1);
    await expect(reviewedTarget(2,refresh.mock.calls[0]![0])).resolves.toMatchObject({tabId:2});
  } finally {Reflect.deleteProperty(document.body,"innerText");}
});

it("ignores a standalone seconds clock at the start of the page but preserves scheduled times",async()=>{
  const tab={id:2,windowId:1,url:location.href};
  vi.stubGlobal("chrome",{tabs:{get:async()=>tab},scripting:{executeScript:async({func}:any)=>[{documentId:"doc",frameId:0,result:await func()}]}});
  document.body.innerHTML="<main><time>11:03:00</time> 작업이 완료되었습니다.</main><p>배송 예정 <time>13:20:00</time></p>";
  const times=document.querySelectorAll("time");
  for(const el of [document.body,...document.querySelectorAll("main,p,time")]){
    Object.defineProperty(el,"innerText",{get:()=>el.textContent,configurable:true});
    vi.spyOn(el,"getClientRects").mockReturnValue([{width:80,height:20}] as unknown as DOMRectList);
  }
  try{
    const before=await reviewPage(2);
    times[0]!.textContent="11:03:01";
    await expect(reviewedTarget(2,before)).resolves.toMatchObject({tabId:2});
    times[1]!.textContent="13:21:00";
    await expect(reviewedTarget(2,before)).rejects.toThrow(/바뀌/);
  }finally{Reflect.deleteProperty(document.body,"innerText");vi.restoreAllMocks();document.body.replaceChildren();}
});
