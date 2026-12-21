import { createContext, useContext, useEffect, useState } from "react";
import { z } from "zod";
import { createComponentImplementation, useA2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { Catalog, type ComponentApi } from "@a2ui/web_core/catalog";
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import {
  A2uiButton,
  A2uiCard,
  A2uiCheckBox,
  A2uiChoicePicker,
  A2uiColumn,
  A2uiDateTimeInput,
  A2uiDivider,
  A2uiIcon,
  A2uiList,
  A2uiModal,
  A2uiRow,
  A2uiSlider,
  A2uiTabs,
  A2uiText,
  BASIC_FUNCTIONS,
  BasicCatalogThemeSchema,
  ImageApi,
  TextFieldApi,
} from "@a2ui/web_core/catalogs/basic/v1";
import { basicCatalog as v09BasicCatalog } from "@a2ui/web_core/v0_9/basic_catalog";
import { ImagePreview, InteractiveTable } from "../RichResultViewers";
import { AlertIcon, CheckIcon, ExternalIcon, TabIcon } from "../Icons";
import { safeLink } from "../safe-link";
import { ArtifactCard } from "../ArtifactCard";
import { isSafeRasterDataUrl } from "./action";
import { AGENT_BROWSER_CATALOG_ID } from "./parser";
import { ChartWidget, GaugeWidget, SegmentedBarWidget, type WidgetTone } from "./widgets/Charts";
import {
  AccordionWidget,
  CalloutWidget,
  ChecklistWidget,
  CodeBlockWidget,
  ComparisonWidget,
  TimelineWidget,
} from "./widgets/DocWidgets";
import {
  ActionBarWidget,
  ElementLinkWidget,
  FollowUpChipsWidget,
  ScreenshotCompareWidget,
} from "./widgets/InteractiveWidgets";
export { ArtifactCard };

export type A2uiPanelActions = {
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
};

export const A2uiPanelActionsContext = createContext<A2uiPanelActions>({});

const ToneSchema = z.enum(["neutral", "accent", "ai", "success", "warning", "danger"]).optional();

/**
 * Hardened Image replacement:
 * - Never auto-fetches remote http(s) URLs in <img> (prevents prompt-injection data exfiltration).
 * - Inline raster data:image/(png|jpeg|webp|gif);base64 URLs render with clickable lightbox.
 * - Remote http(s) image URLs render as safe clickable links (matching SafeMarkdown).
 * - Blocks data:image/svg+xml, javascript:, file:, chrome:.
 */
function buildSafeImageComponent<Api extends ComponentApi>(api: Api): ReactCatalogComponent {
  return createComponentImplementation(api, ({ props }) => {
    const rawUrl = typeof (props as { url?: unknown }).url === "string" ? (props as { url: string }).url.trim() : "";
    const alt = typeof (props as { description?: unknown }).description === "string" && (props as { description: string }).description.trim()
      ? (props as { description: string }).description.trim()
      : "이미지";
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
  });
}

/**
 * Hardened TextField replacement:
 * - Never renders <input type="password"> even if "obscured" arrives via dynamic binding or v0.9 catalog.
 * - Full two-way binding + validation errors + light-DOM Catppuccin styling.
 */
function buildSafeTextFieldComponent<Api extends ComponentApi>(api: Api): ReactCatalogComponent {
  return createComponentImplementation(api, ({ props, accessibilityRef, validationErrorsRef }) => {
    const p = props as {
      label?: string;
      value?: string;
      setValue?: (next: string) => void;
      placeholder?: string;
      variant?: string;
      validationErrors?: string[];
    };
    const variant = p.variant === "longText" ? "longText" : p.variant === "number" ? "number" : "shortText";
    const [localValue, setLocalValue] = useState(p.value ?? "");
    useEffect(() => {
      setLocalValue(p.value ?? "");
    }, [p.value]);
    const value = p.setValue ? (p.value ?? "") : localValue;
    const handleChange = (next: string) => {
      if (p.setValue) p.setValue(next);
      else setLocalValue(next);
    };
    return (
      <label className="a2ui-field">
        {p.label && <span className="a2ui-field-label">{p.label}</span>}
        {variant === "longText" ? (
          <textarea
            ref={accessibilityRef as ((el: HTMLTextAreaElement | null) => void) | undefined}
            className="a2ui-field-input"
            value={value}
            placeholder={p.placeholder}
            rows={3}
            onChange={e => handleChange(e.target.value)}
          />
        ) : (
          <input
            ref={accessibilityRef as ((el: HTMLInputElement | null) => void) | undefined}
            className="a2ui-field-input"
            type={variant === "number" ? "number" : "text"}
            value={value}
            placeholder={p.placeholder}
            onChange={e => handleChange(e.target.value)}
          />
        )}
        {p.validationErrors && p.validationErrors.length > 0 && (
          <small ref={validationErrorsRef as ((el: HTMLElement | null) => void) | undefined} className="a2ui-field-error" role="alert">
            {p.validationErrors.join(" ")}
          </small>
        )}
      </label>
    );
  });
}

type ModalElementBase = new () => HTMLElement & {
  openModal(): void;
  closeModal(): void;
  updated(changed: Map<PropertyKey, unknown>): void;
};

const TRIGGER_FOCUSABLE = "a2ui-basic-button, button, a[href], input, select, textarea";

/**
 * Builds a hardened Modal component (native `<dialog>` opened with `showModal()`) with the panel's fixes:
 * - The trigger only opens the modal. A Button used as the trigger must carry an action in v1.0; sending it would
 *   start an agent turn every time the user opens the modal.
 * - Closing with × or the backdrop goes through `dialog.close()`, as Escape does, so focus returns to the trigger
 *   instead of falling to `<body>` when the library removes the open dialog.
 * - A trigger without a focusable element of its own (a Text) becomes a keyboard-reachable button.
 * Distinct tag names keep v1.0 and v0.9 custom elements apart from the library's `a2ui-modal`.
 */
function buildPanelModalComponent<T extends { element: unknown; tagName: string }>(
  baseModal: T,
  tagName: string,
): T {
  class HardenedModalElement extends (baseModal.element as unknown as ModalElementBase) {
    static readonly tagName = tagName;

    private ownPart<E extends Element>(selector: string): E | null {
      return this.querySelector<E>(`:scope > .a2ui-modal-wrapper > ${selector}`);
    }

    override closeModal(): void {
      const dialog = this.ownPart<HTMLDialogElement>("dialog");
      // `close()` fires `close`, whose handler calls back here once the dialog is no longer open.
      if (dialog?.open && typeof dialog.close === "function") {
        dialog.close();
        return;
      }
      super.closeModal();
    }

    override updated(changed: Map<PropertyKey, unknown>): void {
      super.updated(changed);
      const trigger = this.ownPart<HTMLElement>(".a2ui-modal-trigger");
      if (!trigger) return;
      if (!trigger.dataset.panelTrigger) {
        trigger.dataset.panelTrigger = "1";
        trigger.addEventListener("click", event => {
          event.stopPropagation();
          this.openModal();
        }, { capture: true });
        trigger.addEventListener("keydown", event => {
          if (event.target !== trigger || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          this.openModal();
        });
      }
      if (trigger.querySelector(TRIGGER_FOCUSABLE)) {
        trigger.removeAttribute("tabindex");
        trigger.removeAttribute("role");
        trigger.removeAttribute("aria-haspopup");
      } else {
        trigger.tabIndex = 0;
        trigger.setAttribute("role", "button");
        trigger.setAttribute("aria-haspopup", "dialog");
      }
    }
  }
  return { ...baseModal, tagName: HardenedModalElement.tagName, element: HardenedModalElement };
}

export const PanelModal = buildPanelModalComponent(A2uiModal, "agent-browser-a2ui-modal");

export const SafeImageComponent = buildSafeImageComponent(ImageApi);
export const SafeTextFieldComponent = buildSafeTextFieldComponent(TextFieldApi);

// 1. StatCard: KPI metric tile for AI summaries & dashboards
export const StatCardApi = {
  name: "StatCard",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    value: CommonSchemas.DynamicString,
    delta: CommonSchemas.DynamicString.optional(),
    caption: CommonSchemas.DynamicString.optional(),
    tone: ToneSchema,
  }),
};

