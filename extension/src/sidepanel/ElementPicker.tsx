import { useEffect, useRef, useState } from "react";
import { PICKER_PORT, type PickAnswer } from "../protocol/picker";
import { pickedExcerpt, pickedPart, pickedTooltip, type PickedAttachment } from "./element-pick";
import { PickIcon } from "./Icons";
import type { Data } from "./workbench-state";
import "./panel-tools.css";

const ENDED = {
  cancelled: "요소 선택을 취소했습니다.",
  timeout: "2분 동안 고르지 않아 요소 선택을 마쳤습니다.",
  navigated: "페이지가 바뀌어 요소 선택을 마쳤습니다. 다시 시도하세요.",
  closed: "탭이 닫혀 요소 선택을 마쳤습니다.",
  switched: "다른 탭으로 옮겨 요소 선택을 마쳤습니다. 고를 탭에서 다시 시도하세요.",
  interrupted: "에이전트가 이 탭을 조작하기 시작해 요소 선택을 마쳤습니다.",
};
type Outcome = PickAnswer | "cancelled" | "lost";
type Props = {
  attachments: Data[];
  /** The panel's own runner: errors go to its error line, for the conversation that started the pick. */
  run(action: () => Promise<void>): Promise<void>;
  captureScope(): () => boolean;
  onPicked(part: Data): void;
  onNotice(text: string): void;
};

/** The panel's own window: the pick runs in the tab the person is looking at there. A panel opened as a tab
 * (development) has none of its own, and the background takes the last focused window's. */
async function panelWindow(): Promise<number | undefined> {
  try {
    if (await chrome.tabs?.getCurrent?.()) return undefined;
    return (await chrome.windows?.getCurrent?.())?.id;
  } catch { return undefined; }
}

/** The composer's "요소 선택": the person points at an element in the page they are looking at, and it becomes an attachment. */
export function ElementPicker({ attachments, run, captureScope, onPicked, onNotice }: Props) {
  const [picking, setPicking] = useState(false);
  const session = useRef<{ cancel(): void } | undefined>(undefined), latest = useRef(attachments);
  useEffect(() => { latest.current = attachments; }, [attachments]);
  useEffect(() => () => session.current?.cancel(), []);
  useEffect(() => {
    if (!picking) return;
    // Focus stays in the panel after the button press: its Esc cancels the pick as the page's does.
    const onKey = (event: KeyboardEvent) => { if (event.key !== "Escape") return; event.preventDefault(); event.stopPropagation(); session.current?.cancel(); };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [picking]);

  /** One pick on its own port. Disconnecting ends it in the page; a port the background drops means it went away. */
  const ask = (windowId: number | undefined) => new Promise<Outcome>(resolve => {
    const port = chrome.runtime.connect({ name: PICKER_PORT });
    let settled = false;
    const settle = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      if (session.current === entry) session.current = undefined;
      try { port.disconnect(); } catch { /* Already closed. */ }
      resolve(outcome);
    };
    const entry = { cancel: () => settle("cancelled") };
    session.current = entry;
    port.onMessage.addListener(answer => settle(answer as PickAnswer));
    port.onDisconnect.addListener(() => settle("lost"));
    port.postMessage({ kind: "start", ...(windowId === undefined ? {} : { windowId }) });
  });

  function start() {
    if (session.current) { session.current.cancel(); return; }
    void run(async () => {
      const current = captureScope();
      setPicking(true);
      let outcome: Outcome;
      try { outcome = await ask(await panelWindow()); } finally { setPicking(false); }
      if (!current()) return;
      if (outcome === "lost") throw new Error("요소 선택이 중단되었습니다. 다시 시도하세요.");
      if (outcome === "cancelled") { onNotice(ENDED.cancelled); return; }
      if (!outcome.ok) throw new Error(outcome.error.message);
      const result = outcome.result;
      if (result.status === "unavailable") throw new Error("이 페이지에서는 요소를 선택할 수 없습니다.");
      if (result.status === "busy") throw new Error("에이전트가 이 탭을 조작하는 중이라 지금은 요소를 선택할 수 없습니다. 잠시 뒤 다시 시도하세요.");
      if (result.status !== "picked") { onNotice(ENDED[result.status]); return; }
      const { element, frameId, tabId, tabTitle, tabUrl } = result;
      const part = await pickedPart({ ...element, frameId, tabId, ...(tabTitle ? { tabTitle } : {}), ...(tabUrl ? { tabUrl } : {}) }, latest.current);
      if (!current()) return;
      onNotice("");
      onPicked(part);
    });
  }

  return <>
    <button type="button" className="icon-text-btn" onClick={start}><PickIcon size={11} />{picking ? "선택 취소" : "요소 선택"}</button>
    {picking && <span className="pick-hint" role="status">페이지에서 요소를 클릭하세요 · Esc로 취소</span>}
  </>;
}

/** A picked element in the composer: role, name, a short excerpt of its text and the ref; the longer text in the tooltip. */
export function PickedChip({ part, pick, onSave, onRemove }: { part: Data; pick: PickedAttachment; onSave?(trigger: HTMLButtonElement): void; onRemove(): void }) {
  const excerpt = pickedExcerpt(pick);
  return <span className="chip pick-chip" title={pickedTooltip(pick)}>
    <span className="pick-chip-role">{pick.role}</span>
    <span className="pick-chip-name">{pick.name || pick.tag}</span>
    {excerpt && <span className="pick-chip-text">“{excerpt}”</span>}
    <code className="pick-chip-ref">{pick.ref ?? "ref 없음"}</code>
    {onSave && <button type="button" className="pick-save" title="커맨드·스킬로 저장" aria-label={`${part.filename} 커맨드·스킬로 저장`} onClick={event => onSave(event.currentTarget)}>저장</button>}
    <button type="button" aria-label={`${part.filename} 첨부 제거`} onClick={onRemove}>×</button>
  </span>;
}
