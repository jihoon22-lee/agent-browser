import type { ProcessableMessage } from "./surface-runtime";
import {
  A2UI_MAX_NESTING_DEPTH,
  AGENT_BROWSER_CATALOG_ID,
  ARRAY_REJECTED_ERROR,
  CUSTOM_COMPONENT_NAMES,
  DEPTH_REJECTED_ERROR,
  DEPTH_TRUNCATED_WARNING,
  MAX_ARRAY_ITEMS,
  MAX_PAYLOAD_BYTES,
  STANDARD_V1_CATALOG_ID,
  V09_BASIC_CATALOG_ID,
  V09_LEGACY_CATALOG_ID,
} from "./constants";
import { autoBindFormInputs } from "./form-bind";
import { extractJsonStream, extractPartialJsonStream, stripTrailingCommasAndComments } from "./json-stream";
import {
  createIdRegistry,
  isInlineComponent,
  isRecord,
  normalizeComponentType,
  sanitizeComponents,
  type IdRegistry,
} from "./sanitize";

export { A2UI_MAX_NESTING_DEPTH, AGENT_BROWSER_CATALOG_ID };

export type ParsedA2uiPayload =
  | { ok: true; messages: ProcessableMessage[]; warnings: string[] }
  | { ok: false; error: string };


function normalizeVersion(raw: unknown): string {
  if (typeof raw === "number") return raw >= 1 ? "1.0" : `v${raw}`;
  if (typeof raw !== "string" || !raw.trim()) return "1.0";
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "1" || cleaned === "1.0" || cleaned === "v1" || cleaned === "v1.0" || cleaned === "1.0.0") {
    return "1.0";
  }
  if (cleaned === "0.9" || cleaned === "v0.9" || cleaned === "0.9.1" || cleaned === "v0.9.1") {
    return "v0.9";
  }
  return "1.0";
}