export const StatCardComponent = createComponentImplementation(StatCardApi, ({ props }) => {
  const tone = props.tone ?? "neutral";
  return (
    <div className={`a2ui-stat-card tone-${tone}`}>
      <span className="a2ui-stat-label">{props.label}</span>
      <div className="a2ui-stat-row">
        <strong className="a2ui-stat-value">{props.value}</strong>
        {props.delta && <span className={`a2ui-badge tone-${tone}`}>{props.delta}</span>}
      </div>
      {props.caption && <small className="a2ui-stat-caption">{props.caption}</small>}
    </div>
  );
});

// 2. Badge: compact semantic status pill
export const BadgeApi = {
  name: "Badge",
  schema: z.object({
    text: CommonSchemas.DynamicString,
    tone: ToneSchema,
  }),
};

export const BadgeComponent = createComponentImplementation(BadgeApi, ({ props }) => (
  <span className={`a2ui-badge tone-${props.tone ?? "neutral"}`}>{props.text}</span>
));

// 3. KeyValue: structured metadata key/value list
export const KeyValueApi = {
  name: "KeyValue",
  schema: z.object({
    items: z.array(
      z.object({
        label: CommonSchemas.DynamicString,
        value: CommonSchemas.DynamicString,
        mono: z.boolean().optional(),
      }),
    ),
  }),
};

