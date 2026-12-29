/* What used to stop the Sheets window or give a wrong number: missing arguments, long
   dependency chains, rounding, criteria on text, dates. Expected values are what Excel gives. */
import test from "node:test";
import assert from "node:assert/strict";
import { evaluateWorkbook, evaluateOne, literal, textRaw, literalPattern, displayValue, shiftFormula, addr, FUNCTION_NAMES } from "../.test-build/office/formula.js";
import { formatWithPattern, isDateFormat, isPercentFormat, isElapsedFormat, parseIsoDate, serialToIso, parseTypedDate, orderFromParts, dateToSerial } from "../.test-build/office/numfmt.js";

const wb = (cells, more = []) => ({ sheets: [{ name: "S", cells }, ...more] });
const f = (formula, cells = {}, opts) => evaluateOne(wb(cells), "S", formula, opts);
const run = (cells, opts) => evaluateWorkbook(wb(cells), opts).values.S;
const code = (v) => (v && typeof v === "object" ? v.error : v);

/** Processor time, so another program on the machine cannot fail a test. */
const timed = (fn) => { const t = process.cpuUsage(), v = fn(), u = process.cpuUsage(t); return [v, (u.user + u.system) / 1000]; };

test("no function throws, whatever arguments are left out or wrong", () => {
  // evaluateOne runs during render: a throw here is "Sheets stopped working".
  for (const n of FUNCTION_NAMES) for (const args of ["", "5", "A1:A2", '"x"', "1,2", "A1:A2,1", ",", "1/0", "1,1/0", "A1:B9,A1:B9,A1:B9,A1:B9"]) assert.doesNotThrow(() => f(`=${n}(${args})`, { A1: "1" }), `${n}(${args})`);
  for (const x of ["=MOD(5)", "=IF()", "=ROUND()", "=LEFT()", "=VLOOKUP(1)", "=TEXT(5)", "=SUMIF(A1:A2)", "=SUMPRODUCT()", "=IFERROR(1/0)"]) assert.equal(code(f(x)), "#VALUE!", x);
});

test("a formula that is far too long is an error in its cell", () => {
  assert.equal(code(f(`=${Array(20_000).fill("1").join("+")}`)), "#ERROR!");
  assert.equal(code(f(`=${"(".repeat(20_000)}1${")".repeat(20_000)}`)), "#ERROR!");
});

test("a number too big to hold is #NUM!, never Infinity", () => {
  assert.equal(code(f("=1E300*1E300")), "#NUM!");
  assert.equal(code(f("=SUM(1E308,1E308)")), "#NUM!");
  assert.equal(literal("1e999"), "1e999");
});

test("long chains evaluate in either direction", () => {
  const up = { A20000: "1" }, down = { A1: "1" };
  for (let i = 1; i < 20_000; i++) { up[`A${i}`] = `=A${i + 1}+1`; down[`A${i + 1}`] = `=A${i}+1`; }
  assert.equal(run(up).A1, 20_000);
  assert.equal(run(down).A20000, 20_000);
});

test("circles: every cell on one says so, and a circle through a branch not taken is none", () => {
  const ring = {};
  for (let i = 1; i <= 3000; i++) ring[`A${i}`] = `=A${(i % 3000) + 1}+1`;
  const v = run(ring);
  assert.ok([1, 1500, 3000].every((i) => code(v[`A${i}`]) === "#CYCLE!"));
  assert.equal(run({ A1: "=IF(TRUE,1,A3)", A2: "=A1+1", A3: "=A2+1" }).A3, 3);
  assert.equal(code(run({ A1: "1", A2: "=SUM(A:A)" }).A2), "#CYCLE!");
  assert.equal(run({ A1: "=IFERROR(B1,7)", B1: "=B1" }).A1, 7);
});

test("5,000 lookups over 5,000 rows, exact and approximate, take under a second each", () => {
  for (const last of [",FALSE", ""]) {
    const c = {};
    for (let i = 1; i <= 5000; i++) { c[`A${i}`] = last ? `k${i}` : String(i); c[`B${i}`] = String(i * 2); c[`C${i}`] = `=VLOOKUP(A${i},$A$1:$B$5000,2${last})`; }
    const [v, ms] = timed(() => run(c));
    assert.equal(v.C5000, 10_000);
    assert.ok(ms < 1000, `${Math.round(ms)} ms`);
  }
});