function normalizeMessage(
  raw: unknown,
  index: number,
  warnings: string[],
  idReg: IdRegistry,
  defaultSurfaceId?: string,
): ProcessableMessage | null {
  if (!isRecord(raw)) return null;

  // Support A2UI v0.8 envelopes (beginRendering / surfaceUpdate / dataModelUpdate)
  let msg: Record<string, unknown>;
  if (isRecord(raw.beginRendering)) {
    const br = raw.beginRendering;
    msg = {
      version: "1.0",
      createSurface: {
        surfaceId: typeof br.surfaceId === "string" && br.surfaceId.trim() ? br.surfaceId.trim() : defaultSurfaceId ?? `surface_${index}`,
        catalogId: typeof br.catalogId === "string" ? br.catalogId : AGENT_BROWSER_CATALOG_ID,
        ...(typeof br.root === "string" ? { root: br.root } : {}),
      },
    };
  } else if (isRecord(raw.surfaceUpdate)) {
    const su = raw.surfaceUpdate;
    msg = {
      version: "1.0",
      updateComponents: {
        surfaceId: typeof su.surfaceId === "string" && su.surfaceId.trim() ? su.surfaceId.trim() : defaultSurfaceId ?? "surface_0",
        components: Array.isArray(su.components) ? su.components : [],
      },
    };
  } else if (isRecord(raw.dataModelUpdate)) {
    const dmu = raw.dataModelUpdate;
    msg = {
      version: "1.0",
      updateDataModel: {
        surfaceId: typeof dmu.surfaceId === "string" && dmu.surfaceId.trim() ? dmu.surfaceId.trim() : defaultSurfaceId ?? "surface_0",
        ...(typeof dmu.path === "string" ? { path: dmu.path } : {}),
        value: "contents" in dmu ? dmu.contents : "value" in dmu ? dmu.value : dmu.data,
      },
    };
  } else {
    // Support shorthand payloads that omit the `createSurface` envelope (`{ components: [...], dataModel?: {...} }`).
    const hasEnvelope =
      "createSurface" in raw ||
      "updateComponents" in raw ||
      "updateDataModel" in raw ||
      "deleteSurface" in raw;
    if (!hasEnvelope) {
      if (Array.isArray(raw.components)) {
        msg = {
          version: "1.0",
          createSurface: {
            surfaceId: typeof raw.surfaceId === "string" && raw.surfaceId.trim() ? raw.surfaceId.trim() : `surface_${index}`,
            catalogId: AGENT_BROWSER_CATALOG_ID,
            components: raw.components,
            ...(isRecord(raw.dataModel) ? { dataModel: raw.dataModel } : {}),
            ...(typeof raw.root === "string" ? { root: raw.root } : {}),
          },
        };
      } else if (isInlineComponent(raw)) {
        msg = {
          version: "1.0",
          createSurface: {
            surfaceId: `surface_${index}`,
            catalogId: AGENT_BROWSER_CATALOG_ID,
            components: [raw],
          },
        };
      } else {
        return null;
      }
    } else {
      msg = { ...raw };
    }
  }

  let version = normalizeVersion(msg.version);

  if (isRecord(msg.createSurface)) {
    const rawCs = msg.createSurface;
    const preferredRoot = typeof rawCs.root === "string" && rawCs.root.trim() ? rawCs.root.trim() : undefined;
    const rawCatalogId = typeof rawCs.catalogId === "string" ? rawCs.catalogId.trim() : "";
    const usesCustom = Array.isArray(rawCs.components) && rawCs.components.some(c => {
      if (!isRecord(c) || typeof c.component !== "string") return false;
      const { type } = normalizeComponentType(c.component);
      return CUSTOM_COMPONENT_NAMES.has(type);
    });

    // v0.9 createSurface has no `components` key: a model that labels its single-message envelope v0.9 but carries the
    // components inline is using the v1.0 shape, so it takes the v1.0 path below instead of failing v0.9 validation.
    const carriesInline = (Array.isArray(rawCs.components) && rawCs.components.length > 0) || isInlineComponent(rawCs.root);
    let catalogId = AGENT_BROWSER_CATALOG_ID;
    if ((rawCatalogId === V09_BASIC_CATALOG_ID || rawCatalogId === V09_LEGACY_CATALOG_ID) && version === "v0.9" && !usesCustom && !carriesInline) {
      catalogId = V09_BASIC_CATALOG_ID;
    } else if (rawCatalogId === STANDARD_V1_CATALOG_ID) {
      catalogId = STANDARD_V1_CATALOG_ID;
      version = "1.0";
    } else {
      catalogId = AGENT_BROWSER_CATALOG_ID;
      version = "1.0";
    }

    const cs: Record<string, unknown> = {
      surfaceId: typeof rawCs.surfaceId === "string" && rawCs.surfaceId.trim() ? rawCs.surfaceId.trim() : `surface_${index}`,
      catalogId,
    };
    if (preferredRoot) cs._preferredRoot = preferredRoot;
    if (typeof rawCs.sendDataModel === "boolean") cs.sendDataModel = rawCs.sendDataModel;
    if (isRecord(rawCs.dataModel)) cs.dataModel = rawCs.dataModel;
    if (isRecord(rawCs.metadata)) cs.metadata = rawCs.metadata;
    const rawCompList = Array.isArray(rawCs.components)
      ? rawCs.components
      : isInlineComponent(rawCs.root)
        ? [rawCs.root]
        : undefined;
    if (rawCompList && rawCompList.length > 0) {
      const sanitized = sanitizeComponents(rawCompList, warnings, true, idReg, preferredRoot);
      if (sanitized.length > 0) {
        cs.components = sanitized;
        const boundDataModel = autoBindFormInputs(sanitized, isRecord(cs.dataModel) ? cs.dataModel : undefined);
        if (boundDataModel) cs.dataModel = boundDataModel;
      }
    }
    return { version, createSurface: cs } as unknown as ProcessableMessage;
  }

  if (isRecord(msg.updateComponents)) {
    const rawUc = msg.updateComponents;
    // Defer sanitizeComponents until parseA2uiBlock resolves the target surface so each batch
    // is sanitized once (preserving ID registry entries and _preferredRoot assignment).
    const rawComps = Array.isArray(rawUc.components) ? rawUc.components : [];
    const uc: Record<string, unknown> = {
      surfaceId: typeof rawUc.surfaceId === "string" && rawUc.surfaceId.trim() ? rawUc.surfaceId.trim() : defaultSurfaceId ?? "surface_0",
      components: rawComps,
    };
    return { version, updateComponents: uc } as unknown as ProcessableMessage;
  }

  if (isRecord(msg.updateDataModel)) {
    const rawUd = msg.updateDataModel;
    const value = "value" in rawUd ? rawUd.value : rawUd.data;
    // `value` is required in A2UI v1.0; applying an update without one would clear the bound data.
    if (value === undefined) {
      warnings.push("값이 없는 데이터 모델 갱신(updateDataModel)을 무시했습니다.");
      return null;
    }
    const ud: Record<string, unknown> = {
      surfaceId: typeof rawUd.surfaceId === "string" && rawUd.surfaceId.trim() ? rawUd.surfaceId.trim() : defaultSurfaceId ?? "surface_0",
      value,
    };
    if (typeof rawUd.path === "string" && rawUd.path.trim()) {
      ud.path = rawUd.path.startsWith("/") ? rawUd.path : `/${rawUd.path}`;
    }
    return { version, updateDataModel: ud } as unknown as ProcessableMessage;
  }

  if (isRecord(msg.deleteSurface)) {
    const rawDs = msg.deleteSurface;
    return {
      version,
      deleteSurface: {
        surfaceId: typeof rawDs.surfaceId === "string" && rawDs.surfaceId.trim() ? rawDs.surfaceId.trim() : defaultSurfaceId ?? "surface_0",
      },
    } as unknown as ProcessableMessage;
  }

  return null;
}

