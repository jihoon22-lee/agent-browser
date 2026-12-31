import { callAutomationBridge, openAutomationCanvas } from "../automation-types";
import { PlusIcon } from "../Icons";
import { SessionMenu } from "../SessionActions";
import type { Hub } from "./hub";
import { Facts, ListHead, Row } from "./parts";
import { batchFacts } from "./text";

/** Table jobs. The table itself needs a full tab. */
export function BatchList({ hub }: { hub: Hub }) {
  const { batches } = hub.lists;
  return <>
    <ListHead count={batches?.length}><button type="button" className="hub-add" onClick={() => openAutomationCanvas("batch")}><PlusIcon size={13} />새로 만들기</button></ListHead>
    {batches?.length === 0 && <p className="hub-empty">CSV·엑셀 표의 행마다 플레이북을 한 번씩 실행합니다. 어디까지 했는지 남아 있어 멈췄다가 이어서 할 수 있습니다.</p>}
    {!!batches?.length && <ul className="hub-list">{batches.map(batch => {
      const { id, name, playbookId } = batch, { state, tone, facts } = batchFacts(batch);
      return <Row key={id} title={name} lines={[<Facts of={[<span className={tone && `hub-${tone}`}>{state}</span>, ...facts]} />]} onOpen={() => openAutomationCanvas("batch", id)}>
        <SessionMenu label={`${name} 메뉴`} actions={[
          { label: "플레이북 보기", run: () => hub.open({ name: "playbook", id: playbookId }) },
          { label: "삭제", confirm: `‘${name}’ 표 작업과 행별 결과를 삭제할까요?`, run: () => void hub.act(async () => { await callAutomationBridge("batch.delete", { id }); await hub.reload("batches"); }) },
        ]} />
      </Row>;
    })}</ul>}
  </>;
}
