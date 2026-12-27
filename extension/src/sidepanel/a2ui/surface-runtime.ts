import { createContext, useContext } from "react";
import { FORBIDDEN_PATH_SEGMENTS, MAX_GLOBAL_DEPTH, STRICT_ALLOWED_KEYS } from "./constants";

export { MAX_GLOBAL_DEPTH };

export type ProcessableMessage =
  | {
      version?: string;
      createSurface: {
        surfaceId: string;
        catalogId?: string;
        components?: Record<string, unknown>[];
        dataModel?: Record<string, unknown>;
        theme?: unknown;
      };
    }
  | {
      version?: string;
      updateComponents: {
        surfaceId: string;
        components: Record<string, unknown>[];
      };
    }
  | {
      version?: string;
      updateDataModel: {
        surfaceId: string;
        path?: string;
        value: unknown;
      };
    }
  | {
      version?: string;
      deleteSurface: {
        surfaceId: string;
      };
    };

export type ActionPayload = {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  context: Record<string, unknown>;
  userMessage?: string;
};

export type ComponentModel = {
  id: string;
  type: string;
  properties: Record<string, unknown>;
};

export type RenderChildFn = (childId: string, scopePath?: string) => React.ReactNode;

export type ComponentRenderArgs = {
  props: Record<string, unknown>;
  rawProps: Record<string, unknown>;
  componentModel: ComponentModel;
  surface: SurfaceModel;
  scopePath: string;
  renderChild: RenderChildFn;
  resolveDynamic: (val: unknown) => unknown;
  bindingPathOf: (propKey: string) => string | undefined;
};

export type CatalogComponent = {
  name: string;
  tagName?: string;
  validate?: (raw: Record<string, unknown>, version: "1.0" | "v0.9") => string[];
  render: (args: ComponentRenderArgs) => React.ReactNode;
};

export class Catalog {
  readonly id: string;
  readonly version: string;
  readonly components: Map<string, CatalogComponent>;

  constructor(id: string, version: string, components: CatalogComponent[]) {
    this.id = id;
    this.version = version;
    this.components = new Map(components.map(c => [c.name, c]));
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function unescapePointerSegment(seg: string): string {
  return seg.replace(/~1/g, "/").replace(/~0/g, "~");
}

function parsePointerSegments(path: string, scopePath?: string): string[] | null {
  const trimmed = path.trim();
  let full = trimmed;
  if (!trimmed.startsWith("/")) {
    const base = scopePath && scopePath !== "/" ? scopePath.replace(/\/+$/, "") : "";
    full = trimmed ? `${base}/${trimmed}` : base || "/";
  }
  if (full === "" || full === "/") return [];
  const parts = full.slice(1).split("/").map(unescapePointerSegment);
  for (const part of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(part)) return null;
  }
  return parts;
}

function cloneSafe(val: unknown, depth = 0): unknown {
  if (depth > MAX_GLOBAL_DEPTH) return undefined;
  if (Array.isArray(val)) return val.map(v => cloneSafe(v, depth + 1));
  if (isRecord(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(k)) continue;
      out[k] = cloneSafe(v, depth + 1);
    }
    return out;
  }
  return val;
}

export class DataModel {
  private root: Record<string, unknown>;
  private listeners = new Set<() => void>();
  private rev = 0;

  constructor(initial?: Record<string, unknown>) {
    const cloned = initial ? cloneSafe(initial) : {};
    this.root = isRecord(cloned) ? cloned : {};
  }

  revision(): number {
    return this.rev;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    this.rev++;
    for (const listener of [...this.listeners]) listener();
  }

