import type {
  AgentClient,
  AgentConnection,
  AgentRpc,
  Data,
  ModelSelection,
  NormalizedEvent,
  SendPromptInput,
  UiMessage,
} from "./types";

const unsupported = async (): Promise<never> => {
  throw new Error("이 하네스에서는 지원하지 않는 기능입니다.");
};

function attachments(files: Data[]) {
  const images: Data[] = [],
    notes: string[] = [];
  for (const file of files) {
    // The SW already retains the original attachment for browser_upload. Never
    // resolve an arbitrary file path on the machine running the harness.
    const data = /^data:([^,;]+)(?:;charset=[^,;]+)?;base64,([^,]*)$/i.exec(file.url ?? "");
    if (!data) throw new Error("Pi·OMP에는 이 요청에 직접 첨부한 파일만 보낼 수 있습니다.");
    const mime = data[1]!.toLowerCase(),
      body = data[2]!;
    if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) images.push({ type: "image", mimeType: mime, data: body });
    else if (/^(text\/|application\/json$)/.test(mime)) {
      const decoded = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
      notes.push(
        "첨부 문서 " + (file.filename ?? "") + "\n" + new TextDecoder("utf-8", { fatal: true }).decode(decoded),
      );
    } else notes.push("브라우저 업로드 전용 첨부 파일 " + (file.filename ?? ""));
  }
  return { images, notes };
}

/** Bridge-owned Pi RPC and OMP ACP sessions have no OpenCode URL or API version. */
export class StdioClient implements AgentClient {
  readonly apiVersion = undefined;
  readonly capabilities: { forms: true; pointerEvidence: boolean };
  readonly baseUrl = "";
  readonly directory: string;
  private readonly rpc: AgentRpc;
  private readonly scope: Data;
  private pending?: Promise<Data>;

  constructor(connection: AgentConnection) {
    if (!connection.rpc || !connection.profileId || !connection.instance)
      throw new Error("하네스 연결 정보가 없습니다. 다시 연결하세요.");
    this.capabilities = {
      forms: true,
      pointerEvidence: connection.harness === "pi" && connection.capabilities?.pointerEvidence === true,
    };
    this.rpc = connection.rpc;
    this.scope = { profileId: connection.profileId, instance: connection.instance };
    this.directory = connection.directory;
  }
  private async call<T = Data>(method: string, params: Data = {}): Promise<T> {
    return (await this.rpc("agent." + method, { ...params, ...this.scope })) as T;
  }
  private state() {
    return (this.pending ??= this.call("state").finally(() => {
      this.pending = undefined;
    }));
  }
  async getDelivery(sessionId: string, messageID: string) {
    return (await this.call("state", { sessionId, messageID })).delivery;
  }
  async detectCapabilities() {
    return this.capabilities;
  }

