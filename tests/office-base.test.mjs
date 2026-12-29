/* Base: tables from CSV, queries, and changes to whole columns. */
import test from "node:test";
import assert from "node:assert/strict";
import { inferType, inferColumn, coerce, runQuery } from "../.test-build/office/basedb.js";
import { FUNCTIONS } from "../.test-build/office/sqlfns.js";
import { SQL_SYSTEM } from "../.test-build/office/ai.js";
import { tableFromGrid, convertColumn, tableFromResult, cellsFromResult, chartFromResult } from "../.test-build/office/basetable.js";
import { parseCsv } from "../.test-build/office/sheetio.js";
import { parseBase, parseSheetFile, SHEET_VERSION } from "../.test-build/office/files.js";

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

/* ── queries ─────────────────────────────────────────────────────────────── */

const col = (s) => s.split(" ").map((c) => { const [name, type = "text"] = c.split(":"); return { name, type }; });
const db = [
  { name: "t", columns: col("zip st n:number d:date"), rows: [["01234", "done", 3, "2025-01-02"], ["1234", "open", 5, "2026-01-02"], ["é", null, 10, "2026-02-02"], ["e", "open", null, null]] },
  { name: "customers", columns: col("id:number name city"), rows: [[1, "Ann", "Oslo"], [2, "Bo", null], [3, "Cy", "Rome"]] },
  { name: "orders", columns: col("id:number customer:number amount:number day:date"), rows: [[10, 1, 50, "2026-01-31"], [11, 1, 70, "2026-02-01"], [12, 2, 5, "2025-12-31"], [13, null, 9, null]] },
  { name: "empty", columns: col("id:number end left"), rows: [] },
];
const rows = (sql, today) => runQuery(db, sql, 10_000, today).rows;
const one = (expr) => rows(`SELECT ${expr} FROM t LIMIT 1`, "2026-12-29")[0][0];

test("SQL: text is compared as text; only case is ignored", () => {
  assert.equal(rows("SELECT n FROM t WHERE zip='01234'").length, 1);
  assert.equal(rows("SELECT zip FROM t WHERE zip='e'").length, 1);
  assert.deepEqual(rows("SELECT zip FROM t WHERE zip = 1234"), [["1234"]], "a postcode with a leading zero is not a number");
  assert.equal(one("'Ann' = 'ANN'"), true);
  assert.equal(one("'10' < '9'"), true);
  assert.deepEqual(rows("SELECT n FROM t WHERE n > '4' ORDER BY n"), [[5], [10]], "a quoted number still compares with a number");
  assert.deepEqual(rows("SELECT zip FROM t ORDER BY zip"), [["01234"], ["1234"], ["e"], ["é"]]);
});

test("SQL: an empty value makes a condition unknown, through NOT, AND, OR, IN and BETWEEN", () => {
  assert.deepEqual(rows("SELECT zip FROM t WHERE NOT st='done'"), [["1234"], ["e"]]);
  const table = { "NULL = NULL": null, "NOT NULL": null, "NULL AND FALSE": false, "FALSE AND NULL": false, "NULL AND TRUE": null, "NULL OR TRUE": true, "NULL OR FALSE": null, "1 IN (2, NULL)": null, "1 IN (1, NULL)": true, "1 NOT IN (2, NULL)": null, "NULL IN (1)": null, "5 BETWEEN 1 AND NULL": null, "0 BETWEEN 1 AND NULL": false, "0 NOT BETWEEN 1 AND NULL": true, "NULL LIKE 'a'": null, "1 + NULL": null, "'a' || NULL": null };
  for (const [e, v] of Object.entries(table)) assert.equal(one(`(${e})`), v, e);
  assert.deepEqual(rows("SELECT name FROM customers WHERE id NOT IN (SELECT customer FROM orders)"), [], "one unknown customer means none is surely absent");
  assert.deepEqual(rows("SELECT name FROM customers WHERE id NOT IN (SELECT customer FROM orders WHERE customer IS NOT NULL)"), [["Cy"]]);
  assert.equal(rows("SELECT id FROM orders WHERE customer NOT IN (SELECT id FROM empty)").length, 4);
});

