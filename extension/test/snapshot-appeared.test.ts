import { clearMark, markPage, takeSnapshot } from "../src/content/snapshot";
import { resetRegistry, resolveRef } from "../src/content/refs";
import { runAction } from "../src/content/actions";

const options = { snapshotId: 1, frameId: 0, maxChars: 200, offset: 0, checkLayout: false };
const appeared = (snapshotId: number, more = {}) => takeSnapshot({ ...options, snapshotId, appeared: true, ...more });
const add = (html: string) => document.body.insertAdjacentHTML("beforeend", html);
beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); clearMark(); });
afterEach(() => { vi.useRealTimers(); });

it("lists only what came onto the page after the mark, inserted or newly shown, without page text", () => {
  document.body.innerHTML = "<input aria-label='Search'><button>Go</button><ul id='list' hidden><li><a href='/first'>First result</a></li></ul>";
  takeSnapshot({ ...options, snapshotId: 11 });
  markPage(false);
  add("<button id='new'>Suggestion</button><p>plain text</p>");
  document.querySelector<HTMLElement>("#list")!.hidden = false;
  const read = appeared(12);
  expect(read.elements.map(e => [e.role, e.name])).toEqual([["link", "First result"], ["button", "Suggestion"]]);
  expect(read).toMatchObject({ elementsTotal: 2, elementsTruncated: false, text: { content: "", totalChars: 0 } });
  // Numbered after the latest snapshot (11 is "b"), far past any list position.
  expect(read.elements[1]!.ref).toMatch(/^sbf0e1\d{6}$/);
  expect(resolveRef(read.elements[1]!.ref)).toBe(document.querySelector("#new"));
});

it("is no snapshot of the page: refs held from the latest snapshots survive any number of reads", () => {
  document.body.innerHTML = "<button id='a'>one</button>";
  const held = takeSnapshot({ ...options, snapshotId: 11 }).elements[0]!.ref;
  for (let round = 0; round < 8; round++) {
    markPage(false);
    add(`<button>added${round}</button>`);
    expect(appeared(20 + round).elements.map(e => e.name)).toEqual([`added${round}`]);
  }
  expect(resolveRef(held)).toBe(document.querySelector("#a"));
  // A later snapshot is a full one, and still counts everything.
  expect(takeSnapshot({ ...options, snapshotId: 40 }).elementsTotal).toBe(9);
});

it("lists nothing without a mark, after the mark was read once, or when the mark is old", () => {
  document.body.innerHTML = "<button>one</button>";
  takeSnapshot({ ...options, snapshotId: 11 });
  add("<button>two</button>");
  expect(appeared(12).elements).toEqual([]);
  markPage(false);
  add("<button>three</button>");
  expect(appeared(13).elements.map(e => e.name)).toEqual(["three"]);
  add("<button>four</button>");
  expect(appeared(14).elements).toEqual([]);
  // A mark nobody read (a batch step) is not the page before a later input.
  vi.useFakeTimers({ toFake: ["Date"] });
  markPage(false);
  add("<button>five</button>");
  vi.advanceTimersByTime(10_001);
  expect(appeared(15).elements).toEqual([]);
});

it("lists nothing in a frame that has no snapshot to number refs after", () => {
  document.body.innerHTML = "<button>one</button>";
  markPage(false);
  add("<button>two</button>");
  expect(appeared(12)).toMatchObject({ elements: [], elementsTotal: 0 });
});

it("cuts a long list and says how many there were", () => {
  takeSnapshot({ ...options, snapshotId: 11 });
  markPage(false);
  add(Array.from({ length: 5 }, (_, i) => `<button>row${i}</button>`).join(""));
  const read = appeared(12, { maxElements: 2, elementOffset: 3 });
  expect(read.elements.map(e => e.name)).toEqual(["row0", "row1"]);
  expect(read).toMatchObject({ elementsTotal: 5, elementsTruncated: true });
});

it("marks the page before a fill, a select and a scroll change it", async () => {
  document.body.innerHTML = "<input aria-label='City'><select aria-label='Kind'><option>a</option><option>b</option></select>";
  const listed = takeSnapshot({ ...options, snapshotId: 11 }).elements;
  const refOf = (name: string) => listed.find(e => e.name === name)!.ref;
  document.querySelector("input")!.addEventListener("input", () => add("<button>Seoul</button>"));
  await runAction("fill", { ref: refOf("City"), text: "Se", generation: 1 });
  expect(appeared(12).elements.map(e => e.name)).toEqual(["Seoul"]);
  document.querySelector("select")!.addEventListener("change", () => add("<input aria-label='Other kind'>"));
  await runAction("select", { ref: refOf("Kind"), option: "b", generation: 1 });
  expect(appeared(13).elements.map(e => e.name)).toEqual(["Other kind"]);
  // jsdom has no scrolling.
  (document.documentElement as unknown as { scrollBy: () => void }).scrollBy = () => {};
  await runAction("scroll", { direction: "down", generation: 1 });
  add("<a href='/more'>Loaded row</a>");
  expect(appeared(14).elements.map(e => e.name)).toEqual(["Loaded row"]);
});