  async getProviderCatalog() {
    const { models, current } = await this.call("catalog");
    const groups = new Map<string, Data[]>();
    const defaults: Record<string, string> = Object.create(null);
    for (const m of models) {
      const list = groups.get(m.providerID) ?? [];
      list.push(m);
      groups.set(m.providerID, list);
      if (m.providerID + "/" + m.modelID === current) defaults[m.providerID] = m.modelID;
    }
    const all = Array.from(groups, ([id, list]) => ({
      id,
      name: id,
      models: Object.fromEntries(
        list.map((m) => [
          m.modelID,
          {
            id: m.modelID,
            name: m.name,
            providerID: id,
            status: "active",
            variants: Object.fromEntries(m.variants.map((key: string) => [key, {}])),
            capabilities: { toolcall: true, input: { text: true, image: m.image }, attachment: m.image },
            limit: { context: m.context, output: m.output },
          },
        ]),
      ),
    }));
    return { all, connected: [...groups.keys()], default: defaults };
  }
  async getAgents() {
    return (await this.call("catalog")).modes.map((name: string) => ({ name, mode: "primary" }));
  }
  async getCommands() {
    return [];
  }
  async getSkills() {
    return [];
  }
  async getMcpStatus() {
    const state = await this.state();
    return { agentbrowser: { status: state.mcp ? "connected" : "disabled" } };
  }
  async listSessions(opts: { search?: string; limit?: number; cursor?: string | null } = {}) {
    const query = opts.search?.toLocaleLowerCase();
    const list = (await this.call<Data[]>("sessions")).filter(
      (s) => !query || s.title.toLocaleLowerCase().includes(query),
    );
    const start = Number(opts.cursor) || 0,
      end = start + (opts.limit ?? 50);
    return {
      sessions: list.slice(start, end),
      nextCursor: end < list.length ? String(end) : null,
      hasMore: end < list.length,
    };
  }
  async getSession(id: string) {
    const session = (await this.call<Data[]>("sessions")).find((item) => item.id === id);
    if (!session) throw new SessionNotFound();
    return session;
  }
  async listChildren() {
    return [];
  }
  createSession(input: { title?: string; agent?: string; model?: ModelSelection } = {}) {
    return this.call("create", input);
  }
  async renameSession(sessionId: string, title: string) {
    await this.call("rename", { sessionId, title });
  }
  async deleteSession(sessionId: string) {
    await this.call("remove", { sessionId });
  }
  async getSessionStatuses() {
    return (await this.state()).sessions;
  }
  async switchModel(sessionId: string, model: ModelSelection) {
    await this.call("select", { sessionId, model });
  }
  async switchAgent(sessionId: string, agent: string) {
    await this.call("select", { sessionId, agent });
  }
  async listMessages(sessionId: string) {
    try {
      return await this.call<UiMessage[]>("messages", { sessionId });
    } catch (error) {
      // A second panel can remove a conversation during a pending refresh.
      if ((error as { code?: string })?.code === "INVALID_PARAMS") await this.getSession(sessionId);
      throw error;
    }
  }
  async sendPrompt(sessionId: string, input: SendPromptInput) {
    let files: ReturnType<typeof attachments>;
    try {
      files = attachments(input.files ?? []);
    } catch (error) {
      throw new LocalPromptError(
        error instanceof TypeError
          ? "첨부한 텍스트를 UTF-8로 읽지 못했습니다."
          : error instanceof Error
            ? error.message
            : "메시지 첨부를 확인하세요.",
      );
    }
    const { images, notes } = files;
    if (!input.requestId) throw new Error("브라우저 작업 요청이 만료됐습니다.");
    const instructions = [input.system, ...(input.instructions ?? []).map((i) => i.value)]
      .filter(Boolean)
      .join("\n");
    await this.call("send", {
      sessionId,
      requestId: input.requestId,
      messageID: input.messageID,
      model: input.model,
      agent: input.agent,
      instructions,
      text: [input.text, ...notes].filter(Boolean).join("\n\n") || "첨부 이미지",
      images,
    });
  }
  async abortSession(sessionId: string) {
    await this.call("cancel", { sessionId });
  }
  async listPendingQuestions() {
    return (await this.state()).questions;
  }
  async listPendingPermissions() {
    return (await this.state()).permissions;
  }
  async replyForm(sessionId: string, questionId: string, answer: Data | null) {
    await this.call("reply", { sessionId, questionId, answer });
  }
  async replyPermission(request: Data, reply: "once" | "always" | "reject") {
    if (reply === "always") return unsupported();
    await this.call("reply", { sessionId: request.sessionID, questionId: request.id, answer: reply });
  }
  async events(
    onEvent: (event: NormalizedEvent) => void,
    onConnection: (connected: boolean) => void,
    signal: AbortSignal,
  ) {
    let after: number | undefined, indexRevision: number | undefined;
    let previous: Map<string, Data> | undefined;
    while (!signal.aborted) {
      const next: Data = await this.call("events", { after, indexRevision });
      if (signal.aborted) break;
      if (!next.online) throw new Error("하네스 프로세스가 종료되었습니다.");
      if (Array.isArray(next.index)) {
        const index = new Map<string, Data>(next.index.map((row: Data) => [row.id, row]));
        if (previous) {
          for (const sessionID of previous.keys()) {
            if (!index.has(sessionID)) onEvent({ type: "session.deleted", properties: { sessionID } });
          }
          for (const [id, info] of index) {
            const old = previous.get(id);
            if (!old) onEvent({ type: "session.created", properties: { info } });
            else if (JSON.stringify(old) !== JSON.stringify(info))
              onEvent({ type: "session.updated", properties: { info } });
          }
        }
        previous = index;
        indexRevision = next.indexRevision;
      }
      if (after === undefined) onConnection(true);
      else if (next.seq !== after) onEvent({ type: "agent.refresh", properties: next });
      after = next.seq;
      // Coalesce rapid token updates. No prompt or approval is replayed on reconnect.
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }

  // Only the OpenCode adapters expose these actions in the workbench.
  async getTodos() {
    return [];
  }
  async getDiff() {
    return [];
  }
  async findFiles() {
    return [];
  }
  connectMcp = unsupported;
  readFileContent = unsupported;
  replyQuestion = unsupported;
  sendCommand = unsupported;
  sendShell = unsupported;
  forkSession = unsupported;
  backgroundSession = unsupported;
  compactSession = unsupported;
  revertSession = unsupported;
  commitRevert = unsupported;
  unrevertSession = unsupported;
}

export class LocalPromptError extends Error {}
export class SessionNotFound extends Error { constructor() { super("대화를 찾지 못했습니다. 삭제됐거나 다른 실행 환경에 있는 대화입니다."); } }
