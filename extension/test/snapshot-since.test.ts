import { takeSnapshot, type FrameSnapshot } from "../src/content/snapshot";
import { baselineOf, resetRegistry, resolveRef } from "../src/content/refs";

const opts = { frameId: 0, maxChars: 4000, offset: 0, checkLayout: false };
let next = 100;
const snap = (extra: Record<string, unknown> = {}) => { const snapshotId = next++; return { snapshotId, ...takeSnapshot({ ...opts, snapshotId, ...extra }) }; };
const byName = (s: FrameSnapshot) => Object.fromEntries(s.elements.map(e => [e.name, e]));

beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); next = 100; });

it("returns only what changed since an earlier snapshot of the same document", () => {
  // jsdom has no innerText: line breaks between blocks come from the markup.
  document.body.innerHTML = `<p id="status">Status: waiting</p>\n<button>Keep</button>\n<a href="/old">Old link</a>
    <input id="q" aria-label="Query" value="a">\n<p>Unchanged line</p>`;
  const first = snap();
  const keep = byName(first)["Keep"]!.ref, old = byName(first)["Old link"]!.ref, query = byName(first)["Query"]!.ref;
  document.getElementById("status")!.textContent = "Status: done";
  document.querySelector("a")!.remove();
  (document.getElementById("q") as HTMLInputElement).value = "b";
  document.body.insertAdjacentHTML("beforeend", "\n<button>Added</button>");

  const diff = snap({ since: first.snapshotId });
  expect(diff.diff).toMatchObject({ since: 100, added: 1, changed: 1, unchanged: 1, removedTotal: 1 });
  expect(diff.diff!.removed).toEqual([{ ref: old, role: "link", name: "Old link" }]);
  const shown = byName(diff);
  expect(Object.keys(shown).sort()).toEqual(["Added", "Query"]);
  expect(shown["Added"]).toMatchObject({ change: "added", role: "button" });
  expect(shown["Query"]).toMatchObject({ change: "changed", value: "b" });
  expect(shown["Query"]!.ref).not.toBe(query);
  // Refs the model already holds for unchanged elements still work.
  expect(resolveRef(keep).textContent).toBe("Keep");
  expect(diff.text.content.split("\n")).toEqual(expect.arrayContaining(["- Status: waiting", "+ Status: done", "- Old link"]));
  expect(diff.text.content).not.toContain("Unchanged line");
});

it("compares the whole frame, and lists as added what the earlier snapshot counted but never showed", () => {
  document.body.innerHTML = Array.from({ length: 30 }, (_, i) => `<button>Item ${i}</button>`).join("");
  const first = snap({ maxElements: 5 });
  expect(first.elementsNextOffset).toBe(5);
  // The model holds refs for Item 0-4 only: the other 25 are new to it, however unchanged they are.
  const diff = snap({ since: first.snapshotId });
  expect(diff.diff).toMatchObject({ added: 25, changed: 0, unchanged: 5, removedTotal: 0 });
  expect(diff.elements.map(e => e.name)).toEqual(Array.from({ length: 25 }, (_, i) => `Item ${i + 5}`));
  expect(diff.elements.every(e => e.change === "added")).toBe(true);
  expect(diff.limits).toContain("since-unshown-added");
  // Once shown, they compare like the rest.
  document.querySelectorAll("button")[20]!.setAttribute("disabled", "");
  const later = snap({ since: diff.snapshotId });
  expect(later.diff).toMatchObject({ added: 0, changed: 1, unchanged: 29 });
  expect(later.elements).toEqual([expect.objectContaining({ name: "Item 20", disabled: true, change: "changed" })]);
  expect(later.limits).not.toContain("since-unshown-added");
});