  get(path: string, scopePath?: string): unknown {
    const segs = parsePointerSegments(path, scopePath);
    if (!segs) return undefined;
    let cur: unknown = this.root;
    for (const seg of segs) {
      if (Array.isArray(cur)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
        cur = cur[idx];
      } else if (isRecord(cur)) {
        if (!Object.hasOwn(cur, seg)) return undefined;
        cur = cur[seg];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  set(path: string, value: unknown, scopePath?: string): void {
    const segs = parsePointerSegments(path, scopePath);
    if (!segs) return;
    const safeVal = cloneSafe(value);
    if (segs.length === 0) {
      this.root = isRecord(safeVal) ? safeVal : {};
      this.notify();
      return;
    }
    let cur: Record<string, unknown> | unknown[] = this.root;
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i]!;
      const nextSeg = segs[i + 1]!;
      const wantArray = /^\d+$/.test(nextSeg);
      if (Array.isArray(cur)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0) return;
        const existing = cur[idx];
        if (!isRecord(existing) && !Array.isArray(existing)) {
          cur[idx] = wantArray ? [] : {};
        }
        cur = cur[idx] as Record<string, unknown> | unknown[];
      } else {
        const existing = Object.hasOwn(cur, seg) ? cur[seg] : undefined;
        if (!isRecord(existing) && !Array.isArray(existing)) {
          cur[seg] = wantArray ? [] : {};
        }
        cur = cur[seg] as Record<string, unknown> | unknown[];
      }
    }
    const last = segs[segs.length - 1]!;
    if (Array.isArray(cur)) {
      const idx = Number(last);
      if (Number.isInteger(idx) && idx >= 0) cur[idx] = safeVal;
    } else {
      cur[last] = safeVal;
    }
    this.notify();
  }

  dispose() {
    this.listeners.clear();
  }
}

export function extractBindingPath(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length === 1 && typeof value["@path"] === "string") return value["@path"];
  if (keys.length === 1 && typeof value.path === "string") return value.path;
  return undefined;
}

function evalFunctionCall(
  fnName: string,
  args: Record<string, unknown>,
  dataModel: DataModel,
  scopePath: string,
): unknown {
  const resolveArg = (v: unknown) => resolveDynamicValue(v, dataModel, scopePath);
  if (fnName === "formatString") {
    const tpl = resolveArg(args.value ?? args.template ?? "");
    const str = typeof tpl === "string" ? tpl : tpl === undefined || tpl === null ? "" : String(tpl);
    return str.replace(/\$\{([^}]+)\}/g, (_match, expr: string) => {
      const p = expr.trim();
      const val = dataModel.get(p, scopePath);
      return val === undefined || val === null ? "" : String(val);
    });
  }
  if (fnName === "formatNumber") {
    const raw = Number(resolveArg(args.value));
    if (!Number.isFinite(raw)) return "";
    const decimals = typeof args.decimals === "number" ? Math.max(0, Math.min(10, args.decimals)) : undefined;
    return decimals !== undefined ? raw.toFixed(decimals) : raw.toLocaleString();
  }
  if (fnName === "capitalize") {
    const s = String(resolveArg(args.value) ?? "");
    return s ? s[0]!.toUpperCase() + s.slice(1) : "";
  }
  if (fnName === "upper" || fnName === "toUpperCase") {
    return String(resolveArg(args.value) ?? "").toUpperCase();
  }
  if (fnName === "lower" || fnName === "toLowerCase") {
    return String(resolveArg(args.value) ?? "").toLowerCase();
  }
  if (fnName === "concat" || fnName === "join") {
    const raw = args.values ?? args.items;
    const sep = typeof args.separator === "string" ? args.separator : "";
    if (Array.isArray(raw)) return raw.map(v => String(resolveArg(v) ?? "")).join(sep);
  }
  return "";
}

export function resolveDynamicValue(
  value: unknown,
  dataModel: DataModel,
  scopePath = "/",
  depth = 0,
): unknown {
  if (depth > MAX_GLOBAL_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value.map(item => resolveDynamicValue(item, dataModel, scopePath, depth + 1));
  }
  if (!isRecord(value)) return value;
  const path = extractBindingPath(value);
  if (path !== undefined) return dataModel.get(path, scopePath);
  const callName = typeof value["@call"] === "string" ? value["@call"] : typeof value.call === "string" ? value.call : undefined;
  if (callName) {
    const args = isRecord(value.args) ? value.args : {};
    return evalFunctionCall(callName, args, dataModel, scopePath);
  }
  return value;
}

export function resolveActionContext(
  raw: Record<string, unknown> | undefined,
  dataModel: DataModel,
  scopePath = "/",
): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_PATH_SEGMENTS.has(key)) continue;
    if (isRecord(value)) {
      const bindingPath = extractBindingPath(value);
      if (bindingPath !== undefined) {
        out[key] = dataModel.get(bindingPath, scopePath);
        continue;
      }
      if (typeof value["@call"] === "string" || typeof value.call === "string") {
        out[key] = resolveDynamicValue(value, dataModel, scopePath);
        continue;
      }
    }
    out[key] = value;
  }
  return out;
}

