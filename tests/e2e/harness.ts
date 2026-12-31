import { browserPort, listenLocal } from "../fixtures/loopback.mjs";
import { chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer, connect } from "node:net";
import { mkdir, mkdtemp, readFile, rm, cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { once, EventEmitter } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import { McpDriver, type ToolOutcome } from "./mcp-driver";
import { ROOT, runtimeConfig } from "./runtime";
export { ROOT } from "./runtime";

declare const chrome: any;
type Envelope = { type: string; id?: string; method?: string; params?: any; result?: any; ok?: boolean; event?:string; data?:any };

async function killOwned(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
  try { await exited; } finally { clearTimeout(timer); }
}
async function freePort() {
  const server = createServer();
  const port = await listenLocal(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function tcpReady(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => { socket.destroy(); resolve(false); });
    socket.setTimeout(300, () => { socket.destroy(); resolve(false); });
  });
}

/** Test-only transparent transport relay. It observes commands and can withhold their replies. */
export class ExtensionRelay {
  private server?: WebSocketServer;
  private sockets = new Set<WebSocket>();
  private latest?: WebSocket;
  private events = new EventEmitter();
  private methods = new Map<string, string>();
  private heldMethods = new Set<string>();
  private held = new Map<string, Envelope>();
  private heldRoutes = new Map<string, WebSocket>();
  readonly commands: Envelope[] = [];
  /** Numeric test-only transport observations. No arguments or page content are copied here. */
  readonly commandTimings: Array<{method:string;durationMs:number}> = [];
  readonly heartbeatTimings: number[] = [];
  disconnects = 0;
  port = 0;

  constructor(private bridgePort: number) {}
  async start() {
    for (let attempt = 0; ; attempt++) {
      if (attempt === 32) throw Error("No suitable browser relay port");
      this.server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
      await once(this.server, "listening");
      this.port = (this.server.address() as { port: number }).port;
      if (browserPort(this.port)) break;
      await this.stop();
    }
    this.server.on("connection", (client, request) => {
      const started = new Map<string,{method:string;at:number}>(), heartbeats = new Map<string,number>();
      let closed = false;
      this.latest = client;
      const upstream = new WebSocket(`ws://127.0.0.1:${this.bridgePort}/extension`, {
        headers: { origin: request.headers.origin ?? "" },
      });
      this.sockets.add(client); this.sockets.add(upstream);
      const queued: string[] = [];
      client.on("message", (data) => {
        const text = data.toString();
        const message: Envelope = JSON.parse(text);
        if(message.type==='req' && message.method==='heartbeat' && message.id)heartbeats.set(message.id,performance.now());
        if(message.type==='res' && message.id && started.has(message.id)) {
          const timing=started.get(message.id)!;started.delete(message.id);
          this.commandTimings.push({method:timing.method,durationMs:performance.now()-timing.at});
        }
        const method = message.id && this.methods.get(message.id);
        if (message.type === "res" && method && this.heldMethods.has(method)) {
          this.held.set(message.id!, message);
          this.heldRoutes.set(message.id!,upstream);
          this.events.emit("held", message);
          return;
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
        else queued.push(text);
        if (message.type === 'evt') this.events.emit('event',message);
      });
      upstream.on("open", () => { for (const text of queued.splice(0)) upstream.send(text); });
      upstream.on("message", (data) => {
        const text = data.toString();
        const message: Envelope = JSON.parse(text);
        if(message.type==='res' && message.id && heartbeats.has(message.id)) {
          this.heartbeatTimings.push(performance.now()-heartbeats.get(message.id)!);heartbeats.delete(message.id);
        }
        if (message.type === "req" && message.id && message.method) {
          started.set(message.id,{method:message.method,at:performance.now()});
          this.commands.push(message); this.methods.set(message.id, message.method);
          this.events.emit("command", message);
        }
        if (client.readyState === WebSocket.OPEN) client.send(text);
      });
      const closeBoth = () => { if(!closed){closed=true;this.disconnects++;} client.terminate(); upstream.terminate(); this.sockets.delete(client); this.sockets.delete(upstream); };
      client.on("close", closeBoth); upstream.on("close", closeBoth);
      client.on("error", () => {}); upstream.on("error", closeBoth);
    });
    return this;
  }
  clearHolds() { this.heldMethods.clear(); this.held.clear(); this.heldRoutes.clear(); }
  releaseHeld(id: string) {
    const message = this.held.get(id), upstream = this.heldRoutes.get(id);
    if (!message || !upstream || upstream.readyState !== WebSocket.OPEN) throw new Error('No held response on its original Bridge connection');
    this.held.delete(id); this.heldRoutes.delete(id); upstream.send(JSON.stringify(message));
  }
  holdReplies(method: string) { this.heldMethods.add(method); }
  async nextCommand(method: string): Promise<Envelope> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.events.off("command", listen); reject(new Error(`No command ${method}`)); }, 10_000);
      const listen = (message: Envelope) => {
        if (message.method !== method) return;
        clearTimeout(timer); this.events.off("command", listen); resolve(message);
      };
      this.events.on("command", listen);
    });
  }
  async nextEvent(event: string, matches: (data:any)=>boolean): Promise<Envelope> {
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.events.off('event',listen);reject(new Error(`No event ${event}`));},10_000);
      const listen=(message:Envelope)=>{if(message.event!==event||!matches(message.data))return;clearTimeout(timer);this.events.off('event',listen);resolve(message);};
      this.events.on('event',listen);
    });
  }
  async waitHeld(id: string) {
    await expect.poll(() => this.held.has(id), { message: "browser response must reach the relay before cutting the bridge" }).toBe(true);
    return this.held.get(id)!;
  }
  async replay(request: Envelope) {
    if (this.latest?.readyState !== WebSocket.OPEN) throw new Error("No connected extension");
    this.held.delete(request.id!);
    this.heldMethods.add(request.method!);
    this.methods.set(request.id!, request.method!);
    this.latest.send(JSON.stringify(request));
    return this.waitHeld(request.id!);
  }
  async stop() {
    for (const socket of this.sockets) socket.terminate();
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }
}

