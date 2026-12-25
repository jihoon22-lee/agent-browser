import { extractJsonStream } from "./json-stream";
import type { UiMessage } from "../workbench-state";

export type SessionSurfaceRecord = {
  surfaceId: string;
  sources: string[];
  mergedSource: string;
  firstMessageId: string;
  latestMessageId: string;
  updateOnlyMessageIds: Set<string>;
};

export type CanvasSurfacePayload = {
  sessionId: string;
  surfaceId: string;
  title: string;
  source: string;
  updatedAt: number;
};

const A2UI_FENCE_RE = /^[\t ]*(`{3,}|~{3,})([^\n]*)\r?\n([\s\S]*?)\r?\n[\t ]*\1[\t ]*$/gm;

/** Extracts all closed ```a2ui (or A2UI JSON envelope) code block bodies from a Markdown string. */
export function extractA2uiFences(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  A2UI_FENCE_RE.lastIndex = 0;
  for (const match of text.matchAll(A2UI_FENCE_RE)) {
    const lang = (match[2] ?? "").trim();
    const body = (match[3] ?? "").trim();
    if (!body) continue;
    if (/^a2ui(?:[-:\s].*)?$/i.test(lang)) {
      out.push(body);
    } else if (/^json$/i.test(lang) && /"(?:createSurface|updateComponents|updateDataModel|beginRendering|surfaceUpdate)"\s*:/.test(body)) {
      out.push(body);
    }
  }
  return out;
}

function inspectSurfaceIds(source: string): Array<{ surfaceId: string; isCreate: boolean }> {
  const items = extractJsonStream(source);
  if (!items || items.length === 0) return [];
  const out: Array<{ surfaceId: string; isCreate: boolean }> = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const cs = rec.createSurface as Record<string, unknown> | undefined;
    if (cs && typeof cs === "object") {
      out.push({ surfaceId: typeof cs.surfaceId === "string" && cs.surfaceId.trim() ? cs.surfaceId.trim() : "surface_0", isCreate: true });
      continue;
    }
    const br = rec.beginRendering as Record<string, unknown> | undefined;
    if (br && typeof br === "object") {
      out.push({ surfaceId: typeof br.surfaceId === "string" && br.surfaceId.trim() ? br.surfaceId.trim() : "surface_0", isCreate: true });
      continue;
    }
    for (const key of ["updateComponents", "updateDataModel", "deleteSurface", "surfaceUpdate", "dataModelUpdate"] as const) {
      const body = rec[key] as Record<string, unknown> | undefined;
      if (body && typeof body === "object") {
        out.push({ surfaceId: typeof body.surfaceId === "string" && body.surfaceId.trim() ? body.surfaceId.trim() : "surface_0", isCreate: false });
        break;
      }
    }
  }
  return out;
}

type Fence = { source: string; surfaces: Map<string, boolean> };
// Weak keys retain no history after a message is dropped. Streaming can replace
// the text on the very same part, so object identity alone is insufficient.
const parsedParts = new WeakMap<object, { text: string; fences: Fence[] }>();

function parsedFences(part: object, text: string): Fence[] {
  const cached = parsedParts.get(part);
  if (cached?.text === text) return cached.fences;
  const fences = extractA2uiFences(text).map(source => {
    const surfaces = new Map<string, boolean>();
    for (const { surfaceId, isCreate } of inspectSurfaceIds(source)) {
      surfaces.set(surfaceId, isCreate || !!surfaces.get(surfaceId));
    }
    if (!surfaces.size) surfaces.set("surface_0", false);
    return { source, surfaces };
  });
  parsedParts.set(part, { text, fences });
  return fences;
}

/**
 * Collects all A2UI surfaces across a session's assistant messages and merges multi-turn
 * `updateComponents` / `updateDataModel` streams targeting the same `surfaceId` so pinned
 * and popped-out cards update in place across turns.
 */
export function collectSessionSurfaces(messages: UiMessage[]): Map<string, SessionSurfaceRecord> {
  const map = new Map<string, SessionSurfaceRecord>();
  for (const message of messages) {
    if (message.info.role !== "assistant") continue;
    for (const part of message.parts ?? []) {
      if (part.type !== "text" || typeof part.text !== "string" || part.synthetic || part.ignored) continue;
      for (const { source, surfaces } of parsedFences(part, part.text)) {
        for (const [surfaceId, isCreate] of surfaces) {
          const existing = map.get(surfaceId);
          if (!existing) {
            map.set(surfaceId, {
              surfaceId,
              sources: [source],
              mergedSource: source,
              firstMessageId: message.info.id,
              latestMessageId: message.info.id,
              updateOnlyMessageIds: new Set(),
            });
          } else {
            existing.sources.push(source);
            existing.latestMessageId = message.info.id;
            if (!isCreate) existing.updateOnlyMessageIds.add(message.info.id);
          }
        }
      }
    }
  }
  for (const entry of map.values()) {
    if (entry.sources.length > 1) entry.mergedSource = entry.sources.join("\n");
  }
  return map;
}

export function canvasIdFor(sessionId: string, surfaceId: string): string {
  return `${sessionId}::${surfaceId}`;
}

export function canvasStorageKey(canvasId: string): string {
  return `canvasSurface:${canvasId}`;
}

export function pinnedStorageKey(sessionId: string): string {
  return `pinnedSurfaces:${sessionId}`;
}

export async function syncCanvasSurface(payload: CanvasSurfacePayload): Promise<string> {
  const id = canvasIdFor(payload.sessionId, payload.surfaceId);
  if (typeof chrome !== "undefined" && chrome.storage?.session) {
    await chrome.storage.session.set({ [canvasStorageKey(id)]: payload });
  }
  return id;
}

export async function openCanvasSurface(input: Omit<CanvasSurfacePayload, "updatedAt">): Promise<string> {
  const id = await syncCanvasSurface({ ...input, updatedAt: Date.now() });
  if (typeof chrome !== "undefined" && chrome.tabs?.create && chrome.runtime?.getURL) {
    const url = chrome.runtime.getURL(`src/canvas/index.html?id=${encodeURIComponent(id)}`);
    await chrome.tabs.create({ url });
  }
  return id;
}
