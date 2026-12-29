import { expect, test } from "@playwright/test";
import { mkdir, writeFile, readdir, readFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT, startWorld, type World } from "./harness";

// Portable CI coverage of the Bridge pipes and real worker-to-MCP connection.
// Native release checks (native-harness.config.ts) exercise the installed CLIs.
async function fixture(world: World, harness: "pi" | "omp", fault = "none") {
  const windows = process.platform === "win32";
  const executable = join(world.bridge.home, harness + (windows ? ".cmd" : ".sh"));
  const directory = join(world.bridge.home, "test project");
  await mkdir(directory);
  const wrapper = windows
    ? '@echo off\r\n"%FIXTURE_NODE%" "%FIXTURE_WORKER%" %*\r\n'
    : '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_WORKER" "$@"\n';
  await writeFile(executable, wrapper, { mode: 0o700 });
  const profile = {
    id: "stdio-" + harness,
    kind: "windows",
    name: harness,
    harness,
    directory,
    executable,
    env: {
      FIXTURE_NODE: process.execPath,
      FIXTURE_WORKER: join(ROOT, "tests", "fixtures", "stdio-cli.mjs"),
      FIXTURE_CLI: harness,
      FIXTURE_FAULT: fault,
    },
  };
  await world.admin("profile.save", { profile, makeDefault: true });
  const info = await world.admin("runtime.ensure", { profileId: profile.id });
  expect(info.state, info.error).toBe("ready");
  expect(info.harness).toBe(harness);
  expect(info.baseUrl).toBeUndefined();
  const panel = await world.context.newPage();
  await panel.goto("chrome-extension://" + world.extensionId + "/" + world.manifest.side_panel.default_path);
  return { directory, scope: { profileId: profile.id, instance: info.instance }, panel };
}

