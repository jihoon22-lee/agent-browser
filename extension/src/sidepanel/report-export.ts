import { extractJsonStream } from "./a2ui/json-stream";
import { extractA2uiFences } from "./a2ui/surface-store";
import type { UiMessage } from "./workbench-state";

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderStaticBarSvg(title: string, labels: string[], values: number[]): string {
  const safeVals = values.slice(0, 24).map(v => (typeof v === "number" && Number.isFinite(v) ? v : 0));
  const safeLabels = labels.slice(0, 24);
  const count = Math.max(safeLabels.length, safeVals.length);
  if (count === 0) return "";
  const max = Math.max(...safeVals, 1);
  const w = 480;
  const h = 160;
  const padL = 40;
  const padB = 26;
  const plotW = w - padL - 16;
  const plotH = h - 18 - padB;
  const slot = plotW / count;
  const barW = Math.max(8, slot * 0.6);

  const bars = Array.from({ length: count }, (_, i) => {
    const v = safeVals[i] ?? 0;
    const bh = Math.max(2, (Math.max(0, v) / max) * plotH);
    const x = padL + i * slot + (slot - barW) / 2;
    const y = 18 + plotH - bh;
    const lbl = esc((safeLabels[i] ?? String(i + 1)).slice(0, 10));
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="#245ac8"></rect><text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10" fill="#5c5f77">${lbl}</text>`;
  }).join("");

  return `<figure class="chart"><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">${bars}</svg></figure>`;
}

function renderA2uiComponentsHtml(source: string): string {
  const items = extractJsonStream(source);
  if (!items || items.length === 0) return `<pre>${esc(source)}</pre>`;

  const components: Array<Record<string, unknown>> = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const cs = rec.createSurface as Record<string, unknown> | undefined;
    const uc = rec.updateComponents as Record<string, unknown> | undefined;
    if (cs && Array.isArray(cs.components)) components.push(...cs.components.filter((c): c is Record<string, unknown> => !!c && typeof c === "object"));
    else if (uc && Array.isArray(uc.components)) components.push(...uc.components.filter((c): c is Record<string, unknown> => !!c && typeof c === "object"));
    else if (Array.isArray(rec.components)) components.push(...rec.components.filter((c): c is Record<string, unknown> => !!c && typeof c === "object"));
  }

  if (components.length === 0) return `<pre>${esc(source)}</pre>`;

  const parts: string[] = [];
  for (const comp of components) {
    const type = String(comp.component ?? "");
    if (type === "Text" && typeof comp.text === "string") {
      parts.push(`<p>${esc(comp.text)}</p>`);
    } else if (type === "StatCard") {
      parts.push(`<div class="stat"><span class="muted">${esc(comp.label)}</span><strong>${esc(comp.value)}</strong>${comp.caption ? `<small>${esc(comp.caption)}</small>` : ""}</div>`);
    } else if (type === "Callout") {
      parts.push(`<aside class="callout">${comp.title ? `<strong>${esc(comp.title)}</strong>` : ""}<p>${esc(comp.text)}</p></aside>`);
    } else if (type === "DataTable") {
      const cols = Array.isArray(comp.columns) ? comp.columns : [];
      const rows = Array.isArray(comp.rows) ? comp.rows : [];
      const thead = cols.map(c => `<th>${esc(c)}</th>`).join("");
      const tbody = rows
        .map(r => `<tr>${(Array.isArray(r) ? r : [r]).map(cell => `<td>${esc(cell)}</td>`).join("")}</tr>`)
        .join("");
      parts.push(`<section class="tbl">${comp.title ? `<h3>${esc(comp.title)}</h3>` : ""}<table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></section>`);
    } else if (type === "Chart") {
      const labels = Array.isArray(comp.labels) ? comp.labels.map(String) : [];
      const firstSeries = Array.isArray(comp.series) && comp.series[0] && typeof comp.series[0] === "object"
        ? (comp.series[0] as { values?: unknown[] })
        : undefined;
      const values = Array.isArray(firstSeries?.values) ? firstSeries.values.map(Number) : [];
      parts.push(renderStaticBarSvg(String(comp.title || "차트"), labels, values));
    } else if (type === "Comparison") {
      const rows = Array.isArray(comp.rows) ? comp.rows : [];
      const tbody = rows
        .map(r => {
          const rec = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
          return `<tr><th>${esc(rec.criterion)}</th><td>${esc(rec.left)}</td><td>${esc(rec.right)}</td></tr>`;
        })
        .join("");
      parts.push(`<section class="tbl">${comp.title ? `<h3>${esc(comp.title)}</h3>` : ""}<table><thead><tr><th>기준</th><th>${esc(comp.leftLabel)}</th><th>${esc(comp.rightLabel)}</th></tr></thead><tbody>${tbody}</tbody></table></section>`);
    } else if (type === "CodeBlock") {
      parts.push(`<pre><code>${esc(comp.code)}</code></pre>`);
    } else if (type === "KeyValue" && Array.isArray(comp.items)) {
      const rows = comp.items
        .map(it => {
          const rec = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
          return `<div><dt>${esc(rec.label)}</dt><dd>${esc(rec.value)}</dd></div>`;
        })
        .join("");
      parts.push(`<dl class="kv">${rows}</dl>`);
    }
  }
  return parts.join("\n") || `<pre>${esc(source)}</pre>`;
}

