import { Component, Fragment, Suspense, lazy, memo, useMemo, type ComponentType, type ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { safeLink } from "./safe-link";
import { InteractiveTable } from "./RichResultViewers";
import { CalloutWidget, CodeBlockWidget } from "./a2ui/widgets/DocWidgets";
import type { WidgetTone } from "./a2ui/widgets/Charts";
import type { A2uiActionEvent, A2uiActionResult } from "./a2ui/action";
export { safeLink };

type A2uiCardProps = {
  source: string;
  streaming?: boolean;
  markdownRenderer: ComponentType<{ markdown: string }>;
  onAction?: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
  onPopOut?: (source: string, surfaceId: string) => void;
  onPin?: (source: string, surfaceId: string) => void;
  pinned?: boolean;
  onExportReport?: (source: string, surfaceId: string) => void;
};

let loadedA2uiCard: ComponentType<A2uiCardProps> | null = null;
let loadA2uiPromise: Promise<{ default: ComponentType<A2uiCardProps> }> | null = null;

function loadA2ui() {
  loadA2uiPromise ??= import("./a2ui/A2uiCard").then(
    m => {
      loadedA2uiCard = m.A2uiCard;
      return { default: m.A2uiCard };
    },
    error => {
      loadA2uiPromise = null;
      throw error;
    },
  );
  return loadA2uiPromise;
}

export function preloadA2uiCard(): Promise<void> {
  if (loadedA2uiCard) return Promise.resolve();
  return loadA2ui().then(() => {});
}

const LazyA2uiCard = lazy(loadA2ui);

class A2uiErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
/** Canvas and pinned cards use the same import and degrade to readable source on load failure. */
export function DeferredA2uiCard(props: A2uiCardProps) {
  return (
    <A2uiErrorBoundary fallback={<pre>{props.source}</pre>}>
      <Suspense fallback={<p className="muted">카드를 불러오는 중…</p>}>
        <LazyA2uiCard {...props} />
      </Suspense>
    </A2uiErrorBoundary>
  );
}

function inline(text: string, depth = 0): ReactNode[] {
  if (depth > 4) return [text];
  const result: ReactNode[] = [];
  // Linear-time inline matcher: double/single backtick code, **bold**, __bold__, ~~strike~~, *italic* (with \* escape), and links/images with balanced 1-level parentheses in URLs.
  const pattern = /(``[^`]+``|`[^`]+`|\*\*(?:[^*]|(?:\*(?!\*)))+\*\*|__(?:[^_]|(?:_(?!_)))+__|~~(?:[^~]|(?:~(?!~)))+~~|\*(?!\s)(?:[^*\\]|\\.)+(?<!\s)\*|!?\[[^\]]+\]\((?:[^\s()]|\([^\s()]*\))+\))/g;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index!;
    if (idx > from) result.push(text.slice(from, idx));
    const raw = match[0];
    if (raw.startsWith("``") && raw.endsWith("``")) result.push(<code key={idx}>{raw.slice(2, -2).trim()}</code>);
    else if (raw.startsWith("`")) result.push(<code key={idx}>{raw.slice(1, -1)}</code>);
    else if (raw.startsWith("**") || raw.startsWith("__")) result.push(<strong key={idx}>{inline(raw.slice(2, -2), depth + 1)}</strong>);
    else if (raw.startsWith("~~")) result.push(<del key={idx}>{inline(raw.slice(2, -2), depth + 1)}</del>);
    else if (raw.startsWith("*")) result.push(<em key={idx}>{inline(raw.slice(1, -1), depth + 1)}</em>);
    else {
      const isImage = raw.startsWith("!");
      const link = /^!?\[([^\]]+)\]\((.+)\)$/.exec(raw);
      if (link) {
        const href = safeLink(link[2]!);
        if (isImage) result.push(href ? <a key={idx} href={href} target="_blank" rel="noopener noreferrer">{link[1]}</a> : link[1]);
        else result.push(href ? <a key={idx} href={href} target="_blank" rel="noopener noreferrer">{inline(link[1]!, depth + 1)}</a> : inline(link[1]!, depth + 1));
      } else result.push(raw);
    }
    from = idx + raw.length;
  }
  if (from < text.length) result.push(text.slice(from));
  return result;
}
function parseTableRow(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));
}
function isTableSeparator(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = parseTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{1,}:?$/.test(cell));
}
function isTableHeader(line: string, nextLine: string | undefined): boolean {
  if (!nextLine || !line.includes("|") || !isTableSeparator(nextLine)) return false;
  const hasEdgePipe = line.trimStart().startsWith("|");
  const cells = parseTableRow(line);
  return hasEdgePipe ? cells.length > 0 : cells.length >= 2;
}
function isHorizontalRule(line: string): boolean {
  return /^\s*(?:-(?:\s*-){2,}|\*(?:\s*\*){2,}|_(?:\s*_){2,})\s*$/.test(line);
}
function isA2uiLanguage(lang: string): boolean {
  return /^a2ui(?:[-:\s].*)?$/i.test(lang.trim());
}
function looksLikeA2uiJsonEnvelope(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  return /"(?:createSurface|updateComponents|beginRendering|surfaceUpdate)"\s*:/.test(trimmed);
}
function PlainA2uiMarkdown({ markdown }: { markdown: string }) {
  return <SafeMarkdown text={markdown} />;
}

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;
const ALERT_TONE: Record<string, { tone: WidgetTone; label: string }> = {
  NOTE: { tone: "accent", label: "참고" },
  TIP: { tone: "success", label: "팁" },
  IMPORTANT: { tone: "ai", label: "중요" },
  WARNING: { tone: "warning", label: "주의" },
  CAUTION: { tone: "danger", label: "경고" },
};

