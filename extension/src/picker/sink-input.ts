import type { SinkInput } from "../protocol/picker";

type Send = (message: SinkInput) => Promise<unknown>;

/** The sink page over the tab while the person picks: every press lands here, in the extension's own
 * document, and is reported to the background as a point. Pointer moves are coalesced to one report in
 * flight; a press is reported at once. Nothing here acts on the page. */
export function sinkInput(win: Window, pickId: string, send: Send): () => void {
  let pending = false, queued: SinkInput | undefined, pressed = false;
  const at = (event: MouseEvent) => ({ fx: event.clientX / Math.max(1, win.innerWidth), fy: event.clientY / Math.max(1, win.innerHeight) });
  const report = (message: Omit<SinkInput, "kind" | "pickId">) => ({ kind: "picker-input", pickId, ...message }) as SinkInput;
  const flush = () => {
    if (pending || !queued) return;
    const message = queued;
    queued = undefined;
    pending = true;
    void send(message).catch(() => {}).finally(() => { pending = false; flush(); });
  };
  const move = (event: PointerEvent) => { queued = report({ type: "move", ...at(event) }); flush(); };
  const down = (event: PointerEvent) => { event.preventDefault(); if (event.button === 0) pressed = true; };
  const up = (event: PointerEvent) => {
    event.preventDefault();
    if (event.button !== 0 || !pressed) return;
    pressed = false; queued = undefined;
    void send(report({ type: "press", ...at(event) })).catch(() => {});
  };
  const leave = (event: PointerEvent) => { if (event.relatedTarget === null) { queued = report({ type: "leave" }); flush(); } };
  const swallow = (event: Event) => event.preventDefault();
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    void send(report({ type: "cancel" })).catch(() => {});
  };
  const listeners: [string, EventListener][] = [["pointermove", move as EventListener], ["pointerdown", down as EventListener], ["pointerup", up as EventListener], ["pointerout", leave as EventListener], ["contextmenu", swallow], ["dragstart", swallow], ["keydown", key as EventListener]];
  for (const [type, fn] of listeners) win.addEventListener(type, fn, true);
  return () => { for (const [type, fn] of listeners) win.removeEventListener(type, fn, true); };
}
