import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../sidepanel/automation/hub.css";
import { Attention, type Waiting } from "../sidepanel/automation/Attention";
import { trouble, type Message } from "../sidepanel/automation/hub";
import { Check, Choose, Facts, Field, Form, Notice } from "../sidepanel/automation/parts";
import { batchFacts, count, explain, outcome, runText } from "../sidepanel/automation/text";
import { onAutomationChange } from "../sidepanel/automation-events";
import {
  callAutomationBridge, openAutomationCanvas, type BatchPage, type BatchRow, type BatchSummary, type HandoffPause, type Playbook,
  type TabularData,
} from "../sidepanel/automation-types";
import { focusTab } from "../sidepanel/focus-tab";
import { SessionMenu } from "../sidepanel/SessionActions";
import { download } from "../sidepanel/workbench-state";
import { ACCEPT, cleanPath, readTable } from "./table-file";

const PAGE = 50;
/** The table shows what a row is about; the rest of a wide one is only used by the playbook. */
const COLUMNS = 6;
const WAITS: Message = { text: "다른 작업이 브라우저를 쓰고 있어 기다립니다." };

/** Runs a playbook once for each row of a table. */
export function BatchRunnerView({ batchId = "", playbookId = "" }: { batchId?: string; playbookId?: string }) {
  const [id, setId] = useState(batchId), [running, setRunning] = useState(false), [batches, setBatches] = useState<BatchSummary[]>(), [playbooks, setPlaybooks] = useState<Playbook[]>(), [problem, setProblem] = useState<Message>();
  const load = useCallback(async () => {
    try {
      const [made, saved] = await Promise.all([callAutomationBridge<{ batches?: BatchSummary[] }>("batch.list", { summary: true }), callAutomationBridge<{ playbooks?: Playbook[] }>("playbook.list")]);
      setBatches(made.batches ?? []); setPlaybooks(saved.playbooks ?? []); setProblem(undefined);
    } catch (error) { setProblem(trouble(error)); }
  }, []);
  useEffect(() => {
    void load();
    return onAutomationChange(what => { if (["", "batch", "playbook"].includes(what)) void load(); });
  }, [load]);
  const show = (next: string) => {
    setId(next);
    // Reloading the page comes back to the same job.
    history.replaceState(null, "", `?${new URLSearchParams({ mode: "batch", ...(next && { batchId: next }) })}`);
  };
  return <section className="hub table-page" aria-label="표로 실행">
    {!!batches?.length && <div className="page-bar">
      <label>작업 <select value={id} disabled={running} onChange={event => show(event.target.value)}>
        <option value="">새 작업</option>
        {batches.map(batch => <option key={batch.id} value={batch.id}>{batch.name} · {batchFacts(batch).state} · {count(batch.total)}행</option>)}
      </select></label>
      {id && <button type="button" disabled={running} onClick={() => show("")}>새로 만들기</button>}
    </div>}
    {problem && <Notice message={{ ...problem, actions: [{ label: "다시 시도", run: () => void load() }] }} />}
    {id ? <Job key={id} id={id} running={running} setRunning={setRunning} /> : playbooks && <NewJob playbooks={playbooks} first={playbookId} created={show} />}
  </section>;
}

/** The column each input takes its value from: one of the same name, unless the user picks another. */
function columnsFor(playbook: Playbook | undefined, table: TabularData | undefined): Record<string, string> {
  const columns = table?.columns ?? [], found: Record<string, string> = Object.create(null);
  for (const { name, label } of playbook?.variables ?? []) {
    const names = [name, label].filter(Boolean), exact = names.find(own => columns.includes(own));
    // Two columns that differ only in upper and lower case are no answer.
    const alike = columns.filter(column => names.some(own => own.toLowerCase() === column.toLowerCase()));
    if (exact) found[name] = exact; else if (alike.length === 1) found[name] = alike[0]!;
  }
  return found;
}