export const SafeMarkdown = memo(function SafeMarkdown({
  text,
  enableA2ui = false,
  isStreaming,
  onA2uiAction,
  onSendPrompt,
  onDraftPrompt,
  onPopOutA2ui,
  onPinA2ui,
  pinnedSurfaceIds,
  onExportA2uiReport,
}: {
  text: string;
  enableA2ui?: boolean;
  isStreaming?: boolean;
  onA2uiAction?: (action: A2uiActionEvent) => A2uiActionResult | void;
  onSendPrompt?: (text: string) => void;
  onDraftPrompt?: (text: string) => void;
  onPopOutA2ui?: (source: string, surfaceId: string) => void;
  onPinA2ui?: (source: string, surfaceId: string) => void;
  pinnedSurfaceIds?: Set<string>;
  onExportA2uiReport?: (source: string, surfaceId: string) => void;
}) {
  const blocks = useMemo(() => {
    const lines = text.replaceAll("\r\n", "\n").split("\n"), out: ReactNode[] = [];
    const isBlockBoundary = (idx: number): boolean => {
      if (idx >= lines.length) return true;
      const candidate = lines[idx]!;
      return (
        !candidate.trim() ||
        /^\s*(`{3,}|~{3,})/.test(candidate) ||
        isHorizontalRule(candidate) ||
        /^\s*(#{1,6})\s+/.test(candidate) ||
        /^\s*([-*+]|\d+\.)\s+/.test(candidate) ||
        /^>\s?/.test(candidate) ||
        isTableHeader(candidate, lines[idx + 1])
      );
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const fenceOpen = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceOpen) {
        const start = i;
        const fenceMarker = fenceOpen[1]!;
        const fenceChar = fenceMarker[0]!;
        const fenceLen = fenceMarker.length;
        const language = fenceOpen[2]!.trim();
        const a2uiFence = enableA2ui && isA2uiLanguage(language);
        const closeRe = new RegExp(`^\\s*\\${fenceChar}{${fenceLen},}\\s*$`);
        const inlineCloseRe = new RegExp(`([}\\]]\\s*)\\${fenceChar}{${fenceLen},}\\s*$`);
        const code: string[] = [];
        let closed = false;
        // A closing fence is recognised by fence syntax alone; quotes in the fenced content never hide it.
        while (++i < lines.length) {
          const current = lines[i]!;
          if (closeRe.test(current)) {
            closed = true;
            break;
          }
          if (a2uiFence && inlineCloseRe.test(current)) {
            code.push(current.replace(inlineCloseRe, "$1"));
            closed = true;
            break;
          }
          code.push(current);
        }
        const joined = code.join("\n");
        const isJsonA2ui = enableA2ui && closed && /^json$/i.test(language) && looksLikeA2uiJsonEnvelope(joined);
        if (a2uiFence || isJsonA2ui) {
          const surfaceIdMatch = /"surfaceId"\s*:\s*"([^"]+)"/.exec(joined);
          const surfaceIdHint = surfaceIdMatch?.[1];
          const cardProps: A2uiCardProps = {
            source: joined,
            streaming: !closed && isStreaming !== false,
            markdownRenderer: PlainA2uiMarkdown,
            onAction: onA2uiAction,
            onSendPrompt,
            onDraftPrompt,
            onPopOut: onPopOutA2ui,
            onPin: onPinA2ui,
            pinned: surfaceIdHint ? pinnedSurfaceIds?.has(surfaceIdHint) : false,
            onExportReport: onExportA2uiReport,
          };
          const codeFallback = <CodeBlockWidget key={`code-${start}`} code={joined} language={language} />;
          if (loadedA2uiCard) {
            const SyncA2uiCard = loadedA2uiCard;
            out.push(<A2uiErrorBoundary key={`a2ui-${start}`} fallback={codeFallback}><SyncA2uiCard {...cardProps} /></A2uiErrorBoundary>);
          } else {
            out.push(
              <A2uiErrorBoundary key={`a2ui-${start}`} fallback={codeFallback}>
                <Suspense fallback={<div className="a2ui-loading muted">카드를 불러오는 중…</div>}>
                  <LazyA2uiCard {...cardProps} />
                </Suspense>
              </A2uiErrorBoundary>,
            );
          }
          continue;
        }
        out.push(
          enableA2ui
            ? <CodeBlockWidget key={`code-${start}`} code={joined} language={language} />
            : <div className="code-block" key={`code-${start}`}><div><span>{language}</span><CopyButton text={joined} label="코드 복사" /></div><pre><code>{joined}</code></pre></div>,
        );
        continue;
      }
      if (!line.trim()) continue;
      if (isHorizontalRule(line)) {
        out.push(<hr key={`hr-${i}`} />);
        continue;
      }
      const heading = /^\s*(#{1,6})\s+(.+)$/.exec(line);
      if (heading) {
        const level = heading[1]!.length;
        const body = inline(heading[2]!);
        out.push(level === 1 ? <h3 key={i} className="md-h1">{body}</h3> : level === 2 ? <h4 key={i} className="md-h2">{body}</h4> : level === 3 ? <h5 key={i} className="md-h3">{body}</h5> : <h6 key={i} className="md-h4">{body}</h6>);
        continue;
      }
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const start = i, ordered = /^\s*\d+\.\s+/.test(line), items: ReactNode[] = [];
        const matcher = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/;
        // A list continued after a code block or table keeps the number the author wrote.
        const written = ordered ? /^\s*(\d{1,9})\./.exec(line) : null;
        const first = written ? Number(written[1]) : 1;
        for (;;) {
          items.push(<li key={i}>{inline(lines[i]!.replace(matcher, ""))}</li>);
          // Blank lines between items do not end the list.
          let following = i + 1;
          while (following < lines.length && !lines[following]!.trim()) following++;
          if (following >= lines.length || !matcher.test(lines[following]!)) break;
          i = following;
        }
        out.push(ordered ? <ol key={`ol-${start}`} start={first === 1 ? undefined : first}>{items}</ol> : <ul key={`ul-${start}`}>{items}</ul>); continue;
      }
      if (isTableHeader(line, lines[i + 1])) {
        const start = i, rows: string[][] = [parseTableRow(line)];
        i += 2;
        while (i < lines.length && lines[i]!.includes("|") && !isHorizontalRule(lines[i]!)) { rows.push(parseTableRow(lines[i]!)); i++; }
        i--;
        if (enableA2ui && rows.length >= 2) {
          out.push(<InteractiveTable key={`tbl-${start}`} title="표" columns={rows[0]!} rows={rows.slice(1)} />);
        } else {
          out.push(<div className="table-scroll" key={`tbl-${start}`}><table><thead><tr>{rows[0]!.map((cell, c) => <th key={c}>{inline(cell)}</th>)}</tr></thead><tbody>{rows.slice(1).map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{inline(cell)}</td>)}</tr>)}</tbody></table></div>);
        }
        continue;
      }
      if (/^>\s?/.test(line)) {
        const start = i, quoted: string[] = [];
        do { quoted.push(lines[i]!.replace(/^>\s?/, "")); i++; } while (i < lines.length && /^>\s?/.test(lines[i]!)); i--;
        const alertMatch = enableA2ui && quoted.length > 0 ? ALERT_RE.exec(quoted[0]!.trim()) : null;
        if (alertMatch) {
          const meta = ALERT_TONE[alertMatch[1]!.toUpperCase()] ?? { tone: "accent" as WidgetTone, label: alertMatch[1]! };
          const title = alertMatch[2]?.trim() || meta.label;
          const body = quoted.slice(1).join("\n").trim() || title;
          out.push(<CalloutWidget key={`bq-${start}`} title={title} text={body} tone={meta.tone} />);
          continue;
        }
        out.push(<blockquote key={`bq-${start}`}>{quoted.map((q, idx) => <Fragment key={idx}>{idx > 0 && <br />}{inline(q)}</Fragment>)}</blockquote>); continue;
      }
      const start = i, para: string[] = [line];
      while (i + 1 < lines.length && !isBlockBoundary(i + 1)) {
        para.push(lines[++i]!);
      }
      out.push(<p key={start}>{para.map((pLine, idx) => <Fragment key={idx}>{idx > 0 && <br />}{inline(pLine)}</Fragment>)}</p>);
    }
    return out;
  }, [text, enableA2ui, isStreaming, onA2uiAction, onSendPrompt, onDraftPrompt, onPopOutA2ui, onPinA2ui, pinnedSurfaceIds, onExportA2uiReport]);
  return <div className="markdown">{blocks}</div>;
});
