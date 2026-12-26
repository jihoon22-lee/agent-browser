import type {
  AgentClient,
  Data,
  FileReadResult,
  ModelSelection,
  NormalizedEvent,
  ProviderCatalog,
  RuntimeCapabilities,
  SendCommandInput,
  SendPromptInput,
  SessionListResult,
  UiMessage,
  VcsInfo,
} from "../../src/agents/types";

export type StubTransport = {
  directory: string;
  baseUrl: string;
  get: (path: string, query?: Data) => Promise<any>;
  post: (path: string, body?: unknown) => Promise<any>;
  patch?: (path: string, body?: unknown) => Promise<any>;
  delete?: (path: string) => Promise<any>;
  request?: (method: string, path: string, options?: Data) => Promise<any>;
  findFiles?: (query: string, limit?: number) => Promise<string[]>;
  events?: (
    onEvent: (event: NormalizedEvent) => void,
    onConnection: (connected: boolean) => void,
    signal: AbortSignal,
  ) => Promise<void>;
};

/** Test-only AgentClient stub used by side-panel and lease unit tests to drive UI state deterministically. */
export class StubAgentClient implements AgentClient {
  readonly apiVersion = "v2" as const;
  readonly capabilities: RuntimeCapabilities;

  constructor(
    private readonly transport: StubTransport,
    capabilities: RuntimeCapabilities = { inbox: false },
  ) {
    this.capabilities = capabilities;
  }

  get baseUrl() { return this.transport.baseUrl; }
  get directory() { return this.transport.directory; }

  async detectCapabilities(): Promise<RuntimeCapabilities> { return this.capabilities; }

  getProviderCatalog(): Promise<ProviderCatalog> { return this.transport.get("/provider"); }
  getAgents(): Promise<Data[]> { return this.transport.get("/agent"); }
  getCommands(): Promise<Data[]> { return this.transport.get("/command"); }
  getSkills(): Promise<Data[]> { return this.transport.get("/skill"); }
  getMcpStatus(): Promise<Data> { return this.transport.get("/mcp"); }
  async connectMcp(name: string): Promise<void> { await this.transport.post(`/mcp/${encodeURIComponent(name)}/connect`); }
  async getVcsInfo(): Promise<VcsInfo | null> {
    try {
      const info = await this.transport.get("/vcs");
      const branch = typeof info?.branch === "string" && info.branch ? info.branch : undefined;
      if (!branch) return null;
      return {
        branch,
        ...(typeof info?.default_branch === "string" && info.default_branch ? { defaultBranch: info.default_branch } : {}),
      };
    } catch {
      return null;
    }
  }

  async listSessions(opts?: { search?: string; limit?: number; cursor?: string | null }): Promise<SessionListResult> {
    const limit = opts?.limit ?? 50;
    const next = await this.transport.get("/session", {
      roots: true,
      limit,
      ...(opts?.search ? { search: opts.search } : {}),
    });
    const list: Data[] = Array.isArray(next) ? next : [];
    const roots = list.filter(session => !session.parentID);
    return { sessions: roots, nextCursor: null, hasMore: list.length >= limit };
  }
  getSession(id: string): Promise<Data> { return this.transport.get(`/session/${encodeURIComponent(id)}`); }
  listChildren(id: string): Promise<Data[]> { return this.transport.get(`/session/${encodeURIComponent(id)}/children`); }
  createSession(input?: { title?: string; agent?: string; model?: ModelSelection }): Promise<Data> {
    return this.transport.post("/session", {
      ...(input?.title ? { title: input.title } : {}),
      ...(input?.agent ? { agent: input.agent } : {}),
      ...(input?.model ? { model: { id: input.model.modelID, providerID: input.model.providerID, ...(input.model.variant ? { variant: input.model.variant } : {}) } } : {}),
    });
  }
  async renameSession(id: string, title: string): Promise<void> {
    await (this.transport.patch ?? this.transport.post)(`/session/${encodeURIComponent(id)}`, { title });
  }
  async deleteSession(id: string): Promise<void> {
    await (this.transport.delete ?? this.transport.post)(`/session/${encodeURIComponent(id)}`);
  }
  forkSession(id: string, messageID?: string): Promise<Data> {
    return this.transport.post(`/session/${encodeURIComponent(id)}/fork`, messageID ? { messageID } : {});
  }
  getSessionStatuses(): Promise<Record<string, Data>> { return this.transport.get("/session/status"); }
  async switchModel(): Promise<void> {}
  async switchAgent(): Promise<void> {}

