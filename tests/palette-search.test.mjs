/* The command palette over files: what is found, in what order, and that none of it is lost. */
import test from "node:test";
import assert from "node:assert/strict";
import { findFiles, rankCommands } from "../.test-build/palette-search.js";

let clock = 0;
const file = (path, content = "") => ({ path, name: path.split("/").pop(), kind: "file", content, updatedAt: ++clock });

test("a match inside a file is found and carries the line it is on", () => {
  const hits = findFiles([file("/notes/trip.md", "# Trip\nBook the ferry to Mull\nPack")], "ferry");
  assert.deepEqual(hits, [{ path: "/notes/trip.md", name: "trip.md", line: "Book the ferry to Mull" }]);
});

test("names come before contents, even when the content match is newer", () => {
  const hits = findFiles([file("/ferry.md", "x"), file("/b.md", "the ferry")], "ferry");
  assert.deepEqual(hits.map((h) => h.path), ["/ferry.md", "/b.md"]);
  assert.equal(hits[0].line, undefined);
});

test("many matching names do not crowd out the contents", () => {
  const files = [file("/z.md", "a ferry"), ...Array.from({ length: 20 }, (_, i) => file(`/ferry${i}.md`))];
  assert.equal(findFiles(files, "ferry").at(-1).path, "/z.md");
});

test("folders and the trash are never offered", () => {
  const files = [{ ...file("/ferry"), kind: "dir" }, file("/.trash/k3x~%2Fferry.md", "ferry"), file("/.trash/k3x~%2Fd/ferry.md", "ferry")];
  assert.deepEqual(findFiles(files, "ferry"), []);
});

test("with contents off, only names are looked at", () => {
  assert.deepEqual(findFiles([file("/ferry.md", "x"), file("/b.md", "the ferry")], "ferry", 8, false).map((h) => h.path), ["/ferry.md"]);
});

test("a long line is cut to a stretch around the match", () => {
  const [hit] = findFiles([file("/a.txt", `${"x ".repeat(200)}ferry${" y".repeat(200)}`)], "ferry");
  assert.match(hit.line, /^\.\.\..*ferry/);
  assert.ok(hit.line.length < 140, `${hit.line.length}`);
});

test("office files are searched by what was written in them, and pictures not at all", () => {
  const doc = file("/documents/a.wdoc", JSON.stringify({ kind: "doc", blocks: [{ type: "paragraph", runs: [{ text: "Book the ferry" }] }] }));
  assert.equal(findFiles([doc], "ferry")[0].line, "Book the ferry");
  assert.deepEqual(findFiles([doc], "blocks"), [], "a field name is not text");
  assert.deepEqual(findFiles([file("/p.png", "data:image/png;base64,ferry")], "ferry"), []);
});

test("a content match survives ranking, below every name match, and past the limit", () => {
  const named = Array.from({ length: 80 }, (_, i) => ({ label: `Open ferry ${i}` }));
  const inside = { label: "Open trip.md", hint: "/notes/trip.md", line: "Book the ferry" };
  const out = rankCommands([inside, ...named], "ferry");
  assert.equal(out.length, 60);
  assert.equal(out.at(-1), inside);
  assert.deepEqual(rankCommands([inside, { label: "Open Chat" }], "ferry"), [inside]);
});

test("labels still rank by how well they match", () => {
  const out = rankCommands([{ label: "Dark blue wallpaper" }, { label: "Dock position: left" }], "dkl").map((c) => c.label);
  assert.equal(out[0], "Dock position: left");
});
