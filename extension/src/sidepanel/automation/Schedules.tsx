import { useEffect, useState } from "react";
import { callAutomationBridge, type PageWatchRecord, type ScheduleJob } from "../automation-types";
import { EyeIcon, PlayIcon } from "../Icons";
import { SessionMenu } from "../SessionActions";
import type { Hub, RunReport } from "./hub";
import { Check, Choose, currentPage, Facts, Field, Form, ListHead, PageHead, Result, Row, RunButton, type Option } from "./parts";
import { NewMenu } from "./Playbooks";
import { COMPARE, conditionText, DAYS, every, outcome, planOf, runText, triggerOf, triggerText, when, type Plan, type PlanKind } from "./text";
import { given, missingValue, ValueFields, type Values } from "./ValueFields";

const HTTP = /^https?:\/\//i;

export function ScheduleList({ hub }: { hub: Hub }) {
  const { schedules, watches } = hub.lists, checked = useChecked();
  return <>
    <ListHead count={schedules && watches && schedules.length + watches.length}><NewMenu actions={[
      { label: "예약", detail: "정한 시각에 실행합니다", run: () => hub.open({ name: "schedule" }) },
      { label: "페이지 감시", detail: "페이지가 바뀌면 알리거나 실행합니다", run: () => hub.open({ name: "watch" }) },
    ]} /></ListHead>
    <section aria-label="예약">
      <h3>예약</h3>
      {schedules?.length === 0 && <p className="hub-empty">정한 시각에 플레이북을 실행하거나 에이전트에게 일을 맡깁니다. Chrome이 켜져 있어야 합니다.</p>}
      {!!schedules?.length && <ul className="hub-list">{schedules.map(job => <ScheduleRow key={job.id} hub={hub} job={job} />)}</ul>}
    </section>
    <section aria-label="페이지 감시">
      <h3>페이지 감시</h3>
      {watches?.length === 0 && <p className="hub-empty">페이지를 정해진 간격으로 열어 보고, 바뀌면 알리거나 플레이북을 실행합니다. AI는 쓰지 않습니다.</p>}
      {!!watches?.length && <ul className="hub-list">{watches.map(watch => <WatchRow key={watch.id} hub={hub} watch={watch} check={checked[watch.id]} />)}</ul>}
    </section>
  </>;
}

/** A one-time schedule switches itself off with its run. Whatever became of it, only a new time brings it back. */
const isOver = ({ enabled, trigger }: ScheduleJob) => !enabled && trigger.type === "at" && trigger.atMs <= Date.now();
/** The conversation a job keeps to, in the environment where it was begun. */
const talk = (hub: Hub, { dedicatedSessionId: id, dedicatedProfileId, profileId }: Pick<ScheduleJob, "dedicatedSessionId" | "dedicatedProfileId" | "profileId">) =>
  id && hub.openSession ? [{ label: "대화 열기", run: () => hub.openSession!(id, dedicatedProfileId ?? profileId) }] : [];

/** Its playbook is gone: nothing runs until the user picks another. */
const lost = ({ lists: { choices } }: Hub, playbookId?: string) => !!playbookId && !!choices && !choices.some(({ id }) => id === playbookId) && "실행할 플레이북 없음";

function ScheduleRow({ hub, job }: { hub: Hub; job: ScheduleJob }) {
  const { id, name, enabled, trigger, nextDueAt, lastStatus, lastRunAt, lastSummary, playbookId } = job, call = callAutomationBridge<RunReport>;
  const over = isOver(job), gone = lost(hub, playbookId);
  return <Row title={name} onOpen={() => hub.open({ name: "schedule", id })} lines={[
    <Facts of={[triggerText(trigger), gone || (over ? "끝남" : !enabled ? "멈춤" : nextDueAt && `다음 ${when(nextDueAt)}`)]} />,
    lastStatus ? <Facts of={[<Result status={lastStatus} />, lastRunAt && when(lastRunAt), outcome(lastStatus).tone !== "ok" && lastStatus !== "running" && runText(lastSummary)]} /> : "아직 실행 안 함",
  ]}>
    {!gone && <RunButton label={`${name} 실행`} busy={hub.busy.has(id)} onRun={() => void hub.act(async () => {
      hub.tell(await call("schedule.runNow", { id }));
      await hub.reload("schedules", "handoffs");
    }, id)}><PlayIcon size={15} /></RunButton>}
    <SessionMenu label={`${name} 메뉴`} actions={[
      ...(over || gone ? [] : [{ label: enabled ? "멈추기" : "다시 켜기", run: () => void hub.act(async () => { await call("schedule.toggle", { id, enabled: !enabled }); await hub.reload("schedules"); }) }]),
      ...talk(hub, job),
      ...(playbookId && !gone ? [{ label: "플레이북 보기", run: () => hub.open({ name: "playbook", id: playbookId }) }] : []),
      { label: "삭제", confirm: `‘${name}’ 예약을 삭제할까요?`, run: () => void hub.act(async () => { await call("schedule.delete", { id }); await hub.reload("schedules"); }) },
    ]} />
  </Row>;
}

