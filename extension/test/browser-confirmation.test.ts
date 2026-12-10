import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConfirmationCard, confirmationHere, isBrowserConfirmation } from "../src/sidepanel/BrowserConfirmation";
import { initialWorkbench, workbenchReducer } from "../src/sidepanel/workbench-state";

// The form OpenCode 2.4.5/2.5.1 makes of the Bridge's question (measured shape): global, not tied to a conversation.
const MESSAGE = "AgentBrowser가 example.test 탭을 닫으려고 합니다. 이 탭에는 저장하지 않은 입력이 있을 수 있고, 닫으면 사라집니다. 탭을 닫을까요?";
const form = (over: Record<string, unknown> = {}) => ({
  id: "frm_browser", sessionID: "global", title: "browser is requesting input", kind: "form",
  metadata: { kind: "mcp-elicitation", server: "browser", message: MESSAGE },
  fields: [{ key: "confirm", title: "진행 허용", required: true, type: "boolean" }], ...over,
});

describe("which forms are the Bridge's confirmations", () => {
  it("is the browser server's yes/no question and nothing else", () => {
    expect(isBrowserConfirmation(form())).toBe(true);
    expect(isBrowserConfirmation(form({ metadata: { kind: "mcp-elicitation", server: "probe", message: MESSAGE } }))).toBe(false);
    expect(isBrowserConfirmation(form({ sessionID: "ses_1" }))).toBe(false);
    expect(isBrowserConfirmation(form({ metadata: { kind: "agent", server: "browser", message: MESSAGE } }))).toBe(false);
    expect(isBrowserConfirmation(form({ fields: [{ key: "confirm", type: "boolean" }, { key: "note", type: "string" }] }))).toBe(false);
    expect(isBrowserConfirmation(form({ fields: [{ key: "confirm", type: "string" }] }))).toBe(false);
    expect(isBrowserConfirmation(form({ kind: undefined }))).toBe(false);
  });
  it("belongs to the project it was asked in", () => {
    expect(confirmationHere(form(), "/work/a")).toBe(true); // listed for this project: no location of its own
    expect(confirmationHere(form({ location: { directory: "/work/a" } }), "/work/a")).toBe(true);
    expect(confirmationHere(form({ location: { directory: "/work/a/" } }), "/work/a")).toBe(true);
    expect(confirmationHere(form({ location: { directory: "C:/Users/USER/Work" } }), "c:\\users\\user\\work\\")).toBe(true);
    expect(confirmationHere(form({ location: { directory: "/work/b" } }), "/work/a")).toBe(false);
    expect(confirmationHere(form({ location: { directory: "/work/A" } }), "/work/a")).toBe(false);
    expect(confirmationHere(form({ metadata: { kind: "mcp-elicitation", server: "probe" } }), "/work/a")).toBe(false);
  });
  it("keeps the project a created form came from", () => {
    const { metadata, fields, id, sessionID, title } = form();
    const state = workbenchReducer(initialWorkbench, { type: "event", event: { type: "form.created", location: { directory: "/work/b" }, properties: { form: { id, sessionID, title, metadata, fields } } } });
    expect(state.questions[0]).toMatchObject({ id, kind: "form", location: { directory: "/work/b" } });
    expect(confirmationHere(state.questions[0]!, "/work/a")).toBe(false);
  });
});

describe("the confirmation card", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(element => element.textContent === text)!;

  it("asks the Bridge's question and answers yes or no", async () => {
    let release!: () => void;
    const onReplyForm = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const request = form();
    await act(async () => root.render(createElement(ConfirmationCard, { request, onReplyForm })));
    expect(host.querySelector("article")?.getAttribute("aria-label")).toBe("브라우저 작업 확인");
    expect(host.textContent).toContain(MESSAGE);
    await act(async () => button("진행 허용").click());
    expect(onReplyForm).toHaveBeenLastCalledWith(request, { confirm: true });
    // One answer at a time: both buttons wait for the reply.
    expect(button("진행 허용").disabled).toBe(true);
    expect(button("거부").disabled).toBe(true);
    await act(async () => release());
    await act(async () => button("거부").click());
    expect(onReplyForm).toHaveBeenLastCalledWith(request, { confirm: false });
  });
  it("shows the message as text, never as markup", async () => {
    await act(async () => root.render(createElement(ConfirmationCard, { request: form({ metadata: { kind: "mcp-elicitation", server: "browser", message: "<img src=x onerror=alert(1)>**굵게**" } }), onReplyForm: vi.fn(async () => {}) })));
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>**굵게**");
  });
});
