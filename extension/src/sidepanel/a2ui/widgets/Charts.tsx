import { useMemo } from "react";

export type WidgetTone = "neutral" | "accent" | "ai" | "success" | "warning" | "danger";

export type ChartSeries = {
  name: string;
  values: number[];
  tone?: WidgetTone;
};

export type ChartWidgetProps = {
  title?: string;
  type: "bar" | "line" | "pie" | "donut" | "sparkline";
  labels: string[];
  series: ChartSeries[];
  unit?: string;
  caption?: string;
};

const TONE_COLORS: Record<WidgetTone, string> = {
  accent: "var(--accent)",
  ai: "var(--ai)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  neutral: "var(--muted)",
};

const SERIES_PALETTE = [
  "var(--accent)",
  "var(--ai)",
  "var(--success)",
  "var(--warning)",
  "var(--danger)",
  "var(--muted)",
];

function colorFor(tone: WidgetTone | undefined, index: number): string {
  return (tone && TONE_COLORS[tone]) || SERIES_PALETTE[index % SERIES_PALETTE.length]!;
}

function fmtNum(n: number, unit?: string): string {
  const rounded = Number.isInteger(n) ? n.toLocaleString("ko-KR") : Number(n.toFixed(1)).toLocaleString("ko-KR");
  return unit ? `${rounded}${unit}` : rounded;
}

