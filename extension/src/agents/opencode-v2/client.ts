import { OpenCodeApiError } from "../errors.ts";
import type { ProviderCatalog } from "../model-types";
import type {
  AgentClient,
  AgentConnection,
  AutomationInfo,
  AutomationInput,
  Data,
  FileReadResult,
  MessagePage,
  ModelSelection,
  NormalizedEvent,
  RuntimeCapabilities,
  SendCommandInput,
  SendPromptInput,
  SessionListResult,
  UiMessage,
  VcsInfo,
  ProjectInfo,
} from "../types";
import { normalizeProjects } from "../projects.ts";
import {
  normalizeForm,
  normalizeMcpList,
  normalizeMessages,
  normalizePermission,
  normalizeProviderCatalog,
  normalizeSession,
  normalizeV2Event,
} from "./normalize.ts";
import type {
  V2Event,
  V2FormInfo,
  V2McpServer,
  V2ModelInfo,
  V2PermissionRequest,
  V2ProviderInfo,
  V2SessionInfo,
  V2SessionMessage,
} from "./types";

type Query = Record<string, string | number | boolean | undefined>;
type RequestOptions = { query?: Query; body?: unknown; signal?: AbortSignal; timeoutMs?: number; includeLocation?: boolean };
type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function basic(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "Basic " + btoa(binary);
}

function aborted(signal?: AbortSignal) { return signal?.aborted === true; }

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

const outsideProject = (path: string) => path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split("/").includes("..");

function fileSuggestion(path: unknown): string {
  if (typeof path !== "string") return "";
  const normalized = path.replaceAll("\\", "/");
  return outsideProject(normalized) ? "" : normalized;
}

/** A plain path inside the panel's folder. The server takes absolute paths and `..` too (it does not keep writes inside
 * the location), so the panel never sends one. */
function relativePath(path: string): string {
  if (!path || outsideProject(path) || path.includes("\\") || path.split("/").includes(""))
    throw new Error("작업 폴더 안의 상대 경로만 쓸 수 있습니다.");
  return path;
}

const NO_AUTOMATION_FOLDER = "작업 폴더가 정해지지 않아 자동화 목록을 표시하지 않습니다. 실행 설정에서 작업 디렉터리를 정하면 그 폴더의 자동화를 보여 줍니다.";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Parse v2 SSE (`data: {id, created?, type, durable?, location?, data}`). */
export async function* parseV2Sse(stream: ReadableStream<Uint8Array>, signal?: AbortSignal, readTimeoutMs?: number): AsyncGenerator<V2Event> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "", dataLines: string[] = [], sseId: string | undefined, sseEvent: string | undefined, eventBytes = 0;
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const armIdle = () => {
    if (!readTimeoutMs || readTimeoutMs <= 0) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, readTimeoutMs);
  };
  const cancel = () => { clearTimeout(idleTimer); void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  armIdle();
  try {
    while (!aborted(signal)) {
      const { done, value } = await reader.read();
      if (timedOut) throw new Error("OpenCode 이벤트 스트림 응답이 지연되어 다시 연결합니다.");
      armIdle();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length + eventBytes > 16 * 1024 * 1024) throw new Error("OpenCode 이벤트가 크기 제한을 초과했습니다.");
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line) {
          if (sseEvent === "effect/http-api/stream/failure") {
            throw new Error("OpenCode 이벤트 스트림 오류가 발생해 다시 연결합니다.");
          }
          if (dataLines.length) {
            const payload = dataLines.join("\n").trim();
            if (payload) {
              let parsed: unknown;
              try { parsed = JSON.parse(payload); } catch { parsed = undefined; }
              if (parsed && typeof parsed === "object" && typeof (parsed as V2Event).type === "string") {
                const ev = parsed as V2Event;
                const data = ev.data && typeof ev.data === "object" && !Array.isArray(ev.data) ? ev.data : {};
                yield { ...ev, data, ...(ev.id === undefined && sseId ? { id: sseId } : {}) };
              }
            }
          }
          dataLines = []; sseId = undefined; sseEvent = undefined; eventBytes = 0;
        } else if (line.startsWith("data:")) {
          const next = line.slice(5).replace(/^ /, "");
          dataLines.push(next);
          eventBytes += next.length;
        } else if (line.startsWith("id:")) {
          sseId = line.slice(3).replace(/^ /, "");
        } else if (line.startsWith("event:")) {
          sseEvent = line.slice(6).replace(/^ /, "");
        }
      }
      if (done) break;
    }
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function toV2FileAttachments(files: Data[] | undefined): Data[] | undefined {
  if (!files?.length) return undefined;
  const out: Data[] = [];
  for (const item of files) {
    if (item?.type !== "file" || typeof item.url !== "string") continue;
    const isData = item.url.startsWith("data:");
    out.push({
      uri: item.url,
      ...(typeof item.filename === "string" && item.filename ? { name: item.filename } : {}),
      source: isData ? { type: "inline" } : { type: "uri", uri: item.url },
    });
  }
  return out.length ? out : undefined;
}

function toV2AgentAttachments(agents: Data[] | undefined): Data[] | undefined {
  if (!agents?.length) return undefined;
  const out = agents
    .filter(item => typeof item?.name === "string" && item.name)
    .map(item => ({ name: item.name }));
  return out.length ? out : undefined;
}

