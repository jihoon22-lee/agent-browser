import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry, resolveRef, sideRefs } from "../src/content/refs";
const options = { snapshotId: 1, frameId: 0, maxChars: 200, offset: 0, checkLayout: false };
beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });
it("bounds giant field values, option labels, hrefs and aggregate snapshot JSON", () => {
  document.body.innerHTML = "<textarea aria-label='large'></textarea><select></select><a>link</a>";
  document.querySelector("textarea")!.value = "x".repeat(500000);
  document.querySelector("select")!.innerHTML = Array.from({ length: 300 }, () => `<option>${"y".repeat(2000)}</option>`).join("");
  document.querySelector("a")!.href = "https://example.test/" + "q".repeat(100000);
  const snapshot = takeSnapshot(options);
  expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(32768);
  expect(snapshot.elements[0]!.value!.length).toBeLessThanOrEqual(512);
  expect(snapshot.limits).toContain("element-fields-truncated");
  // About 2.5 s alone on half a megabyte of fixture data; the default 5 s fails under a parallel suite.
}, 20_000);
it("paginates more than150 elements independently from text offset", () => {
  document.body.innerHTML = Array.from({ length: 175 }, (_, i) => `<button>button${i}</button>`).join("");
  const first = takeSnapshot(options);
  expect(first).toMatchObject({ elementsTotal: 175, elementsOffset: 0, elementsNextOffset: 150 });
  const next = takeSnapshot({ ...options, snapshotId: 2, elementOffset: first.elementsNextOffset! });
  expect(next.elements).toHaveLength(25); expect(next.elements[0]!.name).toBe("button150");
  expect(resolveRef(next.elements[24]!.ref).textContent).toBe("button174");
  expect(next.elementsNextOffset).toBeNull(); expect(next.text.offset).toBe(0);
});
it("numbers refs by the element's place in the frame, and says where a ref past the listed ones is read", () => {
  document.body.innerHTML = Array.from({ length: 45 }, (_, i) => `<input aria-label="field${i + 1}">`).join("");
  const first = takeSnapshot({ ...options, maxElements: 40 });
  expect(first.elements.at(-1)!.ref).toBe("s1f0e40");
  expect(first.elementsNextOffset).toBe(40);
  // A model that continues the numbering names a ref no snapshot printed: the answer is where to read it,
  // not "take a new snapshot", which lists the same forty again.
  let error: any;
  try { resolveRef("s1f0e41"); } catch (thrown) { error = thrown; }
  expect(error).toMatchObject({ code: "STALE_ELEMENT", details: { ref: "s1f0e41", unlisted: true, elementOffset: 40 } });
  expect(error.message).toContain("elementOffset=40");
  expect(error.message).not.toContain("no longer in the page");
  const next = takeSnapshot({ ...options, snapshotId: 2, maxElements: 40, elementOffset: 40 });
  expect(next.elements.map(e => e.ref)).toEqual(["s2f0e41", "s2f0e42", "s2f0e43", "s2f0e44", "s2f0e45"]);
  expect(resolveRef("s2f0e41").getAttribute("aria-label")).toBe("field41");
  expect(resolveRef("s1f0e40").getAttribute("aria-label")).toBe("field40");
  // Before a window that starts later: the offset that lists that element first.
  try { resolveRef("s2f0e7"); } catch (thrown) { error = thrown; }
  expect(error).toMatchObject({ code: "STALE_ELEMENT", details: { unlisted: true, elementOffset: 6 } });
  // A snapshot that is gone, or an element that left the page, is still an ordinary stale ref.
  document.querySelector('[aria-label="field41"]')!.remove();
  try { resolveRef("s2f0e41"); } catch (thrown) { error = thrown; }
  expect(error.details.unlisted).toBeUndefined();
  expect(error.message).toContain("no longer in the page");
  try { resolveRef("s9f0e41"); } catch (thrown) { error = thrown; }
  expect(error.details.unlisted).toBeUndefined();
});
it("points at a next part only when a plain snapshot's list was cut", () => {
  document.body.innerHTML = Array.from({ length: 45 }, (_, i) => `<input aria-label="field${i + 1}">`).join("");
  const stale = (ref: string) => { try { resolveRef(ref); } catch (thrown) { return thrown as any; } throw new Error("resolved"); };
  // The whole list was printed: there is no further part, so the follow-up stays the ordinary one.
  takeSnapshot({ ...options, snapshotId: 3, maxElements: 150 });
  const whole = stale("s3f0e50");
  expect(whole).toMatchObject({ code: "STALE_ELEMENT", details: { ref: "s3f0e50", unlisted: true } });
  expect(whole.details.elementOffset).toBeUndefined();
  expect(whole.message).toContain("e1 to e45");
  expect(whole.message).not.toContain("elementOffset");
  // A filtered list: an offset into it means nothing to a snapshot taken without the filter.
  const found = takeSnapshot({ ...options, snapshotId: 4, maxElements: 3, query: "field4" });
  expect(found.elements.map(e => e.name)).toEqual(["field4", "field40", "field41"]);
  expect(found.elementsTruncated).toBe(true);
  const filtered = stale("s4f0e4");
  expect(filtered.details).toEqual({ ref: "s4f0e4", unlisted: true });
  expect(filtered.message).not.toContain("elementOffset");
  const changed = takeSnapshot({ ...options, snapshotId: 5, maxElements: 40, since: 3 });
  expect(changed.elementsTruncated).toBe(false);
  expect(stale("s5f0e41").details.elementOffset).toBeUndefined();
});
it("gives side refs that resolve like the latest snapshot's own and evict nothing", () => {
  document.body.innerHTML = "<button id='a'>one</button><button id='b'>two</button><button id='c'>three</button>";
  const first = takeSnapshot({ ...options, snapshotId: 11 });
  const held = first.elements[0]!.ref;
  for (let round = 0; round < 8; round++) {
    const [ref] = sideRefs([document.querySelector("#c")!]);
    // The id of the latest snapshot, numbered far past any list position.
    expect(ref).toMatch(/^sbf0e1\d{6}$/);
    expect(resolveRef(ref!)).toBe(document.querySelector("#c"));
  }
  expect(resolveRef(held)).toBe(document.querySelector("#a"));
  // A number in the side range that resolves to nothing is an earlier result's ref that is no longer
  // kept (nobody counts that far): stale, and not answered with a part of the snapshot's list to read.
  expect(() => resolveRef("sbf0e1999999")).toThrow("came with an earlier result and is no longer kept");
});
it("pages the aggregate size bound without losing the next element", () => {
  document.body.innerHTML = Array.from({ length: 160 }, (_, i) => `<textarea aria-label='field${i}'>${"v".repeat(1000)}</textarea>`).join("");
  const first = takeSnapshot(options);
  expect(JSON.stringify(first).length).toBeLessThanOrEqual(32768);
  expect(first.elementsNextOffset).toBe(first.elements.length);
  const next = takeSnapshot({ ...options, snapshotId: 2, elementOffset: first.elementsNextOffset! });
  expect(next.elements[0]!.name).toBe(`field${first.elements.length}`);
  // A number past the size cut was never printed: it is answered like any other unlisted ref.
  const cut = `${first.elements[0]!.ref.replace(/e\d+$/, "")}e${first.elements.length + 1}`;
  expect(() => resolveRef(cut)).toThrow(`e1 to e${first.elements.length} for this frame`);
  expect(next.elements[0]!.ref.endsWith(`e${first.elements.length + 1}`)).toBe(true);
});
it("gives plain tables refs so a second table can be extracted", () => {
  document.body.innerHTML = "<table><tr><td>first</td></tr></table><table><caption>second</caption><tr><td>other</td></tr></table>";
  const snapshot = takeSnapshot(options);
  expect(snapshot.elements.filter(e => e.role === "table")).toHaveLength(2);
  expect(resolveRef(snapshot.elements[1]!.ref)).toBe(document.querySelectorAll("table")[1]);
});

it("bounds escaped control characters and still returns a useful element page", () => {
  document.body.innerHTML = "<p></p><select aria-label='escaped'></select>";
  document.querySelector("p")!.textContent = "\u0001".repeat(50000);
  document.querySelector("select")!.append(...Array.from({ length: 30 }, () => { const option = document.createElement("option"); option.textContent = "\u0001".repeat(500); return option; }));
  const page = takeSnapshot({ ...options, maxChars: 20000 });
  expect(JSON.stringify(page).length).toBeLessThanOrEqual(32768);
  expect(page.elements).toHaveLength(1); expect(page.text.nextOffset).toBe(page.text.returnedChars);
});
