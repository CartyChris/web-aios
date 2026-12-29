/* Opening a person's own project in AI Studio. The archive is untrusted. */
import test from "node:test";
import assert from "node:assert/strict";
import { importProblem, readImport, guessTarget, MAX_IMPORT_FILES, MAX_IMPORT_BYTES } from "../.test-build/project-import.js";
import { buildPreview } from "../.test-build/preview.js";
import { makeZip } from "../.test-build/zip.js";
import { listZip, readZip } from "../.test-build/office/zipread.js";

const enc = (s) => new TextEncoder().encode(s);
const entry = (path, size = 1) => ({ path, size });
const read = (name, files) => readImport(name, Object.entries(files).map(([p, c]) => [p, typeof c === "string" ? enc(c) : c]));

test("a path that leaves the project refuses the whole import and names the file", () => {
  for (const p of ["../evil.js", "src/../../evil.js", "src\\..\\..\\evil.js"]) assert.match(importProblem([entry("ok.js"), entry(p)]), /points outside the project/, p);
  for (const p of ["/etc/passwd", "C:\\x.js", "c:/x.js", "\\\\server\\x.js"]) assert.match(importProblem([entry(p)]), /absolute path/, p);
  assert.match(importProblem([entry("../evil.js")]), /"\.\.\/evil\.js"/);
  assert.equal(importProblem([entry("app/[...slug]/page.tsx"), entry("a..b.js"), entry("src/")]), null);
});

test("the limits are exact, and a Mac's extra files do not count", () => {
  const many = (n) => Array.from({ length: n }, (_, i) => entry(`f${i}.js`));
  assert.equal(importProblem([...many(MAX_IMPORT_FILES), entry("__MACOSX/._f0.js"), entry("src/.DS_Store")]), null);
  assert.match(importProblem(many(MAX_IMPORT_FILES + 1)), /401 files, and AI Studio opens up to 400/);
  assert.equal(importProblem([entry("a", MAX_IMPORT_BYTES)]), null);
  assert.match(importProblem([entry("a", MAX_IMPORT_BYTES), entry("b", 200_000)]), /5\.2 MB/);
  assert.match(importProblem([entry("empty/")]), /no files/);
});

test("a zip of a folder opens as the project inside it", async () => {
  const bytes = makeZip([
    { path: "my-app-main/package.json", content: '{"dependencies":{"react":"19","vite":"7"}}' },
    { path: "my-app-main/src/main.tsx", content: "x" },
  ]);
  assert.equal(importProblem(listZip(bytes)), null);
  const p = readImport("my-app-main.zip", await readZip(bytes, async (b) => b));
  assert.deepEqual([p.name, p.targetId, p.files.map((f) => f.path), p.skipped], ["my-app-main", "vite-react", ["package.json", "src/main.tsx"], []]);
});

test("a folder that is part of the project is kept", () => {
  assert.deepEqual(read("x.zip", { "Assets/Scripts/A.cs": "a", "Assets/B.cs": "b" }).files.map((f) => f.path), ["Assets/B.cs", "Assets/Scripts/A.cs"]);
});

test("pictures and files with keys are left out, and named", () => {
  const p = read("x.zip", { "index.html": "hi", "logo.png": new Uint8Array([0x89, 0x50, 0, 1]), "old.txt": new Uint8Array([0xff, 0xfe, 0x41]), ".env": "KEY=1", ".env.local": "KEY=1", ".env.example": "KEY=" });
  assert.deepEqual(p.files.map((f) => f.path).sort(), [".env.example", "index.html"]);
  assert.deepEqual(p.skipped, ["logo.png", "old.txt", ".env", ".env.local"]);
});

test("the kind of project is read from its files", () => {
  const kind = (files) => guessTarget(Object.entries(files).map(([path, content]) => ({ path, content })));
  const pkg = (...deps) => ({ "package.json": JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, "1"])) }) });
  assert.equal(kind(pkg("next", "react")), "next-app");
  assert.equal(kind(pkg("react", "express")), "fullstack");
  assert.equal(kind(pkg("three")), "three-scene");
  assert.equal(kind(pkg("express")), "node-api");
  assert.equal(kind({ "package.json": "{oops" }), "vite-vanilla");
  assert.equal(kind({ "index.html": "" }), "single-html");
  assert.equal(kind({ "index.html": "", "app.js": "" }), "vite-vanilla");
  assert.equal(kind({ "app/main.py": "" }), "python-api");
  assert.equal(kind({ "project.godot": "" }), "godot");
  assert.equal(read("game.zip", { "game.html": "<p>" }).files[0].path, "index.html");
});

test("a plain website runs with its own styles and scripts, in order", () => {
  const files = [
    { path: "index.html", content: '<!doctype html><html><head><link rel="stylesheet" href="css/a.css?v=2"><link rel="icon" href="x.ico"><script defer src="js/late.js"></script><script src="https://cdn.example/x.js"></script></head><body><p>hi</p><script>inline()</script><script src="./js/app.js"></script></body></html>' },
    { path: "css/a.css", content: "b{content:'$&'}" }, { path: "js/app.js", content: 'app("</script>")' }, { path: "js/late.js", content: "late()" },
  ];
  const out = buildPreview(files, "vite-vanilla");
  assert.equal(out.linked, undefined);
  assert.match(out.html, /<style>b\{content:'\$&'\}<\/style>/);
  assert.match(out.html, /src="https:\/\/cdn\.example\/x\.js"/, "an outside script is left alone");
  const at = ["<p>hi", "inline()", 'app("<\\/script>")', "late()", "</body>"].map((s) => out.html.indexOf(s));
  assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), `order: ${at}`);
});
