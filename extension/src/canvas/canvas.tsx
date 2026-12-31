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
  playbookId = "",
}: {
  canvasId: string;
  mode?: CanvasMode;
  auditId?: string;
  batchId?: string;
  playbookId?: string;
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
      setStatus(actionKind === "draft" ? "대화 입력창에 넣었습니다." : "대화로 보냈습니다.");
    }).catch(() => {
      setStatus("보내지 못했습니다. 사이드 패널을 연 뒤 다시 하세요.");
    });
  };

  const handleA2uiAction = (action: A2uiActionEvent): A2uiActionResult => {
    relay("a2ui", { action });
    return "sent";
  };

  const title = mode === "audit" ? "실행 기록" : mode === "batch" ? "표로 실행" : entry?.title || "크게 보기";
  useEffect(() => { document.title = `${title} · AgentBrowser`; }, [title]);

  return (
    <main className="canvas-page">
      <header className="canvas-header">
        <div className="canvas-brand">
          <SparkleIcon size={16} />
          <h1>{title}</h1>
        </div>
        {status && <span className="canvas-status" role="status">{status}</span>}
      </header>
      <div className="canvas-content">
        {mode === "audit" ? (
          <AuditReplayView auditId={auditId} />
        ) : mode === "batch" ? (
          <BatchRunnerView batchId={batchId} playbookId={playbookId} />
        ) : !loaded ? (
          <p className="muted">불러오는 중…</p>
        ) : !entry ? (
          <section className="canvas-empty">
            <h2>보여 줄 내용이 없습니다</h2>
            <p className="muted">크게 본 화면은 브라우저를 다시 시작하면 지워집니다. 대화에서 카드의 [크게 보기]를 다시 누르세요.</p>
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
