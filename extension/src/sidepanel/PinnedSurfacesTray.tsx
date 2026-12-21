import { lazy, Suspense, useState } from "react";
import { SafeMarkdown } from "./SafeMarkdown";
import type { A2uiActionEvent, A2uiActionResult } from "./a2ui/action";
import type { SessionSurfaceRecord } from "./a2ui/surface-store";
import { ChevronIcon, SparkleIcon } from "./Icons";

const LazyA2uiCard = lazy(() => import("./a2ui/A2uiCard").then(m => ({ default: m.A2uiCard })));

function PlainPinnedMarkdown({ markdown }: { markdown: string }) {
  return <SafeMarkdown text={markdown} />;
}

export function PinnedSurfacesTray({
  surfaces,
  onUnpin,
  onPopOut,
  onAction,
  onSendPrompt,
  onDraftPrompt,
}: {
  surfaces: SessionSurfaceRecord[];
  onUnpin: (surfaceId: string) => void;
  onPopOut: (source: string, surfaceId: string) => void;
  onAction: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt: (text: string) => void;
  onDraftPrompt: (text: string) => void;
}) {
  const [open, setOpen] = useState(true);
  if (surfaces.length === 0) return null;

  return (
    <section className="pinned-tray" aria-label="고정된 A2UI 카드">
      <button
        type="button"
        className="pinned-tray-toggle"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <ChevronIcon size={12} className={open ? "rotated" : undefined} />
        <SparkleIcon size={12} />
        <strong>고정된 카드 ({surfaces.length})</strong>
        <small className="muted">후속 턴에서 같은 서피스가 자동 갱신됩니다</small>
      </button>
      {open && (
        <div className="pinned-tray-list">
          {surfaces.map(record => (
            <Suspense key={record.surfaceId} fallback={<div className="a2ui-loading muted">고정 카드를 불러오는 중…</div>}>
              <LazyA2uiCard
                source={record.mergedSource}
                markdownRenderer={PlainPinnedMarkdown}
                onAction={onAction}
                onSendPrompt={onSendPrompt}
                onDraftPrompt={onDraftPrompt}
                onPopOut={onPopOut}
                onPin={(_, id) => onUnpin(id)}
                pinned
              />
            </Suspense>
          ))}
        </div>
      )}
    </section>
  );
}