/**
 * The inverse of `toV1Bindings` for a v0.9 surface: the form auto-binding writes v1.0 `{ "@path": p }` / `{ "@call": f }`,
 * which a v0.9 surface reads as `{ path: p }` / `{ call: f }`. Run only after `dataLimitError`.
 */
function toV09Bindings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toV09Bindings);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key === "@path" ? "path" : key === "@call" ? "call" : key] = toV09Bindings(item);
  }
  return out;
}

/** Child component IDs a component references: the same slots the root detection in `sanitizeComponents` reads. */
function childRefs(comp: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const key of ["child", "content", "trigger"] as const) {
    const ref = comp[key];
    if (typeof ref === "string") ids.push(ref);
  }
  if (Array.isArray(comp.children)) {
    for (const child of comp.children) if (typeof child === "string") ids.push(child);
  } else if (isRecord(comp.children) && typeof comp.children.componentId === "string") {
    ids.push(comp.children.componentId);
  }
  if (Array.isArray(comp.tabs)) {
    for (const tab of comp.tabs) if (isRecord(tab) && typeof tab.child === "string") ids.push(tab.child);
  }
  return ids;
}

/**
 * Bounds the rendered component tree of one surface to `A2UI_MAX_NESTING_DEPTH` levels below `root`.
 * A component's depth is its longest path from `root`; a reference back to an ancestor is left alone, because the
 * renderer draws a cycle once. A component that sits at the limit and still has children becomes a short Text leaf.
 * Iterative, so a pathological tree cannot overflow the stack. Returns whether anything was cut.
 */
