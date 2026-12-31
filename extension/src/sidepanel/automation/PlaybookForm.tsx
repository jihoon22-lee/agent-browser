import { useState } from "react";
import { buildPlaybookMarkdown, type PlaybookDraft } from "../../content/recorder";
import { classifyStepRisk } from "../../content/hitl-detect";
import { callAutomationBridge, type Playbook, type PlaybookStep, type PlaybookVariable } from "../automation-types";
import { SessionMenu } from "../SessionActions";
import type { Hub } from "./hub";
import { Check, Field, Form, PageHead } from "./parts";
import { StepText } from "./Playbooks";

/** What can be changed about a step without losing what else is known of it. */
const EDITABLE: Readonly<Record<string, ReadonlyArray<readonly ["find" | "text" | "option" | "url" | "key", string]>>> = {
  navigate: [["url", "열 주소"]],
  click: [["find", "누를 항목"]],
  fill: [["find", "입력할 칸"], ["text", "입력할 내용"]],
  select: [["find", "고를 곳"], ["option", "고를 값"]],
  press: [["key", "누를 키"]],
};

/** The values the steps ask for, written as {{name}}. */
const valuesIn = (steps: PlaybookStep[]) => new Set(steps.flatMap(step => [step.find, step.text, step.option, step.url].flatMap(text => [...(text ?? "").matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map(found => found[1]!))));

/** A new name can mean another risk, but a control the recorder saw submit a form still does. */
function rejudged(step: PlaybookStep, was: PlaybookStep): PlaybookStep {
  if (step.find === was.find && step.key === was.key) return step;
  const seen = was.highRisk && !classifyStepRisk({ ...was, highRisk: false });
  return { ...step, highRisk: seen || classifyStepRisk({ ...step, highRisk: false }) !== null };
}

/** An id of its own, also when another playbook has the same name. */
async function newId(name: string): Promise<string> {
  const { playbooks = [] } = await callAutomationBridge<{ playbooks?: Playbook[] }>("playbook.list"), taken = new Set(playbooks.map(playbook => playbook.id));
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || `pb-${Date.now().toString(36)}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** What the user can check and change about a playbook: a recorded one before it is saved, or one that is there already. */
export function PlaybookForm({ hub, first }: { hub: Hub; first: Playbook | PlaybookDraft }) {
  const [form, setForm] = useState({ name: first.name, description: first.description, startUrl: first.startUrl, patterns: first.urlPatterns.join("\n"), markdown: first.markdown, allow: first.allowUnattendedWrite });
  const set = (part: Partial<typeof form>) => setForm(old => ({ ...old, ...part }));
  const [items, setItems] = useState(() => first.steps.map((step: PlaybookStep, key) => ({ key, step }))), [defaults, setDefaults] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<number>(), [found, setFound] = useState("");

  const steps = items.map(item => item.step), asked = valuesIn(steps), before = valuesIn(first.steps), prose = !first.steps.length;
  // A value goes with the last step that asks for it; one no step ever asked for is the user's own business.
  const variables: PlaybookVariable[] = [
    ...first.variables.filter(v => asked.has(v.name) || !before.has(v.name)).map(v => v.sensitive ? { ...v, defaultValue: "" } : { ...v, defaultValue: defaults[v.name] ?? v.defaultValue }),
    ...[...asked].filter(name => !first.variables.some(v => v.name === name)).map(name => ({ name, label: name, defaultValue: defaults[name] ?? "", required: true, sensitive: false })),
  ];
  const secret = (step: PlaybookStep) => [...valuesIn([step])].some(name => variables.some(v => v.name === name && v.sensitive));
  const move = (from: number, to: number) => setItems(old => { const next = [...old]; next.splice(to, 0, ...next.splice(from, 1)); return next; });
  const change = (key: number, part: Partial<PlaybookStep>) => setItems(old => old.map(item => item.key === key ? { ...item, step: { ...item.step, ...part } } : item));

  const save = async () => {
    const name = form.name.trim();
    if (!name) throw Error("이름을 입력하세요.");
    if (!prose && !items.length) throw Error("단계를 모두 지웠습니다. 취소하고 다시 시작하세요.");
    const final = items.map(({ key, step }) => rejudged(step, first.steps[key]!)), same = final.length === first.steps.length && final.every((step, i) => step === first.steps[i]);
    const { playbook } = await callAutomationBridge<{ playbook: Playbook }>("playbook.save", { playbook: {
      ...first, id: first.id || await newId(name), name, description: form.description.trim(), startUrl: form.startUrl.trim(),
      urlPatterns: form.patterns.split("\n").map(line => line.trim()).filter(Boolean), variables, steps: final, allowUnattendedWrite: form.allow,
      markdown: prose ? form.markdown : same ? first.markdown : buildPlaybookMarkdown(final, variables),
    } });
    await hub.reload("playbooks");
    hub.open({ name: "playbook", id: playbook.id }, true);
    hub.say({ text: "저장했습니다." });
  };

  /** How many of the steps' targets are on the page in front of the user. */
  const look = async () => {
    const targets = steps.flatMap(step => step.find ? step.find.trim().toLowerCase() : []);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const page = tab?.id === undefined ? null : await chrome.tabs.sendMessage(tab.id, { kind: "snapshot", params: { snapshotId: 1, frameIndex: 0, maxChars: 12000 } }).catch(() => null) as { elements?: Array<{ name?: string }> } | null;
    const names = new Set((page?.elements ?? []).map(element => (element.name ?? "").trim().toLowerCase())), here = targets.filter(target => names.has(target)).length;
    setFound(!page?.elements?.length ? "지금 보는 페이지를 읽지 못했습니다. 작업할 페이지를 연 뒤 다시 확인하세요."
      : `누르거나 입력할 항목 ${targets.length}개 중 ${here}개가 지금 화면에 있습니다.${here < targets.length ? " 나머지는 앞 단계를 실행해야 나타날 수 있습니다." : ""}`);
  };

  return <>
    <PageHead hub={hub} title={first.id ? "플레이북 수정" : "새 플레이북"} />
    <Form onCancel={hub.back} save={save}>
      <Field label="이름"><input value={form.name} maxLength={120} placeholder="예: 사내 공지 확인" onChange={event => set({ name: event.target.value })} /></Field>
      <Field label="설명"><input value={form.description} maxLength={300} onChange={event => set({ description: event.target.value })} /></Field>
      {variables.length > 0 && <fieldset>
        <legend>입력값</legend>
        <p className="muted">비워 두면 실행할 때 묻습니다.</p>
        {variables.map(v => v.sensitive ? <p key={v.name}>{v.label || v.name}<small>저장하지 않습니다. 실행할 때 넣거나 로그인 화면에서 직접 입력합니다.</small></p>
          : <Field key={v.name} label={v.label || v.name}><input value={v.defaultValue} onChange={event => setDefaults(old => ({ ...old, [v.name]: event.target.value }))} /></Field>)}
      </fieldset>}
      {prose ? <Field label="내용" hint="에이전트가 읽고 그대로 실행합니다."><textarea rows={12} value={form.markdown} onChange={event => set({ markdown: event.target.value })} /></Field> : <>
        <div className="hub-head"><h3>단계 {items.length}개</h3><button type="button" className="quiet" onClick={() => void look()}>지금 화면에서 확인</button></div>
        {found && <p className="muted" role="status">{found}</p>}
        <ol className="hub-steps">{items.map(({ key, step }, i) => {
          const fields = (EDITABLE[step.tool] ?? []).filter(([name]) => name === "find" || (step[name] !== undefined && !(name === "text" && secret(step))));
          return <li key={key}>
            <span className="hub-tag">{i + 1}</span><StepText playbook={{ steps, variables, allowUnattendedWrite: form.allow }} index={i} />
            <SessionMenu label={`${i + 1}단계 메뉴`} actions={[
              ...(fields.length ? [{ label: "수정", run: () => setEditing(key) }] : []),
              ...(i ? [{ label: "위로", run: () => move(i, i - 1) }] : []),
              ...(i < items.length - 1 ? [{ label: "아래로", run: () => move(i, i + 1) }] : []),
              { label: step.optional ? "꼭 실행하기" : "없으면 건너뛰기", run: () => change(key, { optional: !step.optional }) },
              { label: "삭제", run: () => setItems(old => old.filter(item => item.key !== key)) },
            ]} />
            {editing === key && <div className="hub-step-edit">
              {fields.map(([name, label]) => <Field key={name} label={label} hint={name === "text" && "실행할 때마다 바꿀 값은 {{이름}}처럼 적으세요."}>
                <input autoFocus={name === fields[0]![0]} value={step[name] ?? ""} onChange={event => change(key, { [name]: event.target.value })} />
              </Field>)}
              <button type="button" className="quiet" onClick={() => setEditing(undefined)}>접기</button>
            </div>}
          </li>;
        })}</ol>
        <Check label="확인 없이 제출·저장까지 실행" hint="예약, 페이지 감시, 표로 실행할 때 멈추지 않고 끝까지 합니다." on={form.allow} change={allow => set({ allow })} />
      </>}
      <details>
        <summary>시작 페이지와 추천할 곳</summary>
        <Field label="시작 페이지"><input value={form.startUrl} spellCheck={false} placeholder="https://" onChange={event => set({ startUrl: event.target.value })} /></Field>
        <Field label="추천할 페이지 주소" hint="여기에 맞는 페이지를 보고 있으면 대화 입력창 위에 이 플레이북이 나타납니다. 한 줄에 하나씩, 뒤가 달라지는 곳에는 *를 씁니다."><textarea rows={2} value={form.patterns} spellCheck={false} onChange={event => set({ patterns: event.target.value })} /></Field>
      </details>
    </Form>
  </>;
}
