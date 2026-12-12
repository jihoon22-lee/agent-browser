import { clearMarks, markPage, readAppeared, takeSnapshot } from "../src/content/snapshot";
import { resetRegistry, resolveRef } from "../src/content/refs";
import { endWatch, watchChanges } from "../src/content/observe";
import { runAction } from "../src/content/actions";
import { ProtocolError } from "../src/protocol/errors";

const options = { snapshotId: 1, frameId: 0, maxChars: 200, offset: 0, checkLayout: false };
const appeared = (mark: number, more = {}) => takeSnapshot({ ...options, snapshotId: 0, appeared: mark, ...more });
const add = (html: string) => document.body.insertAdjacentHTML("beforeend", html);
beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); clearMarks(); });
afterEach(() => { endWatch(); vi.useRealTimers(); });

it("lists only what came onto the page after the mark, inserted or newly shown, without page text", () => {
  document.body.innerHTML = "<input aria-label='Search'><button>Go</button><ul id='list' hidden><li><a href='/first'>First result</a></li></ul>";
  takeSnapshot({ ...options, snapshotId: 11 });
  markPage(1, false);
  add("<button id='new'>Suggestion</button><p>plain text</p>");
  document.querySelector<HTMLElement>("#list")!.hidden = false;
  const read = appeared(1);
  expect(read.elements.map(e => [e.role, e.name])).toEqual([["link", "First result"], ["button", "Suggestion"]]);
  expect(read).toMatchObject({ elementsTotal: 2, elementsTruncated: false, text: { content: "", totalChars: 0 } });
  // Numbered after the latest snapshot (11 is "b"), far past any list position.
  expect(read.elements[1]!.ref).toMatch(/^sbf0e1\d{6}$/);
  expect(resolveRef(read.elements[1]!.ref)).toBe(document.querySelector("#new"));
});

it("is no snapshot of the page: refs held from the latest snapshots survive any number of reads", () => {
  document.body.innerHTML = "<button id='a'>one</button>";
  const held = takeSnapshot({ ...options, snapshotId: 11 }).elements[0]!.ref;
  for (let round = 0; round < 12; round++) {
    markPage(round, false);
    add(`<button>added${round}</button>`);
    expect(appeared(round).elements.map(e => e.name)).toEqual([`added${round}`]);
  }
  expect(resolveRef(held)).toBe(document.querySelector("#a"));
  // A later snapshot is a full one, and still counts everything.
  expect(takeSnapshot({ ...options, snapshotId: 40 }).elementsTotal).toBe(13);
});

it("answers from its own input's mark, and gives the same answer when read again", () => {
  document.body.innerHTML = "<button>one</button>";
  takeSnapshot({ ...options, snapshotId: 11 });
  add("<button>two</button>");
  expect(appeared(7).elements, "no input was marked 7").toEqual([]);
  markPage(7, false);
  add("<button>three</button>");
  expect(appeared(7).elements.map(e => e.name)).toEqual(["three"]);
  // A read the background had to repeat (the page's address changed while it waited) loses nothing.
  expect(appeared(7).elements.map(e => e.name)).toEqual(["three"]);
  // A second input sent with the first has its own mark: neither takes the other's.
  markPage(8, false);
  add("<button>four</button>");
  expect(appeared(7).elements.map(e => e.name)).toEqual(["three", "four"]);
  expect(appeared(8).elements.map(e => e.name)).toEqual(["four"]);
});

it("lists nothing from a mark that is old", () => {
  takeSnapshot({ ...options, snapshotId: 11 });
  vi.useFakeTimers({ toFake: ["Date"] });
  markPage(1, false);
  add("<button>late</button>");
  vi.advanceTimersByTime(10_001);
  expect(appeared(1).elements).toEqual([]);
});

it("lists nothing in a frame that has no snapshot to number refs after", () => {
  document.body.innerHTML = "<button>one</button>";
  markPage(1, false);
  add("<button>two</button>");
  expect(appeared(1)).toMatchObject({ elements: [], elementsTotal: 0 });
});

it("cuts a long list and says how many there were", () => {
  takeSnapshot({ ...options, snapshotId: 11 });
  markPage(1, false);
  add(Array.from({ length: 5 }, (_, i) => `<button>row${i}</button>`).join(""));
  const read = appeared(1, { maxElements: 2, elementOffset: 3 });
  expect(read.elements.map(e => e.name)).toEqual(["row0", "row1"]);
  expect(read).toMatchObject({ elementsTotal: 5, elementsTruncated: true });
});

it("a ref from an earlier result that is no longer kept is stale, not a number counted past the list", () => {
  document.body.innerHTML = "<button>one</button>";
  takeSnapshot({ ...options, snapshotId: 11, maxElements: 1 });
  markPage(1, false);
  add("<button>first</button>");
  const old = appeared(1).elements[0]!.ref;
  for (let round = 2; round < 11; round++) { markPage(round, false); add(`<button>later${round}</button>`); appeared(round); }
  let error: unknown;
  try { resolveRef(old); } catch (e) { error = e; }
  expect(error).toBeInstanceOf(ProtocolError);
  expect((error as ProtocolError).code).toBe("STALE_ELEMENT");
  expect((error as ProtocolError).details).toEqual({ ref: old });
  expect((error as ProtocolError).message).not.toMatch(/never listed|elementOffset/);
});