function WatchRow({ hub, watch, check }: { hub: Hub; watch: PageWatchRecord; check?: WatchCheck }) {
  const { id, name, enabled, playbookId, lastStatus, lastChangedAt, lastSummary } = watch, gone = lost(hub, playbookId);
  const checkNow = () => hub.act(async () => {
    const answer = await chrome.runtime.sendMessage({ kind: "watch-check-now", watch });
    if (!answer?.ok) throw Error(answer?.error?.message ?? "페이지를 확인하지 못했습니다.");
    hub.say({ text: answer.result.summary });
    await hub.reload("watches", "handoffs");
  }, id);
  return <Row title={name} onOpen={() => hub.open({ name: "watch", id })} lines={[
    <Facts of={[conditionText(watch.condition), every(watch.intervalMinutes), !enabled && "멈춤", gone]} />,
    // The check that found the change is told by the line below.
    check && !(check.changed && lastChangedAt) ? <Facts of={[`마지막 확인 ${when(check.at)}`, check.summary]} /> : !lastChangedAt && "아직 확인 안 함",
    lastChangedAt && <Facts of={[<Result status={lastStatus} />, when(lastChangedAt), runText(lastSummary)]} />,
  ]}>
    <RunButton label={`${name} 지금 확인`} busy={hub.busy.has(id)} onRun={() => void checkNow()}><EyeIcon size={16} /></RunButton>
    <SessionMenu label={`${name} 메뉴`} actions={[
      { label: enabled ? "멈추기" : "다시 켜기", run: () => void hub.act(async () => { await callAutomationBridge("watch.save", { watch: { ...watch, enabled: !enabled } }); await hub.reload("watches"); }) },
      { label: "페이지 열기", run: () => void chrome.tabs.create({ url: watch.url }) },
      ...talk(hub, watch),
      ...(playbookId && !gone ? [{ label: "플레이북 보기", run: () => hub.open({ name: "playbook", id: playbookId }) }] : []),
      { label: "삭제", confirm: `‘${name}’ 감시를 삭제할까요?`, run: () => void hub.act(async () => { await callAutomationBridge("watch.delete", { id }); await hub.reload("watches"); }) },
    ]} />
  </Row>;
}

type WatchCheck = { at: number; summary: string; changed?: boolean };
/** What the last look at each page found. The background keeps it; the Bridge only hears of changes. */
function useChecked() {
  const [checked, setChecked] = useState<Record<string, WatchCheck>>({});
  useEffect(() => {
    const show = (value: unknown) => setChecked((value ?? {}) as Record<string, WatchCheck>);
    const follow = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local" && changes.pageWatchChecked) show(changes.pageWatchChecked.newValue); };
    chrome.storage.onChanged.addListener(follow);
    void chrome.storage.local.get("pageWatchChecked").then(stored => show(stored.pageWatchChecked), () => {});
    return () => chrome.storage.onChanged.removeListener(follow);
  }, []);
  return checked;
}

// --- What a schedule or a watch does when its time has come --------------------------------------

/** Beside the ids of playbooks, which never begin with a colon. */
const PROMPT = ":prompt", NOTIFY = ":notify";
type Job = Pick<ScheduleJob, "playbookId" | "prompt" | "variables" | "allowUnattendedWrite" | "profileId" | "sessionIsolation">;
type Work = { todo: string; values: Values; prompt: string; allow: boolean; profileId: string; isolation: Job["sessionIsolation"] };