export class World {
  readonly config = runtimeConfig();
  runtime!: { platform: string; nodeVersion: string; browserVersion: string; browserProduct: string; userAgent: string; browserExecutable: string; bridgeExecutable: string; extensionDir: string; headless: boolean };
  fixture!: { base: string; alt: number };
  bridge!: { port: number; home: string; token: string };
  context!: BrowserContext;
  mcp!: McpDriver;
  relay!: ExtensionRelay;
  extensionId!: string;
  adminPage!: Page;
  manifest!: { options_page: string; side_panel: { default_path: string } };
  private dir!: string;
  private fixtureProcess?: ChildProcess;
  private bridgeProcess?: ChildProcess;
  private drivers: McpDriver[] = [];
  private output = "";

  /** `browserArgs` are added to this world's browser command line only (e.g. a Chromium feature a spec needs). */
  async start(options: { browserArgs?: string[] } = {}) {
    await mkdir(this.config.workRoot, { recursive: true });
    this.dir = await mkdtemp(join(this.config.workRoot, "AgentBrowser-dev-e2e-"));
    try {
      if (this.config.externalFixture) {
        this.fixture = this.config.externalFixture;
        const response = await fetch(`${this.fixture.base}/__log`, { signal: AbortSignal.timeout(5_000) });
        if (!response.ok) throw new Error(`External fixture returned HTTP ${response.status}`);
      } else {
        this.fixtureProcess = spawn(process.execPath, [join(ROOT, "tests/fixtures/server.mjs"), "--port", "0", "--alt-port", "0"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        this.fixtureProcess.stderr!.on("data", (data) => { this.output += data; });
        const lines = createInterface({ input: this.fixtureProcess.stdout! });
        const [line] = await once(lines, "line");
        lines.close();
        const ready = JSON.parse(line);
        this.fixture = { base: `http://127.0.0.1:${ready.port}`, alt: ready.altPort };
      }
      this.bridge = { port: await freePort(), home: join(this.dir, "home"), token: "" };
      await this.startBridge();
      this.bridge.token = JSON.parse(await readFile(join(this.bridge.home, "config.json"), "utf8")).token;
      this.relay = await new ExtensionRelay(this.bridge.port).start();
      if (process.env.AB_TEST_BOOKMARKS === '1' || process.env.AB_TEST_DOWNLOADS === '1') {
        const fixtureExtension=join(this.dir,'fixture-extension');
        await cp(this.config.extensionDir,fixtureExtension,{recursive:true});
        const manifest=JSON.parse(await readFile(join(fixtureExtension,'manifest.json'),'utf8'));
        const permissions=[...(process.env.AB_TEST_BOOKMARKS==='1'?['bookmarks']:[]),...(process.env.AB_TEST_DOWNLOADS==='1'?['downloads']:[])];
        manifest.permissions=[...manifest.permissions,...permissions];
        manifest.optional_permissions=(manifest.optional_permissions ?? []).filter((p:string)=>!permissions.includes(p));
        await writeFile(join(fixtureExtension,'manifest.json'),JSON.stringify(manifest));
        this.config.extensionDir=fixtureExtension;
      }
      const customBrowser = !!this.config.browserExecutable;
      this.context = await chromium.launchPersistentContext(join(this.dir, "profile"), {
        ...(customBrowser ? { executablePath: this.config.browserExecutable } : { channel: "chromium" }),
        headless: this.config.headless,
        // Playwright uses a debugging pipe. Branded Chrome loads unpacked extensions through CDP.
        // Playwright turns Chrome's popup blocker off. A user's Chrome has it on, and it decides whether a
        // script-opened window appears after a synthetic click. AB_TEST_ALLOW_POPUPS=1 keeps Playwright's default.
        ignoreDefaultArgs: [
          ...(process.env.AB_TEST_ALLOW_POPUPS === '1' ? [] : ["--disable-popup-blocking"]),
          ...(customBrowser ? ["--disable-extensions"] : []),
          ...(process.env.AB_TEST_BFCACHE === '1' ? ["--disable-back-forward-cache"] : []),
        ],
        args: [...(customBrowser ? ["--enable-unsafe-extension-debugging"]
          : [`--disable-extensions-except=${this.config.extensionDir}`, `--load-extension=${this.config.extensionDir}`]), ...(options.browserArgs ?? [])],
      });
      const browser = this.context.browser();
      if (!browser) throw new Error("The launched browser does not expose a root CDP session");
      const browserCdp = await browser.newBrowserCDPSession();
      try {
        if (customBrowser) {
          // This official API still enforces enterprise policy. A rejection fails the test as-is.
          const loaded = await browserCdp.send("Extensions.loadUnpacked", { path: this.config.extensionDir });
          this.extensionId = loaded.id;
        }
        const version = await browserCdp.send("Browser.getVersion");
        this.runtime = {
          platform: process.platform, nodeVersion: process.version, browserVersion: browser.version(),
          browserProduct: version.product, userAgent: version.userAgent,
          browserExecutable: this.config.browserExecutable ?? chromium.executablePath(),
          bridgeExecutable: this.config.bridgeExe, extensionDir: this.config.extensionDir, headless: this.config.headless,
        };
      } finally { await browserCdp.detach(); }
      const matches = (worker: { url(): string }) => !this.extensionId || new URL(worker.url()).host === this.extensionId;
      const worker = this.context.serviceWorkers().find(matches)
        ?? await this.context.waitForEvent("serviceworker", { predicate: matches, timeout: 15_000 });
      this.extensionId = new URL(worker.url()).host;
      this.manifest = JSON.parse(await readFile(join(this.config.extensionDir, "manifest.json"), "utf8"));
      this.adminPage = await this.context.newPage();
      await this.adminPage.goto(`chrome-extension://${this.extensionId}/${this.manifest.options_page}`);
      await this.adminPage.evaluate(({ token, port }) => chrome.storage.local.set({ pairingToken: token, bridgeUrl: `ws://127.0.0.1:${port}/extension` }), { token: this.bridge.token, port: this.relay.port });
      await this.waitConnected();
      this.mcp = await this.newMcp();
      return this;
    } catch (error) { await this.stop(); throw error; }
  }
  /** An MCP client of the Bridge. `initialize: false` is the 2026-07-28 generation (OpenCode v2): no handshake,
   * every request carries its own `_meta`. */
  async newMcp({ initialize = true } = {}) {
    const driver = new McpDriver(this.config.bridgeExe, this.bridge.home, this.bridge.port);
    this.drivers.push(driver);
    return initialize ? driver.initialize() : driver;
  }
  async startBridge() {
    this.bridgeProcess = spawn(this.config.bridgeExe, ["serve", "--port", String(this.bridge.port)], {
      env: { ...process.env, AGENT_BROWSER_HOME: this.bridge.home }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    this.bridgeProcess.stdout!.on("data", (data) => { this.output += data; });
    this.bridgeProcess.stderr!.on("data", (data) => { this.output += data; });
    await expect.poll(() => tcpReady(this.bridge.port), { message: `isolated ${process.platform} bridge startup`, timeout: 10_000 }).toBe(true);
  }
  async killBridge() { await killOwned(this.bridgeProcess); }
  async restartBridge() {
    await this.killBridge();
    await this.startBridge();
    await this.waitConnected();
    // The same MCP process may first discover its stale socket. Retry only this safe read.
    const listed = await this.mcp.call("browser_tabs", { action: "list" });
    if (!listed.ok) {
      expect(listed.error?.code).toBe("BROWSER_DISCONNECTED");
      expect((await this.mcp.call("browser_tabs", { action: "list" })).ok).toBe(true);
    }
  }
  async restartWorker() {
    const before = await this.context.serviceWorkers()[0].evaluate(() => performance.timeOrigin);
    const cdp = await this.context.newCDPSession(this.adminPage);
    let observedStopped = false;
    cdp.on("ServiceWorker.workerVersionUpdated", (event) => {
      if (event.versions.some((version) => version.scriptURL.includes(this.extensionId) && version.runningStatus === "stopped")) observedStopped = true;
    });
    try {
      await cdp.send("ServiceWorker.enable");
      await cdp.send("ServiceWorker.stopAllWorkers");
      await expect.poll(() => observedStopped, { message: "CDP observes the extension worker stop" }).toBe(true);
      await this.waitConnected();
      // Chromium can reuse a targetId; Worker.close is not a reliable restart boundary.
      await expect.poll(async () => {
        try { return await this.context.serviceWorkers()[0].evaluate(() => performance.timeOrigin); }
        catch { return before; }
      }, { message: "a new worker execution context replaces the stopped one" }).not.toBe(before);
    } finally { await cdp.detach(); }
  }
  async waitConnected() {
    await expect.poll(async () => {
      try {
        const status = await this.adminPage.evaluate(() => chrome.runtime.sendMessage({ kind: "get-conn-status" }));
        if (status?.state !== "connected") return status?.state;
        // Check a round-trip too: a just-killed socket can still report its old local state.
        const live = await this.admin("status.get");
        return live.browsers.some((browser: any) => browser.selected && browser.connected) ? "connected" : "connecting";
      } catch { return "restarting"; }
    }, { timeout: 40_000, message: "extension connects to the isolated bridge" }).toBe("connected");
  }
  async admin(method: string, params: Record<string, unknown> = {}) {
    const response = await this.adminPage.evaluate(({ method, params }) => chrome.runtime.sendMessage({ kind: "bridge", method, params }), { method, params });
    if (!response?.ok) throw new Error(`Extension request ${method}: ${JSON.stringify(response)}`);
    return response.result;
  }
  async open(path: string) {
    const page = await this.context.newPage();
    await page.goto(`${this.fixture.base}/${path}`);
    await page.waitForLoadState("load");
    return page;
  }
  /** The page with this address that the extension opened. Playwright attaches to it a moment later. */
  async opened(address: string) {
    const page = () => this.context.pages().find(page => page.url().includes(address));
    await expect.poll(() => !!page()).toBe(true);
    return page()!;
  }
  /** Answers the question that opens in a window of its own when no side panel shows it. */
  async answer(allow: boolean) {
    const window = () => this.context.pages().find(page => page.url().includes("/src/ask/"));
    await expect.poll(() => !!window()).toBe(true);
    // The window closes on the answer, so the click may never settle.
    await window()!.getByRole("button", { name: allow ? "진행 허용" : "거부" }).click().catch(() => {});
    await expect.poll(() => !!window()).toBe(false);
  }
  async tabId(page: Page) {
    const tab = await this.adminPage.evaluate(async (url) => (await chrome.tabs.query({})).find((tab: any) => tab.url === url), page.url());
    if (!tab?.id) throw new Error(`No Chrome tab for ${page.url()}`);
    return tab.id as number;
  }
  async attach(page: Page, driver = this.mcp) {
    const result = await driver.call("browser_tabs", { action: "attach", tabId: await this.tabId(page) });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    return result.operationId!;
  }
  async ok(name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> {
    const result = await this.mcp.call(name, args);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    return result;
  }
  async log() { return (await fetch(`${this.fixture.base}/__log`)).json(); }
  async stop() {
    // Cleanup is independent: a broken browser transport must not strand owned child processes.
    // MCP proxies go first: one that outlives the Bridge starts a detached Bridge of its own, which
    // then holds the home folder (seen on Windows as EBUSY and a serve process left behind).
    await Promise.allSettled(this.drivers.map((driver) => driver.stop()));
    await Promise.allSettled([
      this.context?.close(), this.relay?.stop(),
      killOwned(this.bridgeProcess), killOwned(this.fixtureProcess),
    ]);
    if (this.dir) await rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export const startWorld = (options: { browserArgs?: string[] } = {}) => new World().start(options);