function limitComponentDepth(components: Array<Record<string, unknown>>): boolean {
  const byId = new Map<string, Record<string, unknown>>();
  for (const comp of components) if (typeof comp.id === "string") byId.set(comp.id, comp);
  if (!byId.has("root")) return false;

  // Depth-first walk: record finish order and keep only the references that do not close a cycle.
  const onStack = 1, done = 2;
  const state = new Map<string, number>();
  const forward = new Map<string, string[]>();
  const finished: string[] = [];
  const stack: Array<{ id: string; next: number; refs: string[] }> = [];
  const enter = (id: string) => {
    state.set(id, onStack);
    forward.set(id, []);
    stack.push({ id, next: 0, refs: childRefs(byId.get(id)!).filter(ref => byId.has(ref)) });
  };
  enter("root");
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    if (top.next < top.refs.length) {
      const child = top.refs[top.next++]!;
      const seen = state.get(child);
      if (seen === onStack) continue;
      forward.get(top.id)!.push(child);
      if (seen !== done) enter(child);
    } else {
      state.set(top.id, done);
      finished.push(top.id);
      stack.pop();
    }
  }

  // Reverse finish order is a topological order of the remaining references: relax to the longest path.
  const depth = new Map<string, number>([["root", 0]]);
  for (let i = finished.length - 1; i >= 0; i--) {
    const id = finished[i]!;
    const own = depth.get(id) ?? 0;
    for (const child of forward.get(id)!) {
      if ((depth.get(child) ?? -1) < own + 1) depth.set(child, own + 1);
    }
  }

  let cut = false;
  for (const [id, level] of depth) {
    const comp = byId.get(id)!;
    if (level < A2UI_MAX_NESTING_DEPTH || childRefs(comp).length === 0) continue;
    for (const key of Object.keys(comp)) if (key !== "id") delete comp[key];
    comp.component = "Text";
    comp.text = "…";
    cut = true;
  }
  return cut;
}

/** Inspect data iteratively before handing messages to the renderer and schema validators. */
function dataLimitError(message: unknown): string | undefined {
  const stack: Array<[unknown, number]> = [[message, 0]];
  while (stack.length) {
    const [value, level] = stack.pop()!;
    if (level > A2UI_MAX_NESTING_DEPTH) return DEPTH_REJECTED_ERROR;
    if (Array.isArray(value)) {
      if (value.length > MAX_ARRAY_ITEMS) return ARRAY_REJECTED_ERROR;
      for (const item of value) stack.push([item, level + 1]);
    } else if (isRecord(value)) {
      for (const item of Object.values(value)) stack.push([item, level + 1]);
    }
  }
  return undefined;
}

const V09_CALL_KEYS = new Set(["call", "args", "returnType", "catalogId"]);
/** Keys whose value is a name -> value map (an action context, function arguments): never a binding itself. */
const VALUE_MAP_KEYS = new Set(["context", "args"]);

/**
 * Rewrites v0.9 binding forms inside v1.0 component properties: `{ "path": p }` -> `{ "@path": p }` and
 * `{ "call": f, "args": a }` -> `{ "@call": f, "args": a }`. v1.0 reads neither old form as a binding, so the renderer
 * showed them as "[object Object]". A List template `{ componentId, path }` keeps its `path`, and a context or args
 * map that happens to have a single `path` key stays a map. Run only after `dataLimitError`, which bounds this
 * recursion.
 */
function toV1Bindings(value: unknown, isValueMap = false): unknown {
  if (Array.isArray(value)) return value.map(item => toV1Bindings(item));
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  if (isValueMap) {
    const map: Record<string, unknown> = {};
    for (const key of keys) map[key] = toV1Bindings(value[key]);
    return map;
  }
  if (keys.length === 1 && typeof value.path === "string") return { "@path": value.path };
  if (typeof value.call === "string" && !("@call" in value) && keys.every(key => V09_CALL_KEYS.has(key))) {
    return {
      "@call": value.call,
      ...(value.args !== undefined ? { args: toV1Bindings(value.args, true) } : {}),
      ...(typeof value.catalogId === "string" ? { catalogId: value.catalogId } : {}),
    };
  }
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = toV1Bindings(value[key], VALUE_MAP_KEYS.has(key));
  return out;
}

/**
 * Parses an A2UI code block payload. Accepts:
 * 1. A single JSON message object (`{"version":"1.0","createSurface":{...}}`)
 * 2. A JSON array of messages (`[{...}, {...}]`)
 * 3. Concatenated pretty-printed JSON objects or JSONL (with trailing comma / comment tolerance)
 * 4. Shorthand `{ "components": [...], "dataModel": {...} }` & A2UI v0.8 envelopes
 */