it("lists as added the elements an earlier page skipped with elementOffset or left out for a query", () => {
  document.body.innerHTML = Array.from({ length: 8 }, (_, i) => `<button>${i % 2 ? "Beta" : "Alpha"} ${i}</button>`).join("");
  const paged = snap({ elementOffset: 4, maxElements: 2 });
  expect(paged.elements.map(e => e.name)).toEqual(["Alpha 4", "Beta 5"]);
  expect(snap({ since: paged.snapshotId }).elements.map(e => e.name)).toEqual(["Alpha 0", "Beta 1", "Alpha 2", "Beta 3", "Alpha 6", "Beta 7"]);
  const queried = snap({ query: "alpha" });
  expect(queried.elements.map(e => e.name)).toEqual(["Alpha 0", "Alpha 2", "Alpha 4", "Alpha 6"]);
  const diff = snap({ since: queried.snapshotId });
  expect(diff.elements.map(e => [e.name, e.change])).toEqual([["Beta 1", "added"], ["Beta 3", "added"], ["Beta 5", "added"], ["Beta 7", "added"]]);
});

it("lists as added the elements an earlier snapshot cut for size", () => {
  const long = "x".repeat(1800);
  document.body.innerHTML = Array.from({ length: 40 }, (_, i) => `<a href="/${long}${i}">Link ${i}</a>`).join("");
  const first = snap();
  expect(first.limits).toContain("snapshot-size-limited");
  const shown = first.elements.length;
  expect(shown).toBeLessThan(40);
  const diff = snap({ since: first.snapshotId });
  expect(diff.diff).toMatchObject({ unchanged: shown, added: 40 - shown });
  expect(diff.elements[0]).toMatchObject({ name: `Link ${shown}`, change: "added" });
});

it("reports state changes a snapshot shows: checked, disabled, expanded and values", () => {
  document.body.innerHTML = `<label><input type="checkbox"> Agree</label><button aria-expanded="false">Menu</button>
    <select aria-label="Size"><option>S</option><option>M</option></select><button>Send</button>`;
  const first = snap();
  (document.querySelector("input") as HTMLInputElement).checked = true;
  document.querySelector("button")!.setAttribute("aria-expanded", "true");
  (document.querySelector("select") as HTMLSelectElement).value = "M";
  const diff = snap({ since: first.snapshotId });
  expect(diff.elements.map(e => e.name).sort()).toEqual(["Agree", "Menu", "Size"]);
  expect(byName(diff)["Menu"]!.state).toContain("expanded");
});

it("falls back to a full snapshot when the earlier snapshot is not known here", () => {
  document.body.innerHTML = `<button>Only</button>`;
  const full = snap({ since: 42 });
  expect(full.diff).toBeUndefined();
  expect(full.limits).toContain("since-unavailable");
  expect(full.elements.map(e => e.name)).toEqual(["Only"]);
});

it("keeps refs of unchanged elements usable through a chain of diffs", () => {
  document.body.innerHTML = `<button>Stay</button><p id="n">0</p>`;
  const first = snap(), stay = byName(first)["Stay"]!.ref;
  let base = first.snapshotId;
  for (let i = 1; i <= 7; i++) {
    document.getElementById("n")!.textContent = String(i);
    const diff = snap({ since: base });
    expect(diff.diff, `diff ${i}`).toBeDefined();
    expect(diff.elements).toEqual([]);
    // Every diff names the snapshot whose ref it still vouches for, so the extension keeps that snapshot too.
    expect(diff.carried, `diff ${i}`).toEqual([first.snapshotId]);
    base = diff.snapshotId;
  }
  expect(resolveRef(stay).textContent).toBe("Stay");
  document.querySelector("button")!.textContent = "Moved on";
  // A changed element gets a new ref; its old one is no longer valid.
  const changed = snap({ since: base });
  expect(changed.elements).toEqual([expect.objectContaining({ name: "Moved on", change: "changed" })]);
  expect(() => resolveRef(stay)).toThrow(/no longer in the page/);
});

