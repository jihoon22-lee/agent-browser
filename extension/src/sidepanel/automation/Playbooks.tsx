import { useState, type ReactNode } from "react";
import { callAutomationBridge, openAutomationCanvas, type AuditSummary, type Playbook } from "../automation-types";
import { AlertIcon, CalendarIcon, CheckIcon, EyeIcon, PenIcon, PlayIcon, PlusIcon, TableIcon } from "../Icons";
import { SessionMenu, type SessionAction } from "../SessionActions";
import { download } from "../workbench-state";
import { Attention } from "./Attention";
import type { Hub } from "./hub";
import { Facts, Field, Form, LinkRow, ListHead, PageHead, Result, Row, RunButton } from "./parts";
import { batchFacts, conditionText, every, fixRequest, outcome, proseRequest, runText, sourceText, stepText, took, triggerText, when } from "./text";
import { firstValues, given, missingValue, ValueFields } from "./ValueFields";

export const NewMenu = ({ actions }: { actions: SessionAction[] }) =>
  <SessionMenu label="새로 만들기" className="hub-add" trigger={<><PlusIcon size={13} />새로 만들기</>} actions={actions} />;

export function PlaybookList({ hub }: { hub: Hub }) {
  const { playbooks } = hub.lists;
  return <>
    <ListHead count={playbooks?.length}><NewMenu actions={[
      hub.recording ? { label: "녹화 중지", detail: "지금까지 한 일을 단계로 적습니다", run: hub.record } : { label: "녹화로 만들기", detail: "Chrome 탭에서 한 번 해 보이면 단계로 적습니다", run: hub.record },
      { label: "SKILL.md 가져오기", detail: "파일로 받은 작업을 불러옵니다", run: () => hub.open({ name: "import" }) },
    ]} /></ListHead>
    {playbooks?.length === 0 && <p className="hub-empty">저장한 플레이북이 없습니다. 자주 하는 일을 한 번 해 보이면 다음부터는 버튼 하나로 실행합니다.</p>}
    {!!playbooks?.length && <ul className="hub-list">{playbooks.map(playbook => <Row key={playbook.id} title={playbook.name} lines={[<Facts of={facts(hub, playbook)} />]}
      onOpen={() => hub.open({ name: "playbook", id: playbook.id })}>
      <RunButton label={`${playbook.name} 실행`} busy={hub.busy.has(playbook.id)} onRun={() => hub.run(playbook)}><PlayIcon size={15} /></RunButton>
      <PlaybookMenu hub={hub} playbook={playbook} />
    </Row>)}</ul>}
  </>;
}

/** How the last run went, when the next one is, and which table is under way. */
function facts({ lists: { audits, handoffs, schedules, batches }, busy }: Hub, { id, variables, steps }: Playbook): ReactNode[] {
  if (busy.has(id)) return ["실행 중…"];
  if (!steps.length) return ["대화에서 실행"];
  const last = audits?.find(run => run.playbookId === id), table = batches?.find(batch => batch.playbookId === id && ["running", "paused"].includes(batch.status));
  const next = Math.min(...(schedules ?? []).flatMap(job => job.playbookId === id && job.enabled && job.nextDueAt ? job.nextDueAt : []));
  // A record keeps saying that its run stopped, also after the user has given it up.
  const givenUp = last?.status === "paused_handoff" && handoffs?.every(pause => pause.resolved || pause.playbookId !== id);
  return [
    ...(last ? [<Result status={givenUp ? "cancelled" : last.status} />, when(last.finishedAt)] : [variables.length > 0 && `입력값 ${variables.length}개`, audits && "최근 실행 없음"]),
    Number.isFinite(next) && `다음 ${when(next)}`,
    table && `표 ${batchFacts(table).facts[0]}`,
  ];
}

const unfinished = ({ status }: { status: string }) => !["completed", "cancelled"].includes(status);

