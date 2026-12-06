// OpenCode v2.4.5 types derived from docs/reference/opencode-2.4.5-openapi.json.

export type V2LocationRef = { directory: string; workspaceID?: string };

export type V2ServerInfo = {
  version: string;
  pid: number;
  hostname?: string | null;
  urls: string[];
  paths: { tmp: string };
  capabilities?: { persistentPty?: boolean | null } | null;
};

export type V2ModelRef = { id: string; providerID: string; variant?: string };

export type V2TokenUsage = {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
};

export type V2StructuredError = {
  type: string;
  message: string;
  status?: number;
  response?: { body: string };
  retryAfterMs?: number;
};

export type V2SessionRevert = {
  messageID: string;
  partID?: string;
  snapshot?: string;
  files?: Array<{ file?: string; path?: string; patch?: string; additions?: number; deletions?: number; status?: string }>;
};

export type V2SessionInfo = {
  id: string;
  parentID?: string;
  fork?: { sessionID: string; boundary: { type: "before" | "through"; messageID: string } };
  projectID: string;
  agent?: string;
  model?: V2ModelRef;
  cost: number;
  tokens: V2TokenUsage;
  outcome?: "succeeded" | "failed" | "interrupted";
  time: { created: number; updated: number; busy?: number; idle?: number; viewed?: number; archived?: number };
  title?: string;
  subpath?: string;
  metadata?: Record<string, unknown>;
  permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }>;
  revert?: V2SessionRevert;
  location: V2LocationRef;
};

export type V2ToolContent =
  | { type: "text"; text: string }
  | { type: "file"; mime: string; data?: string; uri?: string; name?: string; url?: string };

export type V2ToolState =
  | { status: "streaming"; input: string }
  | { status: "running"; input: Record<string, unknown>; metadata: Record<string, unknown>; data?: unknown }
  | { status: "completed"; input: Record<string, unknown>; content: V2ToolContent[]; metadata?: Record<string, unknown> }
  | { status: "error"; input: Record<string, unknown>; error: V2StructuredError; content?: V2ToolContent[]; metadata?: Record<string, unknown> };

export type V2AssistantContent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string; time?: { created: number; completed?: number } }
  | { type: "tool"; id: string; name: string; executed?: boolean; state: V2ToolState; time: { created: number; ran?: number; completed?: number } };

export type V2SessionMessage =
  | { id: string; type: "user"; time: { created: number }; text: string; files?: Array<{ data: string; mime: string; source: { type: "inline" } | { type: "uri"; uri: string }; name?: string; description?: string }>; agents?: Array<{ name: string }>; skills?: Array<{ id: string; name: string; text?: string }>; metadata?: Record<string, unknown> }
  | { id: string; type: "assistant"; time: { created: number; firstToken?: number; streamed?: number; completed?: number }; agent: string; model: V2ModelRef; content: V2AssistantContent[]; snapshot?: { start?: string; end?: string; files?: string[] }; finish?: string; cost?: number; tokens?: V2TokenUsage; error?: V2StructuredError; retry?: Record<string, unknown>; metadata?: Record<string, unknown> }
  | { id: string; type: "synthetic"; time: { created: number }; text: string; description?: string; metadata?: Record<string, unknown> }
  | { id: string; type: "system"; time: { created: number }; text: string; metadata?: Record<string, unknown> }
  | { id: string; type: "skill"; time: { created: number }; skill: string; name: string; text: string; metadata?: Record<string, unknown> }
  | { id: string; type: "shell"; time: { created: number; completed?: number }; shellID: string; command: string; status: "running" | "exited" | "timeout" | "killed"; exit?: number; output?: { output: string; cursor: number; size: number; truncated: boolean }; metadata?: Record<string, unknown> }
  | { id: string; type: "compaction"; time: { created: number; completed?: number }; status?: "running" | "completed" | "failed"; reason?: "auto" | "manual"; text?: string; error?: V2StructuredError; cost?: number; tokens?: V2TokenUsage; metadata?: Record<string, unknown> }
  | { id: string; type: "agent-selected" | "model-selected" | "location-switched" | "idle"; time: { created: number }; [key: string]: unknown };

export type V2ProviderInfo = {
  id: string;
  canonical?: string;
  integrationID?: string;
  name: string;
  activation: "auto" | "enabled" | "disabled";
  package: string;
};

export type V2ModelInfo = {
  id: string;
  modelID: string;
  providerID: string;
  canonical?: string;
  type?: string;
  family?: string;
  name: string;
  capabilities: { tools: boolean; input: string[]; output: string[]; temperature?: boolean };
  variants: Array<{ id: string; settings?: Record<string, unknown> }>;
  time: { released: number };
  cost: Array<Record<string, unknown>>;
  status: "alpha" | "beta" | "deprecated" | "active";
  enabled: boolean;
  limit: { context: number; input?: number; output: number };
};

export type V2McpServer = {
  name: string;
  title?: string;
  integrationID?: string;
  status: { status: "connected" | "pending" | "disabled" | "failed" | "needs_auth"; error?: string };
};

export type V2FormWhen = { key: string; op: "eq" | "neq"; value: string | number | boolean };
export type V2FormOption = { value: string; label: string; description?: string };

export type V2FormField =
  | { key: string; type: "string"; title?: string; description?: string; required?: boolean; hidden?: boolean; when?: V2FormWhen[]; format?: "email" | "uri" | "date" | "date-time"; minLength?: number; maxLength?: number; pattern?: string; placeholder?: string; default?: string; options?: V2FormOption[]; custom?: boolean }
  | { key: string; type: "number" | "integer"; title?: string; description?: string; required?: boolean; hidden?: boolean; when?: V2FormWhen[]; minimum?: number; maximum?: number; default?: number }
  | { key: string; type: "boolean"; title?: string; description?: string; required?: boolean; hidden?: boolean; when?: V2FormWhen[]; default?: boolean }
  | { key: string; type: "multiselect"; title?: string; description?: string; required?: boolean; hidden?: boolean; when?: V2FormWhen[]; options: V2FormOption[]; minItems?: number; maxItems?: number; default?: string[] }
  | { key: string; type: "external"; url: string; title?: string; description?: string };

export type V2FormInfo = {
  id: string;
  sessionID: string;
  title: string;
  metadata?: Record<string, unknown>;
  fields: V2FormField[];
};

export type V2PermissionRequest = {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: { type: "tool"; messageID: string; id: string };
  message?: string;
};

export type V2Event = {
  id: string;
  created?: number;
  type: string;
  durable?: { aggregateID: string; seq: number; version: number };
  location?: V2LocationRef | null;
  metadata?: Record<string, unknown> | null;
  data: Record<string, unknown>;
};
