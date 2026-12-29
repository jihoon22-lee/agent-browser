import { accessibleName, createStyleCache, isDisabled, isRendered, walkDeep } from "./dom";
import { controlRisk, labelRisk } from "./action-risk";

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

const LOGIN_PATH = /\/(?:login|signin|sign-in|sso|oauth)(?:\/authorize)?\/?$/i;
const CAPTCHA_IFRAME = /(?:recaptcha|hcaptcha|turnstile|challenge-platform|arkoselabs|altcha)/i;
const OTP_LABEL =
  /(?:2단계\s*인증|이중\s*인증|인증\s*번호|인증\s*코드|보안\s*코드|two.factor|\b2fa\b|\botp\b|verification\s*code|one.time.?(?:code|password))/i;
const NON_VISIBLE_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);

export function classifyStepRisk(step: {
  tool: string;
  find?: string;
  note?: string;
  highRisk?: boolean;
  [key: string]: unknown;
}): "payment" | "unapproved_write" | null {
  const tool = step.tool.trim().replace(/^browser_/, "");
  if (tool === "click" || tool === "press") {
    const risks = [labelRisk(step.find ?? ""), labelRisk(step.note ?? "")];
    if (risks.includes("payment")) return "payment";
    if (risks.some(Boolean)) return "unapproved_write";
  }
  return step.highRisk ? "unapproved_write" : null;
}

function isLoginUrl(url: string) {
  try { return LOGIN_PATH.test(new URL(url).pathname); }
  catch { return false; }
}

function isOtpField(input: HTMLInputElement): boolean {
  if (!["text","tel","number","password"].includes(input.type)) return false;
  if (input.autocomplete.split(/\s+/).includes("one-time-code")) return true;
  const identity = (input.name + " " + input.id).replace(/([a-z])([A-Z])/g, "$1 $2");
  if (/(?:^|[^a-z])(?:otp|totp|2fa)(?:code|input)?(?:$|[^a-z])/i.test(identity)
    || OTP_LABEL.test(accessibleName(input, true))) return true;
  // A one-digit grid often has only a common form label.
  const codeLike = input.inputMode === "numeric" || input.type === "number"
    || (input.maxLength > 0 && input.maxLength <= 8);
  return codeLike && !!input.form && OTP_LABEL.test(input.form.innerText ?? input.form.textContent ?? "");
}

/** Evaluate live controls. Help text and URL segments alone cannot identify a payment or OTP prompt. */
export function detectHitlBlocker(
  doc: Document,
  opts: { currentUrl: string; expectedUrl?: string },
): HitlSignal | null {
  const cache = createStyleCache();
  let challenge = false, password = false, payment = false;
  const redirect = isLoginUrl(opts.currentUrl) && !isLoginUrl(opts.expectedUrl ?? "");
  walkDeep(doc, el => {
    if (challenge || isDisabled(el)) return;
    if (el instanceof HTMLIFrameElement && CAPTCHA_IFRAME.test(el.src + " " + el.title)
      || el.matches(".g-recaptcha, .h-captcha, .cf-turnstile, altcha-widget, [data-sitekey][data-callback]")) {
      challenge = true;
    } else if (el instanceof HTMLInputElement && !el.readOnly && el.type !== "hidden") {
      if (isOtpField(el)) challenge = true;
      if (el.type === "password") password = true;
    }
    if (el.matches("button,input[type=submit],input[type=button],[role=button]") && controlRisk(el) === "payment") payment = true;
  }, false, el => NON_VISIBLE_TAGS.has(el.tagName) || el.hasAttribute("hidden") ||
    el.getAttribute("aria-hidden") === "true" || !isRendered(el, {checkLayout: false, cache}));

  if (challenge) return {
    reason: "captcha_2fa", title: "CAPTCHA 또는 2단계 인증 감지",
    detail: "Chrome 탭에서 직접 인증을 마친 뒤 [이어서 진행]을 누르세요.", blocking: true,
  };
  if (password || redirect) return {
    reason: "login_redirect", title: "로그인 화면 감지",
    detail: "직접 로그인한 뒤 [이어서 진행]을 누르세요.", blocking: true,
  };
  if (payment) return {
    reason: "payment", title: "결제 · 주문 확정 단계 감지",
    detail: "결제 또는 주문 확정 동작을 확인하세요.", blocking: true,
  };
  return null;
}
