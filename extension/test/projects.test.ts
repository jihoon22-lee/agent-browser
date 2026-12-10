import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createAgentClient } from "../src/agents/factory";
import type { AgentClient, ProjectInfo } from "../src/agents/types";
import { ProjectList, folderName, sameFolder } from "../src/sidepanel/ProjectList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const time = { created: 1, updated: 1_765_000_000_000 };

describe("project lists", () => {
  it("v1 reads GET /project in the panel's folder, maps worktree and leaves out the non-git global entry", async () => {
    const seen: URL[] = [];
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/repo/a", apiVersion: "v1" }, async input => {
      seen.push(new URL(String(input)));
      return json([
        { id: "p1", worktree: "/repo/a", vcs: "git", name: "앱", time, sandboxes: [] },
        { id: "global", worktree: "/", time, sandboxes: ["/tmp/x"] },
        { id: "p2", worktree: "C:\\work\\b", vcs: "git", time, sandboxes: [] },
        { worktree: "/broken" },
      ]);
    });
    expect(await client.listProjects!()).toEqual([
      { id: "p1", directory: "/repo/a", name: "앱", vcs: "git", updated: time.updated },
      { id: "p2", directory: "C:\\work\\b", vcs: "git", updated: time.updated },
    ]);
    expect(seen.map(url => `${url.pathname}?${url.searchParams}`)).toEqual(["/project?directory=%2Frepo%2Fa"]);
  });

  it("v2 reads GET /api/project without a location and accepts the bare array the spec gives or a data wrapper", async () => {
    const seen: URL[] = [];
    let wrapped = false;
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/repo/v2", apiVersion: "v2", capabilities: { vcs: true } }, async input => {
      seen.push(new URL(String(input)));
      const list = [{ id: "abc123", canonical: "/repo/v2", vcs: "git", time, sandboxes: [] }, { id: "global", canonical: "/", time, sandboxes: [] }];
      return json(wrapped ? { data: list } : list);
    });
    expect(await client.listProjects!()).toEqual([{ id: "abc123", directory: "/repo/v2", vcs: "git", updated: time.updated }]);
    wrapped = true;
    expect(await client.listProjects!()).toHaveLength(1);
    expect(seen.map(url => url.pathname + url.search)).toEqual(["/api/project", "/api/project"]);
  });

  it("compares folders across slash styles, a trailing slash and Windows drive case, and names them by their last part", () => {
    expect(sameFolder("C:\\Work\\App\\", "c:/work/app")).toBe(true);
    expect(sameFolder("/repo/a/", "/repo/a")).toBe(true);
    expect(sameFolder("/repo/A", "/repo/a")).toBe(false);
    expect(folderName("/repo/a/")).toBe("a");
    expect(folderName("C:\\work\\b")).toBe("b");
  });
});

describe("project list panel", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
  const projects: ProjectInfo[] = [
    { id: "p1", directory: "/repo/a", name: "앱", vcs: "git", updated: time.updated },
    { id: "p2", directory: "/repo/b", vcs: "git", updated: time.updated },
  ];
  const render = (api: Partial<AgentClient>, props: Partial<{ currentDirectory: string; busy: boolean; revision: number; onSwitch: (directory: string) => void }> = {}) =>
    act(() => root.render(createElement(ProjectList, { api: api as AgentClient, revision: props.revision ?? 1, currentDirectory: props.currentDirectory ?? "/repo/a", busy: props.busy ?? false, onSwitch: props.onSwitch ?? (() => {}) })));
  const open = async () => { const details = host.querySelector("details")!; details.open = true; details.dispatchEvent(new Event("toggle")); await flush(); };
  const button = (name: string) => [...host.querySelectorAll("button")].find(candidate => candidate.getAttribute("aria-label") === name || candidate.textContent === name);

  it("lists the server's projects when opened, marks the current folder and switches to another one", async () => {
    const listProjects = vi.fn(async () => projects), onSwitch = vi.fn();
    await render({ listProjects }, { onSwitch });
    expect(listProjects).not.toHaveBeenCalled();
    await open();
    expect(listProjects).toHaveBeenCalledTimes(1);
    const rows = [...host.querySelectorAll(".project-row")];
    expect(rows.map(row => row.querySelector(".project-name")?.textContent)).toEqual(["앱", "b"]);
    expect(rows[0]!.textContent).toContain("현재 폴더");
    expect(button("앱 프로젝트로 전환")).toBeUndefined();
    expect(rows[1]!.querySelector(".project-path")?.textContent).toBe("/repo/b");
    await act(async () => { button("b 프로젝트로 전환")!.click(); });
    expect(onSwitch).toHaveBeenCalledWith("/repo/b");
    await act(async () => { button("새로 고침")!.click(); }); await flush();
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it("marks a project that holds the current folder, offers its root, and disables switching while connecting", async () => {
    await render({ listProjects: async () => projects }, { currentDirectory: "/repo/a/packages/web", busy: true });
    await open();
    const first = host.querySelector(".project-row")!;
    expect(first.textContent).toContain("현재 폴더가 이 프로젝트 안에 있습니다");
    expect(button("앱 프로젝트로 전환")!.disabled).toBe(true);
    expect(button("b 프로젝트로 전환")!.disabled).toBe(true);
  });

  it("waits for a connection, then says when the server lists no project or cannot list them", async () => {
    await render({});
    await open();
    expect(host.textContent).toContain("OpenCode에 연결되면 프로젝트 목록을 불러옵니다");
    expect(button("새로 고침")!.disabled).toBe(true);
    await render({ listProjects: async () => [] });
    await open();
    expect(host.textContent).toContain("서버가 알려 준 프로젝트가 없습니다");
    await render({ listProjects: async () => { throw new Error("OpenCode HTTP 500: boom"); } }, { revision: 2 });
    await flush();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("OpenCode HTTP 500: boom");
  });
});