for (const name of ["pi", "omp"] as const) {
  test("stdio " + name + " flows through the panel, session-specific proxy and live Chrome tab", async () => {
    const world = await startWorld();
    try {
      const { scope, panel, directory } = await fixture(world, name, "rename");
      const page = await world.open("quality.html");
      const catalog = await world.admin("agent.catalog", scope);
      expect(catalog.models[0].modelID).toBe("fixture");
      expect(JSON.stringify(catalog)).not.toContain("private-fixture");
      await expect(
        world.admin("agent.create", { ...scope, model: { providerID: "demo", modelID: "absent" } }),
      ).rejects.toThrow();
      expect(await world.admin("agent.sessions", scope)).toEqual([]);
      await panel.getByRole("tab", { name: "세션", exact: true }).click();
      await panel.getByRole("button", { name: "새 세션", exact: true }).click();
      await panel.getByRole("textbox", { name: "메시지", exact: true }).fill("이름 칸을 채워줘");
      await panel.evaluate(() => {
        const host = globalThis as any;
        host.chrome.storage.onChanged.addListener((changes: any, area: string) => {
          const saved = changes.panelBrowserRequest?.newValue;
          if (area === "local" && saved) host.submittedInstance = saved.instance;
        });
      });
      await page.bringToFront();
      await panel
        .getByRole("button", { name: "보내기", exact: true })
        .evaluate((b: HTMLButtonElement) => b.click());
      // Hold the reply while the profile is edited through the real Options page.
      await expect.poll(() => readFile(join(directory,"turn-active"),"utf8").catch(()=>"")).toBe("test");
      const lease = () => panel.evaluate(async() => (await (globalThis as any).chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest);
      const activeRequest = await lease();
      expect(activeRequest.instance).toBe(scope.instance);
      await world.adminPage.reload();
      await world.adminPage.getByRole("button",{name:"편집",exact:true}).click();
      await world.adminPage.getByLabel("이름",{exact:true}).fill("Live "+name);
      await world.adminPage.getByRole("button",{name:"프로필 저장",exact:true}).click();
      await expect(world.adminPage.locator(".profiles strong")).toHaveText("Live "+name);
      expect(await lease()).toEqual(activeRequest);
      expect((await world.admin("runtime.status",{profileId:scope.profileId})).instance).toBe(scope.instance);
      await expect(world.admin("profile.updateMetadata",{profileId:scope.profileId,name:"wrong",executable:"other"})).rejects.toThrow();
      await writeFile(join(directory,"turn-continue"),"test");
      await expect(page.locator("#name")).toHaveValue("도구 호출 성공");
      await expect(panel.locator(".turn.assistant")).toContainText("입력 확인 완료");
      const sessionId = (await world.admin("agent.sessions", scope))[0].id;
      const active = { ...scope, sessionId };
      const history = await world.admin("agent.messages", active);
      expect(history[0].parts[0].text).toBe("이름 칸을 채워줘");
      expect(history[1].info.error).toBeUndefined();
      const messageID = history[0].info.id;
      expect((await world.admin("agent.state", { ...active, messageID })).delivery).toBe("completed");
      await expect
        .poll(
          async () =>
            (
              await world.adminPage.evaluate(() =>
                (globalThis as any).chrome.storage.local.get("panelBrowserRequest"),
              )
            ).panelBrowserRequest,
        )
        .toBeUndefined();
      expect(await panel.evaluate(() => (globalThis as any).submittedInstance)).toBe(scope.instance);
      // Removal by a second panel must clear this panel's stale selection.
      await world.admin("agent.remove", active);
      expect(await world.admin("agent.sessions", scope)).toEqual([]);
      const key = "recentSession:" + scope.profileId;
      await expect
        .poll(
          async () =>
            panel.evaluate(async (key) => (await (globalThis as any).chrome.storage.local.get(key))[key], key),
          { timeout: 4500 },
        )
        .toBe("");
      await expect(panel.locator("body")).not.toContainText("이 프로필에서 대화를 찾지 못했습니다");
      await panel.getByRole("tab", { name: "세션", exact: true }).click();
      await panel.getByRole("button", { name: "새 세션", exact: true }).click();
      await expect(panel.getByRole("textbox", { name: "메시지", exact: true })).toBeEditable();
      await panel.close();
      await world.admin("runtime.stop", { profileId: scope.profileId });
      await expect(world.admin("agent.state", active)).rejects.toThrow();
    } finally {
      await world.admin("runtime.stop", { profileId: "stdio-" + name }).catch(() => {});
      await world.stop();
    }
  });
}

for (const name of ["pi", "omp"] as const) {
  test("stdio " + name + " preserves edits and cleans only unmodified, owned overlays after a crash", async () => {
    const world = await startWorld();
    const profileId = "stdio-" + name;
    try {
      const { scope, panel } = await fixture(world, name);
      await panel.close();
      const parent = join(world.bridge.home, "agents");
      const roots = (await readdir(parent, { withFileTypes: true })).filter((e) => e.isDirectory());
      expect(roots).toHaveLength(1);
      const root = join(parent, roots[0].name);
      const ext = name === "pi" ? ".mjs" : ".yml";
      const edited = scope.instance + ext,
        abandoned = "ag_" + "a".repeat(32) + ext;
      const data = await readFile(join(root, edited));
      if (name === "omp") {
        // OMP groups large MCP servers by default. Browser calls must remain
        // individually named, as in the real-harness browser_tabs tests.
        const mcp = data.toString("utf8").split(/^mcp:\s*$/m)[1]?.split(/^[^\s#]/m)[0];
        expect(mcp).toMatch(/^  namespaceThreshold: 0$/m);
      }
      await appendFile(join(root, edited), "\n# user changed this\n");
      await writeFile(join(root, abandoned), data);
      await writeFile(join(root, "ag_notes" + ext), data);
      await world.admin("runtime.stop", { profileId });
      await world.admin("runtime.ensure", { profileId });
      await world.admin("runtime.stop", { profileId });
      const files = (await readdir(root)).filter((e) => e.endsWith(ext));
      expect(files.sort()).toEqual([edited, "ag_notes" + ext].sort());
      expect(await readFile(join(root, edited), "utf8")).toContain("user changed this");
    } finally {
      await world.admin("runtime.stop", { profileId }).catch(() => {});
      await world.stop();
    }
  });
}

const fixtureModel = { providerID: "demo", modelID: "fixture" };
for (const name of ["pi", "omp"] as const) {
  test("stdio " + name + " reconnects the conversation when only its MCP proxy exits", async () => {
    const world = await startWorld();
    try {
      const { scope, panel } = await fixture(world, name, "lost-proxy");
      await panel.close();
      const { id: sessionId } = await world.admin("agent.create", { ...scope, model: fixtureModel });
      await expect.poll(async () => (await world.admin("agent.state", scope)).mcp).toBe(false);
      await world.admin("agent.select", { ...scope, sessionId, model: fixtureModel });
      expect((await world.admin("agent.state", scope)).mcp).toBe(true);
      expect((await world.admin("agent.sessions", scope)).map((s: any) => s.id)).toEqual([sessionId]);
    } finally {
      await world.admin("runtime.stop", { profileId: "stdio-" + name }).catch(() => {});
      await world.stop();
    }
  });
}

test("stdio omp retires a session without an acknowledged cancellation before reuse", async () => {
  const world = await startWorld();
  try {
    const { scope, panel, directory } = await fixture(world, "omp", "missing-cancel");
    const { id: sessionId } = await world.admin("agent.create", scope);
    const active = { ...scope, sessionId };
    const page = await world.open("quality.html");
    const lease = {
      ...active,
      directory,
      requestId: crypto.randomUUID(),
      messageId: "msg_" + crypto.randomUUID(),
    };
    const target = { tabId: await world.tabId(page), windowId: 1 };
    const prepared = await panel.evaluate(
      (args) => (globalThis as any).chrome.runtime.sendMessage({ kind: "request-prepare", ...args }),
      { lease, target },
    );
    expect(prepared.ok).toBe(true);
    const prompt = {
      ...active,
      requestId: lease.requestId,
      messageID: lease.messageId,
      text: "Test cancellation",
    };
    await world.admin("agent.send", prompt);
    expect((await world.admin("agent.cancel", active)).cancelled).toBe(true);
    await expect
      .poll(async () => (await world.admin("agent.state", prompt)).delivery, { timeout: 16000 })
      .toBe("interrupted");
    await world.admin("agent.select", { ...active, model: fixtureModel });
    expect((await world.admin("agent.state", scope)).mcp).toBe(true);
    expect((await world.admin("agent.messages", active)).at(-1).info.error).toBeDefined();
    await expect(world.admin("agent.send", prompt)).rejects.toThrow();
  } finally {
    await world.admin("runtime.stop", { profileId: "stdio-omp" }).catch(() => {});
    await world.stop();
  }
});

for (const name of ["pi", "omp"] as const) {
  test("stdio " + name + " recovers a missing first MCP link before any send", async () => {
    const world = await startWorld();
    try {
      const { scope, panel } = await fixture(world, name, "first-proxy");
      expect((await world.admin("agent.state", scope)).mcp).toBe(true);
      expect(await world.admin("agent.sessions", scope)).toEqual([]);
      await panel.close();
    } finally {
      await world.admin("runtime.stop", { profileId: "stdio-" + name }).catch(() => {});
      await world.stop();
    }
  });
}