test("SQL: GROUP BY by position and name, HAVING by name, COUNT(DISTINCT)", () => {
  assert.deepEqual(rows("SELECT st, COUNT(*) FROM t GROUP BY 1"), [["done", 1], ["open", 2], [null, 1]]);
  assert.deepEqual(rows("SELECT YEAR(d) AS y, COUNT(*) FROM t GROUP BY y ORDER BY y"), [[null, 1], [2025, 1], [2026, 2]]);
  assert.deepEqual(rows("SELECT st, COUNT(*) AS c FROM t GROUP BY st HAVING c>1"), [["open", 2]]);
  assert.deepEqual(rows("SELECT st, SUM(n) AS n FROM t GROUP BY st HAVING n > 5"), [[null, 10]], "n is the total, not the first row's n");
  assert.deepEqual(rows("SELECT COUNT(DISTINCT st), COUNT(st), SUM(DISTINCT 2) FROM t"), [[2, 3, 2]]);
  assert.deepEqual(rows("SELECT st FROM t GROUP BY st ORDER BY COUNT(*) DESC, st LIMIT 1"), [["open"]]);
  assert.deepEqual(rows("SELECT COUNT(*), SUM(id) FROM empty"), [[0, null]]);
});

test("SQL: joins, short names and whose column is whose", () => {
  assert.deepEqual(rows("SELECT c.name, o.amount FROM customers c JOIN orders o ON o.customer = c.id ORDER BY o.id"), [["Ann", 50], ["Ann", 70], ["Bo", 5]]);
  assert.deepEqual(rows("SELECT name, COUNT(o.id) AS n FROM customers AS c LEFT OUTER JOIN orders o ON c.id = o.customer GROUP BY c.id ORDER BY n DESC, name"), [["Ann", 2], ["Bo", 1], ["Cy", 0]]);
  assert.deepEqual(rows("SELECT c.name, o.id FROM customers c LEFT JOIN orders o ON c.id = o.customer AND o.amount > 60 ORDER BY c.id"), [["Ann", 11], ["Bo", null], ["Cy", null]], "a condition in ON keeps the left row");
  assert.equal(rows("SELECT * FROM customers CROSS JOIN orders").length, 12);
  assert.deepEqual(rows("SELECT name FROM customers c, orders o WHERE c.id = o.customer AND amount = 5"), [["Bo"]]);
  assert.deepEqual(rows("SELECT a.name, b.name FROM customers a INNER JOIN customers b ON a.id < b.id"), [["Ann", "Bo"], ["Ann", "Cy"], ["Bo", "Cy"]]);
  assert.deepEqual(rows("SELECT c.name, x.end FROM orders o JOIN customers c ON c.id = o.customer LEFT JOIN empty x ON x.id = o.id WHERE amount > 60"), [["Ann", null]]);
  const star = runQuery(db, "SELECT * FROM customers c JOIN orders o ON c.id = o.customer LIMIT 1");
  assert.deepEqual(star.columns, ["c.id", "name", "city", "o.id", "customer", "amount", "day"]);
  assert.deepEqual(star.rows, [[1, "Ann", "Oslo", 10, 1, 50, "2026-01-31"]]);
  assert.deepEqual(runQuery(db, "SELECT o.*, name FROM customers c JOIN orders o ON c.id = o.customer").columns, ["id", "customer", "amount", "day", "name"]);
  assert.deepEqual(runQuery([{ name: "d", columns: col("a a"), rows: [["x", "y"]] }], "SELECT * FROM d").rows, [["x", "y"]], "an older file can hold two columns of one name");
});

test("SQL: a join on an equal column of 5,000 by 5,000 rows is quick; one without is refused", () => {
  const n = 5000, seq = Array.from({ length: n }, (_, i) => i);
  const big = [{ name: "a", columns: col("id:number k"), rows: seq.map((i) => [i, `k${i}`]) }, { name: "b", columns: col("id:number k"), rows: seq.map((i) => [n - i, `K${i}`]) }];
  for (const sql of ["SELECT COUNT(*) FROM a JOIN b ON a.k = b.k", "SELECT COUNT(*) FROM a LEFT JOIN b ON LOWER(a.k) = LOWER(b.k) AND a.id >= 0", "SELECT COUNT(*) FROM a, b WHERE a.k = b.k", "SELECT COUNT(*) FROM a WHERE k IN (SELECT k FROM b)"]) {
    const t = performance.now();
    assert.deepEqual(runQuery(big, sql).rows, [[n]], sql);
    assert.ok(performance.now() - t < 1000, `${sql}: ${performance.now() - t} ms`);
  }
  assert.throws(() => runQuery(big, "SELECT COUNT(*) FROM a CROSS JOIN b"), /Joining b makes too many rows \(line 1, column 35\)/);
});

