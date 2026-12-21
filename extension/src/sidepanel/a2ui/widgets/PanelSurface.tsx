import type { ReactNode } from "react";
import type { WidgetTone } from "./Charts";

/**
 * Lightweight `origin: "panel"` surface wrapper and shared visual primitives used by
 * panel-trusted surfaces (tool results, ActivityPanel, UsagePanel, RecoveryCard, PageDiffPanel)
 * without eagerly loading `@a2ui/web_core`.
 */
export function PanelSurface({
  title,
  badge,
  actions,
  children,
}: {
  title?: string;
  badge?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel-surface" data-surface-origin="panel">
      {(title || badge || actions) && (
        <header className="panel-surface-head">
          <div className="panel-surface-title">
            {title && <strong>{title}</strong>}
            {badge && <span className="a2ui-badge tone-accent">{badge}</span>}
          </div>
          {actions && <div className="panel-surface-actions">{actions}</div>}
        </header>
      )}
      <div className="panel-surface-body">{children}</div>
    </section>
  );
}

export function StatCardView({
  label,
  value,
  delta,
  caption,
  tone = "neutral",
}: {
  label: string;
  value: string;
  delta?: string;
  caption?: string;
  tone?: WidgetTone;
}) {
  return (
    <div className={`a2ui-stat-card tone-${tone}`}>
      <span className="a2ui-stat-label">{label}</span>
      <div className="a2ui-stat-row">
        <strong className="a2ui-stat-value">{value}</strong>
        {delta && <span className={`a2ui-badge tone-${tone}`}>{delta}</span>}
      </div>
      {caption && <small className="a2ui-stat-caption">{caption}</small>}
    </div>
  );
}

export function KeyValueView({
  items,
}: {
  items: Array<{ label: string; value: string; mono?: boolean }>;
}) {
  return (
    <dl className="a2ui-kv">
      {items.map((item, idx) => (
        <div className="a2ui-kv-row" key={idx}>
          <dt>{item.label}</dt>
          <dd className={item.mono ? "mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProgressBarView({
  label,
  value,
  max = 100,
  caption,
  tone = "accent",
}: {
  label: string;
  value: number;
  max?: number;
  caption?: string;
  tone?: WidgetTone;
}) {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const pct = Math.max(0, Math.min(100, Math.round(((Number.isFinite(value) ? value : 0) / safeMax) * 100)));
  return (
    <div className={`a2ui-progress tone-${tone}`}>
      <div className="a2ui-progress-head">
        <span>{label}</span>
        <strong>{pct}%</strong>
      </div>
      <div className="a2ui-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <span className="a2ui-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      {caption && <small>{caption}</small>}
    </div>
  );
}