export class SurfaceModel {
  readonly id: string;
  readonly version: "1.0" | "v0.9";
  readonly catalog: Catalog;
  readonly componentsModel = new Map<string, ComponentModel>();
  readonly dataModel: DataModel;
  private onAction?: (payload: ActionPayload) => void;

  constructor(
    id: string,
    version: "1.0" | "v0.9",
    catalog: Catalog,
    initialData?: Record<string, unknown>,
    onAction?: (payload: ActionPayload) => void,
  ) {
    this.id = id;
    this.version = version;
    this.catalog = catalog;
    this.dataModel = new DataModel(initialData);
    this.onAction = onAction;
  }

  dispatchAction(
    action: { name: string; context?: Record<string, unknown>; userMessage?: string },
    sourceComponentId: string,
  ): void {
    this.onAction?.({
      name: action.name,
      surfaceId: this.id,
      sourceComponentId,
      context: action.context ?? {},
      ...(action.userMessage ? { userMessage: action.userMessage } : {}),
    });
  }

  dispose() {
    this.dataModel.dispose();
  }
}

export type ProcessorError = { error: { message: string } };

type ProcessorOptions = {
  version?: string;
  reportErrorsOnly?: boolean;
  errorHandler?: (err: ProcessorError) => void;
};

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

export function isDynamicOf(v: unknown, primitive: "string" | "number" | "boolean"): boolean {
  if (typeof v === primitive) return true;
  if (!isRecord(v)) return false;
  if (extractBindingPath(v) !== undefined) return true;
  if (typeof v["@call"] === "string" || typeof v.call === "string") return true;
  return false;
}

export function validateComponentRecord(
  comp: Record<string, unknown>,
  catalog: Catalog,
  version: "1.0" | "v0.9",
): string | null {
  const id = typeof comp.id === "string" && comp.id ? comp.id : "";
  const type = typeof comp.component === "string" ? comp.component : "";
  if (!id) return `Validation failed for component '${type || "unknown"}' (): id: Expected string, received ${typeName(comp.id)}`;
  if (!type) return `Validation failed for component 'unknown' (${id}): component: Expected string, received ${typeName(comp.component)}`;
  const entry = catalog.components.get(type);
  if (!entry) return `Validation failed for component '${type}' (${id}): Unknown component '${type}'`;

  const issues: string[] = [];
  const allowed = STRICT_ALLOWED_KEYS[type];
  if (allowed) {
    const unknownKeys: string[] = [];
    for (const key of Object.keys(comp)) {
      if (key === "id" || key === "component") continue;
      if (version === "v0.9" && key === "checks") continue;
      if (!allowed.has(key)) unknownKeys.push(key);
    }
    if (unknownKeys.length > 0) {
      issues.push(`root: Unrecognized key(s) in object: ${unknownKeys.map(k => `'${k}'`).join(", ")}`);
    }
  }

  if (entry.validate) {
    issues.unshift(...entry.validate(comp, version));
  }

  if (issues.length === 0) return null;
  return `Validation failed for component '${type}' (${id}): ${issues.join("; ")}`;
}

export class MessageProcessor {
  readonly model = { surfacesMap: new Map<string, SurfaceModel>() };
  private catalogsById: Map<string, Catalog>;
  private defaultCatalog: Catalog | undefined;
  private onAction?: (payload: ActionPayload) => void;
  private options: ProcessorOptions;

  constructor(
    catalogs: Catalog[],
    onAction?: (payload: ActionPayload) => void,
    options: ProcessorOptions = {},
  ) {
    this.catalogsById = new Map(catalogs.map(c => [c.id, c]));
    this.defaultCatalog = catalogs[0];
    this.onAction = onAction;
    this.options = options;
  }

