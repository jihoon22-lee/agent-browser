import { useEffect, useState } from "react";
import { useTheme } from "../theme/themes";
import { A2uiCard, type A2uiActionEvent, type A2uiActionResult } from "../sidepanel/a2ui/A2uiCard";
import { SafeMarkdown } from "../sidepanel/SafeMarkdown";
import { canvasStorageKey, type CanvasSurfacePayload } from "../sidepanel/a2ui/surface-store";
import { SparkleIcon } from "../sidepanel/Icons";

function PlainCanvasMarkdown({ markdown }: { markdown: string }) {
  return <SafeMarkdown text={markdown} />;
}

export function CanvasApp({ canvasId }: { canvasId: string }) {
  useTheme();
  const [entry, setEntry] = useState<CanvasSurfacePayload | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let live = true;
    const key = canvasStorageKey(canvasId);
    const load = () => {
      if (typeof chrome === "undefined" || !chrome.storage?.session) {
        if (live) setLoaded(true);
        return;
      }
      void chrome.storage.session.get(key).then(data => {
        if (!live) return;
        const val = data[key] as CanvasSurfacePayload | undefined;
        setEntry(val ?? null);
        setLoaded(true);
      }).catch(() => {
        if (live) setLoaded(true);
      });
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && Object.hasOwn(changes, key)) {
        setEntry((changes[key]?.newValue as CanvasSurfacePayload | undefined) ?? null);
        setLoaded(true);
      }
    };
    load();
    chrome.storage?.onChanged?.addListener(changed);
    return () => {
      live = false;
      chrome.storage?.onChanged?.removeListener(changed);
    };
  }, [canvasId]);

  const relay = (actionKind: "a2ui" | "send" | "draft", extra: Record<string, unknown>) => {
    if (!entry || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
    void chrome.runtime.sendMessage({
      kind: "canvas-action",
      sessionId: entry.sessionId,
      surfaceId: entry.surfaceId,
      actionKind,
      ...extra,
    }).then(() => {
      setStatus(actionKind === "draft" ? "사이드 패널 입력란에 채웠습니다." : "사이드 패널 세션으로 전달했습니다.");
    }).catch(() => {
      setStatus("사이드 패널이 열려 있는지 확인하세요.");
    });
  };

  const handleA2uiAction = (action: A2uiActionEvent): A2uiActionResult => {
    relay("a2ui", { action });
    return "sent";
  };

  return (
    <main className="canvas-page">
      <header className="canvas-header">
        <div className="canvas-brand">
          <SparkleIcon size={16} />
          <h1>{entry?.title || "AgentBrowser 캔버스"}</h1>
          {entry?.surfaceId && <span className="a2ui-badge tone-ai">{entry.surfaceId}</span>}
        </div>
        {status && <span className="canvas-status" role="status">{status}</span>}
      </header>
      <div className="canvas-content">
        {!loaded ? (
          <p className="muted">캔버스를 불러오는 중…</p>
        ) : !entry ? (
          <section className="canvas-empty">
            <h2>표시할 서피스가 없습니다</h2>
            <p className="muted">세션이 종료되었거나 브라우저가 재시작되어 임시 캔버스 데이터가 정리되었습니다. 사이드 패널에서 카드의 [크게 보기]를 다시 눌러 주세요.</p>
          </section>
        ) : (
          <A2uiCard
            source={entry.source}
            markdownRenderer={PlainCanvasMarkdown}
            onAction={handleA2uiAction}
            onSendPrompt={text => relay("send", { text })}
            onDraftPrompt={text => relay("draft", { text })}
          />
        )}
      </div>
    </main>
  );
}
