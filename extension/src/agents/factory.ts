import { StdioClient } from "./stdio";
import { OpenCodeV2Adapter } from "./opencode-v2/client";
import type { AgentClient, AgentConnection } from "./types";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function createAgentClient(
  connection: AgentConnection,
  fetcher?: Fetch,
  options?: { retryDelayMs?: number; connectTimeoutMs?: number },
): AgentClient {
  if (connection.harness === "pi" || connection.harness === "omp") return new StdioClient(connection);
  if ((connection.apiVersion as string | undefined) === "v1") {
    throw new Error("OpenCode v1은 지원이 종료되었습니다. OpenCode v2.2 이상으로 업데이트하세요.");
  }
  return new OpenCodeV2Adapter(connection, fetcher, options);
}