const workOf = (job: Partial<Job>, otherwise: string): Work => ({
  todo: job.playbookId || (job.prompt ? PROMPT : otherwise), values: job.variables ?? {}, prompt: job.prompt ?? "",
  allow: job.allowUnattendedWrite ?? false, profileId: job.profileId ?? "", isolation: job.sessionIsolation ?? "per_run",
});
const chosen = (hub: Hub, { todo }: Work) => hub.lists.choices?.find(choice => choice.id === todo);
const isPlaybook = ({ todo }: Work) => todo !== PROMPT && todo !== NOTIFY;
/** An agent has its part in it, so it matters in which environment. */
const asksAgent = (work: Work) => work.todo === PROMPT || (isPlaybook(work) && !!work.prompt.trim());
/** The environment that was chosen is not there any more, or not read yet. */
const unknown = ({ lists: { profiles } }: Hub, { profileId }: Work) => !!profileId && !profiles?.some(({ id }) => id === profileId);

/** What is saved of it. Throws what is still missing. */
function jobOf(hub: Hub, work: Work): Job {
  const choice = chosen(hub, work), asked = choice?.variables.filter(v => !v.sensitive) ?? [], missing = missingValue(asked, work.values);
  if (work.todo === PROMPT && !work.prompt.trim()) throw Error("지시를 적으세요.");
  if (lost(hub, isPlaybook(work) ? work.todo : "")) throw Error("실행할 플레이북을 고르세요.");
  if (missing) throw Error(missing);
  if (hub.lists.profiles && asksAgent(work) && unknown(hub, work)) throw Error("실행 환경을 고르세요.");
  return {
    playbookId: isPlaybook(work) ? work.todo : undefined, prompt: work.todo === NOTIFY ? "" : work.prompt.trim(),
    variables: choice ? given(Object.fromEntries(asked.map(v => [v.name, work.values[v.name] ?? ""]))) : isPlaybook(work) ? work.values : {},
    allowUnattendedWrite: isPlaybook(work) && work.allow, profileId: work.profileId || undefined, sessionIsolation: work.isolation,
  };
}

function WorkFields({ hub, label, work, change, options }: { hub: Hub; label: string; work: Work; change: (part: Partial<Work>) => void; options: Option[] }) {
  const { choices = [], profiles = [] } = hub.lists, choice = chosen(hub, work), playbook = isPlaybook(work);
  return <>
    <Choose label={label} value={work.todo} change={todo => change({ todo })} options={[...options, ...choices.map(({ id, name }) => [id, `${name} 실행`] as const),
      ...(playbook && !choice ? [[work.todo, hub.lists.choices ? "없는 플레이북" : "불러오는 중…"] as const] : [])]} />
    {playbook && <>
      <ValueFields variables={choice?.variables.filter(v => !v.sensitive) ?? []} values={work.values} change={values => change({ values })} />
      {choice?.variables.some(v => v.sensitive) && <p className="muted">비밀번호는 저장하지 않습니다. 로그인 화면이 나오면 멈추고 알려 드립니다.</p>}
      <Check label="확인 없이 제출·저장까지 실행" hint="끄면 제출·저장 단계에서 멈추고 확인을 기다립니다." on={work.allow} change={allow => change({ allow })} />
    </>}
    {work.todo !== NOTIFY && <Field label={playbook ? "끝난 뒤 맡길 일" : "지시"} hint={playbook && "적어 두면 결과와 함께 에이전트에게 보냅니다."}>
      <textarea rows={3} value={work.prompt} onChange={event => change({ prompt: event.target.value })} />
    </Field>}
    {asksAgent(work) && <>
      {(profiles.length > 1 || work.profileId) && <Choose label="실행 환경" value={work.profileId} change={profileId => change({ profileId })} options={[["", "기본 환경"], ...profiles.map(({ id, name }) => [id, name] as const),
        ...(unknown(hub, work) ? [[work.profileId, hub.lists.profiles ? "없는 환경" : "불러오는 중…"] as const] : [])]} />}
      <Choose label="대화" value={work.isolation} change={isolation => change({ isolation: isolation as Work["isolation"] })} options={[["per_run", "실행할 때마다 새 대화"], ["dedicated", "한 대화에 이어서"]]} />
    </>}
  </>;
}

// --- Forms -----------------------------------------------------------------------------------

const KINDS: ReadonlyArray<readonly [PlanKind, string]> = [["daily", "매일"], ["weekdays", "평일"], ["weekly", "매주"], ["monthly", "매월"], ["every", "일정한 간격"], ["once", "한 번만"], ["cron", "직접 입력"]];

