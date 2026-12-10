import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createAgentClient } from "../src/agents/factory";
import { McpServers, mcpRows } from "../src/sidepanel/McpServers";

const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("MCP reconnect requests", () => {
  it("v1 posts /mcp/{name}/connect in the panel's directory", async () => {
    const seen: Array<{ method: string; url: URL }> = [];
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work/한글", apiVersion: "v1" }, async (input, init) => {
      seen.push({ method: init?.method ?? "GET", url: new URL(String(input)) });
      return json(true);
    });
    await client.connectMcp("my server/x");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url.pathname).toBe("/mcp/my%20server%2Fx/connect");
    expect(seen[0]!.url.searchParams.get("directory")).toBe("/work/한글");
  });

  it("v2 posts /api/experimental/mcp/{name}/connect with location[directory] and accepts 204", async () => {
    const seen: Array<{ method: string; url: URL }> = [];
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/work/v2", apiVersion: "v2", capabilities: { vcs: true } }, async (input, init) => {
      seen.push({ method: init?.method ?? "GET", url: new URL(String(input)) });
      return new Response(null, { status: 204 });
    });
    await client.connectMcp("browser");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url.pathname).toBe("/api/experimental/mcp/browser/connect");
    expect(seen[0]!.url.searchParams.get("location[directory]")).toBe("/work/v2");
  });

  it("an unknown server is reported, not swallowed", async () => {
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { vcs: true } }, async () =>
      json({ _tag: "McpServerNotFoundError", name: "gone", message: "MCP server not found: gone" }, 404));
    await expect(client.connectMcp("gone")).rejects.toThrow(/404/);
  });
});

describe("MCP status rows", () => {
  it("labels every measured status in Korean, sorts by name and keeps unknown states visible", () => {
    const rows = mcpRows({
      zeta: { status: "failed", error: "spawn ENOENT" },
      browser: { status: "connected" },
      wait: { status: "pending" },
      off: { status: "disabled" },
      oauth: { status: "needs_auth" },
      reg: { status: "needs_client_registration", error: "registration required" },
      odd: { status: "sleeping" },
    });
    expect(rows.map(row => [row.name, row.label])).toEqual([
      ["browser", "연결됨"],
      ["oauth", "인증 필요"],
      ["odd", "알 수 없는 상태 (sleeping)"],
      ["off", "사용 안 함"],
      ["reg", "클라이언트 등록 필요"],
      ["wait", "연결 중"],
      ["zeta", "실패"],
    ]);
    expect(rows.find(row => row.name === "zeta")!.error).toBe("spawn ENOENT");
  });

  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const row = (name: string) => [...host.querySelectorAll<HTMLLIElement>("li.mcp-row")].find(item => item.querySelector(".mcp-name")?.textContent === name)!;
  const buttonIn = (element: Element, text: string) => [...element.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === text);

  it("reconnects a failed server at once, asks first for a connected one and offers nothing for a disabled one", async () => {
    const onReconnect = vi.fn(async () => {});
    const servers = { browser: { status: "connected" }, broken: { status: "failed", error: "process exited" }, off: { status: "disabled" } };
    await act(async () => root.render(createElement(McpServers, { servers, toolsChanged: {}, onReconnect })));
    expect(row("broken").textContent).toContain("process exited");
    await act(async () => buttonIn(row("broken"), "다시 연결")!.click());
    expect(onReconnect).toHaveBeenCalledWith("broken");
    expect(buttonIn(row("off"), "다시 연결")).toBeUndefined();
    expect(row("off").textContent).toContain("설정에서 꺼져 있습니다");
    await act(async () => buttonIn(row("browser"), "다시 연결")!.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(row("browser").textContent).toContain("프로세스를 다시 시작");
    await act(async () => buttonIn(row("browser"), "취소")!.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
    await act(async () => buttonIn(row("browser"), "다시 연결")!.click());
    await act(async () => buttonIn(row("browser"), "다시 시작")!.click());
    expect(onReconnect).toHaveBeenLastCalledWith("browser");
  });

  it("shows a failed reconnect in its row and when the server last changed its tools", async () => {
    const onReconnect = vi.fn(async () => { throw new Error("OpenCode HTTP 404: MCP server not found"); });
    const changedAt = new Date(2026, 11, 11, 9, 5, 7).getTime();
    await act(async () => root.render(createElement(McpServers, { servers: { broken: { status: "failed" } }, toolsChanged: { broken: changedAt }, onReconnect })));
    expect(row("broken").textContent).toContain("도구 목록 갱신");
    await act(async () => buttonIn(row("broken"), "다시 연결")!.click());
    expect(row("broken").querySelector("[role=alert]")?.textContent).toContain("다시 연결하지 못했습니다");
    expect(row("broken").querySelector("[role=alert]")?.textContent).toContain("404");
  });

  it("forgets a failed reconnect and an open confirmation when the connection changes (another folder or profile)", async () => {
    let fail = true;
    const onReconnect = vi.fn(async () => { if (fail) throw new Error("old folder failure"); });
    const servers = { broken: { status: "failed" }, browser: { status: "connected" } };
    const draw = (revision: number) => act(async () => root.render(createElement(McpServers, { servers, toolsChanged: {}, onReconnect, revision })));
    await draw(1);
    await act(async () => buttonIn(row("broken"), "다시 연결")!.click());
    await act(async () => buttonIn(row("browser"), "다시 연결")!.click());
    expect(row("broken").querySelector("[role=alert]")?.textContent).toContain("old folder failure");
    expect(row("browser").textContent).toContain("프로세스를 다시 시작");
    // A same-named server in the new folder starts clean.
    await draw(2);
    expect(row("broken").querySelector("[role=alert]")).toBeNull();
    expect(row("browser").textContent).not.toContain("프로세스를 다시 시작");
    // A reconnect from the old connection that fails late is not shown under the new one.
    let reject!: (error: Error) => void;
    onReconnect.mockImplementationOnce(() => new Promise<void>((_, no) => { reject = no; }));
    await act(async () => buttonIn(row("broken"), "다시 연결")!.click());
    await draw(3);
    await act(async () => reject(new Error("late failure")));
    expect(row("broken").querySelector("[role=alert]")).toBeNull();
    expect(buttonIn(row("broken"), "다시 연결")!.disabled).toBe(false);
    fail = false;
  });

  it("says when no server is registered", async () => {
    await act(async () => root.render(createElement(McpServers, { servers: {}, toolsChanged: {}, onReconnect: async () => {} })));
    expect(host.textContent).toContain("등록된 MCP 서버가 없습니다");
  });
});
