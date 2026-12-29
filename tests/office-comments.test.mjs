/* Comments on a Writer document: stored on the text, carried by .docx and .odt. */
import test from "node:test";
import assert from "node:assert/strict";
import { toDocx, fromDocx, toOdt, fromOdt, toHtml, toMarkdown } from "../.test-build/office/doc.js";
import { placedComments, parseComments } from "../.test-build/office/comments.js";
import { parseDoc } from "../.test-build/office/files.js";
import { wellFormed } from "./office-doc.test.mjs";

const asMap = (entries) => new Map(entries.map((e) => [e.path, e.content]));
const part = (entries, path) => entries.find((e) => e.path === path)?.content;
const doc = {
  title: "t",
  blocks: [
    { t: "p", runs: [{ text: "Plain " }, { text: "both", b: true, cm: ["c0", "c1"] }, { text: " one", cm: ["c0"] }, { text: " end" }] },
    { t: "table", rows: [[[{ text: "Head", b: true, cm: ["c2"] }]], [[{ text: "cell" }]]] },
    { t: "list", ordered: false, items: [{ level: 0, runs: [{ text: "from here", cm: ["c3"] }] }] },
    { t: "p", runs: [{ text: "to here", href: "https://a.b/", cm: ["c3"] }, { text: "." }] },
  ],
  comments: [
    { id: "c0", text: "Is this <right> & done?\nSecond line", author: "Me", at: "2026-12-29T03:21:00Z" },
    { id: "c1", text: "Inner", author: "Ann \"A\"", at: "", done: true },
    { id: "c2", text: "On a heading cell", author: "", at: "" },
    { id: "c3", text: "Across blocks", author: "Me", at: "2026-01-01T00:00:00Z" },
  ],
};

test("docx: comments round-trip, resolved ones and ones across blocks included", () => {
  const out = toDocx(doc);
  for (const e of out) assert.equal(wellFormed(e.content), null, e.path);
  assert.deepEqual(fromDocx(asMap(out), "t"), doc);
  const body = part(out, "word/document.xml");
  for (let i = 0; i < 4; i++) for (const tag of ["RangeStart", "RangeEnd", "Reference"]) assert.equal(body.split(`<w:comment${tag} w:id="${i}"/>`).length, 2, `${tag} ${i} once`);
  assert.match(part(out, "word/commentsExtended.xml"), /w15:done="0"\/>.*w15:done="1"/);
  assert.match(part(out, "[Content_Types].xml"), /PartName="\/word\/comments.xml"/);
  assert.equal(part(toDocx({ ...doc, comments: [] }), "word/comments.xml"), undefined);
});

test("odt: comments round-trip", () => {
  const out = toOdt(doc);
  for (const e of out.slice(1)) assert.equal(wellFormed(e.content), null, e.path);
  assert.deepEqual(fromOdt(asMap(out), "t"), doc);
});

test("a comment on a point, as Word and LibreOffice allow, goes on the words before it", () => {
  const w = fromDocx(new Map([
    ["word/document.xml", '<w:document><w:body><w:p><w:r><w:t>word</w:t></w:r><w:r><w:commentReference w:id="7"/></w:r><w:r><w:t> more</w:t></w:r></w:p></w:body></w:document>'],
    ["word/comments.xml", '<w:comments><w:comment w:id="7" w:author="A"><w:p><w:r><w:t>hi</w:t></w:r></w:p></w:comment></w:comments>'],
  ]));
  assert.deepEqual(w.blocks[0].runs, [{ text: "word", cm: ["c7"] }, { text: " more" }]);
  const o = fromOdt(new Map([["content.xml", '<x><office:text><text:p><text:span>a<office:annotation><dc:creator>B</dc:creator><text:p>hi</text:p></office:annotation></text:span>b</text:p></office:text></x>']]));
  assert.deepEqual(o.blocks[0].runs, [{ text: "a", cm: ["c0"] }, { text: "b" }]);
  assert.equal(o.comments[0].text, "hi");
  assert.equal(parseComments([{ id: "a", at: "0000-00-00T00:00:00" }])[0].at, "", "LibreOffice's way of writing no time");
});

test("a comment whose text was deleted is hidden and not exported, then dropped on the next open", () => {
  const cut = { ...doc, blocks: doc.blocks.slice(1) };
  assert.deepEqual(placedComments(cut).map((c) => [c.id, c.quote]), [["c2", "Head"], ["c3", "from hereto here"]]);
  assert.ok(!part(toDocx(cut), "word/comments.xml").includes("Inner"));
  assert.deepEqual(parseDoc(cut).comments.map((c) => c.id), ["c2", "c3"]);
});

test("stored comments are checked, and older documents load without any", () => {
  assert.deepEqual(parseDoc(doc), doc);
  assert.equal("comments" in parseDoc({ title: "t", blocks: [] }), false);
  const bad = parseDoc({ title: "t", blocks: [{ t: "p", runs: [{ text: "x", cm: ["nope", 5, "ok", "ok"] }] }], comments: [{ id: '"><script>', text: "a" }, { id: "ok", text: 5, at: "soon" }, { id: "ok", text: "again" }, null] });
  assert.deepEqual(bad.blocks[0].runs, [{ text: "x", cm: ["ok"] }]);
  assert.deepEqual(bad.comments, [{ id: "ok", text: "", author: "", at: "" }]);
  assert.equal(parseComments(Array.from({ length: 5000 }, (_, i) => ({ id: `c${i}` }))).length, 1000);
});

test("the editor's page marks commented text; exports for readers do not", () => {
  assert.match(toHtml(doc), /<span data-comment="c1"><span data-comment="c0"><strong>both<\/strong><\/span><\/span>/);
  assert.ok(!toHtml(doc, { standalone: true }).includes("data-comment"));
  assert.ok(!toMarkdown(doc).includes("Inner"));
});
