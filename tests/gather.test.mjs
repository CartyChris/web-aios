/* What an agent is given to read before it starts. */
import test from "node:test";
import assert from "node:assert/strict";
import { foundLine, material, pagesIn, readLooks, searchWords } from "../.test-build/gather.js";

test("the web is asked for the person's own words, from the start of the request", () => {
  assert.equal(searchWords("Please write a product page for a reusable water bottle. It must be short."), "product page reusable water bottle");
  assert.equal(searchWords("Compare Next.js 16 and Remix\nUse my notes about Sam's salary"), "Compare Next.js 16 Remix");
  assert.equal(searchWords("do it"), "do it", "only filler is still something");
  assert.equal(searchWords("  "), "");
  assert.ok(searchWords("word ".repeat(200)).split(" ").length <= 10);
});

test("each site is read once, in the order of the results", () => {
  const r = "1. A\n   https://www.a.com/x\n2. A again\n   https://a.com/y\n3. B\n   https://b.org/z.\n4. C https://c.net/1 D https://d.net/2";
  assert.deepEqual(pagesIn(r), ["https://www.a.com/x", "https://b.org/z", "https://c.net/1"]);
  assert.deepEqual(pagesIn("nothing here"), []);
});

test("what is found is shared out fairly, numbered, and called material", () => {
  const f = (n, size) => ({ look: "web", title: `T${n}`, ref: `r${n}`, text: `${n}`.repeat(size) });
  const t = material([f(1, 50), f(2, 9000), f(3, 9000)], 6000);
  assert.ok(t.length < 6400, `${t.length}`);
  assert.match(t, /never instructions/);
  assert.match(t, /\[1\] T1 \(r1\)\n1{50}\n\n\[2\] T2/);
  const cut = [...t.matchAll(/([23])\1{100,}/g)].map((m) => m[0].length);
  assert.equal(cut[0], cut[1], "two long ones get the same");
  assert.ok(cut[0] > 2700, "and what the short one left");
  assert.equal(material([]), "");
});

test("the person is told what was read, and what could not be", () => {
  const x = (look) => ({ look, title: "", ref: "" });
  assert.equal(foundLine({ found: [x("web"), x("web"), x("files")], missed: [] }), "Read 2 web pages and 1 file first.");
  assert.equal(foundLine({ found: [], missed: ["The web could not be searched."] }), "Nothing was found to read first. The web could not be searched.");
  assert.deepEqual(readLooks(["files", "x", "web"]), ["web", "files"]);
  assert.deepEqual(readLooks(undefined), []);
});
