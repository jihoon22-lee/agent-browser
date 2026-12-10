import { extract, tableToRows } from "../src/content/extract";
import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry } from "../src/content/refs";
beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });
it("expands rowspan and colspan without shifting following row cells", () => {
  document.body.innerHTML = `<table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td rowspan='2'>shared</td><td colspan='2'>wide</td></tr><tr><td>b</td><td>c</td></tr></tbody></table>`;
  expect(tableToRows(document.querySelector("table")!)).toMatchObject({ header: ["A", "B", "C"], rows: [["shared", "wide", "wide"], ["shared", "b", "c"]], colCount: 3, rowCount: 2 });
});
it("rowspan0 extends only through its row group", () => {
  document.body.innerHTML = "<table><tbody><tr><td rowspan='0'>group</td><td>a</td></tr><tr><td>b</td></tr></tbody><tbody><tr><td>x</td><td>y</td></tr></tbody></table>";
  expect(tableToRows(document.querySelector("table")!).rows).toEqual([["group", "a"], ["group", "b"], ["x", "y"]]);
});
it("extracts the second plain table by its snapshot ref", async () => {
  document.body.innerHTML = "<table><tr><td>first</td></tr></table><table><tr><td>second</td></tr></table>";
  const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 500, offset: 0, checkLayout: false });
  expect(snap.elements).toHaveLength(2);
  expect(await extract({ kind: "table", ref: snap.elements[1]!.ref })).toMatchObject({ rows: [["second"]] });
});
it("uses offset as a row cursor and bounds each returned page", async () => {
  document.body.innerHTML = `<table><tr><th>id</th><th>value</th></tr>${Array.from({ length: 50 }, (_, i) => `<tr><td>${i}</td><td>${"value ".repeat(10)}</td></tr>`).join("")}</table>`;
  const seen: string[] = []; let offset = 0;
  do {
    const page = await extract({ kind: "table", maxChars: 200, offset });
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(850);
    const rows = page.rows as string[][]; expect(rows.length).toBeGreaterThan(0); seen.push(...rows.map(row => row[0]!));
    expect(page.rowCount).toBe(50); expect(page.rowsTotal).toBe(50);
    if (page.nextOffset === null) break;
    expect(Number(page.nextOffset)).toBeGreaterThan(offset); offset = Number(page.nextOffset);
  } while (offset < 50);
  expect(seen).toEqual(Array.from({ length: 50 }, (_, i) => String(i)));
});
it("bounds a giant header and cell while advancing to the next row", async () => {
  document.body.innerHTML = `<table><tr><th>${"h".repeat(200000)}</th></tr><tr><td>${"x".repeat(500000)}</td></tr><tr><td>next</td></tr></table>`;
  const page = await extract({ kind: "table", maxChars: 200, offset: 0 });
  expect(JSON.stringify(page).length).toBeLessThanOrEqual(850);
  expect(page.nextOffset).toBe(1); expect(page.limits).toContain("table-cells-truncated");
  expect(await extract({ kind: "table", maxChars: 200, offset: 1 })).toMatchObject({ rows: [["next"]], nextOffset: null });
});

it("bounds the actual table payload even when many columns cannot fit", async () => {
  document.body.innerHTML = `<table><tr>${Array.from({ length: 100 }, (_, i) => `<th>column${i}</th>`).join("")}</tr><tr>${Array.from({ length: 100 }, (_, i) => `<td>value${i}</td>`).join("")}</tr></table>`;
  const page = await extract({ kind: "table", maxChars: 200 });
  expect(JSON.stringify({ header: page.header, rows: page.rows, markdown: page.markdown }).length).toBeLessThanOrEqual(200);
  expect(page.rowsReturned).toBe(1); expect(page.limits).toContain("table-columns-truncated");
});

it("pages through rowspan, colspan and rowspan=0 across page boundaries exactly like the full grid", async () => {
  document.body.innerHTML = `<table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>
    <tbody><tr><td rowspan="3">r1</td><td colspan="2">w1</td></tr><tr><td>b2</td><td rowspan="4">c2</td></tr><tr><td>b3</td></tr><tr><td colspan="2">w4</td></tr></tbody>
    <tbody><tr><td rowspan="0">g</td><td>x5</td><td>y5</td></tr><tr><td>x6</td><td>y6</td></tr><tr><td colspan="2">w7</td></tr></tbody></table>`;
  const expected = [["r1", "w1", "w1"], ["r1", "b2", "c2"], ["r1", "b3", "c2"], ["w4", "w4", "c2"], ["g", "x5", "y5"], ["g", "x6", "y6"], ["g", "w7", "w7"]];
  for (let start = 0; start < expected.length; start++) {
    const page = await extract({ kind: "table", maxChars: 200, offset: start });
    expect(page).toMatchObject({ header: ["A", "B", "C"], rowCount: 7, colCount: 3, offset: start });
    expect(page.rows).toEqual(expected.slice(start, start + (page.rows as string[][]).length));
  }
});