test("SQL: a query inside FROM and IN, UNION and UNION ALL", () => {
  assert.deepEqual(rows("SELECT q.name, q.total FROM (SELECT c.name, SUM(o.amount) AS total FROM customers c JOIN orders o ON c.id=o.customer GROUP BY c.name) AS q WHERE total > 10"), [["Ann", 120]]);
  assert.deepEqual(rows("SELECT name FROM customers WHERE id IN (SELECT customer FROM orders WHERE amount > 10)"), [["Ann"]]);
  assert.deepEqual(rows("SELECT id FROM (SELECT id FROM orders ORDER BY id DESC LIMIT 2) x ORDER BY id"), [[12], [13]]);
  assert.deepEqual(rows("SELECT id AS k FROM customers UNION SELECT customer FROM orders ORDER BY k DESC"), [[3], [2], [1], [null]]);
  assert.deepEqual(rows("SELECT 1 FROM customers UNION ALL SELECT 2 FROM customers ORDER BY 1 DESC LIMIT 4"), [[2], [2], [2], [1]]);
  assert.throws(() => rows("SELECT id FROM t UNION SELECT id, name FROM customers"), /No column "id" in t/);
  assert.throws(() => rows("SELECT id FROM orders UNION SELECT id, name FROM customers"), /same number of columns, not 1 and 2/);
  assert.throws(() => rows("SELECT id FROM orders WHERE id IN (SELECT id, name FROM customers)"), /one column, not 2/);
});

test("SQL: CASE", () => {
  assert.deepEqual(rows("SELECT CASE WHEN n >= 5 THEN 'big' WHEN n < 5 THEN 'small' ELSE 'none' END AS size FROM t"), [["small"], ["big"], ["big"], ["none"]]);
  assert.deepEqual(rows("SELECT SUM(CASE st WHEN 'open' THEN 1 ELSE 0 END) FROM t"), [[2]]);
  assert.equal(one("CASE NULL WHEN NULL THEN 1 END"), null);
});

test("SQL: words that came with joins and CASE still work as column names", () => {
  const cal = [{ name: "cal", columns: col("start end left on case union"), rows: [["9", "10", "a", "b", "c", "d"]] }];
  assert.deepEqual(runQuery(cal, "SELECT start, end, left, on, case, union FROM cal WHERE end = '10' ORDER BY end").rows, [["9", "10", "a", "b", "c", "d"]]);
  assert.deepEqual(runQuery(cal, "SELECT \"left\".start FROM cal \"left\"").rows, [["9"]]);
});

test("SQL: text, number and date functions", () => {
  const table = {
    "COALESCE(NULL, 2)": 2, "IFNULL(NULL, 'x')": "x", "NULLIF(1, 1)": null, "TRIM('  a ')": "a", "REPLACE('a-b-c', '-', '')": "abc", "'a' || 1": "a1",
    "CONCAT('a', NULL, 'b')": "ab", "LEFT('hello', 2)": "he", "RIGHT('hello', 2)": "lo", "RIGHT('hello', 0)": "", "SUBSTR('hello', 2, 3)": "ell", "SUBSTR('hello', -3)": "llo", "INSTR('hello', 'l')": 3,
    "FLOOR(-1.5)": -2, "CEIL(1.2)": 2, "MOD(7, 0)": null, "ROUND(2.345, 1)": 2.3,
    "DAY('2026-01-31')": 31, "QUARTER('2026-05-01')": 2, "WEEKDAY('2026-12-29')": 2, "DATEDIFF('2026-03-01', '2026-02-01')": 28,
    "ADD_DAYS('2026-12-29', 5)": "2027-01-03", "ADD_MONTHS('2026-01-31', 1)": "2026-02-28", "ADD_MONTHS('2026-01-15', -2)": "2025-11-15",
    "STRFTIME('%Y-%m', '2026-05-01')": "2026-05", "DATE('2026-05-01T10:30')": "2026-05-01", "TODAY()": "2026-12-29", "CURRENT_DATE": "2026-12-29", "DAY('soon')": null, "DAY('2026-02-30')": null, "UPPER(NULL)": null,
  };
  for (const [e, v] of Object.entries(table)) assert.equal(one(e), v, e);
});

