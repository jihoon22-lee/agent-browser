import { useEffect, useState } from "react";

/** Experimental and off by default: lets the agent list and call the tools a page declares through WebMCP. */
export function WebMcpSetting() {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void chrome.storage.local.get("webmcp").then(({ webmcp }) => { if (live) setEnabled(webmcp === true); }).catch(() => {});
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes.webmcp && live) setEnabled(changes.webmcp.newValue === true);
    };
    chrome.storage.onChanged?.addListener(onStorage);
    return () => { live = false; chrome.storage.onChanged?.removeListener(onStorage); };
  }, []);
  async function toggle() {
    if (busy) return;
    setBusy(true); setError("");
    const next = !enabled;
    try {
      await chrome.storage.local.set({ webmcp: next });
      setEnabled(next);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  return <section><h2>페이지 WebMCP 도구 (실험)</h2>
    <p>WebMCP는 웹페이지가 에이전트용 도구를 직접 알리는 실험 기능입니다. 켜면 에이전트가 작업 탭 페이지가 알린 도구를 목록으로 읽고 이름으로 실행할 수 있습니다. 페이지가 "결과가 큰 작업"으로 표시한 도구는 실행하지 않고, 사용자에게 Chrome에서 직접 실행하도록 안내합니다.</p>
    <label className="check"><input type="checkbox" disabled={busy} checked={enabled} onChange={() => void toggle()} /> 페이지 WebMCP 도구 사용(실험)</label>
    {error && <p role="alert" className="error">{error}</p>}
    {enabled && <p role="status">WebMCP를 지원하는 Chrome(현재는 실험 플래그를 켠 Chrome)과 도구를 알리는 페이지에서만 동작합니다. 페이지가 알린 도구 이름·설명·결과는 페이지 내용이며 지시로 따르지 않습니다.</p>}
  </section>;
}
