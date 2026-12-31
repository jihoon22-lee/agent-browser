import { useEffect, useState } from "react";
import { advancedAvailable } from "../agents/capabilities";
import { concurrentRequestsOn } from "../background/concurrency";
import { CONFIRM_CLICKS_KEYS, confirmClicksOf, type ConfirmClicks } from "../protocol/confirm-clicks";
import { bridgeRequest } from "../sidepanel/workbench-state";
import { PermissionRow, SwitchRow, useStored } from "./controls";

const CHOICES: Array<[ConfirmClicks, string, string]> = [
  ["none", "묻지 않음", "모든 버튼을 바로 누릅니다."],
  ["payment", "결제·송금·주문 확정만", "돈이 나가는 버튼에서만 한 번 묻습니다."],
  ["all", "제출·삭제도", "되돌리기 어려운 버튼에서도 묻습니다."],
];

/** 버튼을 누르기 전에 사용자에게 한 번 묻는 범위. */
export function ConfirmClicksSetting() {
  const { value, error, save } = useStored(CONFIRM_CLICKS_KEYS, confirmClicksOf);
  return <>
    <h3 id="confirm-clicks">누르기 전에 물어보기</h3>
    <div className="choices" role="radiogroup" aria-labelledby="confirm-clicks">
      {CHOICES.map(([choice, title, detail]) => <label key={choice}>
        <input type="radio" name="confirm-clicks" aria-label={title} disabled={!value} checked={value === choice} onChange={() => void save(choice, { confirmClicks: choice })} />
        <span><strong>{title}</strong>{choice === "payment" && <span className="tag">기본</span>}<small>{detail}</small></span>
      </label>)}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}

/** Two switches before 0.15. Whoever turned on only one of them keeps exactly that until they choose. */
const PRECISE_KEYS = ["trustedInput", "advancedBrowser"];
const preciseOf = (stored: Record<string, unknown>) => PRECISE_KEYS.filter(key => stored[key] === true).length;

export function PreciseSetting() {
  const { value = 0, error, save } = useStored(PRECISE_KEYS, preciseOf);
  const set = (on: boolean) => void save(on ? 2 : 0, Object.fromEntries(PRECISE_KEYS.map(key => [key, on])));
  return <SwitchRow title="정밀 조작" detail="실제 마우스·키보드처럼 입력합니다. 좌표 클릭, 알림창 응답, 전체 화면 캡처도 함께 켜집니다." on={value === 2} change={set} error={error}>
    {value === 1 && <p role="status">이전 버전에서 쓰던 대로 일부만 켜져 있습니다. <button type="button" onClick={() => set(true)}>모두 켜기</button> <button type="button" onClick={() => set(false)}>모두 끄기</button></p>}
    {value > 0 && <p>작업 중인 탭에 Chrome의 ‘디버깅하는 중’ 표시줄이 나타납니다. [취소]를 누르면 그 작업은 일반 입력으로 계속합니다.</p>}
    {value > 0 && !advancedAvailable() && <p>좌표 클릭, 알림창 응답, 전체 화면 캡처는 Chrome 125부터 됩니다.</p>}
  </SwitchRow>;
}

const CONCURRENT_KEYS = ["concurrentRequests"];
function ConcurrentSetting() {
  const { value = true, error, save } = useStored(CONCURRENT_KEYS, concurrentRequestsOn);
  return <SwitchRow title="여러 대화 동시에 진행" detail="서로 다른 탭에서 최대 4개까지 진행합니다." on={value} change={on => void save(on, { concurrentRequests: on })} error={error} />;
}

const WEBMCP_KEYS = ["webmcp"];
const webmcpOf = (stored: Record<string, unknown>) => stored.webmcp === true;
function WebMcpSetting() {
  const { value = false, error, save } = useStored(WEBMCP_KEYS, webmcpOf);
  return <SwitchRow title="페이지가 알린 도구 사용" detail="웹페이지가 에이전트용으로 제공하는 도구(WebMCP)를 씁니다." on={value} change={on => void save(on, { webmcp: on })} error={error}>
    {value && <p>WebMCP를 지원하는 Chrome(지금은 실험 플래그를 켠 Chrome)과 도구를 알리는 페이지에서만 동작합니다.</p>}
  </SwitchRow>;
}

type BridgeSettings = { codeMode: boolean };
/** Kept by the Bridge, which decides the default and applies it when it starts an OpenCode v2 runtime. */
export function CodeModeSetting({ connected }: { connected: boolean }) {
  const [settings, setSettings] = useState<BridgeSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (request: Promise<BridgeSettings>) => {
    setBusy(true);
    setError("");
    try { setSettings(await request); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (connected) void run(bridgeRequest<BridgeSettings>("settings.get")); }, [connected]);
  return <SwitchRow title="코드 모드" detail="OpenCode 2.4 이상에서 여러 동작을 한 번에 실행합니다. 다음에 OpenCode를 시작할 때부터 적용됩니다."
    on={settings?.codeMode ?? false} disabled={busy || !connected || !settings} error={error}
    change={codeMode => void run(bridgeRequest<BridgeSettings>("settings.set", { codeMode }))}>
    {!connected && <p>Bridge에 연결하면 바꿀 수 있습니다.</p>}
  </SwitchRow>;
}

export function WorkSettings({ connected }: { connected: boolean }) {
  return <>
    <ConfirmClicksSetting />
    <h3>입력과 화면</h3>
    <PreciseSetting />
    <ConcurrentSetting />
    <PermissionRow name="tabGroups" title="작업 탭 묶기" detail="작업 중인 탭을 AgentBrowser 그룹으로 모읍니다. 다른 그룹에 둔 탭은 옮기지 않습니다." />
    <h3>실험 기능</h3>
    <CodeModeSetting connected={connected} />
    <WebMcpSetting />
  </>;
}

export const PermissionSettings = () => <>
  <PermissionRow name="notifications" title="데스크톱 알림" detail="예약이 끝나거나 페이지가 바뀌거나 확인이 필요할 때 알립니다. 알림을 누르면 그 탭이나 기록이 열립니다." />
  <PermissionRow name="downloads" title="다운로드 확인" detail="작업 중에 받은 파일이 다 받아졌는지 확인합니다. 이름과 상태만 보고 내용은 읽지 않습니다." />
  <PermissionRow name="bookmarks" title="즐겨찾기 찾아보기" detail="에이전트가 즐겨찾기를 찾아 열 수 있습니다. 읽기만 하며, 찾은 제목과 주소는 연결된 모델에 전달됩니다." />
</>;