function PlaybookMenu({ hub, playbook: { id, name, variables, steps }, page }: { hub: Hub; playbook: Playbook; page?: boolean }) {
  const { schedules, watches, batches } = hub.lists, count = (list?: Array<{ playbookId?: string }>) => list?.filter(job => job.playbookId === id).length ?? 0;
  const plans = count(schedules), tables = count(batches?.filter(unfinished)), watching = count(watches), notice = watching && `페이지 감시 ${watching}개는 알림만 보냅니다.`;
  const stops = [plans && `예약 ${plans}개`, tables && `표 작업 ${tables}개`].filter(Boolean).join("와 ");
  const jobs = stops ? `${stops}는 멈${notice ? `추고, ${notice}` : "춥니다."}` : notice;
  return <SessionMenu label={`${name} 메뉴`} actions={[
    ...(variables.length && steps.length ? [{ label: "값 바꿔서 실행", run: () => hub.open({ name: "run", id }) }] : []),
    ...(page ? [] : [{ label: "수정", run: () => hub.open({ name: "edit", id }) }]),
    { label: "SKILL.md로 내보내기", run: () => void hub.act(async () => {
      const { filename, markdown } = await callAutomationBridge<{ filename: string; markdown: string }>("playbook.exportSkill", { id });
      download(filename, markdown, "text/markdown;charset=utf-8");
      hub.say({ text: `${filename} 파일로 내보냈습니다.` });
    }) },
    { label: "이전 버전으로 되돌리기", confirm: "바로 전에 저장한 내용으로 바꿉니다. 지금 내용은 남지 않습니다.", run: () => void hub.act(async () => {
      await callAutomationBridge("playbook.rollback", { playbookId: id });
      await hub.reload("playbooks");
      hub.say({ text: "이전 버전으로 되돌렸습니다." });
    }) },
    { label: "삭제", confirm: `‘${name}’ 플레이북을 삭제할까요?${jobs ? ` 이 플레이북을 실행하는 ${jobs}` : ""}`, run: () => void hub.act(async () => {
      await callAutomationBridge("playbook.delete", { id });
      if (page) hub.back();
      hub.say({ text: `‘${name}’ 플레이북을 삭제했습니다.` });
      await hub.reload("playbooks");
    }) },
  ]} />;
}

export function PlaybookPage({ hub, playbook }: { hub: Hub; playbook: Playbook }) {
  const { id, name, steps } = playbook, { schedules, watches, batches, audits } = hub.lists, busy = hub.busy.has(id), prose = !steps.length;
  // An agent does what is only written down; everything else replays the steps.
  const task = prose ? { name, prompt: proseRequest(playbook) } : { name, playbookId: id };
  const runs = audits?.filter(run => run.playbookId === id).slice(0, 5);
  const plans = schedules?.filter(job => job.playbookId === id), watching = watches?.filter(watch => watch.playbookId === id);
  const tables = batches?.filter(batch => batch.playbookId === id && unfinished(batch));
  return <>
    <PageHead hub={hub} title={name} menu={<PlaybookMenu hub={hub} playbook={playbook} page />} />
    {playbook.description && <p className="hub-lead">{playbook.description}</p>}
    <Attention hub={hub} playbookId={id} />
    <div className="hub-actions">
      <button type="button" className="primary" disabled={busy} onClick={() => hub.run(playbook)}><PlayIcon size={13} />{prose ? "대화에서 실행" : busy ? "실행 중…" : "지금 실행"}</button>
      <button type="button" onClick={() => hub.open({ name: "edit", id })}><PenIcon size={13} />수정</button>
      {!prose && <button type="button" onClick={() => hub.draft(fixRequest(playbook))}>대화에서 고치기</button>}
    </div>
    <h3>이 플레이북으로 할 수 있는 일</h3>
    <ul className="hub-list">
      {plans?.map(job => <LinkRow key={job.id} icon={<CalendarIcon size={17} />} title="예약" detail={<Facts of={[triggerText(job.trigger), !job.enabled ? "멈춤" : job.nextDueAt && `다음 ${when(job.nextDueAt)}`]} />}
        onOpen={() => hub.open({ name: "schedule", id: job.id })} />)}
      {!plans?.length && <LinkRow icon={<CalendarIcon size={17} />} title="예약" detail={prose ? "정한 시각에 에이전트에게 맡기기" : plans && "설정 안 함"} onOpen={() => hub.open({ name: "schedule", preset: task })} />}
      {watching?.map(watch => <LinkRow key={watch.id} icon={<EyeIcon size={17} />} title="페이지가 바뀌면 실행" detail={<Facts of={[conditionText(watch.condition), every(watch.intervalMinutes), !watch.enabled && "멈춤"]} />}
        onOpen={() => hub.open({ name: "watch", id: watch.id })} />)}
      {!watching?.length && <LinkRow icon={<EyeIcon size={17} />} title="페이지가 바뀌면 실행" detail={prose ? "바뀔 때 에이전트에게 맡기기" : watching && "설정 안 함"} onOpen={() => hub.open({ name: "watch", preset: { ...task, url: playbook.startUrl } })} />}
      {!prose && <LinkRow icon={<TableIcon size={17} />} title="표로 여러 번 실행" detail="CSV·엑셀 표의 행마다 한 번씩" onOpen={() => openAutomationCanvas("batch", undefined, id)} />}
      {tables?.map(batch => { const { state, facts } = batchFacts(batch); return <LinkRow key={batch.id} icon={<TableIcon size={17} />} title={batch.name} detail={<Facts of={[state, ...facts]} />} onOpen={() => openAutomationCanvas("batch", batch.id)} />; })}
    </ul>
    {prose ? <>
      <h3>내용</h3>
      <p className="hub-prose">{playbook.markdown}</p>
    </> : <>
      <section aria-label="최근 기록">
        <h3>최근 기록</h3>
        {runs?.length === 0 && <p className="hub-empty">아직 없습니다. 실행하면 단계마다 남긴 화면을 볼 수 있습니다.</p>}
        {!!runs?.length && <ul className="hub-list">{runs.map(run => <RunRow key={run.id} run={run} />)}</ul>}
      </section>
      <h3>단계 {steps.length}개</h3>
      <ol className="hub-steps">{steps.map((_, i) => <li key={i}><span className="hub-tag">{i + 1}</span><StepText playbook={playbook} index={i} /></li>)}</ol>
    </>}
  </>;
}

