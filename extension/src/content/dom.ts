import { clipText } from "./text";
const INTERACTIVE = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=listbox],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=spinbutton],[role=slider],[role=treeitem],[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only]";
const INTERACTIVE_OR_HANDLER = INTERACTIVE + ",[onclick],[onmousedown],[onpointerdown],[draggable=true]";
export function isInteractive(el: Element): boolean {
  // Anonymous layout elements still get the separate CSS pointer check.
  if ((el.tagName === "DIV" || el.tagName === "SPAN") && !el.hasAttributes()) return false;
  if (el instanceof HTMLButtonElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el.tagName === "SUMMARY") return true;
  if (el instanceof HTMLLabelElement && el.control instanceof HTMLInputElement) {
    if (el.control.type === "file") return true;
    if ((el.control.type === "checkbox" || el.control.type === "radio") && !isDisplayRendered(el.control)) return true;
  }
  if (!el.hasAttributes()) return el instanceof HTMLInputElement;
  return el.matches(INTERACTIVE_OR_HANDLER) || (el.hasAttribute("tabindex") && (el as HTMLElement).tabIndex >= 0);
}

export function composedParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  // A detached anchor/area is its own root and has a URL `host` string.
  return root instanceof ShadowRoot ? root.host : null;
}
export function deepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}
export function composedClosest(el: Element | null, selector: string): Element | null {
  for (let node: Element | null = el; node; node = composedParent(node)) {
    if (node.matches(selector)) return node;
  }
  return null;
}
export function composedContains(ancestor: Element, target: Element): boolean {
  for (let node: Element | null = target; node; node = composedParent(node)) {
    if (node === ancestor) return true;
  }
  return false;
}
export function isDisabled(el: Element): boolean {
  if (el.matches(':disabled')) return true;
  for (let node: Element | null = el; node; node = composedParent(node))
    if (node.hasAttribute('inert') || node.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

export type StyleCache = { style: WeakMap<Element, CSSStyleDeclaration>; rendered: WeakMap<Element, boolean> };
export function createStyleCache(): StyleCache { return { style: new WeakMap(), rendered: new WeakMap() }; }
function styleOf(el: Element, cache?: StyleCache): CSSStyleDeclaration {
  if (!cache) return getComputedStyle(el);
  let cs = cache.style.get(el);
  if (!cs) { cs = getComputedStyle(el); cache.style.set(el, cs); }
  return cs;
}
function isDisplayRendered(el: Element, cache?: StyleCache): boolean {
  if (cache) {
    const cached = cache.rendered.get(el);
    if (cached !== undefined) return cached;
  }
  let ok = true;
  if ((el as HTMLElement).hidden) ok = false;
  else if (el.parentElement?.shadowRoot && !el.assignedSlot) ok = false;
  else if (styleOf(el, cache).display === "none") ok = false;
  else {
    const parent = composedParent(el);
    if (parent) ok = isDisplayRendered(parent, cache);
  }
  cache?.rendered.set(el, ok);
  return ok;
}
function isStyleRendered(el: Element, cache?: StyleCache): boolean {
  if (!isDisplayRendered(el, cache)) return false;
  // CSS `visibility` is inherited and overridable by descendants (`visibility: visible` inside a
  // `visibility: hidden` wrapper): only the element's own computed visibility decides.
  const visibility = styleOf(el, cache).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

/** Frameworks attach click handlers at the root, so a pointer cursor is often the only DOM
 * signal. Count only the outermost pointer region outside an existing control. */
export function isPointerTarget(el: Element, cache?: StyleCache, style?: CSSStyleDeclaration): boolean {
  const doc = el.ownerDocument;
  if (!(el instanceof HTMLElement || el instanceof SVGSVGElement) || el === doc.body || el === doc.documentElement) return false;
  // Reuse a style from subtree pruning without retaining the computed style
  // of every text leaf for the duration of a large snapshot.
  if ((style ?? cache?.style.get(el) ?? getComputedStyle(el)).cursor !== "pointer") return false;
  const parent = composedParent(el);
  if (parent && styleOf(parent, cache).cursor === "pointer") return false;
  // A card that holds its own button or link is acted on through that control.
  // Hidden or disabled controls cannot stand in for the card, so it stays listed then.
  for (const control of el.querySelectorAll(INTERACTIVE)) {
    if (!isDisabled(control) && isRendered(control, { checkLayout: false, cache })) return false;
  }
  return !composedClosest(parent, INTERACTIVE);
}

export function isRendered(el: Element, opts: { checkLayout: boolean; cache?: StyleCache }): boolean {
  if (!isStyleRendered(el, opts.cache)) return false;
  if (!opts.checkLayout) return true;
  // checkVisibility (Chrome 105+) also knows a collapsed <details> and content-visibility:hidden.
  return el.getClientRects().length > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkVisibilityCSS: true }));
}

/** The numbers a native slider accepts, as the page wrote them (HTML defaults: 0 to 100, step 1). */
export function rangeBounds(el: HTMLInputElement): { min: string; max: string; step?: string } {
  return { min: el.min || "0", max: el.max || "100", ...(el.step && el.step !== "1" ? { step: el.step } : {}) };
}

