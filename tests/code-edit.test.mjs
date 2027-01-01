/* What Enter, Tab, the comment key and a bracket do to code. */
import test from "node:test";
import assert from "node:assert/strict";
import { indent, indentUnit, newline, toggleComment, wrap } from "../.test-build/code-edit.js";

/** Text with | for each end of the selection, in and out. */
const run = (marked, fn) => {
  const a = marked.indexOf("|"), rest = marked.slice(0, a) + marked.slice(a + 1), j = rest.indexOf("|"), b = j < 0 ? a : j;
  const s = j < 0 ? rest : rest.slice(0, j) + rest.slice(j + 1), e = fn(s, a, b);
  if (!e) return null;
  const out = s.slice(0, e.from) + e.text + s.slice(e.to);
  return e.start === e.end ? `${out.slice(0, e.start)}|${out.slice(e.start)}` : `${out.slice(0, e.start)}|${out.slice(e.start, e.end)}|${out.slice(e.end)}`;
};

test("Enter keeps the indent, steps in after an opening bracket, and splits a pair", () => {
  assert.equal(run("  a|", newline), "  a\n  |");
  assert.equal(run("if (x) {|", newline), "if (x) {\n  |");
  assert.equal(run("  f({|})", newline), "  f({\n    |\n  })");
  assert.equal(run("def f():|", newline), "def f():\n  |");
  assert.equal(run("\tx {|", newline), "\tx {\n\t\t|");
  assert.equal(run("a|bc|d", newline), "a\n|d");
});

test("Tab writes at the caret, and moves whole lines when more than one is chosen", () => {
  const into = (s, a, b) => indent(s, a, b, false), out = (s, a, b) => indent(s, a, b, true);
  assert.equal(run("a|b", into), "a  |b");
  assert.equal(run("|a\n\nb|", into), "|  a\n\n  b|");
  assert.equal(run("|a\n|b", into), "|  a|\nb", "a line the selection only reaches the start of stays");
  assert.equal(run("|    a\n b|", out), "|  a\nb|");
  assert.equal(run("  ab|c", out), "ab|c");
  assert.equal(run("|  a", out), "|a");
  assert.equal(indentUnit("a\n\tb"), "\t");
});

test("comments go on and come off, at the depth of the shallowest line", () => {
  const c = (lang) => (s, a, b) => toggleComment(s, a, b, lang);
  assert.equal(run("|  a\n    b|", c("js")), "|  // a\n  //   b|");
  assert.equal(run("|  // a\n  //   b|", c("js")), "|  a\n    b|");
  assert.equal(run("x|", c("py")), "# x|");
  assert.equal(run("|a {}|", c("css")), "|/* a {} */|");
  assert.equal(run("|/* a {} */|", c("css")), "|a {}|");
  assert.equal(run("|a\n// b|", c("js")), "|// a\n// // b|", "a mix is commented, never uncommented");
  assert.equal(run("x|", c(null)), null);
  assert.equal(run("|", c("js")), null);
});

test("a bracket over a selection goes around it", () => {
  const w = (k) => (s, a, b) => wrap(s, a, b, k);
  assert.equal(run("a |b| c", w("(")), "a (|b|) c");
  assert.equal(run("a| c", w("(")), null);
  assert.equal(run("|a|", w("x")), null);
});