function NewJob({ playbooks, first, created }: { playbooks: Playbook[]; first: string; created: (id: string) => void }) {
  // Without steps there is nothing to run by itself.
  const usable = playbooks.filter(playbook => playbook.steps.length);
  // One that is saved meanwhile changes the list, not the choice.
  const [chosen, setChosen] = useState(() => (usable.find(({ id }) => id === first) ?? usable[0])?.id ?? ""), playbook = usable.find(({ id }) => id === chosen);
  const [source, setSource] = useState<File | string>(), [path, setPath] = useState(""), [table, setTable] = useState<TabularData>();
  const [picked, setPicked] = useState<Record<string, string>>({}), [allow, setAllow] = useState(false), [name, setName] = useState("");
  const [reading, setReading] = useState(false), [problem, setProblem] = useState<Message>(), latest = useRef(0);
  const columns = useMemo(() => ({ ...columnsFor(playbook, table), ...picked }), [playbook, table, picked]);
  /** Leave to write was given for the table, the columns and the steps the user saw. */
  const forget = () => { setPicked({}); setAllow(false); };
  useEffect(() => setAllow(false), [playbook?.id, playbook?.updatedAt]);
  const read = async (from: File | string, sheet?: string) => {
    const mine = ++latest.current;
    setSource(from); setTable(undefined); forget(); setProblem(undefined); setReading(true);
    try {
      const data = await readTable(from, sheet);
      if (mine === latest.current) setTable(data);
    } catch (error) { if (mine === latest.current) setProblem(trouble(error)); }
    finally { if (mine === latest.current) setReading(false); }
  };
  if (!usable.length) return <p className="hub-empty">먼저 플레이북이 있어야 합니다. 사이드 패널의 자동화에서 녹화하거나 직접 만드세요.</p>;
  const label = typeof source === "string" ? source.split(/[\\/]/).pop()! : source?.name ?? "", rows = table?.rows.length ?? 0;
  const create = async () => {
    if (!playbook) throw Error("실행할 플레이북을 고르세요.");
    if (!table) throw Error("표 파일을 고르세요.");
    if (!rows) throw Error("표에 실행할 행이 없습니다. 첫 행은 열 이름으로 씁니다.");
    const missing = playbook.variables.find(v => v.required && !v.sensitive && !v.defaultValue?.trim() && !columns[v.name]);
    if (missing) throw Error(`‘${missing.label || missing.name}’에 넣을 열을 고르세요.`);
    const { batch } = await callAutomationBridge<{ batch: BatchSummary }>("batch.create", {
      summary: true, name: name.trim() || label.replace(/\.[^.]+$/, "") || playbook.name, playbookId: playbook.id, data: table, columnMap: columns, allowUnattendedWrite: allow,
    });
    created(batch.id);
  };
  return <>
    <h2>새 작업</h2>
    <p className="hub-lead">표의 행마다 플레이북을 한 번씩 실행합니다. 한 탭에서 한 행씩 차례로 하고, 멈춰도 이어서 할 수 있습니다.</p>
    <Form label={table ? `${count(rows)}행으로 작업 만들기` : "작업 만들기"} save={create}>
      <Choose label="실행할 플레이북" value={playbook?.id ?? ""} options={[...(playbook ? [] : [["", "고르세요"] as const]), ...usable.map(({ id, name }) => [id, name] as const)]} change={id => { setChosen(id); forget(); }} />
      <div>
        <label className="file-drop"><span>표 파일</span>
          <input type="file" accept={ACCEPT} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void read(file); }} />
          <b>{label || "파일을 여기에 놓거나 눌러서 고르세요"}</b>
          <small role="status">{reading ? "읽는 중…" : table ? `${count(rows)}행 · ${table.columns.length}열` : "CSV, 엑셀, JSON · 5,000행, 10MB까지"}</small>
        </label>
        <details><summary>파일 경로로 읽기</summary><div className="page-bar">
          <input aria-label="파일 경로" value={path} placeholder="예: C:\업무\거래처.xlsx" onChange={event => setPath(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (cleanPath(path)) void read(cleanPath(path)); } }} />
          <button type="button" disabled={!cleanPath(path) || reading} onClick={() => void read(cleanPath(path))}>읽기</button>
        </div><small>네트워크 폴더(\\서버\폴더)에 있는 파일도 읽습니다.</small></details>
        {problem && <Notice message={problem} />}
      </div>
      {table && <>
        {(table.sheets?.length ?? 0) > 1 && <Choose label="시트" value={table.sheet ?? ""} options={table.sheets!.map(sheet => [sheet, sheet])} change={sheet => void read(source!, sheet)} />}
        {rows > 0 && <Preview columns={table.columns} rows={table.rows.slice(0, 3)} />}
        {playbook && (playbook.variables.length ? <fieldset><legend>플레이북 입력값에 넣을 열</legend>{playbook.variables.map(v => <Choose key={v.name} label={v.label || v.name} value={columns[v.name] ?? ""}
          options={[["", v.defaultValue ? `기본값 (${v.defaultValue})` : "넣지 않음"], ...table.columns.map(column => [column, column] as const)]} change={column => { setPicked(old => ({ ...old, [v.name]: column })); setAllow(false); }} />)}</fieldset>
          : <p className="muted">입력값이 없는 플레이북이라 행마다 똑같이 실행합니다.</p>)}
        <Check label="확인 없이 제출·저장까지 실행" hint="끄면 제출·저장 단계에서 멈추고 확인을 기다립니다." on={allow} change={setAllow} />
        <Field label="작업 이름"><input value={name} placeholder={label.replace(/\.[^.]+$/, "")} onChange={event => setName(event.target.value)} /></Field>
      </>}
    </Form>
  </>;
}