it("marks the page only for a fill or select that carries a mark, once its target is found", async () => {
  document.body.innerHTML = "<input aria-label='City'><select aria-label='Kind'><option>a</option><option>b</option></select>";
  const listed = takeSnapshot({ ...options, snapshotId: 11 }).elements;
  const refOf = (name: string) => listed.find(e => e.name === name)!.ref;
  document.querySelector("input")!.addEventListener("input", () => add("<button>Seoul</button>"));
  const filled = await runAction("fill", { ref: refOf("City"), text: "Se", generation: 1, mark: 21 });
  expect(filled.marked).toBe(21);
  expect(appeared(21).elements.map(e => e.name)).toEqual(["Seoul"]);
  document.querySelector("select")!.addEventListener("change", () => add("<input aria-label='Other kind'>"));
  const selected = await runAction("select", { ref: refOf("Kind"), option: "b", generation: 1, mark: 22 });
  expect(selected.marked).toBe(22);
  expect(appeared(22).elements.map(e => e.name)).toEqual(["Other kind"]);
  // A batch step carries no mark: nothing says there is one to read, and the page is not walked for it.
  add(Array.from({ length: 60 }, (_, i) => `<button>filler${i}</button>`).join(""));
  const styled = vi.spyOn(window, "getComputedStyle");
  const step = await runAction("fill", { ref: refOf("City"), text: "Seo", generation: 1 });
  expect(step).not.toHaveProperty("marked");
  const plain = styled.mock.calls.length;
  await runAction("fill", { ref: refOf("City"), text: "Seou", generation: 1, mark: 25 });
  expect(plain).toBeLessThan(60);
  expect(styled.mock.calls.length - plain).toBeGreaterThanOrEqual(60);
  styled.mockRestore();
  // An input that never reached a target leaves no mark behind.
  await expect(runAction("fill", { ref: "sbf0e99", text: "x", generation: 1, mark: 23 })).rejects.toMatchObject({ code: "STALE_ELEMENT" });
  expect(appeared(23).elements).toEqual([]);
  // A scroll is not asked about.
  (document.documentElement as unknown as { scrollBy: () => void }).scrollBy = () => {};
  expect(await runAction("scroll", { direction: "down", generation: 1, mark: 24 })).not.toHaveProperty("marked");
});

describe("readAppeared", () => {
  const settle = <T>(work: Promise<T>) => { let outcome: T | undefined; void work.then(value => { outcome = value; }); return () => outcome; };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); });
  const input = (html: string, mark: number) => {
    document.body.innerHTML = html;
    takeSnapshot({ ...options, snapshotId: 11 });
    // As the content script does when an input command arrives, then the action marks the page.
    watchChanges();
    markPage(mark, false, document.querySelector("input")!);
  };

  it("a page the input did not change is read after one quiet window", async () => {
    input("<input aria-label='Name'>", 1);
    await vi.advanceTimersByTimeAsync(60);
    const read = settle(readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 }));
    await vi.advanceTimersByTimeAsync(399);
    expect(read()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(read()).toMatchObject({ elements: [], elementsTotal: 0 });
  });

  it("a page that has already stopped changing is read at once", async () => {
    input("<input aria-label='Name'>", 1);
    add("<button>Clear</button>"); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    const read = await readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 });
    expect(read.elements.map(e => e.name)).toEqual(["Clear"]);
  });

  it("a page still changing is read when it stops", async () => {
    input("<input aria-label='Name'>", 1);
    const read = settle(readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 }));
    for (let row = 0; row < 3; row++) { await vi.advanceTimersByTimeAsync(300); add(`<button>row${row}</button>`); await Promise.resolve(); }
    await vi.advanceTimersByTimeAsync(399);
    expect(read()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(read()!.elements.map(e => e.name)).toEqual(["row0", "row1", "row2"]);
  });

  it("a field that announces choices is given time for the first one, after a pause and a request", async () => {
    input("<input role='combobox' aria-label='City'>", 1);
    const read = settle(readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 }));
    // Nothing yet when the quiet window ends: a plain field would be answered here.
    await vi.advanceTimersByTimeAsync(700);
    expect(read()).toBeUndefined();
    add("<button>Seoul</button>"); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(400);
    expect(read()!.elements.map(e => e.name)).toEqual(["Seoul"]);
  });

  it("gives up on choices that never come 1.2 s after the input, and at once without time to wait", async () => {
    input("<input aria-autocomplete='list' aria-label='City'>", 1);
    const read = settle(readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 }));
    await vi.advanceTimersByTimeAsync(1199);
    expect(read()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(read()).toMatchObject({ elements: [] });
    input("<input role='combobox' aria-label='City'>", 2);
    expect(await readAppeared({ appeared: 2, frameId: 0, waitMs: 0 })).toMatchObject({ elements: [] });
    expect(await readAppeared({ appeared: 99, frameId: 0, waitMs: 1500 }), "no such mark: nothing to wait for").toMatchObject({ elements: [] });
  });

  it("stops waiting when its command is stopped", async () => {
    input("<input role='combobox' aria-label='City'>", 1);
    const stop = new AbortController();
    const read = readAppeared({ appeared: 1, frameId: 0, waitMs: 1500 }, stop.signal, () => { if (stop.signal.aborted) throw new ProtocolError("CANCELLED", "stopped"); });
    const failed = read.then(() => undefined, (e: ProtocolError) => e.code);
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await failed).toBe("CANCELLED");
  });
});
