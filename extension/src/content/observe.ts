/** MutationObserver does not cross shadow boundaries. Watch each open root too. */
export function observePage(onChange: (records: MutationRecord[]) => void) {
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
    onChange(records);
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

/** What the product itself puts on the page (the outline around a click's target, the work marker,
 * the picker): putting it there or taking it off is not the page changing. */
const ours = (node: Node) => node instanceof Element && node.id.startsWith('agent-browser-');
const byPage = (records: MutationRecord[]) => records.some(record => !ours(record.target)
  && (record.type !== 'childList' || [...record.addedNodes, ...record.removedNodes].some(node => !ours(node))));
/** How long the page must go without a DOM change to count as having stopped changing. */
export const QUIET_WINDOW_MS = 400;
/** How long after the agent's input its changes are still being timed: the read that follows an
 * input comes well within this, and the page is not watched for longer than that needs. */
const WATCH_MS = 5_000;
/** Since the agent's last input in this document: when the page last changed, if it has. No watch
 * before a first input, in a new document, or once the watch has ended. */
let watch: { last?: number; end(): void } | undefined;
/** Called when an input starts. The reads that follow it (`pageQuiet`) count the quiet time the page
 * has already had since its last change, so a page that answered the input and stopped is read
 * without a further wait. A page that has not answered yet may still be about to (a request is out):
 * it is given a whole window, as a page nobody acted on is. */
export function watchChanges() {
  watch?.end();
  const own: NonNullable<typeof watch> = { end: () => { observer.disconnect(); clearTimeout(timer); if (watch === own) watch = undefined; } };
  const observer = observePage(records => { if (byPage(records)) own.last = Date.now(); });
  const timer = setTimeout(own.end, WATCH_MS);
  watch = own;
}
export function endWatch() { watch?.end(); }
/** Resolves once the page has gone `windowMs` without a DOM change (`quiet: true`), or after `maxMs`
 * if it never does: a list still being rendered, or a panel still opening, is read when it is done
 * rather than halfway. When the read follows an input in this document (`sinceInput`), the window is
 * counted from the last change seen since that input (`watchChanges`); from now when there was none,
 * or when the input ran elsewhere (another frame, a navigation). A page that changes forever (a
 * ticker, a carousel) costs `maxMs` and is read as it is. A stopped command ends the wait at once. */
export function pageQuiet(maxMs: number, signal?: AbortSignal, windowMs = QUIET_WINDOW_MS, sinceInput = true): Promise<{ quiet: boolean }> {
  return new Promise(resolve => {
    if (!(maxMs > 0) || signal?.aborted) { resolve({ quiet: false }); return; }
    const left = !sinceInput || watch?.last === undefined ? windowMs : windowMs - (Date.now() - watch.last);
    if (left <= 0) { resolve({ quiet: true }); return; }
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (quiet: boolean) => { observer.disconnect(); clearTimeout(idle); clearTimeout(cap); signal?.removeEventListener('abort', stop); resolve({ quiet }); };
    const stop = () => finish(false);
    const rearm = (ms = windowMs) => { clearTimeout(idle); idle = setTimeout(() => finish(true), ms); };
    const observer = observePage(records => { if (byPage(records)) rearm(); }), cap = setTimeout(stop, maxMs);
    signal?.addEventListener('abort', stop, { once: true });
    rearm(left);
  });
}
/** Resolves true at the page's next DOM change, false when none came within `maxMs` or the command stopped. */
export function nextChange(maxMs: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (!(maxMs > 0) || signal?.aborted) { resolve(false); return; }
    const finish = (changed: boolean) => { observer.disconnect(); clearTimeout(cap); signal?.removeEventListener('abort', stop); resolve(changed); };
    const stop = () => finish(false);
    const observer = observePage(records => { if (byPage(records)) finish(true); }), cap = setTimeout(stop, maxMs);
    signal?.addEventListener('abort', stop, { once: true });
  });
}