export function parseA2uiBlock(raw: string): ParsedA2uiPayload {
  const text = raw.trim();
  if (!text) return { ok: false, error: "빈 A2UI 페이로드입니다." };
  if (text.length > MAX_PAYLOAD_BYTES) {
    return { ok: false, error: `A2UI 페이로드가 최대 크기(${MAX_PAYLOAD_BYTES.toLocaleString()}자)를 초과했습니다.` };
  }

  const warnings: string[] = [];
  let items: unknown[] = [];

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) items = parsed;
    else if (isRecord(parsed) && Array.isArray(parsed.messages)) items = parsed.messages;
    else items = [parsed];
  } catch {
    const streamed = extractJsonStream(text);
    if (streamed) {
      items = streamed;
    } else {
      // Fallback to JSONL: one JSON object per non-empty line.
      const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
      const parsedLines: unknown[] = [];
      for (const line of lines) {
        try {
          parsedLines.push(JSON.parse(stripTrailingCommasAndComments(line)));
        } catch (err) {
          return { ok: false, error: `A2UI JSON 파싱 오류: ${err instanceof Error ? err.message : String(err)}` };
        }
      }
      items = parsedLines;
    }
  }

  if (items.length > MAX_ARRAY_ITEMS) return { ok: false, error: ARRAY_REJECTED_ERROR };

  // A run of bare components (no message envelope) is one component list for one surface: children refer to
  // siblings by id. Group each run so it is not split into one surface per component.
  const grouped: unknown[] = [];
  let bareRun: unknown[] | undefined;
  const bareRuns = new Set<unknown>();
  for (const item of items) {
    if (isInlineComponent(item)) {
      if (!bareRun) {
        bareRun = [];
        const group = { components: bareRun };
        bareRuns.add(group);
        grouped.push(group);
      }
      bareRun.push(item);
    } else {
      bareRun = undefined;
      grouped.push(item);
    }
  }
  // Repeated ids mean the components are separate snippets, not one tree: keep one surface per component.
  items = grouped.flatMap(item => {
    const run = bareRuns.has(item) ? (item as { components: unknown[] }).components : undefined;
    if (!run || run.length < 2) return [item];
    const ids = run.map(c => (isRecord(c) && typeof c.id === "string" ? c.id : undefined)).filter((id): id is string => id !== undefined);
    return new Set(ids).size === ids.length ? [item] : run;
  });

  const idReg = createIdRegistry();
  const rawNormalized: Array<Record<string, unknown>> = [];
  let lastSurfaceId: string | undefined;

  for (let i = 0; i < items.length; i++) {
    const normalized = normalizeMessage(items[i], i, warnings, idReg, lastSurfaceId) as Record<string, unknown> | null;
    if (!normalized) continue;
    const cs = isRecord(normalized.createSurface) ? normalized.createSurface : undefined;
    if (cs && typeof cs.surfaceId === "string") lastSurfaceId = cs.surfaceId;
    rawNormalized.push(normalized);
  }

  // Reconcile multi-message streams: merge updateComponents into empty createSurface (ensuring root & form bindings),
  // synthesize missing createSurface for standalone updateComponents, deduplicate colliding surfaceIds, and drop empty updates.
  const surfaces = new Map<string, Record<string, unknown>>();
  const messages: ProcessableMessage[] = [];
  // v0.9 createSurface has no `dataModel` key: its model travels in an updateDataModel message instead.
  const v09Models = new Map<string, Record<string, unknown>>();
  const v09ModelMessage = (sid: string, value: Record<string, unknown>) =>
    ({ version: "v0.9", updateDataModel: { surfaceId: sid, path: "/", value } }) as unknown as ProcessableMessage;

  for (const msg of rawNormalized) {
    if (isRecord(msg.createSurface)) {
      const cs = msg.createSurface;
      const sid = String(cs.surfaceId ?? "surface_0");
      const existing = surfaces.get(sid);
      if (existing) {
        // Merge duplicate createSurface into existing surface rather than crashing with "Surface already exists".
        if (Array.isArray(cs.components) && cs.components.length > 0) {
          existing.components = cs.components;
        }
        if (isRecord(cs.dataModel)) {
          if (msg.version === "v0.9") {
            const merged = { ...(v09Models.get(sid) ?? {}), ...cs.dataModel };
            v09Models.set(sid, merged);
            messages.push(v09ModelMessage(sid, merged));
          } else {
            existing.dataModel = { ...(isRecord(existing.dataModel) ? existing.dataModel : {}), ...cs.dataModel };
          }
        }
        continue;
      }
      surfaces.set(sid, cs);
      messages.push(msg as unknown as ProcessableMessage);
      if (msg.version === "v0.9" && isRecord(cs.dataModel)) {
        v09Models.set(sid, cs.dataModel);
        delete cs.dataModel;
        messages.push(v09ModelMessage(sid, v09Models.get(sid)!));
      }
      continue;
    }

    if (isRecord(msg.updateComponents)) {
      const uc = msg.updateComponents;
      const sid = String(uc.surfaceId ?? lastSurfaceId ?? "surface_0");
      uc.surfaceId = sid;
      const comps = Array.isArray(uc.components) ? (uc.components as Record<string, unknown>[]) : [];
      if (comps.length === 0) continue;

      const targetSurface = surfaces.get(sid);
      if (!targetSurface) {
        // Standalone updateComponents without preceding createSurface -> synthesize createSurface.
        const ensured = sanitizeComponents(comps, warnings, true, idReg);
        const boundDataModel = autoBindFormInputs(ensured, undefined);
        const cs: Record<string, unknown> = {
          surfaceId: sid,
          catalogId: AGENT_BROWSER_CATALOG_ID,
          components: ensured,
          ...(boundDataModel ? { dataModel: boundDataModel } : {}),
        };
        surfaces.set(sid, cs);
        messages.push({ version: "1.0", createSurface: cs } as unknown as ProcessableMessage);
        continue;
      }
      if (!Array.isArray(targetSurface.components) || targetSurface.components.length === 0) {
        // Keep the separate updateComponents message (preserving JSONL stream structure) while ensuring
        // root assignment and form auto-binding run cleanly against the surface's dataModel.
        const preferredRoot = typeof targetSurface._preferredRoot === "string" ? targetSurface._preferredRoot : undefined;
        const ensured = sanitizeComponents(comps, warnings, true, idReg, preferredRoot);
        if (ensured.length > 0) {
          uc.components = ensured;
          if (msg.version === "v0.9") {
            const boundDataModel = autoBindFormInputs(ensured, v09Models.get(sid));
            if (boundDataModel && boundDataModel !== v09Models.get(sid)) {
              v09Models.set(sid, boundDataModel);
              messages.push(v09ModelMessage(sid, boundDataModel));
            }
          } else {
            const boundDataModel = autoBindFormInputs(ensured, isRecord(targetSurface.dataModel) ? targetSurface.dataModel : undefined);
            if (boundDataModel) targetSurface.dataModel = boundDataModel;
          }
          messages.push(msg as unknown as ProcessableMessage);
        }
        continue;
      }
      const sanitized = sanitizeComponents(comps, warnings, false, idReg);
      if (sanitized.length > 0) {
        uc.components = sanitized;
        messages.push(msg as unknown as ProcessableMessage);
      }
      continue;
    }

    if (isRecord(msg.updateDataModel)) {
      const ud = msg.updateDataModel;
      const sid = String(ud.surfaceId ?? lastSurfaceId ?? "surface_0");
      ud.surfaceId = sid;
      if (!surfaces.has(sid)) continue;
      messages.push(msg as unknown as ProcessableMessage);
      continue;
    }

    messages.push(msg as unknown as ProcessableMessage);
  }

  // Strip internal helper keys before passing to @a2ui/web_core strict validator.
  for (const cs of surfaces.values()) {
    delete cs._preferredRoot;
  }

  if (!messages.length) {
    return { ok: false, error: "유효한 A2UI 메시지(createSurface / updateComponents / updateDataModel)가 없습니다." };
  }

  // A v0.9 label on a surface that was created as v1.0 (inline components) would mismatch its later messages: follow the surface.
  const surfaceVersion = new Map<string, unknown>();
  for (const msg of messages as unknown as Array<Record<string, unknown>>) {
    if (isRecord(msg.createSurface)) surfaceVersion.set(String(msg.createSurface.surfaceId), msg.version);
  }
  for (const msg of messages as unknown as Array<Record<string, unknown>>) {
    if (isRecord(msg.createSurface) || msg.version !== "v0.9") continue;
    const body = isRecord(msg.updateComponents) ? msg.updateComponents
      : isRecord(msg.updateDataModel) ? msg.updateDataModel
      : isRecord(msg.deleteSurface) ? msg.deleteSurface
      : undefined;
    if (body && surfaceVersion.get(String(body.surfaceId)) === "1.0") msg.version = "1.0";
  }

  // A surface's tree can span createSurface and later updateComponents messages: bound it as a whole.
  const componentsBySurface = new Map<string, Array<Record<string, unknown>>>();
  for (const msg of messages as unknown as Array<Record<string, unknown>>) {
    const body = isRecord(msg.createSurface) ? msg.createSurface : isRecord(msg.updateComponents) ? msg.updateComponents : undefined;
    if (!body || !Array.isArray(body.components)) continue;
    const sid = String(body.surfaceId);
    const list = componentsBySurface.get(sid) ?? [];
    list.push(...body.components.filter(isRecord));
    componentsBySurface.set(sid, list);
  }
  for (const list of componentsBySurface.values()) {
    if (limitComponentDepth(list)) warnings.push(DEPTH_TRUNCATED_WARNING);
  }
  // Truncating application data or action context could change its meaning.
  if (messages.length > MAX_ARRAY_ITEMS) return { ok: false, error: ARRAY_REJECTED_ERROR };
  for (const msg of messages as unknown as Array<Record<string, unknown>>) {
    const error = dataLimitError(msg);
    if (error) return { ok: false, error };
    if (msg.version === "v0.9" && isRecord(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
      msg.updateComponents.components = msg.updateComponents.components.map(comp => toV09Bindings(comp));
    }
    if (msg.version !== "1.0") continue;
    const body = isRecord(msg.createSurface) ? msg.createSurface : isRecord(msg.updateComponents) ? msg.updateComponents : undefined;
    if (body && Array.isArray(body.components)) body.components = body.components.map(comp => toV1Bindings(comp));
  }

  return { ok: true, messages, warnings: [...new Set(warnings)] };
}