/** `record`: the schedule as it is now. The form holds only what it shows and leaves the rest of it alone. */
export function ScheduleForm({ hub, record, preset }: { hub: Hub; record?: ScheduleJob; preset?: Partial<ScheduleJob> }) {
  const first = record ?? preset ?? {};
  const [start] = useState(() => planOf(first.trigger)), [plan, setPlan] = useState(start), [work, setWork] = useState(() => workOf(first, PROMPT));
  const [name, setName] = useState(first.name ?? ""), [missed, setMissed] = useState(first.missedPolicy ?? "skip");
  const at = (part: Partial<Plan>) => setPlan(old => ({ ...old, ...part }));
  const input = (label: string, key: "time" | "date" | "minutes" | "at" | "expr", type: string, hint?: string, more = {}) => <Field label={label} hint={hint}>
    <input type={type} value={plan[key]} {...more} onChange={event => at({ [key]: type === "number" ? Number(event.target.value) : event.target.value })} />
  </Field>;

  const save = async () => {
    if (!name.trim()) throw Error("이름을 입력하세요.");
    if (plan !== start && plan.kind === "once" && !(Date.parse(plan.at) > Date.now())) throw Error("지금보다 뒤의 날짜와 시각을 고르세요.");
    if (plan.kind === "weekly" && !plan.days.length) throw Error("요일을 고르세요.");
    const over = !!record && isOver(record);
    const { schedule } = await callAutomationBridge<{ schedule: ScheduleJob }>("schedule.save", { schedule: {
      id: "", enabled: true, ...record, ...(over && plan !== start && { enabled: true }), ...jobOf(hub, work), name: name.trim(), missedPolicy: missed,
      // A plan nobody touched also keeps the time zone it was made in.
      trigger: record && plan === start ? record.trigger : triggerOf(plan),
    } });
    await hub.reload("schedules");
    hub.back();
    hub.say({ text: schedule.enabled && schedule.nextDueAt ? `저장했습니다. 다음 실행은 ${when(schedule.nextDueAt)}입니다.`
      : over ? "저장했습니다. 이미 지난 시각이라 실행하지 않습니다. 다시 실행하려면 날짜와 시각을 새로 고르세요." : "저장했습니다. 멈춰 둔 예약이라 다시 켜야 실행합니다." });
  };

  return <>
    <PageHead hub={hub} title={record ? record.name : "새 예약"} />
    <Form onCancel={hub.back} save={save}>
      <Field label="이름"><input value={name} maxLength={120} placeholder="예: 아침 공지 확인" onChange={event => setName(event.target.value)} /></Field>
      <Choose label="언제" value={plan.kind} change={kind => at({ kind: kind as PlanKind })} options={KINDS} />
      {plan.kind === "weekly" && <div className="hub-days" role="group" aria-label="요일">{DAYS.map((day, i) => <button key={day} type="button" aria-pressed={plan.days.includes(i)}
        onClick={() => at({ days: plan.days.includes(i) ? plan.days.filter(d => d !== i) : [...plan.days, i] })}>{day}</button>)}</div>}
      {plan.kind === "monthly" && input("날짜", "date", "number", plan.date > 28 ? "이 날짜가 없는 달은 건너뜁니다." : undefined, { min: 1, max: 31 })}
      {["daily", "weekdays", "weekly", "monthly"].includes(plan.kind) && input("시각", "time", "time")}
      {plan.kind === "every" && input("간격(분)", "minutes", "number", undefined, { min: 1, max: 43_200 })}
      {plan.kind === "once" && input("날짜와 시각", "at", "datetime-local")}
      {plan.kind === "cron" && input("분 시 일 월 요일", "expr", "text", "cron 형식입니다. 예: */30 9-18 * * 1-5는 평일 9시부터 18시까지 30분마다입니다.", { spellCheck: false })}
      <WorkFields hub={hub} label="할 일" work={work} change={part => setWork(old => ({ ...old, ...part }))} options={[[PROMPT, "에이전트에게 맡기기"]]} />
      <Choose label="놓친 예약" hint="Chrome이 꺼져 있거나 PC가 절전 중이면 그 시각에 실행하지 못합니다." value={missed} change={value => setMissed(value as typeof missed)} options={[["skip", "건너뛰기"], ["run_once", "다시 켜지면 한 번 실행"]]} />
    </Form>
  </>;
}

