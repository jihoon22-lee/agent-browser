import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MessageCard, PermissionCard, QuestionCard, permissionOrigin } from "../src/sidepanel/MessageCards";
import { CopyButton } from "../src/sidepanel/CopyButton";
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];

it("renders a collapsed tool card's input and output only once it is opened", async () => {
  const state = { status: "completed", input: { url: "https://example.test/large" }, output: "합성 스냅샷 본문 ".repeat(200) };
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-lazy", role: "assistant" }, parts: [{ id: "prt-lazy", type: "tool", tool: "browser_browser_snapshot", state }] }, onFork: vi.fn(), onRevert: vi.fn() })));
  const card = host.querySelector<HTMLDetailsElement>(".tool-card")!;
  expect(card.open).toBe(false);
  expect(card.querySelector("summary")?.textContent).toContain("페이지 읽기");
  expect(card.textContent).not.toContain("합성 스냅샷 본문");
  await act(async () => { card.open = true; card.dispatchEvent(new Event("toggle")); });
  expect(card.querySelector(":scope > pre")?.textContent).toContain("합성 스냅샷 본문");
});

it("asks inside the message before reverting and sends nothing when cancelled", async () => {
  const onRevert = vi.fn(), confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-user", role: "user" }, parts: [{ id: "prt-user", type: "text", text: "되돌릴 질문" }] }, onFork: vi.fn(), onRevert })));
  await act(async () => buttons().find(button => button.textContent === "이전으로 되돌리기")!.click());
  expect(host.textContent).toContain("이미 완료된 웹사이트 작업은 되돌리지 않습니다");
  await act(async () => buttons().find(button => button.textContent === "취소")!.click());
  expect(onRevert).not.toHaveBeenCalled();
  await act(async () => buttons().find(button => button.textContent === "이전으로 되돌리기")!.click());
  await act(async () => buttons().find(button => button.textContent === "되돌리기 확인")!.click());
  expect(onRevert).toHaveBeenCalledWith("msg-user");
  expect(confirm).not.toHaveBeenCalled();
});

it("confirms a copy and reports a clipboard failure", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () => root.render(createElement(CopyButton, { text: "복사할 답변" })));
  await act(async () => buttons()[0]!.click());
  expect(writeText).toHaveBeenCalledWith("복사할 답변");
  expect(buttons()[0]!.textContent).toBe("복사됨");
  await act(async () => { vi.advanceTimersByTime(2000); });
  expect(buttons()[0]!.textContent).toBe("복사");
  writeText.mockRejectedValueOnce(new Error("denied"));
  await act(async () => buttons()[0]!.click());
  expect(buttons()[0]!.textContent).toBe("복사 실패");
});

