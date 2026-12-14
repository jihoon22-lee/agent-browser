import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { FormCard, evaluateFormWhen } from "../src/sidepanel/a2ui/FormCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("evaluateFormWhen", () => {
  it("evaluates eq and neq clauses with AND semantics", () => {
    expect(evaluateFormWhen(undefined, {})).toBe(true);
    expect(evaluateFormWhen([{ key: "mode", op: "eq", value: "custom" }], { mode: "custom" })).toBe(true);
    expect(evaluateFormWhen([{ key: "mode", op: "eq", value: "custom" }], { mode: "fast" })).toBe(false);
    expect(
      evaluateFormWhen(
        [
          { key: "mode", op: "neq", value: "fast" },
          { key: "agree", op: "eq", value: true },
        ],
        { mode: "deep", agree: true },
      ),
    ).toBe(true);
    expect(
      evaluateFormWhen([{ key: "tags", op: "eq", value: "a" }], { tags: ["a", "b"] }),
    ).toBe(true);
  });
});

describe("FormCard unified v2 Form renderer", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("supports all 6 field types, conditional `when` visibility, validation, and external URL guard", async () => {
    const onReplyForm = vi.fn(async () => {});
    const request = {
      id: "frm_1",
      sessionID: "ses_1",
      title: "배포 옵션",
      description: "필요한 항목을 입력하세요",
      submitLabel: "제출하기",
      cancelLabel: "건너뛰기",
      fields: [
        { key: "env", type: "string", title: "대상 환경", required: true, options: [{ value: "dev", label: "개발" }, { value: "prod", label: "운영" }] },
        { key: "ticket", type: "string", title: "승인 티켓", required: true, minLength: 3, when: [{ key: "env", op: "eq", value: "prod" }] },
        { key: "retries", type: "integer", title: "재시도 횟수", minimum: 1, maximum: 5, default: 2 },
        { key: "threshold", type: "number", title: "임계값", minimum: 0, maximum: 1, default: 0.5 },
        { key: "notify", type: "boolean", title: "알림 발송", default: true },
        { key: "targets", type: "multiselect", title: "대상 목록", required: true, minItems: 1, options: [{ value: "web", label: "웹" }, { value: "api", label: "API" }], custom: true },
        { key: "docs", type: "external", title: "안내 문서", url: "https://example.test/docs" },
        { key: "evil", type: "external", title: "차단 링크", url: "javascript:alert(1)" },
      ],
    };

    await act(async () => root.render(createElement(FormCard, { request, onReplyForm })));

    // Conditional field "승인 티켓" hidden initially
    expect(host.textContent).not.toContain("승인 티켓");
    // Safe external link allowed, javascript: blocked
    const anchors = [...host.querySelectorAll("a")];
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute("href")).toBe("https://example.test/docs");
    expect(host.textContent).toContain("허용되지 않은 링크 프로토콜입니다.");

    // Select "운영" -> conditional field "승인 티켓" appears!
    const prodRadio = [...host.querySelectorAll<HTMLInputElement>("input[type=radio]")][1]!;
    await act(async () => prodRadio.click());
    expect(host.textContent).toContain("승인 티켓");

    // Check multiselect option "웹" + add custom item "worker"
    const webCheckbox = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")][1]!;
    await act(async () => webCheckbox.click());
    const customInput = host.querySelector<HTMLInputElement>("input[aria-label='대상 목록 직접 추가']")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(customInput, "worker");
      customInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "추가")!;
    await act(async () => addBtn.click());

    // Enter invalid short ticket ("ab") -> validation error blocks submit
    const ticketInput = [...host.querySelectorAll<HTMLInputElement>("input[type=text]")][0]!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(ticketInput, "ab");
      ticketInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "제출하기")!;
    await act(async () => submitBtn.click());
    expect(onReplyForm).not.toHaveBeenCalled();
    expect(host.textContent).toContain("최소 3자 이상 입력하세요.");

    // Enter valid ticket ("OPS-12") -> submits typed payload
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(ticketInput, "OPS-12");
      ticketInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => submitBtn.click());
    expect(onReplyForm).toHaveBeenCalledWith(request, {
      env: "prod",
      ticket: "OPS-12",
      retries: 2,
      threshold: 0.5,
      notify: true,
      targets: ["web", "worker"],
    });
  });

  it("matches numeric `when` values against a number typed into a number field", async () => {
    const request = {
      id: "frm_num",
      sessionID: "ses_1",
      title: "수량 폼",
      fields: [
        { key: "count", type: "integer", title: "개수" },
        { key: "detail", type: "string", title: "세 개일 때 설명", when: [{ key: "count", op: "eq", value: 3 }] },
        { key: "other", type: "string", title: "세 개가 아닐 때", when: [{ key: "count", op: "neq", value: 3 }] },
      ],
    };
    await act(async () => root.render(createElement(FormCard, { request, onReplyForm: vi.fn(async () => {}) })));
    const typeCount = async (text: string) => {
      const input = host.querySelector<HTMLInputElement>("input[type=number]")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    expect(host.textContent).not.toContain("세 개일 때 설명");
    expect(host.textContent).toContain("세 개가 아닐 때");
    await typeCount("3");
    expect(host.textContent).toContain("세 개일 때 설명");
    expect(host.textContent).not.toContain("세 개가 아닐 때");
    await typeCount("4");
    expect(host.textContent).not.toContain("세 개일 때 설명");
    // An empty number field never equals 0.
    expect(evaluateFormWhen([{ key: "count", op: "eq", value: 0 }], { count: "" })).toBe(false);
    expect(evaluateFormWhen([{ key: "count", op: "eq", value: 0 }], { count: "0" })).toBe(true);
  });

  it("omits hidden conditional fields from submitted payload", async () => {
    const onReplyForm = vi.fn(async () => {});
    const request = {
      id: "frm_2",
      sessionID: "ses_1",
      title: "간단 폼",
      fields: [
        { key: "mode", type: "string", title: "모드", required: true, options: [{ value: "fast", label: "빠름" }, { value: "custom", label: "직접" }] },
        { key: "extra", type: "string", title: "추가", required: true, when: [{ key: "mode", op: "eq", value: "custom" }] },
      ],
    };
    await act(async () => root.render(createElement(FormCard, { request, onReplyForm })));
    await act(async () => host.querySelector<HTMLInputElement>("input[type=radio]")!.click());
    const submitBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "답변 제출")!;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => submitBtn.click());
    expect(onReplyForm).toHaveBeenCalledWith(request, { mode: "fast" });
  });

  it("ignores unsafe ReDoS field patterns and guards submit/cancel against concurrent double invocation", async () => {
    let release!: () => void;
    const onReplyForm = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const request = {
      id: "frm_safe",
      sessionID: "ses_1",
      title: "안전 검증",
      fields: [
        { key: "code", type: "string", title: "코드", required: true, pattern: "(a+)+$" },
      ],
    };
    await act(async () => root.render(createElement(FormCard, { request, onReplyForm })));
    const input = host.querySelector<HTMLInputElement>("input[type=text]")!;
    const started = performance.now();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "a".repeat(32) + "!");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(performance.now() - started).toBeLessThan(200);
    const submitBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "답변 제출")!;
    // Rapid double click inside one act before React commits disabled state must only invoke once.
    await act(async () => {
      submitBtn.click();
      submitBtn.click();
    });
    expect(onReplyForm).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
  });
});
