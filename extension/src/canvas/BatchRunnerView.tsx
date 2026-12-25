import { useEffect, useMemo, useRef, useState } from "react";
import {
  callAutomationBridge,
  openAutomationCanvas,
  type BatchPage, type BatchSummary, type BatchRow,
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
  needs_review: "처리 여부 확인",
};

const PAGE = 50;

export function BatchRunnerView({ batchId }: { batchId?: string }) {
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState(batchId ?? "");
  const [job, setJob] = useState<BatchPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const parseRev = useRef(0);
  const runRev = useRef(0);

  // Builder state
  const [name, setName] = useState("");
  const [playbookId, setPlaybookId] = useState("");
  const [filePath, setFilePath] = useState("");
  const [sheetName, setSheetName] = useState("");
  const [parsed, setParsed] = useState<TabularData | null>(null);
  const [manualMap, setManualMap] = useState<Record<string, string>>({});
  const [allowUnattendedWrite, setAllowUnattendedWrite] = useState(false);

  // Runner state
  const [running, setRunning] = useState(false);
  const stopRef = useRef(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const refreshLists = async () => {
    const [pbRes, bRes] = await Promise.all([
      callAutomationBridge<{ playbooks: Playbook[] }>("playbook.list"),
      callAutomationBridge<{ batches: BatchSummary[] }>("batch.list", {summary:true}),
    ]);
    setPlaybooks(pbRes.playbooks ?? []);
    setBatches(bRes.batches ?? []);
    if (pbRes.playbooks?.[0]) setPlaybookId(old => old || pbRes.playbooks[0]!.id);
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
    void callAutomationBridge<{ batch: BatchPage | null }>("batch.get", { id: selectedBatchId, offset, limit: PAGE })
      .then(({batch}) => {
        if (!live) return;
        setJob(old => old && batch && old.id === batch.id && old.revision > batch.revision ? old : batch);
        if (!batch) setError("배치가 삭제됐습니다.");
      })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [selectedBatchId, offset, reload]);

  useEffect(() => {
    const refresh = () => { if (!running && selectedBatchId) setReload(n => n + 1); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [running, selectedBatchId]);

  const selectedPlaybook = playbooks.find(p => p.id === playbookId);

  // Derive defaults from the playbook selected *now*. File parsing can finish
  // after the user has changed the playbook or selected a different sheet.
  const columnMap = useMemo(() => {
    const columns = parsed?.columns ?? [];
    const next: Record<string, string> = Object.create(null);
    for (const v of selectedPlaybook?.variables ?? []) {
      const names = [v.name, v.label].filter(Boolean);
      const exact = names.find(name => columns.includes(name));
      const folded = exact ? [] : columns.filter(c => names.some(n => c.toLowerCase() === n.toLowerCase()));
      if (exact) next[v.name] = exact;
      else if (folded.length === 1) next[v.name] = folded[0]!;
    }
    return { ...next, ...manualMap };
  }, [selectedPlaybook, parsed, manualMap]);

  const discardPreview = () => {
    setError("");
    setStatus("");
    setParsed(null);
    setManualMap({});
    setAllowUnattendedWrite(false);
    return ++parseRev.current;
  };

  const handleFileUpload = async (file: File) => {
    const rev = discardPreview();
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ""));
    try {
      if (file.size > 10 * 1024 * 1024) throw Error("파일은 10 MiB 이하만 읽을 수 있습니다.");
      let res: { data: TabularData };
      if (ext === "xlsx" || ext === "xls" || ext === "ods") {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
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
      if (rev !== parseRev.current) return;
      setParsed(res.data);
      setStatus(`${res.data.rows.length}행 · ${res.data.columns.length}열 파싱 완료`);
    } catch (err) {
      if (rev === parseRev.current) setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleParseLocalPath = async () => {
    if (!filePath.trim()) return;
    const rev = discardPreview();
    try {
      const res = await callAutomationBridge<{ data: TabularData }>("batch.parseFile", {
        path: filePath.trim(),
        ...(sheetName.trim() ? { sheet: sheetName.trim() } : {}),
      });
      if (rev !== parseRev.current) return;
      setParsed(res.data);
      setStatus(`로컬 파일에서 ${res.data.rows.length}행을 불러왔습니다.`);
    } catch (err) {
      if (rev === parseRev.current) setError(err instanceof Error ? err.message : String(err));
    }
  };

  const createBatch = async () => {
    if (!parsed || !playbookId) return;
    setError("");
    try {
      const res = await callAutomationBridge<{ batch: BatchSummary }>("batch.create", {
        summary: true,
        name: name.trim() || `${selectedPlaybook?.name ?? "배치"} (${parsed.rows.length}행)`,
        playbookId,
        data: parsed,
        columnMap,
        allowUnattendedWrite,
      });
      setOffset(0);
      setSelectedBatchId(res.batch.id);
      await refreshLists();
      setStatus(`배치 '${res.batch.name}' 생성 완료 (${res.batch.total}행)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runSequential = async () => {
    if (!job || running) return;
    const id = job.id, rev = ++runRev.current;
    setError("");
    setRunning(true);
    stopRef.current = false;
    try {
      await callAutomationBridge("batch.control", { id, action: "resume", summary: true });
      while (!stopRef.current) {
        const res = await callAutomationBridge<{ batch: BatchSummary; row?: Omit<BatchRow, "values">; done?: boolean }>("batch.runNext", { id, delta: true });
        if (rev !== runRev.current) break;
        setJob(old => {
          if (!old || old.id !== id || res.batch.revision < old.revision) return old;
          const row = res.row;
          return { ...old, ...res.batch, rows: row ? old.rows.map(r => r.index === row.index ? { ...row, values: r.values } : r) : old.rows };
        });
        if (res.done || res.batch.status !== "running") {
          if (res.row && res.batch.status === "paused") setOffset(Math.floor(res.row.index / PAGE) * PAGE);
          break;
        }
      }
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setReload(n => n + 1);
    } finally {
      if (stopRef.current) setReload(n => n + 1);
      setRunning(false);
    }
  };

  const controlBatch = async (action: "pause" | "cancel" | "retryFailed" | "reviewSkip" | "reviewRetry", rowIndex?: number) => {
    if (!job) return;
    stopRef.current = true;
    runRev.current++;
    try {
      await callAutomationBridge("batch.control", { id: job.id, action, rowIndex, summary: true });
      setReload(n => n + 1);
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

  const stopped = job?.status === "cancelled";

  return (
    <section className="batch-runner-root" aria-label="로컬 파일 웹 배치 러너">
      <div className="canvas-toolbar">
        <label className="canvas-select-label">
          배치 작업 선택
          <select value={selectedBatchId} disabled={running} onChange={e => { discardPreview(); setOffset(0); setJob(null); setSelectedBatchId(e.target.value); }}>
            <option value="">+ 새 배치 만들기</option>
            {batches.map(b => (
              <option key={b.id} value={b.id}>
                [{b.status}] {b.name} ({b.total}행)
              </option>
            ))}
          </select>
        </label>
        {status && <span className="canvas-status">{status}</span>}
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {selectedBatchId && !job ? <p role="status">{error || "배치 불러오는 중…"}</p> : !job ? (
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
                  setManualMap({});
                  setAllowUnattendedWrite(false);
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
                onChange={e => { discardPreview(); setFilePath(e.target.value); }}
                placeholder="또는 로컬 절대 경로 (예: C:\Work\expenses.xlsx)"
              />
              <input
                value={sheetName}
                onChange={e => { discardPreview(); setSheetName(e.target.value); }}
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
                        onChange={e => {
                          const value = e.target.value;
                          setManualMap(prev => ({ ...prev, [v.name]: value }));
                          setAllowUnattendedWrite(false);
                        }}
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
            <span className="muted">성공 {job.succeeded} / 실패 {job.failed} / 전체 {job.total}행</span>
          </div>
          <div className="canvas-toolbar-actions">
            <button type="button" className="primary" disabled={running || stopped || job.status === "completed" || job.needsReview > 0 || job.paused > 0} onClick={() => void runSequential()}>
              {running ? "순차 실행 중…" : "순차 실행 / 이어서 진행"}
            </button>
            <button type="button" disabled={!running} onClick={() => void controlBatch("pause")}>일시정지</button>
            <button type="button" disabled={running || stopped || job.failed === 0} onClick={() => void controlBatch("retryFailed")}>실패 행 재시도 ({job.failed})</button>
            <button type="button" disabled={job.failed + job.paused + job.needsReview === 0} onClick={() => void exportFailed()}>실패 행 CSV 내보내기</button>
            <button type="button" className="stop" disabled={stopped || job.status === "completed"} onClick={() => void controlBatch("cancel")}>중단</button>
          </div>

          {job.paused > 0 && <p role="status">자동화 탭의 인박스에서 인계를 확인하세요.</p>}
          {job.needsReview > 0 && <p role="alert">처리 결과를 모르는 행이 {job.needsReview}개 있습니다. 실제 탭에서 먼저 확인하세요.</p>}
          <div className="canvas-toolbar-actions">
            <button type="button" disabled={running || !offset} onClick={() => setOffset(Math.max(0,offset - PAGE))}>이전</button>
            <span>{Math.min(job.total,offset+1)}–{Math.min(job.total,offset+PAGE)} / {job.total}행</span>
            <button type="button" disabled={running || offset + PAGE >= job.total} onClick={() => setOffset(offset + PAGE)}>다음</button>
            <button type="button" disabled={running} onClick={() => {setOffset(Math.floor(job.currentRow / PAGE)*PAGE);setReload(n=>n+1);}}>현재 행 보기</button>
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
                      {row.status === "needs_review" && !stopped && <>
                        <button type="button" disabled={running} onClick={() => void controlBatch("reviewSkip", row.index)}>처리 확인 · 건너뛰기</button>
                        <button type="button" disabled={running} onClick={() => void controlBatch("reviewRetry", row.index)}>미실행 확인 · 대기열 복귀</button>
                      </>}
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
