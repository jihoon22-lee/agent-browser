/** Test-only synthetic OpenCode v2.4.5 API surface. */
type V2FixtureSession = { id: string; title: string; revert?: { messageID: string; staged?: boolean; files?: Array<{ path: string; additions?: number; deletions?: number }> }; [key: string]: unknown };
type V2FixtureMessage = { id: string; type: string; [key: string]: unknown };
/** `body` is the parsed JSON body; for /api/experimental/fs/write it is the raw text, with its `contentType`. */
type V2FixtureRequest = { method: string; path: string; query: Record<string, string>; body: Record<string, any>; contentType?: string };
export function startOpenCodeV2Fixture(options?: { responseDelayMs?: number; omitPaths?: string[] }): Promise<{
  origin: string;
  username: string;
  password: string;
  directory: string;
  state: {
    sessions: V2FixtureSession[];
    requests: V2FixtureRequest[];
    messages: Map<string, V2FixtureMessage[]>;
    forms: Array<Record<string, any>>;
    permissions: Array<Record<string, any>>;
    savedPermissions: Array<Record<string, any>>;
    active: Set<string>;
    inbox: Map<string, Array<Record<string, any>>>;
    jobs: Array<Record<string, any>>;
    silentJobCancel: boolean;
    artifacts: Map<string, Array<Record<string, any>>>;
    instructions: Map<string, Record<string, any>>;
    replies: Array<{ kind: string; id: string; body?: unknown }>;
    vcs: { branch: string; status: Array<Record<string, any>> };
    usageLimits: Record<string, any>;
    modelsCalled: number;
    failNextCompaction: boolean;
    logReplayDelayMs: number;
    commandLoad: { delayMs: number; announce?: boolean; readyAt?: number } | null;
    mcp: Array<{ name: string; status: { status: string; error?: string } }>;
    mcpBroken: Set<string>;
    mcpConnects: string[];
    vcsEmptyReads: number;
    automations: Array<Record<string, any> & { id: string; name: string; status: string }>;
    automationRuns: string[];
    projects: Array<{ id: string; canonical: string; vcs?: string; time: { created: number; updated: number }; sandboxes: string[] }>;
    /** Project files by absolute path (written through fs/write, or set up by a test). */
    files: Map<string, string>;
    fileListDelayMs: number;
  };
  session(body?: { title?: string; parentID?: string; model?: unknown; agent?: string }): V2FixtureSession;
  emit(type: string, data: Record<string, unknown>, sessionID?: string): unknown;
  saveMessage(sessionID: string, msg: V2FixtureMessage): V2FixtureMessage;
  answer(sessionID: string, text?: string, opts?: { includeTool?: boolean }): V2FixtureMessage;
  addForm(sessionID: string, customForm?: Record<string, unknown>): { id: string; [key: string]: unknown };
  addPermission(sessionID: string): { id: string; [key: string]: unknown };
  addJob(sessionID: string, overrides?: Record<string, unknown>): { id: string; [key: string]: unknown };
  disconnectEvents(): void;
  close(): Promise<void>;
}>;
