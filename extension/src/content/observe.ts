/** MutationObserver does not cross shadow boundaries. Watch each open root too. */
export function observePage(onChange: () => void) {
  const roots = new WeakSet<ShadowRoot>();
  const options = { subtree: true, childList: true, attributes: true, characterData: true };
  let closed = false;
  function scan(root: Document | ShadowRoot | Element): boolean {
    let added = false;
    const visit = (host: Element) => {
      const shadow = host.shadowRoot;
      if (!shadow) return;
      if (!roots.has(shadow)) { roots.add(shadow); observer.observe(shadow, options); added = true; }
      added = scan(shadow) || added;
    };
    if (root instanceof Element) visit(root);
    for (const host of root.querySelectorAll('*')) visit(host);
    return added;
  }
  const observer = new MutationObserver(records => {
    if (closed) return;
    for (const record of records) for (const node of record.addedNodes)
      if (node instanceof Element) scan(node);
    onChange();
  });
  function refresh(): boolean {
    if (closed) return false;
    // Polling still discovers attachShadow on an existing host (no DOM mutation).
    return scan(document);
  }
  observer.observe(document, options);
  refresh();
  return { refresh, disconnect: () => { closed = true; observer.disconnect(); } };
}

/** How long the page must go without a DOM change to count as having stopped changing. */
export const QUIET_WINDOW_MS = 400;
/** Resolves once the page has gone `windowMs` without a DOM change (`quiet: true`), or after `maxMs`
 * if it never does: a list still being rendered, or a panel still opening, is read when it is done
 * rather than halfway. A page that changes forever (a ticker, a carousel) costs `maxMs` and is read
 * as it is. A stopped command ends the wait at once. */
export function pageQuiet(maxMs: number, signal?: AbortSignal, windowMs = QUIET_WINDOW_MS): Promise<{ quiet: boolean }> {
  return new Promise(resolve => {
    if (!(maxMs > 0) || signal?.aborted) { resolve({ quiet: false }); return; }
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (quiet: boolean) => { observer.disconnect(); clearTimeout(idle); clearTimeout(cap); signal?.removeEventListener('abort', stop); resolve({ quiet }); };
    const stop = () => finish(false);
    const rearm = () => { clearTimeout(idle); idle = setTimeout(() => finish(true), windowMs); };
    const observer = observePage(rearm), cap = setTimeout(stop, maxMs);
    signal?.addEventListener('abort', stop, { once: true });
    rearm();
  });
}
