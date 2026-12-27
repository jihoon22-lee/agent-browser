import { createElement, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ImagePreview } from "../RichResultViewers";
import { ExternalIcon } from "../Icons";
import { safeLink } from "../safe-link";
import { isSafeRasterDataUrl } from "./action";
import {
  extractBindingPath,
  isDynamicOf,
  MarkdownComponentContext,
  MAX_GLOBAL_DEPTH,
  resolveActionContext,
  resolveDynamicValue,
  SurfaceContext,
  type CatalogComponent,
  type ComponentRenderArgs,
  type SurfaceModel,
} from "./surface-runtime";

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

const JUSTIFY_MAP: Record<string, CSSProperties["justifyContent"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  spaceBetween: "space-between",
  spaceAround: "space-around",
  spaceEvenly: "space-evenly",
  stretch: "stretch",
};

const ALIGN_MAP: Record<string, CSSProperties["alignItems"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
};

function flexWeight(weight: unknown): CSSProperties {
  return typeof weight === "number" && Number.isFinite(weight) && weight > 0 ? { flex: `${weight} 1 0` } : {};
}

function validateChildrenSpec(raw: Record<string, unknown>): string[] {
  const ch = raw.children;
  if (ch === undefined) return [];
  if (Array.isArray(ch)) {
    if (!ch.every(x => typeof x === "string")) return ["children: Expected array of component IDs"];
    return [];
  }
  if (isRecord(ch)) {
    if (Array.isArray(ch.explicitList) && ch.explicitList.every(x => typeof x === "string")) return [];
    if (typeof ch.componentId === "string" && typeof ch.path === "string") return [];
    return ["children: Expected array or template object"];
  }
  return [`children: Expected array, received ${typeName(ch)}`];
}

function renderChildrenList(rawChildren: unknown, args: ComponentRenderArgs): ReactNode {
  if (Array.isArray(rawChildren)) {
    return rawChildren
      .filter((id): id is string => typeof id === "string")
      .map((id, idx) => <span key={`${id}_${idx}`} className="a2ui-child-slot">{args.renderChild(id)}</span>);
  }
  if (isRecord(rawChildren)) {
    if (Array.isArray(rawChildren.explicitList)) {
      return rawChildren.explicitList
        .filter((id): id is string => typeof id === "string")
        .map((id, idx) => <span key={`${id}_${idx}`} className="a2ui-child-slot">{args.renderChild(id)}</span>);
    }
    if (typeof rawChildren.componentId === "string" && typeof rawChildren.path === "string") {
      const list = args.surface.dataModel.get(rawChildren.path, args.scopePath);
      if (!Array.isArray(list)) return null;
      const base = rawChildren.path.startsWith("/")
        ? rawChildren.path.replace(/\/+$/, "")
        : `${args.scopePath === "/" ? "" : args.scopePath}/${rawChildren.path}`;
      return list.map((_item, idx) => (
        <span key={`${rawChildren.componentId}_${idx}`} className="a2ui-child-slot">
          {args.renderChild(rawChildren.componentId as string, `${base}/${idx}`)}
        </span>
      ));
    }
  }
  return null;
}

const ICON_GLYPHS: Record<string, string> = {
  accountCircle: "👤", add: "+", arrowBack: "←", arrowForward: "→", attachFile: "📎",
  calendarToday: "📅", call: "📞", camera: "📷", check: "✓", close: "×", delete: "🗑",
  download: "↓", edit: "✎", event: "📅", error: "⚠", fastForward: "⏩", favorite: "♥",
  favoriteOff: "♡", folder: "📁", help: "?", home: "⌂", info: "ℹ", locationOn: "📍",
  lock: "🔒", lockOpen: "🔓", mail: "✉", menu: "☰", moreVert: "⋮", moreHoriz: "⋯",
  notifications: "🔔", notificationsOff: "🔕", pause: "⏸", payment: "💳", person: "👤",
  phone: "📞", photo: "🖼", play: "▶", print: "🖨", refresh: "↻", rewind: "⏪",
  search: "🔍", send: "➤", settings: "⚙", share: "↗", shoppingCart: "🛒",
  skipNext: "⏭", skipPrevious: "⏮", star: "★", starHalf: "⯨", starOff: "☆", stop: "■",
  upload: "↑", visibility: "👁", visibilityOff: "🙈", volumeDown: "🔉", volumeMute: "🔇",
  volumeOff: "🔇", volumeUp: "🔊", warning: "⚠",
};