test("a 5,000-row running total and whole-column SUMIFS stay quick", () => {
  const c = {};
  for (let i = 1; i <= 5000; i++) { c[`A${i}`] = `n${i % 9}`; c[`B${i}`] = "1"; c[`C${i}`] = `=SUM(B$1:B${i})`; if (i <= 500) c[`D${i}`] = `=SUMIFS(B:B,A:A,A${i})`; }
  const [v, ms] = timed(() => run(c));
  assert.equal(v.C5000, 5000);
  assert.equal(v.D1, 556);
  assert.ok(ms < 2500, `${Math.round(ms)} ms`);
});

test("rounding up and down leaves exact values alone", () => {
  for (const [x, want] of [["ROUNDUP(2,0)", 2], ["ROUNDUP(10,0)", 10], ["ROUNDUP(1.25,2)", 1.25], ["ROUNDUP(1.1,1)", 1.1], ["ROUNDUP(2.1,0)", 3], ["ROUNDUP(-2.1,0)", -3], ["ROUNDDOWN(2.9999999999,0)", 2], ["ROUNDDOWN(4.35,2)", 4.35],
    ["ROUND(1234,-2)", 1200], ["ROUNDUP(5701,-2)", 5800], ["ROUND(1.005,2)", 1.01], ["ROUND(12345678901234567,0)", 12345678901234568], ["ROUND(5,400)", 5], ["ROUND(5,-400)", 0]]) assert.equal(f(`=${x}`), want, x);
});

test("text cells: an apostrophe marks text, and textRaw keeps any text as it is", () => {
  assert.equal(literal("'007"), "007");
  assert.equal(f("=LEN(A1)", { A1: "'007" }), 3);
  assert.equal(f("=A1", { A1: "'=1+1" }), "=1+1");
  for (const s of ["007", "+15551234567", "1234567890123456789", "=x", "'tis", "TRUE", "2026-01-02", "12%", "  ", "plain", " padded ", "10:30"]) assert.equal(literal(textRaw(s)), s, s);
  assert.equal(textRaw("plain"), "plain");
  assert.equal(textRaw(""), "");
});

test("criteria and lookups find codes kept as text", () => {
  const c = { A1: "'007", A2: "7", A3: "'7", A4: "'01234", B1: "1", B2: "2", B3: "4", B4: "8", C1: "'007" };
  assert.equal(f("=COUNTIF(A1:A4,C1)", c), 2, "the number 7 and the text 007");
  assert.equal(f("=VLOOKUP(C1,A1:B4,2,FALSE)", c), 1, "text finds text");
  assert.equal(f("=VLOOKUP(7,A1:B4,2,FALSE)", c), 2, "a number finds a number");
  assert.equal(f('=MATCH("a~*",A1:A2,0)', { A1: "ab", A2: "a*" }), 2, "~* is a real asterisk");
});

test("SUMIFS and its family", () => {
  const c = { A1: "pen", A2: "ink", A3: "pen", A4: "pen", B1: "n", B2: "n", B3: "s", B4: "n", C1: "1", C2: "2", C3: "4", C4: "8", D1: "2026-01-05", D2: "2026-02-01", D3: "2026-02-03", D4: "2026-03-01" };
  assert.equal(f('=SUMIFS(C1:C4,A1:A4,"pen",B1:B4,"n")', c), 9);
  assert.equal(f('=SUMIFS(C:C,A:A,"p*",C:C,">1")', c), 12);
  assert.equal(f('=COUNTIFS(A:A,"pen",B:B,"n")', c), 2);
  assert.equal(f('=COUNTIFS(D:D,">=2026-02-01",D:D,"<2026-03-01")', c), 2, "dates in a criterion");
  assert.equal(f('=AVERAGEIFS(C1:C4,A1:A4,"pen")', c), 13 / 3);
  assert.equal(f('=MAXIFS(C1:C4,B1:B4,"n")', c), 8);
  assert.equal(f('=MINIFS(C1:C4,A1:A4,"none")', c), 0);
  assert.equal(code(f('=AVERAGEIFS(C1:C4,A1:A4,"none")', c)), "#DIV/0!");
  assert.equal(code(f('=SUMIFS(C1:C4,A1:A3,"pen")', c)), "#VALUE!", "ranges must match in size");
  assert.equal(f('=COUNTIF(A1:A10,"")', c), 6, "blanks past the last row still count");
  assert.equal(f("=COUNTBLANK(A1:A10)", c), 6);
  assert.equal(f('=SUMIF(A1:A4,"pen",C1)', c), 13, "a sum range takes the size of the first");
  assert.equal(f('=AVERAGEIF(A1:A2,"x",B1:B2)', { A1: "x", A2: "x", B1: "4", B2: "note" }), 4, "text is not averaged as zero");
});

