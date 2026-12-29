/* A project from GitHub: addresses, which files are kept, hostile archives, and patches that git takes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseRepoAddress, repoId, zipUrl, treeUrl, rawUrl, leftOutWhy, describeLeft, isSafePath, openArchive, readTree, parseManifest, RepoTooBig,
  changesOf, makePatch, workingFiles, keepLineEnds, fitReply, treeRows, onlyWay, searchFiles, MAX_HITS,
} from "../.test-build/repo.js";
import { makeZip } from "../.test-build/zip.js";

const at = (over = {}) => ({ owner: "o", name: "n", ref: "HEAD", folder: "", gist: false, ...over });

test("the addresses people have for a project are read", () => {
  assert.deepEqual(parseRepoAddress("octocat/Hello-World"), at({ owner: "octocat", name: "Hello-World" }));
  assert.deepEqual(parseRepoAddress(" https://github.com/octocat/Hello-World.git "), at({ owner: "octocat", name: "Hello-World" }));
  assert.deepEqual(parseRepoAddress("github.com/a/b?tab=readme-ov-file#top"), at({ owner: "a", name: "b" }));
  assert.deepEqual(parseRepoAddress("https://www.github.com/a/b/tree/dev/src/app%20one/"), at({ owner: "a", name: "b", ref: "dev", folder: "src/app one" }));
  assert.deepEqual(parseRepoAddress("a/b", "feature/x"), at({ owner: "a", name: "b", ref: "feature/x" }));
  assert.deepEqual(parseRepoAddress("github.com/a/b/tree/feature/x/src", "feature/x"), at({ owner: "a", name: "b", ref: "feature/x", folder: "src" }));
  const id = "6cad326836d38bd3a7ae";
  assert.deepEqual(parseRepoAddress(`https://gist.github.com/octocat/${id}`), at({ owner: "octocat", name: id, gist: true }));
  assert.equal(parseRepoAddress(`https://gist.github.com/${id}`).name, id);
});

test("anything else is refused", () => {
  for (const bad of ["", "octocat", "a/b/c", "https://gitlab.com/a/b", "https://github.com.evil.example/a/b", "https://user:pw@github.com/a/b", "https://github.com:8443/a/b",
    "ftp://github.com/a/b", "https://github.com/a", "https://github.com/a/b/issues/1", "https://github.com/a/b/blob/main/x.js", "a/..", "../b", "-a/b", "github.com/a",
    "https://github.com/a/b/tree/main/%2e%2e%2fx", "https://github.com/a/b/tree/%5c", "https://gist.github.com/a/nothex", "https://github.com/a/b/tree/%zz", "javascript:alert(1)"]) assert.equal(parseRepoAddress(bad), null, bad);
  for (const branch of ["a b", "../x", "-x", "x..y", "x?y", "x/", "x.lock"]) assert.equal(parseRepoAddress("a/b", branch), null, branch);
});

test("the addresses to fetch are on GitHub and escape what they carry", () => {
  const a = at({ owner: "Oct", name: "Hi", ref: "feature/a+b", folder: "src/my app" });
  assert.equal(zipUrl(a), "https://codeload.github.com/Oct/Hi/zip/feature/a%2Bb");
  assert.equal(zipUrl(at({ name: "abc", gist: true })), "https://codeload.github.com/gist/abc/zip/HEAD");
  assert.equal(treeUrl(a), "https://api.github.com/repos/Oct/Hi/git/trees/feature%2Fa%2Bb%3Asrc%2Fmy%20app?recursive=1");
  assert.equal(rawUrl(a, "src/my app/a#b.ts"), "https://raw.githubusercontent.com/Oct/Hi/feature/a%2Bb/src/my%20app/a%23b.ts");
  assert.equal(repoId(a), "oct/hi@feature/a+b:src/my app");
});

test("files are kept or left out for a reason that is told", () => {
  assert.equal(leftOutWhy("src/a.ts", 10), null);
  assert.equal(leftOutWhy("package-lock.json", 50_000), null);
  assert.match(leftOutWhy("package-lock.json", 150_000), /lock file/);
  assert.match(leftOutWhy("src/big.json", 300_000), /200 KB/);
  assert.match(leftOutWhy("web/node_modules/x/i.js", 1), /other people/);
  for (const p of [".env", "app/.env.local", ".env.example"]) assert.match(leftOutWhy(p, 1), /keys/);
  assert.match(leftOutWhy("a\\b.txt", 1), /name/);
  assert.equal(leftOutWhy("vendored.ts", 1), null);
  assert.equal(describeLeft([{ path: "a", why: "not text" }, { path: "b", why: "over 200 KB" }, { path: "c", why: "not text" }]), "2 not text, 1 over 200 KB");
  for (const p of ["../x", "/x", "a//b", "a/./b", "C:/x", ".git/config", "a/.GIT/hooks/x", "a\0b", ""]) assert.equal(isSafePath(p), false, JSON.stringify(p));
});

/* ── archives ────────────────────────────────────────────────────────────── */

