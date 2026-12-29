/* A build used to live in the Build tab's component state: opening the Library, or closing the
 * window, threw the project, its versions and any running build away. */
import test from "node:test";
import assert from "node:assert/strict";
import { blankProject, fitProject, isUnsaved, parseProject, projectName, MAX_SESSION_CHARS } from "../.test-build/studio-session.js";

const file = (path, content = "x") => ({ path, content });
const version = (n, chars = 10) => ({ id: `v${n}`, at: n, label: `Version ${n}`, files: [file("index.html", String(n % 10).repeat(chars))] });
const project = (over = {}) => ({ ...blankProject(), name: "Clock", prompt: "a clock", files: [file("index.html", "<p>hi</p>")], openFile: "index.html", ...over });

test("a project survives being saved and read back", () => {
  const p = project({ targetId: "vite-react", versions: [version(1), version(2)], saved: true });
  assert.deepEqual(parseProject(JSON.parse(JSON.stringify(fitProject(p)))), p);
});

test("a project that fits is saved as it is", () => {
  const p = project({ versions: [version(1)] });
  assert.equal(fitProject(p), p);
});

test("over the limit the oldest versions go first, and the result really is under it", () => {
  // Quotes and newlines double in JSON, so counting plain characters would come out short.
  const quoted = (n) => ({ ...version(n), files: [file("a.js", '"\n'.repeat(100_000))] });
  const p = project({ versions: [1, 2, 3, 4, 5, 6].map(quoted) });
  const out = fitProject(p);
  assert.deepEqual(out.versions.map((v) => v.id), ["v4", "v5", "v6"]);
  assert.equal(out.files, p.files);
  assert.ok(JSON.stringify(out).length <= MAX_SESSION_CHARS);
  assert.equal(p.versions.length, 6, "the live project keeps them all");
});

test("files too big to save are left out, and it says so", () => {
  const out = fitProject(project({ files: [file("big.js", "x".repeat(MAX_SESSION_CHARS))], versions: [version(1)] }));
  assert.deepEqual([out.files, out.versions, out.notice, out.prompt], [null, [], "too-big", "a clock"]);
});

test("what is read back is checked", () => {
  for (const raw of [null, undefined, 3, "x", [1]]) assert.equal(parseProject(raw), null);
  const p = parseProject({ targetId: "nope", prompt: 4, files: [null, { path: "a", content: 2 }, file("ok.js")], versions: [null, { id: "v", at: 1 }, version(1)], openFile: "gone", saved: "yes", notice: "<b>" });
  assert.deepEqual(p, { targetId: "single-html", prompt: "", name: "", files: [file("ok.js")], versions: [version(1)], openFile: "ok.js", saved: false, notice: null });
  assert.equal(parseProject({ files: [], versions: [version(1)] }).versions.length, 0, "no versions of nothing");
});

test("a run that was cut off by a reload is still marked", () => {
  assert.equal(parseProject({ prompt: "a clock", notice: "interrupted" }).notice, "interrupted");
});

test("only a project with files that are nowhere else needs a question", () => {
  assert.equal(isUnsaved(blankProject()), false);
  assert.equal(isUnsaved(project()), true);
  assert.equal(isUnsaved(project({ saved: true })), false);
});

test("the name comes from the first sentence of the description", () => {
  assert.equal(projectName("a tide clock. With sound"), "a tide clock");
  assert.equal(projectName("?!"), "project");
});