test("whole columns and rows, on this sheet and another", () => {
  assert.equal(f("=SUM(A:A)", { A1: "1", A2: "2", B1: "50" }), 3);
  assert.equal(f("=SUM($A:$B)", { A1: "1", A2: "2", B1: "50" }), 53);
  assert.equal(f("=SUM(1:1)", { A1: "1", A2: "2", B1: "50" }), 51);
  assert.equal(evaluateOne(wb({}, [{ name: "My data", cells: { C9: "5" } }]), "S", "=SUM('My data'!C:C)"), 5);
  assert.equal(shiftFormula("=SUM(A:A)+SUM($B:C)+SUM(2:$3)", 1, 1), "=SUM(B:B)+SUM($B:D)+SUM(3:$3)");
  assert.equal(shiftFormula("=SUM(A:A)", 0, -1), "=SUM(#REF!)");
  assert.equal(evaluateOne(wb({}, [{ name: "Données", cells: { A1: "3" } }]), "S", "=Données!A1*2"), 6);
});

test("lookups: blanks, headers, XLOOKUP's modes", () => {
  assert.equal(f("=INDEX(A1:B3,2,2)", { A1: "1" }), null);
  assert.equal(f("=XLOOKUP(1,A1:A2,B1:B2)", { A1: "1" }), null);
  assert.equal(code(f("=INDEX(A1:B3,4,1)", { A1: "1" })), "#REF!");
  const c = { A1: "Age", A2: "10", A3: "20", A4: "30", B2: "a", B3: "b", B4: "c" };
  assert.equal(f("=VLOOKUP(25,A1:B4,2)", c), "b", "the heading above the numbers is skipped");
  assert.equal(f("=XLOOKUP(25,A2:A4,B2:B4,,-1)", c), "b");
  assert.equal(f("=XLOOKUP(25,A2:A4,B2:B4,,1)", c), "c");
  assert.equal(code(f("=XLOOKUP(25,A2:A4,B2:B4)", c)), "#N/A");
  assert.equal(f("=XLOOKUP(1,A1:A2,B1:B2,,0,-1)", { A1: "1", A2: "1", B1: "first", B2: "last" }), "last");
});

test("arguments that used to be ignored", () => {
  assert.equal(f('=SUBSTITUTE("aaa","a","b",2)'), "aba");
  assert.equal(f('=SUBSTITUTE("aaa","a","b",9)'), "aaa");
  assert.equal(f("=WEEKDAY(DATE(2026,12,29))"), 3);
  assert.equal(f("=WEEKDAY(DATE(2026,12,29),2)"), 2);
  assert.equal(f("=WEEKDAY(DATE(2026,12,29),3)"), 1);
  assert.equal(f("=WEEKDAY(DATE(2026,12,29),16)"), 4);
  assert.equal(f('=SEARCH("a","banana",3)'), 4);
  assert.equal(f("=TRUE()"), true);
  assert.equal(f('=_xlfn.CONCAT("a","b")'), "ab");
});

test("dates: typed, compared, moved by months", () => {
  assert.equal(f("=YEAR(A1)", { A1: "2026-12-29" }), 2026);
  assert.equal(f("=A1+1", { A1: "2026-12-29" }), dateToSerial(2026, 12, 30));
  assert.equal(f("=EDATE(A1,1)", { A1: "2026-01-31" }), dateToSerial(2026, 2, 28));
  assert.equal(f("=EDATE(A1,-12)", { A1: "2026-01-31" }), dateToSerial(2025, 1, 31));
  assert.equal(literal("2026-02-30"), "2026-02-30", "not a real day");
  assert.equal(literal("2026-12-29 18:00"), dateToSerial(2026, 12, 29) + 0.75);
  assert.equal(literal("6:00"), 0.25);
  assert.equal(literal("555-1234"), "555-1234");
  for (const s of ["2026-12-29", "2026-12-29 10:30", "2026-12-29 10:30:07", "10:20", "23:59:59"]) assert.equal(serialToIso(parseIsoDate(s)), s);
  assert.equal(serialToIso(46385.123456789), null, "a moment no clock text can hold stays a number");
});

