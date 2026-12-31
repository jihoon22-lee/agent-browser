import { useState } from "react";
import { callAutomationBridge, openAutomationCanvas, type HandoffPause } from "../automation-types";
import { letInputGoOn } from "../BrowserExtras";
import { focusTab } from "../focus-tab";
import type { Hub, RunReport } from "./hub";
import { stopText, when } from "./text";

/** What the cards need of the automation tab; a table job's own page has it too. */
export type Waiting = Pick<Hub, "lists" | "busy" | "act" | "say" | "tell" | "reload" | "showTab">;

/** The runs that wait for the user, newest first: all of them above the lists, only its own on a playbook's or a table's page. */
export function Attention({ hub, playbookId, batchId }: { hub: Waiting; playbookId?: string; batchId?: string }) {
  const [all, setAll] = useState(false);
  const waiting = (hub.lists.handoffs ?? []).filter(pause => !pause.resolved && (!playbookId || pause.playbookId === playbookId) && (!batchId || pause.batchId === batchId)).sort((a, b) => b.createdAt - a.createdAt);
  if (!waiting.length) return null;
  const shown = all ? waiting : waiting.slice(0, 2);
  return <section aria-label="확인할 일">
    {shown.map(pause => <Card key={pause.id} hub={hub} pause={pause} />)}
    {shown.length < waiting.length && <button type="button" className="quiet hub-more" onClick={() => setAll(true)}>외 {waiting.length - shown.length}건 보기</button>}
  </section>;
}

function Card({ hub, pause }: { hub: Waiting; pause: HandoffPause }) {
  const { name, why, go, detail } = stopText(pause), going = hub.busy.has(pause.id), cut = pause.resuming && !going, { id, tabId, playbookId, batchId } = pause;
  const goOn = () => hub.act(async () => {
    if (tabId !== undefined) {
      await focusTab(tabId);
      // The page may still hold keys back from an input that was cut off.
      await letInputGoOn(tabId);
    }
    if (playbookId && pause.resumeStep !== undefined) hub.tell({ ...await callAutomationBridge<RunReport>("handoff.resume", { id }), batchId });
    else await callAutomationBridge("handoff.resolve", { id });
    await hub.reload("handoffs", "audits", "schedules", "watches", "batches");
  }, id, ...(playbookId ? [playbookId] : []));
  const giveUp = () => hub.act(async () => {
    await callAutomationBridge("handoff.resolve", { id, review: true });
    hub.say({ text: `‘${name}’ 실행을 그만두었습니다.`, ...(batchId && {
      detail: "표에는 확인할 행으로 남아 있습니다.", actions: [{ label: "표 열기", run: () => openAutomationCanvas("batch", batchId) }],
    }) });
    await hub.reload("handoffs", "schedules", "watches", "batches");
  }, id);
  return <article className="hub-ask">
    <strong>{name}</strong>
    <p>{why} · {when(pause.createdAt)}</p>
    {cut ? <p>이어서 실행 중이거나 중간에 끊겼습니다. 탭에서 어디까지 됐는지 확인하세요.</p> : detail && <p>{detail}</p>}
    <div className="hub-actions">
      {!cut && <button type="button" className="primary" disabled={going} onClick={() => void goOn()}>{going ? "이어서 실행 중…" : go}</button>}
      {tabId !== undefined && <button type="button" onClick={() => hub.showTab(tabId)}>탭 열기</button>}
      {playbookId && <button type="button" className="quiet hub-end" disabled={going} onClick={() => void giveUp()}>그만두기</button>}
    </div>
  </article>;
}
