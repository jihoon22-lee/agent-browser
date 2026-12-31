import { accessibleName, createStyleCache, isDisabled, isRendered, walkDeep } from "./dom";
import { controlRisk, labelRisk, linkLabelRisk } from "./action-risk";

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
const LOGOUT = /^(?:로그\s?아웃|(?:log|sign)[\s-]?(?:out|off))$/i;
const CAPTCHA_WIDGET = ".g-recaptcha, .h-captcha, .cf-turnstile, altcha-widget, [data-sitekey][data-callback]";
const NON_VISIBLE_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);

export function classifyStepRisk(step: {
  tool: string;
  find?: string;
  note?: string;
  highRisk?: boolean;
  [key: string]: unknown;
}): "payment" | "unapproved_write" | null {
  const tool = step.tool.trim().replace(/^browser_/, "");
  const focusesField = ["textbox","searchbox","checkbox","radio","switch","combobox"].includes(String(step.role));
  const activates = (tool === "click" && !focusesField && (!step.mode || step.mode === "click" || step.mode === "double"))
    || (tool === "press" && (!step.key || step.key === "Enter" || step.key === "Space" || step.key === " "));
  if (activates) {
    const name = tool === "click" && step.role === "link" ? linkLabelRisk : labelRisk;
    const risks = [name(step.find ?? ""), labelRisk(step.note ?? "")];
    if (risks.includes("payment")) return "payment";
    if (risks.some(Boolean)) return "unapproved_write";
  }
  return step.highRisk ? "unapproved_write" : null;
}

function isLoginUrl(url: string) {
  try { return LOGIN_PATH.test(new URL(url).pathname); }
  catch { return false; }
}

export function isOtpField(input: HTMLInputElement): boolean {
  if (!["text","tel","number","password"].includes(input.type)) return false;
  if (input.autocomplete.split(/\s+/).includes("one-time-code")) return true;
  const identity = (input.name + " " + input.id).replace(/([a-z])([A-Z])/g, "$1 $2");
  if (/(?:^|[^a-z])(?:otp|totp|2fa)(?:code|input)?(?:$|[^a-z])/i.test(identity)
    || OTP_LABEL.test(accessibleName(input, true))) return true;
  // A one-digit grid often has only a common form label.
  const codeLike = input.inputMode === "numeric" || input.type === "number"
    || (input.maxLength > 0 && input.maxLength <= 8);
  if (!codeLike || !input.form) return false;
  // A form may also have a postcode field and an unrelated help paragraph.
  // Use a field group's actual prompt, excluding hidden descendants and help text.
  const group = input.closest("fieldset") ?? input.form;
  const prompt = Array.from(group.childNodes).map(node => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node instanceof Element && node.matches("legend,h1,h2,h3,[role=heading]")
      && !node.closest('[hidden],[aria-hidden="true"]') && isRendered(node,{checkLayout:false})) return node.textContent;
    return "";
  }).join(" ");
  return OTP_LABEL.test(prompt) && (input.maxLength === 1 || !accessibleName(input,true));

}

/** Whether a CAPTCHA waits for the user: an invisible one checks by itself, and a passed one holds its answer. */
function waitsForUser(widget: Element): boolean {
  if (widget.matches("button,input,[data-size=invisible]") || (widget instanceof HTMLIFrameElement && /\binvisible\b/i.test(widget.src))) return false;
  const around = widget.parentElement?.closest(CAPTCHA_WIDGET + ",form") ?? widget.ownerDocument;
  return ![...around.querySelectorAll<HTMLInputElement>('[name$="captcha-response"],[name="cf-turnstile-response"],[name="altcha"]')].some(field => field.value);
}

/** Evaluate live controls. Help text and URL segments alone cannot identify a payment or OTP prompt.
 * `signedIn`: the page offers to log out, or a login address went on to another page. */
export function readPageState(
  doc: Document,
  opts: { currentUrl: string; expectedUrl?: string },
): { signal: HitlSignal | null; signedIn: boolean } {
  const cache = createStyleCache();
  let challenge = false, password = false, payment = false, logout = false;
  const loginFields = new Set<HTMLFormElement>(), loginActions = new Set<HTMLFormElement>();
  const checkLayout = doc.documentElement.getClientRects().length > 0;
  const redirect = isLoginUrl(opts.currentUrl) && !isLoginUrl(opts.expectedUrl ?? "");
  walkDeep(doc, el => {
    if (challenge || isDisabled(el)) return;
    if (checkLayout && el.matches("input,button,iframe,[role=button]") && !isRendered(el,{checkLayout,cache})) return;
    if (el instanceof HTMLIFrameElement && CAPTCHA_IFRAME.test(el.src + " " + el.title) || el.matches(CAPTCHA_WIDGET)) {
      if (waitsForUser(el)) challenge = true;
    } else if (el instanceof HTMLInputElement && !el.readOnly && el.type !== "hidden") {
      if (isOtpField(el)) challenge = true;
      if (el.type === "password") password = true;
      if (el.form && (el.autocomplete.split(/\s+/).includes("username") || el.type === "email"
        || /^(?:user_?name|user_?id|email|login)$/i.test(el.name))) loginFields.add(el.form);
    }
    if (el.matches("a,button,input[type=submit],input[type=button],[role=button],[role=menuitem]") && LOGOUT.test(accessibleName(el))
      && isRendered(el, { checkLayout, cache })) logout = true;
    if (el.matches("button,input[type=submit],input[type=button],[role=button]")) {
      const form = el.closest("form");
      if (form && /^(?:로그인|sign in|log in|login)$/i.test(accessibleName(el))) loginActions.add(form);
      if (controlRisk(el) === "payment") payment = true;
    }
  }, false, el => NON_VISIBLE_TAGS.has(el.tagName) || el.hasAttribute("hidden") ||
    el.getAttribute("aria-hidden") === "true" || !isRendered(el, {checkLayout: false, cache}));

  const stop = (signal: HitlSignal) => ({ signal, signedIn: logout });
  if (challenge) return stop({
    reason: "captcha_2fa", title: "CAPTCHA 또는 2단계 인증 감지",
    detail: "Chrome 탭에서 직접 인증을 마친 뒤 [이어서 진행]을 누르세요.", blocking: true,
  });
  // Where one can log out, a password field belongs to the page's own work.
  if (!logout && (password || redirect || [...loginFields].some(form => loginActions.has(form)))) return stop({
    reason: "login_redirect", title: "로그인 화면 감지",
    detail: "직접 로그인한 뒤 [이어서 진행]을 누르세요.", blocking: true,
  });
  if (payment) return stop({
    reason: "payment", title: "결제 · 주문 확정 단계 감지",
    detail: "결제 또는 주문 확정 동작을 확인하세요.", blocking: true,
  });
  return { signal: null, signedIn: logout || (isLoginUrl(opts.expectedUrl ?? "") && !isLoginUrl(opts.currentUrl)) };
}
export const detectHitlBlocker = (...page: Parameters<typeof readPageState>) => readPageState(...page).signal;
