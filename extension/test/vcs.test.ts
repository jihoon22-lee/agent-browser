import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createAgentClient } from "../src/agents/factory";
import { VcsBadge } from "../src/sidepanel/VcsBadge";

const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("VCS reads", () => {
  it("v2 takes the current branch only, never the default one in its place", async () => {
    const client = createAgentClient({ baseUrl: "http://127.0.0.1:4096", directory: "/repo", apiVersion: "v2", capabilities: { vcs: true } }, async input =>
      String(input).includes("/api/vcs/status") ? json({ data: [] }) : json({ data: { provider: "git", branch: { default: "main" } } }));
    expect(await client.getVcsInfo!()).toBeNull();
  });
});

describe("VCS badge", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it("shows the branch with the change count and names the default branch in its title", async () => {
    await act(async () => root.render(createElement(VcsBadge, { vcs: { branch: "feat/x", defaultBranch: "main", status: [{ path: "a" }, { path: "b" }] } })));
    const pill = host.querySelector(".vcs-pill")!;
    expect(pill.textContent).toBe("feat/x · 2");
    expect(pill.getAttribute("title")).toBe("Git 브랜치: feat/x (기본 브랜치: main) · 변경 2개");
  });

  it("is absent without a branch", async () => {
    await act(async () => root.render(createElement(VcsBadge, { vcs: null })));
    expect(host.querySelector(".vcs-pill")).toBeNull();
    await act(async () => root.render(createElement(VcsBadge, { vcs: { defaultBranch: "main" } })));
    expect(host.querySelector(".vcs-pill")).toBeNull();
  });
});