/**
 * Progressive parser for an open, still-streaming ```a2ui block.
 * Extracts completed top-level JSONL/multi-object messages (or completed components inside
 * an open components[] array) and feeds them through `parseA2uiBlock`. Returns null when
 * no complete component has arrived yet so callers can show a skeleton shimmer.
 */
export function parseA2uiStreaming(raw: string): ParsedA2uiPayload | null {
  const text = raw.trim();
  if (!text || text.length > MAX_PAYLOAD_BYTES) return null;
  const partialItems = extractPartialJsonStream(text);
  if (partialItems.length > 0) {
    const parsed = parseA2uiBlock(JSON.stringify(partialItems));
    if (parsed.ok) return parsed;
  }
  // Single-envelope streaming fallback: salvage already-completed component objects from `"components":[{...}, ...`.
  const compKey = /"components"\s*:\s*\[/.exec(text);
  if (compKey) {
    const slice = text.slice(compKey.index + compKey[0].length);
    const completed = extractPartialJsonStream(slice.replace(/^\s*,/, "").replace(/,\s*(?=\{)/g, "\n"));
    if (completed.length > 0) {
      const parsed = parseA2uiBlock(JSON.stringify({ components: completed }));
      if (parsed.ok) return parsed;
    }
  }
  return null;
}
