import words from "../../../protocol/action-risk.json";
import { accessibleName, roleOf } from "./dom";

export type ActionRisk = "delete" | "payment" | "submit";
const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, " ");
const compact = (s: string) => s.replaceAll(" ", "");
const navigation = new Set(words.navigation.map(s => compact(normalize(s))));
const safeSubmit = /^(?:search|find|filter|sort|next|prev(?:ious)?|back|cancel|close|ok|검색|조회|필터|정렬|다음|이전|취소|닫기)$/i;

function isNavigation(text: string): boolean {
  // Match the entire label. "결제 내역 삭제" must never inherit "결제 내역".
  return navigation.has(compact(text).replace(/(?:조회|보기)$/, "")) || navigation.has(compact(text));
}

/** Keep in sync with playbook::label_risk. English terms require whole words. */
export function labelRisk(label: string): ActionRisk | null {
  const text = normalize(label);
  if (!text || isNavigation(text)) return null;
  const english = " " + text.replace(/[^a-z0-9]+/g, " ") + " ";
  const korean = compact(text);
  for (const risk of ["delete","payment","submit"] as const) {
    if (words[risk].some(term => /[a-z]/.test(term)
      ? english.includes(" " + term + " ") : korean.includes(compact(term)))) return risk;
  }
  return null;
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

/** Never treat a field as a submit button just because of its label. */
export function controlRisk(el: Element): ActionRisk | null {
  const input = el instanceof HTMLInputElement;
  if (input && !["submit", "button", "image"].includes(el.type)) return null;
  const role = roleOf(el);
  if (["textbox","searchbox","checkbox","radio","switch","combobox"].includes(role)) return null;
  const button = el instanceof HTMLButtonElement;
  const link = el instanceof HTMLAnchorElement;
  if (!(button || link || input || ["button","link","menuitem"].includes(role))) return null;
  const label = normalize(accessibleName(el) || el.getAttribute("value") || el.textContent || "");
  const submits = (input && ["submit","image"].includes(el.type)) || (button && el.type === "submit" && !!el.form);
  const form = (input || button) && submits ? el.form : null;
  const writes = submits && (el.getAttribute("formmethod") ?? form?.method ?? "get").toLowerCase() === "post";
  const destination = destinationRisk(link ? el.getAttribute("href")
    : el.getAttribute("formaction") ?? form?.getAttribute("action") ?? null, writes, isNavigation(label));
  const risk = labelRisk(label);
  if (risk === "payment" || destination === "payment") return "payment";
  if (el.getAttribute("data-destructive") === "true" || el.getAttribute("data-danger") === "true"
    || destination === "delete") return "delete";
  if (risk || destination) return risk ?? destination;
  if (!submits || safeSubmit.test(label)) return null;
  if (isNavigation(label) && !writes) return null;
  return form?.querySelector('input[type="search"],[role="searchbox"]') ? null : "submit";
}
