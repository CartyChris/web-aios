/* Two-way sync: copy what changed on one side, keep both on a conflict, never delete. */
import test from "node:test";
import assert from "node:assert/strict";
import { planSync, conflictCopyPath, safeRelPath } from "../.test-build/sync-plan.js";

const f = (path, sha) => ({ path, sha });
const kinds = (plan) => plan.actions.map((a) => `${a.kind}:${a.path}`);

test("first sync: each side's new files cross over, identical ones are already in sync", () => {
  const p = planSync([f("a.md", "1"), f("same.md", "s")], [f("b.md", "2"), f("same.md", "s")], {});
  assert.deepEqual(kinds(p), ["push:a.md", "pull:b.md"]);
  assert.equal(p.inSync, 1);
  assert.deepEqual(p.nextBase["a.md"], { l: "1", r: "1" });
});

test("one side changed since they agreed: copy that side", () => {
  const base = { "a.md": { l: "1", r: "1" } };
  assert.deepEqual(kinds(planSync([f("a.md", "2")], [f("a.md", "1")], base)), ["push:a.md"]);
  assert.deepEqual(kinds(planSync([f("a.md", "1")], [f("a.md", "3")], base)), ["pull:a.md"]);
});

test("both changed: a conflict keeps both, the computer's beside the local one", () => {
  const p = planSync([f("notes/a.md", "2")], [f("notes/a.md", "3")], { "notes/a.md": { l: "1", r: "1" } });
  assert.deepEqual(p.actions, [{ kind: "conflict", path: "notes/a.md", copyPath: "notes/a (from computer).md" }]);
  assert.deepEqual(p.nextBase["notes/a.md"], { l: "2", r: "2" });
  // The copy then exists only here, so the next sync sends it across like any new file.
  const next = planSync([f("notes/a.md", "2"), f("notes/a (from computer).md", "3")], [f("notes/a.md", "2")], p.nextBase);
  assert.deepEqual(kinds(next), ["push:notes/a (from computer).md"]);
});

test("first sync with different content on both sides is a conflict, not an overwrite", () => {
  assert.deepEqual(kinds(planSync([f("x.md", "L")], [f("x.md", "R")], {})), ["conflict:x.md"]);
});

test("a file removed on one side is not copied back, and stays remembered", () => {
  const base = { "gone.md": { l: "1", r: "1" } };
  const removedThere = planSync([f("gone.md", "1")], [], base);
  assert.deepEqual(removedThere.actions, []);
  assert.deepEqual(removedThere.nextBase["gone.md"], { l: "1", r: null });
  assert.deepEqual(planSync([f("gone.md", "1")], [], removedThere.nextBase).actions, [], "still not copied back next time");
  const removedHere = planSync([], [f("gone.md", "1")], base);
  assert.deepEqual(removedHere.actions, []);
  assert.deepEqual(removedHere.nextBase["gone.md"], { l: null, r: "1" });
});

test("a removed file that is then edited on the other side comes back (the edit wins)", () => {
  const p = planSync([], [f("gone.md", "2")], { "gone.md": { l: null, r: "1" } });
  assert.deepEqual(kinds(p), ["pull:gone.md"]);
});

test("files too big to hash are reported, never guessed at", () => {
  assert.deepEqual(kinds(planSync([f("big.bin", "1")], [{ path: "big.bin" }], {})), ["too-large:big.bin"]);
});

test("paths that could climb out of the folder are ignored", () => {
  for (const p of ["../x", "/etc/passwd", "a/../../b", "a//b", "./a", "a\\b", ""]) assert.equal(safeRelPath(p), false, p);
  assert.equal(safeRelPath("notes/Daily 2026.md"), true);
  assert.deepEqual(planSync([f("../evil", "1")], [f("/abs", "2")], {}).actions, []);
});

test("conflict copy names", () => {
  assert.equal(conflictCopyPath("README"), "README (from computer)");
  assert.equal(conflictCopyPath("a/b.tar.gz"), "a/b.tar (from computer).gz");
  assert.equal(conflictCopyPath(".env"), ".env (from computer)");
});

test("a second conflict gets its own copy, beside the first one's", () => {
  const copy = "a (from computer).md";
  const base = { "a.md": { l: "2", r: "2" }, [copy]: { l: "9", r: "9" } };
  const copyOf = (local, remote) => planSync(local, remote, base).actions.find((a) => a.kind === "conflict").copyPath;
  assert.equal(copyOf([f("a.md", "3"), f(copy, "9")], [f("a.md", "4"), f(copy, "9")]), "a (from computer 2).md");
  assert.equal(copyOf([f("a.md", "3")], [f("a.md", "4"), f(copy, "9")]), "a (from computer 2).md", "a copy only the computer still has");
  assert.equal(copyOf([f("a.md", "3"), f(copy, "9"), f("a (from computer 2).md", "8")], [f("a.md", "4")]), "a (from computer 3).md");
});
