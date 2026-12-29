/* The decisions the Sheets grid makes while a person types, pastes and scrolls. */
import test from "node:test";
import assert from "node:assert/strict";
import { typedCell, shownText, plainText, pasteFormats, heldCount, columnsInView } from "../.test-build/office/sheetcell.js";
import { dateToSerial } from "../.test-build/office/numfmt.js";

test("typing: local dates are kept as ISO with the look they were typed in", () => {
  assert.deepEqual(typedCell("12/29/2026", "mdy", undefined), { raw: "2026-12-29", nf: "m/d/yyyy" });
  assert.deepEqual(typedCell("29/12/2026", "dmy", "yyyy-mm-dd"), { raw: "2026-12-29" }, "a date format already chosen stays");
  assert.deepEqual(typedCell("2026-12-29", "mdy", undefined), { raw: "2026-12-29" });
  assert.deepEqual(typedCell("007", "mdy", "@"), { raw: "'007" }, "a cell set to text takes text");
  for (const s of ["'12/29/2026", "=A1", "12", "", "1/2", "hello"]) assert.deepEqual(typedCell(s, "mdy", undefined), { raw: s });
});

test("showing: a pattern for the grid; full numbers but real dates for CSV and the clipboard", () => {
  const d = dateToSerial(2026, 12, 29);
  assert.equal(shownText(1234.567, "$#,##0.00"), "$1,234.57");
  assert.equal(plainText(1234.567, "$#,##0.00"), "1234.567");
  assert.equal(plainText(d, "yyyy-mm-dd"), "2026-12-29");
  assert.equal(shownText("text", "0.00"), "text");
  assert.equal(shownText(undefined, undefined), "");
});

test("pasting brings formats along and clears those it lands on", () => {
  assert.deepEqual(pasteFormats({ B2: { i: true }, C2: { b: true }, A1: { b: true } }, [[{ nf: "0%" }, undefined]], { c: 1, r: 1 }), { A1: { b: true }, B2: { nf: "0%" } });
});

test("frozen rows never fill the window", () => {
  assert.equal(heldCount(2, () => 22, 400), 2);
  assert.equal(heldCount(90, () => 22, 400), 10);
  assert.equal(heldCount(1, () => 800, 380), 0);
});

test("only the columns in view are drawn", () => {
  const left = Array.from({ length: 101 }, (_, i) => 44 + i * 100);
  assert.deepEqual(columnsInView(left, 0, 0, 500), [0, 5]);
  assert.deepEqual(columnsInView(left, 2, 1000, 500), [11, 15]);
  assert.deepEqual(columnsInView(left, 0, 9_600, 500), [95, 99]);
  assert.deepEqual(columnsInView([44, 144], 0, 0, 500), [0, 0]);
  assert.deepEqual(columnsInView([44, 144], 1, 0, 500), [1, 0], "everything is held: nothing else to draw");
});