export const KeyValueComponent = createComponentImplementation(KeyValueApi, ({ props }) => (
  <dl className="a2ui-kv">
    {(props.items ?? []).map((item, idx) => (
      <div className="a2ui-kv-row" key={idx}>
        <dt>{item.label}</dt>
        <dd className={item.mono ? "mono" : undefined}>{item.value}</dd>
      </div>
    ))}
  </dl>
));

function resolveContextBindings(
  raw: Record<string, unknown> | undefined,
  resolvePath: (path: string) => unknown,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const rec = value as Record<string, unknown>;
      if (typeof rec["@path"] === "string") {
        out[key] = resolvePath(rec["@path"]);
        continue;
      }
      if (typeof rec.path === "string") {
        out[key] = resolvePath(rec.path);
        continue;
      }
    }
    out[key] = value;
  }
  return out;
}

// 4. DataTable: interactive sortable/searchable/exportable table with optional row selection action
export const DataTableApi = {
  name: "DataTable",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    searchable: z.boolean().optional(),
    selectable: z.boolean().optional(),
    actionLabel: CommonSchemas.DynamicString.optional(),
    onSelectAction: CommonSchemas.Action.optional(),
  }),
};

export const DataTableComponent = createComponentImplementation(DataTableApi, ({ props, context }) => {
  const surface = useA2uiSurface();
  const stringRows = (props.rows ?? []).map(row => row.map(cell => (cell === null || cell === undefined ? "" : String(cell))));
  const handleRowAction = props.onSelectAction
    ? (selectedRows: string[][], cols: string[]) => {
        if (!surface) return;
        const rawAction = context.componentModel.properties.onSelectAction as
          | { event?: { name?: string; context?: Record<string, unknown> } }
          | undefined;
        const name = rawAction?.event?.name || "table_selection";
        const extraContext = resolveContextBindings(
          rawAction?.event?.context,
          path => surface.dataModel.get(path),
        );
        void surface.dispatchAction(
          {
            name,
            context: {
              ...extraContext,
              columns: cols,
              selectedRows,
              count: selectedRows.length,
            },
          },
          context.componentModel.id,
        );
      }
    : undefined;

  return (
    <InteractiveTable
      title={props.title}
      columns={props.columns}
      rows={stringRows}
      searchable={props.searchable ?? true}
      selectable={props.selectable ?? Boolean(props.onSelectAction)}
      actionLabel={props.actionLabel}
      onRowAction={handleRowAction}
    />
  );
});

