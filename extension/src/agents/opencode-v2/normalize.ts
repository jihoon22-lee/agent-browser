import type { ProviderCatalog } from "../opencode-v1/types";
import type { Data, NormalizedEvent, UiMessage } from "../types";
import type {
  V2AssistantContent,
  V2Event,
  V2FormInfo,
  V2McpServer,
  V2ModelInfo,
  V2PermissionRequest,
  V2ProviderInfo,
  V2SessionInfo,
  V2SessionMessage,
  V2ToolContent,
} from "./types";

/** Best-effort partial JSON extraction so streaming tool args show target hints before completion. */
export function parsePartialToolInput(raw: string): Record<string, unknown> {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* fall through to partial field scan */ }
  const out: Record<string, unknown> = {};
  for (const key of ["url", "ref", "text", "query", "action", "selector", "command", "filePath", "path", "description"]) {
    const match = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`).exec(raw);
    if (match?.[1]) {
      try { out[key] = JSON.parse(`"${match[1]}"`); } catch { out[key] = match[1]; }
    }
  }
  return out;
}

export function extractToolText(content: V2ToolContent[] | undefined): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((item): item is { type: "text"; text: string } => item?.type === "text" && typeof item.text === "string")
    .map(item => item.text)
    .join("\n");
}

export function extractToolFiles(content: V2ToolContent[] | undefined): Data[] {
  if (!Array.isArray(content)) return [];
  const files: Data[] = [];
  for (const item of content) {
    if (item?.type !== "file") continue;
    const url = typeof item.url === "string"
      ? item.url
      : typeof item.uri === "string"
        ? item.uri
        : typeof item.data === "string" && typeof item.mime === "string"
          ? `data:${item.mime};base64,${item.data}`
          : "";
    if (url) files.push({ type: "file", mime: item.mime, filename: item.name, url });
  }
  return files;
}

export function normalizeSession(session: V2SessionInfo | Data): Data {
  const rec = session as Data;
  const directory = typeof rec.directory === "string" ? rec.directory : rec.location?.directory ?? "";
  return {
    ...rec,
    directory,
    title: typeof rec.title === "string" ? rec.title : "",
  };
}

export function normalizeToolPart(
  sessionID: string,
  messageID: string,
  part: Extract<V2AssistantContent, { type: "tool" }>,
): Data {
  const st = part.state;
  const start = part.time?.ran ?? part.time?.created ?? 0;
  let state: Data;
  if (st.status === "streaming") {
    state = {
      status: "pending",
      streaming: true,
      raw: st.input ?? "",
      input: parsePartialToolInput(st.input ?? ""),
      time: { start },
    };
  } else if (st.status === "running") {
    state = {
      status: "running",
      input: st.input ?? {},
      metadata: st.metadata ?? {},
      progress: st.metadata,
      title: typeof st.metadata?.title === "string" ? st.metadata.title : undefined,
      time: { start },
    };
  } else if (st.status === "completed") {
    const attachments = extractToolFiles(st.content);
    state = {
      status: "completed",
      input: st.input ?? {},
      output: extractToolText(st.content),
      metadata: st.metadata ?? {},
      title: typeof st.metadata?.title === "string" ? st.metadata.title : "",
      ...(attachments.length ? { attachments } : {}),
      time: { start, end: part.time?.completed },
    };
  } else {
    const attachments = extractToolFiles(st.content);
    state = {
      status: "error",
      input: st.input ?? {},
      error: st.error?.message ?? "도구 실행에 실패했습니다.",
      output: extractToolText(st.content),
      metadata: st.metadata ?? {},
      ...(attachments.length ? { attachments } : {}),
      time: { start, end: part.time?.completed },
    };
  }
  return {
    id: part.id,
    callID: part.id,
    sessionID,
    messageID,
    type: "tool",
    tool: part.name,
    state,
  };
}

/** Converts v2 discriminated Session.Message.Info[] into UiMessage[] compatible with the workbench UI. */
export function normalizeMessages(sessionID: string, raw: V2SessionMessage[]): UiMessage[] {
  const out: UiMessage[] = [];
  let lastUserId = "";
  for (const msg of raw) {
    if (!msg || typeof msg !== "object" || typeof msg.id !== "string") continue;
    if (msg.type === "user") {
      lastUserId = msg.id;
      const parts: Data[] = [];
      if (msg.text) {
        parts.push({ id: `${msg.id}:text`, sessionID, messageID: msg.id, type: "text", text: msg.text });
      }
      (msg.files ?? []).forEach((file, index) => {
        const url = file.source?.type === "uri"
          ? file.source.uri
          : `data:${file.mime || "application/octet-stream"};base64,${file.data ?? ""}`;
        parts.push({
          id: `${msg.id}:file:${index}`,
          sessionID,
          messageID: msg.id,
          type: "file",
          mime: file.mime,
          filename: file.name,
          url,
        });
      });
      (msg.agents ?? []).forEach((agent, index) => {
        parts.push({ id: `${msg.id}:agent:${index}`, sessionID, messageID: msg.id, type: "agent", name: agent.name });
      });
      (msg.skills ?? []).forEach((skill, index) => {
        parts.push({ id: `${msg.id}:skill:${index}`, sessionID, messageID: msg.id, type: "skill", skillId: skill.id, name: skill.name });
      });
      out.push({
        info: { id: msg.id, sessionID, role: "user", time: msg.time, metadata: msg.metadata },
        parts,
      });
      continue;
    }

    if (msg.type === "assistant") {
      const parts: Data[] = (msg.content ?? []).map((item, ordinal) => {
        if (item.type === "text") {
          return { id: `${msg.id}:text:${ordinal}`, sessionID, messageID: msg.id, type: "text", text: item.text };
        }
        if (item.type === "reasoning") {
          return {
            id: `${msg.id}:reasoning:${ordinal}`,
            sessionID,
            messageID: msg.id,
            type: "reasoning",
            text: item.text,
            ...(item.time ? { time: { start: item.time.created, end: item.time.completed } } : {}),
          };
        }
        return normalizeToolPart(sessionID, msg.id, item);
      });
      out.push({
        info: {
          id: msg.id,
          sessionID,
          role: "assistant",
          parentID: lastUserId,
          agent: msg.agent,
          providerID: msg.model?.providerID,
          modelID: msg.model?.id,
          variant: msg.model?.variant,
          time: msg.time,
          tokens: msg.tokens,
          cost: msg.cost,
          finish: msg.finish,
          snapshot: msg.snapshot,
          retry: msg.retry,
          metadata: msg.metadata,
          ...(msg.error ? { error: { name: msg.error.type, data: { message: msg.error.message, statusCode: msg.error.status } } } : {}),
        },
        parts,
      });
      continue;
    }

    if (msg.type === "shell") {
      const status = msg.status === "running" ? "running" : msg.status === "exited" && (msg.exit === undefined || msg.exit === 0) ? "completed" : "error";
      out.push({
        info: { id: msg.id, sessionID, role: "assistant", v2Type: "shell", parentID: lastUserId, agent: "shell", time: msg.time },
        parts: [{
          id: `${msg.id}:shell`,
          callID: msg.shellID,
          sessionID,
          messageID: msg.id,
          type: "tool",
          tool: "bash",
          state: {
            status,
            input: { command: msg.command },
            output: msg.output?.output ?? "",
            ...(status === "error" ? { error: `셸 명령이 종료되었습니다 (상태: ${msg.status}${msg.exit !== undefined ? `, 코드 ${msg.exit}` : ""})` } : {}),
            title: msg.command,
            metadata: msg.metadata ?? {},
            time: { start: msg.time.created, end: msg.time.completed },
          },
        }],
      });
      continue;
    }

    if (msg.type === "compaction") {
      const status = msg.status ?? (msg.error ? "failed" : msg.text ? "completed" : "running");
      out.push({
        info: { id: msg.id, sessionID, role: "assistant", v2Type: "compaction", parentID: lastUserId, summary: status === "completed", time: msg.time, tokens: msg.tokens, cost: msg.cost },
        parts: [{
          id: `${msg.id}:compaction`,
          sessionID,
          messageID: msg.id,
          type: "compaction",
          auto: msg.reason !== "manual",
          status,
          text: msg.text ?? "",
          ...(msg.error ? { error: msg.error.message } : {}),
        }],
      });
      continue;
    }

    if (msg.type === "skill") {
      out.push({
        info: { id: msg.id, sessionID, role: "assistant", v2Type: "skill", parentID: lastUserId, time: msg.time },
        parts: [{
          id: `${msg.id}:skill`,
          sessionID,
          messageID: msg.id,
          type: "skill",
          skillId: msg.skill,
          name: msg.name,
        }],
      });
      continue;
    }

    if (msg.type === "synthetic") {
      // Keep internal browser/A2UI synthetic context invisible in the chat bubble stream.
      const internal = msg.metadata?.internal === true || msg.description?.startsWith("agent-browser-");
      if (!internal && msg.description) {
        out.push({
          info: { id: msg.id, sessionID, role: "assistant", v2Type: "synthetic", parentID: lastUserId, time: msg.time, metadata: msg.metadata },
          parts: [{ id: `${msg.id}:synthetic`, sessionID, messageID: msg.id, type: "text", text: msg.description, synthetic: true }],
        });
      }
      continue;
    }

    if (msg.type === "idle") {
      // Attach authoritative v2 turn-settlement marker to the preceding visible message without inserting a dummy card.
      const prev = out.at(-1);
      if (prev) {
        prev.info = {
          ...prev.info,
          turnIdle: {
            outcome: typeof msg.outcome === "string" ? msg.outcome : "succeeded",
            at: typeof msg.time?.created === "number" ? msg.time.created : Date.now(),
          },
        };
      }
    }
  }
  return out;
}

/** Converts v2 `/api/provider`, `/api/model`, `/api/model/default` into the unified ProviderCatalog shape. */
export function normalizeProviderCatalog(
  providers: V2ProviderInfo[],
  models: V2ModelInfo[],
  defaultModel?: V2ModelInfo | null,
): ProviderCatalog {
  const byProvider = new Map<string, { id: string; name: string; source: "config"; env: string[]; options: Record<string, unknown>; models: Record<string, any> }>();
  const disabledProviders = new Set<string>();
  for (const p of providers) {
    if (p.activation === "disabled") {
      disabledProviders.add(p.id);
      continue;
    }
    byProvider.set(p.id, { id: p.id, name: p.name || p.id, source: "config", env: [], options: {}, models: {} });
  }
  for (const m of models) {
    if (m.enabled === false || m.status === "deprecated" || disabledProviders.has(m.providerID)) continue;
    let entry = byProvider.get(m.providerID);
    if (!entry) {
      entry = { id: m.providerID, name: m.providerID, source: "config", env: [], options: {}, models: {} };
      byProvider.set(m.providerID, entry);
    }
    const input = new Set((m.capabilities?.input ?? []).map(s => s.toLowerCase()));
    const output = new Set((m.capabilities?.output ?? []).map(s => s.toLowerCase()));
    const variants: Record<string, Record<string, unknown>> = {};
    for (const v of m.variants ?? []) {
      if (typeof v?.id === "string" && v.id) variants[v.id] = v.settings ?? {};
    }
    const modelId = m.modelID || m.id;
    entry.models[modelId] = {
      id: modelId,
      providerID: m.providerID,
      name: m.name || modelId,
      family: m.family,
      status: m.status,
      limit: m.limit,
      variants: Object.keys(variants).length ? variants : undefined,
      capabilities: {
        temperature: m.capabilities?.temperature ?? true,
        reasoning: (m.variants?.length ?? 0) > 0,
        attachment: input.has("image") || input.has("pdf") || input.has("audio") || input.has("file"),
        toolcall: m.capabilities?.tools === true,
        input: {
          text: input.has("text") || input.size === 0,
          audio: input.has("audio"),
          image: input.has("image"),
          video: input.has("video"),
          pdf: input.has("pdf"),
        },
        output: {
          text: output.has("text") || output.size === 0,
          audio: output.has("audio"),
          image: output.has("image"),
          video: output.has("video"),
          pdf: output.has("pdf"),
        },
        interleaved: false,
      },
      api: { id: modelId, url: "", npm: typeof (m as Data).package === "string" ? String((m as Data).package) : "" },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      options: {},
      headers: {},
      release_date: (() => {
        if (!m.time?.released) return "";
        const d = new Date(m.time.released);
        return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : "";
      })(),
    };
  }
  const all = [...byProvider.values()].filter(p => Object.keys(p.models).length > 0);
  const connected = all.map(p => p.id);
  const def: Record<string, string> = {};
  const preferred = defaultModel?.modelID || defaultModel?.id;
  if (defaultModel?.providerID && preferred && Object.hasOwn(byProvider.get(defaultModel.providerID)?.models ?? {}, preferred)) {
    def[defaultModel.providerID] = preferred;
  }
  return { all: all as ProviderCatalog["all"], connected, default: def };
}

export function normalizeMcpList(servers: V2McpServer[]): Data {
  const map: Data = {};
  for (const server of servers ?? []) {
    if (typeof server?.name === "string") {
      map[server.name] = { ...(server.status ?? {}), ...(server.title ? { title: server.title } : {}) };
    }
  }
  return map;
}

export function normalizePermission(item: V2PermissionRequest | Data): Data {
  const rec = item as Data;
  return {
    ...rec,
    permission: rec.permission ?? rec.action ?? "",
    patterns: Array.isArray(rec.patterns) ? rec.patterns : Array.isArray(rec.resources) ? rec.resources : [],
    always: Array.isArray(rec.always) ? rec.always : Array.isArray(rec.save) ? rec.save : [],
  };
}

export function normalizeForm(form: V2FormInfo | Data): Data {
  return {
    ...form,
    kind: "form",
  };
}

export function normalizeV2Event(raw: V2Event): NormalizedEvent {
  return {
    id: raw.id,
    type: raw.type,
    properties: (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? raw.data : {}) as Record<string, unknown>,
    ...(raw.created !== undefined ? { created: raw.created } : {}),
    ...(raw.durable ? { durable: raw.durable } : {}),
    ...(raw.location ? { location: raw.location } : {}),
  };
}
