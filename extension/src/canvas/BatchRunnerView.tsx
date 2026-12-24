import { useEffect, useRef, useState } from "react";
import {
  callAutomationBridge,
  openAutomationCanvas,
  type BatchJob,
  type Playbook,
  type TabularData,
} from "../sidepanel/automation-types";

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const STATUS_LABEL: Record<string, string> = {
  pending: "대기",
  running: "실행 중",
  succeeded: "성공",
  failed: "실패",
  paused_handoff: "확인 대기(인계)",
  skipped: "건너뜀",
};

export function BatchRunnerView({ batchId }: { batchId?: string }) {
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [batches, setBatches] = useState<BatchJob[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState(batchId ?? "");
  const [job, setJob] = useState<BatchJob | null>(null);

  // Builder state
  const [name, setName] = useState("");
  const [playbookId, setPlaybookId] = useState("");
  const [filePath, setFilePath] = useState("");
  const [sheetName, setSheetName] = useState("");
  const [parsed, setParsed] = useState<TabularData | null>(null);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [allowUnattendedWrite, setAllowUnattendedWrite] = useState(false);

  // Runner state
  const [running, setRunning] = useState(false);
  const stopRef = useRef(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const refreshLists = async () => {
    const [pbRes, bRes] = await Promise.all([
      callAutomationBridge<{ playbooks: Playbook[] }>("playbook.list"),
      callAutomationBridge<{ batches: BatchJob[] }>("batch.list"),
    ]);
    setPlaybooks(pbRes.playbooks ?? []);
    setBatches(bRes.batches ?? []);
    if (!playbookId && pbRes.playbooks?.[0]) setPlaybookId(pbRes.playbooks[0].id);
  };

  useEffect(() => {
    void refreshLists().catch(err => setError(err instanceof Error ? err.message : String(err)));
    return () => {
      stopRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedBatchId) {
      setJob(null);
      return;
    }
    let live = true;
    void callAutomationBridge<{ batch: BatchJob | null }>("batch.get", { id: selectedBatchId })
      .then(res => { if (live) setJob(res.batch ?? null); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [selectedBatchId]);

  const selectedPlaybook = playbooks.find(p => p.id === playbookId);

  const autoMapColumns = (data: TabularData, pb: Playbook | undefined) => {
    const next: Record<string, string> = {};
    for (const v of pb?.variables ?? []) {
      const exact = data.columns.find(c => c.toLowerCase() === v.name.toLowerCase() || c.toLowerCase() === v.label.toLowerCase());
      if (exact) next[v.name] = exact;
    }
    setColumnMap(next);
  };

  const handleFileUpload = async (file: File) => {
    setError("");
    setStatus("");
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ""));
    try {
      let res: { data: TabularData };
      if (ext === "xlsx" || ext === "xls" || ext === "ods") {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
        res = await callAutomationBridge<{ data: TabularData }>("batch.parseInline", {
          format: ext,
          base64: btoa(binary),
          ...(sheetName.trim() ? { sheet: sheetName.trim() } : {}),
        });
      } else if (ext === "csv" || ext === "tsv" || ext === "json") {
        const text = await file.text();
        res = await callAutomationBridge<{ data: TabularData }>("batch.parseInline", { format: ext, text });
      } else {
        throw new Error("CSV, TSV, JSON, XLSX(.xls/.ods) 파일만 지원합니다.");
      }
      setParsed(res.data);
      autoMapColumns(res.data, selectedPlaybook);
      setStatus(`${res.data.rows.length}행 · ${res.data.columns.length}열 파싱 완료`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleParseLocalPath = async () => {
    if (!filePath.trim()) return;
    setError("");
    setStatus("");
    try {
      const res = await callAutomationBridge<{ data: TabularData }>("batch.parseFile", {
        path: filePath.trim(),
        ...(sheetName.trim() ? { sheet: sheetName.trim() } : {}),
      });
      setParsed(res.data);
      autoMapColumns(res.data, selectedPlaybook);
      setStatus(`로컬 파일에서 ${res.data.rows.length}행을 불러왔습니다.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const createBatch = async () => {
    if (!parsed || !playbookId) return;
    setError("");
    try {
      const res = await callAutomationBridge<{ batch: BatchJob }>("batch.create", {
        name: name.trim() || `${selectedPlaybook?.name ?? "배치"} (${parsed.rows.length}행)`,
        playbookId,
        data: parsed,
        columnMap,
        allowUnattendedWrite,
      });
      setJob(res.batch);
      setSelectedBatchId(res.batch.id);
      await refreshLists();
      setStatus(`배치 '${res.batch.name}' 생성 완료 (${res.batch.rows.length}행)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runSequential = async () => {
    if (!job || running) return;
    setError("");
    setRunning(true);
    stopRef.current = false;
    try {
      await callAutomationBridge("batch.control", { id: job.id, action: "resume" });
      while (!stopRef.current) {
        const res = await callAutomationBridge<{ batch: BatchJob; done?: boolean }>("batch.runNext", { id: job.id });
        setJob(res.batch);
        if (res.done || res.batch.status === "paused" || res.batch.status === "cancelled" || res.batch.status === "completed") {
          break;
        }
      }
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const controlBatch = async (action: "pause" | "cancel" | "retryFailed") => {
    if (!job) return;
    stopRef.current = true;
    try {
      const res = await callAutomationBridge<{ batch: BatchJob }>("batch.control", { id: job.id, action });
      setJob(res.batch);
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const exportFailed = async () => {
    if (!job) return;
    try {
      const res = await callAutomationBridge<{ csv: string; filename: string }>("batch.exportFailedCsv", { id: job.id });
      downloadText(res.filename, res.csv, "text/csv;charset=utf-8");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const succeeded = job?.rows.filter(r => r.status === "succeeded").length ?? 0;
  const failed = job?.rows.filter(r => r.status === "failed").length ?? 0;
  const pausedRows = job?.rows.filter(r => r.status === "paused_handoff").length ?? 0;
  const retryable = failed + pausedRows;
  const total = job?.rows.length ?? 0;

  return (
    <section className="batch-runner-root" aria-label="로컬 파일 웹 배치 러너">
      <div className="canvas-toolbar">
        <label className="canvas-select-label">
          배치 작업 선택
          <select value={selectedBatchId} disabled={running} onChange={e => setSelectedBatchId(e.target.value)}>
            <option value="">+ 새 배치 만들기</option>
            {batches.map(b => (
              <option key={b.id} value={b.id}>
                [{b.status}] {b.name} ({b.rows.length}행)
              </option>
            ))}
          </select>
        </label>
        {status && <span className="canvas-status">{status}</span>}
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {!job ? (
        <div className="batch-builder">
          <h2>새 로컬 파일 → 웹 순차 배치</h2>
          <p className="muted">CSV, JSON, XLSX(Rust Bridge calamine 파싱)를 읽어 단일 작업 탭에서 1행씩 안전하게 순차 실행합니다.</p>
          <div className="batch-form-grid">
            <label>
              배치 이름
              <input value={name} onChange={e => setName(e.target.value)} placeholder="예: 12월 경비 정산 일괄 입력" />
            </label>
            <label>
              실행할 플레이북
              <select
                value={playbookId}
                onChange={e => {
                  setPlaybookId(e.target.value);
                  if (parsed) autoMapColumns(parsed, playbooks.find(p => p.id === e.target.value));
                }}
              >
                {playbooks.map(pb => (
                  <option key={pb.id} value={pb.id}>{pb.name} ({pb.steps.length}단계)</option>
                ))}
              </select>
            </label>
          </div>

          <div className="batch-source-box">
            <label>
              파일 선택 (CSV / JSON / XLSX)
              <input
                type="file"
                accept=".csv,.tsv,.json,.xlsx,.xls,.ods"
                onChange={e => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleFileUpload(f);
                }}
              />
            </label>
            <div className="batch-path-row">
              <input
                value={filePath}
                onChange={e => setFilePath(e.target.value)}
                placeholder="또는 로컬 절대 경로 (예: C:\Work\expenses.xlsx)"
              />
              <input
                value={sheetName}
                onChange={e => setSheetName(e.target.value)}
                placeholder="시트명 (선택)"
              />
              <button type="button" onClick={() => void handleParseLocalPath()}>경로 불러오기</button>
            </div>
          </div>

          {parsed && (
            <div className="batch-mapping-box">
              <h3>컬럼 ↔ 플레이북 변수 매핑 ({parsed.rows.length}행 미리보기)</h3>
              {selectedPlaybook && selectedPlaybook.variables.length > 0 ? (
                <div className="batch-map-list">
                  {selectedPlaybook.variables.map(v => (
                    <label key={v.name}>
                      <code>{`{{${v.name}}}`}</code> ({v.label || v.name})
                      <select
                        value={columnMap[v.name] ?? ""}
                        onChange={e => setColumnMap(prev => ({ ...prev, [v.name]: e.target.value }))}
                      >
                        <option value="">(자동/기본값)</option>
                        {parsed.columns.map(col => (
                          <option key={col} value={col}>{col}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="muted">선택한 플레이북의 변수 이름과 파일 컬럼 이름이 같으면 자동으로 대입됩니다.</p>
              )}

              <label className="check">
                <input
                  type="checkbox"
                  checked={allowUnattendedWrite}
                  onChange={e => setAllowUnattendedWrite(e.target.checked)}
                />
                이 배치에 한해 제출·쓰기 단계 자동 실행 허용 (끄면 제출 전 일시정지)
              </label>

              <div className="canvas-toolbar-actions">
                <button type="button" className="primary" disabled={!playbookId} onClick={() => void createBatch()}>
                  배치 작업 생성 ({parsed.rows.length}행)
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="batch-live-view">
          <div className="audit-summary-bar">
            <strong>{job.name}</strong>
            <span className="status-pill">{job.status}</span>
            <span className="muted">성공 {succeeded} / 실패 {failed} / 전체 {total}행</span>
          </div>
          <div className="canvas-toolbar-actions">
            <button type="button" className="primary" disabled={running} onClick={() => void runSequential()}>
              {running ? "순차 실행 중…" : "순차 실행 / 이어서 진행"}
            </button>
            <button type="button" disabled={!running} onClick={() => void controlBatch("pause")}>일시정지</button>
            <button type="button" disabled={running || retryable === 0} onClick={() => void controlBatch("retryFailed")}>실패·대기 행 재시도 ({retryable})</button>
            <button type="button" disabled={retryable === 0} onClick={() => void exportFailed()}>실패 행 CSV 내보내기</button>
            <button type="button" className="stop" onClick={() => void controlBatch("cancel")}>중단</button>
          </div>

          <div className="rich-table-scroll">
            <table className="batch-progress-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>상태</th>
                  {job.columns.slice(0, 6).map(col => <th key={col}>{col}</th>)}
                  <th>비고 / 감사</th>
                </tr>
              </thead>
              <tbody>
                {job.rows.map(row => (
                  <tr key={row.index}>
                    <td>{row.index + 1}</td>
                    <td>{STATUS_LABEL[row.status] ?? row.status}</td>
                    {job.columns.slice(0, 6).map(col => <td key={col}>{row.values[col] ?? ""}</td>)}
                    <td>
                      {row.error && <span className="history-error">{row.error} </span>}
                      {row.auditId && (
                        <button type="button" className="quiet" onClick={() => openAutomationCanvas("audit", row.auditId)}>
                          감사 보기
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