function toV2SkillAttachments(skills: Data[] | undefined): Data[] | undefined {
  if (!skills?.length) return undefined;
  const out = skills
    .filter(item => typeof (item?.id ?? item?.skillId) === "string")
    .map(item => ({ id: item.id ?? item.skillId }));
  return out.length ? out : undefined;
}

/** OpenCode v2.4.5 adapter implementing the shared AgentClient contract. */
export class OpenCodeV2Adapter implements AgentClient {
  readonly apiVersion = "v2" as const;
  readonly baseUrl: string;
  readonly directory: string;
  private _capabilities: RuntimeCapabilities;
  private capabilitiesProbed: boolean;
  private capabilitiesPromise: Promise<RuntimeCapabilities> | null = null;
  private panelProbe: Promise<RuntimeCapabilities> | null = null;
  private readonly authorization?: string;
  private readonly sessionModels = new Map<string, string>();
  private readonly sessionAgents = new Map<string, string>();

  constructor(
    connection: AgentConnection,
    private readonly fetcher: Fetch = (input, init) => globalThis.fetch(input, init),
    private readonly options: { retryDelayMs?: number; connectTimeoutMs?: number; readTimeoutMs?: number } = {},
  ) {
    const url = new URL(connection.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      throw new Error("OpenCode 서버 주소는 인증정보가 없는 HTTP(S) origin이어야 합니다.");
    }
    this.baseUrl = url.origin;
    this.directory = connection.directory;
    this._capabilities = { ...(connection.capabilities ?? {}) };
    this.capabilitiesProbed = connection.capabilities !== undefined && Object.keys(connection.capabilities).length > 0;
    if (connection.password) this.authorization = basic(connection.username || "opencode", connection.password);
  }

  get capabilities(): RuntimeCapabilities { return this._capabilities; }

