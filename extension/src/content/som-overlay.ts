import { accessibleName, createStyleCache, isInteractive, isPointerTarget, isRendered, roleOf, walkDeep } from "./dom";
import { clipText } from "./text";

export type SomMark = {
  mark: number;
  x: number;
  y: number;
  width: number;
  height: number;
  role: string;
  name: string;
};

const OVERLAY_ID = "agent-browser-som-overlay";
const MAX_MARKS = 80;

/**
 * Temporarily renders high-contrast numbered markers (`[1]`, `[2]`, ...) in a closed Shadow DOM
 * overlay over visible clickable/canvas controls inside the current viewport for vision-guided
 * `browser_pointer` clicks. Always call `remove()` immediately after screenshot capture.
 */
export function createSomOverlay(doc: Document): { marks: SomMark[]; remove: () => void } {
  doc.getElementById(OVERLAY_ID)?.remove();
  const vw = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 800;
  const cache = createStyleCache();
  const checkLayout = doc.documentElement.getClientRects().length > 0;
  const marks: SomMark[] = [];
  const placed: Array<{ x: number; y: number }> = [];

  walkDeep(doc, (el) => {
    if (marks.length >= MAX_MARKS) return;
    if (el.id === OVERLAY_ID) return;
    const isCanvas = el.tagName === "CANVAS";
    const interactive = isInteractive(el);
    const pointer = !interactive && !isCanvas && isPointerTarget(el, cache);
    if (!interactive && !pointer && !isCanvas) return;
    if (!isRendered(el, { checkLayout, cache })) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) return;
    const cx = Math.round((Math.max(0, rect.left) + Math.min(vw, rect.right)) / 2);
    const cy = Math.round((Math.max(0, rect.top) + Math.min(vh, rect.bottom)) / 2);
    // Avoid stacking duplicate markers onto virtually identical points.
    if (placed.some(p => Math.abs(p.x - cx) < 10 && Math.abs(p.y - cy) < 10)) return;
    placed.push({ x: cx, y: cy });
    const role = isCanvas ? "canvas" : pointer ? "clickable" : roleOf(el);
    const name = clipText(accessibleName(el, false, 60), 60);
    marks.push({
      mark: marks.length + 1,
      x: cx,
      y: cy,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      role,
      name,
    });
  });

  const host = doc.createElement("div");
  host.id = OVERLAY_ID;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
  const root = typeof host.attachShadow === "function" ? host.attachShadow({ mode: "closed" }) : host;
  const style = doc.createElement("style");
  style.textContent =
    ".m{position:fixed;transform:translate(-50%,-50%);padding:1px 4px;border-radius:3px;"
    + "background:#11111b;color:#f9e2af;border:1.5px solid #f38ba8;font:700 11px/1.15 ui-monospace,monospace;"
    + "box-shadow:0 1px 3px rgba(0,0,0,.55);white-space:nowrap;}";
  root.appendChild(style);
  for (const m of marks) {
    const badge = doc.createElement("span");
    badge.className = "m";
    badge.textContent = String(m.mark);
    badge.style.left = `${m.x}px`;
    badge.style.top = `${m.y}px`;
    root.appendChild(badge);
  }
  (doc.documentElement ?? doc.body)?.appendChild(host);
  return {
    marks,
    remove: () => { host.remove(); },
  };
}
