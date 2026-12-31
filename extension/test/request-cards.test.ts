import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QuestionCard, PermissionCard, permissionOrigin } from "../src/sidepanel/MessageCards";
import { normalizePermission } from "../src/agents/opencode-v2/normalize";
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it("allows multiple answers across multiple questions and sends their ordered arrays", async () => {
  const request = { id: "q", questions: [{ header: "첫 질문", question: "여러 개", options: [{ label: "A" }, { label: "B" }], multiple: true, custom: false }, { header: "둘째", question: "하나", options: [{ label: "C" }], custom: false }] }, onReply = vi.fn(async () => {});
  await act(async () => root.render(createElement(QuestionCard, { request, onReply })));
  await act(async () => { for (const input of host.querySelectorAll<HTMLInputElement>("input")) input.click(); });
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(onReply).toHaveBeenCalledWith(request, [["A", "B"], ["C"]]);
});
it("displays actual permission target and remember scope", async () => {
  const request = { id: "p", permission: "bash", patterns: ["cargo test *"], always: ["cargo test *"], metadata: { command: "cargo test", directory: "/work" } }, onReply = vi.fn(async () => {});
  await act(async () => root.render(createElement(PermissionCard, { request, onReply })));
  expect(host.textContent).toContain("cargo test *"); expect(host.textContent).toContain("영구 허용이 아닙니다");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "이 규칙 기억")!.click());
  expect(onReply).toHaveBeenCalledWith(request, "always");
});

it("shows which tool call asked for a v2 permission from the request's source", async () => {
  // Real 2.4.5/2.5.1 request (measured): no metadata, only source {type:"tool", messageID, id}.
  const request = normalizePermission({ id: "per_1", sessionID: "ses_1", action: "shell", resources: ["echo probe"], save: ["echo *"], source: { type: "tool", messageID: "msg_a", id: "call_1" } });
  const messages = [{ info: { id: "msg_a", sessionID: "ses_1", role: "assistant" }, parts: [{ id: "call_1", callID: "call_1", type: "tool", tool: "shell", state: { status: "running", input: { command: "echo probe", description: "probe echo" } } }] }];
  const onReply = vi.fn(async () => {});
  await act(async () => root.render(createElement(PermissionCard, { request, onReply, origin: permissionOrigin(request, messages) })));
  expect(host.querySelector(".permission-origin")?.textContent).toBe("요청한 도구: shell · echo probe");
  // The tool call is not loaded: name what the server gave, never invent a tool.
  await act(async () => root.render(createElement(PermissionCard, { request, onReply, origin: permissionOrigin(request, []) })));
  expect(host.querySelector(".permission-origin")?.textContent).toBe("요청한 도구 호출: call_1");
  // v1 names the call under `tool`.
  const v1 = { id: "per_2", sessionID: "ses_1", permission: "bash", patterns: ["echo probe"], tool: { messageID: "msg_b", callID: "call_9" } };
  const v1Messages = [{ info: { id: "msg_b", sessionID: "ses_1", role: "assistant" }, parts: [{ id: "prt_9", callID: "call_9", type: "tool", tool: "bash", state: { status: "running", input: { command: "echo probe" } } }] }];
  expect(permissionOrigin(v1, v1Messages)).toEqual({ tool: "bash", detail: "echo probe" });
  expect(permissionOrigin({ id: "p", permission: "bash" }, v1Messages)).toBeUndefined();
});

it("a single-choice option replaces a previously typed custom answer", async () => {
  const request = { id: "q", questions: [{ header: "선택", question: "하나만", options: [{ label: "A" }], custom: true }] }, onReply = vi.fn(async () => {});
  await act(async () => root.render(createElement(QuestionCard, { request, onReply })));
  const text = [...host.querySelectorAll<HTMLInputElement>("input")].find(input => input.type === "text")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(text, "직접 답변"); text.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => host.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(onReply).toHaveBeenCalledWith(request, [["A"]]);
});

it("opens server file artifacts through the owning runtime instead of a Windows local path", async () => {
  const { MessageCard } = await import("../src/sidepanel/MessageCards");
  const part = { id: "prt-file", type: "file", filename: "결과.txt", mime: "text/plain", url: "file:///home/user/output.txt" }, onOpenFile = vi.fn();
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-file", role: "assistant" }, parts: [part] }, onFork: vi.fn(), onRevert: vi.fn(), onOpenFile })));
  const open = [...host.querySelectorAll("button")].find(button => button.textContent === "서버 파일 열기");
  expect(open).toBeDefined(); await act(async () => open!.click()); expect(onOpenFile).toHaveBeenCalledWith(part);
  expect(host.querySelector('a[href^="file:"]')).toBeNull();
});

it.each(["error", "completed"])("shows structured browser errors from a %s tool state with an actionable page hint", async status => {
  const { MessageCard } = await import("../src/sidepanel/MessageCards");
  const result = { ok: false, tool: "browser_tabs", error: { code: "UNSUPPORTED_PAGE", message: "Synthetic restricted page" } };
  const state = { status, input: { action: "attach" }, [status === "error" ? "error" : "output"]: JSON.stringify(result) };
  await act(async () => root.render(createElement(MessageCard, { message: { info: { id: "msg-fixture", role: "assistant" }, parts: [{ id: "prt-fixture", type: "tool", tool: "browser_browser_tabs", state }] }, onFork: vi.fn(), onRevert: vi.fn() })));
  const card = host.querySelector<HTMLDetailsElement>(".tool-card")!;
  expect(card.open).toBe(true); expect(card.querySelector("summary")?.textContent).toContain("오류");
  // The agent's English text is explained in Korean; the original stays in the details.
  expect(card.querySelector('[role="alert"]')?.textContent).toBe("브라우저 도구로 다룰 수 없는 페이지입니다.");
  expect(card.querySelector(".tool-error-details pre")?.textContent).toContain("Synthetic restricted page");
  expect(card.textContent).toContain("일반 HTTP/HTTPS 페이지를 열고");
  expect(card.querySelector(".tool-error-details pre")?.textContent).not.toContain('\\"');
});

it("transitions QuestionCard between form and choice payloads without violating React Rules of Hooks", async () => {
  const onReply = vi.fn(async () => {});
  const onReplyForm = vi.fn(async () => {});
  const formReq = { id: "same-id", kind: "form", title: "폼", fields: [{ key: "k", type: "string", title: "입력" }] };
  const choiceReq = { id: "same-id", questions: [{ header: "질문", question: "선택하세요", options: [{ label: "예" }], custom: false }] };
  await act(async () => root.render(createElement(QuestionCard, { request: formReq, onReply, onReplyForm })));
  expect(host.textContent).toContain("폼");
  await act(async () => root.render(createElement(QuestionCard, { request: choiceReq, onReply, onReplyForm })));
  expect(host.textContent).toContain("선택하세요");
  await act(async () => root.render(createElement(QuestionCard, { request: formReq, onReply, onReplyForm })));
  expect(host.textContent).toContain("폼");
});

it("explains a one-time OMP permission without persistent OpenCode actions", async () => {
  const onReply = vi.fn(async () => {});
  const request = {id:"ask",permission:"echo fixture",onceOnly:true,patterns:["echo fixture"]};
  await act(async()=>root.render(createElement(PermissionCard,{request,onReply})));
  expect(host.textContent).not.toContain("OpenCode");
  expect(host.textContent).not.toContain("규칙 기억");
  expect(host.textContent).toContain("이번 요청");
  await act(async()=>host.querySelector<HTMLButtonElement>("button.primary")!.click());
  expect(onReply).toHaveBeenCalledWith(request,"once");
});
