// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHighRiskClick, runAction } from "../src/content/actions";
import { resetRegistry } from "../src/content/refs";
import { takeSnapshot } from "../src/content/snapshot";
import { ConfirmClicksSetting } from "../src/options/WorkSettings";
import { confirmClicksOf } from "../src/protocol/confirm-clicks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("F5 high-risk click pre-confirmation", () => {
  let root: Root | undefined;
  beforeEach(() => {
    document.body.innerHTML = "";
    resetRegistry();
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

  const refs = (...names: string[]) => {
    const { elements } = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
    return names.map(name => elements.find(el => el.name === name)!.ref);
  };
  /** What the page would ask, once: the marker the Bridge sends back when the user agrees. */
  const refusal = async (method: string, params: Record<string, unknown>) =>
    runAction(method, { ...params, mayConfirm: true }).then(() => { throw Error("not refused"); }, e => { if (!e.details?.confirm) throw e; return e.details; });

  it("asks before a delete only when the user wants that, and runs once with the answer", async () => {
    document.body.innerHTML = `<button id="del" type="button">Delete workspace</button>`;
    let clicked = 0;
    document.getElementById("del")!.addEventListener("click", () => { clicked++; });
    const [ref] = refs("Delete workspace");
    const ask = { ref, confirmClicks: "all" };

    const { highRisk, confirm } = await refusal("click", ask);
    expect(highRisk).toBe("delete");
    expect(confirm).toMatchObject({ kind: "highRiskClick", risk: "delete", ref, name: "Delete workspace" });
    // A client that cannot ask gets the refusal without the marker.
    await expect(runAction("click", ask)).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE", details: { highRisk: "delete", executed: false } });
    expect(await runAction("click", ask).catch(e => Object.keys(e.details))).toEqual(["highRisk", "executed"]);
    // The answer counts for this element, on this page, for this action.
    for (const changed of [{ target: "another" }, { url: location.href + "#another" }, { name: "Delete" }, { risk: "submit" }])
      await expect(runAction("click", { ...ask, userConfirmed: { ...confirm, ...changed } })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
    await expect(runAction("click", { ...ask, mode: "double", userConfirmed: confirm })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
    expect(clicked).toBe(0);

    expect((await runAction("click", { ...ask, userConfirmed: confirm })).executed).toBe(true);
    expect(clicked).toBe(1);
    await expect(runAction("click", { ...ask, userConfirmed: confirm })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
    expect(clicked).toBe(1);

    for (const confirmClicks of [undefined, "payment", "none"])
      expect((await runAction("click", { ref, confirmClicks })).executed).toBe(true);
    expect(clicked).toBe(4);
  });

  it("asks once before a payment, by click, double-click or Enter, unless the user turned that off", async () => {
    document.body.innerHTML = `<form method="post" action="/checkout"><input name="amount" aria-label="금액"><button>결제하기</button></form>
      <form><input name="q" aria-label="검색어"><button>검색</button></form>
      <form method="post"><input aria-label="메모"><button>저장</button></form><button type="button">삭제</button>`;
    const paid: string[] = [];
    document.querySelector("button")!.addEventListener("click", () => { paid.push("click"); });
    for (const form of document.forms) form.addEventListener("submit", e => { e.preventDefault(); paid.push("submit"); });
    const [pay, amount, query, note, save, drop] = refs("결제하기", "금액", "검색어", "메모", "저장", "삭제");
    for (const [method, params] of [
      ["click", { ref: pay }], ["click", { ref: pay, mode: "double" }], ["press", { ref: amount, key: "Enter" }], ["press", { ref: pay, key: "Space" }],
    ] as Array<[string, Record<string, unknown>]>) {
      const { highRisk, confirm } = await refusal(method, params);
      expect([highRisk, confirm.name]).toEqual(["payment", "결제하기"]);
      expect(paid).toEqual([]);
      expect((await runAction(method, { ...params, waitFor: true, userConfirmed: confirm })).executed).toBe(true);
      expect(paid.length).toBeGreaterThan(0);
      paid.length = 0;
      expect((await runAction(method, { ...params, waitFor: true, confirmClicks: "none" })).executed).toBe(true);
      expect(paid.length).toBeGreaterThan(0);
      paid.length = 0;
    }
    // Enter submits searches and notes all day; asking about it is not what "submits too" means.
    for (const ref of [query, note]) expect((await runAction("press", { ref, key: "Enter", confirmClicks: "all" })).executed).toBe(true);
    // A focused button does what it says, whether a key or a click presses it.
    for (const [ref, risk] of [[save, "submit"], [drop, "delete"]]) {
      expect((await refusal("press", { ref, key: "Enter", confirmClicks: "all" })).highRisk).toBe(risk);
      expect((await runAction("press", { ref, key: "Enter" })).executed).toBe(true);
    }
  });

  it("asks about a plain element that only its script makes a button, by its own short name", async () => {
    document.body.innerHTML = `<div onclick="">결제하기</div><img onclick="" alt="송금하기"><span onclick=""><b>12,000</b>원 결제하기</span>
      <div onclick="">결제</div><label onclick="">카카오Pay</label><li role="option" onclick="">Pay later</li>
      <div onclick="">2026-12-30 노트북 1대 결제 진행하기 전에 담당자 확인 1,200,000원</div>`;
    const { elements } = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
    const asked: string[] = [];
    for (const { ref, name } of elements) await runAction("click", { ref, waitFor: true }).catch(e => { if (e.details?.highRisk === "payment") asked.push(name); else throw e; });
    expect(elements).toHaveLength(7);
    expect(asked).toEqual(["결제하기", "송금하기", "12,000원 결제하기"]);
    // A playbook that runs by itself stops at the plain name too, as the Bridge does when it reads the step.
    const review = elements.map(({ ref }) => (runAction("replayCheck", { ref }) as unknown as { risk: string | null }));
    expect((await Promise.all(review)).map(({ risk }) => risk)).toEqual(["payment", "payment", "payment", "payment", null, null, null]);
  });

  it("keeps the chosen range and reads the switch of earlier versions", async () => {
    const store: Record<string, unknown> = { confirmHighRisk: true };
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (keys: string[]) => Object.fromEntries(keys.filter(key => key in store).map(key => [key, store[key]]))),
          set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(store, patch); }),
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<ConfirmClicksSetting />); });
    const choice = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    expect(choice("제출·삭제도").checked).toBe(true);
    await act(async () => { choice("묻지 않음").click(); });
    expect(store.confirmClicks).toBe("none");
    expect(choice("묻지 않음").checked).toBe(true);
    expect([{}, { confirmHighRisk: false }, { confirmHighRisk: true }, { confirmHighRisk: true, confirmClicks: "payment" }, { confirmClicks: "?" }].map(confirmClicksOf))
      .toEqual(["payment", "payment", "all", "payment", "payment"]);
  });
});
