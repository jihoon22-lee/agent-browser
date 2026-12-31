import type { MouseEvent } from "react";
import "./compatibility.css";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  CHANGE_LABELS,
  FEATURE_STATUS_META,
  HARNESS_ORDER,
  VERDICT_META,
  compatibilityManifest,
  countFeatureStatuses,
  featureHistory,
  harnessRequiredContracts,
  harnessTimeline,
  manifestFeatures,
  manifestHarnesses,
  type CompatibilityFeature,
  type CompatibilityReport,
  type CompatibilityVerdict,
} from "../agents/compatibility";

export function VerdictBadge({
  verdict,
  short = false,
  asButton = false,
  title,
  ariaLabel,
  onClick,
  className = "",
}: {
  verdict: CompatibilityVerdict;
  short?: boolean;
  asButton?: boolean;
  title?: string;
  ariaLabel?: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
}) {
  const meta = VERDICT_META[verdict];
  const text = short ? meta.shortLabel : meta.label;
  const cls = `compat-pill compat-${verdict}${className ? ` ${className}` : ""}`;
  if (asButton) {
    return (
      <button
        type="button"
        className={cls}
        title={title ?? `${meta.label} — ${meta.description}`}
        aria-label={ariaLabel ?? `버전 호환성: ${meta.label}`}
        onClick={onClick}
      >
        {text}
      </button>
    );
  }
  return (
    <span className={cls} title={title ?? `${meta.label} — ${meta.description}`}>
      {text}
    </span>
  );
}

function formatMinorLines(lines: string[]): string {
  if (!lines.length) return "없음";
  if (lines.length === 1) return `${lines[0]}.x`;
  return `${lines[0]}.x ~ ${lines[lines.length - 1]}.x`;
}

