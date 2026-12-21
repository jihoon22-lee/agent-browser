import { Component, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { A2uiSurface, MarkdownComponentContext, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, type ProcessableMessage } from "@a2ui/web_core/processing";
import type { ActionPayload } from "@a2ui/web_core";
import type { SurfaceModel } from "@a2ui/web_core/state";
import { injectBasicCatalogStyles } from "@a2ui/web_core/catalogs/basic/v1";
import { A2UI_CATALOGS, A2uiPanelActionsContext } from "./catalog";
import { A2UI_MAX_NESTING_DEPTH, parseA2uiBlock, parseA2uiStreaming, type ParsedA2uiPayload } from "./parser";
import { CopyButton } from "../CopyButton";
import { SparkleIcon } from "../Icons";

function pruneDroppedReferences(comps: Record<string, unknown>[], droppedIds: Set<string>): Record<string, unknown>[] {
  if (droppedIds.size === 0) return comps;
  return comps.map(raw => {
    const comp = { ...raw };
    if (Array.isArray(comp.children)) {
      comp.children = comp.children.filter(id => typeof id !== "string" || !droppedIds.has(id));
    } else if (comp.children && typeof comp.children === "object") {
      const ch = comp.children as Record<string, unknown>;
      if (Array.isArray(ch.explicitList)) {
        comp.children = { ...ch, explicitList: ch.explicitList.filter(id => typeof id !== "string" || !droppedIds.has(id)) };
      }
    }
    for (const slot of ["child", "trigger", "content"] as const) {
      if (typeof comp[slot] === "string" && droppedIds.has(comp[slot])) {
        delete comp[slot];
      }
    }
    if (Array.isArray(comp.tabs)) {
      comp.tabs = comp.tabs.filter(tab => {
        if (!tab || typeof tab !== "object") return false;
        const c = (tab as Record<string, unknown>).child;
        return typeof c !== "string" || !droppedIds.has(c);
      });
    }
    return comp;
  });
}

function probeComponentList(
  comps: unknown[],
  version: unknown,
  catalogId: unknown,
): { valid: Record<string, unknown>[]; droppedIds: Set<string>; changed: boolean } {
  const valid: Record<string, unknown>[] = [];
  const droppedIds = new Set<string>();
  let changed = false;
  const procVersion = version === "v0.9" ? "v0.9" : "v1.0";
  for (const comp of comps) {
    if (!comp || typeof comp !== "object") {
      changed = true;
      continue;
    }
    const compRec = comp as Record<string, unknown>;
    const probe = new MessageProcessor(A2UI_CATALOGS, undefined, { version: procVersion, reportErrorsOnly: true });
    try {
      const probeErrs = probe.processMessagesWithErrors([
        {
          version: version ?? "1.0",
          createSurface: {
            surfaceId: "_probe",
            catalogId,
            components: [compRec],
          },
        } as unknown as ProcessableMessage,
      ]);
      if (probeErrs.length === 0) {
        valid.push(compRec);
      } else {
        changed = true;
        if (typeof compRec.id === "string") droppedIds.add(compRec.id);
      }
    } finally {
      probe.dispose();
    }
  }
  return { valid: pruneDroppedReferences(valid, droppedIds), droppedIds, changed };
}

/**
 * If an atomic createSurface or updateComponents failed because a single component still failed strict
 * schema validation, isolate and omit only the invalid component(s) and prune dangling references to them.
 */
function isolateValidComponents(messages: ProcessableMessage[]): ProcessableMessage[] | null {
  let changed = false;
  const recovered: ProcessableMessage[] = [];
  const catalogBySurface = new Map<string, unknown>();
  for (const msg of messages) {
    const rec = msg as Record<string, unknown>;
    const cs = rec.createSurface as Record<string, unknown> | undefined;
    if (cs) {
      if (typeof cs.surfaceId === "string") catalogBySurface.set(cs.surfaceId, cs.catalogId);
      if (!Array.isArray(cs.components) || cs.components.length === 0) {
        recovered.push(msg);
        continue;
      }
      const { valid, changed: csChanged } = probeComponentList(cs.components, rec.version, cs.catalogId);
      if (csChanged) changed = true;
      if (valid.length > 0 && valid.some(c => c.id === "root")) {
        recovered.push({
          ...rec,
          createSurface: { ...cs, components: valid },
        } as unknown as ProcessableMessage);
      } else {
        return null;
      }
      continue;
    }
    const uc = rec.updateComponents as Record<string, unknown> | undefined;
    if (uc && Array.isArray(uc.components) && uc.components.length > 0) {
      const sid = typeof uc.surfaceId === "string" ? uc.surfaceId : "surface_0";
      const catalogId = catalogBySurface.get(sid) ?? A2UI_CATALOGS[0]?.id;
      const { valid, changed: ucChanged } = probeComponentList(uc.components, rec.version, catalogId);
      if (ucChanged) changed = true;
      if (valid.length > 0) {
        recovered.push({
          ...rec,
          updateComponents: { ...uc, components: valid },
        } as unknown as ProcessableMessage);
      } else {
        return null;
      }
      continue;
    }
    recovered.push(msg);
  }
  return changed ? recovered : null;
}

import { formatA2uiActionMessage, type A2uiActionEvent, type A2uiActionResult } from "./action";
export { formatA2uiActionMessage, type A2uiActionEvent, type A2uiActionResult };

class A2uiErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

let stylesInjected = false;
function ensureStyles() {
  if (stylesInjected || typeof document === "undefined") return;
  stylesInjected = true;
  try {
    injectBasicCatalogStyles();
  } catch {
    // jsdom lacks constructable stylesheets; CSS variables in style.css still apply.
  }
}

type ProcessedState = {
  source: string;
  ready: boolean;
  surfaces: SurfaceModel<ReactCatalogComponent>[];
  errors: string[];
};

const FORMAT_ERROR_NOTE = "A2UI 카드 형식에 일부 오류가 있어 원문 데이터를 접어 표시합니다.";
const MAX_PROBLEMS = 3;
const MAX_PROBLEM_CHARS = 120;
const FORMAT_ERROR_RE = /Invalid .* message|validation/i;
const COMPONENT_ERROR_RE = /^Validation failed for component '([^']+)' \(([^)]*)\):\s*(.*)$/s;