/** The user's own columns, and how many more there are. */
function Heads({ columns }: { columns: string[] }) {
  const more = columns.length - COLUMNS;
  return <>{columns.slice(0, COLUMNS).map(column => <th key={column} title={column}>{column}</th>)}{more > 0 && <th>외 {more}열</th>}</>;
}
const Cells = ({ columns, values }: { columns: string[]; values: Record<string, string> }) => <>
  {columns.slice(0, COLUMNS).map(column => <td key={column} title={values[column]}>{values[column]}</td>)}{columns.length > COLUMNS && <td />}
</>;

/** What the file holds, before anything is made of it. */
const Preview = ({ columns, rows }: TabularData) => <div className="rich-table-scroll"><table className="batch-progress-table">
  <thead><tr><Heads columns={columns} /></tr></thead>
  <tbody>{rows.map((row, i) => <tr key={i}><Cells columns={columns} values={row} /></tr>)}</tbody>
</table></div>;

type Row = Omit<BatchRow, "values">;
const ROW_STATES: Partial<Record<Row["status"], string>> = { succeeded: "ok", needs_review: "execution_unknown" };
const pageOf = (index: number) => Math.floor(index / PAGE) * PAGE;

/** A job on its way. This page asks for one row after the other, so closing it pauses the job. */
function Job({ id, running, setRunning }: { id: string; running: boolean; setRunning: (on: boolean) => void }) {
  const [job, setJob] = useState<BatchPage | null>(), [offset, setOffset] = useState(0), [only, setOnly] = useState(false), [version, setVersion] = useState(0);
  const [message, setMessage] = useState<Message>(), [handoffs, setHandoffs] = useState<HandoffPause[]>([]), [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** `turn`: the run that may still change this page. `last`: the row it finished last. `follow`: the table shows the row that is running.
   * `held`: a row waits for the user, and the rest is to follow once it is done. */
  const turn = useRef(0), last = useRef<Row>(undefined), follow = useRef(false), met = useRef(false), reading = useRef(0), going = useRef(false), held = useRef(false);
  const goOn = useRef((_: BatchSummary) => {}), filtered = useRef(false);
  filtered.current = only;

  const load = useCallback(async () => {
    const mine = ++reading.current;
    const { batch } = await callAutomationBridge<{ batch: BatchPage | null }>("batch.get", { id, offset, limit: PAGE, ...(only && { only: "trouble" }) });
    if (mine !== reading.current) return;
    // A row may have finished while this page was on its way.
    setJob(old => old && batch && old.revision > batch.revision ? { ...old, rows: batch.rows.map(row => row.index === last.current?.index ? { ...last.current, values: row.values } : row) } : batch);
    if (batch && !met.current && batch.status !== "completed") setOffset(pageOf(batch.currentRow));
    met.current = true;
    if (batch) goOn.current(batch);
  }, [id, offset, only]);
  useEffect(() => { void load().catch(error => setMessage(trouble(error))); }, [load, version]);
  useEffect(() => onAutomationChange(what => { if (!going.current && ["", "batch", "handoff"].includes(what)) setVersion(n => n + 1); }), []);

  const waits = !!job?.paused;
  useEffect(() => {
    if (!waits) { setHandoffs([]); return; }
    let live = true;
    void callAutomationBridge<{ handoffs?: HandoffPause[] }>("handoff.list").then(({ handoffs = [] }) => { if (live) setHandoffs(handoffs); }, () => {});
    return () => { live = false; };
  }, [waits, version]);

  const control = async (action: string, rowIndex?: number) => {
    const { batch } = await callAutomationBridge<{ batch: BatchSummary }>("batch.control", { id, action, rowIndex, summary: true });
    return batch;
  };
  const halt = () => { turn.current++; going.current = held.current = false; setRunning(false); };
  /** Does what a button says and reads the job again; what the Bridge has against it is shown. */
  const act = async (action: () => Promise<unknown>, ...ids: string[]) => {
    setMessage(undefined); setBusy(new Set(ids));
    try { await action(); } catch (error) { setMessage(trouble(error)); }
    finally { setBusy(new Set()); setVersion(n => n + 1); }
  };
  const run = async (first = "resume") => {
    if (going.current) return;
    const mine = ++turn.current;
    let waiting = false;
    going.current = follow.current = true;
    setRunning(true); setOnly(false); setMessage(undefined);
    try {
      if (first !== "resume") await control(first);
      await control("resume");
      while (mine === turn.current) {
        const { batch, row, done, busy: taken } = await callAutomationBridge<{ batch: BatchSummary; row?: Row; done?: boolean; busy?: boolean }>("batch.runNext", { id, delta: true });
        if (mine !== turn.current) return;
        last.current = row;
        setJob(old => !old || batch.revision < old.revision ? old : { ...old, ...batch, rows: row ? old.rows.map(own => own.index === row.index ? { ...row, values: own.values } : own) : old.rows });
        const on = !done && batch.status === "running";
        // It may belong among the rows that are listed as wrong.
        if (row && row.status !== "succeeded") setVersion(n => n + 1);
        if (row && (follow.current || (!on && !filtered.current))) setOffset(pageOf(on ? Math.min(row.index + 1, batch.total - 1) : row.index));
        setMessage(old => taken ? WAITS : old === WAITS ? undefined : old);
        if (done) setMessage({ text: batch.failed ? `끝까지 했습니다. ${count(batch.failed)}행은 실패했습니다.` : "모든 행을 마쳤습니다.", bad: !!batch.failed });
        waiting = batch.paused > 0;
        if (!on) break;
      }
    } catch (error) { if (mine === turn.current) setMessage(trouble(error)); }
    if (mine === turn.current) { halt(); held.current = waiting; setVersion(n => n + 1); }
  };
  // Whoever settles the row, here or in the side panel, the job goes on where it was started.
  goOn.current = ({ status, paused, needsReview }) => {
    if (!held.current || paused) return;
    held.current = false;
    if (!needsReview && !["completed", "cancelled"].includes(status)) void run();
  };
  useEffect(() => {
    const leave = () => { if (going.current) { halt(); void control("pause").catch(() => {}); } };
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("pagehide", leave); leave();
      // A row may still be on its way: nothing follows it where nobody sees it.
      goOn.current = () => {};
    };
  }, [id]);

  const hub: Waiting = {
    lists: { handoffs }, busy, act,
    say: said => setMessage(said && { text: said.text, detail: said.detail, bad: said.bad }),
    tell: ({ status, summary = "" }) => {
      held.current = true;
      if (outcome(status).tone === "bad" && status !== "paused_handoff") setMessage({ ...explain(summary), bad: true });
    },
    reload: load,
    showTab: tabId => void focusTab(tabId).then(shown => { if (!shown) setMessage({ text: "탭이 닫혀 있습니다.", bad: true }); }),
  };

  if (job === null) return <p className="hub-empty" role="status">삭제된 작업입니다.</p>;
  if (!job) return message ? <Notice message={message} /> : <p className="hub-empty" role="status">불러오는 중…</p>;
  const { status, failed, needsReview, paused, total, succeeded, columns } = job, ended = status === "cancelled", { state, tone, facts } = batchFacts(job);
  const wrong = failed + needsReview + paused, listed = only ? wrong : total;
  const turnTo = (next: number) => { follow.current = false; setOffset(next); };
  return <>
    <h2>{job.name}</h2>
    <p className="muted"><Facts of={[<span className={tone && `hub-${tone}`}>{running ? "실행 중" : state}</span>, ...facts]} /></p>
    <progress aria-label="진행" max={total} value={status === "completed" ? total : succeeded + failed} />
    {message && <Notice message={message} onClose={() => setMessage(undefined)} />}
    <Attention hub={hub} batchId={id} />
    {waits && !handoffs.some(pause => pause.batchId === id && !pause.resolved) && <Notice message={{ text: "확인할 일이 있어 멈췄습니다.", detail: "사이드 패널의 자동화에서 확인하면 이어서 할 수 있습니다." }} />}
    {needsReview > 0 && !ended && <Notice message={{ text: `결과를 확인할 행이 ${count(needsReview)}개 있습니다.`, detail: "작업 탭에서 처리됐는지 확인한 뒤, 행마다 어떻게 할지 고르세요." }} />}
    <div className="hub-actions page-actions">
      {running ? <button type="button" onClick={() => { halt(); void act(() => control("pause")); }}>잠시 멈춤</button>
        : !ended && status !== "completed" && !blocked(job) && <button type="button" className="primary" onClick={() => void run()}>{succeeded + failed ? "이어서 실행" : "시작"}</button>}
      {!running && !ended && failed > 0 && !blocked(job) && <button type="button" onClick={() => void run("retryFailed")}>실패한 {count(failed)}행 다시 실행</button>}
      {wrong > 0 && <button type="button" onClick={() => void act(async () => {
        const { csv, filename } = await callAutomationBridge<{ csv: string; filename: string }>("batch.exportFailedCsv", { id });
        download(filename, csv, "text/csv;charset=utf-8");
      })}>문제 있는 행 저장 (CSV)</button>}
      {!ended && status !== "completed" && <SessionMenu label="작업 메뉴" actions={[{ label: "그만두기", confirm: "남은 행을 실행하지 않고 끝낼까요? 그만둔 작업은 이어서 할 수 없습니다.", run: () => { halt(); void act(() => control("cancel")); } }]} />}
      {running && <small>이 탭을 닫으면 멈춥니다. 다시 열어 이어서 할 수 있습니다.</small>}
    </div>
    {(wrong > 0 || only || total > PAGE) && <div className="page-bar">
      {(wrong > 0 || only) && <button type="button" aria-pressed={only} onClick={() => { setOnly(!only); turnTo(0); }}>{only ? "모든 행 보기" : `문제 있는 행만 보기 (${count(wrong)})`}</button>}
      {listed > PAGE && <span className="pager"><button type="button" disabled={!offset} onClick={() => turnTo(offset - PAGE)}>이전</button>{count(offset + 1)}–{count(Math.min(listed, offset + PAGE))} / {count(listed)}행<button type="button" disabled={offset + PAGE >= listed} onClick={() => turnTo(offset + PAGE)}>다음</button></span>}
    </div>}
    <div className="rich-table-scroll"><table className="batch-progress-table">
      <thead><tr><th>행</th><th>상태</th><Heads columns={columns} /></tr></thead>
      <tbody>{job.rows.map(row => {
        const { text, tone } = outcome(ROW_STATES[row.status] ?? row.status);
        return <tr key={row.index}><td>{row.index + 1}</td><td className="row-state">
          <span className={tone && `hub-${tone}`}>{text}</span>
          {row.error && <p>{runText(row.error)}</p>}
          {row.status === "needs_review" && !ended && !running && <><button type="button" onClick={() => void act(() => control("reviewSkip", row.index))}>처리됐음</button><button type="button" onClick={() => void act(() => control("reviewRetry", row.index))}>다시 실행</button></>}
          {row.auditId && <button type="button" className="quiet" onClick={() => openAutomationCanvas("audit", row.auditId)}>기록 보기</button>}
        </td><Cells columns={columns} values={row.values} /></tr>;
      })}</tbody>
    </table></div>
  </>;
}

/** Rows whose outcome the user has to settle before the next one may run. */
const blocked = (job: BatchSummary) => job.needsReview + job.paused > 0;
