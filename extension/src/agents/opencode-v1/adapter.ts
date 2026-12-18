import { OpenCodeV1Client, type Connection } from "./client";
import type { ProviderCatalog } from "./types";
import type {
  AgentClient,
  Data,
  FileReadResult,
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
import { normalizeProjects } from "../projects";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function utf8DataUrl(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `data:text/plain;base64,${btoa(binary)}`;
}

/** Wraps OpenCodeV1Client behind the shared AgentClient contract without altering v1 wire behavior. */
export class OpenCodeV1Adapter implements AgentClient {
  readonly apiVersion = "v1" as const;
  readonly capabilities: RuntimeCapabilities = {};
  readonly inner: OpenCodeV1Client;

  constructor(connection: Connection, fetcher?: Fetch, options?: { retryDelayMs?: number; connectTimeoutMs?: number }) {
    this.inner = new OpenCodeV1Client(connection, fetcher, options);
  }

  get baseUrl() { return this.inner.baseUrl; }
  get directory() { return this.inner.directory; }

  async detectCapabilities(): Promise<RuntimeCapabilities> { return this.capabilities; }

  getProviderCatalog(opts?: { timeoutMs?: number }) {
    return opts?.timeoutMs !== undefined
      ? this.inner.request<ProviderCatalog>("GET", "/provider", { timeoutMs: opts.timeoutMs })
      : this.inner.get<ProviderCatalog>("/provider");
  }
  getAgents() { return this.inner.get<Data[]>("/agent"); }
  getCommands() { return this.inner.get<Data[]>("/command"); }
  getSkills() { return this.inner.get<Data[]>("/skill"); }
  getMcpStatus() { return this.inner.get<Data>("/mcp"); }
  async connectMcp(name: string) { await this.inner.post(`/mcp/${encodeURIComponent(name)}/connect`); }
  /** `GET /vcs` → `{branch, default_branch}`. Measured on 1.19.6: no branch event, and the value can stay stale until the instance restarts. */
  async getVcsInfo(): Promise<VcsInfo | null> {
    try {
      const info = await this.inner.get<{ branch?: unknown; default_branch?: unknown } | undefined>("/vcs");
      const branch = typeof info?.branch === "string" && info.branch ? info.branch : undefined;
      if (!branch) return null;
      return { branch, ...(typeof info?.default_branch === "string" && info.default_branch ? { defaultBranch: info.default_branch } : {}) };
    } catch { return null; }
  }
  /** `GET /project` (in the panel's folder) → `[{id, worktree, vcs, time, sandboxes}]`. */
  async listProjects(): Promise<ProjectInfo[]> { return normalizeProjects(await this.inner.get("/project"), "worktree"); }

  async listSessions(opts?: { search?: string; limit?: number; cursor?: string | null }): Promise<SessionListResult> {
    const limit = opts?.limit ?? 50;
    const next = await this.inner.get<Data[]>("/session", {
      roots: true,
      limit,
      ...(opts?.search ? { search: opts.search } : {}),
    });
    const roots = next.filter(session => !session.parentID);
    return { sessions: roots, nextCursor: null, hasMore: next.length >= limit };
  }
  getSession(id: string) { return this.inner.get<Data>(`/session/${encodeURIComponent(id)}`); }
  listChildren(id: string) { return this.inner.get<Data[]>(`/session/${encodeURIComponent(id)}/children`); }
  createSession(input?: { title?: string; agent?: string; model?: ModelSelection }) {
    return this.inner.post<Data>("/session", {
      ...(input?.title ? { title: input.title } : {}),
      ...(input?.agent ? { agent: input.agent } : {}),
      ...(input?.model ? { model: { id: input.model.modelID, providerID: input.model.providerID, ...(input.model.variant ? { variant: input.model.variant } : {}) } } : {}),
    });
  }
  async renameSession(id: string, title: string) {
    await this.inner.patch(`/session/${encodeURIComponent(id)}`, { title });
  }
  async deleteSession(id: string) {
    await this.inner.delete(`/session/${encodeURIComponent(id)}`);
  }
  forkSession(id: string, messageID?: string) {
    return this.inner.post<Data>(`/session/${encodeURIComponent(id)}/fork`, messageID ? { messageID } : {});
  }
  getSessionStatuses(opts?: { timeoutMs?: number }) {
    return opts?.timeoutMs !== undefined
      ? this.inner.request<Record<string, Data>>("GET", "/session/status", { timeoutMs: opts.timeoutMs })
      : this.inner.get<Record<string, Data>>("/session/status");
  }
  async switchModel() { /* v1 applies model per message */ }
  async switchAgent() { /* v1 applies agent per message */ }

  listMessages(sessionId: string, opts?: { limit?: number; timeoutMs?: number }) {
    const path = `/session/${encodeURIComponent(sessionId)}/message`;
    const query = opts?.limit !== undefined ? { limit: opts.limit } : undefined;
    return opts?.timeoutMs !== undefined
      ? this.inner.request<UiMessage[]>("GET", path, { query, timeoutMs: opts.timeoutMs })
      : this.inner.get<UiMessage[]>(path, query);
  }
  async sendPrompt(sessionId: string, input: SendPromptInput) {
    const parts: Data[] = [
      ...(input.text.trim() ? [{ type: "text", text: input.text }] : []),
      ...(input.files ?? []),
      ...(input.agents ?? []),
    ];
    const systemParts = [
      ...(input.system ? [input.system] : []),
      ...(input.instructions ?? []).map(entry => entry.value),
    ].filter(Boolean);
    const system = systemParts.length ? systemParts.join("\n\n") : undefined;
    await this.inner.post(`/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      messageID: input.messageID,
      ...(system ? { system } : {}),
      ...(input.model ? { model: { providerID: input.model.providerID, modelID: input.model.modelID } } : {}),
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.model?.variant ? { variant: input.model.variant } : {}),
      parts,
    });
  }
  async sendCommand(sessionId: string, input: SendCommandInput) {
    const systemParts = [
      ...(input.system ? [input.system] : []),
      ...(input.instructions ?? []).map(entry => entry.value),
    ].filter(Boolean);
    const contextParts = systemParts.length
      ? [{ type: "file", mime: "text/plain", filename: "browser-request.txt", url: utf8DataUrl(systemParts.join("\n\n")) }]
      : [];
    const modelKey = input.model ? `${input.model.providerID}/${input.model.modelID}` : undefined;
    await this.inner.request("POST", `/session/${encodeURIComponent(sessionId)}/command`, {
      body: {
        messageID: input.messageID,
        command: input.name,
        arguments: input.arguments,
        ...(modelKey ? { model: modelKey } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.model?.variant ? { variant: input.model.variant } : {}),
        parts: [...(input.files ?? []), ...contextParts],
      },
      timeoutMs: 300_000,
    });
  }
  async sendShell(sessionId: string, input: { command: string; agent?: string; model?: ModelSelection }) {
    await this.inner.request("POST", `/session/${encodeURIComponent(sessionId)}/shell`, {
      body: {
        agent: input.agent,
        command: input.command,
        ...(input.model ? { model: { providerID: input.model.providerID, modelID: input.model.modelID } } : {}),
      },
      timeoutMs: 300_000,
    });
  }
  async abortSession(sessionId: string) {
    await this.inner.post(`/session/${encodeURIComponent(sessionId)}/abort`);
  }
  async backgroundSession() { /* v1 has no background tool API */ }
  async compactSession(sessionId: string, input?: { providerID: string; modelID: string }) {
    await this.inner.request("POST", `/session/${encodeURIComponent(sessionId)}/summarize`, {
      body: { providerID: input?.providerID, modelID: input?.modelID, auto: false },
      timeoutMs: 300_000,
    });
  }
  async revertSession(sessionId: string, messageID: string) {
    return this.inner.post<Data>(`/session/${encodeURIComponent(sessionId)}/revert`, { messageID });
  }
  async commitRevert() { /* v1 revert is immediate */ }
  async unrevertSession(sessionId: string) {
    await this.inner.post(`/session/${encodeURIComponent(sessionId)}/unrevert`);
  }

  getTodos(sessionId: string) { return this.inner.get<Data[]>(`/session/${encodeURIComponent(sessionId)}/todo`); }
  getDiff(sessionId: string) { return this.inner.get<Data[]>(`/session/${encodeURIComponent(sessionId)}/diff`); }
  findFiles(query: string, limit = 12) { return this.inner.findFiles(query, limit); }
  readFileContent(path: string) { return this.inner.get<FileReadResult>("/file/content", { path }); }

  listPendingQuestions() { return this.inner.get<Data[]>("/question"); }
  async replyQuestion(request: Data, answers?: string[][]) {
    await this.inner.post(`/question/${encodeURIComponent(request.id)}/${answers ? "reply" : "reject"}`, answers ? { answers } : undefined);
  }
  async replyForm() { throw new Error("OpenCode v1은 Form API를 지원하지 않습니다."); }
  listPendingPermissions() { return this.inner.get<Data[]>("/permission"); }
  async replyPermission(request: Data, reply: "once" | "always" | "reject", message?: string) {
    await this.inner.post(`/permission/${encodeURIComponent(request.id)}/reply`, { reply, ...(message ? { message } : {}) });
  }

  events(onEvent: (event: NormalizedEvent) => void, onConnection: (connected: boolean) => void, signal: AbortSignal) {
    return this.inner.events(onEvent, onConnection, signal);
  }
}
