/* What the vault shows a model, and Calc in languages that write 1.234,5. */
import test from "node:test";
import assert from "node:assert/strict";
import { relevant } from "../.test-build/recall.js";
import { evaluate, plainCommas, shownNumber, typedNumber } from "../.test-build/calc.js";

const NOW = Date.UTC(2026, 11, 1), mem = (text, o = {}) => ({ text, kind: "note", tags: [], ts: NOW, ...o });
test("recall finds an old entry behind hundreds of newer ones", () => {
  const list = [...Array.from({ length: 300 }, (_, i) => mem(`Meeting note number ${i}`)), mem("Sam is allergic to peanuts", { ts: NOW - 900 * 86_400_000 })];
  assert.equal(relevant(list, "What is Sam allergic to?", NOW)[0].text, "Sam is allergic to peanuts");
  assert.equal(relevant(list, "any allergy tips about peanut?", NOW)[0].text, "Sam is allergic to peanuts");
});
test("recall: pins, then newer, when nothing in the words decides; tags count as words", () => {
  const list = [mem("old", { ts: NOW - 9e9 }), mem("new"), mem("pinned", { ts: NOW - 9e9, pinned: true })];
  assert.deepEqual(relevant(list, "zebra", NOW).map((m) => m.text), ["pinned", "new", "old"]);
  assert.equal(relevant([mem("x"), mem("y", { tags: ["travel"], ts: 0 })], "travel plans", NOW)[0].text, "y");
  assert.deepEqual(relevant([], "x", NOW), []);
});
test("recall stays within its budget and never sends nothing", () => {
  const list = Array.from({ length: 50 }, (_, i) => mem(String(i).padEnd(100, "x")));
  const got = relevant(list, "x", NOW, 1000); assert.ok(got.length > 5 && got.reduce((n, m) => n + m.text.length, 0) <= 1000);
  assert.equal(relevant([mem("z".repeat(5000))], "z", NOW, 1000)[0].text.length, 1000);
});

test("calc: what goes back into the expression is the number, in any language", () => {
  assert.equal(shownNumber(1234, "de-DE"), "1.234"); assert.equal(typedNumber(1234), "1234"); assert.equal(shownNumber(1234.5, "de-DE"), "1.234,5");
  assert.equal(shownNumber(0.1 + 0.2, "en-US"), "0.3"); assert.equal(shownNumber(1234567, "en-US"), "1,234,567"); assert.equal(shownNumber(0, "en-US"), "0"); assert.equal(shownNumber(123456789012345, "en-US"), "123,456,789,012,345");
  for (const v of [1234, -5, 0.3, 1 / 3, 2 ** 80, 1e-9, -3.5e-12, 123456789012345]) assert.ok(Math.abs(evaluate(typedNumber(v), "de-DE") - v) <= Math.abs(v) * 1e-11, typedNumber(v));
  assert.equal(shownNumber(2 ** 80, "en-US"), "1.208926e+24");
});
test("calc: commas are read the way the language writes them", () => {
  assert.equal(evaluate("1,5*2", "de-DE"), 3); assert.equal(evaluate("1.234,5+1", "de-DE"), 1235.5); assert.equal(evaluate("1.5*2", "de-DE"), 3);
  assert.equal(evaluate("1,234+1", "en-US"), 1235); assert.equal(plainCommas("1,234,567", "en-US"), "1234567"); assert.throws(() => evaluate("1,5", "en-US"));
  assert.equal(evaluate("2^3^2", "en-US"), 512); assert.equal(evaluate("(1+2)×3−4÷2", "en-US"), 7); assert.throws(() => evaluate("1/0"));
});
