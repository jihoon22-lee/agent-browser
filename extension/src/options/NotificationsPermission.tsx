import { useEffect, useState } from "react";

/** Optional notifications permission: requested only from this explicit click, never by an agent tool. */
export function NotificationsPermission() {
  const [granted, setGranted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const permissions = chrome.permissions;
    if (!permissions) return;
    let live = true;
    const refresh = () => {
      void permissions
        .contains({ permissions: ["notifications"] })
        .then(value => {
          if (live) setGranted(value);
        })
        .catch(() => {});
    };
    refresh();
    permissions.onAdded.addListener(refresh);
    permissions.onRemoved.addListener(refresh);
    return () => {
      live = false;
      permissions.onAdded.removeListener(refresh);
      permissions.onRemoved.removeListener(refresh);
    };
  }, []);

  function toggle() {
    if (busy || !chrome.permissions) return;
    setBusy(true);
    setMessage("");
    const action = granted
      ? chrome.permissions.remove({ permissions: ["notifications"] })
      : chrome.permissions.request({ permissions: ["notifications"] });
    void action
      .then(async () => {
        const allowed = await chrome.permissions.contains({ permissions: ["notifications"] });
        setGranted(allowed);
        setMessage(allowed ? "자동 인계·페이지 감시·예약 실행 데스크톱 알림을 표시합니다." : "데스크톱 알림을 사용하지 않습니다. 배지와 실행 인박스는 계속 표시됩니다.");
      })
      .catch(error => setMessage(String(error)))
      .finally(() => setBusy(false));
  }

  return (
    <section>
      <h2>데스크톱 알림 (자동화 · 인계)</h2>
      <p>
        허용하면 예약 실행 완료, 페이지 변화 감지, 로그인/2FA/승인 대기로 인한 자동 일시정지 시 Windows 데스크톱 알림을 띄웁니다. 알림을 누르면 해당 탭이나 결과 캔버스로 바로 이동합니다.
      </p>
      <button type="button" disabled={busy} onClick={toggle}>
        {granted ? "데스크톱 알림 해제" : "데스크톱 알림 허용"}
      </button>
      <p role="status">{message || (granted ? "허용됨" : "허용 안 됨")}</p>
    </section>
  );
}
