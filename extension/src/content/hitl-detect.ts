export type HitlReason =
  | "login_redirect"
  | "captcha_2fa"
  | "unapproved_write"
  | "payment"
  | "repeated_failure";

export type HitlSignal = {
  reason: HitlReason;
  title: string;
  detail: string;
  blocking: true;
};

const LOGIN_URL_RE = /(?:^|\/)(?:login|signin|sign-in|sso|oauth|auth\/login|account\/login)(?:\/|\?|$)/i;
const CAPTCHA_IFRAME_RE = /(?:recaptcha|hcaptcha|turnstile|challenge-platform|arkoselabs|altcha)/i;
const OTP_TEXT_RE =
  /(?:2단계\s*인증|이중\s*인증|인증번호|인증\s*코드|보안\s*코드|two-factor|2fa|verification\s*code|enter\s*code|one-time\s*code|verify\s*you\s*are\s*human|are\s*you\s*a\s*robot)/i;
const PAYMENT_URL_RE = /(?:^|\/)(?:checkout|payment|pay|billing\/confirm|order\/confirm)(?:\/|\?|$)/i;
const PAYMENT_ACTION_RE =
  /(?:결제하기|결제\s*진행|주문\s*확정|구매\s*확정|송금|이체\s*실행|pay\s*now|complete\s*order|place\s*order|confirm\s*payment|checkout)/i;
const HIGH_RISK_ACTION_RE =
  /(?:제출|삭제|제거|승인|발송|전송|확정|등록\s*완료|submit|delete|remove|approve|send|confirm|publish|transfer)/i;

export function classifyStepRisk(step: {
  tool: string;
  find?: string;
  note?: string;
  highRisk?: boolean;
  [key: string]: unknown;
}): "payment" | "unapproved_write" | null {
  const tool = step.tool.trim().replace(/^browser_/, "");
  const text = `${step.find ?? ""} ${step.note ?? ""}`.trim();
  if ((tool === "click" || tool === "press") && PAYMENT_ACTION_RE.test(text)) {
    return "payment";
  }
  if (step.highRisk) return "unapproved_write";
  if ((tool === "click" || tool === "press") && HIGH_RISK_ACTION_RE.test(text)) {
    return "unapproved_write";
  }
  return null;
}

function visibleText(doc: Document): string {
  return (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 4000);
}

/**
 * Inspects the current document + URL for human-in-the-loop blockers (CAPTCHA/2FA,
 * login/session expiry redirect, or payment confirmation) so unattended/batch execution
 * pauses cleanly and notifies the user for 1-click takeover and resume.
 */
export function detectHitlBlocker(
  doc: Document,
  opts: { currentUrl: string; expectedUrl?: string },
): HitlSignal | null {
  const currentUrl = opts.currentUrl || "";
  const expectedUrl = opts.expectedUrl || "";
  const text = visibleText(doc);

  // 1. CAPTCHA / 2FA / OTP checks first (most specific).
  const iframes = [...doc.querySelectorAll("iframe")];
  const hasCaptchaFrame = iframes.some(frame =>
    CAPTCHA_IFRAME_RE.test(`${frame.getAttribute("src") ?? ""} ${frame.getAttribute("title") ?? ""}`),
  );
  const hasCaptchaWidget = Boolean(
    doc.querySelector(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], altcha-widget"),
  );
  const hasOtpInput = Boolean(
    doc.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]'),
  );
  if (hasCaptchaFrame || hasCaptchaWidget || hasOtpInput || OTP_TEXT_RE.test(text)) {
    return {
      reason: "captcha_2fa",
      title: "CAPTCHA 또는 2단계 인증 감지",
      detail: "사람의 인증 확인이 필요한 화면입니다. Chrome 탭에서 직접 통과한 뒤 [이어서 진행]을 누르세요.",
      blocking: true,
    };
  }

  // 2. Login redirect / session expiry.
  const expectedIsLogin = LOGIN_URL_RE.test(expectedUrl);
  const currentIsLogin = LOGIN_URL_RE.test(currentUrl);
  const hasPasswordInput = Boolean(doc.querySelector('input[type="password"]'));
  if (!expectedIsLogin && (currentIsLogin || hasPasswordInput)) {
    return {
      reason: "login_redirect",
      title: "로그인 화면 이탈 / 세션 만료 감지",
      detail: "로그인이 필요하거나 세션이 만료된 것으로 보입니다. 직접 로그인한 뒤 [이어서 진행]을 누르세요.",
      blocking: true,
    };
  }

  // 3. Payment / checkout confirmation screen.
  const buttons = [...doc.querySelectorAll('button, input[type="submit"], [role="button"]')];
  const hasPayButton = buttons.some(btn =>
    PAYMENT_ACTION_RE.test(`${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""} ${(btn as HTMLInputElement).value ?? ""}`),
  );
  if (PAYMENT_URL_RE.test(currentUrl) || (hasPayButton && /(?:결제|금액|주문|total|payment|checkout)/i.test(text))) {
    return {
      reason: "payment",
      title: "결제 · 주문 확정 단계 감지",
      detail: "결제 또는 주문 확정 화면에 도달해 자동 실행을 멈췄습니다. 내용을 확인한 뒤 직접 진행하거나 재개하세요.",
      blocking: true,
    };
  }

  return null;
}
