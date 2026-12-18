/** Files the person attached to one panel request. Only these can reach a page's file input, and only
 * while that request runs: the model never names a local path. Kept in memory, never in storage. */
export type Attachment = { name: string; mime: string; dataUrl: string };

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 5;
// chrome.runtime messages carry the data URLs; keep a request well under the 64 MiB message limit.
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

const plainName = (name: unknown): name is string =>
  typeof name === "string" && name.length > 0 && name.length <= 200 && !/[\\/\u0000-\u001f]/.test(name) && name !== "." && name !== "..";
function decodedBytes(dataUrl: string) {
  const comma = dataUrl.indexOf(",");
  const head = dataUrl.slice(0, comma), body = dataUrl.slice(comma + 1);
  if (!head.endsWith(";base64")) return body.length;
  return Math.floor(body.length * 3 / 4) - (body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0);
}

/** The files that fit the limits, in order, and the names of the rest. The panel applies it before sending,
 * so the message stays small; the background applies it again on receipt. */
/** "a.png", then "a (2).png": two attachments with one name stay separately uploadable. */
function distinct(name: string, used: Set<string>) {
  if (!used.has(name)) return name;
  const dot = name.lastIndexOf("."), [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) if (!used.has(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`;
}
export function selectAttachments(files: unknown): { accepted: Attachment[]; skipped: string[] } {
  const accepted: Attachment[] = [], skipped: string[] = [], used = new Set<string>();
  let total = 0;
  for (const file of Array.isArray(files) ? files : []) {
    const name = plainName(file?.name) ? distinct(file.name, used) : undefined;
    const ok = name !== undefined && typeof file.dataUrl === "string" && file.dataUrl.startsWith("data:") && file.dataUrl.includes(",");
    const bytes = ok ? decodedBytes(file.dataUrl) : 0;
    if (!ok) { if (name) skipped.push(name); continue; }
    if (bytes > MAX_ATTACHMENT_BYTES || accepted.length >= MAX_FILES || total + bytes > MAX_TOTAL_BYTES) { skipped.push(name); continue; }
    total += bytes; used.add(name);
    accepted.push({ name, mime: typeof file.mime === "string" && file.mime ? file.mime : "application/octet-stream", dataUrl: file.dataUrl });
  }
  return { accepted, skipped };
}

const SESSION_PREFIX = "panelUploads:";
const MAX_SESSION_BYTES = 4 * 1024 * 1024;
type SessionArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
};

export function attachmentRegistry(session?: () => SessionArea | undefined) {
  const byRequest = new Map<string, Attachment[]>();
  const key = (requestId: string) => `${SESSION_PREFIX}${requestId}`;
  return {
    register(requestId: string, files: unknown): { accepted: string[]; skipped: string[] } {
      const { accepted, skipped } = selectAttachments(files);
      const area = session?.();
      if (accepted.length) {
        byRequest.set(requestId, accepted);
        const total = accepted.reduce((sum, f) => sum + f.dataUrl.length, 0);
        if (area && total <= MAX_SESSION_BYTES) {
          void area.set({ [key(requestId)]: accepted }).catch(() => {});
        }
      } else {
        byRequest.delete(requestId);
        if (area) void area.remove(key(requestId)).catch(() => {});
      }
      return { accepted: accepted.map(f => f.name), skipped };
    },
    take(requestId: string, name: string): Attachment | undefined {
      const file = byRequest.get(requestId)?.find(f => f.name === name);
      return file && { ...file };
    },
    async takeOrRestore(requestId: string, name: string): Promise<Attachment | undefined> {
      const cached = byRequest.get(requestId)?.find(f => f.name === name);
      if (cached) return { ...cached };
      const area = session?.();
      if (!area) return undefined;
      try {
        const stored = (await area.get(key(requestId)))[key(requestId)];
        if (!Array.isArray(stored)) return undefined;
        const { accepted } = selectAttachments(stored);
        if (accepted.length) byRequest.set(requestId, accepted);
        const found = accepted.find(f => f.name === name);
        return found && { ...found };
      } catch {
        return undefined;
      }
    },
    forget(requestId: string) {
      byRequest.delete(requestId);
      const area = session?.();
      if (area) void area.remove(key(requestId)).catch(() => {});
    },
  };
}
export const uploads = attachmentRegistry(() => typeof chrome !== "undefined" ? chrome.storage?.session : undefined);

/** The attachment, only when the Bridge says this operation belongs to the panel request still saved here.
 * A Bridge restart or an unscoped operation names no request, so a leftover lease cannot leak its files. */
export function attachmentFor(registry: Pick<ReturnType<typeof attachmentRegistry>, "take">, lease: { requestId?: unknown } | undefined, panelRequestId: string | undefined, name: string) {
  const requestId = lease?.requestId;
  return typeof requestId === "string" && requestId === panelRequestId ? registry.take(requestId, name) : undefined;
}

export async function attachmentForAsync(registry: Pick<ReturnType<typeof attachmentRegistry>, "takeOrRestore">, lease: { requestId?: unknown } | undefined, panelRequestId: string | undefined, name: string) {
  const requestId = lease?.requestId;
  return typeof requestId === "string" && requestId === panelRequestId ? registry.takeOrRestore(requestId, name) : undefined;
}
