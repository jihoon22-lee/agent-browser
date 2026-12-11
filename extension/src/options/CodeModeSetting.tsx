import { useEffect, useState } from "react";
import { bridgeRequest } from "../sidepanel/workbench-state";

type Settings = { codeMode: boolean; codeModeDefault: boolean; codeModeChosen: boolean };

/** Kept by the Bridge, which decides the default and applies it when it starts an OpenCode v2 runtime. */
export function CodeModeSetting({ connected }: { connected: boolean }) {
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void bridgeRequest<Settings>("settings.get").then(value => { if (live) setSettings(value); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [connected]);
  async function toggle() {
    if (busy || !settings) return;
    setBusy(true); setError("");
    try { setSettings(await bridgeRequest<Settings>("settings.set", { codeMode: !settings.codeMode })); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  return <section><h2>코드 모드</h2>
    <p>OpenCode 2.4 이상에서 모델이 여러 브라우저 동작을 스크립트 한 번으로 실행합니다. 다음 런타임 시작부터 적용됩니다.</p>
    <label className="check"><input type="checkbox" disabled={busy || !connected || !settings} checked={settings?.codeMode ?? false} onChange={() => void toggle()} /> 코드 모드 사용</label>
    {error && <p role="alert" className="error">{error}</p>}
    {!connected && <p>Bridge에 먼저 연결하세요.</p>}
  </section>;
}