function RunRow({ run }: { run: AuditSummary }) {
  const { text, tone } = outcome(run.status), Icon = tone === "ok" ? CheckIcon : AlertIcon;
  return <LinkRow icon={<Icon size={16} className={tone && `hub-${tone}`} />} title={<>{when(run.finishedAt)}<span className="sr-only"> {text}</span><span className="muted"> · <Facts of={[sourceText(run.source), `${run.stepCount}단계`, took(run.finishedAt - run.startedAt)]} /></span></>}
    detail={tone !== "ok" && runText(run.summary)} end="기록 보기" onOpen={() => openAutomationCanvas("audit", run.id)} />;
}

/** What a step does, and what it needs besides. */
export function StepText({ playbook: { steps, variables, allowUnattendedWrite }, index }: { playbook: Pick<Playbook, "steps" | "variables" | "allowUnattendedWrite">; index: number }) {
  const step = steps[index]!;
  return <span className="hub-text"><span>{stepText(step, variables)}</span>
    {step.optional && <small>없으면 건너뜁니다</small>}
    {step.highRisk && !allowUnattendedWrite && <small>혼자 실행될 때는 여기서 확인을 기다립니다</small>}
  </span>;
}

/** Asks for the values of one run. */
export function RunPage({ hub, playbook }: { hub: Hub; playbook: Playbook }) {
  const { variables } = playbook, [values, setValues] = useState(() => firstValues(variables));
  return <>
    <PageHead hub={hub} title={playbook.name} />
    <p className="hub-lead">이번 실행에 쓸 값입니다.{variables.some(v => v.sensitive) && " 비밀번호는 저장하지 않습니다."}</p>
    <Form label="실행" onCancel={hub.back} save={() => {
      const missing = missingValue(variables, values);
      if (missing) throw Error(missing);
      hub.back();
      hub.run(playbook, given(values));
    }}><ValueFields variables={variables} values={values} change={setValues} /></Form>
  </>;
}

export function ImportPage({ hub }: { hub: Hub }) {
  const [markdown, setMarkdown] = useState("");
  return <>
    <PageHead hub={hub} title="SKILL.md 가져오기" />
    <Form label="가져오기" onCancel={hub.back} save={async () => {
      if (!markdown.trim()) throw Error("파일을 고르거나 내용을 붙여 넣으세요.");
      const { playbook, renamed } = await callAutomationBridge<{ playbook: Playbook; renamed?: boolean }>("playbook.importSkill", { markdown });
      await hub.reload("playbooks");
      hub.open({ name: "playbook", id: playbook.id }, true);
      hub.say({ text: "플레이북으로 가져왔습니다.", detail: renamed ? "이미 있는 플레이북은 그대로 두고, 가져온 것의 이름에 번호를 붙였습니다." : undefined });
    }}>
      <Field label="파일"><input type="file" accept=".md,.markdown,text/markdown,text/plain" onChange={event => void event.target.files?.[0]?.text().then(setMarkdown)} /></Field>
      <Field label="SKILL.md 내용" hint="AgentBrowser에서 내보낸 파일은 단계까지 그대로 가져옵니다. 다른 글은 에이전트가 읽고 실행합니다."><textarea rows={10} spellCheck={false} value={markdown} onChange={event => setMarkdown(event.target.value)} /></Field>
    </Form>
  </>;
}
