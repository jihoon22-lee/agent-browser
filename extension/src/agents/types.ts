import type { OpenCodeEvent, ProviderCatalog } from "./opencode-v1/types";

export type Data = Record<string, any>;
export type UiMessage = { info: Data; parts: Data[] };
export type ApiVersion = "v1" | "v2";

export type RuntimeCapabilities = {
  durableLog?: boolean;
  instructions?: boolean;
  jobs?: boolean;
  forms?: boolean;
  inbox?: boolean;
  skills?: boolean;
  usageLimits?: boolean;
  artifacts?: boolean;
  savedPermissions?: boolean;
  vcs?: boolean;
  revertStage?: boolean;
  persistentPty?: boolean;
};

export type AgentConnection = {
  baseUrl: string;
  directory: string;
  username?: string;
  password?: string;
  apiVersion?: ApiVersion;
  capabilities?: RuntimeCapabilities;
};

export type ModelSelection = {
  providerID: string;
  modelID: string;
  variant?: string;
};

export type SessionListResult = {
  sessions: Data[];
  nextCursor: string | null;
  hasMore: boolean;
};

export type MessagePage = { messages: UiMessage[]; older: string | null };

export type InstructionEntry = {
  key: string;
  value: string;
};

export type SendPromptInput = {
  messageID: string;
  text: string;
  files?: Data[];
  agents?: Data[];
  skills?: Data[];
  system?: string;
  instructions?: InstructionEntry[];
  model?: ModelSelection;
  agent?: string;
  delivery?: "steer" | "queue";
  metadata?: Record<string, unknown>;
};

export type SendCommandInput = {
  messageID: string;
  name: string;
  arguments: string;
  files?: Data[];
  system?: string;
  instructions?: InstructionEntry[];
  model?: ModelSelection;
  agent?: string;
  delivery?: "steer" | "queue";
};

/** The checked-out branch of the panel's folder; `status` (changed files) comes from v2 only. */
export type VcsInfo = { branch?: string; defaultBranch?: string; status?: Data[] };

export type FileReadResult = {
  content: string;
  encoding?: "base64";
  mimeType?: string;
};

export type NormalizedEvent = OpenCodeEvent & {
  created?: number;
  durable?: { aggregateID: string; seq: number; version: number };
  location?: { directory: string; workspaceID?: string };
};

export interface AgentClient {
  readonly apiVersion: ApiVersion;
  readonly baseUrl: string;
  readonly directory: string;
  readonly capabilities: RuntimeCapabilities;

  detectCapabilities(): Promise<RuntimeCapabilities>;

  // Metadata & discovery
  getProviderCatalog(opts?: { timeoutMs?: number }): Promise<ProviderCatalog>;
  getAgents(): Promise<Data[]>;
  getCommands(): Promise<Data[]>;
  getSkills(): Promise<Data[]>;
  getMcpStatus(): Promise<Data>;
  /** Restarts an MCP server's connection. Measured on both versions: a connected server's process is started again. */
  connectMcp(name: string): Promise<void>;

  // Sessions
  listSessions(opts?: { search?: string; limit?: number; cursor?: string | null }): Promise<SessionListResult>;
  getSession(id: string): Promise<Data>;
  listChildren(id: string): Promise<Data[]>;
  createSession(input?: { title?: string; agent?: string; model?: ModelSelection }): Promise<Data>;
  renameSession(id: string, title: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  forkSession(id: string, messageID?: string): Promise<Data>;
  getSessionStatuses(opts?: { timeoutMs?: number }): Promise<Record<string, Data>>;
  switchModel(sessionId: string, model: ModelSelection): Promise<void>;
  switchAgent(sessionId: string, agent: string): Promise<void>;

  // Messages & execution
  listMessages(sessionId: string, opts?: { limit?: number; timeoutMs?: number }): Promise<UiMessage[]>;
  sendPrompt(sessionId: string, input: SendPromptInput): Promise<void>;
  sendCommand(sessionId: string, input: SendCommandInput): Promise<void>;
  sendShell(sessionId: string, input: { command: string; agent?: string; model?: ModelSelection }): Promise<void>;
  abortSession(sessionId: string): Promise<void>;
  backgroundSession(sessionId: string): Promise<void>;
  compactSession(sessionId: string, input?: { providerID: string; modelID: string }): Promise<void>;
  revertSession(sessionId: string, messageID: string): Promise<Data | void>;
  commitRevert(sessionId: string): Promise<void>;
  unrevertSession(sessionId: string): Promise<void>;

  // Details & files
  getTodos(sessionId: string): Promise<Data[]>;
  getDiff(sessionId: string): Promise<Data[]>;
  findFiles(query: string, limit?: number): Promise<string[]>;
  readFileContent(path: string): Promise<FileReadResult>;

  // Forms / questions & permissions
  listPendingQuestions(): Promise<Data[]>;
  replyQuestion(request: Data, answers?: string[][]): Promise<void>;
  replyForm(sessionId: string, formId: string, answer: Record<string, unknown> | null, cancelMessage?: string): Promise<void>;
  listPendingPermissions(): Promise<Data[]>;
  replyPermission(request: Data, reply: "once" | "always" | "reject", message?: string): Promise<void>;

  // Events
  events(onEvent: (event: NormalizedEvent) => void, onConnection: (connected: boolean) => void, signal: AbortSignal): Promise<void>;

  // Optional v2 rich capabilities (used in Phase 2 & 3 with capability detection)
  followSessionLog?(
    sessionId: string,
    afterSeq: number,
    onEvent: (event: NormalizedEvent) => void,
    onSynced: (seq: number) => void,
    signal: AbortSignal,
    onDisconnected?: () => void,
  ): Promise<void>;
  syncSessionSelection?(sessionId: string, selection: { model?: ModelSelection; agent?: string }): void;
  /**
   * One page of a session's messages in ascending order: the newest page without a cursor, else the page
   * older than the cursor. `older` is the cursor for the page before this one, or null at the start.
   */
  listMessagesPage?(sessionId: string, opts?: { cursor?: string; limit?: number; timeoutMs?: number }): Promise<MessagePage>;
  listInbox?(sessionId: string): Promise<Data[]>;
  updateInbox?(sessionId: string, inboxId: string, delivery: "steer" | "queue"): Promise<void>;
  cancelInbox?(sessionId: string, inboxId: string): Promise<void>;
  listJobs?(sessionId?: string): Promise<Data[]>;
  cancelJob?(jobId: string): Promise<void>;
  listSavedPermissions?(projectId?: string): Promise<Data[]>;
  deleteSavedPermission?(id: string): Promise<void>;
  /** Null outside a repository, while the server has not read it yet (v2 right after boot) or when the read fails. */
  getVcsInfo?(): Promise<VcsInfo | null>;
  getUsageLimits?(): Promise<Data | null>;
  putInstruction?(sessionId: string, key: string, value: string): Promise<void>;
  deleteInstruction?(sessionId: string, key: string): Promise<void>;
  activateSkill?(sessionId: string, skillId: string, resume?: boolean): Promise<void>;
  listArtifacts?(sessionId?: string): Promise<Data[]>;
}
