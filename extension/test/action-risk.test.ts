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
    const role = link ? "link" : "button";
    expect(classifyStepRisk({tool:"click",find:label,role})).toBe(risk === "payment" ? "payment" : risk ? "unapproved_write" : null);
    const draft = buildPlaybookDraftFromEvents("test", [{kind:"click",url:location.href,name:label,role,at:0}]);
    expect(draft.steps.at(-1)?.highRisk).toBe(!!risk);
  });
  it("respects destructive controls and real submit destinations even with navigation labels", () => {
    document.body.innerHTML = '<a data-destructive="true">게시판</a><form method=post action="/checkout"><button>주문 목록</button></form><a href="/orders/delete">주문 내역</a><a href="/payment/history">결제 내역</a>';
    expect([...document.querySelectorAll("a,button")].map(isHighRiskClick)).toEqual(["delete","submit","delete",null]);
    expect(classifyStepRisk({tool:"click",find:"게시판",highRisk:true})).toBe("unapproved_write");
  });
});

it("lets a menu name pass only on a link that just opens a page",async()=>{
  const {controlRisk}=await import("../src/content/action-risk");
  const verdicts=(html:string)=>{ document.body.innerHTML=html; return [...document.querySelectorAll("a")].map(controlRisk); };
  expect(verdicts('<a href="/pay/menu">결제</a><a href="/transfer">계좌이체</a><a href="/checkout">Checkout</a><a href="/list" role="menuitem">송금</a>'))
    .toEqual([null,null,null,null]);
  // The same words run something when the link is a button in disguise.
  expect(verdicts('<a href="#">결제</a><a href="javascript:pay()">결제</a><a href="/pay/menu" onclick="pay()">결제</a><a href="/pay/menu" role="button">결제</a><a href="/pay/menu" data-method="post">결제</a><a>결제</a>'))
    .toEqual(["payment","payment","payment","payment","payment","payment"]);
  expect(verdicts('<a href="/orders/delete">결제</a><a href="/order/confirm">주문</a><a href="/submit">게시</a>')).toEqual(["delete","payment","submit"]);
});

it("treats a lookup name on a post form as a lookup, but not an entry form",async()=>{
  const {controlRisk}=await import("../src/content/action-risk");
  document.body.innerHTML='<form method="post" action="/page.aspx"><button>결제 내역 조회</button><button>승인 대기 문서</button><button>게시글 등록</button><button>결제 수단 변경</button><button>로그인</button><button>구매 신청</button><button>구매 요청 조회</button></form><form><button>구매 신청</button></form><button>구매 신청</button>';
  expect([...document.querySelectorAll("button")].map(controlRisk)).toEqual([null,null,"submit","submit","submit","submit",null,null,null]);
});

it("takes the button of a form that only looks something up for what it says",async()=>{
  const {controlRisk}=await import("../src/content/action-risk");
  const verdicts=(...labels:string[])=>{ document.body.innerHTML=`<form>${labels.map(label=>`<button>${label}</button>`).join("")}</form>`; return [...document.querySelectorAll("button")].map(controlRisk); };
  const lookups=["조회","조회하기","문서 검색","사원 조회","상세조회","통합 검색하기","필터 적용","결과 보기","상세 보기","미리보기","자세히 보기","더보기","Search","Search documents","Advanced search","Apply filters","Filter results"];
  expect(verdicts(...lookups)).toEqual(lookups.map(()=>null));
  // What it does besides, or a name that says nothing of a lookup, still counts.
  const acts=["저장","적용","조회 후 저장","조회수 올리기","검색어 등록","비밀번호 찾기","확인","저장 후 조회","등록하고 보기","구독해 보기","지워보기","바꿔 보기","Research","Save search","Search and replace","Save filter","Filter and create rule","Find my account"];
  expect(verdicts(...acts)).toEqual(acts.map(()=>"submit"));
  expect(verdicts("전체 삭제 후 조회","제출 내용 보기")).toEqual(["delete",null]);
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
