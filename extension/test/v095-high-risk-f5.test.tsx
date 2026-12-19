// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHighRiskClick, runAction } from "../src/content/actions";
import { takeSnapshot } from "../src/content/snapshot";
import { ConfirmHighRiskSetting } from "../src/options/ConfirmHighRiskSetting";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("F5 high-risk click pre-confirmation", () => {
  let root: Root | undefined;
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = undefined;
    }
    vi.restoreAllMocks();
  });

  it("classifies delete and submit buttons while ignoring safe search/navigation controls", () => {
    document.body.innerHTML = `
      <button id="del-en">Delete account</button>
      <button id="del-ko">영구 삭제</button>
      <button id="del-attr" data-destructive="true">OK</button>
      <button id="pay-ko">결제하기</button>
      <button id="order-en">Place Order</button>
      <form id="search-form"><input type="search" /><button id="search-go" type="submit">Go</button></form>
      <form id="plain-form"><input type="text" /><button id="form-submit" type="submit">Confirm</button></form>
      <button id="safe-next">Next</button>
      <button id="safe-search">검색</button>
      <input id="safe-box" type="checkbox" aria-label="Delete old logs" />
    `;
    expect(isHighRiskClick(document.getElementById("del-en")!)).toBe("delete");
    expect(isHighRiskClick(document.getElementById("del-ko")!)).toBe("delete");
    expect(isHighRiskClick(document.getElementById("del-attr")!)).toBe("delete");
    expect(isHighRiskClick(document.getElementById("pay-ko")!)).toBe("submit");
    expect(isHighRiskClick(document.getElementById("order-en")!)).toBe("submit");
    expect(isHighRiskClick(document.getElementById("search-go")!)).toBeNull();
    expect(isHighRiskClick(document.getElementById("form-submit")!)).toBe("submit");
    expect(isHighRiskClick(document.getElementById("safe-next")!)).toBeNull();
    expect(isHighRiskClick(document.getElementById("safe-search")!)).toBeNull();
    expect(isHighRiskClick(document.getElementById("safe-box")!)).toBeNull();
  });

  it("gates high-risk clicks before dispatch and runs once when userConfirmed matches ref and risk", async () => {
    document.body.innerHTML = `<button id="del" type="button">Delete workspace</button>`;
    const button = document.getElementById("del") as HTMLButtonElement;
    let clicked = 0;
    button.addEventListener("click", () => { clicked++; });
    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
    const ref = snap.elements.find(el => el.name === "Delete workspace")!.ref;

    // 1) Enabled + mayConfirm -> refuses with confirm marker, zero DOM clicks.
    await expect(runAction("click", { ref, confirmHighRisk: true, mayConfirm: true }))
      .rejects.toMatchObject({
        code: "ELEMENT_NOT_INTERACTABLE",
        retry: "never",
        details: {
          highRisk: "delete",
          confirm: { kind: "highRiskClick", risk: "delete", ref },
        },
      });
    expect(clicked).toBe(0);

    // 2) Enabled + non-eliciting client -> refuses without confirm marker, zero DOM clicks.
    await expect(runAction("click", { ref, confirmHighRisk: true, mayConfirm: false }))
      .rejects.toMatchObject({
        code: "ELEMENT_NOT_INTERACTABLE",
        details: { highRisk: "delete" },
      });
    expect(clicked).toBe(0);

    // 3) Mismatched confirmation ref -> still refuses.
    await expect(runAction("click", {
      ref,
      confirmHighRisk: true,
      userConfirmed: { kind: "highRiskClick", risk: "delete", ref: "s99f0e99" },
    })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
    expect(clicked).toBe(0);

    // A confirmation cannot authorize a different page, even if a SPA kept its button.
    await expect(runAction("click", {
      ref, confirmHighRisk: true,
      userConfirmed: { kind:"highRiskClick", risk:"delete", ref, url: location.href + "#another" },
    })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
    await expect(runAction("click",{ref,mode:"double",confirmHighRisk:true})).rejects.toMatchObject({code:"ELEMENT_NOT_INTERACTABLE"});
    expect(clicked).toBe(0);

    // 4) Matching confirmation -> executes once.
    const result = await runAction("click", {
      ref,
      confirmHighRisk: true,
      userConfirmed: { kind: "highRiskClick", risk: "delete", ref, url: location.href, name: "Delete workspace" },
    });
    expect(result.executed).toBe(true);
    expect(clicked).toBe(1);
  });

  it("persists the ConfirmHighRiskSetting toggle in chrome.storage.local (default off)", async () => {
    const store: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(store, patch); }),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<ConfirmHighRiskSetting />); });
    const checkbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    expect(checkbox.checked).toBe(false);
    await act(async () => { checkbox.click(); });
    expect(checkbox.checked).toBe(true);
    expect(store.confirmHighRisk).toBe(true);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("고위험 클릭 사전 확인 모드가 켜졌습니다");
  });
});
