// Benchmark task state and endpoints of the fixture server. Page data is injected into
// site/bench/*.html at <!--BENCH--> so the pages render synchronously from the current seed.
import { board, BOARD_PAGES, catalogue, inbox, order, orderNumber, settings, SETTINGS_FIELDS, SETTINGS_TABS, ORDER_REGIONS, ORDER_METHODS } from "./bench-data.mjs";

export function benchState(seed = 1) {
  return { seed, cart: {}, settings: { ...settings(seed).initial }, draft: {}, orders: [] };
}

/** Data for one bench page, or null for a page that needs none. */
export function pageData(state, rel, url) {
  const { seed } = state;
  if (rel === "bench/board.html") {
    const page = Math.min(BOARD_PAGES, Math.max(1, Number(url.searchParams.get("page")) || 1));
    return { page, pages: BOARD_PAGES, rows: board(seed).rows.filter((r) => r.page === page).map(({ page, ...row }) => row) };
  }
  if (rel === "bench/shop.html") return { products: catalogue(seed).products.map(({ id, name }) => ({ id, name })) };
  if (rel === "bench/product.html") return { product: catalogue(seed).products.find((p) => p.id === url.searchParams.get("id")) ?? null };
  if (rel === "bench/cart.html") {
    const products = catalogue(seed).products;
    const lines = Object.entries(state.cart).map(([id, qty]) => { const p = products.find((x) => x.id === id); return { id, name: p.name, price: p.price, qty }; });
    return { lines, total: lines.reduce((n, l) => n + l.price * l.qty, 0) };
  }
  if (rel === "bench/order.html") return { products: order(seed).products, regions: ORDER_REGIONS, methods: ORDER_METHODS, draft: state.draft, orderNo: state.orders.at(-1)?.orderNo ?? null };
  if (rel === "bench/settings.html") return { tabs: SETTINGS_TABS, fields: SETTINGS_FIELDS };
  if (rel === "bench/inbox.html") return { messages: inbox(seed).messages };
  return null;
}

const quantity = (value) => { const n = Number(value); return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null; };

/** Handles one /api/bench/* request; returns [status, body] or null when the path is not a bench endpoint. */
export function benchApi(state, method, path, body, record) {
  const { seed } = state;
  if (method === "POST" && path === "/api/bench/order/draft") {
    record({ type: "order-draft", body });
    Object.assign(state.draft, body.values ?? {});
    return [200, { ok: true, draft: state.draft }];
  }
  if (method === "POST" && path === "/api/bench/order") {
    const orderNo = orderNumber(seed, state.orders.length + 1);
    const placed = { body: structuredClone(state.draft), orderNo };
    state.orders.push(placed);
    record({ type: "order", ...placed });
    return [200, { ok: true, orderNo }];
  }
  if (method === "POST" && (path === "/api/bench/cart/add" || path === "/api/bench/cart/set")) {
    const add = path.endsWith("/add");
    record({ type: add ? "cart-add" : "cart-set", body });
    const qty = quantity(body.qty), known = catalogue(seed).products.some((p) => p.id === body.id);
    if (!known || qty === null || (add && qty === 0)) return [400, { ok: false, error: "잘못된 상품 또는 수량" }];
    const next = add ? (state.cart[body.id] ?? 0) + qty : qty;
    if (next > 0) state.cart[body.id] = next; else delete state.cart[body.id];
    return [200, { ok: true, cart: state.cart }];
  }
  if (method === "GET" && path === "/api/bench/settings") return [200, { settings: state.settings }];
  if (method === "POST" && path === "/api/bench/settings") {
    record({ type: "settings-save", body });
    for (const [key, value] of Object.entries(body.values ?? {})) {
      const field = SETTINGS_FIELDS[key];
      if (!field || field.tab !== body.tab) continue;
      if (field.type === "checkbox" ? typeof value === "boolean" : field.type === "text" ? typeof value === "string" : field.options.includes(value)) state.settings[key] = value;
    }
    return [200, { ok: true, settings: state.settings }];
  }
  if (method === "POST" && path === "/api/bench/track") {
    record({ type: "track", body });
    const hit = inbox(seed).tracking[String(body.no ?? "").replace(/\D/g, "")];
    return [200, hit ? { found: true, ...hit } : { found: false }];
  }
  return null;
}
