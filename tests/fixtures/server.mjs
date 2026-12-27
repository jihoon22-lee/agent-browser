import { listenLocal } from './loopback.mjs';
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { benchState, pageData, benchApi } from "./bench-server.mjs";

const siteDir = join(fileURLToPath(new URL(".", import.meta.url)), "site");
const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : def; };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css" };
let events = [];
let submitCounts = {};
let pages = [];
let bench = benchState();
const results = (q) => [1, 2, 3].map((id) => ({ id, title: `${q} 결과 ${id}` }));

async function readJson(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}
const send = (res, status, body, type = "application/json; charset=utf-8") => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

function handler(req, res) {
  const url = new URL(req.url, "http://x");
  (async () => {
    if (req.method === "POST" && url.pathname === "/__reset") {
      const seed = Number(url.searchParams.get("seed") ?? 1);
      if (!Number.isInteger(seed) || seed < 0) return send(res, 400, { error: "seed" });
      events = []; submitCounts = {}; pages = []; bench = benchState(seed);
      return send(res, 200, { ok: true, seed });
    }
    // Page loads live apart from `events`, whose exact contents other specs assert.
    if (req.method === "GET" && url.pathname === "/__log") return send(res, 200, { events, submitCounts, pages, seed: bench.seed, cart: bench.cart, settings: bench.settings });
    if (url.pathname.startsWith("/api/bench/")) {
      const body = req.method === "POST" ? await readJson(req) : {};
      const handled = benchApi(bench, req.method, url.pathname, body, (event) => events.push({ ...event, method: req.method, at: Date.now() }));
      if (handled) return send(res, ...handled);
    }
    if (req.method === "POST" && url.pathname === "/api/workplace/event") {
      const body = await readJson(req);
      const id = `WP-${1000 + events.length + 1}`;
      events.push({ type: "workplace", id, body, at: Date.now() });
      return send(res, 200, { ok: true, id });
    }
    if (req.method === "POST" && url.pathname === "/api/search") {
      const body = await readJson(req);
      events.push({ type: "search", body, at: Date.now() });
      return send(res, 200, { results: results(body.q ?? "") });
    }
    if (req.method === "POST" && url.pathname === "/api/submit") {
      const body = await readJson(req);
      const n = (submitCounts[body.requestId] ?? 0) + 1;
      submitCounts[body.requestId] = n;
      events.push({ type: "submit", body, at: Date.now() });
      const delay = Number(url.searchParams.get("delay") ?? 2000);
      await new Promise((r) => setTimeout(r, delay));
      return send(res, 200, { ok: true, duplicate: n > 1 });
    }
    // Synthetic page with a readable DOM and a resource that never completes.
    if (url.pathname === '/issue8-slow-resource') {
      res.writeHead(200, {'content-type':'image/png'});res.write('pending');return;
    }
    if (req.method !== "GET") return send(res, 405, { error: "method" });
    const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^([/\\])+/, "");
    if (rel.startsWith("..")) return send(res, 404, "not found", "text/plain");
    try {
      let data = await readFile(join(siteDir, rel));
      if (extname(rel) === ".html") pages.push({ path: url.pathname, search: url.search, at: Date.now() });
      // normalize() returns native paths. The fixture router uses URL separators.
      const route = rel.replaceAll("\\", "/");
      const injected = route.startsWith("bench/") && extname(route) === ".html" ? pageData(bench, route, url) : null;
      if (injected) data = String(data).replace("<!--BENCH-->", `<script>window.BENCH=${JSON.stringify(injected).replace(/</g, "\\u003c")};</script>`);
      // A cross-origin-isolated page: COEP require-corp by default, credentialless with ?coep=credentialless.
      const isolated = rel === "picker-coep.html" ? { "cross-origin-embedder-policy": url.searchParams.get("coep") === "credentialless" ? "credentialless" : "require-corp", "cross-origin-opener-policy": "same-origin" } : {};
      res.writeHead(200, { "content-type": types[extname(rel)] ?? "application/octet-stream", "cache-control": rel === "board-cache.html" ? "max-age=60" : "no-store", ...isolated });
      res.end(data);
    } catch {
      send(res, 404, "not found", "text/plain");
    }
  })().catch((e) => send(res, 500, { error: String(e) }));
}

function listen(port) {
  return listenLocal(createServer(handler), port);
}
const port = await listen(arg("--port", 8790));
const altPort = args.includes("--alt-port") ? await listen(arg("--alt-port", 8791)) : null;
console.log(JSON.stringify({ ready: true, port, altPort }));
