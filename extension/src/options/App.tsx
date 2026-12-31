import { useEffect, useState } from "react";
import type { ConnStatus } from "../background/bridge-connection";
import { ManifestOverviewView } from "../sidepanel/CompatibilityView";
import { ErrorNotice } from "../sidepanel/ErrorNotice";
import { bridgeRequest, codeOf, type Data } from "../sidepanel/workbench-state";
import { useTheme } from "../theme/themes";
import { Connection } from "./Connection";
import { DisplaySettings } from "./DisplaySettings";
import { DoctorChecks } from "./DoctorChecks";
import { McpSnippets } from "./McpSnippets";
import { PermissionSettings, WorkSettings } from "./WorkSettings";
import "./style.css";

const GROUPS = [
  { id: "connection", name: "연결", about: "Chrome을 이 PC의 OpenCode, Pi, OMP와 잇습니다." },
  { id: "work", name: "작업 방식", about: "에이전트가 브라우저를 어떻게 다룰지 정합니다." },
  { id: "permissions", name: "알림·권한", about: "켜면 Chrome이 한 번 더 확인합니다. 언제든 끌 수 있습니다." },
  { id: "display", name: "화면", about: "사이드 패널과 답변의 모습을 정합니다." },
  { id: "mcp", name: "다른 도구 연결", about: "Claude, Codex, Cursor 같은 도구에서도 이 브라우저를 쓸 수 있습니다." },
  { id: "help", name: "문제 해결", about: "연결되지 않거나 기능이 보이지 않을 때 확인합니다." },
] as const;

/** The address says which group is open, so a link from the side panel leads straight to it. */
function useGroup() {
  const read = () => GROUPS.find(group => "#" + group.id === location.hash)?.id ?? GROUPS[0].id;
  const [group, setGroup] = useState(read);
  useEffect(() => {
    const changed = () => setGroup(read());
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return group;
}

export function App() {
  const { theme, chooseTheme } = useTheme();
  const group = useGroup();
  // Until the background answers, the connection is being established; pairing stays folded meanwhile.
  const [status, setStatus] = useState<ConnStatus>({ state: "connecting" });
  const [profiles, setProfiles] = useState<Data[]>(), [defaultId, setDefaultId] = useState("");
  const [bridgeExecutable, setBridgeExecutable] = useState<string>();
  const [notice, setNotice] = useState(""), [error, setError] = useState<{ message: string; code?: string }>();
  const [busy, setBusy] = useState(false), [doctor, setDoctor] = useState<Data>();
  const connected = status.state === "connected";
  const fail = (problem: unknown) => setError({ message: problem instanceof Error ? problem.message : String(problem), code: codeOf(problem) });
  const refresh = async () => {
    const data = await bridgeRequest("profile.list");
    setProfiles(data.profiles ?? []);
    setDefaultId(data.defaultProfileId ?? "");
  };
  useEffect(() => {
    let active = true, heard = false;
    void chrome.runtime.sendMessage({ kind: "get-conn-status" }).then((value: ConnStatus | undefined) => { if (active && value && !heard) setStatus(value); }).catch(() => {});
    const listener = (message: { kind?: string; status?: ConnStatus }) => { if (message.kind === "conn-status" && message.status) { heard = true; setStatus(message.status); } };
    chrome.runtime.onMessage.addListener(listener);
    return () => { active = false; chrome.runtime.onMessage.removeListener(listener); };
  }, []);
  useEffect(() => {
    let active = true;
    if (connected) {
      void refresh().catch(problem => { if (active) fail(problem); });
      void bridgeRequest("status.get").then(data => { if (active && data?.bridgeExecutable) setBridgeExecutable(String(data.bridgeExecutable)); }).catch(() => {});
    } else { setProfiles(undefined); setDefaultId(""); }
    return () => { active = false; };
  }, [connected]);
  async function run(action: () => Promise<string | void>) {
    if (busy) return;
    setBusy(true); setError(undefined); setNotice("");
    try { setNotice(await action() || ""); }
    catch (problem) { fail(problem); }
    finally { setBusy(false); }
  }
  // A message belongs to what was just done; it does not follow the user to another group.
  useEffect(() => { setNotice(""); setError(undefined); }, [group]);
  const content = {
    connection: <Connection status={status} profiles={profiles} defaultId={defaultId} busy={busy} run={run} refresh={refresh} />,
    work: <WorkSettings connected={connected} />,
    permissions: <PermissionSettings />,
    display: <DisplaySettings theme={theme} chooseTheme={chooseTheme} />,
    mcp: <McpSnippets bridgeExecutable={bridgeExecutable} />,
    help: <>
      <h3>연결 진단</h3>
      <p>Chrome, Bridge, 실행 환경을 차례로 확인합니다. 모델에는 아무것도 보내지 않습니다.</p>
      <button type="button" className="primary" disabled={busy || !connected} onClick={() => void run(async () => { setDoctor(await bridgeRequest("doctor.run")); })}>진단 실행</button>
      {!connected && <p>Bridge에 연결한 뒤 실행할 수 있습니다. <a href="#connection">연결 확인하기</a></p>}
      {doctor && <DoctorChecks result={doctor} profiles={profiles ?? []} />}
      <details className="compat-overview-details"><summary>OpenCode·Pi·OMP에서 되는 기능 비교</summary><ManifestOverviewView /></details>
      <p className="version">AgentBrowser {chrome.runtime.getManifest?.().version}</p>
    </>,
  };
  return <div className="options">
    <nav aria-label="설정 메뉴">
      <h1>설정</h1>
      {GROUPS.map(({ id, name }) => <a key={id} href={"#" + id} aria-current={id === group ? "page" : undefined}>{name}</a>)}
    </nav>
    <main>
      {GROUPS.map(({ id, name, about }) => <section key={id} aria-labelledby={id + "-title"} hidden={id !== group}>
        <header><h2 id={id + "-title"}>{name}</h2><p>{about}</p></header>
        {id === group && error && <ErrorNotice message={error.message} code={error.code} />}
        {id === group && notice && <p role="status" className="notice">{notice}</p>}
        {content[id]}
      </section>)}
    </main>
  </div>;
}
