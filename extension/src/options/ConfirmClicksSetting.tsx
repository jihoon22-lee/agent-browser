import { useEffect, useState } from "react";
import { CONFIRM_CLICKS_KEYS, confirmClicksOf, type ConfirmClicks } from "../protocol/confirm-clicks";

const CHOICES: Array<[ConfirmClicks, string]> = [
  ["none", "묻지 않음"], ["payment", "결제·송금·주문 확정만"], ["all", "제출·삭제도"],
];

/** 버튼을 누르기 전에 사용자에게 한 번 묻는 범위. */
export function ConfirmClicksSetting() {
  const [chosen, setChosen] = useState<ConfirmClicks | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => void chrome.storage.local.get(CONFIRM_CLICKS_KEYS)
      .then(stored => { if (live) setChosen(confirmClicksOf(stored)); })
      .catch(() => { if (live) setError("설정을 불러오지 못했습니다."); });
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && CONFIRM_CLICKS_KEYS.some(key => changes[key])) load();
    };
    load();
    chrome.storage.onChanged?.addListener(onStorage);
    return () => { live = false; chrome.storage.onChanged?.removeListener(onStorage); };
  }, []);
  async function choose(next: ConfirmClicks) {
    const before = chosen;
    setError(""); setChosen(next);
    try { await chrome.storage.local.set({ confirmClicks: next }); }
    catch { setChosen(before); setError("설정을 저장하지 못했습니다. 다시 시도하세요."); }
  }
  return <section>
    <h2 id="confirm-clicks">누르기 전에 물어보기</h2>
    <p>에이전트가 버튼을 누르기 전에 사이드 패널에서 한 번 허용을 받습니다.</p>
    <div className="choices" role="radiogroup" aria-labelledby="confirm-clicks">
      {CHOICES.map(([value, label]) => <label key={value}>
        <input type="radio" name="confirm-clicks" disabled={!chosen} checked={chosen === value} onChange={() => void choose(value)} />{label}
      </label>)}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