  listMessages(sessionId: string, opts?: { limit?: number }): Promise<UiMessage[]> {
    const path = `/session/${encodeURIComponent(sessionId)}/message`;
    return opts?.limit !== undefined ? this.transport.get(path, { limit: opts.limit }) : this.transport.get(path);
  }
  async sendPrompt(sessionId: string, input: SendPromptInput): Promise<void> {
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
    await this.transport.post(`/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      messageID: input.messageID,
      ...(system ? { system } : {}),
      ...(input.model ? { model: { providerID: input.model.providerID, modelID: input.model.modelID } } : {}),
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.model?.variant ? { variant: input.model.variant } : {}),
      parts,
    });
  }
  async sendCommand(sessionId: string, input: SendCommandInput): Promise<void> {
    const req = this.transport.request ?? ((_m, p, o) => this.transport.post(p, o?.body));
    const modelKey = input.model ? `${input.model.providerID}/${input.model.modelID}` : undefined;
    await req("POST", `/session/${encodeURIComponent(sessionId)}/command`, {
      body: {
        messageID: input.messageID,
        command: input.name,
        arguments: input.arguments,
        ...(modelKey ? { model: modelKey } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.model?.variant ? { variant: input.model.variant } : {}),
        parts: input.files ?? [],
      },
    });
  }
  async sendShell(sessionId: string, input: { command: string; agent?: string; model?: ModelSelection }): Promise<void> {
    const req = this.transport.request ?? ((_m, p, o) => this.transport.post(p, o?.body));
    await req("POST", `/session/${encodeURIComponent(sessionId)}/shell`, {
      body: {
        agent: input.agent,
        command: input.command,
        ...(input.model ? { model: { providerID: input.model.providerID, modelID: input.model.modelID } } : {}),
      },
    });
  }
  async abortSession(sessionId: string): Promise<void> {
    await this.transport.post(`/session/${encodeURIComponent(sessionId)}/abort`);
  }
  async backgroundSession(): Promise<void> {}
  async compactSession(sessionId: string, input?: { providerID: string; modelID: string }): Promise<void> {
    const req = this.transport.request ?? ((_m, p, o) => this.transport.post(p, o?.body));
    await req("POST", `/session/${encodeURIComponent(sessionId)}/summarize`, {
      body: { providerID: input?.providerID, modelID: input?.modelID, auto: false },
    });
  }
  revertSession(sessionId: string, messageID: string): Promise<Data> {
    return this.transport.post(`/session/${encodeURIComponent(sessionId)}/revert`, { messageID });
  }
  async commitRevert(): Promise<void> {}
  async unrevertSession(sessionId: string): Promise<void> {
    await this.transport.post(`/session/${encodeURIComponent(sessionId)}/unrevert`);
  }
  getTodos(sessionId: string): Promise<Data[]> { return this.transport.get(`/session/${encodeURIComponent(sessionId)}/todo`); }
  getDiff(sessionId: string): Promise<Data[]> { return this.transport.get(`/session/${encodeURIComponent(sessionId)}/diff`); }
  findFiles(query: string, limit = 12): Promise<string[]> {
    return this.transport.findFiles ? this.transport.findFiles(query, limit) : this.transport.get("/find/file", { query, limit });
  }
  readFileContent(path: string): Promise<FileReadResult> { return this.transport.get("/file/content", { path }); }
  listPendingQuestions(): Promise<Data[]> { return this.transport.get("/question"); }
  async replyQuestion(request: Data, answers?: string[][]): Promise<void> {
    await this.transport.post(`/question/${encodeURIComponent(request.id)}/${answers ? "reply" : "reject"}`, answers ? { answers } : undefined);
  }
  async replyForm(sessionId: string, formId: string, answer: Record<string, unknown> | null): Promise<void> {
    await this.transport.post(`/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`, { answer });
  }
  listPendingPermissions(): Promise<Data[]> { return this.transport.get("/permission"); }
  async replyPermission(request: Data, reply: "once" | "always" | "reject", message?: string): Promise<void> {
    await this.transport.post(`/permission/${encodeURIComponent(request.id)}/reply`, { reply, ...(message ? { message } : {}) });
  }
  events(onEvent: (event: NormalizedEvent) => void, onConnection: (connected: boolean) => void, signal: AbortSignal): Promise<void> {
    if (this.transport.events) return this.transport.events(onEvent, onConnection, signal);
    onConnection(true);
    return new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  }
}
