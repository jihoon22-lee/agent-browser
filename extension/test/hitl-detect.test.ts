// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { classifyStepRisk, detectHitlBlocker, readPageState } from "../src/content/hitl-detect";

describe("auto-handoff HITL detector", () => {
  it("detects login redirect and password form when expected URL is not a login page", () => {
    document.body.innerHTML = `
      <main>
        <h1>사내 SSO 로그인</h1>
        <form>
          <input type="text" name="username" />
          <input type="password" name="password" />
          <button type="submit">로그인</button>
        </form>
      </main>
    `;
    const signal = detectHitlBlocker(document, {
      currentUrl: "https://sso.corp.example/login?next=%2Fdashboard",
      expectedUrl: "https://erp.corp.example/dashboard",
    });
    expect(signal).not.toBeNull();
    expect(signal!.reason).toBe("login_redirect");
    expect(signal!.blocking).toBe(true);
  });

  it("detects CAPTCHA and 2FA/OTP verification screens", () => {
    document.body.innerHTML = `
      <div>
        <h2>2단계 인증</h2>
        <p>휴대폰으로 발송된 인증번호 6자리를 입력하세요.</p>
        <input type="text" autocomplete="one-time-code" />
      </div>
    `;
    const otpSignal = detectHitlBlocker(document, {
      currentUrl: "https://erp.corp.example/verify",
      expectedUrl: "https://erp.corp.example/dashboard",
    });
    expect(otpSignal?.reason).toBe("captcha_2fa");

    document.body.innerHTML = `
      <div>
        <iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile"></iframe>
      </div>
    `;
    const captchaSignal = detectHitlBlocker(document, {
      currentUrl: "https://shop.example.com/checkout",
      expectedUrl: "https://shop.example.com/checkout",
    });
    expect(captchaSignal?.reason).toBe("captcha_2fa");
  });

  it("detects payment pages and classifies submit/delete/payment steps as high risk", () => {
    document.body.innerHTML = `
      <main>
        <h1>주문 결제 확인</h1>
        <p>총 결제 금액: 120,000원</p>
        <button type="button">결제하기</button>
      </main>
    `;
    const paySignal = detectHitlBlocker(document, {
      currentUrl: "https://shop.example.com/payment/confirm",
      expectedUrl: "https://shop.example.com/cart",
    });
    expect(paySignal?.reason).toBe("payment");

    expect(classifyStepRisk({ tool: "click", find: "최종 제출" })).toBe("unapproved_write");
    expect(classifyStepRisk({ tool: "click", find: "항목 삭제" })).toBe("unapproved_write");
    expect(classifyStepRisk({ tool: "click", find: "Pay Now" })).toBe("payment");
    expect(classifyStepRisk({ tool: "click", find: "다음 페이지" })).toBeNull();
    expect(classifyStepRisk({ tool: "extract", kind: "table" })).toBeNull();
  });

  it("returns null on ordinary authenticated dashboard pages", () => {
    document.body.innerHTML = `
      <main>
        <h1>대시보드</h1>
        <p>오늘 접수된 티켓: 12건</p>
        <button type="button">새로 고침</button>
      </main>
    `;
    expect(
      detectHitlBlocker(document, {
        currentUrl: "https://erp.corp.example/dashboard",
        expectedUrl: "https://erp.corp.example/dashboard",
      }),
    ).toBeNull();
  });

  it("ignores scripts, styles, and hidden modals so ordinary pages do not false-positive", () => {
    document.body.innerHTML = `
      <main>
        <h1>일반 공지사항</h1>
        <p>오늘 배포가 정상 완료되었습니다.</p>
        <script>const msg = "Please enter verification code for 2fa";</script>
        <div style="display:none"><input type="password" name="hidden_pw" /><p>2단계 인증</p></div>
        <div hidden><input autocomplete="one-time-code" /></div>
      </main>
    `;
    expect(
      detectHitlBlocker(document, {
        currentUrl: "https://erp.corp.example/notices",
        expectedUrl: "https://erp.corp.example/notices",
      }),
    ).toBeNull();
  });
});