it("extracts a 200,000-cell table page by page without materialising the whole grid", async () => {
  const rows = 20_500, cols = 10; // 200,900 cell elements
  // Every fifth data row starts a two-row rowspan in the first column.
  const cell = (r: number) => r % 5 === 0 ? `<td rowspan="2">S${r}</td>` : r % 5 === 1 ? "" : `<td>A${r}</td>`;
  document.body.innerHTML = `<table><thead><tr>${Array.from({ length: cols }, (_, c) => `<th>H${c}</th>`).join("")}</tr></thead><tbody>${
    Array.from({ length: rows }, (_, r) => `<tr>${cell(r)}${Array.from({ length: cols - 1 }, (_, c) => `<td>${r}.${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const expectedRow = (r: number) => [r % 5 === 0 ? `S${r}` : r % 5 === 1 ? `S${r - 1}` : `A${r}`, ...Array.from({ length: cols - 1 }, (_, c) => `${r}.${c}`)];
  const first = await extract({ kind: "table", maxChars: 4000, offset: 0 });
  expect(first).toMatchObject({ rowCount: rows, colCount: cols, rowsTotal: rows, offset: 0 });
  expect(first.header).toEqual(Array.from({ length: cols }, (_, c) => `H${c}`));
  expect(first.rows).toEqual(Array.from({ length: (first.rows as string[][]).length }, (_, r) => expectedRow(r)));
  expect(Number(first.nextOffset)).toBe((first.rows as string[][]).length);
  // A page that starts inside a rowspan carries the spanning cell's text.
  const inside = await extract({ kind: "table", maxChars: 4000, offset: 12_346 });
  expect((inside.rows as string[][])[0]).toEqual(expectedRow(12_346));
  expect((inside.rows as string[][])[0]![0]).toBe("S12345");
  const tail = await extract({ kind: "table", maxChars: 4000, offset: rows - 3 });
  expect(tail.rows).toEqual([expectedRow(rows - 3), expectedRow(rows - 2), expectedRow(rows - 1)]);
  expect(tail.nextOffset).toBeNull();
}, 120_000);

it("extracts a large ARIA grid page by page", async () => {
  const rows = 12_000, cols = 10;
  document.body.innerHTML = `<div role="grid"><div role="row">${Array.from({ length: cols }, (_, c) => `<span role="columnheader">H${c}</span>`).join("")}</div>${
    Array.from({ length: rows }, (_, r) => `<div role="row">${Array.from({ length: cols }, (_, c) => `<span role="gridcell">${r}.${c}</span>`).join("")}</div>`).join("")}</div>`;
  const page = await extract({ kind: "table", maxChars: 2000, offset: 11_998 });
  expect(page).toMatchObject({ rowCount: rows, colCount: cols, nextOffset: null });
  expect(page.header).toEqual(Array.from({ length: cols }, (_, c) => `H${c}`));
  expect(page.rows).toEqual([11_998, 11_999].map(r => Array.from({ length: cols }, (_, c) => `${r}.${c}`)));
}, 120_000);

it("rejects a table whose structure exceeds the per-call work bound instead of hanging", async () => {
  document.body.innerHTML = `<table>${'<tr><td colspan="1000">x</td></tr>'.repeat(3_000)}</table>`;
  const started = performance.now();
  await expect(extract({ kind: "table", maxChars: 2000 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  expect(performance.now() - started).toBeLessThan(10_000);
  // Nested ARIA rows make every row search revisit the rows below it; that traversal is bounded too.
  document.body.innerHTML = `<div role="grid">${'<div role="row"><span role="gridcell">x</span>'.repeat(2_500)}${"</div>".repeat(2_500)}</div>`;
  // (jsdom selector matching is far slower than Chrome's, so only the rejection is asserted here.)
  await expect(extract({ kind: "table", maxChars: 2000 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
}, 120_000);