function TextView({ args }: { args: ComponentRenderArgs }) {
  const Markdown = useContext(MarkdownComponentContext);
  const resolved = args.resolveDynamic(args.rawProps.text);
  const text = resolved === undefined || resolved === null ? "" : String(resolved);
  const variant = typeof args.props.variant === "string" ? args.props.variant : undefined;
  const cls =
    variant === "caption"
      ? "a2ui-text a2ui-text-caption"
      : !variant || variant === "body"
        ? "a2ui-text a2ui-text-body"
        : "a2ui-text";
  return (
    <div className={cls} style={flexWeight(args.props.weight)}>
      {Markdown ? <Markdown markdown={text} /> : text}
    </div>
  );
}

function SafeImageView({ args }: { args: ComponentRenderArgs }) {
  const resolvedUrl = args.resolveDynamic(args.rawProps.url);
  const rawUrl = typeof resolvedUrl === "string" ? resolvedUrl.trim() : "";
  const resolvedDesc = args.resolveDynamic(args.rawProps.description);
  const alt = typeof resolvedDesc === "string" && resolvedDesc.trim() ? resolvedDesc.trim() : "이미지";
  if (!rawUrl) return null;
  if (isSafeRasterDataUrl(rawUrl)) {
    return <ImagePreview src={rawUrl} alt={alt} downloadName="a2ui-image.png" />;
  }
  const href = safeLink(rawUrl);
  if (href) {
    return (
      <a className="a2ui-tab-link" href={href} target="_blank" rel="noopener noreferrer">
        <ExternalIcon size={14} />
        <span className="a2ui-tab-link-text">
          <strong>{alt}</strong>
          <small>{href}</small>
        </span>
      </a>
    );
  }
  return null;
}

function SafeTextFieldView({ args }: { args: ComponentRenderArgs }) {
  const path = args.bindingPathOf("value");
  const resolvedVal = args.resolveDynamic(args.rawProps.value);
  const boundStr = resolvedVal === undefined || resolvedVal === null ? "" : String(resolvedVal);
  const label = typeof args.props.label === "string" ? args.props.label : undefined;
  const placeholder = typeof args.props.placeholder === "string" ? args.props.placeholder : undefined;
  const rawVariant = typeof args.props.variant === "string" ? args.props.variant : "shortText";
  const variant = rawVariant === "longText" ? "longText" : rawVariant === "number" ? "number" : "shortText";

  const [localValue, setLocalValue] = useState(boundStr);
  useEffect(() => { setLocalValue(boundStr); }, [boundStr]);
  const value = path ? boundStr : localValue;

  const handleChange = (next: string) => {
    if (path) args.surface.dataModel.set(path, next, args.scopePath);
    else setLocalValue(next);
  };

  return (
    <label className="a2ui-field" style={flexWeight(args.props.weight)}>
      {label && <span className="a2ui-field-label">{label}</span>}
      {variant === "longText" ? (
        <textarea
          className="a2ui-field-input"
          value={value}
          placeholder={placeholder}
          rows={3}
          onChange={e => handleChange(e.target.value)}
        />
      ) : (
        <input
          className="a2ui-field-input"
          type={variant === "number" ? "number" : "text"}
          value={value}
          placeholder={placeholder}
          onChange={e => handleChange(e.target.value)}
        />
      )}
    </label>
  );
}