const inflate = async (b, max) => { const out = inflateRawSync(b, { maxOutputLength: Math.max(1, max) }); return new Uint8Array(out); };
const COMMIT = "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d";
/** An archive as GitHub makes it: a wrapping folder, and the commit in the comment. */
function archive(files, { top = "n-main/", comment = COMMIT } = {}) {
  const zip = makeZip(Object.entries(files).map(([p, content]) => ({ path: top + p, content })), { when: new Date(2026, 0, 1), deflate: (b) => new Uint8Array(deflateRawSync(b)) });
  const out = new Uint8Array(zip.length + comment.length);
  out.set(zip); out.set(new TextEncoder().encode(comment), zip.length); out[zip.length - 2] = comment.length;
  return out;
}
/** Overwrite an entry's stated size in the directory. */
function claim(zip, name, size) {
  const v = new DataView(zip.buffer, zip.byteOffset);
  for (let o = 0; o + 46 < zip.length; o++) if (v.getUint32(o, true) === 0x02014b50 && new TextDecoder().decode(zip.subarray(o + 46, o + 46 + v.getUint16(o + 28, true))) === name) v.setUint32(o + 24, size, true);
  return zip;
}

test("an archive with a wrapping folder opens as the project", async () => {
  const bom = "\ufeffhello\r\nthere";
  const { manifest, texts } = await openArchive(archive({ "README.md": "# Hi\n".repeat(50), "src/a.ts": bom, "logo.png": new Uint8Array([137, 80, 0, 1]), "latin.txt": new Uint8Array([0xe9, 0x20]), ".env": "KEY=1", "empty.txt": "" }), at(), inflate);
  assert.deepEqual([...texts.keys()].sort(), ["README.md", "empty.txt", "src/a.ts"]);
  assert.equal(texts.get("src/a.ts"), bom, "a byte order mark and Windows line ends stay");
  assert.equal(manifest.commit, COMMIT);
  assert.deepEqual(manifest.files.map((f) => f.path), ["README.md", "empty.txt", "src/a.ts"]);
  assert.match(manifest.files[0].hash, /^[0-9a-f]{8}$/);
  assert.equal(describeLeft(manifest.left), "2 not text, 1 may hold keys (.env)");
  assert.deepEqual(parseManifest(JSON.parse(JSON.stringify(manifest))), manifest);
  assert.equal(parseManifest({ owner: 1 }), null);
});

test("a folder address keeps the folder's files, under their full paths", async () => {
  const { texts, manifest } = await openArchive(archive({ "a.txt": "a", "src/b.txt": "b", "src2/c.txt": "c" }), at({ folder: "src" }), inflate);
  assert.deepEqual([...texts], [["src/b.txt", "b"]]);
  assert.deepEqual(manifest.left, []);
  await assert.rejects(openArchive(archive({ "a.txt": "a" }), at({ folder: "nope" }), inflate), /no text files in nope/);
});