it("displays tool execution duration, closes revert confirm on Escape, and offers retry on failed assistant turns", async () => {
  const onRetry = vi.fn();
  await act(async () => root.render(createElement(MessageCard, {
    message: {
      info: { id: "msg-err", role: "assistant", error: { message: "모델 응답 시간 초과" } },
      parts: [{ id: "prt-1", type: "tool", tool: "browser_browser_click", state: { status: "completed", time: { start: 1000, end: 2400 }, input: { ref: "s1f0e1" }, output: "ok" } }],
    },
    onFork: vi.fn(),
    onRevert: vi.fn(),
    retryText: "원래 질문",
    onRetry,
  })));
  expect(host.querySelector(".tool-duration")?.textContent).toBe("1.4초");
  const retryButton = buttons().find(button => button.textContent === "수정 후 재전송")!;
  await act(async () => retryButton.click());
  expect(onRetry).toHaveBeenCalledWith("원래 질문");

  await act(async () => root.render(createElement(MessageCard, {
    message: { info: { id: "msg-u", role: "user" }, parts: [{ id: "p-u", type: "text", text: "질문" }] },
    onFork: vi.fn(),
    onRevert: vi.fn(),
  })));
  await act(async () => buttons().find(button => button.textContent === "이전으로 되돌리기")!.click());
  const confirmBox = host.querySelector<HTMLDivElement>(".inline-confirm")!;
  expect(confirmBox).not.toBeNull();
  await act(async () => { confirmBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(host.querySelector(".inline-confirm")).toBeNull();
});

it("renders metadata-less [A2UI 액션: ...] user text as a collapsible chip and keeps recovered earlier tool errors collapsed", async () => {
  await act(async () => root.render(createElement(MessageCard, {
    message: {
      info: { id: "msg-a2ui-v1", role: "user" },
      parts: [{ id: "p1", type: "text", text: '[A2UI 액션: apply_filter]\n```json\n{"category":"books"}\n```' }],
    },
    onFork: vi.fn(),
    onRevert: vi.fn(),
  })));
  expect(host.querySelector(".a2ui-action-chip")).not.toBeNull();
  expect(host.querySelector(".a2ui-action-chip summary")?.textContent).toContain("apply_filter");

  // First tool failed, second tool succeeded + final text -> first errored tool stays collapsed to avoid clutter
  await act(async () => root.render(createElement(MessageCard, {
    message: {
      info: { id: "msg-recovered", role: "assistant" },
      parts: [
        { id: "t1", type: "tool", tool: "browser_click", state: { status: "error", error: "stale element", input: { ref: "e1" } } },
        { id: "t2", type: "tool", tool: "browser_snapshot", state: { status: "completed", output: "ok", input: {} } },
        { id: "txt", type: "text", text: "다시 시도해서 완료했습니다." },
      ],
    },
    onFork: vi.fn(),
    onRevert: vi.fn(),
  })));
  const cards = host.querySelectorAll<HTMLDetailsElement>(".tool-card");
  expect(cards[0]!.open).toBe(false);
  expect(cards[0]!.className).toContain("error");
});

const executePart = (status: string, toolCalls: unknown[]) => ({ id: "prt-exec", type: "tool", tool: "execute", state: { status, input: { code: "await tools.agentbrowser.browser_click({find: 'Synthetic'})" }, ...(status === "completed" ? { output: "{\"ok\":true}" } : {}), metadata: { toolCalls, truncated: false } } });

it("shows the browser calls an execute script made as tool cards beneath it", async () => {
  const part = executePart("completed", [
    { tool: "agentbrowser.browser_tabs", status: "completed", input: { action: "attach" } },
    { tool: "agentbrowser.browser_click", status: "error", input: { find: "Synthetic" } },
  ]);
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-exec", role: "assistant" }, parts: [part] }, onFork: vi.fn(), onRevert: vi.fn() })));
  const execute = host.querySelector<HTMLDetailsElement>(".tool-card")!;
  expect(execute.querySelector("summary")?.textContent).toContain("코드 실행");
  const nested = [...host.querySelectorAll<HTMLDetailsElement>(".nested-calls .tool-card")];
  expect(nested.map(card => card.querySelector(".tool-summary-title")?.textContent)).toEqual(["탭에서 작업 시작", "클릭"]);
  // The title says what the call did, so its raw `action` is not shown beside it.
  expect(nested[0]!.querySelector(".tool-hint")).toBeNull();
  expect(nested[1]!.className).toContain("error");
  expect(nested[1]!.querySelector(".tool-hint")?.textContent).toBe("\"Synthetic\"");
});

it("says code is running while an execute part runs", async () => {
  const part = executePart("running", [{ tool: "agentbrowser.browser_tabs", status: "running", input: { action: "attach" } }]);
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-exec-run", role: "assistant" }, parts: [part] }, onFork: vi.fn(), onRevert: vi.fn() })));
  expect(host.querySelector(".tool-card .tool-status-badge")?.textContent).toBe("코드 실행 중");
  expect(host.querySelector(".nested-calls .tool-status-badge")?.textContent).toBe("실행 중");
});

it("labels each attempted step independently and warns that a covered control is not consent", async () => {
  const details = {target:{name:"결과 보기"}, coveredBy:{controls:[{ref:"r1",name:"닫기"}]}};
  const output = {tool:"browser_batch",ok:false,verified:{completed:2,total:3},
    data:{steps:[{step:1,ok:true,verified:{matches:true}},{step:2,ok:false,executed:"no"}]},
    error:{code:"ELEMENT_NOT_INTERACTABLE",details,message:"covered"}};
  const state = {status:"completed",input:{steps:[{tool:"fill"},{tool:"click"},{tool:"press"}]},output:JSON.stringify(output)};
  await act(async () => root.render(createElement(MessageCard,{message:{info:{id:"a",role:"assistant"},parts:[{id:"b",type:"tool",tool:"browser_batch",state}]},onFork:vi.fn(),onRevert:vi.fn()})));
  expect([...host.querySelectorAll(".batch-steps li")].map(li => li.textContent)).toEqual([
    expect.stringContaining("검증됨"),expect.stringContaining("실패"),expect.stringContaining("미실행"),
  ]);
  const cover = host.querySelector(".covered-guidance");
  expect(cover?.textContent).toMatch(/결과 보기.*닫기.*동의/);
  expect(cover?.querySelector("button")).toBeNull();
});

it("does not mark a mismatched field value as completed", async () => {
  const state = {status:"completed",output:{tool:"browser_fill",ok:true,verified:{matches:false}}};
  await act(async () => root.render(createElement(MessageCard,{message:{info:{id:"a",role:"assistant"},parts:[{id:"b",type:"tool",tool:"browser_fill",state}]},onFork:vi.fn(),onRevert:vi.fn()})));
  expect(host.querySelector(".tool-card summary")?.textContent).toContain("검증 불일치");
});

it("distinguishes a click without observable feedback from a confirmed outcome",async()=>{
  const state={status:"completed",output:{ok:true,tool:"browser_click",executed:"yes",verified:{noEffect:true}}};
  await act(async()=>root.render(createElement(MessageCard,{message:{info:{id:"a",role:"assistant"},parts:[{id:"c",type:"tool",tool:"browser_click",state}]},onFork:vi.fn(),onRevert:vi.fn()})));
  expect(host.querySelector(".tool-card summary")?.textContent).toContain("변화 미감지");
});

it("renders a rejected batch with malformed step arguments",async()=>{
  const state={status:"completed",input:{steps:[null,{tool:"fill"}]},output:{ok:false,tool:"browser_batch",error:{code:"INVALID_PARAMS",message:"invalid step"}}};
  await act(async()=>root.render(createElement(MessageCard,{message:{info:{id:"a",role:"assistant"},parts:[{id:"b",type:"tool",tool:"browser_batch",state}]},onFork:vi.fn(),onRevert:vi.fn()})));
  expect(host.querySelectorAll(".batch-steps li.skipped")).toHaveLength(2);
});

it("collapses only recovered errors without copying each suffix of a long tool history", async () => {
  const parts = Array.from({length:32}, (_, index) => ({
    type: "tool", id: String(index), tool: "browser_browser_click",
    state: index === 30 ? {status:"completed",output:"OK"} : {status:"error",error:"retry failed"},
  }));
  const copies = vi.spyOn(parts, "slice");
  await act(async () => root.render(createElement(MessageCard, {
    message:{info:{id:"long",role:"assistant"}, parts}, onFork:vi.fn(), onRevert:vi.fn(),
  })));
  const cards = host.querySelectorAll<HTMLDetailsElement>(".tool-card");
  expect(cards).toHaveLength(parts.length);
  expect([...cards].filter(card => card.open)).toEqual([cards[31]]);
  expect(copies).not.toHaveBeenCalled();
});

it("keeps single answers exclusive, appends custom multiple answers and blocks repeat replies", async () => {
  const request = {id:"q",questions:[
    {header:"목표", options:[{label:"A",description:"첫 번째"},{label:"B"}]},
    {header:"항목", multiple:true, options:[{label:"C"},{label:"D"}]},
    {header:"기타"},
  ]};
  let done!: () => void;
  const onReply = vi.fn(() => new Promise<void>(resolve => { done = resolve; }));
  await act(async () => root.render(createElement(QuestionCard,{request,onReply})));
  const [submit,cancel] = buttons();
  const input = (selector:string) => [...host.querySelectorAll<HTMLInputElement>(selector)];
  const custom = async (i:number, text:string) => act(async () => {
    const field = input("input:not([type])")[i]!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,text);
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(submit!.disabled).toBe(true);
  await act(async () => input("input[type=radio]")[0]!.click());
  await custom(0,"사용자 응답");
  expect(input("input[type=radio]")[0]!.checked).toBe(false);
  await act(async () => input("input[type=radio]")[1]!.click());
  expect(input("input:not([type])")[0]!.value).toBe("");
  for (const i of [0,1,0]) await act(async () => input("input[type=checkbox]")[i]!.click());
  await custom(1," E ");
  await custom(2,"  ");
  expect(submit!.disabled).toBe(true);
  await custom(2," F ");
  await act(async () => submit!.click());
  expect(onReply).toHaveBeenCalledWith(request,[["B"],["D","E"],["F"]]);
  expect(cancel!.disabled).toBe(true);
  await act(async () => cancel!.click());
  expect(onReply).toHaveBeenCalledTimes(1);
  await act(async () => done());
  await act(async () => cancel!.click());
  expect(onReply).toHaveBeenLastCalledWith(request,undefined);
  await act(async () => done());
});

it("shows the source of an unloaded permission call and sends only the chosen scope", async () => {
  const request = {id:"p",permission:"read",source:{type:"tool",messageID:"m",id:"read-1"},patterns:["docs/*"],always:["docs/*"],message:"문서 읽기"};
  const origin = permissionOrigin(request,[]);
  const onReply = vi.fn(async () => {});
  await act(async () => root.render(createElement(PermissionCard,{request,onReply,origin})));
  expect(host.querySelector(".permission-origin")!.textContent).toContain("read-1");
  expect(host.querySelector(".permission-message")!.textContent).toBe("문서 읽기");
  for (const [i,reply] of ["once","always","reject"].entries()) {
    await act(async () => buttons()[i]!.click());
    expect(onReply).toHaveBeenLastCalledWith(request,reply);
  }
  expect(onReply).toHaveBeenCalledTimes(3);
});

it("keeps server files behind an explicit action and renders downloads, notices and first token timing", async () => {
  const onOpenFile = vi.fn();
  const serverFile = {type:"file",url:"file:///fixture/report.txt",filename:"report.txt"};
  const parts = [
    serverFile, {type:"file",url:"javascript:blocked"}, {type:"file",url:"https://example.test/file"},
    {type:"file",url:"data:text/plain;base64,SGk=",filename:"file:/report.txt"},
    {type:"file",url:"data:image/png;base64,AA=="},
    {type:"subtask",agent:"agent",description:"점검"}, {type:"skill",skillId:"check"}, {type:"agent",name:"review"},
    {type:"compaction",auto:true,status:"running"}, {type:"compaction",status:"failed"}, {type:"compaction",status:"completed"},
    {type:"patch",files:["sample"]}, {type:"retry",attempt:3,error:{data:{message:"다시 시도"}}},
    {type:"retry",attempt:4,error:{message:"잠시 후"}}, {type:"internal"},
  ];
  await act(async () => root.render(createElement(MessageCard, {
    message:{info:{id:"show",role:"assistant",time:{created:100,firstToken:1300,completed:2150}},parts},
    onOpenFile,onRevert:vi.fn(),onFork:vi.fn(),
  })));
  expect(host.querySelector(".message-timing")!.textContent).toContain("첫 토큰 1.2초");
  expect(host.querySelector("a[href^='javascript:'], a[href^='file:']")).toBeNull();
  expect(host.querySelector("a[href^='https:']")!.getAttribute("rel")).toContain("noopener");
  expect(host.querySelector("a[href^='data:text/']")!.getAttribute("download")).toBe("file_report.txt");
  expect(host.textContent).toContain("컨텍스트 압축 · 자동 · 진행 중");
  expect(host.textContent).toContain("컨텍스트 압축 · 실패");
  expect(host.textContent).toContain("재시도 4: 잠시 후");
  expect(host.textContent).toContain("스킬 · check");
  expect(onOpenFile).not.toHaveBeenCalled();
  await act(async () => buttons().find(button => button.textContent === "서버 파일 열기")!.click());
  expect(onOpenFile).toHaveBeenCalledWith(serverFile);
});