function clip(text: string): string {
  return text.length > MAX_PROBLEM_CHARS ? `${text.slice(0, MAX_PROBLEM_CHARS)}…` : text;
}

/**
 * Up to 3 short, concrete problems from the validation errors: `id (Type) · field: detail` when the library names the
 * component, otherwise the error's first line. Stack frames are dropped and repeated union branches count once per field.
 */
export function describeA2uiProblems(errors: string[]): string[] {
  const out: string[] = [];
  const push = (line: string) => {
    const clean = clip(line.replace(/\s+/g, " ").trim());
    if (clean && !out.includes(clean)) out.push(clean);
  };
  for (const error of errors) {
    if (out.length >= MAX_PROBLEMS) break;
    const first = error.split("\n").find(line => line.trim() && !/^\s*at\s/.test(line)) ?? "";
    const match = COMPONENT_ERROR_RE.exec(first.trim());
    if (!match) { push(first); continue; }
    const [, type, id, rest] = match;
    const seen = new Set<string>();
    for (const issue of rest!.split(/\s*[;,]\s+(?=[^\s:;,]+: )/)) {
      const at = issue.indexOf(": ");
      const field = at > 0 ? issue.slice(0, at) : "";
      const detail = at > 0 ? issue.slice(at + 2) : issue;
      if (seen.has(field)) continue;
      seen.add(field);
      push(`${id} (${type}) · ${field && field !== "root" ? `${field}: ` : ""}${detail}`);
    }
  }
  return out.slice(0, MAX_PROBLEMS);
}

function humanizeA2uiError(raw: string): string {
  if (!raw) return "A2UI 카드를 렌더링하지 못했습니다.";
  if (/call stack|recursion limit|logical depth/i.test(raw)) return `A2UI 카드의 중첩 깊이가 상한(${A2UI_MAX_NESTING_DEPTH}단계)을 넘어 표시하지 않습니다.`;
  if (FORMAT_ERROR_RE.test(raw)) return FORMAT_ERROR_NOTE;
  if (/Catalog not found/i.test(raw)) return "지원하지 않는 A2UI 카탈로그 ID입니다.";
  if (/Surface .* not found/i.test(raw)) return "A2UI 서피스 정의가 누락되었습니다.";
  return raw;
}

function hasKnownRoot(surface: SurfaceModel<ReactCatalogComponent>): boolean {
  const root = surface.componentsModel.get("root");
  if (!root) return false;
  return surface.catalog.components.has(root.type);
}

