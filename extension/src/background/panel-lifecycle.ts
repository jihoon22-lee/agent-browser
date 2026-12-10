type PanelInfo = { path: string; windowId: number; tabId?: number };
type PanelEvent = { addListener(listener: (info: PanelInfo) => void): void };
/** `chrome.sidePanel.onOpened` arrived in Chrome 141 and `onClosed` in 142; the extension still runs on Chrome 116. */
export type PanelEvents = { onOpened?: PanelEvent; onClosed?: PanelEvent };

const isEvent = (value: unknown): value is PanelEvent => typeof (value as PanelEvent | null | undefined)?.addListener === "function";

/**
 * Runs the browser-lease cleanup as soon as the side panel closes, and when it opens, instead of at the next poll.
 * The cleanup is the periodic one: it lets go of reservations whose run has ended and never stops running work or
 * starts or stops an OpenCode server. Each event is used only where Chrome has it. The periodic cleanup stays on
 * in every Chrome, because a run that ends after the panel closed fires no panel event.
 * Call it once at the worker's top level, so Chrome can wake the worker for the events.
 */
export function watchPanelLifecycle(cleanup: () => void, panel: PanelEvents | undefined = (globalThis as { chrome?: { sidePanel?: PanelEvents } }).chrome?.sidePanel) {
  const run = () => { try { cleanup(); } catch { /* The next event or poll runs it again. */ } };
  const opened = isEvent(panel?.onOpened), closed = isEvent(panel?.onClosed);
  if (opened) panel!.onOpened!.addListener(run);
  if (closed) panel!.onClosed!.addListener(run);
  return { opened, closed };
}
