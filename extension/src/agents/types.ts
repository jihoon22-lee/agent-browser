export type Harness = "opencode" | "pi" | "omp";
export type AgentRpc = (method: string, params: Data) => Promise<unknown>;
export type ProviderCatalog = {
  all: {id:string; name:string; models:Record<string,Data>}[];
  connected:string[];
  default:Record<string,string>;
};

export type Data = Record<string, any>;
export type UiMessage = { info: Data; parts: Data[] };
export type ApiVersion = "v2";

export type RuntimeCapabilities = {
  pointerEvidence?: boolean;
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
  /** Reported by the Bridge; the v2 adapter falls back to OpenAPI if omitted. */
  automation?: boolean;
  fsWrite?: boolean;
  contextUsage?: boolean;
  codeMode?: boolean;
  mcpElicitation?: boolean;
  models?: boolean;
  agents?: boolean;
  permissions?: boolean;
  background?: boolean;
  modes?: boolean;
  thinkingLevels?: boolean;
};

export type AgentConnection = {
  harness?: Harness;
  profileId?: string;
  instance?: string;
  rpc?: AgentRpc;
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
  requestId?: string;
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
/** A project the server knows, with the folder the panel switches to (v1 `worktree`, v2 `canonical`). */
export type ProjectInfo = { id: string; directory: string; name?: string; vcs?: string; updated?: number };

/** When an OpenCode v2 automation runs (measured on 2.4.5/2.5.1): `every` is a duration such as "5 minutes", at least
 *  1 minute; `at` is a wall-clock time such as "2026-10-27T09:00" in `tz`. `event` triggers are made outside the panel. */
export type AutomationTrigger =
  | { type: "every"; every: string; tz?: string }
  | { type: "cron"; cron: string; tz?: string }
  | { type: "at"; at: string; tz?: string }
  | { type: "event"; server: string; event: string; args?: Data };
/** `Automation.Info`; `running` is reported from 2.5.1 on. Times are epoch milliseconds. */
export type AutomationInfo = {
  id: string;
  name: string;
  sessionID?: string;
  directory?: string;
  trigger: AutomationTrigger;
  tz?: string;
  action: { type: string; prompt?: string; command?: string; to?: Data };
  status: string;
  nextDueAt?: number;
  runCount?: number;
  lastRunAt?: number;
  lastOutcome?: string;
  lastOutput?: string;
  running?: boolean;
};
/** The panel makes only prompt automations, sent to an existing session. */
export type AutomationInput = { name: string; sessionID: string; trigger: Exclude<AutomationTrigger, { type: "event" }>; prompt: string };

export type FileReadResult = {
  content: string;
  encoding?: "base64";
  mimeType?: string;
};

export type NormalizedEvent = {
  id?: string;
  type: string;
  properties: Record<string, unknown>;
  created?: number;
  durable?: { aggregateID: string; seq: number; version: number };
  location?: { directory: string; workspaceID?: string };
};

export interface AgentClient {
  readonly apiVersion: ApiVersion | undefined;
  readonly baseUrl: string;
  readonly directory: string;
  readonly capabilities: RuntimeCapabilities;

  getDelivery?(sessionId:string,messageID:string):Promise<"busy"|"completed"|"interrupted"|"gone"|"unseen">;
  detectCapabilities(): Promise<RuntimeCapabilities>;
  /** v2: adds the capabilities the Bridge does not report (`automation`) without delaying detectCapabilities. */
  detectPanelCapabilities?(): Promise<RuntimeCapabilities>;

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
  /** The projects the server knows; switching to one reconnects the panel in its folder. */
  listProjects?(): Promise<ProjectInfo[]>;
  getUsageLimits?(): Promise<Data | null>;
  putInstruction?(sessionId: string, key: string, value: string): Promise<void>;
  deleteInstruction?(sessionId: string, key: string): Promise<void>;
  activateSkill?(sessionId: string, skillId: string, resume?: boolean): Promise<void>;
  listArtifacts?(sessionId?: string): Promise<Data[]>;
  /** v2 `/api/experimental/automation` (capability `automation`). Automations run only while the OpenCode server is up. */
  listAutomations?(): Promise<AutomationInfo[]>;
  createAutomation?(input: AutomationInput): Promise<AutomationInfo>;
  controlAutomation?(id: string, action: "pause" | "resume" | "run"): Promise<AutomationInfo>;
  deleteAutomation?(id: string): Promise<void>;
  /** v2 (capability `fsWrite`): whether a file exists in the panel's folder. A missing file is false; anything else,
   * a missing folder included, throws. */
  projectFileExists?(path: string): Promise<boolean>;
  /** v2 `/api/experimental/fs/write` (capability `fsWrite`): writes a file in the panel's folder, creating its parent
   * folders, and returns the path the server wrote. v1 has no file-write API. */
  writeProjectFile?(path: string, content: string): Promise<{ path?: string }>;
}
