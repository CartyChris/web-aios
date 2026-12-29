/* Files in and out, AI edits, and which window opens a file.
 *
 * Before: an AI edit landed in whatever file was open when the reply came, imports replaced files
 * of the same name and ruined PDFs, and pictures downloaded as text.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { dataUrlToBytes } from "../.test-build/data-url.js";
import { freeName, decodeText, fileContent } from "../.test-build/import-file.js";
import { judgeEdit, explainVerdict, besidePath, unwrapDocument } from "../.test-build/ai-edit.js";
import { appForFile, windowForFile } from "../.test-build/open-with.js";
import { makeZip } from "../.test-build/zip.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255];
const b64 = (bytes, mime) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const utf8 = (s) => new TextEncoder().encode(s);

test("a data URL becomes its real bytes", () => {
  const r = dataUrlToBytes(b64(PNG, "image/png"));
  assert.equal(r.mime, "image/png");
  assert.deepEqual([...r.bytes], PNG);
  assert.deepEqual(dataUrlToBytes(" data:image/svg+xml;charset=utf-8,%3Csvg%3E%C3%A9 50%\n"), { mime: "image/svg+xml", bytes: utf8("<svg>\u00e9 50%") });
  assert.deepEqual([...dataUrlToBytes("data:,%FF").bytes], [255]);
  assert.equal(dataUrlToBytes("data:image/png;base64,").bytes.length, 0);
});

test("text that only looks like a data URL is left alone", () => {
  for (const s of ["", "hello, world", "data: a, b", "data:\n  - a, b", "data:image/png;base64,***", "data:image/png", "metadata:text/plain,x"]) {
    assert.equal(dataUrlToBytes(s), null, JSON.stringify(s));
  }
});

test("a picture leaves as bytes, a text file as it is, in a download and in a zip", () => {
  const url = b64(PNG, "image/png");
  assert.deepEqual([...fileContent("a.png", url)], PNG);
  assert.equal(fileContent("url.txt", url), url);
  assert.equal(fileContent("a.md", "# hi"), "# hi");
  const zip = Buffer.from(makeZip([{ path: "a.png", content: fileContent("a.png", url) }]));
  assert.ok(zip.includes(Buffer.from(PNG)) && !zip.includes("base64"));
});

test("an import never takes a name in use", () => {
  const all = ["/imported/a.md", "/imported/a 2.md", "/imported/docs/x.md", "/imported/.env"];
  assert.equal(freeName(all, "/imported/a.md"), "/imported/a 3.md");
  assert.equal(freeName(all, "/imported/b.md"), "/imported/b.md");
  assert.equal(freeName(all, "/imported/docs"), "/imported/docs 2", "a file must not take a folder's name");
  assert.equal(freeName(all, "/imported/.env"), "/imported/.env 2");
});

test("only text is read as text", () => {
  assert.equal(decodeText(utf8("caf\u00e9\r\n\tok")), "caf\u00e9\r\n\tok");
  assert.equal(decodeText(new Uint8Array()), "");
  assert.equal(decodeText(utf8("%PDF-1.4\nall ascii")), null);
  assert.equal(decodeText(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), null);
  assert.equal(decodeText(new Uint8Array(PNG)), null);
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), "caf\u00e9", "an older one-byte text file");
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0])), "hi", "UTF-16");
});

test("an AI edit goes in only when the same file is open with the same text", () => {
  const sent = { path: "/notes/a.md", text: "one" };
  assert.equal(judgeEdit(sent, { path: "/notes/a.md", text: "one" }, false), "apply");
  assert.equal(judgeEdit(sent, { path: "/notes/b.md", text: "one" }, false), "moved");
  assert.equal(judgeEdit(sent, { path: null, text: "" }, false), "moved");
  assert.equal(judgeEdit(sent, null, false), "moved", "the window was closed");
  assert.equal(judgeEdit(sent, { path: "/notes/a.md", text: "one two" }, false), "changed");
  assert.equal(judgeEdit(sent, sent, true), "cut", "a cut-off reply never replaces the file");
  for (const w of ["cut", "moved", "changed"]) assert.match(explainVerdict(w, "a.md"), /a\.md/);
});

test("the offered copy sits next to the file", () => {
  assert.equal(besidePath("/notes/a.b.md"), "/notes/a.b (AI edit).md");
  assert.equal(besidePath("/code.d/Makefile"), "/code.d/Makefile (AI edit)");
  assert.equal(besidePath("/x/.env"), "/x/.env (AI edit)");
});

test("a fence round the whole document comes off, the document's own stay", () => {
  assert.equal(unwrapDocument("```markdown\n# A\n\n```js\nx\n```\n```"), "# A\n\n```js\nx\n```");
  assert.equal(unwrapDocument("```\n# A\n```"), "# A");
  const doc = "# A\n\n```js\nx\n```";
  assert.equal(unwrapDocument(doc), doc);
  const two = "```\na\n```\ntext\n```\nb\n```";
  assert.equal(unwrapDocument(two), two);
});

test("each kind of file has its app", () => {
  assert.equal(appForFile("/a.md", ""), "notes");
  assert.equal(appForFile("/a.TXT", ""), "notes");
  assert.equal(appForFile("/a.wdoc", "{}"), "writer");
  assert.equal(appForFile("/a.js", "data: 1, 2"), "ide");
  assert.equal(appForFile("/a.png", b64(PNG, "image/png")), "ide");
  assert.equal(appForFile("/a.pdf", b64([37, 80], "application/pdf")), null);
});

test("a file already open is found, on this desktop first", () => {
  const w = (id, workspace, z, path, more) => ({ id, appId: "notes", workspace, z, args: { path }, ...more });
  const all = [w("far", 2, 9, "/a.md"), w("back", 1, 1, "/a.md"), w("front", 1, 5, "/a.md"), w("other", 1, 8, "/b.md"), { id: "bare", appId: "notes", workspace: 1, z: 10 }];
  assert.equal(windowForFile(all, "notes", "/a.md", 1).id, "front");
  assert.equal(windowForFile(all, "notes", "/a.md", 3).id, "far", "one on another desktop beats a second copy");
  assert.equal(windowForFile([...all, w("pin", 2, 6, "/a.md", { pinned: true })], "notes", "/a.md", 1).id, "pin");
  assert.equal(windowForFile(all, "ide", "/a.md", 1), null);
  assert.equal(windowForFile(all, "notes", "/c.md", 1), null);
});
