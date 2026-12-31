import words from "../../../protocol/action-risk.json";
import { accessibleName, roleOf } from "./dom";

export type ActionRisk = "delete" | "payment" | "submit";
const KINDS = ["delete", "payment", "submit"] as const;
/** A form's button that only shows something: "문서 검색", "결과 보기", "Search documents". One that does more says so. */
const SHOWS = new RegExp(["^(?:find|sort|next|prev(?:ious)?|back|cancel|close|ok|정렬|다음|이전|취소|닫기)$", "(?:검색|조회)(?:하기)?$", "필터(?: ?적용)?$",
  `(?:^|미리|자세히|더|전체|모두|크게|${words.lookups.filter(word => /[가-힣]/.test(word)).join("|")}) ?보기$`, "^(?:advanced |quick )?search\\b", "^(?:apply )?filters?\\b"].join("|"), "i");
const BESIDES = /저장|등록|수정|변경|추가|반영|하고|해서| 후 |및|\b(?:and|save|add|create|update|set|change|edit)\b|&/i;
/** "구매 신청" opens a list as a menu, but the button of an entry form sends the request. */
const REQUEST = /(?:요청|신청|의뢰|품의|requests?)$/i;
const LETTER = "[\\p{Alphabetic}\\p{N}]", LATIN = `(?![가-힣])${LETTER}`;
const isLetter = new RegExp(LETTER, "u"), isLatin = new RegExp(LATIN, "u");
const letter = (text: string, at: number) => isLetter.test(text[at] ?? ""), latin = (text: string, at: number) => isLatin.test(text[at] ?? "");
const compact = (text: string) => text.replaceAll(" ", "");
/** English terms are whole words, also right next to Korean ("카카오Pay"). Korean ones may be joined ("자동이체"), with or without their own space. */
const anyOf = (terms: string[]) => new RegExp(terms.map(term =>
  /^[a-z]/.test(term) ? `(?<!${LATIN})${term}(?!${LATIN})` : term.replaceAll(" ", " ?")).join("|"), "u");
const RISKS = KINDS.map(kind => [kind, anyOf(words[kind])] as const);
const ACTING = anyOf(words.acting);
const navigation = new Set(words.navigation.map(compact));

/** Words separated by one space. A name typed with gaps between its syllables ("결 제") is one word. */
function normalize(label: string): string {
  let out = "", spaced = false;
  for (const word of label.toLowerCase().split(new RegExp(`(?:(?!${LETTER}).)+`, "su"))) {
    if (!word) continue;
    const syllable = /^[가-힣]$/.test(word);
    out += (out && !(syllable && spaced) ? " " : "") + word;
    spaced = syllable;
  }
  return out;
}

/** The end of the longest of `terms` that starts at `at`, or -1. */
function longest(text: string, terms: string[], at: number): number {
  let best = -1;
  next: for (const term of terms) {
    let end = at;
    if (/^[a-z]/.test(term)) {
      end += term.length;
      if (!text.startsWith(term, at) || latin(text, at - 1) || latin(text, end)) continue;
    } else for (const char of term) {
      if (char === " ") { if (text[end] === " ") end++; }
      else if (text[end++] !== char) continue next;
    }
    best = Math.max(best, end);
  }
  return best;
}

/** "결제 수단", "구매 승인 내역", "주문자": an action's name that says what a menu, a list or a field is about. */
function menuEnd(text: string, start: number): number {
  const phrase = longest(text, words.phrases, start);
  // "구매 요청" opens a list; "구매 요청하기" sends the request.
  let best = phrase > start && !/^ ?(?:하기|합니|하시|하세)/.test(text.slice(phrase)) ? phrase : -1;
  let at = Math.max(best, longest(text, words.nouns, start));
  while (at > start) {
    if (words.endings.includes(text[at] ?? "") && !letter(text, at + 1)) best = ++at;
    const next = text[at] === " " ? at + 1 : at;
    const lookup = longest(text, words.lookups, next);
    if (lookup > next) best = at = lookup;
    else at = Math.max(longest(text, words.nouns, next), longest(text, words.between, next));
  }
  return best;
}