const CONDITIONS: Option[] = [["any_change", "내용이 바뀌면"], ["table_row_added", "표에 새 행이 생기면"], ["keyword_added", "문구가 나타나면"], ["keyword_removed", "문구가 사라지면"], ["number_threshold", "숫자가 기준에 닿으면"]];

export function WatchForm({ hub, record, preset }: { hub: Hub; record?: PageWatchRecord; preset?: Partial<PageWatchRecord> }) {
  const first = record ?? preset ?? {}, was = first.condition ?? {};
  const [form, setForm] = useState({
    url: first.url ?? "", name: first.name ?? "", minutes: String(first.intervalMinutes ?? 30),
    kind: String(was.kind ?? "any_change"), keyword: String(was.keyword ?? ""), label: String(was.label ?? ""), operator: String(was.operator ?? ">="), threshold: String(was.threshold ?? ""),
  });
  const [work, setWork] = useState(() => workOf(first, NOTIFY));
  const set = (part: Partial<typeof form>) => setForm(old => ({ ...old, ...part }));
  const input = (label: string, key: keyof typeof form, more = {}, hint?: string) => <Field label={label} hint={hint}><input value={form[key]} {...more} onChange={event => set({ [key]: event.target.value })} /></Field>;
  useEffect(() => {
    // Mostly it is the page in front of the user. What is there already stays, and another page does not get this one's name.
    if (!record) void currentPage().then(page => { if (page) setForm(old => old.url && old.url !== page.url ? old : { ...old, url: page.url, name: old.name || page.title }); });
  }, []);

  const save = async () => {
    const { kind } = form, keyword = form.keyword.trim(), label = form.label.trim(), threshold = Number(form.threshold);
    if (!HTTP.test(form.url.trim())) throw Error("감시할 페이지의 주소를 http:// 또는 https://로 시작하게 적으세요.");
    if (!form.name.trim()) throw Error("이름을 입력하세요.");
    if (kind.startsWith("keyword") && !keyword) throw Error("문구를 입력하세요.");
    if (kind === "number_threshold" && !label) throw Error("숫자 앞에 적힌 이름을 입력하세요.");
    if (kind === "number_threshold" && (!form.threshold.trim() || !Number.isFinite(threshold))) throw Error("기준이 될 숫자를 입력하세요.");
    await callAutomationBridge("watch.save", { watch: {
      id: "", enabled: true, ...record, ...jobOf(hub, work), url: form.url.trim(), name: form.name.trim(), intervalMinutes: Number(form.minutes),
      condition: kind.startsWith("keyword") ? { kind, keyword } : kind === "number_threshold" ? { kind, label, operator: form.operator, threshold } : { kind },
    } });
    await hub.reload("watches");
    hub.back();
    hub.say({ text: record ? "저장했습니다." : `저장했습니다. ${every(Number(form.minutes))} 확인합니다.` });
  };

  return <>
    <PageHead hub={hub} title={record ? record.name : "새 페이지 감시"} />
    <Form onCancel={hub.back} save={save}>
      {input("페이지 주소", "url", { type: "url", spellCheck: false, placeholder: "https://" })}
      {input("이름", "name", { maxLength: 120, placeholder: "예: 결재함" })}
      <Choose label="이럴 때" value={form.kind} change={kind => set({ kind })} options={CONDITIONS} />
      {form.kind.startsWith("keyword") && input("문구", "keyword", { placeholder: "예: 긴급" })}
      {form.kind === "number_threshold" && <>
        {input("숫자 앞의 이름", "label", { placeholder: "예: 대기 티켓" }, "페이지에 ‘대기 티켓 7’처럼 적혀 있으면 ‘대기 티켓’입니다.")}
        <div className="hub-pair">
          {input("기준", "threshold", { type: "number", step: "any" })}
          <Choose label="비교" value={form.operator} change={operator => set({ operator })} options={COMPARE.map(([sign, text]) => [sign, text.trim()] as const)} />
        </div>
      </>}
      {input("확인 간격(분)", "minutes", { type: "number", min: 1, max: 1440 })}
      <WorkFields hub={hub} label="그러면" work={work} change={part => setWork(old => ({ ...old, ...part }))} options={[[NOTIFY, "알림만 받기"], [PROMPT, "에이전트에게 맡기기"]]} />
    </Form>
  </>;
}