it("pages the changed elements with elementOffset against the same earlier snapshot", () => {
  document.body.innerHTML = `<button>Base</button>`;
  const first = snap();
  document.body.insertAdjacentHTML("beforeend", Array.from({ length: 12 }, (_, i) => `<button>New ${i}</button>`).join(""));
  const page1 = snap({ since: first.snapshotId, maxElements: 5 });
  expect(page1.elements.map(e => e.name)).toEqual(["New 0", "New 1", "New 2", "New 3", "New 4"]);
  expect(page1.elementsNextOffset).toBe(5);
  const page2 = snap({ since: first.snapshotId, maxElements: 5, elementOffset: 5 });
  expect(page2.elements.map(e => e.name)).toEqual(["New 5", "New 6", "New 7", "New 8", "New 9"]);
});

it("fingerprints a large table or card from its first words, never its whole text", () => {
  document.body.innerHTML = `<button>First</button><table id="t">${Array.from({ length: 300 }, (_, i) => `<tr><td>row ${i} synthetic cell</td></tr>`).join("")}</table>`;
  const table = document.getElementById("t") as HTMLTableElement;
  // Counted but not listed: only its fingerprint reads it.
  const read = vi.spyOn(Node.prototype, "textContent", "get");
  try { snap({ maxElements: 1 }); expect(read.mock.contexts).not.toContain(table); }
  finally { read.mockRestore(); }
  const first = snap();
  expect(snap({ since: first.snapshotId }).diff).toMatchObject({ changed: 0, unchanged: 2 });
  table.rows[0]!.cells[0]!.textContent = "row 0 edited";
  expect(snap({ since: first.snapshotId }).elements).toEqual([expect.objectContaining({ role: "table", change: "changed" })]);
});

it("sees what a fingerprint holds: attributes in any order, and an ancestor that disables", () => {
  document.body.innerHTML = `<div id="wrap"><a href="/a" title="One">Go</a><button>Act</button></div>`;
  const link = document.querySelector("a")!;
  const first = snap();
  link.removeAttribute("href"); link.setAttribute("href", "/a");
  const reordered = snap({ since: first.snapshotId });
  expect(reordered.diff).toMatchObject({ changed: 0, unchanged: 2 });
  document.getElementById("wrap")!.setAttribute("inert", "");
  const inert = snap({ since: reordered.snapshotId });
  expect(inert.elements.map(e => [e.name, e.change, e.disabled])).toEqual([["Go", "changed", true], ["Act", "changed", true]]);
});

it("keeps the diff text within the same budget and pages it with offset", () => {
  document.body.innerHTML = `<p>start</p>`;
  const first = snap();
  document.body.insertAdjacentHTML("beforeend", Array.from({ length: 400 }, (_, i) => `\n<p>line ${i} ${"x".repeat(40)}</p>`).join(""));
  const diff = snap({ since: first.snapshotId, maxChars: 1000 });
  expect(diff.text.returnedChars).toBeLessThanOrEqual(1000);
  expect(diff.text.truncated).toBe(true);
  const more = snap({ since: first.snapshotId, maxChars: 1000, offset: diff.text.nextOffset! });
  expect(more.text.offset).toBe(diff.text.nextOffset);
  expect(more.text.content).toContain("+ line");
  expect(diff.text.content).not.toContain("start");
});

it.each([["min","2"],["max","300"],["step","2"]])("a range %s change must be in the diff", (attr, value) => {
  document.body.innerHTML = '<input type="range" aria-label="Level" value="20" min="0" max="100">';
  const first = snap();
  document.querySelector("input")!.setAttribute(attr!,value!);
  const diff = snap({since:first.snapshotId});
  expect(diff.elements).toMatchObject([{change:"changed", [attr!]:value}]);
});

it("reads and tracks the displayed option label in a snapshot, query and diff", () => {
  document.body.innerHTML = '<select aria-label="Choice"><option value="s" label="South">S</option><option value="n" label="North">N</option></select>';
  const first = snap();
  expect(first.elements[0]).toMatchObject({value:"South",options:["South","North"]});
  expect(snap({query:"South"}).elements).toHaveLength(1);
  document.querySelectorAll("option")[1]!.label = "North-east";
  expect(snap({since:first.snapshotId}).elements).toMatchObject([{change:"changed",options:["South","North-east"]}]);
});

