export class OpenCodeApiError extends Error {
  constructor(readonly status: number, readonly details: unknown) {
    const data = details && typeof details === "object" ? details as Record<string, unknown> : {};
    const nested = data.data && typeof data.data === "object" ? data.data as Record<string, unknown> : {};
    const text = typeof data.message === "string"
      ? data.message
      : typeof nested.message === "string"
        ? nested.message
        : typeof details === "string"
          ? details
          : "OpenCode 요청을 완료하지 못했습니다.";
    super(`OpenCode HTTP ${status}: ${text.slice(0, 1000)}`);
    this.name = "OpenCodeApiError";
  }
}
