import { formatDiagnosticMarkdown, maskedDiagnosticBundle, type Activity } from "./browser-activity";
import { tablesToCsv, tablesToMarkdown, type ExtractedTable, type OperationTabSummary } from "./table-export";
import { errorName } from "./error-text";
import { toolLabel } from "./tool-names";
import { download } from "./workbench-state";
import { ChartWidget, SegmentedBarWidget } from "./a2ui/widgets/Charts";
import { StatCardView } from "./a2ui/widgets/PanelSurface";
export { RecoveryCard } from "./RecoveryCard";

const duration = (ms:number, n:number) => n === 0 ? "정보 없음" : ms < 1000 ? Math.round(ms)+"ms" : (ms/1000).toFixed(1)+"초";
const display = (n?:number) => n === undefined ? "정보 없음" : n.toLocaleString("ko-KR");

export function ActivityPanel({
  activity: a,
  tokens,
  wholeSession,
  sessionId = "",
  apiVersion,
  tables = [],
  operationTabs = [],
  omittedTables = 0,
}: {
  activity: Activity;
  tokens?: number;
  wholeSession: boolean;
  sessionId?: string;
  apiVersion?: string;
  tables?: ExtractedTable[];
  operationTabs?: OperationTabSummary[];
  omittedTables?: number;
}) {
  const errors = Object.entries(a.errors).sort((x, y) => y[1] - x[1]);
  const causes = Object.entries(a.causes ?? {}).sort((x, y) => y[1] - x[1]);
  const tools = Object.entries(a.byTool ?? {}).sort((x, y) => y[1].totalMs - x[1].totalMs || y[1].calls - x[1].calls);
  const totalTableRows = tables.reduce((sum, t) => sum + t.rows.length, 0);
  const exportDiagnostics = (format: "json" | "md") => {
    const opts = { sessionId, apiVersion, tokens, wholeSession };
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    if (format === "json") {
      download(`agent-browser-diagnostics-${stamp}.json`, JSON.stringify(maskedDiagnosticBundle(a, opts), null, 2), "application/json;charset=utf-8");
    } else {
      download(`agent-browser-diagnostics-${stamp}.md`, formatDiagnosticMarkdown(a, opts), "text/markdown;charset=utf-8");
    }
  };
  const exportTables = (format: "csv" | "md") => {
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    if (format === "csv") download(`agent-browser-tables-${stamp}.csv`, tablesToCsv(tables), "text/csv;charset=utf-8");
    else download(`agent-browser-tables-${stamp}.md`, tablesToMarkdown(tables), "text/markdown;charset=utf-8");
  };
  return <details className="workspace-section browser-activity" data-surface-origin="panel">
    <summary>브라우저 작업 성과</summary>
    <p className="muted">이 대화에서 불러온 기록만 셉니다. 여러 단계를 묶은 실행은 한 번으로 세고, 확인은 단계마다 셉니다.</p>
    {a.calls > 0 && (
      <div className="activity-stat-row">
        <StatCardView label="브라우저 호출" value={`${display(a.calls)}회`} tone="accent" />
        <StatCardView label="조건 검증" value={`${display(a.verified)}건`} tone="success" />
        {a.failed > 0 && <StatCardView label="실패·중단" value={`${display(a.failed)}회`} tone="danger" />}
      </div>
    )}
    <dl className="activity-grid">
      <div><dt>브라우저 호출</dt><dd>{display(a.calls)}회</dd></div>
      <div><dt>조건 검증</dt><dd>{display(a.verified)}건</dd></div>
      <div><dt>실패·중단</dt><dd>{display(a.failed)}회</dd></div>
      <div><dt>실행 불확실</dt><dd>{display(a.unknown)}회</dd></div>
      <div><dt>호출 시간 합계</dt><dd>{duration(a.totalMs,a.measured)}</dd></div>
      <div><dt>조건 대기 합계</dt><dd>{a.waits ? duration(a.waitMs,a.measuredWaits) : "대기 없음"}</dd></div>
      <div><dt>실패 후 재확인</dt><dd>{display(a.rechecked)}회</dd></div>
      <div><dt>{wholeSession ? "전체 세션" : "불러온 기록"} 토큰</dt><dd>{display(tokens)}</dd></div>
      {a.latency.calls.measured > 0 && <div><dt>호출 중앙값</dt><dd>{duration(a.latency.calls.p50Ms!,1)}</dd></div>}
      {a.latency.calls.measured > 0 && <div><dt>호출 p95</dt><dd>{duration(a.latency.calls.p95Ms!,1)}</dd></div>}
      {a.latency.waits.measured > 0 && <div><dt>대기 중앙값</dt><dd>{duration(a.latency.waits.p50Ms!,1)}</dd></div>}
      {a.latency.waits.measured > 0 && <div><dt>대기 p95</dt><dd>{duration(a.latency.waits.p95Ms!,1)}</dd></div>}
    </dl>
    <p className="muted">{a.calls ? "시간 기록이 있는 호출 " + a.measured + "/" + a.calls + "회" + (a.waits ? "와 개별 대기 " + a.measuredWaits + "/" + a.waits + "회" : "") + "를 합산했습니다." : "아직 집계할 브라우저 호출이 없습니다."} 코드 내부 호출은 보고된 상태만 집계합니다.</p>
    {a.measured > 0 && <p className="muted">p95는 측정한 시간의 95%가 이 값 이하라는 뜻입니다.</p>}
    <p className="muted">재확인은 같은 요청의 같은 작업에서 실패 후 다시 읽거나 조건을 확인한 횟수입니다. 최종 완료 여부는 별도로 확인하세요.</p>
    {causes.length > 0 && (
      <SegmentedBarWidget
        label="실패가 몰린 곳"
        parts={causes.slice(0, 6).map(([name, n]) => ({ label: name, value: n, tone: "warning" as const }))}
        unit="회"
      />
    )}
    {causes.length > 0 && <ul aria-label="실패가 몰린 곳">{causes.map(([name, n]) => <li key={name}>{name} · {n}회</li>)}</ul>}
    {errors.length > 0 && <ul aria-label="실패 원인별 횟수">{errors.map(([name,n])=><li key={name}>{errorName(name)} · {n}회</li>)}</ul>}
    {tools.length > 0 && tools.some(([, m]) => m.measured > 0) && (
      <ChartWidget
        title="도구별 누적 소요 시간"
        type="bar"
        labels={tools.slice(0, 6).map(([name]) => toolLabel(name) ?? name)}
        series={[{ name: "ms", values: tools.slice(0, 6).map(([, m]) => Math.round(m.totalMs)), tone: "accent" }]}
        unit="ms"
      />
    )}
    {tools.length > 0 && <ul aria-label="도구별 지연 및 실패">{tools.slice(0, 8).map(([name, m]) => <li key={name}>{toolLabel(name) ?? name} · {m.calls}회{m.failed ? ` (실패 ${m.failed})` : ""}{m.measured ? ` · ${duration(m.totalMs, m.measured)}` : ""}</li>)}</ul>}
    {a.calls > 0 && <div className="toolbar" aria-label="로컬 진단 내보내기">
      <button type="button" className="quiet" onClick={() => exportDiagnostics("json")}>진단 JSON 내보내기</button>
      <button type="button" className="quiet" onClick={() => exportDiagnostics("md")}>진단 MD 내보내기</button>
    </div>}
    {operationTabs.length > 1 && <div aria-label="멀티탭 작업 현황">
      <strong>연결된 작업 탭 ({operationTabs.length}개)</strong>
      <p className="muted">이 작업에서 탭을 식별할 수 있는 호출만 집계합니다.</p>
      <ul>{operationTabs.map(t => <li key={t.tabId}>탭 {t.tabId}{t.current ? " (현재)" : ""} · 호출 {t.calls}회{t.tables ? ` · 추출 표 ${t.tables}개` : ""}</li>)}</ul>
    </div>}
    {tables.length > 0 && <div aria-label="추출 표 일괄 내보내기">
      <strong>추출된 표 ({tables.length}개 · {display(totalTableRows)}행)</strong>
      <p className="muted">이 세션에서 불러온 표의 실제 내용이 파일에 포함됩니다. 공유 전에 확인하세요.</p>
      {tables.some(t => t.truncated) && <p role="status">일부 표에는 추출된 범위만 포함됩니다.</p>}
      {omittedTables > 0 && <p role="status">처음 {tables.length}개 표만 내보냅니다. 제외된 표는 {omittedTables}개입니다.</p>}
      <div className="toolbar">
        <button type="button" className="quiet" onClick={() => exportTables("csv")}>CSV 일괄 내보내기</button>
        <button type="button" className="quiet" onClick={() => exportTables("md")}>Markdown 일괄 내보내기</button>
      </div>
    </div>}
  </details>;
}
