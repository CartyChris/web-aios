/* What a spreadsheet looks like survives being saved, exported and opened again: text cells,
   formats, widths, dates, frozen panes, conditional colours, sheet names. */
import test from "node:test";
import assert from "node:assert/strict";
import { toXlsx, fromXlsx, toOds, fromOds, toOdfFormula, fromOdfFormula, csvRaw, cellsToGrid } from "../.test-build/office/sheetio.js";
import { evaluateWorkbook, literal } from "../.test-build/office/formula.js";
import { parseSheetFile } from "../.test-build/office/files.js";
import { parseRules, condLook, shiftRules, mixHex } from "../.test-build/office/sheetcond.js";
import { renameSheets, uniqueNames, quoteSheet, prefixNewer, unprefix } from "../.test-build/office/sheetrefs.js";
import { adjustFormula, hasHeaderRow, shiftWidths } from "../.test-build/office/sheetops.js";
import { readOdsStyles, odsDataStyle } from "../.test-build/office/odsstyle.js";
import { formatWithPattern } from "../.test-build/office/numfmt.js";
import { parseXml } from "../.test-build/office/xml.js";
import { wellFormed } from "./office-doc.test.mjs";

const asMap = (entries) => new Map(entries.map((e) => [e.path, e.content]));
const part = (entries, path) => entries.find((e) => e.path === path).content;
const out = (to, file) => {
  const ev = evaluateWorkbook(file.wb, { now: Date.UTC(2026, 11, 29), formats: file.formats });
  const entries = to(file.wb, ev.values, { ...file, patterns: ev.patterns });
  for (const e of entries) if (e.path !== "mimetype") assert.equal(wellFormed(e.content), null, e.path);
  return entries;
};
const cellsOf = (cells, more = {}) => ({ wb: { sheets: [{ name: "S", cells }] }, ...more });
const xlsxOf = (sheet, more = {}) => new Map([
  ["xl/workbook.xml", `<workbook>${more.pr ?? ""}<sheets><sheet name="S" r:id="r1"/></sheets></workbook>`],
  ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>'],
  ["xl/worksheets/sheet1.xml", `<worksheet>${sheet}</worksheet>`], ...Object.entries(more.parts ?? {})]);
const odsOf = (rows, styles = "") => new Map([["content.xml", `<office:document-content>${styles}<office:body><office:spreadsheet><table:table table:name="S">${rows}</table:table></office:spreadsheet></office:body></office:document-content>`]]);

const RICH = {
  wb: { sheets: [{ name: "S", cells: { A1: "Name", A2: "'007", A3: "'=x", A4: "a  b\tc\nd", A5: "1234567890.5", B1: "2026-12-29", B2: "2026-12-29 10:30", B3: "9:05", B4: "12.5%", B5: "=B1+7", B6: "=TODAY()", C1: "'12345678901234567890" } }, { name: "Second one", cells: { A1: "=S!A5" } }] },
  formats: { S: { A1: { b: true, i: true, bg: "#fff3bf", color: "#c92a2a", align: "center" }, A5: { nf: "$#,##0.00" }, B1: { nf: "d mmm yyyy" }, D9: { bg: "#d0ebff", align: "right" } } },
  colWidths: { S: { A: 200, C: 61 } },
  freeze: { S: { rows: 1, cols: 2 }, "Second one": { rows: 3, cols: 0 } },
};

for (const [kind, to, from] of [["xlsx", toXlsx, fromXlsx], ["ods", toOds, fromOds]]) {
  test(`.${kind}: cells, formats, widths and frozen panes all come back`, () => {
    const back = from(asMap(out(to, RICH)));
    assert.deepEqual(back.sheets[0].cells, { ...RICH.wb.sheets[0].cells, B3: "09:05" });
    assert.deepEqual(back.formats.S.A1, RICH.formats.S.A1);
    assert.deepEqual(back.formats.S.D9, RICH.formats.S.D9, "a filled empty cell too");
    assert.equal(back.formats.S.A5.nf, "$#,##0.00");
    assert.equal(back.formats.S.B1.nf, "d mmm yyyy");
    assert.equal(back.formats.S.B2, undefined, "a date and time that looks the usual way needs no format");
    assert.equal(back.formats.S.B3.nf, "h:mm");
    assert.equal(back.formats.S.B5.nf, "d mmm yyyy", "a formula on a date keeps its look");
    assert.equal(back.formats.S.B6.nf, "yyyy-mm-dd", "TODAY() opens as a date elsewhere");
    assert.deepEqual(back.colWidths.S, RICH.colWidths.S);
    assert.deepEqual(back.freeze, RICH.freeze);
    const again = parseSheetFile({ v: 2, wb: { sheets: back.sheets }, ...back });
    assert.deepEqual(from(asMap(out(to, again))), back, "and a second trip changes nothing");
  });
}

