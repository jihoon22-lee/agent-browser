import { useEffect, useState } from "react";
import { useTheme } from "../theme/themes";
import type { A2uiActionEvent, A2uiActionResult } from "../sidepanel/a2ui/action";
import { DeferredA2uiCard, SafeMarkdown } from "../sidepanel/SafeMarkdown";
import { canvasStorageKey, type CanvasSurfacePayload } from "../sidepanel/a2ui/surface-store";
import { SparkleIcon } from "../sidepanel/Icons";
import { AuditReplayView } from "./AuditReplayView";
import { BatchRunnerView } from "./BatchRunnerView";

function PlainCanvasMarkdown({ markdown }: { markdown: string }) {
  return <SafeMarkdown text={markdown} />;
}

export type CanvasMode = "surface" | "audit" | "batch";

export function CanvasApp({
  canvasId,
  mode = "surface",
  auditId = "",
  batchId = "",
}: {
  canvasId: string;
  mode?: CanvasMode;
  auditId?: string;
  batchId?: string;
}) {
  useTheme();
  const [entry, setEntry] = useState<CanvasSurfacePayload | null>(null);
  const [loaded, setLoaded] = useState(mode !== "surface");
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (mode !== "surface") return;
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
  }, [canvasId, mode]);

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

  const headerTitle = mode === "audit"
    ? "시각 감사 리플레이"
    : mode === "batch"
      ? "로컬 파일 · 웹 배치 러너"
      : entry?.title || "AgentBrowser 캔버스";

  return (
    <main className="canvas-page">
      <header className="canvas-header">
        <div className="canvas-brand">
          <SparkleIcon size={16} />
          <h1>{headerTitle}</h1>
          {mode === "surface" && entry?.surfaceId && <span className="a2ui-badge tone-ai">{entry.surfaceId}</span>}
        </div>
        {status && <span className="canvas-status" role="status">{status}</span>}
      </header>
      <div className="canvas-content">
        {mode === "audit" ? (
          <AuditReplayView auditId={auditId} />
        ) : mode === "batch" ? (
          <BatchRunnerView batchId={batchId} />
        ) : !loaded ? (
          <p className="muted">캔버스를 불러오는 중…</p>
        ) : !entry ? (
          <section className="canvas-empty">
            <h2>표시할 서피스가 없습니다</h2>
            <p className="muted">세션이 종료되었거나 브라우저가 재시작되어 임시 캔버스 데이터가 정리되었습니다. 사이드 패널에서 카드의 [크게 보기]를 다시 눌러 주세요.</p>
          </section>
        ) : (
          <DeferredA2uiCard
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