export function ChartWidget({ title, type, labels, series, unit, caption }: ChartWidgetProps) {
  const safeLabels = useMemo(() => (Array.isArray(labels) ? labels.slice(0, 60).map(String) : []), [labels]);
  const safeSeries = useMemo(
    () =>
      (Array.isArray(series) ? series.slice(0, 6) : []).map((s, idx) => ({
        name: String(s?.name || `시리즈 ${idx + 1}`),
        tone: s?.tone,
        values: (Array.isArray(s?.values) ? s.values.slice(0, 60) : []).map(v =>
          typeof v === "number" && Number.isFinite(v) ? v : 0,
        ),
      })),
    [series],
  );

  const count = Math.max(
    safeLabels.length,
    safeSeries.reduce((m, s) => Math.max(m, s.values.length), 0),
  );

  if (count === 0 || safeSeries.length === 0) {
    return (
      <div className="a2ui-chart-card">
        {title && <strong className="a2ui-chart-title">{title}</strong>}
        <p className="muted">표시할 차트 데이터가 없습니다.</p>
      </div>
    );
  }

  const allValues = safeSeries.flatMap(s => s.values);
  const maxVal = Math.max(...allValues, 0);
  const minVal = Math.min(...allValues, 0);
  const span = Math.max(maxVal - minVal, 1);

  if (type === "sparkline") {
    const first = safeSeries[0]!;
    const pts = first.values.map((v, i) => {
      const x = count === 1 ? 100 : (i / (count - 1)) * 192 + 4;
      const y = 40 - ((v - minVal) / span) * 32;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const lastVal = first.values.at(-1) ?? 0;
    return (
      <div className="a2ui-chart-card a2ui-sparkline-card">
        <div className="a2ui-chart-head">
          {title && <strong className="a2ui-chart-title">{title}</strong>}
          <span className="a2ui-chart-kpi">{fmtNum(lastVal, unit)}</span>
        </div>
        <svg className="a2ui-chart-svg sparkline" viewBox="0 0 200 46" role="img" aria-label={title || "스파크라인 차트"}>
          <polyline
            fill="none"
            stroke={colorFor(first.tone, 0)}
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={pts.join(" ")}
          />
        </svg>
        {caption && <small className="muted">{caption}</small>}
      </div>
    );
  }

  if (type === "pie" || type === "donut") {
    const first = safeSeries[0]!;
    const items = Array.from({ length: count }, (_, i) => ({
      label: safeLabels[i] ?? `항목 ${i + 1}`,
      value: Math.max(0, first.values[i] ?? 0),
      color: SERIES_PALETTE[i % SERIES_PALETTE.length]!,
    }));
    const total = items.reduce((acc, item) => acc + item.value, 0);
    const radius = 52;
    const cx = 64;
    const cy = 64;
    let angle = -Math.PI / 2;

    const slices = total > 0
      ? items.map(item => {
          const share = item.value / total;
          const sweep = share * Math.PI * 2;
          const x1 = cx + radius * Math.cos(angle);
          const y1 = cy + radius * Math.sin(angle);
          angle += sweep;
          const x2 = cx + radius * Math.cos(angle);
          const y2 = cy + radius * Math.sin(angle);
          const largeArc = sweep > Math.PI ? 1 : 0;
          const d = share >= 0.999
            ? `M ${cx} ${cy - radius} A ${radius} ${radius} 0 1 1 ${cx - 0.01} ${cy - radius} Z`
            : `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
          return { ...item, share, d };
        })
      : [];

    return (
      <div className="a2ui-chart-card">
        {title && <strong className="a2ui-chart-title">{title}</strong>}
        <div className="a2ui-pie-layout">
          <svg className="a2ui-chart-svg pie" viewBox="0 0 128 128" role="img" aria-label={title || "비율 차트"}>
            {slices.map((s, idx) => (
              <path key={idx} d={s.d} fill={s.color}>
                <title>{`${s.label}: ${fmtNum(s.value, unit)} (${Math.round(s.share * 100)}%)`}</title>
              </path>
            ))}
            {type === "donut" && (
              <>
                <circle cx={cx} cy={cy} r={30} fill="var(--raised)" />
                <text x={cx} y={cy + 4} textAnchor="middle" className="a2ui-svg-center-text">
                  {fmtNum(total, unit)}
                </text>
              </>
            )}
          </svg>
          <ul className="a2ui-chart-legend">
            {items.map((item, idx) => (
              <li key={idx}>
                <span className="a2ui-legend-dot" style={{ background: item.color }} aria-hidden="true" />
                <span className="a2ui-legend-name">{item.label}</span>
                <strong className="a2ui-legend-val">
                  {fmtNum(item.value, unit)}
                  {total > 0 ? ` (${Math.round((item.value / total) * 100)}%)` : ""}
                </strong>
              </li>
            ))}
          </ul>
        </div>
        {caption && <small className="muted">{caption}</small>}
      </div>
    );
  }

  // Bar & Line charts
  const width = 320;
  const height = 156;
  const padL = 38;
  const padR = 12;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const yScale = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;
  const zeroY = yScale(Math.max(minVal, Math.min(maxVal, 0)));

  return (
    <div className="a2ui-chart-card">
      <div className="a2ui-chart-head">
        {title && <strong className="a2ui-chart-title">{title}</strong>}
        {safeSeries.length > 1 && (
          <div className="a2ui-chart-legend-inline">
            {safeSeries.map((s, idx) => (
              <span key={idx} className="a2ui-legend-item">
                <i className="a2ui-legend-dot" style={{ background: colorFor(s.tone, idx) }} aria-hidden="true" />
                {s.name}
              </span>
            ))}
          </div>
        )}
      </div>
      <svg className="a2ui-chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title || `${type} 차트`}>
        {/* Horizontal gridlines */}
        {[0, 0.5, 1].map(frac => {
          const val = minVal + span * frac;
          const y = yScale(val);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="var(--line)" strokeDasharray="2 3" strokeWidth="1" />
              <text x={padL - 5} y={y + 3} textAnchor="end" className="a2ui-svg-axis">
                {fmtNum(val)}
              </text>
            </g>
          );
        })}

        {type === "bar" && Array.from({ length: count }, (_, i) => {
          const slotW = plotW / count;
          const groupW = Math.max(4, slotW * 0.72);
          const barW = Math.max(3, groupW / safeSeries.length - 1);
          const startX = padL + i * slotW + (slotW - groupW) / 2;
          return (
            <g key={i}>
              {safeSeries.map((s, sIdx) => {
                const v = s.values[i] ?? 0;
                const y = Math.min(yScale(v), zeroY);
                const h = Math.max(2, Math.abs(yScale(v) - zeroY));
                return (
                  <rect
                    key={sIdx}
                    x={startX + sIdx * (barW + 1)}
                    y={y}
                    width={barW}
                    height={h}
                    rx={2.5}
                    fill={colorFor(s.tone, sIdx)}
                  >
                    <title>{`${safeLabels[i] ?? i + 1} · ${s.name}: ${fmtNum(v, unit)}`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}

        {type === "line" && safeSeries.map((s, sIdx) => {
          const color = colorFor(s.tone, sIdx);
          const coords = s.values.map((v, i) => ({
            x: count === 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW,
            y: yScale(v),
            v,
            label: safeLabels[i] ?? String(i + 1),
          }));
          return (
            <g key={sIdx}>
              <polyline
                fill="none"
                stroke={color}
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ")}
              />
              {coords.map((c, idx) => (
                <circle key={idx} cx={c.x} cy={c.y} r="3" fill={color}>
                  <title>{`${c.label} · ${s.name}: ${fmtNum(c.v, unit)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}

        {/* X-axis labels (thin out when dense) */}
        {safeLabels.map((lbl, i) => {
          const step = count > 8 ? Math.ceil(count / 6) : 1;
          if (i % step !== 0 && i !== count - 1) return null;
          const x = type === "bar"
            ? padL + (i + 0.5) * (plotW / count)
            : count === 1
              ? padL + plotW / 2
              : padL + (i / (count - 1)) * plotW;
          const short = lbl.length > 8 ? `${lbl.slice(0, 7)}…` : lbl;
          return (
            <text key={i} x={x} y={height - 7} textAnchor="middle" className="a2ui-svg-axis">
              {short}
            </text>
          );
        })}
      </svg>
      {caption && <small className="muted">{caption}</small>}
    </div>
  );
}

export function GaugeWidget({
  label,
  value,
  min = 0,
  max = 100,
  unit = "%",
  caption,
  tone = "accent",
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  caption?: string;
  tone?: WidgetTone;
}) {
  const safeMax = Number.isFinite(max) && max > min ? max : min + 100;
  const clamped = Math.max(min, Math.min(safeMax, Number.isFinite(value) ? value : min));
  const ratio = (clamped - min) / (safeMax - min);
  const r = 44;
  const halfCircumference = Math.PI * r;
  const dashOffset = halfCircumference * (1 - ratio);
  const color = TONE_COLORS[tone] ?? TONE_COLORS.accent;

  return (
    <div className="a2ui-gauge-card" aria-label={`${label}: ${fmtNum(clamped, unit)}`}>
      <svg className="a2ui-gauge-svg" viewBox="0 0 112 68" role="img" aria-label={`${label} ${fmtNum(clamped, unit)}`}>
        <path
          d="M 12 58 A 44 44 0 0 1 100 58"
          fill="none"
          stroke="var(--line)"
          strokeWidth="9"
          strokeLinecap="round"
        />
        <path
          d="M 12 58 A 44 44 0 0 1 100 58"
          fill="none"
          stroke={color}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={halfCircumference}
          strokeDashoffset={dashOffset}
        />
        <text x="56" y="51" textAnchor="middle" className="a2ui-gauge-value">
          {fmtNum(clamped, unit)}
        </text>
      </svg>
      <strong className="a2ui-gauge-label">{label}</strong>
      {caption && <small className="muted">{caption}</small>}
    </div>
  );
}

export function SegmentedBarWidget({
  label,
  parts,
  unit,
}: {
  label?: string;
  parts: Array<{ label: string; value: number; tone?: WidgetTone }>;
  unit?: string;
}) {
  const safeParts = (Array.isArray(parts) ? parts.slice(0, 12) : [])
    .map((p, idx) => ({
      label: String(p?.label || `항목 ${idx + 1}`),
      value: typeof p?.value === "number" && Number.isFinite(p.value) && p.value > 0 ? p.value : 0,
      color: colorFor(p?.tone, idx),
    }))
    .filter(p => p.value > 0);
  const total = safeParts.reduce((sum, p) => sum + p.value, 0);

  return (
    <div className="a2ui-segmented-card">
      {label && (
        <div className="a2ui-segmented-head">
          <strong>{label}</strong>
          <small className="muted">{fmtNum(total, unit)}</small>
        </div>
      )}
      <div className="a2ui-segmented-track" role="img" aria-label={label || "비율 막대"}>
        {safeParts.map((part, idx) => (
          <span
            key={idx}
            className="a2ui-segmented-slice"
            style={{ width: `${total > 0 ? (part.value / total) * 100 : 0}%`, background: part.color }}
            title={`${part.label}: ${fmtNum(part.value, unit)} (${total > 0 ? Math.round((part.value / total) * 100) : 0}%)`}
          />
        ))}
      </div>
      <ul className="a2ui-segmented-legend">
        {safeParts.map((part, idx) => (
          <li key={idx}>
            <span className="a2ui-legend-dot" style={{ background: part.color }} aria-hidden="true" />
            <span>{part.label}</span>
            <strong>{fmtNum(part.value, unit)}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
