import type { Data } from "../agents/types";
import type { computeUsage } from "../agents/opencode-v1/usage";
import { THEMES, themeNames, themeTokens } from "../theme/themes";
import { GaugeWidget } from "./a2ui/widgets/Charts";

export type UsageSummary = ReturnType<typeof computeUsage>;

function formatCost(cost: number | null): string {
  if (cost === null) return "";
  return cost === 0 ? "$0" : cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
}

export type UsagePanelProps = {
  usage: UsageSummary;
  sessionTokens: Data | null;
  liveSessionCost: number | null;
  usageLimits: Data | null;
  canCompact: boolean;
  onCompact: () => void;
};

function tokenLine(value: Data | null): string {
  return value
    ? `입력 ${value.input.toLocaleString()} · 출력 ${value.output.toLocaleString()} · 추론 ${value.reasoning.toLocaleString()} · 캐시 읽기 ${value.cache.read.toLocaleString()} / 쓰기 ${value.cache.write.toLocaleString()}`
    : "정보 없음";
}

export function UsagePanel({
  usage,
  sessionTokens,
  liveSessionCost,
  usageLimits,
  canCompact,
  onCompact,
}: UsagePanelProps) {
  const contextPct = usage.context.tokens !== null && usage.context.limit && usage.context.limit > 0
    ? Math.min(100, Math.round((usage.context.tokens / usage.context.limit) * 100))
    : null;
  return (
    <details className="workspace-section" data-surface-origin="panel">
      <summary>사용량·컨텍스트</summary>
      {contextPct !== null && (
        <div className="usage-gauge-wrap">
          <GaugeWidget
            label="컨텍스트 사용률"
            value={contextPct}
            max={100}
            unit="%"
            tone={contextPct >= 85 ? "danger" : contextPct >= 70 ? "warning" : "ai"}
            caption={`${usage.context.tokens!.toLocaleString()} / ${usage.context.limit!.toLocaleString()}`}
          />
        </div>
      )}
      <dl className="usage">
        <dt>최근 호출</dt>
        <dd>{tokenLine(usage.latest)}{usage.latestCost !== null ? ` · 비용 ${formatCost(usage.latestCost)}` : ""}</dd>
        <dt>현재 사용자 요청 합계</dt>
        <dd>{tokenLine(usage.request)}{usage.requestCost !== null ? ` · 비용 ${formatCost(usage.requestCost)}` : ""}</dd>
        <dt>세션 누적</dt>
        <dd>{tokenLine(sessionTokens)}{liveSessionCost !== null ? ` · 비용 ${formatCost(liveSessionCost)}` : ""}</dd>
        <dt>현재 컨텍스트</dt>
        <dd>
          {usage.context.tokens === null ? "정보 없음" : `${usage.context.tokens.toLocaleString()} 토큰 · 최근 호출 기반 추정`}
          {usage.context.limit !== null ? ` / 모델 한도 ${usage.context.limit.toLocaleString()}` : " / 모델 한도 정보 없음"}
          {usage.context.modelChanged ? " · 모델 변경 후 새 호출 대기" : ""}
        </dd>
        <dt>압축</dt>
        <dd>{({ none: "없음", pending: "진행 중", completed: "완료", failed: "실패" } as Data)[usage.compaction]}</dd>
      </dl>
      {usageLimits && (
        <div className="usage-limits" aria-label="워크스페이스 사용 한도">
          <h4>워크스페이스 사용 한도</h4>
          {usageLimits.go && (
            <div className="limit-meters">
              {(["rolling", "weekly", "monthly"] as const).map(windowKey => {
                const meter = usageLimits.go?.[windowKey];
                if (!meter || typeof meter.percent !== "number") return null;
                const pct = Math.max(0, Math.min(100, Math.round(meter.percent)));
                const label = windowKey === "rolling" ? "단기 한도" : windowKey === "weekly" ? "주간 한도" : "월간 한도";
                return (
                  <div key={windowKey} className={`limit-row${meter.limited ? " limited" : ""}`}>
                    <span className="limit-label">{label}</span>
                    <span className="limit-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
                    <span className="limit-value">{pct}%{meter.limited ? " · 제한" : ""}</span>
                  </div>
                );
              })}
            </div>
          )}
          {Array.isArray(usageLimits.budgets) && usageLimits.budgets.length > 0 && (
            <div className="limit-meters">
              {usageLimits.budgets.map((budget: Data, idx: number) => {
                const spent = Number(budget.spent ?? 0);
                const limit = Number(budget.limit ?? 0);
                const pct = limit > 0 ? Math.max(0, Math.min(100, Math.round((spent / limit) * 100))) : 0;
                return (
                  <div key={budget.id ?? idx} className={`limit-row${pct >= 100 ? " limited" : ""}`}>
                    <span className="limit-label">{budget.coverage === "all" ? "전체 예산" : `예산 #${idx + 1}`}</span>
                    <span className="limit-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
                    <span className="limit-value">{formatCost(spent)} / {formatCost(limit)}</span>
                  </div>
                );
              })}
            </div>
          )}
          {usageLimits.cost && typeof usageLimits.cost.limit === "number" && usageLimits.cost.limit > 0 && (
            <div className="limit-meters">
              <div className="limit-row">
                <span className="limit-label">비용 한도</span>
                <span className="limit-bar" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, Math.round((Number(usageLimits.cost.used ?? 0) / usageLimits.cost.limit) * 100)))}%` }} /></span>
                <span className="limit-value">{formatCost(Number(usageLimits.cost.used ?? 0))} / {formatCost(usageLimits.cost.limit)}</span>
              </div>
            </div>
          )}
        </div>
      )}
      <button disabled={!canCompact} onClick={onCompact}>지금 컨텍스트 압축</button>
    </details>
  );
}

export function SavedPermissionsPanel({
  rules,
  onDelete,
}: {
  rules: Data[];
  onDelete: (id: string) => void;
}) {
  return (
    <details className="workspace-section">
      <summary>저장된 권한 규칙 ({rules.length})</summary>
      {rules.length === 0 ? (
        <p className="muted">항상 허용으로 저장된 권한 규칙이 없습니다.</p>
      ) : (
        <ul className="saved-permissions-list">
          {rules.map((rule: Data) => (
            <li key={rule.id} className="saved-permission-item">
              <div className="saved-permission-info">
                <strong>{rule.action ?? rule.permission ?? "권한"}</strong>
                <code title={rule.resource ?? ""}>{rule.resource ?? "*"}</code>
              </div>
              <button
                type="button"
                className="quiet"
                aria-label={`권한 규칙 삭제: ${rule.action ?? rule.id}`}
                onClick={() => onDelete(rule.id)}
              >
                삭제
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function ThemeDrawerPanel({
  theme,
  onChooseTheme,
}: {
  theme: string;
  onChooseTheme: (value: string) => void;
}) {
  return (
    <>
      <p className="muted">화면 밝기와 취향에 맞는 색을 선택하세요.</p>
      <label>
        테마
        <select aria-label="테마" value={theme} onChange={event => onChooseTheme(event.target.value)}>
          {(["system", ...THEMES] as const).map(name => (
            <option key={name} value={name}>{themeNames[name]}</option>
          ))}
        </select>
      </label>
      <div className="theme-grid">
        {THEMES.map(name => {
          const colors = themeTokens(name);
          return (
            <button key={name} className="theme-card" aria-pressed={theme === name} onClick={() => onChooseTheme(name)}>
              <span className="theme-preview" style={{ background: colors["--canvas"] }} aria-hidden="true">
                <span style={{ background: colors["--surface"], borderColor: colors["--control-border"] }}>
                  <i style={{ background: colors["--accent"] }} />
                  <i style={{ background: colors["--text"] }} />
                  <i style={{ background: colors["--muted"] }} />
                </span>
              </span>
              <strong>{themeNames[name].split(" · ")[0]}</strong>
              <small>{themeNames[name].split(" · ")[1]}</small>
            </button>
          );
        })}
      </div>
      <p className="theme-credit">Catppuccin 색상 · MIT License</p>
    </>
  );
}
