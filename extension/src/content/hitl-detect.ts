import { createStyleCache, isRendered, walkDeep } from "./dom";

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
const NON_VISIBLE_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);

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

function isElementVisible(el: Element, cache: ReturnType<typeof createStyleCache>): boolean {
  if (el.hasAttribute("hidden")) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  // checkLayout: false keeps compatibility with jsdom unit tests while still honoring display:none / visibility:hidden / hidden ancestors.
  return isRendered(el, { checkLayout: false, cache });
}

function visibleText(doc: Document, cache: ReturnType<typeof createStyleCache>): string {
  const body = doc.body;
  if (!body) return "";
  const chunks: string[] = [];
  let total = 0;
  const collect = (root: Node) => {
    for (const node of root.childNodes) {
      if (total >= 4000) return;
      if (node.nodeType === 3) {
        const t = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
        if (t) {
          chunks.push(t);
          total += t.length + 1;
        }
      } else if (node.nodeType === 1) {
        const el = node as Element;
        if (NON_VISIBLE_TAGS.has(el.tagName)) continue;
        if (!isElementVisible(el, cache)) continue;
        if (el.shadowRoot) collect(el.shadowRoot);
        collect(el);
      }
    }
  };
  collect(body);
  return chunks.join(" ").slice(0, 4000);
}

/**
 * Inspects rendered visible DOM (including open Shadow DOM, skipping scripts/styles/hidden modals)
 * + URL for human-in-the-loop blockers (CAPTCHA/2FA, login/session expiry redirect, or payment).
 */
export function detectHitlBlocker(
  doc: Document,
  opts: { currentUrl: string; expectedUrl?: string },
): HitlSignal | null {
  const currentUrl = opts.currentUrl || "";
  const expectedUrl = opts.expectedUrl || "";
  const styleCache = createStyleCache();
  const text = visibleText(doc, styleCache);

  let hasCaptchaFrame = false;
  let hasCaptchaWidget = false;
  let hasOtpInput = false;
  let hasPasswordInput = false;
  let hasPayButton = false;

  walkDeep(
    doc,
    el => {
      if (NON_VISIBLE_TAGS.has(el.tagName) || !isElementVisible(el, styleCache)) return;
      const tag = el.tagName;
      if (tag === "IFRAME") {
        if (CAPTCHA_IFRAME_RE.test(`${el.getAttribute("src") ?? ""} ${el.getAttribute("title") ?? ""}`)) {
          hasCaptchaFrame = true;
        }
      }
      if (
        el.matches(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], altcha-widget")
      ) {
        hasCaptchaWidget = true;
      }
      if (tag === "INPUT") {
        const type = (el.getAttribute("type") ?? "text").toLowerCase();
        const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
        const nameId = `${el.getAttribute("name") ?? ""} ${el.getAttribute("id") ?? ""}`;
        if (ac.split(/\s+/).includes("one-time-code") || /otp/i.test(nameId)) {
          hasOtpInput = true;
        }
        if (type === "password") {
          hasPasswordInput = true;
        }
        if (type === "submit" && PAYMENT_ACTION_RE.test(`${(el as HTMLInputElement).value ?? ""} ${el.getAttribute("aria-label") ?? ""}`)) {
          hasPayButton = true;
        }
      }
      if (tag === "BUTTON" || el.getAttribute("role") === "button") {
        if (PAYMENT_ACTION_RE.test(`${el.textContent ?? ""} ${el.getAttribute("aria-label") ?? ""}`)) {
          hasPayButton = true;
        }
      }
    },
    false,
    el => NON_VISIBLE_TAGS.has(el.tagName) || !isElementVisible(el, styleCache),
  );

  // 1. CAPTCHA / 2FA / OTP checks first (most specific).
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
  if (!expectedIsLogin && (currentIsLogin || hasPasswordInput)) {
    return {
      reason: "login_redirect",
      title: "로그인 화면 이탈 / 세션 만료 감지",
      detail: "로그인이 필요하거나 세션이 만료된 것으로 보입니다. 직접 로그인한 뒤 [이어서 진행]을 누르세요.",
      blocking: true,
    };
  }

  // 3. Payment / checkout confirmation screen.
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
