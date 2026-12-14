import { extract } from "../src/content/extract";
import { resetRegistry } from "../src/content/refs";
beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });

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