test("a hostile archive is refused before anything of it is used", async () => {
  let unpacked = 0;
  const watch = (b, m) => { unpacked++; return inflate(b, m); };
  const long = "x".repeat(500);
  // makeZip drops a leading slash, so the absolute name is written over one of the same length.
  const abs = archive({ "x": long }, { top: "#etc/" });
  for (let o = 0; o < abs.length; o++) if (abs[o] === 35) abs[o] = 47;
  for (const zip of [archive({ "ok.txt": long, "../../evil.txt": long }), archive({ "ok.txt": long, "C:/x.txt": long }, { top: "" }), abs]) await assert.rejects(openArchive(zip, at(), watch), /outside the project/);
  const many = makeZip(Array.from({ length: 10_000 }, (_, i) => ({ path: `n/${i}`, content: "" })), new Date(2026, 0, 1));
  await assert.rejects(openArchive(many, at(), watch), (e) => e instanceof RepoTooBig && /10000 files/.test(e.message));
  await assert.rejects(openArchive(new Uint8Array(100), at(), watch), /Not a zip/);
  assert.equal(unpacked, 0);
});

test("a zip bomb is never unpacked, whatever size it states", async () => {
  const bomb = "0".repeat(20_000_000);
  let most = 0;
  const watch = async (b, m) => { const out = await inflate(b, m); most = Math.max(most, out.length); return out; };
  // Honest about its size: left out by it.
  const honest = await openArchive(archive({ "a.txt": "a", "bomb.txt": bomb }), at(), watch);
  assert.deepEqual(honest.manifest.left, [{ path: "bomb.txt", why: "over 200 KB" }]);
  // Not honest: stopped where it said it would end.
  await assert.rejects(openArchive(claim(archive({ "a.txt": "a", "bomb.txt": bomb }), "n-main/bomb.txt", 1000), at(), watch));
  assert.ok(most <= 1000, `${most} bytes came out of one file`);
  // Many small ones that are too much together.
  const many = archive(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`${i}.txt`, "0".repeat(190_000)])));
  await assert.rejects(openArchive(many, at(), async () => assert.fail("unpacked")), (e) => e instanceof RepoTooBig);
});

test("GitHub's list of a folder is read, and a cut one is not taken for all of it", () => {
  const tree = [{ path: "b.ts", type: "blob", size: 5 }, { path: "sub", type: "tree" }, { path: "sub/c.ts", type: "blob", size: 6 }, { path: 4, type: "blob", size: 1 }, null];
  assert.deepEqual(readTree({ tree }, "src"), [{ path: "src/b.ts", size: 5 }, { path: "src/sub/c.ts", size: 6 }]);
  assert.equal(readTree({ message: "Not Found" }, "src"), null);
  assert.throws(() => readTree({ tree, truncated: true }, "src"), RepoTooBig);
});

/* ── patches ─────────────────────────────────────────────────────────────── */