it("keeps detailed baseline records only for published or carried refs on a long page", () => {
  document.body.innerHTML = Array.from({ length: 80 }, (_, i) => `<button>Action ${i}</button>`).join("");
  const first = snap({ maxElements: 3 });
  expect(baselineOf(first.snapshotId, 0)?.entries).toHaveLength(3);
  const next = snap({ since: first.snapshotId, maxElements: 2 });
  expect(next.diff).toMatchObject({ added: 77, unchanged: 3, removedTotal: 0 });
  expect(next.limits).toContain("since-unshown-added");
  expect(baselineOf(next.snapshotId, 0)?.entries).toHaveLength(5);
  const controls = document.querySelectorAll("button");
  controls[0]!.remove();
  controls[4]!.remove();
  controls[60]!.remove();
  const last = snap({ since: next.snapshotId });
  expect(last.diff).toMatchObject({ added: 74, unchanged: 3, removedTotal: 2 });
  expect(last.diff?.removed.map(item => item.name)).toEqual(["Action 0", "Action 4"]);
});

it("reads nested shadow text without allocating a list of all document elements", () => {
  document.body.innerHTML = '<section></section>';
  const root = document.querySelector("section")!.attachShadow({ mode: "open" });
  root.innerHTML = "<div>Outer</div>";
  root.querySelector("div")!.attachShadow({ mode: "open" }).innerHTML = "<button>Deep</button>";
  const query = vi.spyOn(document, "querySelectorAll");
  try {
    const page = snap();
    expect(page.text.content).toContain("Deep");
    expect(page.elements).toMatchObject([{ name: "Deep", inShadow: true }]);
    expect(query).not.toHaveBeenCalledWith("*");
  } finally { query.mockRestore(); }
});

it("discovers controls and shadow presence in the same document walk on light DOM pages", () => {
  document.body.innerHTML = '<section><div style="cursor:pointer"><span>Outer</span></div><div hidden><button>Hidden</button></div><button>Visible</button></section>';
  const walker = vi.spyOn(document,"createTreeWalker");
  try {
    expect(snap().elements.map(e => e.name)).toEqual(["Outer","Visible"]);
    expect(walker.mock.calls.filter(([root, what]) => root === document && what === NodeFilter.SHOW_ELEMENT)).toHaveLength(1);
  } finally { walker.mockRestore(); }
});

it("does not suppress shadow text from a noninteractive host or expose a hidden host", () => {
  document.body.innerHTML = '<section></section><section style="display:none"></section>';
  const [shown, hidden] = document.querySelectorAll("section");
  shown!.attachShadow({mode:"open"}).innerHTML = "<span>Visible shadow</span>";
  hidden!.attachShadow({mode:"open"}).innerHTML = "<button>Secret shadow</button>";
  const page = snap();
  expect(page.text.content).toContain("Visible shadow");
  expect(page.text.content).not.toContain("Secret shadow");
  expect(page.elements).toHaveLength(0);
});

it("retains direct ref owners without a transitive chain of expired tables", async () => {
  const { tableOfRef } = await import("../src/content/refs");
  document.body.innerHTML = "<button>A</button><button>B</button>";
  const buttons = document.querySelectorAll("button");
  let page = snap();
  const initial = page.elements[0]!.ref;
  for (let i = 0; i < 80; i++) {
    const el = buttons[i%2]!;
    el.setAttribute("aria-pressed", el.getAttribute("aria-pressed") === "true" ? "false" : "true");
    const previous = page;
    page = snap({since: previous.snapshotId});
    expect(page.diff?.unchanged).toBe(1);
    if (i > 0) expect(resolveRef(previous.elements[0]!.ref)).toBe(buttons[(i+1)%2]);
  }
  const retained = new Set([tableOfRef(page.elements[0]!.ref)!]);
  for (const t of retained) for (const owner of t.carried) retained.add(owner);
  expect(retained.size).toBeLessThanOrEqual(22);
  expect(()=>resolveRef(initial)).toThrow();
});
