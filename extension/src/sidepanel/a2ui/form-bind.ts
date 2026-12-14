import { FORBIDDEN_PATH_SEGMENTS, FORM_INPUT_COMPONENTS } from "./constants";
import { isDynamicExpr, isRecord } from "./sanitize";

function extractBindingPath(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const raw = typeof value["@path"] === "string" ? value["@path"] : typeof value.path === "string" ? value.path : "";
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function setDataModelPath(root: Record<string, unknown>, path: string, initialValue: unknown): void {
  const segments = path.replace(/^\/+/, "").split("/").filter(Boolean);
  if (segments.length === 0 || segments.some(seg => FORBIDDEN_PATH_SEGMENTS.has(seg))) return;
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const existing = cursor[seg];
    if (isRecord(existing)) {
      const cloned = { ...existing };
      cursor[seg] = cloned;
      cursor = cloned;
    } else if (existing === undefined) {
      const next: Record<string, unknown> = {};
      cursor[seg] = next;
      cursor = next;
    } else {
      return;
    }
  }
  const leaf = segments.at(-1)!;
  if (cursor[leaf] === undefined) {
    cursor[leaf] = initialValue;
  }
}

/**
 * Automatically wires static-literal form inputs (`TextField`, `CheckBox`, `ChoicePicker`,
 * `Slider`, `DateTimeInput`) to `dataModel` via `{"@path": ...}` so user edits always stay
 * interactive and flow into action payloads even when an LLM forgot `@path` bindings.
 */
export function autoBindFormInputs(
  components: unknown[],
  initialDataModel: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const records = components.filter(isRecord);
  const unboundInputs: Record<string, unknown>[] = [];
  const boundPaths = new Set<string>();

  for (const comp of records) {
    if (typeof comp.component !== "string" || !FORM_INPUT_COMPONENTS.has(comp.component)) continue;
    const existingPath = extractBindingPath(comp.value);
    if (existingPath) {
      boundPaths.add(existingPath);
    } else if (!isDynamicExpr(comp.value)) {
      unboundInputs.push(comp);
    }
  }
  if (unboundInputs.length === 0) return initialDataModel;

  // Collect orphan @path references declared in Button/DataTable action contexts.
  const actionPathMeta = new Map<string, Set<string>>();
  const actionPathOrder: string[] = [];
  const collectActionCtx = (action: unknown) => {
    if (!isRecord(action) || !isRecord(action.event) || !isRecord(action.event.context)) return;
    for (const [ctxKey, ctxVal] of Object.entries(action.event.context)) {
      const p = extractBindingPath(ctxVal);
      if (!p || boundPaths.has(p)) continue;
      if (!actionPathMeta.has(p)) {
        actionPathMeta.set(p, new Set());
        actionPathOrder.push(p);
      }
      actionPathMeta.get(p)!.add(ctxKey.toLowerCase());
    }
  };
  for (const comp of records) {
    if (comp.component === "Button") collectActionCtx(comp.action);
    if (comp.component === "DataTable") collectActionCtx(comp.onSelectAction);
  }

  const usedPaths = new Set<string>(boundPaths);
  const assigned = new Map<Record<string, unknown>, string>();

  // Pass 1: Match unbound input IDs, then labels, against orphan action path leaf segments or context keys.
  const nameKey = (raw: unknown) => (typeof raw === "string" ? raw.trim().toLowerCase().replace(/[\s_-]+/g, "") : "");
  const pathNames = new Map<string, Set<string>>();
  for (const p of actionPathOrder) {
    const names = new Set([...(actionPathMeta.get(p) ?? [])].map(nameKey));
    names.add(nameKey(p.split("/").filter(Boolean).at(-1)));
    names.delete("");
    pathNames.set(p, names);
  }
  for (const key of ["id", "label"] as const) {
    for (const comp of unboundInputs) {
      const name = nameKey(comp[key]);
      if (!name || assigned.has(comp)) continue;
      const matched = actionPathOrder.find(p => !usedPaths.has(p) && pathNames.get(p)!.has(name));
      if (matched) {
        assigned.set(comp, matched);
        usedPaths.add(matched);
      }
    }
  }

  // Pass 2: Pair the rest by position only when that is unambiguous: the same number of inputs and orphan paths
  // remain, and either nothing was matched by name or exactly one of each is left. Otherwise bind `/_form/<id>`.
  const remainingInputs = unboundInputs.filter(comp => !assigned.has(comp));
  const remainingOrphans = actionPathOrder.filter(p => !usedPaths.has(p));
  const positional = remainingInputs.length === remainingOrphans.length &&
    (assigned.size === 0 || remainingInputs.length === 1);
  const fallbackBindings: Array<{ key: string; path: string }> = [];
  for (const comp of unboundInputs) {
    if (assigned.has(comp)) continue;
    const nextOrphan = positional ? remainingOrphans.find(p => !usedPaths.has(p)) : undefined;
    if (nextOrphan) {
      assigned.set(comp, nextOrphan);
      usedPaths.add(nextOrphan);
    } else {
      const safeKey = typeof comp.id === "string" && comp.id ? comp.id : `field_${assigned.size + 1}`;
      const fallbackPath = `/_form/${safeKey}`;
      assigned.set(comp, fallbackPath);
      usedPaths.add(fallbackPath);
      fallbackBindings.push({ key: safeKey, path: fallbackPath });
    }
  }

  const dataModel: Record<string, unknown> = initialDataModel ? { ...initialDataModel } : {};
  for (const comp of unboundInputs) {
    const boundPath = assigned.get(comp);
    if (!boundPath) continue;
    setDataModelPath(dataModel, boundPath, comp.value);
    comp.value = { "@path": boundPath };
  }

  // If a Button has an empty/omitted context, or references action paths that could not be matched to an input,
  // attach the unreferenced fallback form fields so the user's input still reaches the action.
  if (fallbackBindings.length > 0) {
    const unmatchedOrphans = new Set(remainingOrphans.filter(p => !usedPaths.has(p)));
    for (const comp of records) {
      if (comp.component !== "Button" || !isRecord(comp.action) || !isRecord(comp.action.event)) continue;
      const ev = comp.action.event;
      const existingCtx = isRecord(ev.context) ? ev.context : undefined;
      if (!existingCtx || Object.keys(existingCtx).length === 0) {
        const nextCtx: Record<string, unknown> = {};
        for (const item of fallbackBindings) {
          nextCtx[item.key] = { "@path": item.path };
        }
        ev.context = nextCtx;
      } else if (Object.values(existingCtx).some(v => unmatchedOrphans.has(extractBindingPath(v) ?? ""))) {
        for (const item of fallbackBindings) {
          if (!(item.key in existingCtx)) existingCtx[item.key] = { "@path": item.path };
        }
      }
    }
  }

  return dataModel;
}
