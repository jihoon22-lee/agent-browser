import { describe, expect, it } from "vitest";
import cases from "../../tests/fixtures/approval-cases.json";
import { isHighRiskClick } from "../src/content/actions";
import { classifyStepRisk } from "../src/content/hitl-detect";
import { buildPlaybookDraftFromEvents } from "../src/content/recorder";

describe("approval decisions agree with Bridge", () => {
  it.each(cases)("$label", ({label, link, risk}) => {
    const el = document.createElement(link ? "a" : "button");
    if (link) el.setAttribute("href","/list");
    el.textContent = label;
    document.body.replaceChildren(el);
    expect(isHighRiskClick(el)).toBe(risk === "payment" ? "submit" : risk ?? null);
    expect(classifyStepRisk({tool:"click",find:label})).toBe(risk === "payment" ? "payment" : risk ? "unapproved_write" : null);
    const draft = buildPlaybookDraftFromEvents("test", [{kind:"click",url:location.href,name:label,at:0}]);
    expect(draft.steps.at(-1)?.highRisk).toBe(!!risk);
  });
  it("respects destructive controls and real submit destinations even with navigation labels", () => {
    document.body.innerHTML = '<a data-destructive="true">게시판</a><form method=post action="/checkout"><button>주문 목록</button></form><a href="/orders/delete">주문 내역</a><a href="/payment/history">결제 내역</a>';
    expect([...document.querySelectorAll("a,button")].map(isHighRiskClick)).toEqual(["delete","submit","delete",null]);
    expect(classifyStepRisk({tool:"click",find:"게시판",highRisk:true})).toBe("unapproved_write");
  });
});
