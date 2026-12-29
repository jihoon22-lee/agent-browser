// Minimal, offline protocol doubles for portable CI. The MCP client still
// connects through the exact proxy command and environment supplied by Bridge.
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { McpDriver } from "../e2e/mcp-driver.ts";

const pi = process.env.FIXTURE_CLI === "pi";
const version = pi ? "1.10.0" : "omp/19.8.0";
if (process.argv.includes("--version")) {
  console.log(version);
  process.exit(0);
}
const model = { provider: "demo", id: "fixture", name: "Fixture", input: ["text"], apiKey: "private-fixture" };
const fault = process.env.FIXTURE_FAULT;
const sessionArg = process.argv.findIndex((arg) => arg === "--session-id" || arg === "--session");
const sessionId = sessionArg === -1 ? crypto.randomUUID() : process.argv[sessionArg + 1];
let blocked = false;
let dropped = false;
async function dropProxy() {
  if (fault === "lost-proxy" && !dropped && sessionArg === -1) {
    dropped = true;
    await proxy.stop();
  }
}
const configOptions = [
  { id: "mode", currentValue: "default", options: [{ value: "default" }] },
  { id: "model", currentValue: "demo/fixture", options: [{ value: "demo/fixture", name: "Fixture" }] },
];
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
let proxy;
async function connect(server) {
  if (fault === "first-proxy" && !existsSync("unavailable-once")) {
    writeFileSync("unavailable-once", "test", { flag: "wx" });
    return;
  }
  if (server.args.length !== 1 || server.args[0] !== "mcp") throw Error("Expected a stdio proxy");
  const env = pi ? server.env : Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
  if (!env.AGENT_BROWSER_RUNTIME_ID?.startsWith("ab-agent-")) throw Error("Missing proxy binding");
  Object.assign(process.env, env);
  proxy = await new McpDriver(server.command, env.AGENT_BROWSER_HOME, Number(env.AGENT_BROWSER_PORT)).initialize();
  const { tools } = await proxy.request("tools/list");
  if (!tools.some((tool) => tool.name === "browser_tabs")) throw Error("Missing browser tools");
}
async function operate() {
  const attached = await proxy.call("browser_tabs", { action: "attach" });
  if (!attached.ok) return false;
  const ref = attached.data.snapshot.frames.flatMap((f) => f.elements).find((e) => e.name === "Name").ref;
  const input = await proxy.call("browser_fill", {
    operationId: attached.operationId,
    ref,
    text: "도구 호출 성공",
  });
  return input.ok;
}
if (pi) await connect(JSON.parse(process.env.AGENT_BROWSER_MCP));
const lines = createInterface({ input: process.stdin });
try {
  for await (const line of lines) {
    const message = JSON.parse(line);
    const method = pi ? message.type : message.method;
    const reply = (data) =>
      emit(
        pi
          ? { type: "response", command: method, id: message.id, success: true, data }
          : { jsonrpc: "2.0", id: message.id, result: data },
      );
    switch (method) {
      case "get_state":
        reply({ model, sessionId });
        break;
      case "get_available_models":
        reply({ models: [model] });
        break;
      case "get_available_thinking_levels":
        reply({ levels: [] });
        break;
      case "set_model":
        await dropProxy();
        reply(model);
        break;
      case "initialize":
        reply({ agentInfo: { name: "omp" }, protocolVersion: 1, agentCapabilities: { loadSession: true } });
        break;
      case "session/new":
        await connect(message.params.mcpServers.find((server) => server.name === "agentbrowser"));
        reply({ sessionId, configOptions });
        break;
      case "session/load":
        if (blocked || message.params.sessionId !== sessionId) throw Error("Old turn is not detached");
        await connect(message.params.mcpServers[0]);
        reply({ configOptions });
        break;
      case "session/set_config_option":
        if (blocked) {
          emit({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "Previous operation still running" },
          });
          break;
        }
        await dropProxy();
        reply({ configOptions });
        break;
      case "session/cancel":
        break;
      case "session/close":
        blocked = false;
        await proxy?.stop();
        reply({});
        break;
      case "prompt":
      case "session/prompt": {
        if (fault === "missing-cancel") {
          blocked = true;
          break;
        }
        if (pi) reply({});
        if (fault === "rename") {
          writeFileSync("turn-active", "test");
          const deadline = Date.now() + 30000;
          while (!existsSync("turn-continue") && Date.now() < deadline)
            await new Promise(resolve => setTimeout(resolve, 50));
          if (!existsSync("turn-continue")) throw Error("Timed out during profile update");
        }
        const text = (await operate()) ? "입력 확인 완료" : "입력 실패";
        if (pi) {
          emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
          emit({
            type: "message_end",
            message: { role: "assistant", model: model.id, provider: model.provider, stopReason: "stop" },
          });
          emit({ type: "agent_settled" });
        } else {
          emit({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
            },
          });
          reply({ stopReason: "end_turn" });
        }
        break;
      }
      default:
        throw Error("Unexpected protocol message");
    }
  }
} finally {
  await proxy?.stop();
}
