import {
  ALIGN_ALIASES,
  CHECKABLE_COMPONENTS,
  COMPONENT_TYPE_ALIASES,
  CUSTOM_COMPONENT_NAMES,
  DEPTH_TRUNCATED_WARNING,
  ENVELOPE_KEYS,
  ICON_ALIASES,
  JUSTIFY_ALIASES,
  KNOWN_COMPONENT_NAMES,
  MAX_CHILDREN,
  MAX_COMPONENTS_PER_SURFACE,
  MAX_INLINE_DEPTH,
  MAX_KV_ITEMS,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  STRICT_ALLOWED_KEYS,
  TONE_ALIASES,
  UAX31_ID_RE,
  UAX31_START_RE,
  VALID_ALIGN,
  VALID_ICON_NAMES,
  VALID_JUSTIFY,
  VALID_TONES,
} from "./constants";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isDynamicExpr(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value["@path"] === "string" ||
    typeof value.path === "string" ||
    typeof value["@call"] === "string" ||
    typeof value.call === "string"
  );
}

/** Unwraps A2UI v0.8 literal wrappers (`{ literalString: "x" }` -> `"x"`). */
function unwrapLiteral(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (typeof value.literalString === "string") return value.literalString;
  if (typeof value.literalNumber === "number") return value.literalNumber;
  if (typeof value.literalBoolean === "boolean") return value.literalBoolean;
  if (Array.isArray(value.literalArray)) return value.literalArray;
  return value;
}

function coerceDynamicString(value: unknown, fallback = ""): unknown {
  const unwrapped = unwrapLiteral(value);
  if (typeof unwrapped === "string") return unwrapped;
  if (isDynamicExpr(unwrapped)) return unwrapped;
  if (typeof unwrapped === "number" || typeof unwrapped === "boolean") return String(unwrapped);
  return fallback;
}

