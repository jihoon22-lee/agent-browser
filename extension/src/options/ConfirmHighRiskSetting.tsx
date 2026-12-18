import { useEffect, useState } from "react";

/** Off by default: when enabled, submit/delete-like clicks ask the user for one-time confirmation first. */
export function ConfirmHighRiskSetting() {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void chrome.storage.local.get("confirmHighRisk").then(({ confirmHighRisk }) => { if (live) setEnabled(confirmHighRisk === true); }).catch(() => {});
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes.confirmHighRisk && live) setEnabled(changes.confirmHighRisk.newValue === true);
    };
    chrome.storage.onChanged?.addListener(onStorage);
    return () => { live = false; chrome.storage.onChanged?.removeListener(onStorage); };
  }, []);
  async function toggle() {
    if (busy) return;
    setBusy(true); setError("");
    const next = !enabled;
    try {
      await chrome.storage.local.set({ confirmHighRisk: next });
      setEnabled(next);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  return <section><h2>고위험 액션 사전 확인</h2>
    <p>제출·결제·삭제·해지 성격의 버튼을 에이전트가 클릭하기 전에 단발 확인 카드로 한 번 더 묻습니다. 기본값은 끔이며, 승인은 해당 클릭 1회에만 적용됩니다.</p>
    <label className="check"><input type="checkbox" disabled={busy} checked={enabled} onChange={() => void toggle()} /> 제출·삭제 클릭 전 확인 요청</label>
    {error && <p role="alert" className="error">{error}</p>}
    {enabled && <p role="status">고위험 클릭 사전 확인 모드가 켜졌습니다. 확인을 지원하지 않는 클라이언트에서는 고위험 클릭이 차단됩니다.</p>}
  </section>;
}
