import { describe, expect, it } from "vitest";
import { OpenCodeApiError } from "../src/agents/errors";
import { createAgentClient } from "../src/agents/factory";
import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import { StdioClient } from "../src/agents/stdio";

describe("OpenCode API errors and agent factory", () => {
  it("formats structured OpenCode HTTP errors from nested or top-level messages", () => {
    const nested = new OpenCodeApiError(404, { data: { message: "Already answered" } });
    expect(nested.status).toBe(404);
    expect(nested.message).toContain("OpenCode HTTP 404: Already answered");
    const direct = new OpenCodeApiError(403, { message: "세션 권한 없음" });
    expect(direct.message).toContain("세션 권한 없음");
    const fallback = new OpenCodeApiError(500, {});
    expect(fallback.message).toContain("OpenCode HTTP 500:");
  });

  it("creates OpenCodeV2Adapter for OpenCode, StdioClient for Pi/OMP, and rejects legacy v1", () => {
    const v2 = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work", apiVersion: "v2" });
    expect(v2).toBeInstanceOf(OpenCodeV2Adapter);
    const pi = createAgentClient({
      harness: "pi",
      profileId: "p1",
      instance: "inst",
      rpc: async () => ({}),
      baseUrl: "",
      directory: "/work",
    });
    expect(pi).toBeInstanceOf(StdioClient);
    expect(() =>
      createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work", apiVersion: "v1" as unknown as "v2" }),
    ).toThrow(/OpenCode v1.*v2\.2/);
  });
});