test("SQL: an error names the word and where it is", () => {
  const says = (sql, re) => assert.throws(() => rows(sql), re, sql);
  says("SELECT zip\nFROM t WHERE", /The query ends too early \(line 2, column 13\)/);
  says("SELECT zip FORM t", /Expected FROM, found "t" \(line 1, column 17\)/);
  says("DELETE FROM t", /Expected SELECT, found "DELETE" \(line 1, column 1\)\. Queries only read/);
  says("SELECT nope FROM empty", /No column "nope" in empty \(line 1, column 8\)\. Columns: id, end, left\./);
  says("SELECT id FROM customers c JOIN orders o ON c.id = o.customer", /"id" is in more than one table \(line 1, column 8\)\. Write c\.id or o\.id\./);
  says("SELECT customers.id FROM customers c", /No table "customers" in this query .* Tables: c\./);
  says("SELECT id FROM customers WHERE name = \"Ann\"", /use single quotes: 'Ann'/);
  says("SELECT id FROM customers JOIN orders", /Expected ON, but the query ends/);
  says("SELECT id FROM customers JOIN customers ON 1 = 1", /customers is in this query twice/);
  says("SELECT id FROM customers RIGHT JOIN orders ON 1 = 1", /RIGHT JOIN is not supported/);
  says("SELECT st FROM t WHERE COUNT(*) > 1", /COUNT cannot be used in WHERE; use HAVING/);
  says("SELECT st FROM t GROUP BY 3", /GROUP BY 3 is not one of the 1 columns/);
  says("SELECT LEFT('a') FROM t", /LEFT takes 2 values, not 1/);
  says("SELECT constructor(1) FROM t", /Unknown function constructor/);
  says("SELECT n FROM t WHERE n > (SELECT 1 FROM t)", /can only follow FROM, JOIN or IN/);
  says("SELECT 'a FROM t", /Unclosed text in quotes \(line 1, column 8\)/);
});

test("SQL: the result says when it holds only the first rows", () => {
  const r = runQuery(db, "SELECT id FROM customers", 2);
  assert.equal(r.rows.length, 2);
  assert.equal(r.total, 3);
  assert.equal(runQuery(db, "SELECT id FROM customers", 3).total, undefined);
});

test("SQL: every function the AI is told about exists", () => {
  const lines = SQL_SYSTEM.split("\n").filter((l) => /^(UPPER|YEAR)/.test(l)).join(" ").replace(/\([^)]*\)/g, "");
  const names = lines.match(/\b[A-Z][A-Z_]+\b/g);
  assert.equal(names.length, 27);
  for (const n of names) assert.ok(FUNCTIONS.has(n), n);
});

/* ── changing a column, and keeping a result ─────────────────────────────── */

test("base: changing a column's type says how many values it would cost", () => {
  const t = { name: "t", columns: col("a zip"), rows: [["1,200", "01234"], ["n/a", "5"], [null, "6"], ["1,5", "7"]] };
  const n = convertColumn(t, 0, "number");
  assert.equal(n.warning, '2 of 3 values in a will not convert to numbers and will be emptied, for example "n/a".');
  assert.deepEqual(n.table.rows.map((r) => r[0]), [1200, null, null, null]);
  assert.equal(n.table.columns[0].type, "number");
  assert.equal(t.rows[1][0], "n/a", "the table it came from is untouched, so the change can be undone");
  assert.equal(convertColumn(t, 1, "number").warning, '1 value in zip will be shortened, for example "01234" to "1234".');
  assert.equal(convertColumn(n.table, 0, "text").warning, "");
  const one = (v, type) => { const r = convertColumn({ name: "t", columns: col("a"), rows: [[v]] }, 0, type); return [r.table.rows[0][0], r.warning !== ""]; };
  assert.deepEqual(one("maybe", "bool"), [null, true], "not silently false");
  assert.deepEqual(one("no", "bool"), [false, false]);
  assert.deepEqual(one(true, "number"), [1, false]);
  assert.deepEqual(one("2026-01-02T10:30", "date"), ["2026-01-02", true]);
  assert.deepEqual(one("2026-02-30", "date"), [null, true]);
});