  processMessagesWithErrors(messages: ProcessableMessage[]): ProcessorError[] {
    const errors: ProcessorError[] = [];
    const emit = (message: string) => {
      const err: ProcessorError = { error: { message } };
      errors.push(err);
      this.options.errorHandler?.(err);
    };

    for (const entry of messages) {
      if (!isRecord(entry)) {
        emit("Invalid message: expected an object");
        continue;
      }
      const rawMsg: Record<string, unknown> = entry;
      const msgVersion: "1.0" | "v0.9" = rawMsg.version === "v0.9" ? "v0.9" : "1.0";

      if (isRecord(rawMsg.createSurface)) {
        const cs = rawMsg.createSurface;
        const surfaceId = typeof cs.surfaceId === "string" && cs.surfaceId ? cs.surfaceId : "surface_0";
        if (msgVersion === "v0.9" && "dataModel" in cs && cs.dataModel !== undefined) {
          emit("Invalid v0.9 message: createSurface: Unrecognized key(s) in object: 'dataModel'");
          continue;
        }
        const catalogId = typeof cs.catalogId === "string" ? cs.catalogId : undefined;
        const catalog = catalogId ? this.catalogsById.get(catalogId) : this.defaultCatalog;
        if (!catalog) {
          emit(`Catalog not found: ${catalogId ?? "(none)"}`);
          continue;
        }
        const comps = Array.isArray(cs.components) ? cs.components : [];
        const validated: ComponentModel[] = [];
        let batchFailed = false;
        for (const item of comps) {
          if (!isRecord(item)) {
            emit(`Invalid message: component entry must be an object`);
            batchFailed = true;
            continue;
          }
          const problem = validateComponentRecord(item, catalog, msgVersion);
          if (problem) {
            emit(problem);
            batchFailed = true;
            continue;
          }
          validated.push({
            id: String(item.id),
            type: String(item.component),
            properties: { ...item },
          });
        }
        if (batchFailed) continue;

        const initialData = isRecord(cs.dataModel) ? cs.dataModel : undefined;
        const surface = new SurfaceModel(surfaceId, msgVersion, catalog, initialData, this.onAction);
        for (const cm of validated) surface.componentsModel.set(cm.id, cm);
        const prev = this.model.surfacesMap.get(surfaceId);
        prev?.dispose();
        this.model.surfacesMap.set(surfaceId, surface);
        continue;
      }

      if (isRecord(rawMsg.updateComponents)) {
        const uc = rawMsg.updateComponents;
        const surfaceId = typeof uc.surfaceId === "string" && uc.surfaceId ? uc.surfaceId : "surface_0";
        const surface = this.model.surfacesMap.get(surfaceId);
        if (!surface) {
          emit(`Surface ${surfaceId} not found`);
          continue;
        }
        const comps = Array.isArray(uc.components) ? uc.components : [];
        const validated: ComponentModel[] = [];
        let batchFailed = false;
        for (const item of comps) {
          if (!isRecord(item)) {
            emit("Invalid message: component entry must be an object");
            batchFailed = true;
            continue;
          }
          const problem = validateComponentRecord(item, surface.catalog, surface.version);
          if (problem) {
            emit(problem);
            batchFailed = true;
            continue;
          }
          validated.push({
            id: String(item.id),
            type: String(item.component),
            properties: { ...item },
          });
        }
        if (batchFailed) continue;
        for (const cm of validated) surface.componentsModel.set(cm.id, cm);
        continue;
      }

      if (isRecord(rawMsg.updateDataModel)) {
        const ud = rawMsg.updateDataModel;
        const surfaceId = typeof ud.surfaceId === "string" && ud.surfaceId ? ud.surfaceId : "surface_0";
        const surface = this.model.surfacesMap.get(surfaceId);
        if (!surface) {
          emit(`Surface ${surfaceId} not found`);
          continue;
        }
        if (!("value" in ud) || ud.value === undefined) {
          emit("Invalid message: updateDataModel requires value");
          continue;
        }
        const path = typeof ud.path === "string" && ud.path ? ud.path : "/";
        surface.dataModel.set(path, ud.value);
        continue;
      }

      if (isRecord(rawMsg.deleteSurface)) {
        const ds = rawMsg.deleteSurface;
        const surfaceId = typeof ds.surfaceId === "string" ? ds.surfaceId : "";
        const existing = this.model.surfacesMap.get(surfaceId);
        if (existing) {
          existing.dispose();
          this.model.surfacesMap.delete(surfaceId);
        }
      }
    }

    return errors;
  }

  dispose() {
    for (const surface of this.model.surfacesMap.values()) surface.dispose();
    this.model.surfacesMap.clear();
  }
}

export const SurfaceContext = createContext<SurfaceModel | null>(null);
export const MarkdownComponentContext = createContext<React.ComponentType<{ markdown: string }> | null>(null);

export function useA2uiSurface(): SurfaceModel | null {
  return useContext(SurfaceContext);
}