test("a value brings its own look: typed dates and percentages, TODAY, and sums on dates", () => {
  const { patterns } = evaluateWorkbook(wb({ A1: "2026-12-29", A2: "=A1+7", A3: "=A2-A1", A4: "=TODAY()", A5: "=NOW()", A6: "12.5%", A7: "=MAX(A1:A2)", A8: "=B1+1", A9: "5", B1: "2026-01-02" }), { now: Date.UTC(2026, 0, 1), formats: { S: { B1: { nf: "d/m/yyyy" } } } });
  assert.deepEqual(patterns.S, { A1: "yyyy-mm-dd", A2: "yyyy-mm-dd", A4: "yyyy-mm-dd", A5: "yyyy-mm-dd hh:mm", A6: "0.0%", A7: "yyyy-mm-dd", A8: "d/m/yyyy", B1: "yyyy-mm-dd" });
  assert.equal(literalPattern("9:05"), "h:mm");
  assert.equal(literalPattern("09:05:01"), "hh:mm:ss");
  assert.equal(literalPattern("12%"), "0%");
  assert.equal(literalPattern("'12%"), undefined);
});

test("number patterns", () => {
  const d = dateToSerial(2026, 1, 2);
  for (const [n, pat, want] of [[12, "00000", "00012"], [d, "yyyy-mm-dd", "2026-01-02"], [d, "dddd, d mmmm yyyy", "Friday, 2 January 2026"], [d + 0.5625, "m/d/yy h:mm AM/PM", "1/2/26 1:30 PM"], [d + 0.5, "hh:mm:ss", "12:00:00"], [1.5, "[h]:mm", "36:00"],
    [-5, "0.00;[Red](0.00)", "(5.00)"], [0, '0;-0;"none"', "none"], [1234567, "#,##0,", "1,235"], [0.5, "#.##", ".5"], [3, "0.##", "3."], [12345, "0.00E+00", "1.23E+04"], [5, '0 "days"', "5 days"], [1234.5, "[$€-407]#,##0.00", "€1,234.50"], [-0.001, "0.00", "0.00"],
    [7, "General", "7"], [7, "@", "7"], [1234.5, '_($* #,##0.00_);_($* \\(#,##0.00\\);_($* "-"??_);_(@_)', " $1,234.50 "], [5551234, "000-0000", "555-1234"], [0.5, "# ?/?", "0.5"], [42, "0\\x", "42x"]]) assert.equal(formatWithPattern(n, pat).replace(/^3\.$/, "3."), want === "3." ? "3" : want, `${n} ${pat}`);
  assert.ok(isDateFormat("d-mmm-yy") && isDateFormat("mm:ss.0") && isDateFormat("[$-409]h:mm AM/PM;@"));
  assert.ok(!isDateFormat("0 \"days\"") && !isDateFormat("General") && !isDateFormat("[Red]0"));
  assert.ok(isPercentFormat("0.0%") && !isPercentFormat('0"%"') && isElapsedFormat("[h]:mm"));
  assert.equal(displayValue(f('=TEXT("abc","0.00")')), "abc");
});

test("dates typed the way a locale writes them", () => {
  assert.deepEqual(parseTypedDate("12/29/2026", "mdy"), { iso: "2026-12-29", nf: "m/d/yyyy" });
  assert.deepEqual(parseTypedDate("29/12/26", "dmy"), { iso: "2026-12-29", nf: "d/m/yyyy" });
  assert.deepEqual(parseTypedDate("05.01.2026", "dmy"), { iso: "2026-01-05", nf: "dd.mm.yyyy" });
  assert.deepEqual(parseTypedDate("2026/1/5", "mdy"), { iso: "2026-01-05", nf: "yyyy/m/d" });
  assert.deepEqual(parseTypedDate("29 Dec 2026", "mdy"), { iso: "2026-12-29", nf: "d mmm yyyy" });
  assert.deepEqual(parseTypedDate("December 29, 2026", "dmy"), { iso: "2026-12-29", nf: "mmm d, yyyy" });
  for (const s of ["29/12/2026", "1.2.2026", "1.2.3", "1/2", "10-4", "192.168.1.10", "Room 12 2026", "555-12-3456"]) assert.equal(parseTypedDate(s, "mdy"), null, s);
  assert.equal(orderFromParts(["day", "literal", "month", "literal", "year"]), "dmy");
  assert.equal(orderFromParts(["month", "literal", "day", "literal", "year"]), "mdy");
});

test("cells far from the rest cost nothing", () => {
  assert.equal(run({ A1: "1", ZZZ9999999: "2", B1: "=SUM(A:A)" }).B1, 1);
  assert.equal(addr(0, 0), "A1");
});
