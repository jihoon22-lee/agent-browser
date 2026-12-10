import { takeSnapshot, type FrameSnapshot } from "../src/content/snapshot";
import { resetRegistry, resolveRef } from "../src/content/refs";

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

it("compares the whole frame, not only the page of elements the earlier snapshot returned", () => {
  document.body.innerHTML = Array.from({ length: 30 }, (_, i) => `<button>Item ${i}</button>`).join("");
  const first = snap({ maxElements: 5 });
  expect(first.elementsNextOffset).toBe(5);
  const diff = snap({ since: first.snapshotId });
  expect(diff.diff).toMatchObject({ added: 0, changed: 0, unchanged: 30, removedTotal: 0 });
  expect(diff.elements).toEqual([]);
  document.querySelectorAll("button")[20]!.setAttribute("disabled", "");
  const later = snap({ since: first.snapshotId });
  expect(later.elements).toEqual([expect.objectContaining({ name: "Item 20", disabled: true, change: "changed" })]);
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
