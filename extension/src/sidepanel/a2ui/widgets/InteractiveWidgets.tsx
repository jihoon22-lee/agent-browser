import { useState } from "react";
import { ExternalIcon, SparkleIcon, TabIcon } from "../../Icons";
import { safeLink } from "../../safe-link";
import { download } from "../../workbench-state";
import { isSafeRasterDataUrl } from "../action";

export type FollowUpPromptItem =
  | string
  | {
      label: string;
      prompt?: string;
      mode?: "send" | "draft";
    };

export function FollowUpChipsWidget({
  title,
  prompts,
  onSendPrompt,
  onDraftPrompt,
}: {
  title?: string;
  prompts: FollowUpPromptItem[];
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
}) {
  const safe = (Array.isArray(prompts) ? prompts.slice(0, 12) : [])
    .map(item =>
      typeof item === "string"
        ? { label: item.trim(), prompt: item.trim(), mode: "send" as const }
        : {
            label: String(item?.label ?? item?.prompt ?? "").trim(),
            prompt: String(item?.prompt ?? item?.label ?? "").trim(),
            mode: item?.mode === "draft" ? ("draft" as const) : ("send" as const),
          },
    )
    .filter(item => item.label && item.prompt);

  if (!safe.length) return null;

  return (
    <div className="a2ui-followups" aria-label={title || "추천 후속 질문"}>
      {title && <small className="a2ui-followups-title">{title}</small>}
      <div className="a2ui-followup-list">
        {safe.map((item, idx) => (
          <button
            key={idx}
            type="button"
            className="a2ui-followup-chip"
            title={item.mode === "draft" ? `입력란에 채움: ${item.prompt}` : `바로 전송: ${item.prompt}`}
            onClick={() => {
              if (item.mode === "draft") onDraftPrompt?.(item.prompt);
              else if (onSendPrompt) onSendPrompt(item.prompt);
              else onDraftPrompt?.(item.prompt);
            }}
          >
            <SparkleIcon size={11} />
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export type LocalActionItem = {
  label: string;
  kind: "copy" | "export" | "draft" | "focusTab" | "highlightElement";
  text?: string;
  filename?: string;
  mime?: string;
  tabId?: number;
  ref?: string;
  query?: string;
  variant?: "default" | "primary";
};

async function triggerHighlightElement(params: { tabId?: number; ref?: string; query?: string }): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return false;
  try {
    const res = await chrome.runtime.sendMessage({
      kind: "highlight-element",
      ...(typeof params.tabId === "number" ? { tabId: params.tabId } : {}),
      ...(typeof params.ref === "string" && params.ref ? { ref: params.ref } : {}),
      ...(typeof params.query === "string" && params.query ? { query: params.query } : {}),
    });
    return res?.ok === true;
  } catch {
    return false;
  }
}

function triggerFocusTab(tabId: number): void {
  if (typeof chrome === "undefined" || !chrome.tabs?.update) return;
  void chrome.tabs.get(tabId).then(tab => {
    if (tab.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
    return chrome.tabs.update(tabId, { active: true });
  }).catch(() => {});
}

export function ActionBarWidget({
  actions,
  onDraftPrompt,
}: {
  actions: LocalActionItem[];
  onDraftPrompt?: (text: string) => void;
}) {
  const [feedback, setFeedback] = useState<string>("");
  const safe = (Array.isArray(actions) ? actions.slice(0, 8) : []).filter(a => a && typeof a.label === "string" && a.label.trim());
  if (!safe.length) return null;

  const run = async (action: LocalActionItem) => {
    setFeedback("");
    if (action.kind === "copy") {
      try {
        await navigator.clipboard.writeText(action.text ?? "");
        setFeedback(`${action.label} 완료`);
      } catch {
        setFeedback("복사 실패");
      }
      return;
    }
    if (action.kind === "export") {
      const safeName = (action.filename || "export.txt").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_");
      download(safeName, action.text ?? "", action.mime || "text/plain;charset=utf-8");
      setFeedback(`${safeName} 저장됨`);
      return;
    }
    if (action.kind === "draft") {
      if (action.text) onDraftPrompt?.(action.text);
      setFeedback("입력란에 채웠습니다");
      return;
    }
    if (action.kind === "focusTab" && typeof action.tabId === "number" && action.tabId > 0) {
      triggerFocusTab(action.tabId);
      return;
    }
    if (action.kind === "highlightElement") {
      const ok = await triggerHighlightElement({ tabId: action.tabId, ref: action.ref, query: action.query });
      setFeedback(ok ? "페이지에서 요소를 강조했습니다" : "요소를 찾지 못했습니다");
    }
  };

  return (
    <div className="a2ui-action-bar" role="group" aria-label="로컬 빠른 동작">
      <div className="toolbar">
        {safe.map((action, idx) => (
          <button
            key={idx}
            type="button"
            className={action.variant === "primary" ? "primary" : undefined}
            onClick={() => void run(action)}
          >
            {action.label}
          </button>
        ))}
      </div>
      {feedback && <small className="muted" role="status">{feedback}</small>}
    </div>
  );
}

export function ElementLinkWidget({
  label,
  subtitle,
  tabId,
  ref: elementRef,
  query,
  url,
}: {
  label: string;
  subtitle?: string;
  tabId?: number;
  ref?: string;
  query?: string;
  url?: string;
}) {
  const [status, setStatus] = useState<string>("");
  const safeHref = url ? safeLink(url) : undefined;

  const handleLocate = async () => {
    setStatus("");
    const ok = await triggerHighlightElement({ tabId, ref: elementRef, query });
    if (ok) {
      setStatus("페이지에서 강조됨");
      return;
    }
    if (typeof tabId === "number" && tabId > 0) {
      triggerFocusTab(tabId);
      setStatus("탭으로 이동함");
      return;
    }
    setStatus("대상을 찾지 못했습니다");
  };

  return (
    <div className="a2ui-element-link-wrap">
      <button type="button" className="a2ui-tab-link a2ui-element-link" onClick={() => void handleLocate()}>
        <TabIcon size={14} />
        <span className="a2ui-tab-link-text">
          <strong>{label}</strong>
          {(subtitle || elementRef || query) && (
            <small>{subtitle || (elementRef ? `요소 ${elementRef}` : query)}</small>
          )}
        </span>
        <span className="a2ui-tab-link-id">
          {status || (typeof tabId === "number" && tabId > 0 ? `탭 #${tabId} · 보기` : "페이지 보기")}
        </span>
      </button>
      {safeHref && (
        <a className="a2ui-element-ext" href={safeHref} target="_blank" rel="noopener noreferrer" title="새 탭에서 열기">
          <ExternalIcon size={12} />
        </a>
      )}
    </div>
  );
}

export type ShotFrame = { src: string; label?: string };

export function ScreenshotCompareWidget({
  title,
  before,
  after,
  frames,
}: {
  title?: string;
  before?: ShotFrame;
  after?: ShotFrame;
  frames?: ShotFrame[];
}) {
  const safeBefore = before && isSafeRasterDataUrl(before.src) ? before : undefined;
  const safeAfter = after && isSafeRasterDataUrl(after.src) ? after : undefined;
  const safeFrames = (Array.isArray(frames) ? frames.slice(0, 12) : []).filter(
    f => f && typeof f.src === "string" && isSafeRasterDataUrl(f.src),
  );

  const [mode, setMode] = useState<"wipe" | "toggle">("wipe");
  const [split, setSplit] = useState(50);
  const [showAfter, setShowAfter] = useState(true);
  const [activeFrame, setActiveFrame] = useState(0);

  if (safeBefore && safeAfter) {
    return (
      <div className="a2ui-shot-compare">
        <div className="a2ui-shot-head">
          <strong>{title || "화면 전·후 비교"}</strong>
          <div className="toolbar">
            <button type="button" className="quiet" aria-pressed={mode === "wipe"} onClick={() => setMode("wipe")}>
              슬라이더
            </button>
            <button type="button" className="quiet" aria-pressed={mode === "toggle"} onClick={() => setMode("toggle")}>
              전환
            </button>
          </div>
        </div>

        {mode === "wipe" ? (
          <div className="a2ui-shot-stage">
            <img className="a2ui-shot-base" src={safeAfter.src} alt={safeAfter.label || "이후 화면"} />
            <div className="a2ui-shot-overlay" style={{ width: `${split}%` }}>
              <img src={safeBefore.src} alt={safeBefore.label || "이전 화면"} />
            </div>
            <span className="a2ui-shot-tag left">{safeBefore.label || "이전"}</span>
            <span className="a2ui-shot-tag right">{safeAfter.label || "이후"}</span>
          </div>
        ) : (
          <div className="a2ui-shot-stage">
            <img
              className="a2ui-shot-base"
              src={showAfter ? safeAfter.src : safeBefore.src}
              alt={showAfter ? (safeAfter.label || "이후 화면") : (safeBefore.label || "이전 화면")}
            />
            <span className="a2ui-shot-tag left">{showAfter ? (safeAfter.label || "이후") : (safeBefore.label || "이전")}</span>
          </div>
        )}

        <div className="a2ui-shot-controls">
          {mode === "wipe" ? (
            <label className="a2ui-shot-slider-label">
              <span>비교 위치 {split}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={split}
                aria-label="이전·이후 화면 비교 슬라이더"
                onChange={e => setSplit(Number(e.target.value))}
              />
            </label>
          ) : (
            <button type="button" onClick={() => setShowAfter(v => !v)}>
              {showAfter ? `${safeBefore.label || "이전"} 보기` : `${safeAfter.label || "이후"} 보기`}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (safeFrames.length > 0) {
    const current = safeFrames[Math.min(activeFrame, safeFrames.length - 1)]!;
    return (
      <div className="a2ui-shot-compare">
        {title && <strong className="a2ui-widget-heading">{title}</strong>}
        <div className="a2ui-shot-stage">
          <img className="a2ui-shot-base" src={current.src} alt={current.label || `단계 ${activeFrame + 1}`} />
          {current.label && <span className="a2ui-shot-tag left">{current.label}</span>}
        </div>
        {safeFrames.length > 1 && (
          <div className="a2ui-shot-filmstrip" role="tablist" aria-label="단계별 캡처 목록">
            {safeFrames.map((frame, idx) => (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={idx === activeFrame}
                className={idx === activeFrame ? "a2ui-shot-thumb active" : "a2ui-shot-thumb"}
                onClick={() => setActiveFrame(idx)}
              >
                <img src={frame.src} alt={frame.label || `캡처 ${idx + 1}`} />
                <small>{frame.label || `#${idx + 1}`}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="a2ui-shot-compare">
      {title && <strong className="a2ui-widget-heading">{title}</strong>}
      <p className="muted">안전한 인라인 캡처 이미지가 없습니다.</p>
    </div>
  );
}