// 5. TabLink: Chrome tab jumper or safe external HTTP(S) link
export const TabLinkApi = {
  name: "TabLink",
  schema: z.object({
    title: CommonSchemas.DynamicString,
    subtitle: CommonSchemas.DynamicString.optional(),
    tabId: CommonSchemas.DynamicNumber.optional(),
    url: CommonSchemas.DynamicString.optional(),
  }),
};

export const TabLinkComponent = createComponentImplementation(TabLinkApi, ({ props }) => {
  const safeHref = props.url ? safeLink(props.url) : undefined;
  const canJumpTab = typeof props.tabId === "number" && Number.isInteger(props.tabId) && props.tabId > 0 && typeof chrome !== "undefined" && !!chrome.tabs?.update;

  const activateTab = () => {
    if (!canJumpTab || typeof props.tabId !== "number") return;
    void chrome.tabs.get(props.tabId).then(tab => {
      if (tab.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
      return chrome.tabs.update(props.tabId!, { active: true });
    }).catch(() => {});
  };

  if (canJumpTab) {
    return (
      <button type="button" className="a2ui-tab-link" onClick={activateTab}>
        <TabIcon size={14} />
        <span className="a2ui-tab-link-text">
          <strong>{props.title}</strong>
          {props.subtitle && <small>{props.subtitle}</small>}
        </span>
        <span className="a2ui-tab-link-id">탭 #{props.tabId}</span>
      </button>
    );
  }

  if (safeHref) {
    return (
      <a className="a2ui-tab-link" href={safeHref} target="_blank" rel="noopener noreferrer">
        <ExternalIcon size={14} />
        <span className="a2ui-tab-link-text">
          <strong>{props.title}</strong>
          {props.subtitle && <small>{props.subtitle}</small>}
        </span>
      </a>
    );
  }

  return (
    <div className="a2ui-tab-link static">
      <TabIcon size={14} />
      <span className="a2ui-tab-link-text">
        <strong>{props.title}</strong>
        {props.subtitle && <small>{props.subtitle}</small>}
      </span>
    </div>
  );
});

// 6. ProgressBar: compact labeled progress meter
export const ProgressBarApi = {
  name: "ProgressBar",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    value: CommonSchemas.DynamicNumber,
    max: CommonSchemas.DynamicNumber.optional(),
    caption: CommonSchemas.DynamicString.optional(),
    tone: ToneSchema,
  }),
};

export const ProgressBarComponent = createComponentImplementation(ProgressBarApi, ({ props }) => {
  const max = typeof props.max === "number" && props.max > 0 ? props.max : 100;
  const pct = Math.max(0, Math.min(100, Math.round(((props.value ?? 0) / max) * 100)));
  const tone = props.tone ?? "accent";
  return (
    <div className={`a2ui-progress tone-${tone}`}>
      <div className="a2ui-progress-head">
        <span>{props.label}</span>
        <strong>{pct}%</strong>
      </div>
      <div className="a2ui-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={props.label}>
        <span className="a2ui-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      {props.caption && <small>{props.caption}</small>}
    </div>
  );
});

// 7. DiffPreview: safe bounded unified diff preview card (pure text, no HTML)
export const DiffPreviewApi = {
  name: "DiffPreview",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    file: CommonSchemas.DynamicString.optional(),
    additions: CommonSchemas.DynamicNumber.optional(),
    deletions: CommonSchemas.DynamicNumber.optional(),
    patch: CommonSchemas.DynamicString.optional(),
    before: CommonSchemas.DynamicString.optional(),
    after: CommonSchemas.DynamicString.optional(),
  }),
};

