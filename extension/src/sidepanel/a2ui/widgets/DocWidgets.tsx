import { useState } from "react";
import { CopyButton } from "../../CopyButton";
import { AlertIcon, CheckIcon, SparkleIcon } from "../../Icons";
import type { WidgetTone } from "./Charts";

export function CalloutWidget({
  title,
  text,
  tone = "neutral",
}: {
  title?: string;
  text: string;
  tone?: WidgetTone;
}) {
  const icon = tone === "danger" || tone === "warning"
    ? <AlertIcon size={13} />
    : tone === "success"
      ? <CheckIcon size={13} />
      : <SparkleIcon size={13} />;
  return (
    <aside className={`a2ui-callout tone-${tone}`} role={tone === "danger" ? "alert" : "note"}>
      {title && (
        <div className="a2ui-callout-head">
          {icon}
          <strong>{title}</strong>
        </div>
      )}
      <p className="a2ui-callout-body">{text}</p>
    </aside>
  );
}

export function AccordionWidget({
  title,
  items,
}: {
  title?: string;
  items: Array<{ title: string; body: string; open?: boolean; badge?: string }>;
}) {
  const safe = Array.isArray(items) ? items.slice(0, 30) : [];
  return (
    <div className="a2ui-accordion">
      {title && <strong className="a2ui-widget-heading">{title}</strong>}
      {safe.map((item, idx) => (
        <details key={idx} className="a2ui-accordion-item" open={item.open === true}>
          <summary>
            <span>{item.title}</span>
            {item.badge && <span className="a2ui-badge">{item.badge}</span>}
          </summary>
          <div className="a2ui-accordion-body">{item.body}</div>
        </details>
      ))}
    </div>
  );
}

export function CodeBlockWidget({
  code,
  language,
  title,
}: {
  code: string;
  language?: string;
  title?: string;
}) {
  const [wrapped, setWrapped] = useState(false);
  const clipped = String(code ?? "").slice(0, 40_000);
  const truncated = String(code ?? "").length > 40_000;
  return (
    <div className={`code-block a2ui-code-block${wrapped ? " wrapped" : ""}`}>
      <div className="a2ui-code-head">
        <span>{title || language || "code"}</span>
        <div className="a2ui-code-actions">
          <button
            type="button"
            className="quiet"
            aria-pressed={wrapped}
            onClick={() => setWrapped(v => !v)}
          >
            {wrapped ? "줄바꿈 끄기" : "줄바꿈"}
          </button>
          <CopyButton text={String(code ?? "")} label="코드 복사" />
        </div>
      </div>
      <pre>
        <code>
          {clipped}
          {truncated ? "\n… 표시 길이가 제한되었습니다. 코드 복사로 전체를 확인하세요." : ""}
        </code>
      </pre>
    </div>
  );
}

export function TimelineWidget({
  title,
  items,
}: {
  title?: string;
  items: Array<{ time?: string; title: string; detail?: string; tone?: WidgetTone }>;
}) {
  const safe = Array.isArray(items) ? items.slice(0, 50) : [];
  return (
    <div className="a2ui-timeline-card">
      {title && <strong className="a2ui-widget-heading">{title}</strong>}
      <ol className="a2ui-timeline">
        {safe.map((item, idx) => (
          <li key={idx} className={`a2ui-timeline-item tone-${item.tone ?? "neutral"}`}>
            <span className="a2ui-timeline-dot" aria-hidden="true" />
            <div className="a2ui-timeline-body">
              <div className="a2ui-timeline-row">
                <strong>{item.title}</strong>
                {item.time && <small className="muted">{item.time}</small>}
              </div>
              {item.detail && <p className="muted">{item.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ComparisonWidget({
  title,
  leftLabel,
  rightLabel,
  rows,
}: {
  title?: string;
  leftLabel: string;
  rightLabel: string;
  rows: Array<{ criterion: string; left: string; right: string; winner?: "left" | "right" | "tie" }>;
}) {
  const safe = Array.isArray(rows) ? rows.slice(0, 40) : [];
  return (
    <div className="a2ui-comparison-card">
      {title && <strong className="a2ui-widget-heading">{title}</strong>}
      <div className="a2ui-comparison-scroll">
        <table className="a2ui-comparison-table">
          <thead>
            <tr>
              <th scope="col">기준</th>
              <th scope="col">{leftLabel}</th>
              <th scope="col">{rightLabel}</th>
            </tr>
          </thead>
          <tbody>
            {safe.map((row, idx) => (
              <tr key={idx}>
                <th scope="row">{row.criterion}</th>
                <td className={row.winner === "left" ? "winner" : undefined}>{row.left}</td>
                <td className={row.winner === "right" ? "winner" : undefined}>{row.right}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ChecklistWidget({
  title,
  items,
}: {
  title?: string;
  items: Array<{ id?: string; label: string; detail?: string; checked?: boolean }>;
}) {
  const safe = Array.isArray(items) ? items.slice(0, 50) : [];
  const [checkedMap, setCheckedMap] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(safe.map((item, idx) => [idx, item.checked === true])),
  );
  const doneCount = safe.reduce((acc, _, idx) => acc + (checkedMap[idx] ? 1 : 0), 0);

  return (
    <div className="a2ui-checklist">
      <div className="a2ui-checklist-head">
        <strong>{title || "체크리스트"}</strong>
        <span className="a2ui-badge tone-success">{doneCount}/{safe.length} 완료</span>
      </div>
      <ul>
        {safe.map((item, idx) => {
          const isChecked = checkedMap[idx] === true;
          return (
            <li key={item.id ?? idx} className={isChecked ? "done" : undefined}>
              <label>
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={event => setCheckedMap(prev => ({ ...prev, [idx]: event.target.checked }))}
                />
                <span>
                  <strong>{item.label}</strong>
                  {item.detail && <small className="muted">{item.detail}</small>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
