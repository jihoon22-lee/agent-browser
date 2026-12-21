// Loopback-only scripted completions for real Windows/WSL CLI tests. The
// Playwright driver responds over stdio. No upstream API or credentials.
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { listenLocal } from "./loopback.mjs";

const pending = new Map();
const usage = { prompt_tokens: 25, completion_tokens: 7, total_tokens: 32 };
let serial = 0;
async function send(res, model, { text, name, args, split }) {
  const delta = name
    ? {
        tool_calls: [
          {
            index: 0,
            id: "call_fixture_" + serial,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      }
    : { content: text };
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (split) {
    const first = {
      id: "chatcmpl-fixture-" + serial,
      created: 1,
      object: "chat.completion.chunk",
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: split }, finish_reason: null }],
    };
    res.write("data: " + JSON.stringify(first) + "\n\n");
    await new Promise((resolve) => setTimeout(resolve, 1300));
  }
  for (const [data, finish] of [
    [split ? delta : { role: "assistant", ...delta }, null],
    [{}, name ? "tool_calls" : "stop"],
  ]) {
    const chunk = {
      id: "chatcmpl-fixture-" + serial,
      created: 1,
      object: "chat.completion.chunk",
      model,
      choices: [{ index: 0, delta: data, finish_reason: finish }],
    };
    if (finish) chunk.usage = usage;
    res.write("data: " + JSON.stringify(chunk) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
}
function resultOf(raw) {
  if (Array.isArray(raw)) return raw.map(resultOf).find(Boolean);
  if (typeof raw === "object" && raw)
    return typeof raw.ok === "boolean" && raw.tool
      ? raw
      : resultOf(raw.error?.message ?? raw.text ?? raw.content ?? raw.value);
  if (typeof raw !== "string") return;
  const start = raw.indexOf('{"');
  if (start < 0) return;
  try {
    return resultOf(JSON.parse(raw.slice(start, raw.lastIndexOf("}") + 1)));
  } catch {
    return;
  }
}
const server = createServer(async (req, res) => {
  let body = "";
  for await (const data of req) body += data;
  if (req.url !== "/v1/chat/completions" || !body) {
    res.writeHead(404);
    res.end();
    return;
  }
  const input = JSON.parse(body);
  if (!["fixture", "second"].includes(input.model)) {
    res.writeHead(400);
    res.end();
    return;
  }
  // Some harnesses probe endpoint compatibility or name a session before its first turn.
  if (!input.tools?.length || !body.includes("AB-FIXTURE-")) {
    send(res, input.model, { text: "391" });
    return;
  }
  const id = ++serial;
  const tools = input.tools.map((t) => t.function?.name).filter(Boolean);
  const last = input.messages.findLast((m) => m.role === "tool");
  const result = resultOf(last?.content);
  pending.set(id, { res, model: input.model });
  res.once("close", () => pending.delete(id));
  console.log(
    JSON.stringify({
      id,
      model: input.model,
      image: body.includes("data:image/png;base64,"),
      tools,
      result,
      request: body.match(/AB-FIXTURE-[a-z\d-]+/gi)?.at(-1),
      lastTool: last?.tool_call_id,
      unparsed: last && !result ? JSON.stringify(last.content).slice(0, 450) : undefined,
    }),
  );
});
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const value = JSON.parse(line),
    item = pending.get(value.id);
  if (item) {
    send(item.res, item.model, value);
    pending.delete(value.id);
  }
});
lines.on("close", () => {
  server.closeAllConnections();
  server.close();
});
await listenLocal(server);
console.log(JSON.stringify({ port: server.address().port, usage }));