export function CompatibilityReportView({
  report,
  showTimeline = true,
}: {
  report: CompatibilityReport;
  showTimeline?: boolean;
}) {
  const counts = countFeatureStatuses(report.features);
  const timeline = showTimeline ? harnessTimeline(report.harness) : [];
  const requiredContracts = harnessRequiredContracts(report.harness);
  const grouped = CATEGORY_ORDER.map(cat => ({
    category: cat,
    label: CATEGORY_LABELS[cat] ?? cat,
    items: report.features.filter(f => f.category === cat),
  })).filter(group => group.items.length > 0);
  const extraItems = report.features.filter(
    f => !(CATEGORY_ORDER as readonly string[]).includes(f.category),
  );
  if (extraItems.length > 0) {
    grouped.push({ category: "runtime", label: "기타", items: extraItems });
  }

  return (
    <div className="compat-panel">
      <div className={`compat-summary compat-summary-${report.verdict}`}>
        <div className="compat-summary-head">
          <strong>
            {report.harnessLabel} {report.version || "버전 미확인"}
          </strong>
          <VerdictBadge verdict={report.verdict} />
        </div>
        <p className="compat-reason">{report.reason}</p>
        <dl className="compat-meta-grid">
          <div>
            <dt>공식 기준선</dt>
            <dd>{report.baseline}+</dd>
          </div>
          <div>
            <dt>검증된 라인</dt>
            <dd>{formatMinorLines(report.verifiedMinorLines)}</dd>
          </div>
          <div>
            <dt>프로토콜</dt>
            <dd>{report.protocol}</dd>
          </div>
          <div>
            <dt>지원 현황</dt>
            <dd>
              지원 {counts.supported}
              {counts.partial > 0 ? ` · 제한 ${counts.partial}` : ""}
              {counts.unsupported > 0 ? ` · 미지원 ${counts.unsupported}` : ""} / {counts.total}
            </dd>
          </div>
        </dl>
        {report.missingContracts.length > 0 && (
          <div className="compat-missing" role="alert">
            <strong>누락된 필수 계약</strong>
            <ul>
              {report.missingContracts.map(item => (
                <li key={item}>
                  <code>{item}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {grouped.map(group => (
        <section key={group.label} className="compat-group">
          <h4>{group.label}</h4>
          <ul className="compat-feature-list">
            {group.items.map(feat => (
              <FeatureRow key={feat.id} feature={feat} harness={report.harness} />
            ))}
          </ul>
        </section>
      ))}

      <details className="compat-contracts">
        <summary>세부 계약 (API · RPC · ACP)</summary>
        {requiredContracts.length > 0 && (
          <div className="compat-contract-block">
            <h5>필수 런타임 계약</h5>
            <ul className="compat-contract-list">
              {requiredContracts.map(req => (
                <li key={req.id}>
                  <strong>{req.summary}</strong>
                  <code>{req.target}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="compat-contract-block">
          <h5>기능별 사용 계약</h5>
          <ul className="compat-contract-list">
            {report.features.map(feat => (
              <li key={feat.id}>
                <strong>{feat.label}</strong>
                <code>{feat.contract}</code>
                {feat.fallback && <small className="muted">폴백: {feat.fallback}</small>}
              </li>
            ))}
          </ul>
        </div>
      </details>

      {timeline.length > 0 && (
        <details className="compat-timeline">
          <summary>
            {report.harnessLabel} 버전별 기능 변경 이력 ({timeline.length})
          </summary>
          <ul className="compat-timeline-list">
            {timeline.map((entry, idx) => (
              <li key={`${entry.version}-${idx}`}>
                <div className="compat-timeline-head">
                  <code>{entry.version}</code>
                  <span className={`compat-change compat-change-${entry.change}`}>
                    {CHANGE_LABELS[entry.change] ?? entry.change}
                  </span>
                  <strong>{entry.title}</strong>
                </div>
                <p>{entry.detail}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function FeatureRow({
  feature,
  harness,
}: {
  feature: CompatibilityFeature;
  harness: CompatibilityReport["harness"];
}) {
  const statusMeta = FEATURE_STATUS_META[feature.status];
  const history = featureHistory(feature.id, harness);
  return (
    <li className={`compat-feature-item compat-feat-${feature.status}`}>
      <div className="compat-feature-head">
        <span className="compat-feature-title">{feature.label}</span>
        <span className="compat-feature-tags">
          {feature.since && <small className="compat-since">v{feature.since}+</small>}
          <span className={`compat-status-chip compat-status-${feature.status}`}>
            <span aria-hidden="true">{statusMeta.icon}</span> {statusMeta.label}
          </span>
        </span>
      </div>
      <p className="compat-feature-summary">{feature.summary}</p>
      {feature.reason && <p className="compat-feature-reason">{feature.reason}</p>}
      {feature.status === "partial" && feature.fallback && (
        <p className="compat-feature-fallback">폴백 동작: {feature.fallback}</p>
      )}
      {history.length > 0 && (
        <ul className="compat-feature-history">
          {history.map((item, idx) => (
            <li key={`${item.version}-${idx}`}>
              <code>v{item.version}</code> {item.detail}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function ManifestOverviewView() {
  const harnesses = manifestHarnesses();
  const features = manifestFeatures();
  return (
    <div className="compat-overview">
      <p className="compat-overview-lead">
        필수 프로토콜 계약을 런타임에 검증해 기준선 이후 신규 버전도 연속 지원합니다. (매니페스트 기준일:{" "}
        {compatibilityManifest.updatedAt})
      </p>
      <div className="compat-harness-cards">
        {harnesses.map(item => (
          <div key={item.harness} className="compat-harness-card">
            <strong>{item.label}</strong>
            <small>{item.protocol}</small>
            <div>공식 기준선: {item.baseline}+</div>
            <div>검증 마이너 라인: {formatMinorLines(item.verifiedMinorLines)}</div>
            <small>
              최근 실측:{" "}
              {item.testedSnapshots.at(-1)?.version ?? item.baseline} (
              {item.testedSnapshots.at(-1)?.date ?? compatibilityManifest.updatedAt})
            </small>
          </div>
        ))}
      </div>
      <div className="compat-table-wrap">
        <table className="compat-matrix-table">
          <thead>
            <tr>
              <th>기능</th>
              {HARNESS_ORDER.map(key => (
                <th key={key}>{compatibilityManifest.harnesses[key].label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {features.map(feat => (
              <tr key={feat.id}>
                <td>
                  <strong>{feat.label}</strong>
                  <small>{feat.summary}</small>
                </td>
                {HARNESS_ORDER.map(key => {
                  const rule = feat.harnesses[key];
                  const meta = FEATURE_STATUS_META[rule.status];
                  return (
                    <td
                      key={key}
                      className={`compat-cell-${rule.status}`}
                      title={rule.reason ?? rule.contract}
                    >
                      <span className={`compat-status-chip compat-status-${rule.status}`}>
                        <span aria-hidden="true">{meta.icon}</span> {meta.label}
                      </span>
                      {rule.since && <small className="compat-since">v{rule.since}+</small>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