function CheckBoxView({ args }: { args: ComponentRenderArgs }) {
  const path = args.bindingPathOf("value");
  const resolvedVal = args.resolveDynamic(args.rawProps.value);
  const boundBool = Boolean(resolvedVal);
  const label = typeof args.props.label === "string" ? args.props.label : "";
  const [localChecked, setLocalChecked] = useState(boundBool);
  useEffect(() => { setLocalChecked(boundBool); }, [boundBool]);
  const checked = path ? boundBool : localChecked;

  const handleChange = (next: boolean) => {
    if (path) args.surface.dataModel.set(path, next, args.scopePath);
    else setLocalChecked(next);
  };

  return (
    <label className="a2ui-checkbox" style={flexWeight(args.props.weight)}>
      <input type="checkbox" checked={checked} onChange={e => handleChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function ChoicePickerView({ args }: { args: ComponentRenderArgs }) {
  const path = args.bindingPathOf("value");
  const resolvedVal = args.resolveDynamic(args.rawProps.value);
  const initialSelected = Array.isArray(resolvedVal)
    ? resolvedVal.map(String)
    : typeof resolvedVal === "string" && resolvedVal
      ? [resolvedVal]
      : [];
  const [localSelected, setLocalSelected] = useState<string[]>(initialSelected);
  const [filter, setFilter] = useState("");
  useEffect(() => { setLocalSelected(initialSelected); }, [JSON.stringify(initialSelected)]);

  const selected = path ? initialSelected : localSelected;
  const multi = args.props.variant === "multipleSelection";
  const label = typeof args.props.label === "string" ? args.props.label : undefined;
  const filterable = args.props.filterable === true;
  const rawOptions = Array.isArray(args.rawProps.options) ? args.rawProps.options : [];
  const options = rawOptions
    .filter(isRecord)
    .map(opt => {
      const optLabel = args.resolveDynamic(opt.label);
      const val = typeof opt.value === "string" ? opt.value : String(opt.value ?? "");
      return { value: val, label: typeof optLabel === "string" ? optLabel : val };
    })
    .filter(opt => !filter.trim() || opt.label.toLowerCase().includes(filter.trim().toLowerCase()));

  const commit = (next: string[]) => {
    if (path) args.surface.dataModel.set(path, next, args.scopePath);
    else setLocalSelected(next);
  };

  const toggle = (val: string) => {
    if (multi) {
      commit(selected.includes(val) ? selected.filter(x => x !== val) : [...selected, val]);
    } else {
      commit([val]);
    }
  };

  return (
    <fieldset className="a2ui-choice-picker" style={flexWeight(args.props.weight)}>
      {label && <legend className="a2ui-field-label">{label}</legend>}
      {filterable && (
        <input
          type="search"
          className="a2ui-field-input"
          placeholder="옵션 필터…"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
      )}
      <div className="a2ui-choice-options">
        {options.map(opt => {
          const isChecked = selected.includes(opt.value);
          return (
            <label key={opt.value} className={`a2ui-choice-option${isChecked ? " selected" : ""}`}>
              <input
                type={multi ? "checkbox" : "radio"}
                name={multi ? undefined : `${args.surface.id}_${args.componentModel.id}`}
                checked={isChecked}
                onChange={() => toggle(opt.value)}
              />
              <span>{opt.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function SliderView({ args }: { args: ComponentRenderArgs }) {
  const path = args.bindingPathOf("value");
  const min = typeof args.props.min === "number" ? args.props.min : 0;
  const max = typeof args.props.max === "number" ? args.props.max : 100;
  const resolvedVal = Number(args.resolveDynamic(args.rawProps.value));
  const boundNum = Number.isFinite(resolvedVal) ? resolvedVal : min;
  const [localVal, setLocalVal] = useState(boundNum);
  useEffect(() => { setLocalVal(boundNum); }, [boundNum]);
  const value = path ? boundNum : localVal;
  const label = typeof args.props.label === "string" ? args.props.label : undefined;

  const handleChange = (next: number) => {
    if (path) args.surface.dataModel.set(path, next, args.scopePath);
    else setLocalVal(next);
  };

  return (
    <label className="a2ui-field" style={flexWeight(args.props.weight)}>
      {label && <span className="a2ui-field-label">{label} <strong>{value}</strong></span>}
      <input
        className="a2ui-slider"
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={e => handleChange(Number(e.target.value))}
      />
    </label>
  );
}

function DateTimeView({ args }: { args: ComponentRenderArgs }) {
  const path = args.bindingPathOf("value");
  const resolvedVal = args.resolveDynamic(args.rawProps.value);
  const boundStr = typeof resolvedVal === "string" ? resolvedVal : "";
  const [localVal, setLocalVal] = useState(boundStr);
  useEffect(() => { setLocalVal(boundStr); }, [boundStr]);
  const value = path ? boundStr : localVal;
  const enableDate = args.props.enableDate !== false;
  const enableTime = args.props.enableTime === true;
  const type = enableDate && enableTime ? "datetime-local" : enableTime ? "time" : "date";
  const label = typeof args.props.label === "string" ? args.props.label : undefined;

  const handleChange = (next: string) => {
    if (path) args.surface.dataModel.set(path, next, args.scopePath);
    else setLocalVal(next);
  };

  return (
    <label className="a2ui-field" style={flexWeight(args.props.weight)}>
      {label && <span className="a2ui-field-label">{label}</span>}
      <input
        className="a2ui-field-input"
        type={type}
        value={value}
        min={typeof args.props.min === "string" ? args.props.min : undefined}
        max={typeof args.props.max === "string" ? args.props.max : undefined}
        onChange={e => handleChange(e.target.value)}
      />
    </label>
  );
}

function TabsView({ args }: { args: ComponentRenderArgs }) {
  const rawTabs = Array.isArray(args.rawProps.tabs) ? args.rawProps.tabs.filter(isRecord) : [];
  const [active, setActive] = useState(0);
  const safeIdx = Math.min(active, Math.max(0, rawTabs.length - 1));
  const current = rawTabs[safeIdx];
  return (
    <div className="a2ui-tabs" style={flexWeight(args.props.weight)}>
      <div className="a2ui-tab-bar" role="tablist">
        {rawTabs.map((tab, idx) => {
          const title = String(args.resolveDynamic(tab.title) ?? `탭 ${idx + 1}`);
          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={idx === safeIdx}
              className={`a2ui-tab-btn${idx === safeIdx ? " active" : ""}`}
              onClick={() => setActive(idx)}
            >
              {title}
            </button>
          );
        })}
      </div>
      {current && typeof current.child === "string" && (
        <div className="a2ui-tab-panel" role="tabpanel">
          {args.renderChild(current.child)}
        </div>
      )}
    </div>
  );
}

const TRIGGER_FOCUSABLE = "a2ui-basic-button, button, a[href], input, select, textarea";
const FOCUSABLE_TRIGGER_TYPES = new Set(["Button", "TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput", "TabLink"]);

function triggerLooksFocusable(surface: SurfaceModel, triggerId: string, seen = new Set<string>()): boolean {
  if (!triggerId || seen.has(triggerId)) return false;
  seen.add(triggerId);
  const comp = surface.componentsModel.get(triggerId);
  if (!comp) return false;
  if (FOCUSABLE_TRIGGER_TYPES.has(comp.type)) return true;
  const child = comp.properties.child;
  if (typeof child === "string" && triggerLooksFocusable(surface, child, seen)) return true;
  if (Array.isArray(comp.properties.children)) {
    return comp.properties.children.some(c => typeof c === "string" && triggerLooksFocusable(surface, c, seen));
  }
  return false;
}

function PanelModalView({ args, tagName }: { args: ComponentRenderArgs; tagName: string }) {
  const triggerId = typeof args.rawProps.trigger === "string" ? args.rawProps.trigger : "";
  const contentId = typeof args.rawProps.content === "string" ? args.rawProps.content : "";
  const [open, setOpen] = useState(false);
  const [triggerHasFocusable, setTriggerHasFocusable] = useState(() => triggerLooksFocusable(args.surface, triggerId));
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    setTriggerHasFocusable(Boolean(el.querySelector(TRIGGER_FOCUSABLE)));
  }, [triggerId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute("open", "");
        }
      } else {
        dialog.setAttribute("open", "");
      }
    }
  }, [open]);

  const openModal = () => setOpen(true);
  const closeModal = () => {
    const dialog = dialogRef.current;
    if (dialog?.open && typeof dialog.close === "function") {
      try { dialog.close(); } catch { /* ignore */ }
    }
    setOpen(false);
    const focusTarget = triggerRef.current?.querySelector<HTMLElement>(TRIGGER_FOCUSABLE) ?? triggerRef.current;
    focusTarget?.focus?.();
  };

  return createElement(
    tagName,
    { style: flexWeight(args.props.weight) },
    <div className="a2ui-modal-wrapper">
      <div
        ref={triggerRef}
        className="a2ui-modal-trigger"
        tabIndex={triggerHasFocusable ? undefined : 0}
        role={triggerHasFocusable ? undefined : "button"}
        aria-haspopup={triggerHasFocusable ? undefined : "dialog"}
        onClickCapture={e => {
          e.stopPropagation();
          e.preventDefault();
          openModal();
        }}
        onKeyDown={e => {
          if (e.target !== triggerRef.current) return;
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          openModal();
        }}
      >
        {triggerId ? args.renderChild(triggerId) : null}
      </div>
      {open && (
        <dialog
          ref={dialogRef}
          className="a2ui-modal-dialog"
          onCancel={e => { e.preventDefault(); closeModal(); }}
          onClick={e => { if (e.target === dialogRef.current) closeModal(); }}
        >
          <div className="a2ui-modal-content">
            <button type="button" className="a2ui-modal-close" aria-label="Close" onClick={closeModal}>×</button>
            {contentId ? args.renderChild(contentId) : null}
          </div>
        </dialog>
      )}
    </div>,
  );
}

function ButtonView({ args }: { args: ComponentRenderArgs }) {
  const childId = typeof args.rawProps.child === "string" ? args.rawProps.child : "";
  const variant = typeof args.props.variant === "string" ? args.props.variant : "default";
  const handleClick = () => {
    const action = args.rawProps.action;
    if (!isRecord(action)) return;
    if (isRecord(action.event)) {
      const name = typeof action.event.name === "string" && action.event.name ? action.event.name : "action";
      const ctx = resolveActionContext(
        isRecord(action.event.context) ? action.event.context : undefined,
        args.surface.dataModel,
        args.scopePath,
      );
      args.surface.dispatchAction({ name, context: ctx }, args.componentModel.id);
      return;
    }
    if (isRecord(action.functionCall)) {
      const callName = typeof action.functionCall["@call"] === "string"
        ? action.functionCall["@call"]
        : typeof action.functionCall.call === "string"
          ? action.functionCall.call
          : "call";
      const fnArgs = resolveActionContext(
        isRecord(action.functionCall.args) ? action.functionCall.args : undefined,
        args.surface.dataModel,
        args.scopePath,
      );
      if (callName === "openUrl" && typeof fnArgs.url === "string") {
        const safe = safeLink(fnArgs.url);
        if (safe && typeof window !== "undefined") window.open(safe, "_blank", "noopener,noreferrer");
        return;
      }
      args.surface.dispatchAction({ name: callName, context: fnArgs }, args.componentModel.id);
    }
  };

  return createElement(
    "a2ui-basic-button",
    { style: flexWeight(args.props.weight) },
    <button
      type="button"
      className={`a2ui-button${variant === "primary" ? " primary" : variant === "borderless" ? " borderless" : ""}`}
      onClick={handleClick}
    >
      {childId ? args.renderChild(childId) : null}
    </button>,
  );
}

export function buildBasicComponents(modalTagName: string): CatalogComponent[] {
  return [
    {
      name: "Text",
      validate: (raw) => {
        if (!isDynamicOf(raw.text, "string")) return [`text: Expected string, received ${typeName(raw.text)}`];
        if (raw.variant !== undefined && raw.variant !== "body" && raw.variant !== "caption") {
          return [`variant: Invalid enum value '${String(raw.variant)}'`];
        }
        return [];
      },
      render: (args) => <TextView args={args} />,
    },
    {
      name: "Image",
      validate: (raw) => {
        if (raw.url !== undefined && !isDynamicOf(raw.url, "string")) {
          return [`url: Expected string, received ${typeName(raw.url)}`];
        }
        return [];
      },
      render: (args) => <SafeImageView args={args} />,
    },
    {
      name: "Icon",
      validate: (raw) => {
        if (!isDynamicOf(raw.name, "string")) return [`name: Expected string, received ${typeName(raw.name)}`];
        return [];
      },
      render: (args) => {
        const name = String(args.resolveDynamic(args.rawProps.name) ?? "info");
        return (
          <span className="a2ui-icon" aria-label={name} title={name} style={flexWeight(args.props.weight)}>
            {ICON_GLYPHS[name] ?? "●"}
          </span>
        );
      },
    },
    {
      name: "Row",
      validate: validateChildrenSpec,
      render: (args) => createElement(
        "a2ui-basic-row",
        {
          className: "a2ui-row",
          style: {
            display: "flex",
            flexDirection: "row",
            flexWrap: "wrap",
            gap: "8px",
            justifyContent: JUSTIFY_MAP[String(args.props.justify ?? "start")] ?? "flex-start",
            alignItems: ALIGN_MAP[String(args.props.align ?? "stretch")] ?? "stretch",
            ...flexWeight(args.props.weight),
          },
        },
        renderChildrenList(args.rawProps.children, args),
      ),
    },
    {
      name: "Column",
      validate: validateChildrenSpec,
      render: (args) => createElement(
        "a2ui-basic-column",
        {
          className: "a2ui-column",
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            justifyContent: JUSTIFY_MAP[String(args.props.justify ?? "start")] ?? "flex-start",
            alignItems: ALIGN_MAP[String(args.props.align ?? "stretch")] ?? "stretch",
            ...flexWeight(args.props.weight),
          },
        },
        renderChildrenList(args.rawProps.children, args),
      ),
    },
    {
      name: "List",
      validate: validateChildrenSpec,
      render: (args) => (
        <div
          className="a2ui-list"
          style={{
            display: "flex",
            flexDirection: args.props.direction === "horizontal" ? "row" : "column",
            gap: "6px",
            alignItems: ALIGN_MAP[String(args.props.align ?? "stretch")] ?? "stretch",
            ...flexWeight(args.props.weight),
          }}
        >
          {renderChildrenList(args.rawProps.children, args)}
        </div>
      ),
    },
    {
      name: "Card",
      validate: (raw) => (raw.child !== undefined && typeof raw.child !== "string" ? [`child: Expected string, received ${typeName(raw.child)}`] : []),
      render: (args) => (
        <div className="a2ui-card" style={flexWeight(args.props.weight)}>
          {typeof args.rawProps.child === "string" ? args.renderChild(args.rawProps.child) : null}
        </div>
      ),
    },
    {
      name: "Tabs",
      validate: (raw) => (!Array.isArray(raw.tabs) ? [`tabs: Expected array, received ${typeName(raw.tabs)}`] : []),
      render: (args) => <TabsView args={args} />,
    },
    {
      name: "Modal",
      tagName: modalTagName,
      validate: (raw) => {
        const errs: string[] = [];
        if (typeof raw.trigger !== "string") errs.push(`trigger: Expected string, received ${typeName(raw.trigger)}`);
        if (typeof raw.content !== "string") errs.push(`content: Expected string, received ${typeName(raw.content)}`);
        return errs;
      },
      render: (args) => <PanelModalView args={args} tagName={modalTagName} />,
    },
    {
      name: "Divider",
      render: (args) => (
        <hr
          className={`a2ui-divider${args.props.axis === "vertical" ? " vertical" : ""}`}
          style={flexWeight(args.props.weight)}
        />
      ),
    },
    {
      name: "Button",
      validate: (raw) => {
        const errs: string[] = [];
        if (typeof raw.child !== "string") errs.push(`child: Expected string, received ${typeName(raw.child)}`);
        if (raw.action !== undefined && !isRecord(raw.action)) {
          errs.push(`action: Expected object, received ${typeName(raw.action)}`);
        }
        return errs;
      },
      render: (args) => <ButtonView args={args} />,
    },
    {
      name: "TextField",
      validate: (raw) => {
        const errs: string[] = [];
        if (raw.label !== undefined && !isDynamicOf(raw.label, "string")) errs.push(`label: Expected string, received ${typeName(raw.label)}`);
        if (raw.value !== undefined && !isDynamicOf(raw.value, "string")) errs.push(`value: Expected string, received ${typeName(raw.value)}`);
        return errs;
      },
      render: (args) => <SafeTextFieldView args={args} />,
    },
    {
      name: "CheckBox",
      validate: (raw) => {
        const errs: string[] = [];
        if (raw.label !== undefined && !isDynamicOf(raw.label, "string")) errs.push(`label: Expected string, received ${typeName(raw.label)}`);
        if (raw.value !== undefined && !isDynamicOf(raw.value, "boolean")) errs.push(`value: Expected boolean, received ${typeName(raw.value)}`);
        return errs;
      },
      render: (args) => <CheckBoxView args={args} />,
    },
    {
      name: "ChoicePicker",
      validate: (raw) => (!Array.isArray(raw.options) ? [`options: Expected array, received ${typeName(raw.options)}`] : []),
      render: (args) => <ChoicePickerView args={args} />,
    },
    {
      name: "Slider",
      validate: (raw) => {
        const errs: string[] = [];
        if (raw.min !== undefined && typeof raw.min !== "number") errs.push(`min: Expected number, received ${typeName(raw.min)}`);
        if (raw.max !== undefined && typeof raw.max !== "number") errs.push(`max: Expected number, received ${typeName(raw.max)}`);
        return errs;
      },
      render: (args) => <SliderView args={args} />,
    },
    {
      name: "DateTimeInput",
      validate: (raw) => (raw.value !== undefined && !isDynamicOf(raw.value, "string") ? [`value: Expected string, received ${typeName(raw.value)}`] : []),
      render: (args) => <DateTimeView args={args} />,
    },
  ];
}

function SurfaceNode({
  surface,
  componentId,
  scopePath,
  ancestors,
  depth,
}: {
  surface: SurfaceModel;
  componentId: string;
  scopePath: string;
  ancestors: ReadonlySet<string>;
  depth: number;
}) {
  if (depth > MAX_GLOBAL_DEPTH || ancestors.has(componentId)) return null;
  const model = surface.componentsModel.get(componentId);
  if (!model) return null;
  const entry = surface.catalog.components.get(model.type);
  if (!entry) return null;

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(componentId);

  const resolveDynamic = (val: unknown) => resolveDynamicValue(val, surface.dataModel, scopePath);
  const resolvedProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(model.properties)) {
    if (k === "id" || k === "component" || k === "children" || k === "action" || k === "onSelectAction") {
      resolvedProps[k] = v;
    } else {
      resolvedProps[k] = resolveDynamic(v);
    }
  }

  const renderChild = (childId: string, childScope?: string): ReactNode => (
    <SurfaceNode
      surface={surface}
      componentId={childId}
      scopePath={childScope ?? scopePath}
      ancestors={nextAncestors}
      depth={depth + 1}
    />
  );

  return entry.render({
    props: resolvedProps,
    rawProps: model.properties,
    componentModel: model,
    surface,
    scopePath,
    renderChild,
    resolveDynamic,
    bindingPathOf: (propKey) => extractBindingPath(model.properties[propKey]),
  });
}

export function A2uiSurface({ surface }: { surface: SurfaceModel }) {
  const [, setTick] = useState(0);
  useEffect(() => surface.dataModel.subscribe(() => setTick(t => t + 1)), [surface]);
  return (
    <SurfaceContext.Provider value={surface}>
      <SurfaceNode
        surface={surface}
        componentId="root"
        scopePath="/"
        ancestors={new Set()}
        depth={0}
      />
    </SurfaceContext.Provider>
  );
}
