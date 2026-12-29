import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { ROOT, type World } from "./harness";
import type { ToolOutcome } from "./mcp-driver";

export const linux = (path: string) => "/mnt/" + path[0].toLowerCase() + path.slice(2).replaceAll("\\", "/");
type RecordLine = {
  id: number;
  usage: { prompt_tokens: number; completion_tokens: number };
  image: boolean;
  model: string;
  port: number;
  tools: string[];
  result?: ToolOutcome;
  request?: string;
  unparsed?: string;
};
export async function setupHarness(
  world: World,
  name: string,
  wsl: boolean,
  flags: { question?: boolean; selection?: boolean } = {},
) {
  const profileId = name + (wsl ? "-wsl" : "-win"),
    distribution = process.env.AB_DISTRO || "Ubuntu";
  const executable = process.env[(wsl ? "AB_WSL_" : "AB_WIN_") + name.toUpperCase()];
  if (!executable) throw Error("Set a test-only " + profileId + " executable");
  const model = join(ROOT, "tests", "fixtures", "harness-model.mjs");
  const proc = wsl
    ? spawn(
        join(process.env.SystemRoot!, "System32", "wsl.exe"),
        ["--distribution", distribution, "--exec", "/usr/bin/node", linux(model)],
        { windowsHide: true },
      )
    : spawn(process.execPath, [model], { windowsHide: true });
  proc.stderr.on("data", (data) => console.warn("Fixture:", data.toString().slice(0, 250)));
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const next = async (timeout = 60_000): Promise<RecordLine> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        lines.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("Timed out waiting for synthetic completion")), timeout);
        }),
      ]);
      if (answer.done) throw Error("Fixture exited");
      return JSON.parse(answer.value);
    } finally {
      clearTimeout(timer);
    }
  };
  const send = (id: number, reply: object) => proc.stdin.write(JSON.stringify({ id, ...reply }) + "\n");
  const close = async () => {
    await world.admin("runtime.stop", { profileId }).catch(() => {});
    proc.stdin.end();
    if (proc.exitCode === null)
      await Promise.race([once(proc, "exit"), new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (proc.exitCode === null) proc.kill();
  };
  try {
    const { port, usage } = await next();
    const baseURL = "http://127.0.0.1:" + port + "/v1";
    const dir = join(world.bridge.home, "fixture-" + profileId);
    const path = (sub: string) => (wsl ? linux : (s: string) => s)(join(dir, sub));
    for (const sub of ["agent", "project", "data", "config", "state", "cache", "managed"])
      await mkdir(join(dir, sub), { recursive: true });
    const env: Record<string, string> = {
      HOME: path(""),
      XDG_DATA_HOME: path("data"),
      XDG_CACHE_HOME: path("cache"),
      XDG_CONFIG_HOME: path("config"),
      XDG_STATE_HOME: path("state"),
      NO_PROXY: "127.0.0.1,localhost",
    };
    if (!wsl) Object.assign(env, { USERPROFILE: path(""), APPDATA: path("config"), LOCALAPPDATA: path("data") });
    const save = (file: string, data: unknown) => writeFile(join(dir, file), JSON.stringify(data));
    if (name === "opencode") {
      const profile = {
        model: "fixture/fixture",
        default_agent: "build",
        plugins: [],
        lsp: false,
        formatter: false,
        update: false,
        share: "disabled",
        snapshots: { enabled: false },
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "browser_*", resource: "*", effect: "allow" },
        ],
        providers: {
          fixture: {
            package: "@ai-sdk/openai-compatible",
            name: "Fixture",
            env: ["FIXTURE_API_KEY"],
            settings: { baseURL },
            models: { fixture: { name: "Fixture", type: "chat", limit: { context: 128000, output: 4096 } } },
          },
        },
        agents: Object.fromEntries(
          ["build", "plan", "title", "summary", "compaction"].map((key) => [key, { model: "fixture/fixture" }]),
        ),
      };
      await save("opencode.json", profile);
      Object.assign(env, {
        FIXTURE_API_KEY: "synthetic",
        OPENCODE_CONFIG: path("opencode.json"),
        OPENCODE_CONFIG_CONTENT: JSON.stringify(profile),
        OPENCODE_CONFIG_DIR: path("config"),
        OPENCODE_TEST_HOME: path(""),
        OPENCODE_TEST_MANAGED_CONFIG_DIR: path("managed"),
        OPENCODE_DISABLE_MODELS_FETCH: "true",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
      });
    } else {
      env.PI_CODING_AGENT_DIR = path("agent");
      const models = {
        providers: {
          fixture: {
            baseUrl: baseURL,
            api: "openai-completions",
            apiKey: "synthetic",
            models: [
              {
                id: "fixture",
                name: "Fixture",
                reasoning: true,
                contextWindow: 128000,
                maxTokens: 4096,
                input: ["text", "image"],
              },
            ],
          },
        },
      };
      if (flags.selection)
        models.providers.fixture.models.push({
          ...models.providers.fixture.models[0],
          name: "Second",
          id: "second",
        });
      await save("agent/models." + (name === "pi" ? "json" : "yml"), models);
      if (name === "pi" && flags.question) {
        await mkdir(join(dir, "agent", "extensions"), { recursive: true });
        await copyFile(
          join(ROOT, "tests", "fixtures", "pi-question.mjs"),
          join(dir, "agent", "extensions", "question.ts"),
        );
      }
      if (name === "pi")
        await save("agent/settings.json", { defaultProvider: "fixture", defaultModel: "fixture" });
    }
    await world.admin("profile.save", {
      profile: {
        id: profileId,
        name: profileId,
        harness: name,
        kind: wsl ? "wsl" : "windows",
        directory: path("project"),
        executable,
        ...(wsl ? { distribution } : {}),
        env,
      },
      makeDefault: true,
    });
    const begin = performance.now();
    const info = await world.admin("runtime.ensure", { profileId });
    expect(info.state, info.error).toBe("ready");
    const startupMs = Math.round(performance.now() - begin);
    console.log("Harness connected", profileId, info.version, startupMs, "ms");
    await world.adminPage.evaluate(
      (profileId) => (globalThis as any).chrome.storage.local.set({ lastProfileId: profileId }),
      profileId,
    );
    world.context.setDefaultTimeout(20_000);
    world.context.setDefaultNavigationTimeout(25_000);
    const panel = await world.context.newPage();
    panel.on("pageerror", (error) => console.warn("Fixture panel error", error.name, error.message.slice(0, 160)));
    panel.on("crash", () => console.warn("Fixture panel crashed"));
    await panel.setViewportSize({ width: 430, height: 900 });
    await panel.goto("chrome-extension://" + world.extensionId + "/" + world.manifest.side_panel.default_path);
    return {
      panel,
      profileId,
      info,
      close,
      next,
      send,
      startupMs,
      usage,
      home: world.bridge.home,
      distribution,
      executable,
      wsl,
      work: path("project"),
      dir,
    };
  } catch (e) {
    await close();
    throw e;
  }
}