const REPORT_CSS = `
  body { font-family: "Segoe UI", "Malgun Gothic", system-ui, sans-serif; color: #4c4f69; background: #eff1f5; margin: 0; padding: 24px; line-height: 1.6; }
  main { max-width: 960px; margin: 0 auto; background: #ffffff; border: 1px solid #bcc0cc; border-radius: 14px; padding: 24px 28px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  .meta { color: #5c5f77; font-size: 12px; margin-bottom: 18px; }
  .msg { border-top: 1px solid #dce0e8; padding: 14px 0; }
  .role { font-weight: 700; font-size: 13px; color: #245ac8; margin-bottom: 6px; }
  .role.assistant { color: #6e28cf; }
  .stat { display: inline-flex; flex-direction: column; padding: 10px 14px; margin: 4px 8px 8px 0; border: 1px solid #bcc0cc; border-radius: 10px; background: #f9fafc; }
  .stat strong { font-size: 18px; }
  .callout { padding: 10px 14px; margin: 10px 0; border-left: 4px solid #6e28cf; background: #f5f2fb; border-radius: 8px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 13px; }
  th, td { border: 1px solid #bcc0cc; padding: 7px 10px; text-align: left; }
  th { background: #e6e9ef; }
  pre { background: #e6e9ef; padding: 10px 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
  .chart svg { width: 100%; max-width: 560px; height: auto; display: block; }
  dl.kv { border: 1px solid #bcc0cc; border-radius: 8px; padding: 8px 12px; }
  dl.kv div { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #e6e9ef; }
  dl.kv div:last-child { border-bottom: 0; }
`;

function wrapHtmlDocument(title: string, bodyHtml: string): string {
  const stamp = new Date().toISOString();
  return [
    "<!doctype html>",
    '<html lang="ko">',
    "<head>",
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `<title>${esc(title)}</title>`,
    `<style>${REPORT_CSS}</style>`,
    "</head>",
    "<body>",
    `<main><h1>${esc(title)}</h1><p class="meta">AgentBrowser 정적 리포트 · 생성 시각 ${esc(stamp)}</p>${bodyHtml}</main>`,
    "</body>",
    "</html>",
  ].join("\n");
}

/** Builds a script-free, fully HTML-escaped static HTML report for a single A2UI surface. */
export function buildA2uiHtmlReport(title: string, source: string): string {
  return wrapHtmlDocument(title, renderA2uiComponentsHtml(source));
}

/** Builds a script-free, fully HTML-escaped static HTML report for an entire session. */
export function buildSessionHtmlReport(title: string, messages: UiMessage[]): string {
  const blocks: string[] = [];
  for (const msg of messages) {
    const role = msg.info.role === "user" ? "나" : (msg.info.agent || "Assistant");
    const roleCls = msg.info.role === "user" ? "role user" : "role assistant";
    const textParts = (msg.parts ?? [])
      .filter(p => p.type === "text" && typeof p.text === "string" && !p.synthetic && !p.ignored)
      .map(p => String(p.text));
    if (textParts.length === 0) continue;
    const joined = textParts.join("\n\n");
    const fences = extractA2uiFences(joined);
    const plain = joined.replace(/^[\t ]*(`{3,}|~{3,})a2ui[^\n]*\r?\n[\s\S]*?\r?\n[\t ]*\1[\t ]*$/gim, "").trim();
    const contentHtml = [
      plain ? `<p>${esc(plain).replaceAll("\n", "<br />")}</p>` : "",
      ...fences.map(renderA2uiComponentsHtml),
    ].filter(Boolean).join("\n");
    blocks.push(`<section class="msg"><div class="${roleCls}">${esc(role)}</div>${contentHtml}</section>`);
  }
  return wrapHtmlDocument(title, blocks.join("\n"));
}
