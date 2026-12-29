import { useEffect, useState } from "react";

/** Off by default: when enabled, submit/delete-like clicks ask the user for one-time confirmation first. */
export function ConfirmHighRiskSetting({panel = false}: {panel?: boolean} = {}) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true, changed = false;
    void chrome.storage.local.get("confirmHighRisk").then(({ confirmHighRisk }) => { if (live && !changed) setEnabled(confirmHighRisk === true); }).catch(() => { if (live && !changed) setError("설정 상태를 불러올 수 없습니다."); }).finally(() => { if (live) setBusy(false); });
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes.confirmHighRisk && live) {
        changed = true;
        setEnabled(changes.confirmHighRisk.newValue === true);
      }
    };
    chrome.storage.onChanged?.addListener(onStorage);
    return () => { live = false; chrome.storage.onChanged?.removeListener(onStorage); };
  }, []);
  async function toggle() {
    if (busy) return;
    setBusy(true); setError("");
    const next = !enabled;
    setEnabled(next);
    try { await chrome.storage.local.set({ confirmHighRisk: next }); }
    catch { setEnabled(enabled); setError("설정을 저장하지 못했습니다. 다시 시도하세요."); }
    finally { setBusy(false); }
  }
  const controls = <>
    <p>이 설정을 켜면 제출·삭제·해지 버튼을 누르기 전에 묻습니다. 결제·송금·주문 확정으로 인식한 클릭은 설정과 관계없이 매번 확인합니다.</p>
    <label className="check"><input type="checkbox" disabled={busy} checked={enabled} onChange={() => void toggle()} /> 제출·삭제 클릭 전 확인 요청</label>
    {error && <p role="alert" className="error">{error}</p>}
    {enabled && <p role="status">고위험 클릭 사전 확인 모드가 켜졌습니다. 확인을 지원하지 않는 클라이언트에서는 고위험 클릭이 차단됩니다.</p>}
  </>;
  return panel
    ? <details className="workspace-section risk-confirmation"><summary>고위험 액션 사전 확인</summary>{controls}</details>
    : <section><h2>고위험 액션 사전 확인</h2>{controls}</section>;
}
