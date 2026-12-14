export const AGENT_BROWSER_CATALOG_ID = "https://agent-browser.local/catalogs/v1";

export type A2uiActionEvent = {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  context: Record<string, unknown>;
  userMessage?: string;
};

export type A2uiActionResult = "sent" | "drafted" | "blocked";

/** Formats an A2UI user interaction into a clean structured message sent back to OpenCode. */
export function formatA2uiActionMessage(action: A2uiActionEvent): string {
  const entries = Object.entries(action.context ?? {}).filter(([, v]) => v !== undefined);
  const lines = [`[A2UI 액션: ${action.name}]`];
  if (action.userMessage) lines.push(action.userMessage);
  if (entries.length) {
    lines.push("```json");
    lines.push(JSON.stringify(action.context, null, 2));
    lines.push("```");
  }
  return lines.join("\n");
}

export function isSafeRasterDataUrl(url: string): boolean {
  return /^data:image\/(png|jpeg|webp|gif);base64,/i.test(url.trim());
}
