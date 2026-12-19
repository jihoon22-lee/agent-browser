/** A child frame's place among this window's frames (window[i]). Its own document reads the same place as
 * parent[i], across origins too, so the background can tell which child frame a point is in. A frame
 * inside a shadow root has no place there: it is picked as the frame element. */
export function childPlace(frame: Element): number {
  const win = (frame as HTMLIFrameElement).contentWindow;
  if (!win) return -1;
  try { for (let i = 0; i < window.length; i++) if (window[i] === win) return i; } catch { /* Gone meanwhile. */ }
  return -1;
}
/** This window's place among its parent's frames, or -1 for a top window. */
export function ownPlace(): number {
  try {
    if (window.parent === window) return -1;
    for (let i = 0; i < window.parent.length; i++) if (window.parent[i] === window) return i;
  } catch { /* Detached. */ }
  return -1;
}
