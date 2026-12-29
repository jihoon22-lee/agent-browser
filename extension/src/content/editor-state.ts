const edited = new WeakSet<Element>();

/** Remember editing, including a draft typed and later cleared. Never retain text.
 * Use the composed path so editors in open shadow trees have the same protection. */
export function observeEditorChanges(doc: Document) {
  const remember = (event: Event) => {
    for (const node of event.composedPath()) {
      if (node instanceof HTMLElement && node.hasAttribute("contenteditable") && node.isContentEditable) edited.add(node);
    }
  };
  for (const type of ["beforeinput", "input", "compositionstart"]) doc.addEventListener(type, remember, true);
}

/** Only plain, empty browser editor scaffolding is known to be disposable.
 * An embed, custom element or shadow editor can hold data without text. */
export function editorMayHaveDraft(el: HTMLElement) {
  if (!el.isContentEditable) return false;
  if (edited.has(el) || el.shadowRoot || el.textContent?.trim() || el.localName.includes("-")) return true;
  for (const child of el.querySelectorAll("*")) {
    if (child.shadowRoot || !child.matches("p,br,div,span") || child.getAttribute("contenteditable") === "false") return true;
  }
  return false;
}
