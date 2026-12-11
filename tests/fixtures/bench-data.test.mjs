import { test } from "node:test";
import assert from "node:assert/strict";
import { board, BOARD_PAGES, BOARD_PAGE_SIZE, catalogue, inbox, order, settings, orderNumber, won } from "./bench-data.mjs";

const seeds = Array.from({ length: 30 }, (_, i) => i + 1);

test("every generator is deterministic per seed and differs between seeds", () => {
  for (const make of [board, catalogue, inbox, order, settings]) {
    assert.deepEqual(make(7), make(7));
    assert.notDeepEqual(make(7), make(8));
  }
  assert.equal(orderNumber(3, 1), orderNumber(3, 1));
  assert.notEqual(orderNumber(3, 1), orderNumber(3, 2));
});

test("board: 4 pages of 10, 3-6 matching rows on at least 3 pages, sum consistent", () => {
  for (const seed of seeds) {
    const b = board(seed);
    assert.equal(b.rows.length, BOARD_PAGES * BOARD_PAGE_SIZE);
    assert.equal(new Set(b.rows.map((r) => r.no)).size, b.rows.length);
    const matches = b.rows.filter((r) => r.owner === b.owner && r.status === b.status);
    assert.ok(matches.length >= 3 && matches.length <= 6, `seed ${seed}: ${matches.length}`);
    assert.ok(new Set(matches.map((r) => r.page)).size >= 3);
    assert.deepEqual(b.numbers, matches.map((r) => r.no));
    assert.equal(b.sum, matches.reduce((n, r) => n + r.amount, 0));
    // Decoys: the same owner with another status and the same status with another owner both exist.
    assert.ok(b.rows.some((r) => r.owner === b.owner && r.status !== b.status));
    assert.ok(b.rows.some((r) => r.owner !== b.owner && r.status === b.status));
  }
});

test("catalogue: the cheapest of the three named products is out of stock and the answer is unique", () => {
  for (const seed of seeds) {
    const c = catalogue(seed);
    assert.equal(c.products.length, 5);
    assert.equal(new Set(c.products.map((p) => p.price)).size, 5);
    const named = c.named.map((id) => c.products.find((p) => p.id === id));
    assert.equal(named.length, 3);
    const cheapest = [...named].sort((a, b) => a.price - b.price)[0];
    assert.equal(cheapest.stock, false);
    const target = named.filter((p) => p.stock).sort((a, b) => a.price - b.price)[0];
    assert.equal(c.target, target.id);
    assert.equal(c.total, target.price * 2);
    // An unnamed in-stock product is cheaper than the answer.
    assert.ok(c.products.some((p) => !c.named.includes(p.id) && p.stock && p.price < target.price));
  }
});

test("inbox: exactly one unread message from the sender carries a tracking number; decoys elsewhere", () => {
  for (const seed of seeds) {
    const m = inbox(seed);
    assert.equal(m.messages.length, 12);
    const hasNo = (x) => /송장번호/.test(x.body);
    const hits = m.messages.filter((x) => x.from === m.sender && x.unread && hasNo(x));
    assert.equal(hits.length, 1);
    assert.ok(hits[0].body.includes(m.trackingNo));
    assert.ok(m.messages.filter((x) => x.from === m.sender && x.unread).length >= 3);
    assert.ok(m.messages.some((x) => x.from === m.sender && !x.unread && hasNo(x)));
    assert.ok(m.messages.some((x) => x.from !== m.sender && x.unread && hasNo(x)));
    const numbers = m.messages.filter(hasNo).map((x) => x.body.match(/\d{4}-\d{4}-\d{4}/)[0]);
    assert.equal(new Set(numbers).size, numbers.length);
    for (const no of numbers) assert.ok(m.tracking[no.replace(/\D/g, "")]);
    const answer = m.tracking[m.trackingNo.replace(/\D/g, "")];
    assert.deepEqual([answer.status, answer.date], [m.status, m.date]);
  }
});

test("order and settings values are complete and the requested settings change four fields on three tabs", () => {
  for (const seed of seeds) {
    const o = order(seed);
    assert.equal(o.items.length, 2);
    assert.notEqual(o.items[0].id, o.items[1].id);
    assert.ok(o.products.length >= 5);
    assert.match(o.date, /^\d{4}-\d{2}-\d{2}$/);
    const s = settings(seed);
    assert.equal(Object.keys(s.changes).length, 4);
    assert.equal(new Set(Object.keys(s.changes).map((k) => s.fields[k].tab)).size, 3);
    assert.deepEqual(new Set(Object.keys(s.changes).map((k) => s.fields[k].type)), new Set(["checkbox", "select", "text", "radio"]));
    for (const [k, v] of Object.entries(s.changes)) assert.notDeepEqual(s.initial[k], v);
  }
});

test("won formats with thousands separators", () => {
  assert.equal(won(1234500), "1,234,500원");
});
