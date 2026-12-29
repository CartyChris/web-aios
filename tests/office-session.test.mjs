/* When an office window's edits reach the file, and which file they reach. */
import test from "node:test";
import assert from "node:assert/strict";
import { createSession } from "../.test-build/office/session.js";

const setup = (path = null, files = {}) => {
  let n = 0;
  const s = createSession({ read: (p) => files[p] ?? "blank", write: (p, d) => { files[p] = d; }, newPath: () => `/new${++n}`, now: () => 7 }, path, path ? files[path] : "blank");
  return { s, files };
};

test("opening another document writes the pending edit to the one it was made in", () => {
  const { s, files } = setup("/a", { "/a": "A", "/b": "B" });
  s.edit("A typed");
  s.open("/b");
  assert.deepEqual(files, { "/a": "A typed", "/b": "B" });
  assert.equal(s.get().data, "B");
  assert.equal(s.dirty(), false);
});

test("a flush with nothing pending writes nothing, so a deleted file stays deleted", () => {
  const { s, files } = setup("/a", { "/a": "A" });
  delete files["/a"];
  s.flush();
  assert.deepEqual(files, {});
});

test("the first save and a rename keep the document; opening one changes it, even the same file", () => {
  const { s, files } = setup();
  const first = s.get().doc;
  s.edit("typed");
  s.flush();
  assert.equal(s.get().path, "/new1");
  assert.equal(s.get().savedAt, 7);
  assert.equal(s.get().doc, first, "an editor that redraws here throws the caret away");
  s.moved("/named");
  assert.equal(s.get().doc, first);
  s.edit((d) => d + "!");
  s.flush();
  assert.equal(files["/named"], "typed!");
  s.open("/named");
  assert.notEqual(s.get().doc, first);
});

test("several edits in one event build on each other, and listeners hear of them", () => {
  const { s } = setup();
  let heard = 0;
  const off = s.subscribe(() => heard++);
  s.edit("a");
  s.edit((d) => d + "b");
  assert.equal(s.get().data, "ab");
  off();
  s.edit("c");
  assert.equal(heard, 2);
});
