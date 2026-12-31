import { useEffect, useState, type ReactNode } from "react";
import { callAutomationBridge, openAutomationCanvas, type AuditSummary, type InboxItem } from "../automation-types";
import { SessionMenu, type SessionAction } from "../SessionActions";
import type { Hub } from "./hub";
import { Facts, ListHead, Result, Row } from "./parts";
import { newsText, outcome, runText, sourceText, took, when } from "./text";

const FIRST = 30;
type Entry = { id: string; at: number; title: string; lines: ReactNode[]; news?: InboxItem; run?: AuditSummary };

/** Each run once, whether the Bridge told of it, kept its steps, or both. */
function entries(inbox: InboxItem[], audits: AuditSummary[]): Entry[] {
  const news = new Map(inbox.flatMap(item => item.auditId ? [[item.auditId, item]] : []));
  const runs = audits.map((run): Entry => ({
    id: run.id, at: run.finishedAt, title: run.title, run, news: news.get(run.id), lines: [
      <Facts of={[<Result status={run.status} />, when(run.finishedAt), sourceText(run.source), `${run.stepCount}단계`, took(run.finishedAt - run.startedAt)]} />,
      outcome(run.status).tone !== "ok" && runText(run.summary),
    ],
  }));
  const kept = new Set(audits.map(run => run.id));
  const rest = inbox.filter(item => !item.auditId || !kept.has(item.auditId)).map((item): Entry => {
    const { name, what } = newsText(item.title), bad = item.severity === "warn" || item.severity === "error";
    return { id: item.id, at: item.createdAt, title: name, news: item, lines: [<Facts of={[what && <span className={bad ? "hub-bad" : undefined}>{what}</span>, when(item.createdAt)]} />, runText(item.summary)] };
  });
  return [...runs, ...rest].sort((a, b) => b.at - a.at);
}

export function RecordList({ hub }: { hub: Hub }) {
  const { inbox, audits } = hub.lists, [all, setAll] = useState(false), [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const unread = (inbox ?? []).filter(item => !item.read).map(item => item.id);
    if (!unread.length) return;
    // On screen it has been seen; the mark stays until the user leaves.
    setFresh(old => new Set([...old, ...unread]));
    void callAutomationBridge("inbox.markRead", {}).catch(() => {});
  }, [inbox]);
  const list = inbox && audits && entries(inbox, audits), shown = all ? list : list?.slice(0, FIRST), left = (list?.length ?? 0) - (shown?.length ?? 0);
  return <>
    <ListHead count={list?.length} />
    {list?.length === 0 && <p className="hub-empty">아직 기록이 없습니다. 플레이북을 실행하면 단계마다 남긴 화면을 여기서 볼 수 있습니다.</p>}
    {!!shown?.length && <ul className="hub-list">{shown.map(entry => {
      const { id, title, lines, news, run } = entry, actions = nextSteps(hub, entry), [first] = actions;
      return <Row key={id} title={title} lines={lines} fresh={!!news && fresh.has(news.id)} onOpen={run ? () => openAutomationCanvas("audit", run.id) : first?.run}>
        {actions.length > 0 && <SessionMenu label={`${title} 메뉴`} actions={actions} />}
      </Row>;
    })}</ul>}
    {left > 0 && <button type="button" className="quiet hub-more" onClick={() => setAll(true)}>{left}건 더 보기</button>}
  </>;
}

/** Where a record leads: the chat that took over, the page it was about, the table it belongs to. */
function nextSteps(hub: Hub, { news, run }: Entry): SessionAction[] {
  const playbookId = run?.playbookId ?? news?.playbookId, { sessionId, profileId, tabId, url } = news ?? {}, batchId = run?.batchId;
  return [
    ...(sessionId && hub.openSession ? [{ label: "대화 열기", run: () => hub.openSession!(sessionId, profileId) }] : []),
    ...(tabId !== undefined ? [{ label: "탭 열기", run: () => hub.showTab(tabId) }] : url ? [{ label: "페이지 열기", run: () => void chrome.tabs.create({ url }) }] : []),
    ...(batchId ? [{ label: "표 열기", run: () => openAutomationCanvas("batch", batchId) }] : []),
    ...(playbookId ? [{ label: "플레이북 보기", run: () => hub.open({ name: "playbook", id: playbookId }) }] : []),
  ];
}