/** A small reader of patches, apart from the code that writes them. Checks every hunk's counts and context. */
function apply(files, patch) {
  const out = new Map(files);
  for (const part of patch.split(/^(?=diff --git )/m).filter(Boolean)) {
    const name = (re) => re.exec(part)?.[1].replace(/\t$/, "");
    const from = name(/^rename from (.*)$/m) ?? name(/^--- a\/(.*)$/m) ?? name(/^diff --git a\/(.*) b\//), to = name(/^rename to (.*)$/m) ?? name(/^\+\+\+ b\/(.*)$/m) ?? name(/^diff --git a\/.* b\/(.*)$/m);
    const old = /^new file/m.test(part) ? "" : out.get(from);
    assert.notEqual(old, undefined, `${from} exists`);
    const src = old.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let result = "", pos = 0;
    for (const h of part.split(/^(?=@@ )/m).slice(1)) {
      const [, a, an = "1", b, bn = "1"] = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@\n/.exec(h);
      const start = Number(an) ? a - 1 : Number(a);
      assert.ok(start >= pos, "hunks are in order");
      result += src.slice(pos, start).join(""); pos = start;
      assert.equal((result.match(/\n/g) ?? []).length + (Number(bn) ? 1 : 0), Number(b), "the new side starts where it says");
      let na = 0, nb = 0;
      const lines = h.slice(h.indexOf("\n") + 1).match(/[^\n]*\n/g);
      lines.forEach((l, i) => {
        if (l[0] === "\\") return;
        const text = lines[i + 1]?.[0] === "\\" ? l.slice(1, -1) : l.slice(1);
        if (l[0] !== "+") { assert.equal(src[pos], text, "context matches"); pos++; na++; }
        if (l[0] !== "-") { result += text; nb++; }
      });
      assert.deepEqual([na, nb], [Number(an), Number(bn)], "the counts are right");
    }
    result += src.slice(pos).join("");
    if (from !== to || /^deleted file/m.test(part)) out.delete(from);
    if (!/^deleted file/m.test(part)) out.set(to, result);
  }
  return out;
}

const hasGit = spawnSync("git", ["--version"]).status === 0;
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "repo-patch-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
function gitApplies(t, before, patch, after) {
  const dir = temp(t), git = (...a) => spawnSync("git", ["-c", "core.autocrlf=false", ...a], { cwd: dir, input: patch, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
  for (const [p, text] of before) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); }
  const check = git("apply", "--check", "-");
  assert.equal(check.status, 0, `${check.stderr}\n${patch.slice(0, 2000)}`);
  git("apply", "--whitespace=nowarn", "-");
  const got = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
  assert.deepEqual(got, [...after.keys()].sort());
  for (const [p, text] of after) assert.equal(fs.readFileSync(path.join(dir, p), "utf8"), text, p);
}

const twenty = Array.from({ length: 40 }, (_, i) => `line ${i + 1}\n`).join("");
const CASES = {
  "one line in the middle, and two far apart": [{ "a.txt": twenty }, { "a.txt": twenty.replace("line 5\n", "five\n").replace("line 30\n", "") }],
  "changes six and seven lines apart": [{ "a.txt": twenty }, { "a.txt": twenty.replace("line 5\n", "x\n").replace("line 12\n", "y\n").replace("line 20\n", "z\n") }],
  "first and last line": [{ "a.txt": twenty }, { "a.txt": `top\n${twenty}end\n` }],
  "no newline at the end, before, after and both": [{ "a": "x\ny", "b": "x\ny\n", "c": "x\ny" }, { "a": "x\ny\n", "b": "x\ny", "c": "x\nz" }],
  "added, deleted and empty files": [{ "old.txt": "bye\n", "void": "", "fills": "", "keep": "k\n" }, { "old.txt": null, "void": null, "fills": "now\n", "dir/new.txt": "hi\n", "none.txt": "", "one": "x" }],
  "emptied file": [{ "a": "x\ny\n" }, { "a": "" }],
  "renamed, and renamed with a change": [{ "a/one.txt": twenty, "two.txt": twenty.replaceAll("line", "row") }, { "a/one.txt": null, "b/uno.txt": twenty, "two.txt": null, "dos.txt": twenty.replaceAll("line", "row").replace("row 9\n", "nine\n") }],
  "Windows line ends and names that need care": [{ "my file.txt": "a\r\nb\r\nc\r\n", "é.txt": "x\n", 'q"uote.txt': "x\n" }, { "my file.txt": "a\r\nB\r\nc\r\n", "é.txt": "y\n", 'q"uote.txt': "y\n", "new file.txt": "n\n" }],
  "lines that look like a patch": [{ "a": "--- x\n+++ y\n@@ -1 +1 @@\n" }, { "a": "--- x\n+++ z\n@@ -1 +1 @@\ndiff --git\n" }],
};
for (const [name, [was, edits]] of Object.entries(CASES)) {
  test(`a patch gives back the changed files: ${name}`, (t) => {
    const original = new Map(Object.entries(was)), changed = new Map(Object.entries(edits)), after = new Map(workingFiles(original, changed));
    const patch = makePatch(changesOf(original, changed));
    if (!/"/.test(patch)) assert.deepEqual([...apply(original, patch)].sort(), [...after].sort());
    if (hasGit) gitApplies(t, original, patch, after);
  });
}

test("patches of many random edits apply", (t) => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 60; round++) {
    const lines = Array.from({ length: rnd(40) }, () => `${rnd(6)}\n`), next = [...lines];
    for (let k = rnd(8); k > 0; k--) next.splice(rnd(next.length + 1), rnd(3), ...Array.from({ length: rnd(3) }, () => `${rnd(9)}\n`));
    const a = lines.join("").slice(0, rnd(2) ? undefined : -1), b = next.join("").slice(0, rnd(2) ? undefined : -1);
    const original = new Map([["f", a]]), changed = new Map([["f", b]]), patch = makePatch(changesOf(original, changed));
    assert.equal(apply(original, patch).get("f"), b);
    if (hasGit && round < 15 && a !== b) gitApplies(t, original, patch, changed);
  }
});