  private buildUrl(path: string, query: Query = {}, includeLocation = false): string {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("?") || path.includes("#")) {
      throw new Error("상대 OpenCode v2 API 경로만 사용할 수 있습니다.");
    }
    const url = new URL(path, this.baseUrl);
    if (url.origin !== this.baseUrl || (url.pathname !== "/openapi.json" && !url.pathname.startsWith("/api/"))) {
      throw new Error("지원하지 않는 OpenCode v2 API 경로입니다.");
    }
    if (includeLocation && this.directory) {
      url.searchParams.set("location[directory]", this.directory);
    }
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return url.href;
  }

  private headers(stream = false, accept = "application/json"): Headers {
    const headers = new Headers({ Accept: stream ? "text/event-stream" : accept });
    if (this.authorization) headers.set("Authorization", this.authorization);
    return headers;
  }

  async request<T = unknown>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = this.buildUrl(path, options.query, options.includeLocation === true);
    const headers = this.headers();
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const response = await this.fetcher(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    const text = await response.text();
    let value: unknown;
    try { value = text ? JSON.parse(text) : undefined; }
    catch {
      if (response.ok) throw new Error("OpenCode 응답이 JSON이 아닙니다.");
      value = text;
    }
    if (!response.ok) throw new OpenCodeApiError(response.status, value);
    return value as T;
  }

  /** Capabilities the Bridge may omit in older fixtures; see detectPanelCapabilities. */
  private static panelCapabilities(has: (path: string) => boolean): RuntimeCapabilities {
    return {
      automation: has("/api/experimental/automation"),
      fsWrite: has("/api/experimental/fs/write"),
    };
  }

  /**
   * Adds panel-specific keys (`automation`, `fsWrite`) from the server's spec once when the Bridge did not report them.
   * When the Bridge already reported `automation` and `fsWrite`, resolves immediately without another `/openapi.json` request.
   */
  async detectPanelCapabilities(): Promise<RuntimeCapabilities> {
    if (this._capabilities.automation !== undefined && this._capabilities.fsWrite !== undefined) {
      return this._capabilities;
    }
    if (!this.capabilitiesProbed) return this.detectCapabilities();
    this.panelProbe ??= (async () => {
      try {
        const doc = await this.request<{ paths?: Record<string, unknown> }>("GET", "/openapi.json", { timeoutMs: 10_000 });
        const paths = doc?.paths ?? {};
        this._capabilities = { ...this._capabilities, ...OpenCodeV2Adapter.panelCapabilities(p => Object.hasOwn(paths, p)) };
      } catch { /* unknown for now: the next call reads again */ }
      finally { this.panelProbe = null; }
      return this._capabilities;
    })();
    return this.panelProbe;
  }

  async detectCapabilities(): Promise<RuntimeCapabilities> {
    if (this.capabilitiesProbed) return this._capabilities;
    if (this.capabilitiesPromise) return this.capabilitiesPromise;
    this.capabilitiesPromise = (async () => {
      try {
        const doc = await this.request<{ paths?: Record<string, unknown> }>("GET", "/openapi.json", { timeoutMs: 10_000 });
        const paths = doc?.paths ?? {};
        const has = (p: string) => Object.hasOwn(paths, p);
        this._capabilities = {
          ...this._capabilities,
          ...OpenCodeV2Adapter.panelCapabilities(has),
          durableLog: has("/api/experimental/session/{sessionID}/log"),
          instructions: has("/api/experimental/session/{sessionID}/instructions/entries/{key}"),
          jobs: has("/api/experimental/job"),
          forms: has("/api/form") && has("/api/session/{sessionID}/form/{formID}/reply"),
          inbox: has("/api/session/{sessionID}/inbox"),
          skills: has("/api/experimental/session/{sessionID}/skill"),
          usageLimits: has("/api/experimental/usage/limits"),
          artifacts: has("/api/experimental/artifacts"),
          savedPermissions: has("/api/permission/saved"),
          vcs: has("/api/vcs") && has("/api/vcs/status"),
          revertStage: has("/api/session/{sessionID}/revert/stage"),
        };
        this.capabilitiesProbed = true;
      } catch { /* keep existing or empty capabilities; allow retry on next probe */ }
      finally { this.capabilitiesPromise = null; }
      return this._capabilities;
    })();
    return this.capabilitiesPromise;
  }

  syncSessionSelection(sessionId: string, selection: { model?: ModelSelection; agent?: string }): void {
    if (selection.model) {
      this.sessionModels.set(sessionId, `${selection.model.providerID}/${selection.model.modelID}#${selection.model.variant ?? ""}`);
    } else if ("model" in selection) {
      this.sessionModels.delete(sessionId);
    }
    if (typeof selection.agent === "string" && selection.agent) {
      this.sessionAgents.set(sessionId, selection.agent);
    } else if ("agent" in selection) {
      this.sessionAgents.delete(sessionId);
    }
  }

  async getProviderCatalog(opts?: { timeoutMs?: number }): Promise<ProviderCatalog> {
    const [providersRes, modelsRes, defaultRes] = await Promise.all([
      this.request<{ data: V2ProviderInfo[] }>("GET", "/api/provider", { includeLocation: true, timeoutMs: opts?.timeoutMs }),
      this.request<{ data: V2ModelInfo[] }>("GET", "/api/model", { includeLocation: true, timeoutMs: opts?.timeoutMs }),
      this.request<{ data: V2ModelInfo | null }>("GET", "/api/model/default", { includeLocation: true, timeoutMs: opts?.timeoutMs }).catch(() => ({ data: null })),
    ]);
    return normalizeProviderCatalog(providersRes?.data ?? [], modelsRes?.data ?? [], defaultRes?.data ?? null);
  }

  async getAgents(): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", "/api/agent", { includeLocation: true });
    return (res?.data ?? []).map(agent => ({
      ...agent,
      id: agent.id ?? agent.name,
      name: agent.id ?? agent.name,
      displayName: agent.name ?? agent.id,
    }));
  }

  async getCommands(): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", "/api/command", { includeLocation: true });
    return res?.data ?? [];
  }

  async getSkills(): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", "/api/skill", { includeLocation: true });
    return (res?.data ?? []).map(skill => ({
      ...skill,
      location: skill.location ?? skill.path ?? "",
    }));
  }

  async getMcpStatus(): Promise<Data> {
    const res = await this.request<{ data: V2McpServer[] }>("GET", "/api/mcp", { includeLocation: true });
    return normalizeMcpList(res?.data ?? []);
  }

  async connectMcp(name: string): Promise<void> {
    await this.request("POST", `/api/experimental/mcp/${encodeURIComponent(name)}/connect`, { includeLocation: true });
  }

  async listSessions(opts?: { search?: string; limit?: number; cursor?: string | null }): Promise<SessionListResult> {
    const limit = opts?.limit ?? 50;
    const res = await this.request<{ data: V2SessionInfo[]; cursor?: { next?: string | null } }>("GET", "/api/session", {
      query: {
        limit,
        // Child sessions would otherwise use up the page: a page of 50 could hold only a few conversations.
        parentID: "null",
        ...(this.directory ? { directory: this.directory } : {}),
        ...(opts?.search ? { search: opts.search } : {}),
        ...(opts?.cursor ? { cursor: opts.cursor } : {}),
      },
    });
    const all = (res?.data ?? []).map(normalizeSession);
    // Kept for a server that does not apply the filter.
    const roots = all.filter(session => !session.parentID);
    const nextCursor = typeof res?.cursor?.next === "string" && res.cursor.next ? res.cursor.next : null;
    return { sessions: roots, nextCursor, hasMore: Boolean(nextCursor) };
  }

  async getSession(id: string): Promise<Data> {
    const res = await this.request<{ data: V2SessionInfo }>("GET", `/api/session/${encodeURIComponent(id)}`);
    return normalizeSession(res.data);
  }

  async listChildren(id: string): Promise<Data[]> {
    const items: Data[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await this.request<{ data: V2SessionInfo[]; cursor?: { next?: string | null } }>("GET", "/api/session", {
        query: { parentID: id, limit: 100, ...(cursor ? { cursor } : {}) },
      });
      for (const raw of res?.data ?? []) {
        const normalized = normalizeSession(raw);
        if (typeof normalized.id === "string" && seen.has(normalized.id)) continue;
        if (typeof normalized.id === "string") seen.add(normalized.id);
        items.push(normalized);
      }
      const next = typeof res?.cursor?.next === "string" && res.cursor.next ? res.cursor.next : undefined;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async createSession(input?: { title?: string; agent?: string; model?: ModelSelection }): Promise<Data> {
    const res = await this.request<{ data: V2SessionInfo }>("POST", "/api/session", {
      body: {
        ...(input?.title ? { title: input.title } : {}),
        ...(input?.agent ? { agent: input.agent } : {}),
        ...(input?.model ? { model: { id: input.model.modelID, providerID: input.model.providerID, ...(input.model.variant ? { variant: input.model.variant } : {}) } } : {}),
        ...(this.directory ? { location: { directory: this.directory } } : {}),
      },
    });
    const session = normalizeSession(res.data);
    if (input?.model) this.sessionModels.set(session.id, `${input.model.providerID}/${input.model.modelID}#${input.model.variant ?? ""}`);
    if (input?.agent) this.sessionAgents.set(session.id, input.agent);
    return session;
  }

  async renameSession(id: string, title: string): Promise<void> {
    await this.request("PATCH", `/api/session/${encodeURIComponent(id)}`, { body: { title } });
  }

  async deleteSession(id: string): Promise<void> {
    await this.request("DELETE", `/api/session/${encodeURIComponent(id)}`);
    this.sessionModels.delete(id);
    this.sessionAgents.delete(id);
  }

  async forkSession(id: string, messageID?: string): Promise<Data> {
    const res = await this.request<{ data: V2SessionInfo }>("POST", `/api/session/${encodeURIComponent(id)}/fork`, {
      body: messageID ? { before: messageID } : {},
    });
    return normalizeSession(res.data);
  }

  async getSessionStatuses(opts?: { timeoutMs?: number }): Promise<Record<string, Data>> {
    const res = await this.request<{ data: Record<string, { type: string }> }>("GET", "/api/session/active", {
      timeoutMs: opts?.timeoutMs,
    });
    const out: Record<string, Data> = {};
    for (const [id, st] of Object.entries(res?.data ?? {})) {
      out[id] = { type: st?.type === "running" ? "busy" : st?.type ?? "busy" };
    }
    return out;
  }

  async switchModel(sessionId: string, model: ModelSelection): Promise<void> {
    const key = `${model.providerID}/${model.modelID}#${model.variant ?? ""}`;
    if (this.sessionModels.get(sessionId) === key) return;
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/model`, {
      body: {
        model: {
          id: model.modelID,
          providerID: model.providerID,
          ...(model.variant ? { variant: model.variant } : {}),
        },
      },
    });
    this.sessionModels.set(sessionId, key);
  }

  async switchAgent(sessionId: string, agent: string): Promise<void> {
    if (!agent || this.sessionAgents.get(sessionId) === agent) return;
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/agent`, {
      body: { agent },
    });
    this.sessionAgents.set(sessionId, agent);
  }

  async listMessages(sessionId: string, opts?: { limit?: number; timeoutMs?: number }): Promise<UiMessage[]> {
    // Request newest-first (`order=desc`) and reverse to ascending chronological order so long
    // sessions (>200 raw entries including synthetic/idle/switch markers) never lose recent turns.
    const limit = Math.min(200, Math.floor(opts?.limit ?? 200));
    if (!(limit > 0)) return [];
    const requestLimit = Math.min(200, Math.max(limit * 3, 20));
    const path = `/api/session/${encodeURIComponent(sessionId)}/message`;
    const res = await this.request<{ data: V2SessionMessage[]; cursor?: { next?: string | null } }>("GET", path, {
      query: { order: "desc", limit: requestLimit },
      timeoutMs: opts?.timeoutMs,
    });
    const items = [...(res?.data ?? [])].reverse();
    let normalized = normalizeMessages(sessionId, items);
    // A poll asking for one visible message can hit a full page of idle or internal
    // markers. Keep them for turn settlement, then fill from at most one older page.
    const cursor = res?.cursor?.next;
    if (cursor && requestLimit < 200 && items.length === requestLimit && normalized.length < limit) {
      const older = await this.request<{ data: V2SessionMessage[] }>("GET", path, {
        query: { cursor, limit: 200 - requestLimit }, timeoutMs: opts?.timeoutMs,
      });
      normalized = normalizeMessages(sessionId, [...(older?.data ?? [])].reverse().concat(items));
    }
    return normalized.slice(-limit);
  }

  /**
   * Real 2.4.5/2.5.1 paging: the newest page is `order=desc&limit=N`; an older page follows `cursor.next`
   * with `cursor` and `limit` only (a cursor with `order` is refused). A page shorter than the limit is the
   * oldest. The last full page still carries `next`; the page after it is empty with both cursors null.
   */
  async listMessagesPage(sessionId: string, opts?: { cursor?: string; limit?: number; timeoutMs?: number }): Promise<MessagePage> {
    const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 200)));
    const res = await this.request<{ data: V2SessionMessage[]; cursor?: { previous?: string | null; next?: string | null } }>("GET", `/api/session/${encodeURIComponent(sessionId)}/message`, {
      query: opts?.cursor ? { cursor: opts.cursor, limit } : { order: "desc", limit },
      timeoutMs: opts?.timeoutMs,
    });
    const raw = Array.isArray(res?.data) ? res.data : [];
    const next = typeof res?.cursor?.next === "string" && res.cursor.next ? res.cursor.next : null;
    // Judged on the raw count: a page of idle or selection markers normalizes to nothing but is not the end.
    return { messages: normalizeMessages(sessionId, [...raw].reverse()), older: raw.length < limit ? null : next };
  }

  private async deliverInstructions(sessionId: string, entries: Array<{ key: string; value: string }>): Promise<void> {
    if (!entries.length) return;
    if (!this.capabilitiesProbed && this._capabilities.instructions === undefined) {
      await this.detectCapabilities().catch(() => {});
    }
    for (const entry of entries) {
      if (!entry.value.trim()) continue;
      if (this._capabilities.instructions) {
        try {
          await this.putInstruction(sessionId, entry.key, entry.value);
          continue;
        } catch (error) {
          // Fall back to stable /synthetic ONLY when the experimental instructions endpoint is unsupported.
          if (error instanceof OpenCodeApiError && [404, 405, 501].includes(error.status)) {
            this._capabilities = { ...this._capabilities, instructions: false };
          } else {
            throw error;
          }
        }
      }
      await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/synthetic`, {
        body: {
          text: entry.value,
          description: entry.key,
          metadata: { internal: true, key: entry.key },
          resume: false,
        },
      });
    }
  }

  async sendPrompt(sessionId: string, input: SendPromptInput): Promise<void> {
    if (input.model) await this.switchModel(sessionId, input.model);
    if (input.agent) await this.switchAgent(sessionId, input.agent);
    const entries = [...(input.instructions ?? [])];
    if (input.system && !entries.some(e => e.key === "agent-browser-request")) {
      entries.unshift({ key: "agent-browser-request", value: input.system });
    }
    await this.deliverInstructions(sessionId, entries);
    const files = toV2FileAttachments(input.files);
    const agents = toV2AgentAttachments(input.agents);
    const skills = toV2SkillAttachments(input.skills);
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      body: {
        id: input.messageID,
        text: input.text,
        ...(files ? { files } : {}),
        ...(agents ? { agents } : {}),
        ...(skills ? { skills } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
      },
    });
  }

  async sendCommand(sessionId: string, input: SendCommandInput): Promise<void> {
    if (input.model) await this.switchModel(sessionId, input.model);
    if (input.agent) await this.switchAgent(sessionId, input.agent);
    const entries = [...(input.instructions ?? [])];
    if (input.system && !entries.some(e => e.key === "agent-browser-request")) {
      entries.unshift({ key: "agent-browser-request", value: input.system });
    }
    await this.deliverInstructions(sessionId, entries);
    const files = toV2FileAttachments(input.files);
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/command`, {
      body: {
        name: input.name,
        text: input.arguments,
        ...(files ? { files } : {}),
        ...(input.delivery ? { delivery: input.delivery } : {}),
      },
      timeoutMs: 300_000,
    });
  }

  async sendShell(sessionId: string, input: { command: string }): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/shell`, {
      body: { command: input.command },
      timeoutMs: 300_000,
    });
  }

  async abortSession(sessionId: string): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/interrupt`, {
      query: { resume: false },
    });
  }

  async backgroundSession(sessionId: string): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/background`);
  }

  async compactSession(sessionId: string): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/compact`, {
      body: {},
      timeoutMs: 300_000,
    });
  }

  async revertSession(sessionId: string, messageID: string): Promise<Data> {
    const res = await this.request<{ data: Data }>("POST", `/api/session/${encodeURIComponent(sessionId)}/revert/stage`, {
      body: { messageID, files: true },
    });
    return res?.data ?? {};
  }

  async commitRevert(sessionId: string): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/revert/commit`);
  }

  async unrevertSession(sessionId: string): Promise<void> {
    await this.request("DELETE", `/api/session/${encodeURIComponent(sessionId)}/revert`);
  }

  async getTodos(): Promise<Data[]> { return []; }

  async getDiff(sessionId: string): Promise<Data[]> {
    const res = await this.request<{ data?: Data[] } | Data[]>("GET", `/api/session/${encodeURIComponent(sessionId)}/diff`);
    return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
  }

  async findFiles(query: string, limit = 12): Promise<string[]> {
    const normalized = query.replaceAll("\\", "/");
    // An empty search falls back to listing the current directory. Keep both
    // requests inside the project even if the server accepts arbitrary paths.
    if (outsideProject(normalized) || !Number.isFinite(limit) || limit < 1) return [];
    limit = Math.floor(limit);
    const res = await this.request<{ data: Array<string | { path?: string; name?: string; type?: string }> }>("GET", "/api/fs/find", {
      includeLocation: true,
      query: { query, limit },
    });
    const matches = (Array.isArray(res?.data) ? res.data : [])
      .map(item => fileSuggestion(typeof item === "string" ? item : item?.path ?? item?.name))
      .filter(Boolean);
    if (matches.length) return matches.slice(0, limit);
    const slash = normalized.lastIndexOf("/");
    const dir = slash < 0 ? "" : normalized.slice(0, slash + 1);
    const term = normalized.slice(slash + 1).toLocaleLowerCase();
    const listed = await this.request<{ data: Array<{ name: string; path: string; type: string; ignored?: boolean }> }>("GET", "/api/fs/list", {
      includeLocation: true,
      query: dir ? { path: dir } : undefined,
    });
    return (Array.isArray(listed?.data) ? listed.data : [])
      .flatMap(entry => {
        if (entry?.ignored || typeof entry?.name !== "string" || !entry.name.toLocaleLowerCase().includes(term)) return [];
        const path = fileSuggestion(entry.path).replace(/\/$/, "");
        return path ? [path + (entry.type === "directory" ? "/" : "")] : [];
      })
      .sort((a, b) => a.localeCompare(b, "ko"))
      .slice(0, limit);
  }

  async readFileContent(path: string): Promise<FileReadResult> {
    const safePath = relativePath(path);
    const encodedPath = safePath.split("/").map(encodeURIComponent).join("/");
    const url = this.buildUrl(`/api/fs/read/${encodedPath}`, {}, true);
    if (!new URL(url).pathname.startsWith("/api/fs/read/")) {
      throw new Error("작업 폴더 안의 상대 경로만 쓸 수 있습니다.");
    }
    const timeout = AbortSignal.timeout(60_000);
    const response = await this.fetcher(url, {
      method: "GET",
      headers: this.headers(false, "*/*"),
      signal: timeout,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new OpenCodeApiError(response.status, text);
    }
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    const mimeType = contentType.split(";")[0]?.trim() || "application/octet-stream";
    if (mimeType.startsWith("text/") || mimeType === "application/json" || mimeType.endsWith("+json") || mimeType.endsWith("+xml")) {
      return { content: await response.text(), mimeType };
    }
    const buffer = new Uint8Array(await response.arrayBuffer());
    return { content: bytesToBase64(buffer), encoding: "base64", mimeType };
  }

  async projectFileExists(path: string): Promise<boolean> {
    const url = this.buildUrl(`/api/fs/read/${relativePath(path).split("/").map(encodeURIComponent).join("/")}`, {}, true);
    const response = await this.fetcher(url, { method: "GET", headers: this.headers(false, "*/*"), signal: AbortSignal.timeout(30_000), redirect: "error", cache: "no-store", credentials: "omit" });
    // Only whether it is there matters: the content is not read.
    if (response.ok) { await response.body?.cancel().catch(() => {}); return true; }
    const text = await response.text().catch(() => "");
    let details: unknown = text;
    try { details = JSON.parse(text); } catch { /* not JSON */ }
    // 404 is also LocationNotFoundError (measured spec): only a missing file means the path is free.
    if (response.status === 404 && (details as { _tag?: unknown } | null)?._tag === "FileNotFoundError") return false;
    throw new OpenCodeApiError(response.status, details);
  }

  async writeProjectFile(path: string, content: string): Promise<{ path?: string }> {
    const url = this.buildUrl("/api/experimental/fs/write", { path: relativePath(path) }, true);
    const headers = this.headers();
    headers.set("Content-Type", "application/octet-stream");
    const response = await this.fetcher(url, { method: "POST", headers, body: new TextEncoder().encode(content), signal: AbortSignal.timeout(60_000), redirect: "error", cache: "no-store", credentials: "omit" });
    const text = await response.text();
    let value: unknown = text;
    try { value = text ? JSON.parse(text) : undefined; } catch { /* kept as text */ }
    if (!response.ok) throw new OpenCodeApiError(response.status, value);
    const written = (value as { data?: { path?: unknown } } | undefined)?.data?.path;
    return typeof written === "string" ? { path: written } : {};
  }

  async listPendingQuestions(): Promise<Data[]> {
    const res = await this.request<{ data: V2FormInfo[] }>("GET", "/api/form", { includeLocation: true });
    return (res?.data ?? []).map(normalizeForm);
  }

  async replyQuestion(request: Data, answers?: string[][]): Promise<void> {
    if (!answers) {
      await this.replyForm(request.sessionID, request.id, null);
      return;
    }
    // Map legacy positional answers onto form field keys if invoked via generic handler.
    const answer: Record<string, unknown> = {};
    const fields = Array.isArray(request.fields) ? request.fields : [];
    fields.forEach((field: Data, idx: number) => {
      const vals = answers[idx] ?? [];
      if (field.type === "multiselect") answer[field.key] = vals;
      else if (field.type === "boolean") answer[field.key] = vals[0] === "true" || vals[0] === "예";
      else if (field.type === "number" || field.type === "integer") answer[field.key] = Number(vals[0] ?? 0);
      else answer[field.key] = vals[0] ?? "";
    });
    await this.replyForm(request.sessionID, request.id, answer);
  }

  async replyForm(sessionId: string, formId: string, answer: Record<string, unknown> | null, cancelMessage?: string): Promise<void> {
    if (answer === null) {
      await this.request("DELETE", `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}`, {
        query: cancelMessage ? { message: cancelMessage } : undefined,
      });
    } else {
      await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`, {
        body: { answer },
      });
    }
  }

  async listPendingPermissions(): Promise<Data[]> {
    const res = await this.request<{ data: V2PermissionRequest[] }>("GET", "/api/permission/request", { includeLocation: true });
    return (res?.data ?? []).map(normalizePermission);
  }

  async replyPermission(request: Data, reply: "once" | "always" | "reject", message?: string): Promise<void> {
    await this.request("POST", `/api/session/${encodeURIComponent(request.sessionID)}/permission/${encodeURIComponent(request.id)}/reply`, {
      body: { decision: reply, ...(message ? { message } : {}) },
    });
  }

  // Optional v2 rich APIs
  async listInbox(sessionId: string): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", `/api/session/${encodeURIComponent(sessionId)}/inbox`);
    return res?.data ?? [];
  }
  async updateInbox(sessionId: string, inboxId: string, delivery: "steer" | "queue"): Promise<void> {
    await this.request("PATCH", `/api/session/${encodeURIComponent(sessionId)}/inbox/${encodeURIComponent(inboxId)}`, {
      body: { delivery },
    });
  }
  async cancelInbox(sessionId: string, inboxId: string): Promise<void> {
    await this.request("DELETE", `/api/session/${encodeURIComponent(sessionId)}/inbox/${encodeURIComponent(inboxId)}`);
  }
  async listJobs(sessionId?: string): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", "/api/experimental/job", {
      query: sessionId ? { sessionID: sessionId, descendants: true } : undefined,
    });
    return res?.data ?? [];
  }
  async cancelJob(jobId: string): Promise<void> {
    await this.request("POST", `/api/experimental/job/${encodeURIComponent(jobId)}/cancel`);
  }
  async listSavedPermissions(projectId?: string): Promise<Data[]> {
    const res = await this.request<{ data: Data[] }>("GET", "/api/permission/saved", {
      query: projectId ? { projectID: projectId } : undefined,
    });
    return res?.data ?? [];
  }
  async deleteSavedPermission(id: string): Promise<void> {
    await this.request("DELETE", `/api/permission/saved/${encodeURIComponent(id)}`);
  }
  /**
   * `GET /api/vcs` → `{provider, branch:{current, default}}`. Measured: the first call after a location boots is empty
   * and the branch is there about 3 s later. Only `current` names the checked-out branch; `default` is never shown in its place.
   */
  async getVcsInfo(): Promise<VcsInfo | null> {
    try {
      const [vcs, status] = await Promise.all([
        this.request<{
          data?: { branch?: string | { current?: string; default?: string } };
          branch?: string | { current?: string; default?: string };
        }>("GET", "/api/vcs", { includeLocation: true }),
        this.request<{ data?: Data[] }>("GET", "/api/vcs/status", { includeLocation: true }).catch(() => ({ data: [] })),
      ]);
      const rawBranch = vcs?.data?.branch ?? vcs?.branch;
      const branch = typeof rawBranch === "string"
        ? rawBranch || undefined
        : typeof rawBranch?.current === "string" && rawBranch.current ? rawBranch.current : undefined;
      const defaultBranch = typeof rawBranch === "object" && typeof rawBranch?.default === "string" && rawBranch.default ? rawBranch.default : undefined;
      const statusList = Array.isArray(status?.data) ? status.data : [];
      if (!branch) return null;
      return { branch, ...(defaultBranch ? { defaultBranch } : {}), status: statusList };
    } catch { return null; }
  }
  async getUsageLimits(): Promise<Data | null> {
    try {
      const res = await this.request<{ data: Data | null }>("GET", "/api/experimental/usage/limits", { includeLocation: true });
      return res?.data ?? null;
    } catch { return null; }
  }
  async putInstruction(sessionId: string, key: string, value: string): Promise<void> {
    await this.request("PUT", `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/${encodeURIComponent(key)}`, {
      body: { value },
    });
  }
  async deleteInstruction(sessionId: string, key: string): Promise<void> {
    await this.request("DELETE", `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/${encodeURIComponent(key)}`);
  }
  async activateSkill(sessionId: string, skillId: string, resume = false): Promise<void> {
    await this.request("POST", `/api/experimental/session/${encodeURIComponent(sessionId)}/skill`, {
      body: { id: skillId, resume },
    });
  }
  async listArtifacts(sessionId?: string): Promise<Data[]> {
    try {
      const res = await this.request<{ data: Data[] }>("GET", "/api/experimental/artifacts", {
        includeLocation: true,
        query: sessionId ? { sessionID: sessionId } : undefined,
      });
      return res?.data ?? [];
    } catch (error) {
      // The path is in the spec even when experimental.artifacts is unset; the server then answers 403 (ForbiddenError)
      // to every read. That is learned only here, so switch the capability off for this connection and show nothing.
      if (error instanceof OpenCodeApiError && error.status === 403) {
        this._capabilities = { ...this._capabilities, artifacts: false };
        return [];
      }
      throw error;
    }
  }

  /** `GET /api/project` (no location) → `[{id, canonical, vcs, time, sandboxes}]`, a bare array in the spec. */
  async listProjects(): Promise<ProjectInfo[]> {
    return normalizeProjects(await this.request("GET", "/api/project"), "canonical");
  }

  // Automations (2.4.5/2.5.1, measured): the endpoints take no location; the list is narrowed to the project of the
  // panel's folder. A prompt automation without `to` continues `sessionID`. No automation event exists.
  async listAutomations(): Promise<AutomationInfo[]> {
    // Without `directory` the server lists every project's automations, not this folder's.
    if (!this.directory) throw new Error(NO_AUTOMATION_FOLDER);
    const res = await this.request<{ data?: unknown }>("GET", "/api/experimental/automation", { query: { directory: this.directory } });
    return Array.isArray(res?.data) ? res.data.filter((item): item is AutomationInfo => typeof item?.id === "string" && typeof item?.name === "string") : [];
  }

  async createAutomation(input: AutomationInput): Promise<AutomationInfo> {
    const res = await this.request<{ data: AutomationInfo }>("POST", "/api/experimental/automation", {
      body: { name: input.name, sessionID: input.sessionID, trigger: input.trigger, action: { type: "prompt", prompt: input.prompt } },
    });
    return res.data;
  }

  async controlAutomation(id: string, action: "pause" | "resume" | "run"): Promise<AutomationInfo> {
    const res = await this.request<{ data: AutomationInfo }>("POST", `/api/experimental/automation/${encodeURIComponent(id)}/${action}`);
    return res.data;
  }

  async deleteAutomation(id: string): Promise<void> {
    await this.request("DELETE", `/api/experimental/automation/${encodeURIComponent(id)}`);
  }

  async events(onEvent: (event: NormalizedEvent) => void, onConnection: (connected: boolean) => void, signal: AbortSignal): Promise<void> {
    const seen = new Set<string>();
    let retry = 0;
    const connectTimeoutMs = this.options.connectTimeoutMs ?? 15_000;
    while (!signal.aborted) {
      const connectController = new AbortController();
      const onOuterAbort = () => connectController.abort(signal.reason);
      signal.addEventListener("abort", onOuterAbort, { once: true });
      const connectTimer = setTimeout(() => connectController.abort(new Error("OpenCode 이벤트 스트림 연결 시간이 초과되었습니다.")), connectTimeoutMs);
      try {
        const response = await this.fetcher(this.buildUrl("/api/event"), {
          headers: this.headers(true),
          signal: connectController.signal,
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
        });
        if (!response.ok) {
          const text = await response.text();
          clearTimeout(connectTimer);
          let body: unknown = text;
          try { body = text ? JSON.parse(text) : text; } catch { /* plain text */ }
          throw new OpenCodeApiError(response.status, body);
        }
        clearTimeout(connectTimer);
        if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
          await response.body?.cancel().catch(() => {});
          throw new Error("OpenCode 이벤트 스트림을 열 수 없습니다.");
        }
        onConnection(true);
        retry = 0;
        for await (const raw of parseV2Sse(response.body, signal, this.options.readTimeoutMs ?? 65_000)) {
          if (signal.aborted) break;
          if (raw.type === "server.connected") seen.clear();
          if (raw.id && seen.has(raw.id)) continue;
          if (raw.id) {
            seen.add(raw.id);
            if (seen.size > 2048) seen.delete(seen.values().next().value!);
          }
          try { onEvent(normalizeV2Event(raw)); } catch { /* isolate consumer errors from healthy SSE transport */ }
        }
      } catch (error) {
        clearTimeout(connectTimer);
        if (signal.aborted) break;
        if (error instanceof OpenCodeApiError && [401, 403, 404].includes(error.status)) {
          onConnection(false);
          throw error;
        }
      } finally {
        clearTimeout(connectTimer);
        signal.removeEventListener("abort", onOuterAbort);
      }
      if (!signal.aborted) {
        onConnection(false);
        await delay(this.options.retryDelayMs ?? Math.min(5000, 500 * 2 ** retry++), signal);
      }
    }
  }

  async followSessionLog(
    sessionId: string,
    afterSeq: number,
    onEvent: (event: NormalizedEvent) => void,
    onSynced: (seq: number) => void,
    signal: AbortSignal,
    onDisconnected?: () => void,
  ): Promise<void> {
    let currentAfter = afterSeq;
    let retry = 0;
    const connectTimeoutMs = this.options.connectTimeoutMs ?? 15_000;
    const readTimeoutMs = this.options.readTimeoutMs ?? 65_000;
    while (!signal.aborted) {
      const connectController = new AbortController();
      const onOuterAbort = () => connectController.abort(signal.reason);
      signal.addEventListener("abort", onOuterAbort, { once: true });
      const connectTimer = setTimeout(() => connectController.abort(new Error("OpenCode 세션 로그 연결 시간이 초과되었습니다.")), connectTimeoutMs);
      try {
        const url = this.buildUrl(`/api/experimental/session/${encodeURIComponent(sessionId)}/log`, {
          after: currentAfter,
          follow: true,
        });
        const response = await this.fetcher(url, {
          headers: this.headers(true),
          signal: connectController.signal,
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          clearTimeout(connectTimer);
          throw new OpenCodeApiError(response.status, text);
        }
        clearTimeout(connectTimer);
        if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
          await response.body?.cancel().catch(() => {});
          throw new Error("OpenCode 세션 로그 스트림을 열 수 없습니다.");
        }
        retry = 0;
        for await (const raw of parseV2Sse(response.body, signal, readTimeoutMs)) {
          if (signal.aborted) break;
          if (raw.type === "log.synced") {
            const seq = typeof (raw as Data).seq === "number" ? (raw as Data).seq : typeof raw.data?.seq === "number" ? raw.data.seq : currentAfter;
            try { onSynced(seq); } catch { /* isolate consumer errors */ }
            if (seq > currentAfter) currentAfter = seq;
            continue;
          }
          const ev = normalizeV2Event(raw);
          let handled = true;
          try { onEvent(ev); } catch { handled = false; }
          if (handled && typeof ev.durable?.seq === "number" && ev.durable.seq > currentAfter) {
            currentAfter = ev.durable.seq;
          }
        }
      } catch (error) {
        clearTimeout(connectTimer);
        if (signal.aborted) break;
        if (error instanceof OpenCodeApiError && [401, 403, 404, 405, 501].includes(error.status)) {
          onDisconnected?.();
          throw error;
        }
      } finally {
        clearTimeout(connectTimer);
        signal.removeEventListener("abort", onOuterAbort);
      }
      if (!signal.aborted) {
        onDisconnected?.();
        await delay(this.options.retryDelayMs ?? Math.min(5000, 500 * 2 ** retry++), signal);
      }
    }
  }
}
