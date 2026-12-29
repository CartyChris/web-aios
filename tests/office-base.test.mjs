/* Base: tables from CSV, queries, and changes to whole columns. */
import test from "node:test";
import assert from "node:assert/strict";
import { inferType, inferColumn, coerce } from "../.test-build/office/basedb.js";
import { tableFromGrid } from "../.test-build/office/basetable.js";
import { parseCsv } from "../.test-build/office/sheetio.js";
import { parseBase } from "../.test-build/office/files.js";

test("base CSV: leading zeros, long ids, times and impossible dates stay text", () => {
  assert.equal(inferType(["01234", "90210"]), "text");
  assert.equal(inferType(["12345678901234567890"]), "text");
  assert.equal(inferType(["2026-01-02T10:30"]), "text");
  assert.equal(inferType(["2026-02-30"]), "text", "the date field would show it as empty");
  assert.equal(inferType(["1,5", "2,5"]), "text", "a decimal comma is not 15");
  assert.equal(inferType(["1e999"]), "text");
  for (const ok of [["0", "0.5", "-0.25", ".5"], ["1,200", "3"], ["9007199254740991"], ["0.30000000000000004"], ["1e5"]]) assert.equal(inferType(ok), "number", ok.join());
  assert.equal(inferColumn(["2026-01-02 09:00", "2026-01-03"]).why, "dates with a time");
  assert.equal(inferColumn(["a", "b"]).why, undefined, "ordinary text needs no explanation");
});

test("base CSV: one odd value late in a long column is not dropped", () => {
  const t = tableFromGrid([["n"], ...Array.from({ length: 300 }, (_, i) => [String(i)]), ["n/a"]], "x.csv", []).table;
  assert.equal(t.rows[300][0], "n/a");
});

test("base CSV: the summary names each column kept as text and why; other values convert", () => {
  const { table, summary } = tableFromGrid(parseCsv("zip,id,seen,qty\n01234,12345678901234567890,2026-01-02T10:30,\"1,200\"\n90210,5,2026-01-03T00:00,7\n"), "My People.csv", []);
  assert.equal(table.name, "my_people");
  assert.deepEqual(table.columns.map((c) => c.type), ["text", "text", "text", "number"]);
  assert.deepEqual(table.rows[0], ["01234", "12345678901234567890", "2026-01-02T10:30", 1200]);
  assert.equal(summary, "Imported 2 rows into my_people. Kept as text so nothing is lost: zip (leading zeros), id (numbers too long to store exactly), seen (dates with a time).");
});

test("base CSV: repeated headers, long rows and a used table name survive a save and reopen", () => {
  const tables = [{ name: "Data", columns: [], rows: [] }, { name: "data_2", columns: [], rows: [] }];
  const { table } = tableFromGrid([["a", "A", ""], ["1", "2", "3", "4"]], "data.csv", tables);
  assert.deepEqual(table.columns.map((c) => c.name), ["a", "A_2", "col3", "col4"]);
  assert.deepEqual(table.rows, [[1, 2, 3, 4]]);
  const back = parseBase(JSON.parse(JSON.stringify({ tables: [...tables, table], queries: [] })));
  assert.deepEqual(back.tables[2], table);
  const big = tableFromGrid([["n"], ...Array.from({ length: 100_001 }, () => ["1"])], "b.csv", []);
  assert.equal(big.table.rows.length, 100_000);
  assert.match(big.summary, /1 more row did not fit/);
});

test("base: spaces are not the number 0", () => assert.equal(coerce("  ", "number"), null));
