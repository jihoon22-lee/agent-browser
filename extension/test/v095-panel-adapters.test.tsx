import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { normalizeProviderCatalog } from "../src/agents/opencode-v2/normalize";
import { OpenCodeV1Adapter } from "../src/agents/opencode-v1/adapter";
import { workbenchReducer, initialWorkbench } from "../src/sidepanel/workbench-state";
import { FormCard } from "../src/sidepanel/a2ui/FormCard";

afterEach(() => vi.unstubAllGlobals());

describe("v0.9.5 panel and adapter regressions", () => {
  it("normalizeProviderCatalog never resurrects disabled providers from model list", () => {
    const catalog = normalizeProviderCatalog(
      [
        { id: "enabled-p", name: "Enabled", activation: "ready" } as any,
        { id: "disabled-p", name: "Disabled", activation: "disabled" } as any,
      ],
      [
        { id: "m1", modelID: "m1", providerID: "enabled-p", name: "M1", enabled: true } as any,
        { id: "m2", modelID: "m2", providerID: "disabled-p", name: "M2", enabled: true } as any,
      ],
    );
    expect(catalog.all.map(p => p.id)).toEqual(["enabled-p"]);
    expect(catalog.connected).toEqual(["enabled-p"]);
  });

  it("repairs assistant parentID across v2 pagination and preserves ended:true on empty oldest page", () => {
    let state = workbenchReducer(initialWorkbench, {
      type: "messages",
      sessionID: "s1",
      older: "cur-1",
      messages: [
        { info: { id: "a1", sessionID: "s1", role: "assistant", parentID: "" }, parts: [] },
      ],
    });
    state = workbenchReducer(state, {
      type: "older-messages",
      sessionID: "s1",
      from: "cur-1",
      cursor: null,
      messages: [
        { info: { id: "u1", sessionID: "s1", role: "user" }, parts: [] },
      ],
    });
    expect(state.messages.s1?.[1]?.info.parentID).toBe("u1");
    expect(state.history.s1).toEqual({ cursor: null, paged: true, ended: true });

    let s2 = workbenchReducer(initialWorkbench, {
      type: "messages",
      sessionID: "s2",
      older: "cur-2",
      messages: [{ info: { id: "u2", sessionID: "s2", role: "user" }, parts: [] }],
    });
    s2 = workbenchReducer(s2, {
      type: "older-messages",
      sessionID: "s2",
      from: "cur-2",
      cursor: null,
      messages: [],
    });
    expect(s2.history.s2).toEqual({ cursor: null, paged: true, ended: true });
    s2 = workbenchReducer(s2, {
      type: "messages",
      sessionID: "s2",
      older: "cur-2",
      messages: [{ info: { id: "u2", sessionID: "s2", role: "user" }, parts: [] }],
    });
    expect(s2.history.s2).toEqual({ cursor: null, paged: true, ended: true });
  });

  it("OpenCodeV1Adapter.replyPermission forwards optional message", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(true), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new OpenCodeV1Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/work" });
    await adapter.replyPermission({ id: "perm-1" }, "reject", "not allowed here");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ reply: "reject", message: "not allowed here" });
  });

  it("FormCard ignores Enter while Korean IME is composing", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(FormCard, {
          request: {
            id: "f1",
            title: "테스트",
            fields: [{ key: "tags", type: "multiselect", label: "태그", options: ["기본"], custom: true }],
          },
          onReplyForm: vi.fn(),
        }));
      });
      const input = host.querySelector<HTMLInputElement>("input.a2ui-field-input")!;
      expect(input).toBeTruthy();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "한글");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true });
        input.dispatchEvent(ev);
      });
      expect(input.value).toBe("한글");
    } finally {
      await act(async () => { root.unmount(); });
      host.remove();
    }
  });
});
