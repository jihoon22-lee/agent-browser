import { useEffect, useRef, useState } from "react";
import type { Data } from "./workbench-state";
import "./panel-tools.css";

/** v1 `GET /mcp` and v2 `GET /api/mcp` statuses (v2 adds `pending`, v1 adds `needs_client_registration`). */
export const MCP_STATUS_LABELS: Readonly<Record<string, string>> = {
  connected: "연결됨",
  pending: "연결 중",
  disabled: "사용 안 함",
  failed: "실패",
  needs_auth: "인증 필요",
  needs_client_registration: "클라이언트 등록 필요",
};

export type McpRow = { name: string; status: string; label: string; error?: string; title?: string };

/** One row per server from the `{name: {status, error?, title?}}` map both adapters return, sorted by name. */
export function mcpRows(servers: Data | undefined): McpRow[] {
  return Object.entries(servers ?? {})
    .filter(([name]) => name)
    .map(([name, value]) => {
      const status = typeof value?.status === "string" && value.status ? value.status : "unknown";
      return {
        name,
        status,
        label: MCP_STATUS_LABELS[status] ?? `알 수 없는 상태 (${status})`,
        ...(typeof value?.error === "string" && value.error ? { error: value.error } : {}),
        ...(typeof value?.title === "string" && value.title && value.title !== name ? { title: value.title } : {}),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

const tone = (status: string) => status === "connected" ? "ok" : status === "pending" ? "wait" : status === "disabled" ? "off" : "problem";
const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

type Props = {
  servers: Data;
  /** When each server last announced a changed tool list (v1 `mcp.tools.changed`). */
  toolsChanged: Record<string, number>;
  onReconnect: (name: string) => Promise<void>;
  /** Connection revision: another folder or profile starts with no failures or confirmations from the old one. */
  revision?: number;
};

/**
 * MCP servers as status rows. "다시 연결" calls the server's connect API. Measured on both versions, connecting a
 * connected server starts its process again, which fails the tool calls in flight, so that one case asks first.
 * A disabled server is left to the user's configuration.
 */
export function McpServers({ servers, toolsChanged, onReconnect, revision = 0 }: Props) {
  const rows = mcpRows(servers);
  const [busy, setBusy] = useState<Record<string, true>>({});
  const [confirming, setConfirming] = useState("");
  const [failures, setFailures] = useState<Record<string, string>>({});
  const live = useRef(revision);
  live.current = revision;
  // Rows are keyed by server name, which another folder can reuse for a different server.
  useEffect(() => { setBusy({}); setConfirming(""); setFailures({}); }, [revision]);
  const reconnect = async (name: string) => {
    const at = revision;
    setConfirming("");
    setBusy(previous => ({ ...previous, [name]: true }));
    setFailures(previous => { const next = { ...previous }; delete next[name]; return next; });
    try { await onReconnect(name); }
    catch (error) { if (live.current === at) setFailures(previous => ({ ...previous, [name]: error instanceof Error ? error.message : String(error) })); }
    finally { if (live.current === at) setBusy(previous => { const next = { ...previous }; delete next[name]; return next; }); }
  };
  if (!rows.length) return <p className="muted mcp-empty">등록된 MCP 서버가 없습니다.</p>;
  return <ul className="mcp-list" aria-label="MCP 서버 상태">{rows.map(row => {
    const working = busy[row.name] === true, changedAt = toolsChanged[row.name];
    return <li key={row.name} className="mcp-row">
      <div className="mcp-row-head">
        <strong className="mcp-name" title={row.name}>{row.name}</strong>
        <span className={`mcp-status tone-${tone(row.status)}`}>{row.label}</span>
      </div>
      {row.title && <small className="mcp-title">{row.title}</small>}
      {row.error && <p className="mcp-error">{row.error}</p>}
      {row.status === "needs_auth" && <p className="muted mcp-hint">이 서버는 인증이 필요합니다. OpenCode에서 인증을 마친 뒤 다시 연결하세요.</p>}
      {row.status === "disabled" && <p className="muted mcp-hint">설정에서 꺼져 있습니다. OpenCode 설정에서 켠 뒤 사용할 수 있습니다.</p>}
      {changedAt !== undefined && <small className="mcp-tools-changed">도구 목록 갱신 {clock(changedAt)}</small>}
      {failures[row.name] && <p className="mcp-error" role="alert">다시 연결하지 못했습니다: {failures[row.name]}</p>}
      {row.status !== "disabled" && (confirming === row.name
        ? <div className="inline-confirm mcp-confirm" role="group" aria-label={`${row.name} 다시 연결 확인`}>
            <p>연결된 서버를 다시 연결하면 서버 프로세스를 다시 시작합니다. 실행 중인 도구 호출은 실패할 수 있습니다.</p>
            <div className="toolbar">
              <button type="button" className="stop" onClick={() => void reconnect(row.name)}>다시 시작</button>
              <button type="button" onClick={() => setConfirming("")}>취소</button>
            </div>
          </div>
        : <div className="mcp-actions">
            <button type="button" className="quiet mcp-reconnect" aria-label={`${row.name} 다시 연결`} disabled={working}
              onClick={() => { if (row.status === "connected") setConfirming(row.name); else void reconnect(row.name); }}>{working ? "다시 연결 중…" : "다시 연결"}</button>
          </div>)}
    </li>;
  })}</ul>;
}
