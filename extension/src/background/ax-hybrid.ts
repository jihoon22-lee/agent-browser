import type { DebuggerApi } from "./trusted-input";
import { clipText } from "../content/text";

type AxNode = {
  nodeId: string | number;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  backendDOMNodeId?: number;
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
};

export type AxSupplementElement = {
  role: string;
  name: string;
  tag: string;
  value?: string;
  disabled?: boolean;
  source: "ax";
  backendDOMNodeId: number;
};

const AX_INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "listbox",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
]);

const MAX_AX_EXTRA = 30;
const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Extracts interactive Chrome Accessibility Tree nodes (with `backendDOMNodeId`) that were not
 * already represented in a DOM snapshot, so custom widgets/ARIA/icon controls missed by pure DOM
 * heuristics still surface cleanly when trusted input (debugger) is attached.
 */
export async function collectMissingAxControls(
  debug: DebuggerApi,
  tabId: number,
  existingElements: Array<{ role?: string; name?: string }>,
): Promise<AxSupplementElement[]> {
  const { nodes = [] } = await debug.send<{ nodes?: AxNode[] }>(tabId, "Accessibility.getFullAXTree", {});
  const seen = new Set(existingElements.map(e => `${fold(String(e.role ?? ""))}\u0000${fold(String(e.name ?? ""))}`));
  const extras: AxSupplementElement[] = [];
  for (const node of nodes) {
    if (extras.length >= MAX_AX_EXTRA) break;
    if (node.ignored || typeof node.backendDOMNodeId !== "number") continue;
    const role = fold(String(node.role?.value ?? ""));
    if (!AX_INTERACTIVE_ROLES.has(role)) continue;
    const rawName = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
    if (!rawName) continue;
    const key = `${role}\u0000${fold(rawName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const props = node.properties ?? [];
    const disabled = props.some(p => p.name === "disabled" && (p.value?.value === true || p.value?.value === "true"));
    const value = node.value?.value !== undefined && node.value?.value !== "" ? clipText(String(node.value.value), 120) : undefined;
    extras.push({
      role,
      name: clipText(rawName, 80),
      tag: "ax-node",
      ...(value ? { value } : {}),
      ...(disabled ? { disabled: true } : {}),
      source: "ax",
      backendDOMNodeId: node.backendDOMNodeId,
    });
  }
  return extras;
}
