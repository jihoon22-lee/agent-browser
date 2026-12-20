import { ProtocolError } from "../protocol/errors";
import { accessibleName, isRendered, roleOf } from "./dom";
import { clipText } from "./text";

export const optionLabel = (option: HTMLOptionElement) => (option.label || option.text).trim();

/** A label as a model may rewrite it: entities decoded, case and spacing ignored. */
function foldLabel(text: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, name: string) => name === "#39" ? "'" : entities[name.toLowerCase()]!)
    .split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}
/** Whether `label` holds `wanted` as whole words: not cut out of a longer word or number. */
function containsWords(label: string, wanted: string): boolean {
  if (!wanted) return false;
  const startsWord = /^[\p{L}\p{N}]/u, endsWord = /[\p{L}\p{N}]$/u;
  const left = startsWord.test(wanted), right = endsWord.test(wanted);
  for (let at = label.indexOf(wanted); at >= 0; at = label.indexOf(wanted, at + 1)) {
    // Each adjacent code point takes at most two UTF-16 units. Don't copy the
    // whole label for every substring, or split a non-BMP letter or digit.
    if (left && endsWord.test(label.slice(Math.max(0, at - 2), at))) continue;
    const end = at + wanted.length;
    if (right && startsWord.test(label.slice(end, end + 2))) continue;
    return true;
  }
  return false;
}
/** Up to `max` labels to offer when none matched: those sharing the most words with what was asked
 * for, in page order within the same score; the first labels when nothing is shared. */
function closestLabels(labels: string[], wanted: string, max: number): string[] {
  const words = wanted.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1);
  const scored = labels.map((label, index) => {
    const own = new Set(foldLabel(label).split(/[^\p{L}\p{N}]+/u));
    return { label, index, score: words.filter(word => own.has(word)).length };
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.length ? scored.slice(0, max).map(entry => entry.label) : labels.slice(0, max);
}

/** Resolve the first matching tier, never the first member of an ambiguous tier. */
export function selectOption(el: HTMLSelectElement, want: string): HTMLOptionElement {
  const options = [...el.options], folded = foldLabel(want);
  let matches = options.filter(o => o.value === want);
  if (!matches.length) matches = options.filter(o => optionLabel(o) === want);
  if (!matches.length && folded) matches = options.filter(o => foldLabel(optionLabel(o)) === folded);
  if (!matches.length && folded) matches = options.filter(o => containsWords(foldLabel(optionLabel(o)), folded));
  if (matches.length === 1) return matches[0]!;
  const ambiguous = matches.length > 1;
  const labels = ambiguous ? matches.slice(0, 20).map(optionLabel) : closestLabels(options.map(optionLabel), folded, 20);
  const message = ambiguous ? "Several options match. Use a unique value or displayed label."
    : `No option "${clipText(want, 128)}${want.length > 128 ? "…" : ""}".`;
  throw new ProtocolError("ELEMENT_NOT_FOUND", message, "never", {
    ...(ambiguous ? { ambiguous, candidates: matches.slice(0, 5).map(o => ({label:clipText(optionLabel(o),128),value:clipText(o.value,128)})) } : {}),
    options: labels.map(label => clipText(label, 128)), optionsTotal: options.length,
    optionsTruncated: options.length > labels.length || labels.some(label => label.length > 128),
  });
}

export const checkableRole = (role: string) => ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role);
export function ariaChecked(el: Element): boolean | undefined {
  const checked = el.getAttribute("aria-checked");
  if (checked === "true" || checked === "false") return checked === "true";
  if (checked !== null) return;
  const state = el.getAttribute("data-state");
  if (state === "on" || state === "checked") return true;
  if (state === "off" || state === "unchecked") return false;
}

/** Limit choices to the widget, or a popup it explicitly owns in its tree. */
export function ariaOptions(el: Element, visibleOnly: boolean): Element[] {
  const roots = new Set([el]);
  const tree = el.getRootNode() as Document | ShadowRoot;
  const ids = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].join(" ").split(/\s+/);
  for (const id of ids) {
    const owned = id && tree.getElementById(id);
    if (owned && !owned.contains(el)) roots.add(owned);
  }
  const options = new Set<Element>();
  const checkLayout = visibleOnly && document.documentElement.getClientRects().length > 0;
  for (const root of roots) {
    const children = roleOf(root) === "option" ? [root] : root.querySelectorAll('[role="option"]');
    for (const option of children) {
      const widget = '[role="listbox"],[role="combobox"]';
      const owner = option.parentElement?.closest(widget);
      const embedded = roleOf(root) === "combobox" && owner?.matches('[role="listbox"]')
        && owner.parentElement?.closest(widget) === root;
      if (root !== option && owner && owner !== root && !embedded) continue;
      if (!visibleOnly || isRendered(option,{checkLayout})) options.add(option);
    }
  }
  return [...options];
}
export const ariaLabel = (o: Element) => accessibleName(o, false, Infinity) || o.getAttribute("data-value") || "";

export function ariaChoice(options: Element[], wanted: string, opened = false) {
  const text = foldLabel(wanted);
  if (!text) throw new ProtocolError("INVALID_PARAMS", "Choose a nonempty option label.");
  const labels = options.map(ariaLabel);
  const exact = options.filter((o,i) => o.getAttribute("data-value") === wanted || foldLabel(labels[i]!) === text);
  const matches = exact.length ? exact : options.filter((_,i) => containsWords(foldLabel(labels[i]!), text));
  if (matches.length === 1) return matches[0]!;
  throw new ProtocolError("ELEMENT_NOT_FOUND", matches.length
    ? "Several options match. Choose a unique value or label."
    : "No option matched the requested value or label.", "never", {
    executed: opened, ambiguous: matches.length > 1,
    options: (matches.length ? matches : options).slice(0, 12).map(o => clipText(ariaLabel(o), 80)),
  });
}