export type Harness = Awaited<ReturnType<typeof setupHarness>>;

export async function startTurn(
  h: Harness,
  fixture: Page,
  prompt: string,
  attachment?: { name: string; mimeType: string; buffer: Buffer },
) {
  const { panel } = h;
  await panel.getByRole("tab", { name: "세션", exact: true }).click();
  // The panel verifies the managed WSL runtime independently of the initial
  // startup check. Wait for its ready state before issuing the first click.
  if (h.wsl && h.info.apiVersion === "v2")
    await expect(panel.getByRole("button", { name: "새 세션", exact: true })).toBeEnabled({ timeout: 120_000 });
  await panel.getByRole("button", { name: "새 세션", exact: true }).click();
  const input = panel.getByRole("textbox", { name: "메시지", exact: true });
  const marker = "AB-FIXTURE-" + randomUUID();
  await input.fill(marker + " " + prompt, { timeout: 60_000 });
  if (attachment) {
    await panel.locator('input[type="file"][multiple]').setInputFiles(attachment);
    await expect(panel.locator(".attachments")).toContainText(attachment.name);
  }
  await fixture.bringToFront();
  // Dispatch without bringing the extension document to the foreground.
  await panel.getByRole("button", { name: "보내기", exact: true }).evaluate((b: HTMLButtonElement) => b.click());
  const sent = performance.now();
  const visible = process.env.AB_SEEDS
    ? panel
        .locator(".turn.assistant")
        .first()
        .waitFor({ state: "visible", timeout: 30000 })
        .then(
          () => Math.round(performance.now() - sent),
          () => null,
        )
    : Promise.resolve(null);
  let current = await h.next();
  const firstMs = performance.now() - sent,
    roundTrips: number[] = [];
  const invoke = async (name: string, args: Record<string, unknown>) => {
    expect(current.request).toBe(marker);
    const tools = current.tools.filter((n) => n === name || n.endsWith("_" + name));
    expect(tools, "Tool not uniquely callable: " + name + " among " + current.tools.join(", ")).toHaveLength(1);
    const at = performance.now();
    h.send(current.id, { name: tools[0], args });
    current = await h.next();
    roundTrips.push(performance.now() - at);
    return current;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    await invoke(name, args);
    if (!current.result) throw Error(name + " missing result: " + (current.unparsed ?? ""));
    return current.result;
  };
  const finish = async (text: string) => {
    h.send(current.id, { text });
    await expect(panel.locator(".turn.assistant").getByText(text, { exact: false }).last()).toBeVisible();
  };
  return { call, invoke, finish, firstMs, visible, roundTrips, tools: current.tools };
}

export async function diagnose(h?: Harness) {
  if (!h || h.panel.isClosed()) return;
  // Diagnostic reads must never replace the original test failure.
  const excerpt = await h.panel
    .locator("body")
    .innerText({ timeout: 2500 })
    .catch(() => "Panel did not respond");
  console.warn("Synthetic panel state", excerpt.slice(-650));
}
