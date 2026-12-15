import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

let child, base;
before(async () => {
  child = spawn(process.execPath, ["tests/fixtures/server.mjs", "--port", "0", "--alt-port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  const info = JSON.parse(line);
  assert.equal(info.ready, true);
  base = `http://127.0.0.1:${info.port}`;
});
after(() => child.kill());

test("serves fixture pages", async () => {
  const res = await fetch(`${base}/search.html`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /검색어/);
});

test("records searches and counts duplicate submits", async () => {
  await fetch(`${base}/__reset`, { method: "POST" });
  await fetch(`${base}/api/search`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "브라우저", category: "도서" }) });
  for (let i = 0; i < 2; i++) {
    await fetch(`${base}/api/submit?delay=0`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: "r1", fields: {} }) });
  }
  const log = await (await fetch(`${base}/__log`)).json();
  assert.deepEqual(log.events.find((e) => e.type === "search").body, { q: "브라우저", category: "도서" });
  assert.equal(log.submitCounts.r1, 2);
});

test("rejects path traversal", async () => {
  const res = await fetch(`${base}/..%2f..%2fetc/passwd`);
  assert.equal(res.status, 404);
});

const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
const log = () => fetch(`${base}/__log`).then((r) => r.json());

test("bench: reset stores the seed and pages render that seed's data", async () => {
  const { board, catalogue } = await import("./bench-data.mjs");
  await fetch(`${base}/__reset?seed=5`, { method: "POST" });
  assert.equal((await log()).seed, 5);
  const page2 = await (await fetch(`${base}/bench/board.html?page=2`)).text();
  for (const row of board(5).rows.filter((r) => r.page === 2)) assert.ok(page2.includes(`"no":${row.no}`));
  assert.ok(!page2.includes(`"no":${board(5).rows[0].no}`), "page 2 carries only its own rows");
  const product = await (await fetch(`${base}/bench/product.html?id=P2`)).text();
  assert.ok(product.includes(catalogue(5).products[1].name));
  assert.ok(!page2.includes("<!--BENCH-->"));
  // Page loads are logged apart from events, so legacy event assertions stay exact.
  await fetch(`${base}/detail.html?id=1`);
  const l = await log();
  assert.deepEqual(l.events, []);
  assert.ok(l.pages.some((p) => p.path === "/detail.html" && p.search === "?id=1"));
  await fetch(`${base}/__reset`, { method: "POST" });
  assert.equal((await log()).seed, 1, "reset without a seed returns to seed 1");
});

test("bench: order draft, one order with a seed-derived number, cart, settings and tracking", async () => {
  const { orderNumber, settings, inbox, catalogue } = await import("./bench-data.mjs");
  await fetch(`${base}/__reset?seed=3`, { method: "POST" });
  await post("/api/bench/order/draft", { values: { name: "가", phone: "1" } });
  await post("/api/bench/order/draft", { values: { items: [{ id: "O2", qty: 2 }], giftWrap: true } });
  assert.deepEqual((await post("/api/bench/order", {})).orderNo, orderNumber(3, 1));
  let l = await log();
  const orders = l.events.filter((e) => e.type === "order");
  assert.equal(orders.length, 1);
  assert.deepEqual(orders[0].body, { name: "가", phone: "1", items: [{ id: "O2", qty: 2 }], giftWrap: true });
  assert.equal(orders[0].orderNo, orderNumber(3, 1));
  assert.ok(l.events.every((e) => e.method === "POST"));

  const target = catalogue(3).target;
  await post("/api/bench/cart/add", { id: target, qty: 1 });
  await post("/api/bench/cart/add", { id: "P9", qty: 1 });
  await post("/api/bench/cart/set", { id: target, qty: 2 });
  assert.deepEqual((await log()).cart, { [target]: 2 }, "unknown products are refused");
  await post("/api/bench/cart/set", { id: target, qty: 0 });
  assert.deepEqual((await log()).cart, {});
  const cart = await (await fetch(`${base}/bench/cart.html`)).text();
  assert.ok(cart.includes('"lines":[]'));

  const s = settings(3);
  assert.deepEqual((await (await fetch(`${base}/api/bench/settings`)).json()).settings, s.initial);
  await post("/api/bench/settings", { tab: "프로필", values: { displayName: "새 이름", twoFactor: "문자" } });
  l = await log();
  assert.deepEqual(l.settings, { ...s.initial, displayName: "새 이름" }, "a save changes only its own tab's fields");

  const m = inbox(3);
  const found = await post("/api/bench/track", { no: m.trackingNo.replace(/-/g, " ") });
  assert.deepEqual(found, { found: true, status: m.status, date: m.date });
  assert.deepEqual(await post("/api/bench/track", { no: "0000" }), { found: false });
  assert.deepEqual((await log()).events.filter((e) => e.type === "track").map((e) => e.body.no), [m.trackingNo.replace(/-/g, " "), "0000"]);
  await fetch(`${base}/__reset?seed=3`, { method: "POST" });
  l = await log();
  assert.deepEqual([l.events, l.cart, l.settings], [[], {}, s.initial]);
});

test("allocates a fresh loopback listener when Windows assigns a browser-restricted port", async () => {
  const { EventEmitter } = await import("node:events");
  const { listenLocal, browserPort } = await import("./loopback.mjs");
  const ports = [6667, 6668, 49220];
  const fake = new EventEmitter();
  let current, closed = 0;
  fake.listen = (port,host) => {
    assert.equal(host,"127.0.0.1");
    current = port || ports.shift();
    queueMicrotask(()=>fake.emit("listening"));
  };
  fake.address = ()=>({port:current});
  fake.close = callback=>{ closed++; callback(); };
  assert.equal(await listenLocal(fake),49220);
  assert.equal(closed,2);
  assert.equal(await listenLocal(fake,8790),8790);
  assert.equal(browserPort(6667),false);
  assert.equal(browserPort(49152),true);
  await assert.rejects(listenLocal(fake,6667),/restricted/i);
});
