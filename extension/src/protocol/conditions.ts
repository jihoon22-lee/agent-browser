import { ProtocolError } from "./errors";

const PAGE_KEYS = ["text","textGone","urlIncludes","element","elementGone","newText"] as const;
export const FIELD_KEYS = ["value","option","checked"] as const;
export const CONDITION_KEYS = [...PAGE_KEYS, ...FIELD_KEYS] as const;
export type PageConditions = Partial<Record<typeof PAGE_KEYS[number] | "value" | "option", string>> & {
  checked?: boolean; match:"all"|"any"; timeoutMs:number;
};

/** A wait naming no condition is a pause: one second unless given, ten at most. */
export function pauseMs(p: Record<string, unknown>): number | undefined {
  if (p.settle === true || [...CONDITION_KEYS, "refGone", "ref"].some(key => p[key] != null)) return undefined;
  const asked = Number(p.timeoutMs ?? 1000);
  return Math.min(Number.isFinite(asked) ? Math.max(0, asked) : 1000, 10_000);
}

/** An action follows navigation. A separate field read is bound to its original ref. */
export function pageConditions(value: unknown, standalone = false): PageConditions {
  const fail = () => new ProtocolError("INVALID_PARAMS", "Invalid page condition. Use a nonempty name or text, match all/any and timeoutMs 100..30000. Field checks need ref.");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  const obj = value as Record<string,unknown>;
  const allowed: readonly string[] = standalone ? [...CONDITION_KEYS,"ref","match","timeoutMs"] : [...PAGE_KEYS,"match","timeoutMs"];
  if (Object.keys(obj).some(k => !allowed.includes(k))) throw fail();
  const result: PageConditions = {match:standalone ? "any" : "all", timeoutMs:5000};
  for (const key of CONDITION_KEYS) {
    const raw = obj[key];
    if (raw == null) continue;
    if (key === "checked") {
      if (typeof raw !== "boolean") throw fail();
      result.checked = raw;
    } else {
      if (typeof raw !== "string" || (!["value","option"].includes(key) && !raw.trim()) || raw.length > 2000) throw fail();
      result[key] = raw;
    }
  }
  if (!CONDITION_KEYS.some(k => result[k] !== undefined)) throw fail();
  if (standalone) {
    const fields = FIELD_KEYS.filter(k => result[k] !== undefined);
    if (result.newText !== undefined || fields.length > 1 || (fields.length === 1) !== (typeof obj.ref === "string" && !!obj.ref)) throw fail();
  }
  if (obj.match != null) {
    if (obj.match !== "all" && obj.match !== "any") throw fail();
    result.match = obj.match;
  }
  if (obj.timeoutMs != null) {
    if (!Number.isInteger(obj.timeoutMs) || Number(obj.timeoutMs)<100 || Number(obj.timeoutMs)>30000) throw fail();
    result.timeoutMs = Number(obj.timeoutMs);
  }
  return result;
}