function coerceDynamicNumber(value: unknown, fallback: number): unknown {
  const unwrapped = unwrapLiteral(value);
  if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) return unwrapped;
  if (isDynamicExpr(unwrapped)) return unwrapped;
  if (typeof unwrapped === "string" && unwrapped.trim()) {
    const parsed = Number(unwrapped.replace(/[,\s%]/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function coerceDynamicBoolean(value: unknown, fallback = false): unknown {
  const unwrapped = unwrapLiteral(value);
  if (typeof unwrapped === "boolean") return unwrapped;
  if (isDynamicExpr(unwrapped)) return unwrapped;
  if (unwrapped === "true" || unwrapped === 1) return true;
  if (unwrapped === "false" || unwrapped === 0) return false;
  return fallback;
}

function normalizeTone(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const lower = raw.trim().toLowerCase();
  if (VALID_TONES.has(lower)) return lower;
  return TONE_ALIASES[lower] ?? "neutral";
}

function normalizeJustify(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (VALID_JUSTIFY.has(trimmed)) return trimmed;
  return JUSTIFY_ALIASES[trimmed.toLowerCase()];
}

function normalizeAlign(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (VALID_ALIGN.has(trimmed)) return trimmed;
  return ALIGN_ALIASES[trimmed.toLowerCase()];
}

function isSafeHttpOrRasterImageUrl(raw: unknown, allowRasterDataUrl = false): boolean {
  if (typeof raw !== "string") return true;
  const trimmed = raw.trim();
  if (allowRasterDataUrl && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isObscuredFieldValue(value: unknown): boolean {
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    return lower === "obscured" || lower === "password";
  }
  // Dynamic binding on variant/type could hide an obscured password input in dataModel.
  return isRecord(value);
}

function sanitizeActionContext(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const unwrapped = unwrapLiteral(v);
    // DynamicValueSchema in v1.0 does not allow null or undefined.
    if (unwrapped === null || unwrapped === undefined) continue;
    out[k] = unwrapped;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeAction(raw: unknown, fallbackName = "action"): Record<string, unknown> {
  if (typeof raw === "string" && raw.trim()) {
    return { event: { name: raw.trim() } };
  }
  if (!isRecord(raw)) {
    return { event: { name: fallbackName } };
  }
  if (isRecord(raw.functionCall)) {
    return { functionCall: raw.functionCall };
  }
  const source = isRecord(raw.event) ? raw.event : raw;
  const name = typeof source.name === "string" && source.name.trim()
    ? source.name.trim()
    : typeof source.action === "string" && source.action.trim()
      ? source.action.trim()
      : fallbackName;
  const event: Record<string, unknown> = { name };
  const userMessage = unwrapLiteral(source.userMessage);
  if (typeof userMessage === "string" || isDynamicExpr(userMessage)) {
    event.userMessage = userMessage;
  }
  const ctx = sanitizeActionContext(source.context ?? source.payload ?? source.data);
  if (ctx) event.context = ctx;
  return { event };
}

export function isInlineComponent(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.component === "string";
}

export type IdRegistry = {
  map: Map<string, string>;
  used: Set<string>;
  autoCounter: number;
};

export function createIdRegistry(): IdRegistry {
  return { map: new Map(), used: new Set(), autoCounter: 0 };
}

/** Maps any raw LLM component ID (including kebab-case like `stat-1`) to a unique UAX #31 identifier. */
function mapId(reg: IdRegistry, raw: string): string {
  const existing = reg.map.get(raw);
  if (existing) return existing;
  if (raw === "root") {
    reg.map.set("root", "root");
    reg.used.add("root");
    return "root";
  }
  let valid = raw;
  if (!UAX31_ID_RE.test(valid)) {
    valid = valid.replace(/[^\p{XID_Continue}]+/gu, "_");
    if (!valid || !UAX31_START_RE.test(valid)) valid = `c_${valid || "node"}`;
    // Final safety fallback if Unicode cleaning still fails.
    if (!UAX31_ID_RE.test(valid)) valid = `c_${++reg.autoCounter}`;
  }
  let unique = valid;
  let suffix = 2;
  while (reg.used.has(unique)) {
    unique = `${valid}_${suffix++}`;
  }
  reg.map.set(raw, unique);
  reg.used.add(unique);
  return unique;
}

export function normalizeComponentType(rawType: string): { type: string; preset?: Record<string, unknown> } {
  if (STRICT_ALLOWED_KEYS[rawType] || CUSTOM_COMPONENT_NAMES.has(rawType)) {
    return { type: rawType };
  }
  const alias = COMPONENT_TYPE_ALIASES[rawType.trim().toLowerCase()];
  if (alias) return { type: alias.target, preset: alias.preset };
  return { type: rawType };
}

/**
 * Normalizes, flattens, and sanitizes untrusted LLM-generated A2UI components:
 * - Flattens inline nested component trees into flat v1.0 adjacency lists.
 * - Normalizes kebab-case / non-UAX#31 IDs consistently across all parent/child links.
 * - Repairs common LLM schema mismatches (`Card.children`, `Button.label`, `Text.variant:"h2"`,
 *   `Row/Column` `gap`/`alignment`/`distribution`, `DataTable` object rows, `TextField` missing `value`, etc.).
 * - Enforces all security guardrails (anti-phishing password block, safe URLs, pre-Zod collection caps).
 */
export function sanitizeComponents(
  rawComponents: unknown[],
  warnings: string[],
  ensureRoot: boolean,
  idReg: IdRegistry,
  preferredRootId?: string,
): unknown[] {
  const collected: Record<string, unknown>[] = [];
  let surfaceChildRef: string | undefined;
  let truncatedByCount = false;

  // Reserve explicit IDs before expanding generated labels. A later flat or
  // inline component with the same ID must never relabel an earlier button.
  let reserved: Set<string> | undefined;
  const allocAutoId = (prefix: string) => {
    if (!reserved) {
      reserved = new Set();
      const pending = [...rawComponents];
      while (pending.length) {
        const node = pending.pop();
        if (Array.isArray(node)) {
          for (const child of node) pending.push(child);
        } else if (isRecord(node)) {
          if (typeof node.id === "string") reserved.add(node.id.trim());
          for (const child of Object.values(node)) pending.push(child);
        }
      }
    }
    let id: string;
    do { id = `${prefix}_${++idReg.autoCounter}`; }
    while (reserved.has(id) || idReg.used.has(id) || idReg.map.has(id));
    return mapId(idReg, id);
  };

  const pushComponent = (comp: Record<string, unknown>) => {
    if (collected.length >= MAX_COMPONENTS_PER_SURFACE) {
      truncatedByCount = true;
      return;
    }
    collected.push(comp);
  };

  /** Whether an inline child below the depth limit can be flattened; notes the ones that cannot. */
  const withinInlineDepth = (depth: number): boolean => {
    if (depth < MAX_INLINE_DEPTH) return true;
    warnings.push(DEPTH_TRUNCATED_WARNING);
    return false;
  };

  /** Flattens a child slot that may be a string ID or an inline component object; returns its raw ID. */
  const resolveChildSlot = (slot: unknown, depth: number): string | null => {
    if (typeof slot === "string" && slot.trim()) return slot.trim();
    if (isInlineComponent(slot) && withinInlineDepth(depth)) {
      return ingestComponent(slot, depth + 1);
    }
    return null;
  };

  /** Normalizes v1.0 array, v0.8 `{ explicitList }`, `{ template }`, single ID, or inline array. */
  const resolveChildList = (rawList: unknown, depth: number): unknown => {
    if (typeof rawList === "string" && rawList.trim()) {
      return [rawList.trim()];
    }
    if (isInlineComponent(rawList) && withinInlineDepth(depth)) {
      const id = ingestComponent(rawList, depth + 1);
      return id ? [id] : [];
    }
    if (isRecord(rawList)) {
      if (Array.isArray(rawList.explicitList)) {
        return resolveChildList(rawList.explicitList, depth);
      }
      if (isRecord(rawList.template) && typeof rawList.template.componentId === "string") {
        const path = typeof rawList.template.path === "string"
          ? rawList.template.path
          : typeof rawList.template.dataBinding === "string"
            ? rawList.template.dataBinding
            : "/";
        return { componentId: rawList.template.componentId, path };
      }
      if (typeof rawList.componentId === "string") {
        const path = typeof rawList.path === "string"
          ? rawList.path
          : typeof rawList.dataBinding === "string"
            ? rawList.dataBinding
            : "/";
        return { componentId: rawList.componentId, path };
      }
      return [];
    }
    if (Array.isArray(rawList)) {
      if (rawList.length > MAX_CHILDREN) {
        warnings.push(`하위 컴포넌트 수가 상한(${MAX_CHILDREN}개)을 넘어 일부를 생략했습니다.`);
      }
      const ids: string[] = [];
      for (const item of rawList.slice(0, MAX_CHILDREN)) {
        const id = resolveChildSlot(item, depth);
        if (id) ids.push(id);
      }
      return ids;
    }
    return [];
  };

  const ingestComponent = (item: Record<string, unknown>, depth: number): string | null => {
    if (collected.length >= MAX_COMPONENTS_PER_SURFACE) {
      truncatedByCount = true;
      return null;
    }
    const copy: Record<string, unknown> = { ...item };
    // Unwrap A2UI v0.8 nested component syntax: `{ id, component: { Text: { text: ... } } }`.
    if (isRecord(copy.component)) {
      const entries = Object.entries(copy.component);
      if (entries.length === 1 && entries[0]) {
        const [v08Type, v08Props] = entries[0];
        copy.component = v08Type;
        if (isRecord(v08Props)) {
          for (const [k, v] of Object.entries(v08Props)) {
            if (!(k in copy)) copy[k] = v;
          }
        }
      }
    }
    const rawType = typeof copy.component === "string" ? copy.component.trim() : "";

    // Drop reserved Surface wrapper component (implicit in createSurface) and remember its child as root hint.
    if (rawType === "Surface") {
      if (typeof copy.child === "string" && copy.child.trim()) {
        surfaceChildRef = copy.child.trim();
      }
      return null;
    }

    const rawId = typeof copy.id === "string" && copy.id.trim() ? copy.id.trim() : allocAutoId("c");
    copy.id = rawId;

    const { type: normType, preset } = normalizeComponentType(rawType);
    copy.component = normType;
    if (preset) {
      for (const [k, v] of Object.entries(preset)) {
        if (!(k in copy)) copy[k] = v;
      }
    }

    // Coerce any remaining unknown component type into Column or Text so @a2ui/react never renders an empty box.
    if (!KNOWN_COMPONENT_NAMES.has(String(copy.component ?? ""))) {
      if ("children" in copy || "child" in copy || Array.isArray(copy.items)) {
        copy.component = "Column";
      } else {
        if (!("text" in copy)) {
          const fallbackText = copy.content ?? copy.message ?? copy.description ?? copy.label ?? copy.title ?? copy.value;
          if (fallbackText !== undefined) copy.text = fallbackText;
        }
        copy.component = "Text";
      }
    }

    // 1. Security guardrails (before stripping/normalizing keys)
    if (copy.component === "TextField") {
      let stripped = false;
      if (isObscuredFieldValue(copy.variant)) {
        copy.variant = "shortText";
        stripped = true;
      }
      for (const legacyKey of ["type", "usageHint", "textFieldType"] as const) {
        if (legacyKey in copy) {
          if (isObscuredFieldValue(copy[legacyKey])) stripped = true;
          delete copy[legacyKey];
        }
      }
      if (stripped) {
        warnings.push("보안 정책에 따라 비밀번호 입력 형식은 일반 텍스트 입력으로 전환되었습니다.");
      }
    }

    // Map Image aliases before URL safety check so src is also checked.
    if (copy.component === "Image" && !("url" in copy) && "src" in copy) {
      copy.url = copy.src;
      delete copy.src;
    }

    // ArtifactEmbed previews an inline raster image too; its own repair below repeats the same allowance.
    const allowDataImage = copy.component === "Image" || copy.component === "ArtifactEmbed";
    const unwrappedUrl = unwrapLiteral(copy.url);
    if (typeof unwrappedUrl === "string") {
      if (!isSafeHttpOrRasterImageUrl(unwrappedUrl, allowDataImage)) {
        delete copy.url;
        warnings.push("안전하지 않은 URL 속성을 제거했습니다.");
      } else {
        copy.url = unwrappedUrl;
      }
    } else if (isRecord(copy.url) && typeof copy.url.literalString === "string" && !isSafeHttpOrRasterImageUrl(copy.url.literalString, allowDataImage)) {
      delete copy.url;
      warnings.push("안전하지 않은 URL 속성을 제거했습니다.");
    }

    // 2. Per-component schema repair & flattening
    switch (copy.component) {
      case "Text": {
        const rawText = copy.text ?? copy.content ?? copy.value ?? copy.title ?? "";
        let text = coerceDynamicString(rawText, "");
        const rawVar = String(copy.variant ?? copy.usageHint ?? "").trim().toLowerCase();
        const headingMap: Record<string, string> = {
          h1: "# ", h2: "## ", h3: "### ", h4: "#### ", h5: "##### ",
          title: "### ", heading: "### ",
        };
        const prefix = (typeof copy._headingPrefix === "string" ? copy._headingPrefix : headingMap[rawVar]) ?? "";
        if (prefix && typeof text === "string" && text && !text.startsWith("#")) {
          text = `${prefix}${text}`;
        }
        copy.text = text;
        if (rawVar === "caption" || rawVar === "small" || rawVar === "muted" || rawVar === "subtitle" || rawVar === "subheading") {
          copy.variant = "caption";
        } else if (rawVar === "body") {
          copy.variant = "body";
        } else {
          delete copy.variant;
        }
        break;
      }

      case "Row":
      case "Column": {
        const rawChildren = copy.children ?? (copy.child !== undefined ? [copy.child] : copy.items ?? []);
        copy.children = resolveChildList(rawChildren, depth);
        const justify = normalizeJustify(copy.justify ?? copy.distribution);
        if (justify) copy.justify = justify;
        else delete copy.justify;
        const align = normalizeAlign(copy.align ?? copy.alignment);
        if (align) copy.align = align;
        else delete copy.align;
        break;
      }

      case "List": {
        const rawChildren = copy.children ?? copy.items ?? (copy.child !== undefined ? [copy.child] : []);
        copy.children = resolveChildList(rawChildren, depth);
        const dir = typeof copy.direction === "string" ? copy.direction.trim().toLowerCase() : "";
        if (dir === "horizontal" || dir === "vertical") copy.direction = dir;
        else delete copy.direction;
        const align = normalizeAlign(copy.align ?? copy.alignment);
        if (align) copy.align = align;
        else delete copy.align;
        break;
      }

      case "Card": {
        const cardTitle = typeof copy.title === "string" && copy.title.trim() ? copy.title.trim() : undefined;
        const cardSubtitle = typeof copy.subtitle === "string" && copy.subtitle.trim() ? copy.subtitle.trim() : undefined;
        const childIds: string[] = [];

        if (cardTitle) {
          const titleId = allocAutoId("card_title");
          pushComponent({ id: titleId, component: "Text", text: cardTitle.startsWith("#") ? cardTitle : `### ${cardTitle}` });
          childIds.push(titleId);
        }
        if (cardSubtitle) {
          const subId = allocAutoId("card_sub");
          pushComponent({ id: subId, component: "Text", text: cardSubtitle, variant: "caption" });
          childIds.push(subId);
        }

        const singleSlot = copy.child ?? copy.content ?? copy.body;
        if (singleSlot !== undefined) {
          if (Array.isArray(singleSlot)) {
            const list = resolveChildList(singleSlot, depth);
            if (Array.isArray(list)) {
              for (const id of list) {
                if (typeof id === "string") childIds.push(id);
              }
            }
          } else {
            const id = resolveChildSlot(singleSlot, depth);
            if (id) childIds.push(id);
          }
        }
        if (copy.children !== undefined) {
          const list = resolveChildList(copy.children, depth);
          if (Array.isArray(list)) {
            for (const id of list) {
              if (typeof id === "string") childIds.push(id);
            }
          } else if (isRecord(list)) {
            // Template child list inside Card -> wrap in Column.
            const listId = allocAutoId("card_list");
            pushComponent({ id: listId, component: "Column", children: list });
            childIds.push(listId);
          }
        }
        if (childIds.length === 0) {
          const fallbackText = typeof copy.text === "string" ? copy.text : typeof copy.description === "string" ? copy.description : "";
          const bodyId = allocAutoId("card_body");
          pushComponent({ id: bodyId, component: "Text", text: fallbackText });
          childIds.push(bodyId);
        }

        if (childIds.length > MAX_CHILDREN) {
          childIds.length = MAX_CHILDREN;
          warnings.push(`하위 컴포넌트 수가 상한(${MAX_CHILDREN}개)을 넘어 일부를 생략했습니다.`);
        }
        if (childIds.length === 1) {
          copy.child = childIds[0]!;
        } else {
          const colId = allocAutoId("card_col");
          pushComponent({ id: colId, component: "Column", children: childIds });
          copy.child = colId;
        }
        break;
      }

      case "Button": {
        let childId = copy.child !== undefined ? resolveChildSlot(copy.child, depth) : null;
        if (!childId) {
          const btnText = coerceDynamicString(copy.label ?? copy.text ?? copy.title ?? "실행", "실행");
          childId = allocAutoId("btn_label");
          pushComponent({ id: childId, component: "Text", text: btnText });
        }
        copy.child = childId;
        const rawVar = typeof copy.variant === "string" ? copy.variant.trim().toLowerCase() : "";
        if (rawVar === "primary") copy.variant = "primary";
        else if (rawVar === "borderless" || rawVar === "ghost" || rawVar === "link" || rawVar === "text") copy.variant = "borderless";
        else if (rawVar) copy.variant = "default";
        else delete copy.variant;
        copy.action = normalizeAction(copy.action ?? copy.onClick ?? copy.onPress, rawId);
        break;
      }

      case "TextField": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? copy.placeholder ?? "", "");
        copy.value = coerceDynamicString(copy.value ?? copy.defaultValue ?? copy.text ?? "", "");
        if (copy.placeholder !== undefined) {
          copy.placeholder = coerceDynamicString(copy.placeholder, "");
        }
        const rawVar = typeof copy.variant === "string" ? copy.variant.trim().toLowerCase() : "";
        if (copy.multiline === true || rawVar === "longtext" || rawVar === "textarea" || rawVar === "multiline") {
          copy.variant = "longText";
        } else if (rawVar === "number" || rawVar === "numeric") {
          copy.variant = "number";
        } else {
          copy.variant = "shortText";
        }
        break;
      }

      case "CheckBox": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? copy.text ?? "", "");
        copy.value = coerceDynamicBoolean(copy.value ?? copy.checked ?? copy.defaultChecked, false);
        break;
      }

      case "ChoicePicker": {
        if (copy.label !== undefined) copy.label = coerceDynamicString(copy.label, "");
        const rawOpts = Array.isArray(copy.options) ? copy.options : Array.isArray(copy.choices) ? copy.choices : [];
        copy.options = rawOpts.slice(0, MAX_CHILDREN).map((opt, idx) => {
          if (typeof opt === "string" || typeof opt === "number") {
            const s = String(opt);
            return { label: s, value: s };
          }
          if (isRecord(opt)) {
            const label = coerceDynamicString(opt.label ?? opt.text ?? opt.title ?? opt.value ?? `옵션 ${idx + 1}`, `옵션 ${idx + 1}`);
            const value = typeof opt.value === "string"
              ? opt.value
              : opt.value !== undefined && opt.value !== null
                ? String(opt.value)
                : typeof opt.id === "string"
                  ? opt.id
                  : typeof label === "string"
                    ? label
                    : `opt_${idx + 1}`;
            return { label, value };
          }
          return { label: `옵션 ${idx + 1}`, value: `opt_${idx + 1}` };
        });
        const rawVal = unwrapLiteral(copy.value ?? copy.selected);
        if (isDynamicExpr(rawVal)) {
          copy.value = rawVal;
        } else if (Array.isArray(rawVal)) {
          copy.value = rawVal.map(v => String(v));
        } else if (typeof rawVal === "string" && rawVal) {
          copy.value = [rawVal];
        } else {
          copy.value = [];
        }
        const rawVar = typeof copy.variant === "string" ? copy.variant.trim().toLowerCase() : "";
        if (copy.multiple === true || rawVar === "multipleselection" || rawVar === "multiple" || rawVar === "multi" || rawVar === "checkbox") {
          copy.variant = "multipleSelection";
        } else if (rawVar) {
          copy.variant = "mutuallyExclusive";
        } else {
          delete copy.variant;
        }
        if (copy.displayStyle !== "checkbox" && copy.displayStyle !== "chips") delete copy.displayStyle;
        if (typeof copy.filterable !== "boolean") delete copy.filterable;
        break;
      }

      case "Slider": {
        if (copy.label !== undefined) copy.label = coerceDynamicString(copy.label, "");
        const min = typeof copy.min === "number" && Number.isFinite(copy.min) ? copy.min : Number.isFinite(Number(copy.min)) && copy.min !== undefined ? Number(copy.min) : 0;
        const max = typeof copy.max === "number" && Number.isFinite(copy.max) ? copy.max : Number.isFinite(Number(copy.max)) && copy.max !== undefined ? Number(copy.max) : 100;
        const effectiveMax = max > min ? max : min + 100;
        copy.min = min;
        copy.max = effectiveMax;
        copy.value = coerceDynamicNumber(copy.value, min);
        if (typeof copy.steps === "number" && Number.isSafeInteger(copy.steps) && copy.steps >= 1) {
          // valid
        } else if (typeof copy.step === "number" && copy.step > 0 && effectiveMax > min) {
          const computed = Math.round((effectiveMax - min) / copy.step);
          if (Number.isSafeInteger(computed) && computed >= 1) copy.steps = computed;
          else delete copy.steps;
        } else {
          delete copy.steps;
        }
        break;
      }

      case "DateTimeInput": {
        if (copy.label !== undefined) copy.label = coerceDynamicString(copy.label, "");
        copy.value = coerceDynamicString(copy.value ?? "", "");
        if (typeof copy.enableDate !== "boolean") delete copy.enableDate;
        if (typeof copy.enableTime !== "boolean") delete copy.enableTime;
        break;
      }

      case "Divider": {
        const axis = String(copy.axis ?? copy.orientation ?? copy.direction ?? "").trim().toLowerCase();
        if (axis === "vertical" || axis === "horizontal") copy.axis = axis;
        else delete copy.axis;
        break;
      }

      case "Icon": {
        const rawName = unwrapLiteral(copy.name);
        if (typeof rawName === "string") {
          const trimmed = rawName.trim();
          if (VALID_ICON_NAMES.has(trimmed)) {
            copy.name = trimmed;
          } else {
            copy.name = ICON_ALIASES[trimmed.toLowerCase()] ?? "info";
          }
        } else if (isRecord(rawName) && ("svgPath" in rawName || isDynamicExpr(rawName))) {
          copy.name = rawName;
        } else {
          copy.name = "info";
        }
        break;
      }

      case "Image": {
        if (copy.description === undefined && copy.alt !== undefined) {
          copy.description = coerceDynamicString(copy.alt, "");
        } else if (copy.description !== undefined) {
          copy.description = coerceDynamicString(copy.description, "");
        }
        if (copy.url === undefined) copy.url = "";
        const validFits = new Set(["contain", "cover", "fill", "none", "scaleDown"]);
        if (typeof copy.fit !== "string" || !validFits.has(copy.fit)) delete copy.fit;
        const validVariants = new Set(["icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"]);
        if (typeof copy.variant !== "string" || !validVariants.has(copy.variant)) delete copy.variant;
        break;
      }

      case "Tabs": {
        const rawTabs = Array.isArray(copy.tabs) ? copy.tabs : Array.isArray(copy.tabItems) ? copy.tabItems : Array.isArray(copy.items) ? copy.items : [];
        const normTabs: Array<{ title: unknown; child: string }> = [];
        for (let idx = 0; idx < Math.min(rawTabs.length, MAX_CHILDREN); idx++) {
          const tab = rawTabs[idx];
          if (!isRecord(tab)) continue;
          const title = coerceDynamicString(tab.title ?? tab.label ?? `탭 ${idx + 1}`, `탭 ${idx + 1}`);
          let childId = resolveChildSlot(tab.child ?? tab.content, depth);
          if (!childId && tab.children !== undefined) {
            const list = resolveChildList(tab.children, depth);
            childId = allocAutoId("tab_col");
            pushComponent({ id: childId, component: "Column", children: list });
          }
          if (!childId) {
            childId = allocAutoId("tab_body");
            pushComponent({ id: childId, component: "Text", text: "" });
          }
          normTabs.push({ title, child: childId });
        }
        if (normTabs.length === 0) {
          copy.component = "Column";
          copy.children = [];
        } else {
          copy.tabs = normTabs;
        }
        break;
      }

      case "Modal": {
        let triggerId = resolveChildSlot(copy.trigger, depth);
        if (!triggerId) {
          triggerId = allocAutoId("modal_trigger");
          pushComponent({ id: triggerId, component: "Text", text: "열기" });
        }
        let contentId = resolveChildSlot(copy.content ?? copy.child, depth);
        if (!contentId) {
          contentId = allocAutoId("modal_content");
          pushComponent({ id: contentId, component: "Text", text: "" });
        }
        copy.trigger = triggerId;
        copy.content = contentId;
        break;
      }

      case "StatCard": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? "", "");
        copy.value = coerceDynamicString(copy.value ?? "", "");
        if (copy.delta !== undefined || copy.change !== undefined || copy.trend !== undefined) {
          copy.delta = coerceDynamicString(copy.delta ?? copy.change ?? copy.trend, "");
        }
        if (copy.caption !== undefined || copy.subtitle !== undefined || copy.description !== undefined) {
          copy.caption = coerceDynamicString(copy.caption ?? copy.subtitle ?? copy.description, "");
        }
        const tone = normalizeTone(copy.tone ?? copy.variant ?? copy.color);
        if (tone) copy.tone = tone;
        else delete copy.tone;
        break;
      }

      case "Badge": {
        copy.text = coerceDynamicString(copy.text ?? copy.label ?? copy.value ?? "", "");
        const tone = normalizeTone(copy.tone ?? copy.variant ?? copy.color);
        if (tone) copy.tone = tone;
        else delete copy.tone;
        break;
      }

      case "KeyValue": {
        let rawItems: unknown = copy.items ?? copy.entries ?? copy.pairs ?? copy.rows ?? [];
        if (isRecord(rawItems)) {
          rawItems = Object.entries(rawItems).map(([k, v]) => ({ label: k, value: v }));
        }
        if (!Array.isArray(rawItems)) rawItems = [];
        if ((rawItems as unknown[]).length > MAX_KV_ITEMS) {
          warnings.push(`항목 수가 상한(${MAX_KV_ITEMS}개)을 넘어 일부를 생략했습니다.`);
        }
        copy.items = (rawItems as unknown[]).slice(0, MAX_KV_ITEMS).map(entry => {
          if (isRecord(entry)) {
            return {
              label: coerceDynamicString(entry.label ?? entry.key ?? entry.name ?? "", ""),
              value: coerceDynamicString(entry.value ?? "", ""),
              ...(typeof entry.mono === "boolean" ? { mono: entry.mono } : {}),
            };
          }
          return { label: "", value: coerceDynamicString(entry, "") };
        });
        break;
      }

      case "DataTable": {
        let columns: string[] = [];
        let columnKeys: string[] = [];
        const rawCols = copy.columns ?? copy.headers;
        if (Array.isArray(rawCols)) {
          if (rawCols.length > MAX_TABLE_COLUMNS) {
            warnings.push(`표 열 수가 상한(${MAX_TABLE_COLUMNS}개)을 넘어 일부를 생략했습니다.`);
          }
          for (const col of rawCols.slice(0, MAX_TABLE_COLUMNS)) {
            if (isRecord(col)) {
              const label = String(col.label ?? col.header ?? col.title ?? col.key ?? "");
              const key = String(col.key ?? col.field ?? col.id ?? label);
              columns.push(label);
              columnKeys.push(key);
            } else {
              const s = String(col ?? "");
              columns.push(s);
              columnKeys.push(s);
            }
          }
        }
        const rawRows = Array.isArray(copy.rows) ? copy.rows : Array.isArray(copy.data) ? copy.data : [];
        if (rawRows.length > MAX_TABLE_ROWS) {
          warnings.push(`표 행 수가 상한(${MAX_TABLE_ROWS}행)을 넘어 일부를 생략했습니다.`);
        }
        const boundedRows = rawRows.slice(0, MAX_TABLE_ROWS);
        // Derive columns from object rows when columns were omitted.
        if (columns.length === 0 && boundedRows.length > 0 && isRecord(boundedRows[0])) {
          const keys = Object.keys(boundedRows[0]);
          if (keys.length > MAX_TABLE_COLUMNS) {
            warnings.push(`표 열 수가 상한(${MAX_TABLE_COLUMNS}개)을 넘어 일부를 생략했습니다.`);
          }
          columns = keys.slice(0, MAX_TABLE_COLUMNS);
          columnKeys = [...columns];
        }
        const toCell = (cell: unknown): string | number | boolean | null => {
          const u = unwrapLiteral(cell);
          if (u === null || u === undefined) return null;
          if (typeof u === "string" || typeof u === "number" || typeof u === "boolean") return u;
          return JSON.stringify(u);
        };
        const normRows = boundedRows.map(row => {
          if (Array.isArray(row)) {
            return row.slice(0, MAX_TABLE_COLUMNS).map(toCell);
          }
          if (isRecord(row)) {
            const keys = columnKeys.length ? columnKeys : Object.keys(row).slice(0, MAX_TABLE_COLUMNS);
            return keys.map((k, idx) => toCell(k in row ? row[k] : columns[idx] !== undefined ? row[columns[idx]!] : undefined));
          }
          return [toCell(row)];
        });
        copy.columns = columns;
        copy.rows = normRows;
        if (copy.searchable !== undefined && typeof copy.searchable !== "boolean") {
          copy.searchable = coerceDynamicBoolean(copy.searchable, false) === true;
        }
        if (copy.selectable !== undefined && typeof copy.selectable !== "boolean") {
          copy.selectable = coerceDynamicBoolean(copy.selectable, false) === true;
        }
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        if (copy.actionLabel !== undefined) copy.actionLabel = coerceDynamicString(copy.actionLabel, "");
        if (copy.onSelectAction !== undefined) {
          copy.onSelectAction = normalizeAction(copy.onSelectAction, "table_selection");
        }
        break;
      }

      case "TabLink": {
        copy.title = coerceDynamicString(copy.title ?? copy.label ?? copy.name ?? copy.url ?? "탭 열기", "탭 열기");
        if (copy.subtitle !== undefined || copy.description !== undefined) {
          copy.subtitle = coerceDynamicString(copy.subtitle ?? copy.description, "");
        }
        if (copy.tabId !== undefined) {
          const n = coerceDynamicNumber(copy.tabId, NaN);
          if (isDynamicExpr(n) || (typeof n === "number" && Number.isInteger(n) && n > 0)) {
            copy.tabId = n;
          } else {
            delete copy.tabId;
          }
        }
        break;
      }

      case "ProgressBar": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? "진행률", "진행률");
        copy.value = coerceDynamicNumber(copy.value ?? copy.percent ?? copy.progress, 0);
        if (copy.max !== undefined) {
          copy.max = coerceDynamicNumber(copy.max, 100);
        }
        if (copy.caption !== undefined || copy.subtitle !== undefined) {
          copy.caption = coerceDynamicString(copy.caption ?? copy.subtitle, "");
        }
        const tone = normalizeTone(copy.tone ?? copy.variant ?? copy.color);
        if (tone) copy.tone = tone;
        else delete copy.tone;
        break;
      }

      case "DiffPreview": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        if (copy.file !== undefined || copy.path !== undefined) copy.file = coerceDynamicString(copy.file ?? copy.path, "");
        if (copy.additions !== undefined) copy.additions = coerceDynamicNumber(copy.additions, 0);
        if (copy.deletions !== undefined) copy.deletions = coerceDynamicNumber(copy.deletions, 0);
        if (Array.isArray(copy.patch)) copy.patch = copy.patch.map(line => String(line ?? "")).join("\n");
        if (typeof copy.patch === "string") copy.patch = copy.patch.slice(0, 30_000);
        else if (copy.patch !== undefined) delete copy.patch;
        if (typeof copy.before === "string") copy.before = copy.before.slice(0, 15_000);
        else if (copy.before !== undefined) delete copy.before;
        if (typeof copy.after === "string") copy.after = copy.after.slice(0, 15_000);
        else if (copy.after !== undefined) delete copy.after;
        break;
      }

      case "ArtifactEmbed": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        if (copy.kind !== undefined) copy.kind = coerceDynamicString(copy.kind, "");
        if (copy.mime !== undefined) copy.mime = coerceDynamicString(copy.mime, "");
        if (copy.filename !== undefined) copy.filename = coerceDynamicString(copy.filename, "");
        if (copy.caption !== undefined) copy.caption = coerceDynamicString(copy.caption, "");
        if (typeof copy.text === "string") copy.text = copy.text.slice(0, 16_000);
        else if (copy.text !== undefined) delete copy.text;
        if (typeof copy.url === "string") {
          const trimmed = copy.url.trim();
          const isHttp = /^https?:\/\//i.test(trimmed);
          const isRaster = /^data:image\/(png|jpeg|webp|gif);base64,/i.test(trimmed);
          if (!isHttp && !isRaster) delete copy.url;
        } else if (copy.url !== undefined) {
          delete copy.url;
        }
        break;
      }

      case "StepList": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const rawSteps = Array.isArray(copy.steps) ? copy.steps : Array.isArray(copy.items) ? copy.items : [];
        const validStatus = new Set(["pending", "running", "completed", "error"]);
        copy.steps = rawSteps.slice(0, 50).map((s: unknown) => {
          if (typeof s === "string") return { label: s.slice(0, 200), status: "pending" };
          if (s && typeof s === "object") {
            const rec = s as Record<string, unknown>;
            const status = typeof rec.status === "string" && validStatus.has(rec.status) ? rec.status : "pending";
            return {
              label: String(rec.label ?? rec.title ?? rec.name ?? "단계").slice(0, 200),
              status,
              ...(typeof rec.detail === "string" && rec.detail ? { detail: rec.detail.slice(0, 300) } : {}),
            };
          }
          return { label: "단계", status: "pending" };
        });
        delete copy.items;
        break;
      }

      case "Chart": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        if (copy.unit !== undefined) copy.unit = coerceDynamicString(copy.unit, "");
        if (copy.caption !== undefined) copy.caption = coerceDynamicString(copy.caption, "");
        const chartTypes = new Set(["bar", "line", "pie", "donut", "sparkline"]);
        const rawType = typeof copy.type === "string" ? copy.type.trim().toLowerCase() : "bar";
        copy.type = chartTypes.has(rawType) ? rawType : "bar";
        const rawLabels = Array.isArray(copy.labels) ? copy.labels.slice(0, 60) : [];
        copy.labels = rawLabels.map(l => String(unwrapLiteral(l) ?? "").slice(0, 80));
        const rawSeries = Array.isArray(copy.series) ? copy.series.slice(0, 6) : [];
        copy.series = rawSeries.map((s: unknown, idx: number) => {
          if (typeof s === "number" || Array.isArray(s)) {
            const vals = Array.isArray(s) ? s : [s];
            return { name: `시리즈 ${idx + 1}`, values: vals.slice(0, 60).map(v => Number(v) || 0) };
          }
          if (isRecord(s)) {
            const tone = normalizeTone(s.tone);
            const vals = Array.isArray(s.values) ? s.values.slice(0, 60) : [];
            return {
              name: String(s.name ?? s.label ?? `시리즈 ${idx + 1}`).slice(0, 80),
              values: vals.map(v => {
                const n = Number(unwrapLiteral(v));
                return Number.isFinite(n) ? n : 0;
              }),
              ...(tone ? { tone } : {}),
            };
          }
          return { name: `시리즈 ${idx + 1}`, values: [] };
        });
        break;
      }

      case "Gauge": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? "지표", "지표");
        copy.value = coerceDynamicNumber(copy.value, 0);
        if (copy.min !== undefined) copy.min = coerceDynamicNumber(copy.min, 0);
        if (copy.max !== undefined) copy.max = coerceDynamicNumber(copy.max, 100);
        if (copy.unit !== undefined) copy.unit = coerceDynamicString(copy.unit, "%");
        if (copy.caption !== undefined) copy.caption = coerceDynamicString(copy.caption, "");
        const tone = normalizeTone(copy.tone ?? copy.variant);
        if (tone) copy.tone = tone;
        else delete copy.tone;
        break;
      }

      case "SegmentedBar": {
        if (copy.label !== undefined || copy.title !== undefined) copy.label = coerceDynamicString(copy.label ?? copy.title, "");
        if (copy.unit !== undefined) copy.unit = coerceDynamicString(copy.unit, "");
        const rawParts = Array.isArray(copy.parts) ? copy.parts.slice(0, 12) : [];
        copy.parts = rawParts.map((p: unknown, idx: number) => {
          if (isRecord(p)) {
            const tone = normalizeTone(p.tone);
            const val = Number(unwrapLiteral(p.value));
            return {
              label: String(p.label ?? p.name ?? `항목 ${idx + 1}`).slice(0, 80),
              value: Number.isFinite(val) && val >= 0 ? val : 0,
              ...(tone ? { tone } : {}),
            };
          }
          return { label: `항목 ${idx + 1}`, value: 0 };
        });
        break;
      }

      case "Callout": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        copy.text = coerceDynamicString(copy.text ?? copy.body ?? copy.content ?? copy.message ?? "", "");
        const tone = normalizeTone(copy.tone ?? copy.variant ?? copy.severity);
        if (tone) copy.tone = tone;
        else delete copy.tone;
        break;
      }

      case "Accordion": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const rawItems = Array.isArray(copy.items) ? copy.items.slice(0, 30) : [];
        copy.items = rawItems.map((it: unknown, idx: number) => {
          if (isRecord(it)) {
            return {
              title: String(it.title ?? it.label ?? `항목 ${idx + 1}`).slice(0, 160),
              body: String(it.body ?? it.text ?? it.content ?? "").slice(0, 8000),
              ...(it.open === true ? { open: true } : {}),
              ...(typeof it.badge === "string" && it.badge ? { badge: it.badge.slice(0, 40) } : {}),
            };
          }
          return { title: `항목 ${idx + 1}`, body: String(it ?? "").slice(0, 8000) };
        });
        break;
      }

      case "CodeBlock": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        if (copy.language !== undefined || copy.lang !== undefined) {
          copy.language = coerceDynamicString(copy.language ?? copy.lang, "");
        }
        const rawCode = unwrapLiteral(copy.code ?? copy.text ?? copy.content ?? "");
        copy.code = typeof rawCode === "string" ? rawCode.slice(0, 40_000) : JSON.stringify(rawCode ?? "", null, 2).slice(0, 40_000);
        break;
      }

      case "Timeline": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const rawItems = Array.isArray(copy.items) ? copy.items.slice(0, 50) : [];
        copy.items = rawItems.map((it: unknown, idx: number) => {
          if (isRecord(it)) {
            const tone = normalizeTone(it.tone);
            return {
              title: String(it.title ?? it.label ?? `단계 ${idx + 1}`).slice(0, 160),
              ...(typeof it.time === "string" && it.time ? { time: it.time.slice(0, 60) } : {}),
              ...(typeof it.detail === "string" && it.detail ? { detail: it.detail.slice(0, 400) } : {}),
              ...(tone ? { tone } : {}),
            };
          }
          return { title: String(it ?? `단계 ${idx + 1}`).slice(0, 160) };
        });
        break;
      }

      case "Comparison": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        copy.leftLabel = coerceDynamicString(copy.leftLabel ?? copy.left ?? "항목 A", "항목 A");
        copy.rightLabel = coerceDynamicString(copy.rightLabel ?? copy.right ?? "항목 B", "항목 B");
        const rawRows = Array.isArray(copy.rows) ? copy.rows.slice(0, 40) : [];
        const winners = new Set(["left", "right", "tie"]);
        copy.rows = rawRows.map((row: unknown, idx: number) => {
          if (isRecord(row)) {
            const w = typeof row.winner === "string" && winners.has(row.winner) ? row.winner : undefined;
            return {
              criterion: String(row.criterion ?? row.label ?? row.name ?? `기준 ${idx + 1}`).slice(0, 120),
              left: String(row.left ?? "").slice(0, 400),
              right: String(row.right ?? "").slice(0, 400),
              ...(w ? { winner: w } : {}),
            };
          }
          return { criterion: `기준 ${idx + 1}`, left: "", right: "" };
        });
        break;
      }

      case "Checklist": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const rawItems = Array.isArray(copy.items) ? copy.items.slice(0, 50) : [];
        copy.items = rawItems.map((it: unknown, idx: number) => {
          if (typeof it === "string") return { label: it.slice(0, 200), checked: false };
          if (isRecord(it)) {
            return {
              ...(typeof it.id === "string" && it.id ? { id: it.id.slice(0, 60) } : {}),
              label: String(it.label ?? it.title ?? `항목 ${idx + 1}`).slice(0, 200),
              ...(typeof it.detail === "string" && it.detail ? { detail: it.detail.slice(0, 300) } : {}),
              checked: it.checked === true,
            };
          }
          return { label: `항목 ${idx + 1}`, checked: false };
        });
        break;
      }

      case "FollowUpChips": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const rawPrompts = Array.isArray(copy.prompts) ? copy.prompts.slice(0, 12) : [];
        copy.prompts = rawPrompts
          .map((p: unknown) => {
            if (typeof p === "string") return p.trim().slice(0, 240);
            if (isRecord(p)) {
              const label = String(p.label ?? p.prompt ?? "").trim().slice(0, 120);
              const prompt = String(p.prompt ?? p.label ?? "").trim().slice(0, 400);
              if (!label || !prompt) return null;
              return {
                label,
                prompt,
                ...(p.mode === "draft" ? { mode: "draft" } : {}),
              };
            }
            return null;
          })
          .filter(Boolean);
        break;
      }

      case "ActionBar": {
        const validKinds = new Set(["copy", "export", "draft", "focusTab", "highlightElement"]);
        const rawActions = Array.isArray(copy.actions) ? copy.actions.slice(0, 8) : [];
        copy.actions = rawActions
          .map((act: unknown) => {
            if (!isRecord(act)) return null;
            const kind = typeof act.kind === "string" && validKinds.has(act.kind) ? act.kind : null;
            const label = String(act.label ?? "").trim().slice(0, 80);
            if (!kind || !label) return null;
            return {
              label,
              kind,
              ...(typeof act.text === "string" ? { text: act.text.slice(0, 20_000) } : {}),
              ...(typeof act.filename === "string" ? { filename: act.filename.slice(0, 120) } : {}),
              ...(typeof act.mime === "string" ? { mime: act.mime.slice(0, 80) } : {}),
              ...(typeof act.tabId === "number" && Number.isInteger(act.tabId) && act.tabId > 0 ? { tabId: act.tabId } : {}),
              ...(typeof act.ref === "string" ? { ref: act.ref.slice(0, 80) } : {}),
              ...(typeof act.query === "string" ? { query: act.query.slice(0, 200) } : {}),
              ...(act.variant === "primary" ? { variant: "primary" } : {}),
            };
          })
          .filter(Boolean);
        break;
      }

      case "ElementLink": {
        copy.label = coerceDynamicString(copy.label ?? copy.title ?? "요소 보기", "요소 보기");
        if (copy.subtitle !== undefined) copy.subtitle = coerceDynamicString(copy.subtitle, "");
        if (copy.tabId !== undefined) {
          const n = coerceDynamicNumber(copy.tabId, NaN);
          if (typeof n === "number" && Number.isInteger(n) && n > 0) copy.tabId = n;
          else delete copy.tabId;
        }
        if (typeof copy.ref === "string") copy.ref = copy.ref.slice(0, 80);
        else delete copy.ref;
        if (typeof copy.query === "string") copy.query = copy.query.slice(0, 200);
        else delete copy.query;
        if (typeof copy.url === "string" && !isSafeHttpOrRasterImageUrl(copy.url, false)) {
          warnings.push("안전하지 않은 URL이 ElementLink에서 제거되었습니다.");
          delete copy.url;
        }
        break;
      }

      case "ScreenshotCompare": {
        if (copy.title !== undefined) copy.title = coerceDynamicString(copy.title, "");
        const cleanFrame = (frame: unknown) => {
          if (!isRecord(frame) || typeof frame.src !== "string") return undefined;
          const src = frame.src.trim();
          if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(src)) {
            warnings.push("ScreenshotCompare에서 안전하지 않거나 원격인 이미지 URL을 제외했습니다.");
            return undefined;
          }
          return {
            src,
            ...(typeof frame.label === "string" && frame.label ? { label: frame.label.slice(0, 80) } : {}),
          };
        };
        if (copy.before !== undefined) {
          const b = cleanFrame(copy.before);
          if (b) copy.before = b; else delete copy.before;
        }
        if (copy.after !== undefined) {
          const a = cleanFrame(copy.after);
          if (a) copy.after = a; else delete copy.after;
        }
        if (Array.isArray(copy.frames)) {
          copy.frames = copy.frames.slice(0, 12).map(cleanFrame).filter(Boolean);
        } else {
          delete copy.frames;
        }
        break;
      }

      default:
        break;
    }

    // 3. Strict key whitelisting for standard v1.0 components so harmless extra LLM props never fail `.strict()`.
    const compName = String(copy.component ?? "");
    const allowed = STRICT_ALLOWED_KEYS[compName];
    if (allowed) {
      if (copy.weight !== undefined && (typeof copy.weight !== "number" || !Number.isFinite(copy.weight))) {
        delete copy.weight;
      }
      if ("@checks" in copy && !CHECKABLE_COMPONENTS.has(compName)) {
        delete copy["@checks"];
      }
      for (const key of Object.keys(copy)) {
        if (!ENVELOPE_KEYS.has(key) && !allowed.has(key)) {
          delete copy[key];
        }
      }
    } else {
      delete copy._headingPrefix;
    }

    pushComponent(copy);
    return rawId;
  };

  for (const item of rawComponents) {
    if (!isRecord(item)) continue;
    ingestComponent(item, 0);
  }

  if (truncatedByCount) {
    warnings.push(`컴포넌트 수가 상한(${MAX_COMPONENTS_PER_SURFACE}개)을 넘어 일부를 생략했습니다.`);
  }

  // Deduplicate duplicate raw IDs (keep last definition) so validateComponentsBatch never throws Duplicate component ID.
  const dedupedByRawId = new Map<string, Record<string, unknown>>();
  for (const comp of collected) {
    if (typeof comp.id === "string") {
      dedupedByRawId.set(comp.id, comp);
    }
  }
  let deduped = Array.from(dedupedByRawId.values());

  // Determine if a single unambiguous top-level component should become "root".
  if (ensureRoot && deduped.length > 0 && !deduped.some(c => c.id === "root")) {
    const targetHint = preferredRootId || surfaceChildRef;
    const hinted = targetHint ? deduped.find(c => c.id === targetHint) : undefined;
    if (hinted) {
      hinted.id = "root";
    } else {
      const referenced = new Set<string>();
      for (const item of deduped) {
        if (typeof item.child === "string") referenced.add(item.child);
        if (typeof item.trigger === "string") referenced.add(item.trigger);
        if (typeof item.content === "string") referenced.add(item.content);
        if (Array.isArray(item.children)) {
          for (const child of item.children) {
            if (typeof child === "string") referenced.add(child);
          }
        } else if (isRecord(item.children) && typeof item.children.componentId === "string") {
          referenced.add(item.children.componentId);
        }
        if (Array.isArray(item.tabs)) {
          for (const tab of item.tabs) {
            if (isRecord(tab) && typeof tab.child === "string") referenced.add(tab.child);
          }
        }
      }
      const topLevel = deduped.filter(c => typeof c.id === "string" && !referenced.has(c.id));
      if (topLevel.length === 1 && topLevel[0]) {
        topLevel[0].id = "root";
      } else if (topLevel.length > 1) {
        // An implicit wrapper consumes a component slot too. Only remove
        // unreferenced top-level entries so existing edges never dangle.
        const room = Math.min(MAX_CHILDREN, topLevel.length - Number(deduped.length >= MAX_COMPONENTS_PER_SURFACE));
        if (room < topLevel.length) {
          const omitted = new Set(topLevel.slice(room));
          deduped = deduped.filter(item => !omitted.has(item));
          warnings.push("루트 카드의 표시 한도를 넘어 일부 항목을 생략했습니다.");
        }
        deduped.unshift({
          id: "root",
          component: "Column",
          children: topLevel.slice(0, room).map(c => String(c.id)),
        });
      }
    }
  }

  // Pass 2: Normalize all component IDs & references to valid UAX #31 identifiers.
  for (const comp of deduped) {
    if (typeof comp.id === "string") {
      comp.id = mapId(idReg, comp.id);
    }
  }
  for (const comp of deduped) {
    if (typeof comp.child === "string") comp.child = mapId(idReg, comp.child);
    if (typeof comp.trigger === "string") comp.trigger = mapId(idReg, comp.trigger);
    if (typeof comp.content === "string") comp.content = mapId(idReg, comp.content);
    if (Array.isArray(comp.children)) {
      comp.children = comp.children.map(c => (typeof c === "string" ? mapId(idReg, c) : c));
    } else if (isRecord(comp.children) && typeof comp.children.componentId === "string") {
      comp.children = { ...comp.children, componentId: mapId(idReg, comp.children.componentId) };
    }
    if (Array.isArray(comp.tabs)) {
      comp.tabs = comp.tabs.map(tab =>
        isRecord(tab) && typeof tab.child === "string" ? { ...tab, child: mapId(idReg, tab.child) } : tab,
      );
    }
  }

  return deduped;
}
