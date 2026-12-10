import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import { OpenCodeApiError } from "../src/agents/opencode-v1/client";
import { createAgentClient } from "../src/agents/factory";

const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const spec = (paths: string[]) => json({ paths: Object.fromEntries(paths.map(path => [path, {}])) });

describe("v2 file writing for saved commands and skills", () => {
  it("reads fsWrite from the spec with the other panel keys, while any of them is still unknown", async () => {
    const seen: string[] = [];
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { vcs: true, automation: true } }, async input => {
      seen.push(new URL(String(input)).pathname);
      return spec(["/api/experimental/automation", "/api/experimental/fs/write"]);
    });
    expect(await api.detectPanelCapabilities()).toEqual({ vcs: true, automation: true, fsWrite: true });
    await api.detectPanelCapabilities();
    expect(seen).toEqual(["/openapi.json"]);
    const without = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { vcs: true } }, async () => spec(["/api/vcs"]));
    expect(await without.detectPanelCapabilities()).toMatchObject({ automation: false, fsWrite: false });
  });

  it("writes the exact UTF-8 bytes as application/octet-stream in the panel's folder and returns the server's path", async () => {
    let request: { url: URL; init: RequestInit } | undefined;
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "C:\\work\\앱", apiVersion: "v2", password: "pw" }, async (input, init) => {
      request = { url: new URL(String(input)), init: init! };
      return json({ location: { directory: "C:\\work\\앱" }, data: { path: "C:\\work\\앱\\.opencode\\command\\weekly.md" } });
    });
    const content = "---\ndescription: \"주간 보고\"\n---\n이번 주 정리 $ARGUMENTS\n";
    expect(await api.writeProjectFile(".opencode/command/weekly.md", content)).toEqual({ path: "C:\\work\\앱\\.opencode\\command\\weekly.md" });
    expect(request!.init.method).toBe("POST");
    expect(request!.url.pathname).toBe("/api/experimental/fs/write");
    expect([...request!.url.searchParams]).toEqual([["location[directory]", "C:\\work\\앱"], ["path", ".opencode/command/weekly.md"]]);
    const headers = new Headers(request!.init.headers);
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("authorization")).toMatch(/^Basic /);
    expect(request!.init.body).toEqual(new TextEncoder().encode(content));
    expect(request!.init.redirect).toBe("error");
  });

  it("reports the server's refusal and never sends a path that is not a plain relative one", async () => {
    const fetcher = vi.fn(async () => json({ _tag: "InvalidRequestError", message: "Unsupported Media Type" }, 415));
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, fetcher);
    await expect(api.writeProjectFile(".opencode/command/a.md", "x")).rejects.toMatchObject({ status: 415 });
    fetcher.mockClear();
    for (const path of ["/etc/passwd", "../outside.md", ".opencode/../../x.md", "C:\\x.md", ".opencode\\command\\a.md", "", "C:/x.md"])
      await expect(api.writeProjectFile(path, "x"), path).rejects.toThrow("상대 경로");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("tells a missing file from a missing folder or another failure", async () => {
    const answers: Response[] = [];
    const seen: URL[] = [];
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, async input => { seen.push(new URL(String(input))); return answers.shift()!; });
    const cancel = vi.fn(async () => {});
    const found = new Response("existing", { status: 200, headers: { "content-type": "text/markdown" } });
    Object.defineProperty(found, "body", { value: { cancel } });
    answers.push(found);
    expect(await api.projectFileExists(".opencode/skill/page-check/SKILL.md")).toBe(true);
    expect(cancel).toHaveBeenCalled();
    expect(seen[0]!.pathname).toBe("/api/fs/read/.opencode/skill/page-check/SKILL.md");
    expect(seen[0]!.searchParams.get("location[directory]")).toBe("/w");
    answers.push(json({ _tag: "FileNotFoundError", path: "/w/.opencode/command/a.md", message: "File not found" }, 404));
    expect(await api.projectFileExists(".opencode/command/a.md")).toBe(false);
    answers.push(json({ _tag: "LocationNotFoundError", location: { directory: "/w" }, message: "Location not found" }, 404));
    await expect(api.projectFileExists(".opencode/command/a.md")).rejects.toBeInstanceOf(OpenCodeApiError);
    answers.push(json({ message: "boom" }, 500));
    await expect(api.projectFileExists(".opencode/command/a.md")).rejects.toMatchObject({ status: 500 });
  });

  it("v1 offers no file writing", () => {
    const v1 = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v1" }, async () => json({}));
    expect(v1.writeProjectFile).toBeUndefined();
    expect(v1.projectFileExists).toBeUndefined();
  });
});
