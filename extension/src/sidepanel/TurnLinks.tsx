import { useEffect, useState } from "react";
import type { Message, Page } from "./automation/hub";
import { explain, stepText } from "./automation/text";
import { onAutomationChange } from "./automation-events";
import { callAutomationBridge, type Playbook } from "./automation-types";
import { CalendarIcon, EyeIcon, PlayIcon } from "./Icons";
import { applyTurn, namedPlaybook, playbookOf, scheduleOf, watchOf, type Outcome } from "./turn-playbook";
import type { UiMessage } from "./workbench-state";

type Props = {
  request: string;
  turn: UiMessage[];
  /** The conversation: an answer may refer to a page an earlier one has read. */
  messages: UiMessage[];
  /** The answer did more than read. */
  acts: boolean;
  profileId?: string;
  onAutomation: (page: Page, message?: Message) => void;
};

/** What the user has to know about steps made from an answer. */
function told({ blank, left, cut }: Outcome<unknown>): string[] {
  return [
    ...(blank.length ? [`${blank.join("·")}단계의 항목 이름을 알 수 없어 비워 두었습니다. 이름을 적은 뒤 저장하세요.`] : []),
    ...(left.length ? [`플레이북이 다시 할 수 없는 동작은 넣지 않았습니다: ${left.join(", ")}.`] : []),
    ...(cut ? ["처음 100단계까지만 담았습니다."] : []),
  ];
}

/** What a finished answer that worked on pages leads to. */
export function TurnLinks(props: Props) {
  const { request, turn, messages, acts, profileId, onAutomation } = props;
  if (namedPlaybook(request)) return <PlaybookChange {...props} />;
  const keep = () => {
    const made = playbookOf(request, turn, messages), [text, ...more] = told(made);
    onAutomation({ name: "draft", draft: made.draft }, text ? { text, detail: more.join(" ") || undefined } : undefined);
  };
  return <div className="turn-links" role="group" aria-label="이 작업으로 할 수 있는 일">
    {acts && <button type="button" onClick={keep}><PlayIcon size={13} />플레이북으로 저장</button>}
    <button type="button" onClick={() => onAutomation({ name: "schedule", preset: { ...scheduleOf(request, turn), profileId } })}><CalendarIcon size={14} />매일 아침 실행</button>
    <button type="button" onClick={() => onAutomation({ name: "watch", preset: watchOf(turn) })}><EyeIcon size={14} />바뀌면 알림</button>
  </div>;
}

/** After an answer to a request about one playbook: how that playbook should change, if at all. */
function PlaybookChange({ request, turn, messages, onAutomation }: Props) {
  const about = namedPlaybook(request)!, [playbook, setPlaybook] = useState<Playbook>();
  const [fixed, setFixed] = useState<string>(), [problem, setProblem] = useState<ReturnType<typeof explain>>(), [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => void callAutomationBridge<{ playbook?: Playbook }>("playbook.get", { id: about.id }).then(answer => { if (live) setPlaybook(answer.playbook ?? undefined); }, () => { if (live) setPlaybook(undefined); });
    load();
    const stop = onAutomationChange(what => { if (!what || what === "playbook") load(); });
    return () => { live = false; stop(); };
  }, [about.id]);

  const act = (work: () => Promise<void>) => {
    setBusy(true); setProblem(undefined);
    void work().catch(error => setProblem(explain(error instanceof Error ? error.message : String(error)))).finally(() => setBusy(false));
  };
  const alert = problem && <p className="error" role="alert">{problem.text}</p>, title = `‘${playbook?.name ?? about.name}’`;
  if (fixed !== undefined) return <div className="turn-fix">
    <p role="status">{title} {about.step! + 1}단계를 고쳤습니다.</p>{alert}
    <button type="button" disabled={busy} onClick={() => act(async () => {
      const { playbook } = await callAutomationBridge<{ playbook: Playbook }>("playbook.rollback", { playbookId: about.id, revisionId: fixed });
      setPlaybook(playbook); setFixed(undefined);
    })}>되돌리기</button>
  </div>;

  const change = playbook && applyTurn(playbook, about, turn, messages);
  if (!change) return null;
  // A step that still misses its target has to be finished by hand.
  if (change.only === undefined || change.blank.length) return <div className="turn-links">
    <button type="button" onClick={() => onAutomation({ name: "draft", draft: change.playbook }, { text: "답변에서 한 일을 단계에 반영했습니다.", detail: ["확인하고 저장하세요. 저장하기 전에는 바뀌지 않습니다.", ...told(change)].join(" ") })}><PlayIcon size={13} />{title}에 반영</button>
  </div>;
  const at = change.only, was = playbook.steps[at]!, step = change.playbook.steps[at]!, words = (of: typeof step) => stepText(of, playbook.variables);
  return <aside className="turn-fix" aria-label="플레이북 수정안">
    <strong>{title} {at + 1}단계를 이렇게 고칠까요?</strong>
    <dl><dt>지금</dt><dd>{words(was)}</dd><dt>고친 뒤</dt><dd>{words(step)}{step.optional && !was.optional && " · 없으면 건너뛰기"}</dd></dl>{alert}
    <button type="button" className="primary" disabled={busy} onClick={() => act(async () => {
      const { revisionId } = await callAutomationBridge<{ revisionId: string }>("playbook.applyPatch", { playbookId: about.id, stepIndex: at, step });
      setFixed(revisionId);
    })}>이대로 고치기</button>
  </aside>;
}