test(".xlsx: a style is written once, however many cells use it", () => {
  const cells = {}, formats = { S: {} };
  for (let i = 1; i <= 200; i++) { cells[`A${i}`] = String(i); formats.S[`A${i}`] = { b: true, nf: i % 2 ? "0.00" : "#,##0.000" }; }
  const e = out(toXlsx, cellsOf(cells, { formats }));
  const styles = part(e, "xl/styles.xml");
  assert.match(styles, /<cellXfs count="3">/);
  assert.match(styles, /<fonts count="2">/);
  assert.match(styles, /<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.000"\/>/);
  assert.match(part(e, "xl/worksheets/sheet1.xml"), /<c r="A1" s="1"><v>1<\/v><\/c>/);
});

test(".xlsx: text is an inline string marked as quoted, and dates are numbers with a date format", () => {
  const e = out(toXlsx, RICH), sheet = part(e, "xl/worksheets/sheet1.xml");
  assert.match(sheet, /<c r="A2" s="\d+" t="inlineStr"><is><t xml:space="preserve">007<\/t>/);
  assert.match(part(e, "xl/styles.xml"), /quotePrefix="1"/);
  assert.match(sheet, /<c r="B1" s="\d+"><v>46385<\/v>/);
  assert.match(sheet, /<pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"\/>/);
  assert.match(sheet, /<col min="1" max="1" width="27.8571" customWidth="1"\/>/);
});

test("a sheet with its freeze taken off again writes no pane", () => {
  const file = cellsOf({ A1: "1" }, { freeze: { S: { rows: 0, cols: 0 } } });
  assert.doesNotMatch(part(out(toXlsx, file), "xl/worksheets/sheet1.xml"), /<pane/);
  assert.ok(!out(toOds, file).some((e) => e.path === "settings.xml"));
});

test(".xlsx: Excel's own styles are read: theme colours with a tint, built-in formats, 1904 dates", () => {
  const styles = `<styleSheet><numFmts><numFmt numFmtId="170" formatCode="[h]:mm"/></numFmts><fonts><font/><font><b val="0"/><i/><color rgb="FF000000"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills><cellXfs><xf/><xf numFmtId="14" fontId="1" fillId="2"/><xf numFmtId="170"/><xf numFmtId="9"/></cellXfs></styleSheet>`;
  const theme = `<a:theme><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4080C0"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
  const b = fromXlsx(xlsxOf('<sheetData><row r="1"><c r="A1" s="1"><v>44923</v></c><c r="B1" s="2"><v>1.25</v></c><c r="C1" s="3"><v>0.07</v></c><c r="D1" t="s"><v>0</v></c></row></sheetData>', { pr: '<workbookPr date1904="1"/>', parts: { "xl/styles.xml": styles, "xl/theme/theme1.xml": theme, "xl/sharedStrings.xml": "<sst><si><t>東京</t><rPh sb=\"0\" eb=\"2\"><t>トウキョウ</t></rPh></si></sst>" } }));
  assert.deepEqual(b.sheets[0].cells, { A1: "2026-12-29", B1: "1.25", C1: "7%", D1: "東京" });
  assert.deepEqual(b.formats.S, { A1: { i: true, bg: "#a0c0e0", nf: "m/d/yyyy" }, B1: { nf: "[h]:mm" } });
});

test("text in a file is text here, whatever it looks like", () => {
  const texts = ["007", "=x", "+15551234567", "1234567890123456789", "'tis", "TRUE", "2026-01-02"];
  const row = texts.map((s, i) => `<c r="${"ABCDEFG"[i]}1" t="inlineStr"><is><t>${s}</t></is></c>`).join("");
  const got = fromXlsx(xlsxOf(`<sheetData><row r="1">${row}</row></sheetData>`)).sheets[0].cells;
  assert.deepEqual(Object.values(got).map(literal), texts);
  const ods = fromOds(odsOf(`<table:table-row>${texts.map((s) => `<table:table-cell office:value-type="string"><text:p>${s}</text:p></table:table-cell>`).join("")}</table:table-row>`)).sheets[0].cells;
  assert.deepEqual(Object.values(ods).map(literal), texts);
});

test("CSV: codes stay text; ordinary numbers, dates and formulas do not", () => {
  for (const s of ["01234", "+15551234567", "12345678901234567890", "'quoted", "-007"]) assert.equal(literal(csvRaw(s)), s, s);
  for (const s of ["12", "0.5", "0", "-3.5", "1,234", "2026-01-02", "09:30", "=A1", "word", "+5"]) assert.equal(csvRaw(s), s, s);
});

test("newer functions carry each format's prefix on the way out and lose it on the way in", () => {
  assert.equal(prefixNewer('=IFS(A1="IFS(",SUM(1),TRUE,CONCAT("a"))', "_xlfn."), '=_xlfn.IFS(A1="IFS(",SUM(1),TRUE,_xlfn.CONCAT("a"))');
  assert.equal(unprefix('=_xlfn._xlws.SORT(A1)&_xlfn.IFS(1,2)&"_xlfn."'), '=SORT(A1)&IFS(1,2)&"_xlfn."');
  assert.equal(toOdfFormula("=MAXIFS(B:B,'My data'!2:$3,1)"), "of:=COM.MICROSOFT.MAXIFS([.B:.B];[$'My data'.2:.$3];1)");
  assert.equal(fromOdfFormula("of:=COM.MICROSOFT.MAXIFS([.B:.B];[$'My; data'.2:.$3];1)"), "=MAXIFS(B:B,'My; data'!2:$3,1)");
  assert.equal(fromOdfFormula("of:=SUM([$S.$A$1:.$A$1048576];[.#REF!])"), "=SUM(S!$A:$A,#REF!)");
  const e = out(toOds, cellsOf({ A1: "=1+1" }));
  assert.match(part(e, "content.xml"), /xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1\.2"/, "LibreOffice shows Err:510 without it");
});

test(".ods: blank rows are skipped, not dropped, and groups are read", () => {
  const cell = (s) => `<table:table-cell office:value-type="string"><text:p>${s}</text:p></table:table-cell>`;
  assert.deepEqual(fromOds(odsOf(`<table:table-row table:number-rows-repeated="2000"><table:table-cell/></table:table-row><table:table-row>${cell("end")}</table:table-row>`)).sheets[0].cells, { A2001: "end" });
  assert.deepEqual(fromOds(odsOf(`<table:table-header-rows><table:table-row>${cell("h")}</table:table-row></table:table-header-rows><table:table-row-group><table:table-row-group><table:table-row>${cell("in")}</table:table-row></table:table-row-group></table:table-row-group>`)).sheets[0].cells, { A1: "h", A2: "in" });
  assert.equal(Object.keys(fromOds(odsOf(`<table:table-row table:number-rows-repeated="5000">${cell("same")}</table:table-row>`)).sheets[0].cells).length, 5000);
  assert.ok(Object.keys(fromOds(odsOf(`<table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="16384" office:value-type="float" office:value="1"/></table:table-row>`)).sheets[0].cells).length <= 520_000, "a hostile file cannot ask for billions");
  assert.equal(fromOds(odsOf(`<table:table-row><table:table-cell office:value-type="string"><text:p>a<text:s text:c="3"/>b<text:tab/>c</text:p><office:annotation><text:p>note</text:p></office:annotation></table:table-cell></table:table-row>`)).sheets[0].cells.A1, "a   b\tc");
  const far = out(toOds, cellsOf({ A1: "x", ZZ100000: "y" }));
  assert.ok(part(far, "content.xml").length < 5000, "a far cell does not write the blanks before it");
  assert.deepEqual(fromOds(asMap(far)).sheets[0].cells, { A1: "x", ZZ100000: "y" });
});

test("number formats go to OpenDocument styles and back", () => {
  for (const nf of ["0", "0.00", "#,##0", "#,##0.00", "0%", "0.0%", "$#,##0.00", "€#,##0", "0.00E+00", "yyyy-mm-dd", "dd/mm/yyyy", "d mmm yyyy", "dddd, d mmmm yy", "yyyy-mm-dd hh:mm:ss", "h:mm AM/PM", "mm:ss", "[h]:mm", '0.0" kg"', "#,##0,", "#,##0.00;(#,##0.00)", "00000"]) {
    const xml = `<d><office:automatic-styles>${odsDataStyle(nf, "N1")}<style:style style:name="ce1" style:family="table-cell" style:data-style-name="N1"/></office:automatic-styles></d>`;
    const back = readOdsStyles([parseXml(xml)]).cell("ce1").nf;
    for (const n of [46385.4375, 0.25, 1234567.891]) assert.equal(formatWithPattern(n, back), formatWithPattern(n, nf), `${nf} came back as ${back}`);
  }
});

test("sheet names: cut to fit, still different, and formulas follow", () => {
  assert.deepEqual(uniqueNames(["abcdef", "ABCDEF", "abcdeX", ""], 5, (n) => n), ["abcde", "ABC 2", "abc 3", "Sheet"]);
  assert.equal(quoteSheet("Data"), "Data");
  assert.equal(quoteSheet("Q1"), "'Q1'", "or it reads as a cell");
  assert.equal(quoteSheet("it's"), "'it''s'");
  const wb = renameSheets({ sheets: [{ name: "Old", cells: {} }, { name: "T", cells: { A1: '=Old!A1&"Old!A1"&SUM(old!B:B)' } }] }, ["New one", "T"]);
  assert.equal(wb.sheets[1].cells.A1, "='New one'!A1&\"Old!A1\"&SUM('New one'!B:B)");
  const a = "A very long sheet name that goes on and on 1", b = `${a.slice(0, -1)}2`;
  const back = fromXlsx(asMap(out(toXlsx, { wb: { sheets: [{ name: a, cells: { A1: "1" } }, { name: b, cells: { A1: `='${a}'!A1` } }] }, formats: { [b]: { A1: { b: true } } } })));
  assert.equal(evaluateWorkbook(back).values[back.sheets[1].name].A1, 1);
  assert.deepEqual(back.formats[back.sheets[1].name], { A1: { b: true } });
});

test("a saved file: names cleaned on open keep formulas and formats, and old apostrophes stay", () => {
  const f = parseSheetFile({ wb: { sheets: [{ name: "Q1's data", cells: { A1: "5", A2: "'tis" } }, { name: "T", cells: { A1: "='Q1''s data'!A1" } }] }, formats: { "Q1's data": { A1: { b: true } } }, freeze: { "Q1's data": { rows: 1.5, cols: -2 }, T: { rows: "x" } }, cond: { T: [{ kind: "gt" }] } });
  assert.equal(evaluateWorkbook(f.wb).values.T.A1, 5);
  assert.deepEqual(f.formats["Q1s data"], { A1: { b: true } });
  assert.deepEqual(f.freeze, { "Q1s data": { rows: 1, cols: 0 } });
  assert.equal(f.cond, undefined);
  assert.equal(literal(f.wb.sheets[0].cells.A2), "'tis", "written before an apostrophe meant text");
  assert.deepEqual(parseSheetFile(JSON.parse(JSON.stringify(f))), f, "and opening it again changes nothing");
});

const box = { c1: 0, r1: 0, c2: 0, r2: 3 };
const RULES = [{ ...box, kind: "gt", a: 100, bg: "#d3f9d8" }, { ...box, kind: "between", a: 5, b: 9, bg: "#ffe3e3", color: "#111111" }, { ...box, kind: "text", text: 'am"e', bg: "#d0ebff" }, { ...box, c1: 1, c2: 1, kind: "scale", lo: "#ffffff", mid: "#ffff00", hi: "#ff0000" }];

test("conditional colours: the first rule that matches wins, and a scale runs from low to high", () => {
  const vals = { A1: 200, A2: 5, A3: 'My NAM"E', A4: 50, B1: 0, B2: 5, B3: 10, B4: "x" };
  const look = condLook(RULES, vals);
  assert.equal(look(0, 0, 200).bg, "#d3f9d8");
  assert.deepEqual(look(0, 1, 5), { bg: "#ffe3e3", color: "#111111" });
  assert.equal(look(0, 2, vals.A3).bg, "#d0ebff");
  assert.equal(look(0, 3, 50), undefined);
  assert.deepEqual([0, 5, 10].map((v, r) => look(1, r, v).bg), ["#ffffff", "#ffff00", "#ff0000"]);
  assert.equal(look(1, 3, "x"), undefined, "text has no place on a scale");
  assert.equal(condLook([RULES[3]], { B1: 4 })(1, 0, 4).bg, "#ffffff", "one number is not a division by zero");
  assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
});

test("conditional rules are checked on read, move with their rows, and go to .xlsx and back", () => {
  assert.deepEqual(parseRules(RULES), RULES);
  assert.deepEqual(parseRules([{ ...box, kind: "gt", a: "1", bg: "#fff3bf" }, { ...box, kind: "lt", a: 1, bg: "red" }, { ...box, r1: 9, kind: "lt", a: 1, bg: "#fff3bf" }, null, 4, { ...box, kind: "text", text: "", bg: "#fff3bf" }]), []);
  assert.deepEqual(shiftRules([RULES[0]], "row", 1, 2)[0].r2, 5);
  assert.deepEqual(shiftRules([RULES[0]], "row", 0, -2).map((q) => [q.r1, q.r2]), [[0, 1]]);
  assert.deepEqual(shiftRules([RULES[0]], "col", 0, -1), []);
  const e = out(toXlsx, cellsOf({ A1: "1" }, { cond: { S: RULES } })), sheet = part(e, "xl/worksheets/sheet1.xml");
  assert.match(sheet, /<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>100<\/formula>/);
  assert.match(sheet, /<cfRule type="colorScale" priority="4"><colorScale><cfvo type="min"\/>/);
  assert.match(part(e, "xl/styles.xml"), /<dxfs count="3">/);
  assert.deepEqual(fromXlsx(asMap(e)).cond.S, RULES);
});

test("a heading row is recognised by what is under it, by bold, or by being frozen", () => {
  const rect = { c1: 0, r1: 0, c2: 1, r2: 3 };
  assert.ok(hasHeaderRow(rect, { A1: "Name", B1: "Age", A2: "Zoe", B2: 5 }), "sorting by the name column keeps it too");
  assert.ok(!hasHeaderRow(rect, { A1: "Ann", B1: "Rome", A2: "Zoe", B2: "Oslo" }));
  assert.ok(hasHeaderRow(rect, { A1: "Name", B1: "City", A2: "Zoe", B2: "Oslo" }, { bold: (a) => a.endsWith("1") }));
  assert.ok(hasHeaderRow(rect, { A1: "Name", B1: "City", A2: "Zoe", B2: "Oslo" }, { frozenRows: 1 }));
  assert.ok(!hasHeaderRow(rect, { A1: 1, B1: "x", A2: 2, B2: 3 }));
});

test("whole columns, and column widths, follow an insert or delete", () => {
  assert.equal(adjustFormula("=SUM(B:C)+SUM($D:$D)+SUM(1:1)", "S", "S", "col", 1, 1), "=SUM(C:D)+SUM($E:$E)+SUM(1:1)");
  assert.equal(adjustFormula("=SUM(B:C)", "S", "S", "col", 1, -1), "=SUM(B:B)");
  assert.equal(adjustFormula("=SUM(B:B)", "S", "S", "col", 1, -1), "=SUM(#REF!)");
  assert.equal(adjustFormula("=SUM(3:5)", "S", "S", "row", 0, 2), "=SUM(5:7)");
  assert.deepEqual(shiftWidths({ A: 50, B: 60, D: 70 }, 1, -1), { A: 50, C: 70 });
});

test("a sheet of 10,000 rows and 26 columns can be exported and opened again", () => {
  const cells = {};
  for (let r = 1; r <= 10_000; r++) for (let c = 0; c < 26; c++) cells[`${String.fromCharCode(65 + c)}${r}`] = `t${r}`;
  const wb = { sheets: [{ name: "S", cells }] };
  const back = fromXlsx(asMap(toXlsx(wb, evaluateWorkbook(wb).values)));
  assert.equal(Object.keys(back.sheets[0].cells).length, 260_000);
  assert.deepEqual(cellsToGrid(cells, 2, 2), [["t1", "t1"], ["t2", "t2"]]);
});
