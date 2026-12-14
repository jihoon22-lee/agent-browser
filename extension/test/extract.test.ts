import { runAction } from "../src/content/actions";
import { resetRegistry } from "../src/content/refs";
import { tableToRows } from "../src/content/extract";

beforeEach(() => { resetRegistry(); });

it("extracts table rows exactly, keeping commas and pipes", async () => {
  document.body.innerHTML = `<table><thead><tr><th>항목</th><th>값</th></tr></thead>
    <tbody><tr><td>가격</td><td>12,000원</td></tr><tr><td>비고</td><td>a | b, c</td></tr></tbody></table>`;
  const r = await runAction("extract", { kind: "table", maxChars: 8000, offset: 0, generation: 1 });
  expect(r).toMatchObject({ header: ["항목", "값"], rows: [["가격", "12,000원"], ["비고", "a | b, c"]], rowCount: 2, colCount: 2 });
  expect((r as { markdown: string }).markdown).toContain("a \\| b, c");
});

it("expands colspan", async () => {
  document.body.innerHTML = `<table><tr><td colspan="2">합계</td></tr><tr><td>1</td><td>2</td></tr></table>`;
  const r = await runAction("extract", { kind: "table", maxChars: 8000, offset: 0, generation: 1 });
  expect((r as { rows: string[][] }).rows[0]).toEqual(["합계", "합계"]);
});

it("selection extract fails clearly when nothing is selected", async () => {
  document.body.innerHTML = `<p>본문</p>`;
  await expect(runAction("extract", { kind: "selection", maxChars: 8000, offset: 0, generation: 1 })).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
});

it("text extract is sliced by characters", async () => {
  document.body.innerHTML = `<p>${"나".repeat(300)}</p>`;
  const r = await runAction("extract", { kind: "text", maxChars: 200, offset: 0, generation: 1 });
  expect(r).toMatchObject({ text: { returnedChars: 200, truncated: true, nextOffset: 200, totalChars: 300 } });
});

it("reads table cells as rendered text: breaks and blocks separate words, hidden text is left out", () => {
  document.body.innerHTML = `<table><tr><td>Seoul<br>Korea</td><td><div>12</div><div>34</div></td>
    <td>shown<span style="display:none">secret</span><script>var x = 1;</script><span hidden>gone</span></td><td><mark>A-10</mark>02</td></tr></table>`;
  expect(tableToRows(document.querySelector("table")!).rows).toEqual([["Seoul Korea", "12 34", "shown", "A-1002"]]);
});
it("does not cap a long cell at the row-search limit", () => {
  document.body.innerHTML = `<table><tr><td><b>${"word ".repeat(400)}</b></td></tr></table>`;
  expect(tableToRows(document.querySelector("table")!).rows[0]![0]!.length).toBe(1999);
});

it("treats thead td cells as headers and extracts ARIA role=grid tables inside shadow DOM", async () => {
  document.body.innerHTML = `<table><thead><tr><td>Col A</td><td>Col B</td></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>`;
  const htmlTable = await runAction("extract", { kind: "table", maxChars: 8000, offset: 0, generation: 1 });
  expect(htmlTable).toMatchObject({ header: ["Col A", "Col B"], rows: [["1", "2"]] });

  document.body.innerHTML = `<div id="host"></div>`;
  const shadow = document.getElementById("host")!.attachShadow({ mode: "open" });
  shadow.innerHTML = `<div role="grid">
    <div role="row"><div role="columnheader">Name</div><div role="columnheader">Score</div></div>
    <div role="row"><div role="gridcell">Alice</div><div role="gridcell">95</div></div>
  </div>`;
  const ariaTable = await runAction("extract", { kind: "table", maxChars: 8000, offset: 0, generation: 1 });
  expect(ariaTable).toMatchObject({ header: ["Name", "Score"], rows: [["Alice", "95"]], rowCount: 1, colCount: 2 });
});

it("terminates when a complete emoji is the smallest possible table cell", async () => {
  const text = await import("../src/content/text");
  const clip = text.clipText;
  let count = 0;
  // A synchronous infinite loop would block Vitest's own timeout.
  const spy = vi.spyOn(text, "clipText").mockImplementation((v, n) => {
    if (++count > 100) throw Error("No progress shortening a table cell");
    return clip(v, n);
  });
  try {
    document.body.innerHTML = '<table><tr>' + '<th>🔵</th>'.repeat(4) + '</tr><tr><td>A</td></tr></table>';
    const r = await runAction("extract", {kind:"table", maxChars:200});
    expect(r).toMatchObject({rowsReturned:1, nextOffset:null, limits:["table-cells-truncated"]});
    expect(JSON.stringify(r)).not.toContain("\\ud83d");
  } finally { spy.mockRestore(); }
});
