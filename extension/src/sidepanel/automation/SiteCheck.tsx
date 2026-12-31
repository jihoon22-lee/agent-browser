import { useEffect, useState } from "react";
import { ScreenshotCompareWidget } from "../a2ui/widgets/InteractiveWidgets";
import { callAutomationBridge, type ReplayOutcome } from "../automation-types";
import { formatErrorLogContext, formatFailedRequestsContext, type DebugSummary } from "../qa-context";
import { download } from "../workbench-state";
import type { Hub } from "./hub";
import { Choose, Form } from "./parts";
import { reportHtml, reportMarkdown, verdict, type CheckResult } from "./site-report";
import { runText } from "./text";
import { firstValues, given, missingValue, ValueFields, type Values } from "./ValueFields";

type Capture = DebugSummary & { sinceMs?: number; beforeImg?: string; afterImg?: string };
async function ask(message: { kind: string } & Record<string, unknown>): Promise<Capture> {
  const answer = await chrome.runtime.sendMessage(message);
  if (!answer?.ok) throw Error(answer?.error?.message ?? "페이지를 점검하지 못했습니다.");
  return answer.result;
}

/** Reloads the page in front, replays a playbook on it if one is chosen, and tells what went wrong meanwhile. */
export function SiteCheck({ hub }: { hub: Hub }) {
  const [logs, setLogs] = useState<DebugSummary>(), [result, setResult] = useState<CheckResult>(), [id, setId] = useState(""), [values, setValues] = useState<Values>({});
  // One without steps has nothing to replay.
  const playbooks = hub.lists.playbooks?.filter(playbook => playbook.steps.length) ?? [], playbook = playbooks.find(item => item.id === id), variables = playbook?.variables ?? [];
  /** What the page in front has reported so far. Of one that cannot be read any more, what was seen of it stays. */
  const read = () => ask({ kind: "debug-summary" }).then(now => { setLogs(now); return now; }, () => undefined);
  useEffect(() => {
    const follow = () => void read();
    follow();
    chrome.tabs.onActivated?.addListener(follow);
    return () => chrome.tabs.onActivated?.removeListener(follow);
  }, []);

  const check = async () => {
    setResult(undefined);
    if (id && !playbook) throw Error("고른 플레이북이 없습니다. 다시 고르세요.");
    const missing = missingValue(variables, values);
    if (missing) throw Error(missing);
    const start = await ask({ kind: "qa-before-reload" }), { tabId } = start;
    if (!tabId) throw Error("점검할 탭을 확인하지 못했습니다.");
    const run = playbook && await callAutomationBridge<ReplayOutcome>("playbook.run", { playbookId: id, unattended: false, tabId, variables: given(values) });
    // Only what the page reported after it was loaded again counts.
    const end = await ask({ kind: "qa-after-capture", tabId, sinceMs: start.sinceMs });
    if (end.tabId !== tabId || !Array.isArray(end.errors) || !Array.isArray(end.failedRequests)) throw Error("같은 탭의 점검 결과를 확인하지 못했습니다.");
    if (end.complete === false) throw Error("기록이 일부 빠져 결과를 확인하지 못했습니다. 다시 점검하세요.");
    const attached = start.attached && end.attached;
    setLogs(end);
    setResult({
      title: end.title || start.title || "현재 탭", url: end.url || start.url || "", before: start.beforeImg ?? "", after: end.afterImg ?? "", attached, errors: end.errors, failedRequests: end.failedRequests,
      played: run && { name: playbook.name, summary: runText(run.summary), ok: run.status === "ok" },
    });
    await hub.reload("handoffs");
  };

  const found = result && verdict(result);
  return <section aria-label="화면 점검">
    <h3>화면 점검</h3>
    <p className="muted">지금 보는 페이지를 새로 고치고 콘솔 오류와 실패한 요청이 있는지 봅니다. 요청의 헤더와 본문은 모으지 않습니다.</p>
    <Form label="화면 점검" busyLabel="점검 중…" save={check}>
      <Choose label="새로 고친 뒤 실행할 플레이북" value={id} change={next => { setId(next); setValues(firstValues(playbooks.find(item => item.id === next)?.variables ?? [])); }}
        options={[["", "없음"], ...playbooks.map(item => [item.id, item.name] as const)]} />
      <ValueFields variables={variables} values={values} change={setValues} />
    </Form>
    {result && <>
      <div className={found!.ok === false ? "error" : "notice"} role="status">{found!.text}{result.played && <p className="muted">{result.played.name} · {result.played.summary}</p>}</div>
      {result.before && result.after && <ScreenshotCompareWidget title="새로 고치기 전과 후" before={{ src: result.before, label: "전" }} after={{ src: result.after, label: "후" }} />}
    </>}
    {!result && logs && <p className="muted">{logs.attached ? `지금까지 콘솔 오류 ${logs.errors.length}건, 실패한 요청 ${logs.failedRequests.length}건을 모았습니다.` : "설정에서 정밀 조작을 켜면 이 페이지의 오류를 모읍니다."}</p>}
    {(result || logs?.attached) && <div className="hub-actions">
      <button type="button" onClick={() => void hub.act(async () => {
        if (result) { hub.draft(reportMarkdown(result)); return; }
        const now = await read() ?? logs!;
        hub.draft(`${formatErrorLogContext(now)}\n\n${formatFailedRequestsContext(now)}`);
      })}>오류 기록을 대화에 넣기</button>
      {result && <button type="button" onClick={() => download("page-check.html", reportHtml(result), "text/html;charset=utf-8")}>보고서 저장</button>}
    </div>}
  </section>;
}
