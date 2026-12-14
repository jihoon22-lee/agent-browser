import { trustedShortcut } from "./trusted-input";
/** Who may ask the background to send trusted input: this extension's top-frame content script,
 * for the click, drag or key press it is executing right now, on a tab the debugger is attached to. */
export type TrustedSender = { id?: string; tab?: { id?: number }; frameId?: number; documentId?:string };
export type TrustedContext = {
  runtimeId: string;
  running(tabId: number, requestId: string, method: string): boolean;
  enabled: boolean;
  attached(tabId: number): boolean;
  frameAllowed?(sender:TrustedSender,requestId:string):boolean;
};

export function acceptTrustedRequest(msg: unknown, sender: TrustedSender, ctx: TrustedContext): boolean {
  if (!msg || typeof msg !== "object") return false;
  const m = msg as Record<string, unknown>;
  const tabId = sender.tab?.id;
  const requestId = typeof m.requestId === "string" ? m.requestId : "";
  if (m.kind !== "trusted-input" || sender.id !== ctx.runtimeId || typeof tabId !== "number" || (sender.frameId !== 0 && !ctx.frameAllowed?.(sender, requestId))) return false;
  if (!ctx.enabled || !ctx.attached(tabId) || !requestId) return false;
  if (m.action === "text") return !!ctx.frameAllowed?.(sender, requestId) && typeof m.text === "string" && m.text.length <= 100000 && ctx.running(tabId, requestId, "browser.fill");
  if (m.action === "click") return Number.isFinite(m.x) && Number.isFinite(m.y) && [undefined, "click", "double", "right", "hover"].includes(m.mode as string | undefined) && ctx.running(tabId, requestId, "browser.click");
  if (m.action === "drag") return [m.x, m.y, m.toX, m.toY].every(Number.isFinite) && ctx.running(tabId, requestId, "browser.click");
  const modifiersOk = m.modifiers === undefined || (Array.isArray(m.modifiers) && m.modifiers.every((mod: unknown) => ["Alt", "Control", "Meta", "Shift"].includes(mod as string)));
  if (m.action === "key") return typeof m.key === "string" && modifiersOk && trustedShortcut(m.key, (m.modifiers as string[] | undefined) ?? []) && ctx.running(tabId, requestId, "browser.press");
  return false;
}