describe("active authentication and payment screens", () => {
  const detect = (html: string, path = "/help") => {
    document.body.innerHTML = html;
    return detectHitlBlocker(document, {currentUrl: "https://portal.example" + path, expectedUrl: "https://portal.example/"})?.reason;
  };
  it.each([
    ["<p>인증번호가 오지 않는 경우</p>", "/faq"],
    ["<a>2단계 인증 설정 방법</a><input type=search>", "/help"],
    ["<p>인증번호</p><input hidden autocomplete=one-time-code>", "/faq"],
    ["<p>인증번호</p><input disabled autocomplete=one-time-code>", "/faq"],
    ["<p>인증번호</p><input readonly name=otp>", "/faq"],
    ["<p>로그인 방법 안내</p>", "/login/help"],
    ["<p>계정 안내</p>", "/faq?next=/login"],
    ["<main data-sitekey=x>공지</main>", "/faq"],
    ["<input name=hotpot>", "/restaurant"],
    ["<button>다음 페이지</button>", "/payment/history"],
    ["<button>영수증 열기</button>", "/checkout/orders"],
    ["<a>거래 상세</a>", "/pay/receipts"],
  ])("does not interrupt %s on %s", (html, path) => expect(detect(html,path)).toBeUndefined());
  it.each([
    ["<input name=otpCode>", "/verify","captcha_2fa"],
    ["<label>인증번호<input inputmode=numeric></label>", "/verify","captcha_2fa"],
    ["<form>Verification code<input maxlength=6></form>", "/verify","captcha_2fa"],
    ["<div class=h-captcha data-sitekey=x></div>", "/verify","captcha_2fa"],
    ["<form><input type=password></form>", "/home","login_redirect"],
    ["<input type=email>", "/login?return=/dashboard","login_redirect"],
    ["<main>결제 금액<button>결제하기</button></main>", "/checkout","payment"],
  ])("still detects %s", (html,path,reason) => expect(detect(html,path)).toBe(reason));
});

describe("checks and logins that need nobody", () => {
  const read = (html: string, currentUrl = "https://portal.example/home", expectedUrl = "https://portal.example/") => {
    document.body.innerHTML = html;
    const { signal, signedIn } = readPageState(document, { currentUrl, expectedUrl });
    return [signal?.reason ?? null, signedIn];
  };
  const anchor = (size: string) => `<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?k=x&size=${size}"></iframe>`;

  it("stops for a CAPTCHA only while it waits for the user", () => {
    expect(read(`<div class="g-recaptcha" data-sitekey="x">${anchor("normal")}<textarea name="g-recaptcha-response"></textarea></div>`)[0]).toBe("captcha_2fa");
    for (const [name, html] of Object.entries({
      badge: `<div class="grecaptcha-badge">${anchor("invisible")}</div>`,
      hidden: '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox-invisible"></iframe>',
      "bound button": '<form><button class="g-recaptcha" data-sitekey="x" data-callback="send">보내기</button></form>',
      invisible: '<div class="h-captcha" data-sitekey="x" data-size="invisible"></div>',
    })) expect(read(html)[0], name).toBeNull();
    const form = `<form><div class="g-recaptcha" data-sitekey="x">${anchor("normal")}<textarea name="g-recaptcha-response">passed</textarea></div></form>`;
    expect(read(form)[0]).toBeNull();
    expect(read('<div class="cf-turnstile" data-sitekey="x"><input type="hidden" name="cf-turnstile-response" value="passed"></div>')[0]).toBeNull();
    // One passed check says nothing about another.
    expect(read(form + '<form><div class="h-captcha" data-sitekey="y"></div></form>')[0]).toBe("captcha_2fa");
  });

  it("knows a page that is logged in", () => {
    const login = '<form><input type="password"><button>로그인</button></form>';
    expect(read(login)).toEqual(["login_redirect", false]);
    for (const name of ["로그아웃", "Log out", "Sign out", "Logout"]) expect(read(`<a href="/bye">${name}</a>${login}`)).toEqual([null, true]);
    expect(read("<button hidden>로그아웃</button><button>로그아웃 안내</button>")).toEqual([null, false]);
    // A login address that went on to another page did so because there was nothing to log in to.
    expect(read("<h1>업무 홈</h1>", "https://portal.example/home", "https://portal.example/login")).toEqual([null, true]);
    expect(read(login, "https://portal.example/home", "https://portal.example/login")).toEqual(["login_redirect", false]);
    expect(read("<h1>업무 홈</h1>")).toEqual([null, false]);
  });
});