test("base: a result becomes a table that can be queried and reopened", () => {
  const r = runQuery(db, "SELECT c.name, c.id, o.id, SUM(o.amount), MAX(o.day) FROM customers c LEFT JOIN orders o ON o.customer = c.id GROUP BY c.id ORDER BY c.id");
  const t = tableFromResult(r, "Orders", db);
  assert.equal(t.name, "Orders_2");
  assert.deepEqual(t.columns, col("name c_id:number o_id:number SUM_amount:number MAX_day:date"));
  assert.deepEqual(runQuery([t], "SELECT SUM_amount FROM orders_2 WHERE c_id = 1").rows, [[120]]);
  assert.deepEqual(parseBase(JSON.parse(JSON.stringify({ tables: [t] }))).tables[0], t);
  assert.deepEqual(tableFromResult({ columns: ["zip", "zip"], rows: [["01234", 1], ["5", "x"]] }, "", []), { name: "result", columns: col("zip zip_2"), rows: [["01234", "1"], ["5", "x"]] });
  assert.throws(() => tableFromResult({ columns: Array(65).fill("a"), rows: [] }, "x", []), /up to 64 columns/);
});

test("base: a result opened in Sheets keeps texts as texts, days as days and numbers as numbers", () => {
  const cells = cellsFromResult({ columns: ["zip", "2026"], rows: [["01234", 5], ["=1+1", null], ["2026-03-02", true], ["Oslo", -1.5]] });
  assert.deepEqual(cells, { A1: "zip", B1: "'2026", A2: "'01234", B2: "5", A3: "'=1+1", A4: "2026-03-02", B4: "true", A5: "Oslo", B5: "-1.5" });
  const file = { v: SHEET_VERSION, wb: { sheets: [{ name: "Query", cells }] }, formats: {}, colWidths: {} };
  assert.deepEqual(parseSheetFile(JSON.parse(JSON.stringify(file))).wb.sheets[0].cells, cells);
});

test("base: a result as a chart: labels, series, gaps and limits", () => {
  const c = chartFromResult({ columns: ["n", "city", "m"], rows: [[1, "Oslo", 2], [null, null, 4]] }, "bar");
  assert.deepEqual(c.panel, { type: "chart", kind: "bar", unit: "", title: "n, m by city", labels: ["Oslo", "(empty)"], series: [{ name: "n", values: [1, null] }, { name: "m", values: [2, 4] }] });
  assert.equal(c.note, "");
  const years = chartFromResult({ columns: ["y", "c"], rows: [[2025, 1], [2026, 2]] }, "line").panel;
  assert.deepEqual([years.labels, years.series.length], [["2025", "2026"], 1], "all numbers: the first is the label");
  assert.deepEqual(chartFromResult({ columns: ["c"], rows: [[7], [8]] }, "bar").panel.labels, ["1", "2"]);
  assert.match(chartFromResult({ columns: ["a"], rows: [["x"]] }, "bar").error, /column of numbers/);
  assert.match(chartFromResult({ columns: ["a"], rows: [] }, "bar").error, /column of numbers/);
  const long = { columns: ["k", "a", "b", "c", "d"], rows: Array.from({ length: 300 }, (_, i) => [`a label far too long ${i}`, i, i, i, i]) };
  assert.equal(chartFromResult(long, "bar").panel.labels.length, 24);
  assert.equal(chartFromResult(long, "line").note, "Showing the first 200 of 300 rows. Showing the first 3 of 4 number columns.");
  assert.ok(chartFromResult(long, "bar").panel.labels[0].length <= 14);
});