export const DiffPreviewComponent = createComponentImplementation(DiffPreviewApi, ({ props }) => {
  const rawPatch = typeof props.patch === "string" && props.patch
    ? props.patch
    : props.before !== undefined || props.after !== undefined
      ? [
          ...(typeof props.before === "string" ? props.before.split("\n").map(l => `- ${l}`) : []),
          ...(typeof props.after === "string" ? props.after.split("\n").map(l => `+ ${l}`) : []),
        ].join("\n")
      : "";
  const lines = rawPatch.slice(0, 30_000).split("\n").slice(0, 500);
  const heading = props.title || props.file || "변경 미리보기";
  return (
    <div className="a2ui-diff-card">
      <div className="a2ui-diff-head">
        <strong title={heading}>{heading}</strong>
        {(props.additions !== undefined || props.deletions !== undefined) && (
          <small className="a2ui-diff-stats">
            {props.additions !== undefined && <span className="diff-add">+{props.additions}</span>}
            {props.deletions !== undefined && <span className="diff-del">−{props.deletions}</span>}
          </small>
        )}
      </div>
      {rawPatch && (
        <pre className="a2ui-diff-body">
          {lines.map((line, i) => {
            const cls = line.startsWith("+") && !line.startsWith("+++")
              ? "diff-add"
              : line.startsWith("-") && !line.startsWith("---")
                ? "diff-del"
                : line.startsWith("@@")
                  ? "diff-hunk"
                  : undefined;
            return <span key={i} className={cls}>{line}{"\n"}</span>;
          })}
        </pre>
      )}
    </div>
  );
});

// 8. ArtifactEmbed: safe bounded artifact preview (inline text, inline raster image, or safe HTTP(S) link — never auto-fetches/iframes)
export const ArtifactEmbedApi = {
  name: "ArtifactEmbed",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    kind: CommonSchemas.DynamicString.optional(),
    mime: CommonSchemas.DynamicString.optional(),
    url: CommonSchemas.DynamicString.optional(),
    text: CommonSchemas.DynamicString.optional(),
    filename: CommonSchemas.DynamicString.optional(),
    caption: CommonSchemas.DynamicString.optional(),
  }),
};

export const ArtifactEmbedComponent = createComponentImplementation(ArtifactEmbedApi, ({ props }) => (
  <ArtifactCard
    title={props.title}
    kind={props.kind}
    url={props.url}
    text={props.text}
    filename={props.filename}
    caption={props.caption}
  />
));

// 9. StepList: compact visual step checklist / execution rail (bounded max 50 steps)
export const StepListApi = {
  name: "StepList",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    steps: z.array(z.object({
      label: z.string(),
      status: z.enum(["pending", "running", "completed", "error"]).optional(),
      detail: z.string().optional(),
    })).max(50),
  }),
};

