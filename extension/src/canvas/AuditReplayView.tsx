import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import "../sidepanel/automation/hub.css";
import { trouble, type Message } from "../sidepanel/automation/hub";
import { Facts, Notice, Result } from "../sidepanel/automation/parts";
import { outcome, recordText, runText, sourceText, took, when } from "../sidepanel/automation/text";
import { callAutomationBridge, openAutomationCanvas, type AuditRun, type AuditStep, type AuditSummary } from "../sidepanel/automation-types";
import { download } from "../sidepanel/workbench-state";

/** A picture from anywhere else would tell that place who looks at the record. */
const PICTURE = /^data:image\/(?:png|jpeg|webp);base64,/i;
const exactly = (ms: number) => new Date(ms).toLocaleString("ko-KR");
/** What went wrong in a step, or why it was left out. */
const remark = (step: AuditStep) => runText(step.diffSummary);

const report = (run: AuditRun) => [
  `# 실행 기록: ${run.title}`, "",
  `- 결과: ${outcome(run.status).text}`, `- 시작: ${exactly(run.startedAt)}`, `- 걸린 시간: ${took(run.finishedAt - run.startedAt)}`,
  ...(sourceText(run.source) ? [`- 실행한 곳: ${sourceText(run.source)}`] : []),
  ...(run.summary ? [`- 요약: ${runText(run.summary)}`] : []), "",
  "## 단계", "",
  ...run.steps.map((step, i) => `${i + 1}. ${recordText(step)} — ${outcome(step.outcome).text}${remark(step) ? `: ${remark(step).replace(/\s+/g, " ")}` : ""}`), "",
].join("\n");

/** Chrome shows a tab in the background only to the debugger that 정밀 조작 uses. */
function Unseen() {
  const [precise, setPrecise] = useState(true);
  useEffect(() => { void chrome.storage.local.get("trustedInput").then(({ trustedInput }) => setPrecise(trustedInput === true)); }, []);
  return !precise && <p className="muted">작업 탭이 뒤에 있으면 화면을 남기지 못합니다. ‘정밀 조작’을 켜면 뒤에 있는 탭도 남깁니다. <button type="button" className="quiet" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL("src/options/index.html#work") })}>설정 열기</button></p>;
}

/** What a run did, step by step, and the screen it stopped at. */
export function AuditReplayView({ auditId }: { auditId: string }) {
  const [runs, setRuns] = useState<AuditSummary[]>(), [id, setId] = useState(auditId), [run, setRun] = useState<AuditRun | null>(), [at, setAt] = useState(0), [problem, setProblem] = useState<Message>();
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let live = true;
    void callAutomationBridge<{ runs?: AuditSummary[] }>("audit.list", { summary: true }).then(({ runs = [] }) => {
      if (!live) return;
      setRuns(runs);
      setId(old => old || runs[0]?.id || "");
    }, error => { if (live) setProblem(trouble(error)); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!id) return;
    let live = true;
    setRun(undefined); setProblem(undefined);
    void callAutomationBridge<{ run?: AuditRun | null }>("audit.get", { id }).then(({ run }) => {
      if (!live) return;
      setRun(run ?? null);
      // Where it stopped is what brings people here.
      setAt(Math.max(0, run?.steps.findIndex(step => outcome(step.outcome).tone === "bad") ?? 0));
    }, error => { if (live) setProblem(trouble(error)); });
    return () => { live = false; };
  }, [id]);
  const steps = run?.steps ?? [], step = steps[at];
  const keys = (event: KeyboardEvent) => {
    const next = at + ({ ArrowDown: 1, ArrowUp: -1 }[event.key] ?? 0);
    if (next === at || !steps[next]) return;
    event.preventDefault();
    setAt(next);
    list.current?.querySelectorAll("button")[next]?.focus();
  };
  return <section className="hub record-page" aria-label="실행 기록">
    {!!runs?.length && <div className="page-bar"><label>기록 <select value={id} onChange={event => setId(event.target.value)}>
      {!runs.some(run => run.id === id) && <option value={id}>고른 기록</option>}
      {runs.map(run => <option key={run.id} value={run.id}>{when(run.finishedAt)} · {run.title} · {outcome(run.status).text}</option>)}
    </select></label></div>}
    {problem ? <Notice message={problem} /> : run === null ? <p className="hub-empty">지워진 기록입니다. 기록은 최근 50번, 7일까지 남습니다.</p>
      : runs && !runs.length && !id ? <p className="hub-empty">아직 기록이 없습니다. 플레이북을 실행하면 단계마다 한 일을 남깁니다. 최근 50번, 7일까지 보관합니다.</p>
      : !run && <p className="hub-empty" role="status">불러오는 중…</p>}
    {run && <>
      <h2>{run.title}</h2>
      <p className="muted"><Facts of={[<Result status={run.status} />, when(run.finishedAt), sourceText(run.source), took(run.finishedAt - run.startedAt)]} /></p>
      {outcome(run.status).tone !== "ok" && run.summary && <p>{runText(run.summary)}</p>}
      <div className="hub-actions page-actions">
        {run.batchId && <button type="button" onClick={() => openAutomationCanvas("batch", run.batchId)}>표 열기</button>}
        <button type="button" onClick={() => download(`${run.id}.md`, report(run), "text/markdown;charset=utf-8")}>보고서 저장</button>
        <button type="button" onClick={() => download(`${run.id}.json`, JSON.stringify(run, null, 2), "application/json")}>JSON 저장</button>
      </div>
      {!steps.length && <p className="hub-empty">기록할 만한 단계가 없었습니다. 누르기, 입력, 이동, 실패를 남깁니다.</p>}
      {step && <div className="record-body">
        <ol className="hub-steps" ref={list} onKeyDown={keys}>{steps.map((own, i) => <li key={i}>
          <button type="button" className="hub-link" aria-current={i === at ? "step" : undefined} onClick={() => setAt(i)}><span className="hub-tag">{i + 1}</span><span className="hub-text">{recordText(own)}</span>{own.outcome !== "ok" && <Result status={own.outcome} />}</button>
        </li>)}</ol>
        <div className="record-step" role="region" aria-label="고른 단계">
          <h3>{at + 1}. {recordText(step)}</h3>
          <p className="muted"><Facts of={[<Result status={step.outcome} />, new Date(step.atMs).toLocaleTimeString("ko-KR"), step.url]} /></p>
          {remark(step) && <p>{remark(step)}</p>}
          {step.thumbnailDataUrl && PICTURE.test(step.thumbnailDataUrl) ? <img src={step.thumbnailDataUrl} alt={step.outcome === "ok" ? "마쳤을 때의 화면" : "멈췄을 때의 화면"} /> : step.outcome !== "ok" && <Unseen />}
          {step.paramsRedacted !== undefined && <details><summary>실행한 내용</summary><pre>{JSON.stringify(step.paramsRedacted, null, 2)}</pre></details>}
        </div>
      </div>}
    </>}
  </section>;
}
