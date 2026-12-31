import type { ConnStatus } from "../background/bridge-connection";
import { VERDICT_META, type CompatibilityReport } from "../agents/compatibility";
import { VerdictBadge } from "./CompatibilityView";
import { DownIcon } from "./Icons";

export function connectionLabel(conn: ConnStatus) {
  switch (conn.state) {
    case "connected": return "연결됨";
    case "connecting": return "연결 중";
    case "unpaired": case "not_paired": return "페어링 필요";
    case "auth_failed": return "페어링 인증 실패";
    default: return conn.retryInMs ? `끊김 · ${Math.ceil(conn.retryInMs / 1000)}초 후 재시도` : "연결 끊김";
  }
}

type Props = {
  conn: ConnStatus;
  profileName?: string;
  directory: string;
  harnessLabel: string;
  version?: string;
  loading: boolean;
  connected: boolean;
  compat: CompatibilityReport | null | undefined;
  onEnvironment(trigger: HTMLButtonElement): void;
  onCompatibility(trigger: HTMLButtonElement): void;
};

/** The one header line: whether everything is connected, which environment is in use, and what runs in it. */
export function HeaderIdentity({ conn, profileName, directory, harnessLabel, version = "", loading, connected, compat, onEnvironment, onCompatibility }: Props) {
  const bridge = conn.state === "connected", ready = bridge && connected && !loading, alone = bridge && !profileName && !loading;
  const line = !bridge ? connectionLabel(conn) : loading ? "실행 환경 준비 중…" : ready ? `${harnessLabel} ${version}` : alone ? "Bridge" : `${harnessLabel} 연결 대기`;
  const name = profileName ?? "실행 환경 선택";
  // A version that works needs no badge; the environment panel always tells which one it is.
  const problem = ready && compat && ["legacy", "incompatible"].includes(compat.verdict) ? compat : null;
  return <div className="workspace-identity">
    <span className={`dot ${ready || alone ? "online" : bridge || conn.state === "connecting" ? "waiting" : "offline"}`} aria-hidden="true" />
    <button type="button" className="control-chip" aria-label="실행 설정" title={`${name} · ${directory || "작업 디렉터리 정보 없음"}`} onClick={event => onEnvironment(event.currentTarget)}><strong>{name}</strong><DownIcon size={13} /></button>
    <span className="connection-line" role="status" title={line}>{line}{ready ? <span className="sr-only"> 연결됨</span> : alone && " 연결됨"}</span>
    {problem && <VerdictBadge verdict={problem.verdict} short asButton title={`${VERDICT_META[problem.verdict].label} · ${problem.reason} (눌러서 지원 기능 보기)`} ariaLabel={`하네스 호환성 ${VERDICT_META[problem.verdict].label} — 지원 기능 보기`} onClick={event => onCompatibility(event.currentTarget)} />}
  </div>;
}