export const StepListComponent = createComponentImplementation(StepListApi, ({ props }) => {
  const steps = Array.isArray(props.steps) ? props.steps.slice(0, 50) : [];
  return (
    <div className="a2ui-step-list">
      {props.title && <strong className="a2ui-step-list-title">{props.title}</strong>}
      <ol className="a2ui-steps">
        {steps.map((step, idx) => {
          const st = step.status ?? "pending";
          return (
            <li key={idx} className={`a2ui-step status-${st}`}>
              <span className="a2ui-step-icon" aria-hidden="true">
                {st === "completed" ? <CheckIcon size={11} /> : st === "error" ? <AlertIcon size={11} /> : st === "running" ? "●" : "○"}
              </span>
              <span className="a2ui-step-body">
                <strong>{step.label}</strong>
                {step.detail && <small className="muted">{step.detail}</small>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
});

// 10. Chart: pure SVG bar / line / pie / donut / sparkline chart
export const ChartApi = {
  name: "Chart",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    type: z.enum(["bar", "line", "pie", "donut", "sparkline"]).optional(),
    labels: z.array(z.string()).max(60),
    series: z.array(z.object({
      name: z.string(),
      values: z.array(z.number()).max(60),
      tone: ToneSchema,
    })).max(6),
    unit: CommonSchemas.DynamicString.optional(),
    caption: CommonSchemas.DynamicString.optional(),
  }),
};

export const ChartComponent = createComponentImplementation(ChartApi, ({ props }) => (
  <ChartWidget
    title={props.title}
    type={props.type ?? "bar"}
    labels={props.labels ?? []}
    series={props.series ?? []}
    unit={props.unit}
    caption={props.caption}
  />
));

// 11. Gauge: pure SVG semi-circle dial
export const GaugeApi = {
  name: "Gauge",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    value: CommonSchemas.DynamicNumber,
    min: CommonSchemas.DynamicNumber.optional(),
    max: CommonSchemas.DynamicNumber.optional(),
    unit: CommonSchemas.DynamicString.optional(),
    caption: CommonSchemas.DynamicString.optional(),
    tone: ToneSchema,
  }),
};

export const GaugeComponent = createComponentImplementation(GaugeApi, ({ props }) => (
  <GaugeWidget
    label={props.label}
    value={props.value ?? 0}
    min={props.min}
    max={props.max}
    unit={props.unit}
    caption={props.caption}
    tone={props.tone as WidgetTone | undefined}
  />
));

// 12. SegmentedBar: proportional stacked shares bar
export const SegmentedBarApi = {
  name: "SegmentedBar",
  schema: z.object({
    label: CommonSchemas.DynamicString.optional(),
    parts: z.array(z.object({
      label: z.string(),
      value: z.number(),
      tone: ToneSchema,
    })).max(12),
    unit: CommonSchemas.DynamicString.optional(),
  }),
};

export const SegmentedBarComponent = createComponentImplementation(SegmentedBarApi, ({ props }) => (
  <SegmentedBarWidget label={props.label} parts={props.parts ?? []} unit={props.unit} />
));

// 13. Callout: semantic highlight alert/note box
export const CalloutApi = {
  name: "Callout",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    text: CommonSchemas.DynamicString,
    tone: ToneSchema,
  }),
};

export const CalloutComponent = createComponentImplementation(CalloutApi, ({ props }) => (
  <CalloutWidget title={props.title} text={props.text} tone={props.tone as WidgetTone | undefined} />
));

// 14. Accordion: collapsible detail sections
export const AccordionApi = {
  name: "Accordion",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    items: z.array(z.object({
      title: z.string(),
      body: z.string(),
      open: z.boolean().optional(),
      badge: z.string().optional(),
    })).max(30),
  }),
};

export const AccordionComponent = createComponentImplementation(AccordionApi, ({ props }) => (
  <AccordionWidget title={props.title} items={props.items ?? []} />
));

// 15. CodeBlock: copyable, wrappable code snippet
export const CodeBlockApi = {
  name: "CodeBlock",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    code: CommonSchemas.DynamicString,
    language: CommonSchemas.DynamicString.optional(),
  }),
};

export const CodeBlockComponent = createComponentImplementation(CodeBlockApi, ({ props }) => (
  <CodeBlockWidget title={props.title} code={props.code} language={props.language} />
));

// 16. Timeline: chronological event list
export const TimelineApi = {
  name: "Timeline",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    items: z.array(z.object({
      time: z.string().optional(),
      title: z.string(),
      detail: z.string().optional(),
      tone: ToneSchema,
    })).max(50),
  }),
};

export const TimelineComponent = createComponentImplementation(TimelineApi, ({ props }) => (
  <TimelineWidget title={props.title} items={props.items ?? []} />
));

// 17. Comparison: structured side-by-side criterion comparison
export const ComparisonApi = {
  name: "Comparison",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    leftLabel: CommonSchemas.DynamicString,
    rightLabel: CommonSchemas.DynamicString,
    rows: z.array(z.object({
      criterion: z.string(),
      left: z.string(),
      right: z.string(),
      winner: z.enum(["left", "right", "tie"]).optional(),
    })).max(40),
  }),
};