export function roleOf(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "a") return "link";
  if (tag === "button" || tag === "summary") return "button";
  if (tag === "select") return "combobox";
  if (tag === "textarea") return "textbox";
  if (tag === "input") {
    const t = (el as HTMLInputElement).type;
    if (t === "checkbox" || t === "radio") return t;
    if (t === "submit" || t === "button" || t === "reset" || t === "image") return "button";
    if (t === "range") return "slider";
    return "textbox";
  }
  return (el as HTMLElement).isContentEditable ? "textbox" : tag;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** Icon controls often carry their only name on a nested image, SVG title or labelled icon. */
function nestedLabel(el: Element): string {
  for (const root of el.shadowRoot ? [el, el.shadowRoot] : [el]) {
    for (const node of root.querySelectorAll("img[alt], svg title, [aria-label]")) {
      const value = node instanceof HTMLImageElement ? node.alt
        : node.tagName.toLowerCase() === "title" ? node.textContent : node.getAttribute("aria-label");
      const text = clean(value);
      if (text) return text;
    }
  }
  return "";
}

export type NameCache = WeakMap<Node,Map<Element,string>>;
export function accessibleName(el: Element, excludeEditableValue = false, maxLength = 80, labels?: NameCache): string {
  return clipText(nameOf(el, excludeEditableValue, new Set(), labels), maxLength);
}
function nameOf(el: Element, excludeEditableValue: boolean, visiting: Set<Element>, cache?: NameCache): string {
  const by = el.getAttribute('aria-labelledby');
  if (by && !visiting.has(el)) {
    const path = new Set(visiting); path.add(el);
    // IDs in a shadow tree are local to that tree. Do not bind a same-named document element.
    const root = el.getRootNode() as Document | ShadowRoot;
    const text = clean(by.split(/\s+/).map(id => {
      const target = root.getElementById?.(id);
      return target ? nameOf(target, excludeEditableValue, path, cache) : '';
    }).join(' '));
    if (text) return text;
  }
  const aria = clean(el.getAttribute("aria-label"));
  if (aria) return aria;
  if ("labels" in el) {
    if(cache) {
      // Chrome's native labels getter can scan the tree for each control. Build
      // associations once for this synchronous snapshot, separately in each root.
      const root=el.getRootNode() as Document|ShadowRoot;
      let names=cache.get(root);
      if(!names){
        names=new Map();cache.set(root,names);
        for(const label of root.querySelectorAll('label')){
          const control=label.control;
          if(control)names.set(control,clean((names.get(control)??'')+' '+label.textContent));
        }
      }
      const name=names.get(el);if(name)return name;
    }else{
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length) {
        const t = clean([...labels].map((l) => l.textContent).join(" "));
        if (t) return t;
      }
    }
  }
  const ph = clean(el.getAttribute("placeholder"));
  if (ph) return ph;
  const editable = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable;
  const text = excludeEditableValue && editable ? '' : clean((el as HTMLElement).innerText ?? el.textContent);
  if (text) return text;
  // A web component's button shows its label through a slot; that text is the host's, so innerText does not hold it.
  if (!editable && (el.shadowRoot?.querySelector('slot') || el.querySelector('slot'))) { const slotted = clean(shownText(el)); if (slotted) return slotted; }
  const nested = nestedLabel(el);
  if (nested) return nested;
  const title = clean(el.getAttribute("title"));
  if (title) return title;
  // An input's value is what the user typed, not its name (and may be a password). Only
  // submit/button/reset inputs use their value as the visible label; image inputs use alt.
  if (el instanceof HTMLInputElement && el.type === "image") return clean(el.alt);
  if (el instanceof HTMLInputElement && ["submit", "button", "reset"].includes(el.type)) return clean(el.value);
  return "";
}

/** Child nodes as the page shows them: a host's open root stands in for its light children and a slot shows what is assigned to it. */
export function shownNodes(node: Element): Node[] {
  if (node instanceof HTMLSlotElement) { const assigned = node.assignedNodes({ flatten: true }); if (assigned.length) return assigned; }
  return [...(node.shadowRoot ?? node).childNodes];
}
/** The start of an element's shown text, one space between elements. */
export function shownText(root: Element): string {
  let text = "";
  const visit = (node: Node) => {
    if (text.length > 400) return;
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
    else if (node instanceof Element && !node.matches("script, style, noscript, template")) { for (const child of shownNodes(node)) visit(child); text += " "; }
  };
  visit(root);
  return text.replace(/\s+/g, " ").trim();
}

export function walkDeep(root: Document | ShadowRoot, visit: (el: Element, inShadow: boolean) => void, inShadow = false, skipSubtree?: (el: Element) => boolean) {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    const el = node as Element;
    if (skipSubtree?.(el)) {
      // Skip the descendants without a JS filter callback on every nextNode.
      node = walker.nextSibling();
      while (!node && walker.parentNode() && walker.currentNode !== root) node = walker.nextSibling();
      continue;
    }
    visit(el, inShadow);
    if (el.shadowRoot) walkDeep(el.shadowRoot, visit, true, skipSubtree);
    node = walker.nextNode();
  }
}