/** Reads a control's name. Keep in sync with action_label.rs: tests/fixtures/approval-cases.json covers both. */
function readLabel(label: string): { risk: ActionRisk | null; menu: boolean } {
  const text = normalize(label), name = compact(text);
  if (navigation.has(name) || navigation.has(name.replace(/(?:조회|보기)$/, ""))) return { risk: null, menu: true };
  if (!RISKS.some(([, terms]) => terms.test(text))) return { risk: null, menu: false };
  let rest = "";
  for (let at = 0; at < text.length;) {
    const end = menuEnd(text, at);
    rest += end > at ? "|" : text[at];
    at = Math.max(end, at + 1);
  }
  const risk = RISKS.find(([, terms]) => terms.test(rest))?.[0] ?? null;
  return { risk, menu: !risk && !isLetter.test(rest.replace(/보기|조회|열기|이동|으로|view|open|show|my/g, "")) };
}
export const labelRisk = (label: string): ActionRisk | null => readLabel(label).risk;
/** On a link that only opens a page, "결제" or "조회/이체" names that page. "결제하기" and "삭제" still act. */
export function linkLabelRisk(label: string): ActionRisk | null {
  const risk = labelRisk(label);
  return risk === "delete" || ACTING.test(normalize(label)) ? risk : null;
}

/** A link the browser simply follows. One that runs script is a button in disguise. */
function opensPage(el: Element): el is HTMLAnchorElement {
  if (!(el instanceof HTMLAnchorElement) || !/^(?!\s*#)\s*\S/.test(el.getAttribute("href") ?? "")) return false;
  return /^https?:$/.test(el.protocol) && roleOf(el) !== "button"
    && !["onclick", "download", "data-method", "data-confirm", "data-action"].some(name => el.hasAttribute(name));
}

function destinationRisk(url: string | null, writes: boolean, navigationLabel: boolean): ActionRisk | null {
  if (!url) return null;
  let path: string;
  try { path = new URL(url, document.baseURI).pathname; } catch { return null; }
  // The noun in a collection URL (such as /payment/history) isn't the action.
  const tail = path.replace(/\/+$/, "").split("/").at(-1)?.toLowerCase() ?? "";
  if (/^(?:delete|remove|destroy|revoke)$/.test(tail)) return "delete";
  if (/\/(?:order|payment)\/confirm\/?$/i.test(path) || tail === "place-order") return "payment";
  if (tail === "submit") return "submit";
  if (writes && /^(?:order|payment|pay|checkout|purchase|transfer)$/.test(tail)) return "payment";
  if (!navigationLabel && /^(?:pay|purchase|transfer)$/.test(tail)) return "payment";
  return null;
}

export function implicitFormRisk(form: HTMLFormElement): ActionRisk | null {
  return destinationRisk(form.getAttribute("action"), form.method === "post", false);
}

const FIELDS = ["textbox", "searchbox", "checkbox", "radio", "switch", "combobox"];
/** Whether the element says itself what it is: a button or link, or a field (never pressed for its label). */
export function isControl(el: Element): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement
    || ["button", "link", "menuitem", ...FIELDS].includes(roleOf(el));
}

/** A plain element that only its script makes a button (`<div onclick>결제하기</div>`) has just its own short name to go by.
 * A label picks a field, a role says what else it is, and a row or a card holds such words among many. */
export function scriptedName(el: Element): string {
  if (isControl(el) || el.hasAttribute("role") || el.closest("label")) return "";
  const name = (accessibleName(el) || el.textContent || "").trim();
  return name.length > 30 ? "" : name;
}

export function controlRisk(el: Element): ActionRisk | null {
  const input = el instanceof HTMLInputElement;
  const button = el instanceof HTMLButtonElement;
  const link = el instanceof HTMLAnchorElement;
  if (!isControl(el) || (input && !["submit", "button", "image"].includes(el.type)) || FIELDS.includes(roleOf(el))) return null;
  const label = accessibleName(el) || el.getAttribute("value") || el.textContent || "";
  const plain = opensPage(el);
  const { menu } = readLabel(label);
  const submits = (input && ["submit","image"].includes(el.type)) || (button && el.type === "submit" && !!el.form);
  const form = (input || button) && submits ? el.form : null;
  const writes = submits && (el.getAttribute("formmethod") ?? form?.method ?? "get").toLowerCase() === "post";
  const destination = destinationRisk(link ? el.getAttribute("href")
    : el.getAttribute("formaction") ?? form?.getAttribute("action") ?? null, writes, menu || (plain && !linkLabelRisk(label)));
  const risk = plain ? linkLabelRisk(label) : labelRisk(label);
  if (risk === "payment" || destination === "payment") return "payment";
  if (el.getAttribute("data-destructive") === "true" || el.getAttribute("data-danger") === "true"
    || destination === "delete") return "delete";
  if (risk || destination) return risk ?? destination;
  if (!submits || (menu && !(writes && REQUEST.test(label.trim()))) || (SHOWS.test(label.trim()) && !BESIDES.test(label))) return null;
  return form?.querySelector('input[type="search"],[role="searchbox"]') ? null : "submit";
}