export const ComparisonComponent = createComponentImplementation(ComparisonApi, ({ props }) => (
  <ComparisonWidget
    title={props.title}
    leftLabel={props.leftLabel}
    rightLabel={props.rightLabel}
    rows={props.rows ?? []}
  />
));

// 18. Checklist: interactive user-checkable list
export const ChecklistApi = {
  name: "Checklist",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    items: z.array(z.object({
      id: z.string().optional(),
      label: z.string(),
      detail: z.string().optional(),
      checked: z.boolean().optional(),
    })).max(50),
  }),
};

export const ChecklistComponent = createComponentImplementation(ChecklistApi, ({ props }) => (
  <ChecklistWidget title={props.title} items={props.items ?? []} />
));

// 19. FollowUpChips: clickable follow-up prompts (transparent prompt preview)
export const FollowUpChipsApi = {
  name: "FollowUpChips",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    prompts: z.array(z.union([
      z.string(),
      z.object({
        label: z.string(),
        prompt: z.string().optional(),
        mode: z.enum(["send", "draft"]).optional(),
      }),
    ])).max(12),
  }),
};

export const FollowUpChipsComponent = createComponentImplementation(FollowUpChipsApi, ({ props }) => {
  const { onSendPrompt, onDraftPrompt } = useContext(A2uiPanelActionsContext);
  return (
    <FollowUpChipsWidget
      title={props.title}
      prompts={props.prompts ?? []}
      onSendPrompt={onSendPrompt}
      onDraftPrompt={onDraftPrompt}
    />
  );
});

// 20. ActionBar: zero-roundtrip local client actions
export const ActionBarApi = {
  name: "ActionBar",
  schema: z.object({
    actions: z.array(z.object({
      label: z.string(),
      kind: z.enum(["copy", "export", "draft", "focusTab", "highlightElement"]),
      text: z.string().optional(),
      filename: z.string().optional(),
      mime: z.string().optional(),
      tabId: z.number().optional(),
      ref: z.string().optional(),
      query: z.string().optional(),
      variant: z.enum(["default", "primary"]).optional(),
    })).max(8),
  }),
};

export const ActionBarComponent = createComponentImplementation(ActionBarApi, ({ props }) => {
  const { onDraftPrompt } = useContext(A2uiPanelActionsContext);
  return <ActionBarWidget actions={props.actions ?? []} onDraftPrompt={onDraftPrompt} />;
});

// 21. ElementLink: read-only highlight & scroll to live page element
export const ElementLinkApi = {
  name: "ElementLink",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    subtitle: CommonSchemas.DynamicString.optional(),
    tabId: CommonSchemas.DynamicNumber.optional(),
    ref: z.string().optional(),
    query: z.string().optional(),
    url: CommonSchemas.DynamicString.optional(),
  }),
};

export const ElementLinkComponent = createComponentImplementation(ElementLinkApi, ({ props }) => (
  <ElementLinkWidget
    label={props.label}
    subtitle={props.subtitle}
    tabId={props.tabId}
    ref={props.ref}
    query={props.query}
    url={props.url}
  />
));

// 22. ScreenshotCompare: safe raster before/after wipe, toggle & filmstrip
const ShotFrameSchema = z.object({
  src: z.string(),
  label: z.string().optional(),
});

export const ScreenshotCompareApi = {
  name: "ScreenshotCompare",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    before: ShotFrameSchema.optional(),
    after: ShotFrameSchema.optional(),
    frames: z.array(ShotFrameSchema).max(12).optional(),
  }),
};

export const ScreenshotCompareComponent = createComponentImplementation(ScreenshotCompareApi, ({ props }) => (
  <ScreenshotCompareWidget
    title={props.title}
    before={props.before}
    after={props.after}
    frames={props.frames}
  />
));

