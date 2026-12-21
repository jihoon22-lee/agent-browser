import { StdioClient } from "./stdio";
import { OpenCodeV1Adapter } from "./opencode-v1/adapter";
import { OpenCodeV2Adapter } from "./opencode-v2/client";
import type { AgentClient, AgentConnection } from "./types";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function createAgentClient(
  connection: AgentConnection,
  fetcher?: Fetch,
  options?: { retryDelayMs?: number; connectTimeoutMs?: number },
): AgentClient {
  if (connection.harness === "pi" || connection.harness === "omp") return new StdioClient(connection);
  if (connection.apiVersion === "v2") {
    return new OpenCodeV2Adapter(connection, fetcher, options);
  }
  return new OpenCodeV1Adapter(connection, fetcher, options);
}