test("a rename is told apart from a deletion and an unrelated new file", () => {
  const kinds = (was, edits) => changesOf(new Map(Object.entries(was)), new Map(Object.entries(edits))).map((c) => [c.kind, c.path, c.from]);
  assert.deepEqual(kinds({ a: twenty }, { a: null, b: twenty }), [["renamed", "b", "a"]]);
  assert.deepEqual(kinds({ a: twenty }, { a: null, b: "other\n" }), [["deleted", "a", undefined], ["added", "b", undefined]]);
  assert.deepEqual(kinds({ a: "x" }, { a: "x", gone: null }), []);
});

test("editing a Windows file in a text box changes only the lines that were edited", () => {
  const was = "a\r\nb\r\nc\r\n";
  assert.equal(keepLineEnds(was, "a\nB\nc\nd\n"), "a\r\nB\r\nc\r\nd\r\n");
  assert.equal(keepLineEnds(was, "a\nb\nc\n"), was);
  assert.equal(keepLineEnds("a\nb\r\nc\n", "a\nb\nc\nd\n"), "a\nb\r\nc\nd\n", "mixed ends stay where they were");
  assert.equal(keepLineEnds("a\n", "b\n"), "b\n");
  assert.equal(fitReply("a\nb", "a\nc\n"), "a\nc", "a file without a last newline keeps none");
  assert.equal(fitReply(was, "a\nx\nc"), "a\r\nx\r\nc\r\n");
  assert.equal(fitReply(undefined, "new"), "new\n");
});

/* ── looking around ──────────────────────────────────────────────────────── */

test("the tree shows folders first and only what is open", () => {
  const paths = ["z.md", "src/lib/a.ts", "src/b.ts", "__proto__/x"], rows = (open) => treeRows(paths, new Set(open)).map((r) => `${r.depth}${r.dir ? "+" : " "}${r.path}`);
  assert.deepEqual(rows([]), ["0+__proto__", "0+src", "0 z.md"]);
  assert.deepEqual(rows(["src"]), ["0+__proto__", "0+src", "1+src/lib", "1 src/b.ts", "0 z.md"]);
});

test("the tree starts open down to the first folder with a choice", () => {
  assert.deepEqual(onlyWay(["src/app/ui/a.ts", "src/app/ui/deep/b.ts", "src/app/ui/c.ts"]), ["src", "src/app", "src/app/ui"]);
  assert.deepEqual(onlyWay(["src/lib/a.ts", "src/library/b.ts"]), ["src"], "a name that only starts the same is another folder");
  assert.deepEqual(onlyWay(["src/a.ts", "src/lib/b.ts"]), ["src"], "a file beside a folder is a choice");
  assert.deepEqual(onlyWay(["src/a.ts", "README.md"]), []);
  assert.deepEqual(onlyWay(["one/two/only.ts"]), ["one", "one/two"]);
  assert.deepEqual(onlyWay(["README.md"]), []);
  assert.deepEqual(onlyWay([]), []);
});

test("search finds plain text by file and line, and stops at its limit", () => {
  const files = [["a.ts", "one\r\nTwo (x)\ntwo"], ["b.ts", "nothing"]];
  assert.deepEqual(searchFiles(files, "two").files, [{ path: "a.ts", lines: [{ n: 2, text: "Two (x)" }, { n: 3, text: "two" }], more: 0 }]);
  assert.equal(searchFiles(files, "two", true).total, 1);
  assert.equal(searchFiles(files, "(x").total, 1, "not a pattern");
  assert.equal(searchFiles(files, "").total, 0);
  const many = Array.from({ length: 30 }, (_, i) => [`${i}`, "hit\n".repeat(60)]), r = searchFiles(many, "hit");
  assert.equal(r.total, MAX_HITS); assert.equal(r.capped, true); assert.equal(r.files[0].more, 10);
});