const SAFE_BASIC_V1_COMPONENTS: ReactCatalogComponent[] = [
  A2uiText,
  SafeImageComponent,
  A2uiIcon,
  A2uiRow,
  A2uiColumn,
  A2uiList,
  A2uiCard,
  A2uiTabs,
  PanelModal,
  A2uiDivider,
  A2uiButton,
  SafeTextFieldComponent,
  A2uiCheckBox,
  A2uiChoicePicker,
  A2uiSlider,
  A2uiDateTimeInput,
];

const CUSTOM_COMPONENTS: ReactCatalogComponent[] = [
  StatCardComponent,
  BadgeComponent,
  KeyValueComponent,
  DataTableComponent,
  TabLinkComponent,
  ProgressBarComponent,
  DiffPreviewComponent,
  ArtifactEmbedComponent,
  StepListComponent,
  ChartComponent,
  GaugeComponent,
  SegmentedBarComponent,
  CalloutComponent,
  AccordionComponent,
  CodeBlockComponent,
  TimelineComponent,
  ComparisonComponent,
  ChecklistComponent,
  FollowUpChipsComponent,
  ActionBarComponent,
  ElementLinkComponent,
  ScreenshotCompareComponent,
];

/** Hardened v0.9 catalog: drops Video/AudioPlayer and replaces Image, TextField, and Modal with safe implementations. */
const BLOCKED_V09_COMPONENTS = new Set(["Image", "Video", "AudioPlayer", "TextField", "Modal"]);
const v09ImageApi = v09BasicCatalog.components.get("Image");
const v09TextFieldApi = v09BasicCatalog.components.get("TextField");
const v09ModalApi = v09BasicCatalog.components.get("Modal") as unknown as { element: unknown; tagName: string } | undefined;
const safeV09Components: ReactCatalogComponent[] = [
  ...Array.from(v09BasicCatalog.components.entries())
    .filter(([name]) => !BLOCKED_V09_COMPONENTS.has(name))
    .map(([, comp]) => comp as unknown as ReactCatalogComponent),
  ...(v09ImageApi ? [buildSafeImageComponent(v09ImageApi)] : []),
  ...(v09TextFieldApi ? [buildSafeTextFieldComponent(v09TextFieldApi)] : []),
  ...(v09ModalApi && typeof v09ModalApi.element === "function"
    ? [buildPanelModalComponent(v09ModalApi, "agent-browser-a2ui-modal-v09") as unknown as ReactCatalogComponent]
    : []),
];
export const safeV09Catalog = new Catalog<ReactCatalogComponent>(
  v09BasicCatalog.id,
  "0.9",
  safeV09Components,
  Array.from(v09BasicCatalog.functions.values()),
);

/** Primary AgentBrowser A2UI v1.0 catalog: safe standard components + browser-agent custom widgets. */
export const agentBrowserCatalog = new Catalog<ReactCatalogComponent>(
  AGENT_BROWSER_CATALOG_ID,
  "1.0",
  [...SAFE_BASIC_V1_COMPONENTS, ...CUSTOM_COMPONENTS],
  BASIC_FUNCTIONS,
  { themeSchema: BasicCatalogThemeSchema },
);

/** Standard v1.0 basic catalog alias so generic A2UI v1.0 payloads render cleanly too. */
export const standardV1Catalog = new Catalog<ReactCatalogComponent>(
  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  "1.0",
  [...SAFE_BASIC_V1_COMPONENTS, ...CUSTOM_COMPONENTS],
  BASIC_FUNCTIONS,
  { themeSchema: BasicCatalogThemeSchema },
);

/** All catalogs registered in MessageProcessor (AgentBrowser v1 + hardened standard v1.0 + hardened v0.9). */
export const A2UI_CATALOGS: Catalog<ComponentApi>[] = [
  agentBrowserCatalog as unknown as Catalog<ComponentApi>,
  standardV1Catalog as unknown as Catalog<ComponentApi>,
  safeV09Catalog as unknown as Catalog<ComponentApi>,
];