export const A2uiCard = memo(function A2uiCard({
  source,
  streaming,
  markdownRenderer,
  onAction,
  onSendPrompt,
  onDraftPrompt,
  onPopOut,
  onPin,
  pinned,
  onExportReport,
}: {
  source: string;
  streaming?: boolean;
  markdownRenderer: React.ComponentType<{ markdown: string }>;
  onAction?: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
  onPopOut?: (source: string, surfaceId: string) => void;
  onPin?: (source: string, surfaceId: string) => void;
  pinned?: boolean;
  onExportReport?: (source: string, surfaceId: string) => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const [lastAction, setLastAction] = useState<{ name: string; status: "sent" | "drafted" } | null>(null);
  const [processed, setProcessed] = useState<ProcessedState>({ source: "", ready: false, surfaces: [], errors: [] });
  const actionRef = useRef(onAction);
  actionRef.current = onAction;
  const panelActions = useMemo(
    () => ({ onSendPrompt, onDraftPrompt }),
    [onSendPrompt, onDraftPrompt],
  );

  useEffect(() => { ensureStyles(); }, []);

  // The error boundary below wraps only the rendered surface: a throw here would take down the whole message list.
  const parsed = useMemo((): ParsedA2uiPayload | null => {
    try {
      return streaming ? parseA2uiStreaming(source) : parseA2uiBlock(source);
    } catch (err) {
      return streaming ? null : { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [source, streaming]);

  // Create and dispose MessageProcessor strictly inside useEffect so abandoned concurrent renders never leak processors.
  useEffect(() => {
    if (!parsed || !parsed.ok) {
      if (!streaming) setProcessed({ source, ready: true, surfaces: [], errors: [] });
      return;
    }
    const errors: string[] = [];
    const processor = new MessageProcessor(
      A2UI_CATALOGS,
      (payload: ActionPayload) => {
        const event: A2uiActionEvent = {
          name: payload.name,
          surfaceId: payload.surfaceId,
          sourceComponentId: payload.sourceComponentId,
          context: payload.context ?? {},
          userMessage: payload.userMessage,
        };
        const result = actionRef.current?.(event);
        if (result === "blocked") setLastAction(null);
        else if (result === "drafted") setLastAction({ name: event.name, status: "drafted" });
        else setLastAction({ name: event.name, status: "sent" });
      },
      {
        version: "v1.0",
        reportErrorsOnly: true,
        errorHandler: err => {
          const msg = (err as { error?: { message?: string } })?.error?.message;
          if (msg) errors.push(msg);
        },
      },
    );
    const process = (messages: ProcessableMessage[]) => {
      try {
        return processor.processMessagesWithErrors(messages);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        return [];
      }
    };
    const outErrors = process(parsed.messages);
    for (const err of outErrors) {
      const msg = (err as { error?: { message?: string } })?.error?.message;
      if (msg) errors.push(msg);
    }
    let allSurfaces = Array.from(processor.model.surfacesMap.values()) as SurfaceModel<ReactCatalogComponent>[];
    let renderable = allSurfaces.filter(hasKnownRoot);

    // Resilient fallback: if one malformed component rolled back createSurface, retry with only valid components.
    if (renderable.length === 0 && errors.length > 0) {
      let salvaged: ProcessableMessage[] | null = null;
      try {
        salvaged = isolateValidComponents(parsed.messages);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
      if (salvaged) {
        process(salvaged);
        allSurfaces = Array.from(processor.model.surfacesMap.values()) as SurfaceModel<ReactCatalogComponent>[];
        renderable = allSurfaces.filter(hasKnownRoot);
      }
    }

    if (allSurfaces.length > 0 && renderable.length === 0) {
      errors.push("A2UI 서피스에 표시 가능한 root 컴포넌트가 없습니다.");
    }
    setProcessed({ source, ready: true, surfaces: renderable, errors: [...new Set(errors)] });
    return () => { processor.dispose(); };
  }, [parsed, source, streaming]);

  if (streaming && processed.surfaces.length === 0) {
    return (
      <section className="a2ui-shell a2ui-streaming" aria-label="AI 생성 UI 준비 중">
        <header className="a2ui-shell-header">
          <span className="a2ui-shell-badge"><SparkleIcon size={12} /> AI 생성 UI</span>
          <span className="muted">구성 중…</span>
        </header>
        <div className="a2ui-skeleton" aria-hidden="true">
          <span className="a2ui-skel-line short" />
          <span className="a2ui-skel-line" />
          <span className="a2ui-skel-line medium" />
        </div>
      </section>
    );
  }

  const rawFallback = (reason: string, details: string[] = []) => {
    const note = humanizeA2uiError(reason);
    const problems = note === FORMAT_ERROR_NOTE ? describeA2uiProblems(details.filter(d => FORMAT_ERROR_RE.test(d))) : [];
    return (
    <section className="a2ui-shell a2ui-fallback" aria-label="AI 생성 UI 원문">
      <header className="a2ui-shell-header">
        <span className="a2ui-shell-badge"><SparkleIcon size={12} /> AI 생성 UI</span>
        <CopyButton text={source} label="코드 복사" />
      </header>
      <p className="muted a2ui-fallback-note">{note}</p>
      {problems.length > 0 && (
        <ul className="a2ui-fallback-problems">
          {problems.map(problem => <li key={problem}>{problem}</li>)}
        </ul>
      )}
      <details className="a2ui-fallback-raw">
        <summary>원본 A2UI 데이터 보기</summary>
        <pre><code>{source}</code></pre>
      </details>
    </section>
    );
  };

  if (!streaming && (!parsed || !parsed.ok)) {
    return rawFallback(parsed?.error ?? "A2UI 카드를 해석하지 못했습니다.");
  }
  // Treat stale `processed` from an earlier source or streaming frame as not ready yet (prevents fallback flash).
  if (!streaming && (!processed.ready || processed.source !== source)) {
    return (
      <section className="a2ui-shell a2ui-streaming" aria-label="AI 생성 UI 준비 중">
        <header className="a2ui-shell-header">
          <span className="a2ui-shell-badge"><SparkleIcon size={12} /> AI 생성 UI</span>
          <span className="muted">렌더링 중…</span>
        </header>
      </section>
    );
  }
  if (processed.surfaces.length === 0) {
    return rawFallback(processed.errors[0] || "표시할 A2UI 서피스가 없습니다.", processed.errors);
  }

  const primarySurfaceId = processed.surfaces[0]?.id ?? "surface_0";

  return (
    <section className={`a2ui-shell${streaming ? " a2ui-streaming-live" : ""}`} aria-label="AI 생성 UI" data-surface-origin="ai" data-surface-id={primarySurfaceId}>
      <header className="a2ui-shell-header">
        <span className="a2ui-shell-badge">
          <SparkleIcon size={12} /> AI 생성 UI
          {streaming && <span className="a2ui-streaming-pill">실시간 구성 중…</span>}
        </span>
        <div className="a2ui-shell-tools">
          {lastAction && (
            <span className={lastAction.status === "sent" ? "a2ui-action-sent" : "a2ui-action-drafted"} role="status">
              {lastAction.status === "sent" ? `전송됨 · ${lastAction.name}` : `입력란에 채움 · ${lastAction.name}`}
            </span>
          )}
          {!streaming && onPin && (
            <button
              type="button"
              className="quiet a2ui-source-toggle"
              aria-pressed={pinned === true}
              title={pinned ? "상단 고정 해제" : "대화 상단에 고정"}
              onClick={() => onPin(source, primarySurfaceId)}
            >
              {pinned ? "고정됨" : "고정"}
            </button>
          )}
          {!streaming && onPopOut && (
            <button
              type="button"
              className="quiet a2ui-source-toggle"
              title="넓은 새 탭에서 크게 보기"
              onClick={() => onPopOut(source, primarySurfaceId)}
            >
              크게 보기
            </button>
          )}
          {!streaming && onExportReport && (
            <button
              type="button"
              className="quiet a2ui-source-toggle"
              title="이 카드를 리포트로 내보내기"
              onClick={() => onExportReport(source, primarySurfaceId)}
            >
              리포트
            </button>
          )}
          <button
            type="button"
            className="quiet a2ui-source-toggle"
            aria-expanded={showSource}
            onClick={() => setShowSource(v => !v)}
          >
            {showSource ? "카드 보기" : "소스"}
          </button>
        </div>
      </header>
      {parsed?.ok && parsed.warnings.length > 0 && (
        <p className="a2ui-warning-note" role="status">{parsed.warnings.join(" ")}</p>
      )}
      {showSource ? (
        <div className="a2ui-source-view">
          <div className="toolbar"><CopyButton text={source} label="JSON 복사" /></div>
          <pre><code>{source}</code></pre>
        </div>
      ) : (
        <A2uiErrorBoundary key={source} fallback={rawFallback("A2UI 컴포넌트 렌더링 중 오류가 발생했습니다.")}>
          <A2uiPanelActionsContext.Provider value={panelActions}>
            <MarkdownComponentContext.Provider value={markdownRenderer}>
              <div className="a2ui-surface-host">
                {processed.surfaces.map(surface => (
                  <A2uiSurface key={surface.id} surface={surface} />
                ))}
              </div>
            </MarkdownComponentContext.Provider>
          </A2uiPanelActionsContext.Provider>
        </A2uiErrorBoundary>
      )}
    </section>
  );
});
