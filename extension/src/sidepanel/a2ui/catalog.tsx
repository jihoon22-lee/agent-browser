import { createContext, useContext } from "react";
import { InteractiveTable } from "../RichResultViewers";
import { AlertIcon, CheckIcon, ExternalIcon, TabIcon } from "../Icons";
import { safeLink } from "../safe-link";
import { ArtifactCard } from "../ArtifactCard";
import { AGENT_BROWSER_CATALOG_ID } from "./action";
import { STANDARD_V1_CATALOG_ID, V09_BASIC_CATALOG_ID } from "./constants";
import { buildBasicComponents } from "./basic-components";
import {
  Catalog,
  isDynamicOf,
  resolveActionContext,
  useA2uiSurface,
  type CatalogComponent,
  type ComponentRenderArgs,
} from "./surface-runtime";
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

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function asStr(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

function asOptStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function asOptNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asTone(v: unknown): WidgetTone | undefined {
  return v === "neutral" || v === "accent" || v === "ai" || v === "success" || v === "warning" || v === "danger"
    ? v
    : undefined;
}

function DataTableView({ args }: { args: ComponentRenderArgs }) {
  const surface = useA2uiSurface() ?? args.surface;
  const columns = Array.isArray(args.props.columns) ? args.props.columns.map(String) : [];
  const rawRows = Array.isArray(args.props.rows) ? args.props.rows : [];
  const stringRows = rawRows.map(row =>
    Array.isArray(row) ? row.map(cell => (cell === null || cell === undefined ? "" : String(cell))) : [],
  );
  const rawAction = args.rawProps.onSelectAction as
    | { event?: { name?: string; context?: Record<string, unknown> } }
    | undefined;

  const handleRowAction = rawAction
    ? (selectedRows: string[][], cols: string[]) => {
        const name = rawAction?.event?.name || "table_selection";
        const extraContext = resolveActionContext(rawAction?.event?.context, surface.dataModel, args.scopePath);
        surface.dispatchAction(
          {
            name,
            context: {
              ...extraContext,
              columns: cols,
              selectedRows,
              count: selectedRows.length,
            },
          },
          args.componentModel.id,
        );
      }
    : undefined;

  return (
    <InteractiveTable
      title={asOptStr(args.props.title)}
      columns={columns}
      rows={stringRows}
      searchable={typeof args.props.searchable === "boolean" ? args.props.searchable : true}
      selectable={typeof args.props.selectable === "boolean" ? args.props.selectable : Boolean(rawAction)}
      actionLabel={asOptStr(args.props.actionLabel)}
      onRowAction={handleRowAction}
    />
  );
}

function FollowUpChipsView({ args }: { args: ComponentRenderArgs }) {
  const { onSendPrompt, onDraftPrompt } = useContext(A2uiPanelActionsContext);
  const prompts = Array.isArray(args.props.prompts) ? args.props.prompts : [];
  return (
    <FollowUpChipsWidget
      title={asOptStr(args.props.title)}
      prompts={prompts as Array<string | { label: string; prompt?: string; mode?: "send" | "draft" }>}
      onSendPrompt={onSendPrompt}
      onDraftPrompt={onDraftPrompt}
    />
  );
}

function ActionBarView({ args }: { args: ComponentRenderArgs }) {
  const { onDraftPrompt } = useContext(A2uiPanelActionsContext);
  const actions = Array.isArray(args.props.actions) ? args.props.actions : [];
  return (
    <ActionBarWidget
      actions={actions as Parameters<typeof ActionBarWidget>[0]["actions"]}
      onDraftPrompt={onDraftPrompt}
    />
  );
}

const CUSTOM_COMPONENTS: CatalogComponent[] = [
  {
    name: "StatCard",
    validate: (raw) => {
      const errs: string[] = [];
      if (!isDynamicOf(raw.label, "string")) errs.push("label: Expected string");
      if (!isDynamicOf(raw.value, "string")) errs.push("value: Expected string");
      return errs;
    },
    render: ({ props }) => {
      const tone = asTone(props.tone) ?? "neutral";
      return (
        <div className={`a2ui-stat-card tone-${tone}`}>
          <span className="a2ui-stat-label">{asStr(props.label)}</span>
          <div className="a2ui-stat-row">
            <strong className="a2ui-stat-value">{asStr(props.value)}</strong>
            {props.delta !== undefined && props.delta !== "" && (
              <span className={`a2ui-badge tone-${tone}`}>{asStr(props.delta)}</span>
            )}
          </div>
          {props.caption !== undefined && props.caption !== "" && (
            <small className="a2ui-stat-caption">{asStr(props.caption)}</small>
          )}
        </div>
      );
    },
  },
  {
    name: "Badge",
    validate: (raw) => (!isDynamicOf(raw.text, "string") ? ["text: Expected string"] : []),
    render: ({ props }) => (
      <span className={`a2ui-badge tone-${asTone(props.tone) ?? "neutral"}`}>{asStr(props.text)}</span>
    ),
  },
  {
    name: "KeyValue",
    validate: (raw) => (!Array.isArray(raw.items) ? ["items: Expected array"] : []),
    render: ({ rawProps, resolveDynamic }) => {
      const items = Array.isArray(rawProps.items) ? rawProps.items.filter(isRecord) : [];
      return (
        <dl className="a2ui-kv">
          {items.map((item, idx) => (
            <div className="a2ui-kv-row" key={idx}>
              <dt>{asStr(resolveDynamic(item.label))}</dt>
              <dd className={item.mono === true ? "mono" : undefined}>{asStr(resolveDynamic(item.value))}</dd>
            </div>
          ))}
        </dl>
      );
    },
  },
  {
    name: "DataTable",
    validate: (raw) => {
      const errs: string[] = [];
      if (!Array.isArray(raw.columns)) errs.push("columns: Expected array");
      if (!Array.isArray(raw.rows)) errs.push("rows: Expected array");
      return errs;
    },
    render: (args) => <DataTableView args={args} />,
  },
  {
    name: "TabLink",
    validate: (raw) => (!isDynamicOf(raw.title, "string") ? ["title: Expected string"] : []),
    render: ({ props }) => {
      const url = asOptStr(props.url);
      const safeHref = url ? safeLink(url) : undefined;
      const tabId = asOptNum(props.tabId);
      const canJumpTab =
        typeof tabId === "number" &&
        Number.isInteger(tabId) &&
        tabId > 0 &&
        typeof chrome !== "undefined" &&
        !!chrome.tabs?.update;

      const activateTab = () => {
        if (!canJumpTab || typeof tabId !== "number") return;
        void chrome.tabs.get(tabId).then(tab => {
          if (tab.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
          return chrome.tabs.update(tabId, { active: true });
        }).catch(() => {});
      };

      const title = asStr(props.title);
      const subtitle = asOptStr(props.subtitle);

      if (canJumpTab) {
        return (
          <button type="button" className="a2ui-tab-link" onClick={activateTab}>
            <TabIcon size={14} />
            <span className="a2ui-tab-link-text">
              <strong>{title}</strong>
              {subtitle && <small>{subtitle}</small>}
            </span>
            <span className="a2ui-tab-link-id">탭 #{tabId}</span>
          </button>
        );
      }
      if (safeHref) {
        return (
          <a className="a2ui-tab-link" href={safeHref} target="_blank" rel="noopener noreferrer">
            <ExternalIcon size={14} />
            <span className="a2ui-tab-link-text">
              <strong>{title}</strong>
              {subtitle && <small>{subtitle}</small>}
            </span>
          </a>
        );
      }
      return (
        <div className="a2ui-tab-link static">
          <TabIcon size={14} />
          <span className="a2ui-tab-link-text">
            <strong>{title}</strong>
            {subtitle && <small>{subtitle}</small>}
          </span>
        </div>
      );
    },
  },
  {
    name: "ProgressBar",
    validate: (raw) => {
      const errs: string[] = [];
      if (!isDynamicOf(raw.label, "string")) errs.push("label: Expected string");
      if (!isDynamicOf(raw.value, "number")) errs.push("value: Expected number");
      return errs;
    },
    render: ({ props }) => {
      const maxVal = asOptNum(props.max);
      const max = maxVal && maxVal > 0 ? maxVal : 100;
      const val = asOptNum(props.value) ?? 0;
      const pct = Math.max(0, Math.min(100, Math.round((val / max) * 100)));
      const tone = asTone(props.tone) ?? "accent";
      const label = asStr(props.label);
      return (
        <div className={`a2ui-progress tone-${tone}`}>
          <div className="a2ui-progress-head">
            <span>{label}</span>
            <strong>{pct}%</strong>
          </div>
          <div className="a2ui-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
            <span className="a2ui-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          {props.caption !== undefined && props.caption !== "" && <small>{asStr(props.caption)}</small>}
        </div>
      );
    },
  },
  {
    name: "DiffPreview",
    render: ({ props }) => {
      const patch = asOptStr(props.patch);
      const before = asOptStr(props.before);
      const after = asOptStr(props.after);
      const rawPatch = patch
        ? patch
        : before !== undefined || after !== undefined
          ? [
              ...(before !== undefined ? before.split("\n").map(l => `- ${l}`) : []),
              ...(after !== undefined ? after.split("\n").map(l => `+ ${l}`) : []),
            ].join("\n")
          : "";
      const lines = rawPatch.slice(0, 30_000).split("\n").slice(0, 500);
      const heading = asOptStr(props.title) || asOptStr(props.file) || "변경 미리보기";
      const additions = asOptNum(props.additions);
      const deletions = asOptNum(props.deletions);
      return (
        <div className="a2ui-diff-card">
          <div className="a2ui-diff-head">
            <strong title={heading}>{heading}</strong>
            {(additions !== undefined || deletions !== undefined) && (
              <small className="a2ui-diff-stats">
                {additions !== undefined && <span className="diff-add">+{additions}</span>}
                {deletions !== undefined && <span className="diff-del">−{deletions}</span>}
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
    },
  },
  {
    name: "ArtifactEmbed",
    render: ({ props }) => (
      <ArtifactCard
        title={asOptStr(props.title)}
        kind={asOptStr(props.kind)}
        url={asOptStr(props.url)}
        text={asOptStr(props.text)}
        filename={asOptStr(props.filename)}
        caption={asOptStr(props.caption)}
      />
    ),
  },
  {
    name: "StepList",
    validate: (raw) => (!Array.isArray(raw.steps) ? ["steps: Expected array"] : []),
    render: ({ props }) => {
      const steps = Array.isArray(props.steps) ? props.steps.slice(0, 50).filter(isRecord) : [];
      return (
        <div className="a2ui-step-list">
          {asOptStr(props.title) && <strong className="a2ui-step-list-title">{asOptStr(props.title)}</strong>}
          <ol className="a2ui-steps">
            {steps.map((step, idx) => {
              const st = typeof step.status === "string" ? step.status : "pending";
              return (
                <li key={idx} className={`a2ui-step status-${st}`}>
                  <span className="a2ui-step-icon" aria-hidden="true">
                    {st === "completed" ? <CheckIcon size={11} /> : st === "error" ? <AlertIcon size={11} /> : st === "running" ? "●" : "○"}
                  </span>
                  <span className="a2ui-step-body">
                    <strong>{asStr(step.label)}</strong>
                    {typeof step.detail === "string" && step.detail && <small className="muted">{step.detail}</small>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      );
    },
  },
  {
    name: "Chart",
    validate: (raw) => {
      const errs: string[] = [];
      if (!Array.isArray(raw.labels)) errs.push("labels: Expected array");
      if (!Array.isArray(raw.series)) errs.push("series: Expected array");
      return errs;
    },
    render: ({ props }) => (
      <ChartWidget
        title={asOptStr(props.title)}
        type={(asOptStr(props.type) as "bar" | "line" | "pie" | "donut" | "sparkline") ?? "bar"}
        labels={Array.isArray(props.labels) ? props.labels.map(String) : []}
        series={(Array.isArray(props.series) ? props.series : []) as Parameters<typeof ChartWidget>[0]["series"]}
        unit={asOptStr(props.unit)}
        caption={asOptStr(props.caption)}
      />
    ),
  },
  {
    name: "Gauge",
    validate: (raw) => {
      const errs: string[] = [];
      if (!isDynamicOf(raw.label, "string")) errs.push("label: Expected string");
      if (!isDynamicOf(raw.value, "number")) errs.push("value: Expected number");
      return errs;
    },
    render: ({ props }) => (
      <GaugeWidget
        label={asStr(props.label)}
        value={asOptNum(props.value) ?? 0}
        min={asOptNum(props.min)}
        max={asOptNum(props.max)}
        unit={asOptStr(props.unit)}
        caption={asOptStr(props.caption)}
        tone={asTone(props.tone)}
      />
    ),
  },
  {
    name: "SegmentedBar",
    validate: (raw) => (!Array.isArray(raw.parts) ? ["parts: Expected array"] : []),
    render: ({ props }) => (
      <SegmentedBarWidget
        label={asOptStr(props.label)}
        parts={(Array.isArray(props.parts) ? props.parts : []) as Parameters<typeof SegmentedBarWidget>[0]["parts"]}
        unit={asOptStr(props.unit)}
      />
    ),
  },
  {
    name: "Callout",
    validate: (raw) => (!isDynamicOf(raw.text, "string") ? ["text: Expected string"] : []),
    render: ({ props }) => (
      <CalloutWidget
        title={asOptStr(props.title)}
        text={asStr(props.text)}
        tone={asTone(props.tone)}
      />
    ),
  },
  {
    name: "Accordion",
    validate: (raw) => (!Array.isArray(raw.items) ? ["items: Expected array"] : []),
    render: ({ props }) => (
      <AccordionWidget
        title={asOptStr(props.title)}
        items={(Array.isArray(props.items) ? props.items : []) as Parameters<typeof AccordionWidget>[0]["items"]}
      />
    ),
  },
  {
    name: "CodeBlock",
    validate: (raw) => (!isDynamicOf(raw.code, "string") ? ["code: Expected string"] : []),
    render: ({ props }) => (
      <CodeBlockWidget
        title={asOptStr(props.title)}
        code={asStr(props.code)}
        language={asOptStr(props.language)}
      />
    ),
  },
  {
    name: "Timeline",
    validate: (raw) => (!Array.isArray(raw.items) ? ["items: Expected array"] : []),
    render: ({ props }) => (
      <TimelineWidget
        title={asOptStr(props.title)}
        items={(Array.isArray(props.items) ? props.items : []) as Parameters<typeof TimelineWidget>[0]["items"]}
      />
    ),
  },
  {
    name: "Comparison",
    validate: (raw) => (!Array.isArray(raw.rows) ? ["rows: Expected array"] : []),
    render: ({ props }) => (
      <ComparisonWidget
        title={asOptStr(props.title)}
        leftLabel={asStr(props.leftLabel)}
        rightLabel={asStr(props.rightLabel)}
        rows={(Array.isArray(props.rows) ? props.rows : []) as Parameters<typeof ComparisonWidget>[0]["rows"]}
      />
    ),
  },
  {
    name: "Checklist",
    validate: (raw) => (!Array.isArray(raw.items) ? ["items: Expected array"] : []),
    render: ({ props }) => (
      <ChecklistWidget
        title={asOptStr(props.title)}
        items={(Array.isArray(props.items) ? props.items : []) as Parameters<typeof ChecklistWidget>[0]["items"]}
      />
    ),
  },
  {
    name: "FollowUpChips",
    validate: (raw) => (!Array.isArray(raw.prompts) ? ["prompts: Expected array"] : []),
    render: (args) => <FollowUpChipsView args={args} />,
  },
  {
    name: "ActionBar",
    validate: (raw) => (!Array.isArray(raw.actions) ? ["actions: Expected array"] : []),
    render: (args) => <ActionBarView args={args} />,
  },
  {
    name: "ElementLink",
    validate: (raw) => (!isDynamicOf(raw.label, "string") ? ["label: Expected string"] : []),
    render: ({ props }) => (
      <ElementLinkWidget
        label={asStr(props.label)}
        subtitle={asOptStr(props.subtitle)}
        tabId={asOptNum(props.tabId)}
        ref={asOptStr(props.ref)}
        query={asOptStr(props.query)}
        url={asOptStr(props.url)}
      />
    ),
  },
  {
    name: "ScreenshotCompare",
    render: ({ props }) => (
      <ScreenshotCompareWidget
        title={asOptStr(props.title)}
        before={isRecord(props.before) ? (props.before as { src: string; label?: string }) : undefined}
        after={isRecord(props.after) ? (props.after as { src: string; label?: string }) : undefined}
        frames={Array.isArray(props.frames) ? (props.frames as Array<{ src: string; label?: string }>) : undefined}
      />
    ),
  },
];

const SAFE_BASIC_V1_COMPONENTS = buildBasicComponents("agent-browser-a2ui-modal");
const SAFE_BASIC_V09_COMPONENTS = buildBasicComponents("agent-browser-a2ui-modal-v09");

export const PanelModal = SAFE_BASIC_V1_COMPONENTS.find(c => c.name === "Modal")!;
export const SafeImageComponent = SAFE_BASIC_V1_COMPONENTS.find(c => c.name === "Image")!;
export const SafeTextFieldComponent = SAFE_BASIC_V1_COMPONENTS.find(c => c.name === "TextField")!;

/** Hardened v0.9 catalog: drops Video/AudioPlayer and uses hardened Image, TextField, and Modal. */
export const safeV09Catalog = new Catalog(V09_BASIC_CATALOG_ID, "0.9", SAFE_BASIC_V09_COMPONENTS);

/** Primary AgentBrowser A2UI v1.0 catalog: safe standard components + browser-agent custom widgets. */
export const agentBrowserCatalog = new Catalog(
  AGENT_BROWSER_CATALOG_ID,
  "1.0",
  [...SAFE_BASIC_V1_COMPONENTS, ...CUSTOM_COMPONENTS],
);

/** Standard v1.0 basic catalog alias so generic A2UI v1.0 payloads render cleanly too. */
export const standardV1Catalog = new Catalog(
  STANDARD_V1_CATALOG_ID,
  "1.0",
  [...SAFE_BASIC_V1_COMPONENTS, ...CUSTOM_COMPONENTS],
);

/** All catalogs registered in MessageProcessor (AgentBrowser v1 + hardened standard v1.0 + hardened v0.9). */
export const A2UI_CATALOGS: Catalog[] = [
  agentBrowserCatalog,
  standardV1Catalog,
  safeV09Catalog,
];
