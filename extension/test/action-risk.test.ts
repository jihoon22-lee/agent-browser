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

it("records actual destination and destructive evidence even for an ordinary label",async()=>{
  const {createRecorderSession}=await import("../src/content/recorder");
  const recorder=createRecorderSession(location.href);
  document.body.innerHTML='<form method="post" action="/payment"><button>진행</button></form><button data-danger="true">완료</button><a href="/checkout">영수증 열기</a>';
  for(const control of document.querySelectorAll("button,a")) recorder.recordClick(control);
  const draft=buildPlaybookDraftFromEvents("controls",recorder.events());
  expect(draft.steps.map(s=>s.highRisk)).toEqual([true,true,false]);
  const {controlRisk}=await import("../src/content/action-risk");
  expect([...document.querySelectorAll("button,a")].map(controlRisk)).toEqual(["payment","delete",null]);
});

it("keeps hover, Tab and focusing a text field out of activation risk",()=>{
  for(const action of [{tool:"click",mode:"hover"},{tool:"press",key:"Tab"},{tool:"click",role:"textbox"}]){
    expect(classifyStepRisk({...action,find:"결제하기"})).toBeNull();
    expect(classifyStepRisk({...action,find:"결제하기",highRisk:true})).toBe("unapproved_write");
  }
});

it("does not treat an unrelated number field and an OTP help paragraph as an active challenge",async()=>{
  const {detectHitlBlocker}=await import("../src/content/hitl-detect");
  const detect=(html:string)=>{
    document.body.innerHTML=html;
    return detectHitlBlocker(document,{currentUrl:"https://example.test/account"});
  };
  expect(detect('<form><label>우편번호<input maxlength="5" inputmode="numeric"></label><p>인증번호가 도착하지 않는 경우</p></form>')).toBeNull();
  expect(detect('<form><input type="number"><div hidden>인증번호</div></form>')).toBeNull();
  expect(detect('<form><input autocomplete="username"><button>로그인</button></form>')?.reason).toBe("login_redirect");
  expect(detect('<form><input autocomplete="username"><button hidden>로그인</button></form>')).toBeNull();
  expect(detect('<form><legend>인증번호</legend><input maxlength="1"><input maxlength="1"><input maxlength="1"><input maxlength="1"></form>')?.reason).toBe("captcha_2fa");
});
