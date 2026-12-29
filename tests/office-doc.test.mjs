/* Writer's document model: every format round-trips what the model holds. */
import test from "node:test";
import assert from "node:assert/strict";
import { toDocx, fromDocx, toOdt, fromOdt, toMarkdown, fromMarkdown, toHtml, parseInline, wordCount, toBase64, fromBase64 } from "../.test-build/office/doc.js";
import { makeZip } from "../.test-build/zip.js";
import { readZip, listZip } from "../.test-build/office/zipread.js";
import { inflateRawSync } from "node:zlib";

/** Strict well-formedness: every open tag closed in order, attributes quoted. */
export function wellFormed(xml) {
  const stack = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->/g;
  let m, last = 0;
  while ((m = re.exec(xml))) {
    if (xml.slice(last, m.index).includes("<")) return `stray < before ${m.index}`;
    last = re.lastIndex;
    if (!m[2]) continue;
    if (m[1]) { if (stack.pop() !== m[2]) return `mismatched </${m[2]}> at ${m.index}`; }
    else if (!m[4]) stack.push(m[2]);
  }
  if (xml.slice(last).includes("<")) return "stray < at end";
  return stack.length ? `unclosed <${stack.at(-1)}>` : null;
}

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const sample = {
  title: "Plan & notes",
  blocks: [
    { t: "h", level: 1, runs: [{ text: "Quarterly plan" }] },
    { t: "p", runs: [{ text: "Plain, " }, { text: "bold", b: true }, { text: " and " }, { text: "italic", i: true }, { text: " with " }, { text: "a link", href: "https://example.com/x?a=1&b=2" }, { text: " <tags> & ampersands." }] },
    { t: "p", align: "center", runs: [{ text: "Centred " }, { text: "struck", s: true }, { text: " " }, { text: "code()", code: true }, { text: " red", color: "#cc0000" }] },
    { t: "h", level: 2, runs: [{ text: "Steps" }] },
    { t: "list", ordered: true, items: [{ runs: [{ text: "First" }], level: 0 }, { runs: [{ text: "Nested a" }], level: 1 }, { runs: [{ text: "Nested b" }], level: 1 }, { runs: [{ text: "Second" }], level: 0 }] },
    { t: "list", ordered: false, items: [{ runs: [{ text: "Bullet" }], level: 0 }] },
    { t: "quote", runs: [{ text: "Measure twice." }] },
    { t: "code", text: "const x = 1;\n  indented()" },
    { t: "table", rows: [[[{ text: "Name" }], [{ text: "Qty" }]], [[{ text: "Apples" }], [{ text: "3" }]]] },
    { t: "img", src: PNG, alt: "a pixel", w: 320, h: 180 },
    { t: "hr" },
    { t: "pagebreak" },
    { t: "p", runs: [{ text: "End." }] },
  ],
};

const asMap = (entries) => new Map(entries.map((e) => [e.path, typeof e.content === "string" ? e.content : e.content]));
// Table header cells are written bold in .docx; everything else must match exactly.
const unboldHeader = (d) => ({ ...d, blocks: d.blocks.map((b) => (b.t === "table" ? { ...b, rows: b.rows.map((r) => r.map((c) => c.map((x) => { const y = { ...x }; delete y.b; return y; }))) } : b)) });

test("docx: every XML part is well-formed", () => {
  for (const e of toDocx(sample)) if (typeof e.content === "string") assert.equal(wellFormed(e.content), null, e.path);
});

test("docx: round trip keeps every block and every run format", () => {
  const back = fromDocx(asMap(toDocx(sample)), sample.title);
  assert.deepEqual(unboldHeader(back), sample);
});

test("docx: the image is embedded as a real media part", () => {
  const parts = toDocx(sample);
  const img = parts.find((p) => p.path === "word/media/image1.png");
  assert.ok(img && img.content.length > 50);
  assert.match(parts.find((p) => p.path === "[Content_Types].xml").content, /Extension="png"/);
});

test("docx: it survives being zipped and unzipped", async () => {
  const bytes = makeZip(toDocx(sample), new Date(2026, 8, 27));
  const files = await readZip(bytes, async (b) => new Uint8Array(inflateRawSync(b)));
  const text = new Map([...files].map(([k, v]) => [k, k.endsWith(".xml") || k.endsWith(".rels") ? new TextDecoder().decode(v) : v]));
  assert.deepEqual(unboldHeader(fromDocx(text, sample.title)), sample);
});

test("odt: mimetype first and stored, every XML part well-formed", () => {
  const entries = toOdt(sample);
  assert.equal(entries[0].path, "mimetype");
  assert.equal(entries[0].content, "application/vnd.oasis.opendocument.text");
  for (const e of entries) if (typeof e.content === "string" && e.path !== "mimetype") assert.equal(wellFormed(e.content), null, e.path);
  const bytes = makeZip(entries, new Date(2026, 8, 27));
  assert.equal(listZip(bytes)[0].method, 0);
  // The ODF spec: "mimetype" at offset 30 of the file, readable without unzipping.
  assert.equal(new TextDecoder().decode(bytes.subarray(38, 38 + 39)), "application/vnd.oasis.opendocument.text");
});

test("odt: round trip keeps every block, nested list levels included", () => {
  const back = fromOdt(asMap(toOdt(sample)), sample.title);
  assert.deepEqual(back, sample);
});

test("markdown: round trip of the text constructs", () => {
  const md = toMarkdown(sample);
  assert.match(md, /^# Quarterly plan/m);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /\[a link\]\(https:\/\/example\.com\/x\?a=1&b=2\)/);
  assert.match(md, /^ {2}2\. Nested b|^ {2}\d\. Nested b/m);
  const back = fromMarkdown(md, sample.title);
  const kinds = back.blocks.map((b) => b.t);
  assert.deepEqual(kinds.slice(0, 9), ["h", "p", "p", "h", "list", "list", "quote", "code", "table"]);
  assert.deepEqual(back.blocks[4].items.map((i) => i.level), [0, 1, 1, 0]);
  assert.equal(back.blocks[7].text, "const x = 1;\n  indented()");
});

test("markdown inline: nesting, escapes and code are respected", () => {
  assert.deepEqual(parseInline("**bold *both*** and `x*y` \\*lit\\*"), [
    { text: "bold ", b: true }, { text: "both", b: true, i: true }, { text: " and " }, { text: "x*y", code: true }, { text: " *lit*" },
  ]);
  assert.deepEqual(parseInline("[go **now**](https://a.b)"), [{ text: "go ", href: "https://a.b" }, { text: "now", href: "https://a.b", b: true }]);
});

test("html export escapes text and refuses script links", () => {
  const html = toHtml({ title: "t", blocks: [{ t: "p", runs: [{ text: "<script>alert(1)</script>" }, { text: "x", href: "javascript:alert(1)" }] }] });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("javascript:"));
  assert.match(toHtml(sample, { standalone: true }), /^<!doctype html>/);
});

test("word count ignores punctuation-only tokens", () => {
  assert.deepEqual(wordCount({ title: "", blocks: [{ t: "p", runs: [{ text: "Hello, world - it's 2026 !" }] }] }), { words: 4, chars: 21 });
});

test("base64 round trip at every length mod 3", () => {
  for (let n = 0; n < 40; n++) {
    const b = new Uint8Array(n).map((_, i) => (i * 37 + 11) & 255);
    assert.deepEqual(fromBase64(toBase64(b)), b, `length ${n}`);
  }
  assert.equal(toBase64(new TextEncoder().encode("Man")), "TWFu");
});

import { imgSize } from "../.test-build/office/doc.js";

test("images keep their proportions, capped at 600 wide", () => {
  assert.deepEqual(imgSize({ w: 1200, h: 300 }), [600, 150]);
  assert.deepEqual(imgSize({ w: 200, h: 400 }), [200, 400]);
  assert.deepEqual(imgSize({}), [480, 317]);
  const d = { title: "t", blocks: [{ t: "img", src: PNG, alt: "a", w: 320, h: 180 }] };
  const back = fromDocx(new Map(toDocx(d).map((e) => [e.path, e.content])), "t");
  assert.deepEqual(back.blocks[0], { t: "img", src: PNG, alt: "a", w: 320, h: 180 }, "size survives .docx");
});

/* ── files written by Word and LibreOffice ── */

const wordFile = (body, extra = {}) => new Map(Object.entries({
  "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`,
  "word/_rels/document.xml.rels": '<Relationships><Relationship Id="r1" Target="media/a.png"/><Relationship Id="r2" Target="media/b.png"/><Relationship Id="r3" Target="media/c.emf"/></Relationships>',
  "word/media/a.png": new Uint8Array([1, 2, 3]), "word/media/b.png": new Uint8Array([4, 5, 6]), "word/media/c.emf": new Uint8Array([7]),
  ...extra,
}));
const pic = (r) => `<w:r><w:drawing><wp:docPr descr="${r}"/><a:blip r:embed="${r}"/></w:drawing></w:r>`;
const run = (t) => `<w:r><w:t>${t}</w:t></w:r>`;
const styled = (id, t, extra = "") => `<w:p><w:pPr><w:pStyle w:val="${id}"/>${extra}</w:pPr>${run(t)}</w:p>`;
const part = (entries, path) => entries.find((e) => e.path === path).content;
const text = (b) => b.runs.map((r) => r.text).join("");

test("docx: words beside a picture and every picture in a paragraph are kept", () => {
  const { blocks } = fromDocx(wordFile(`<w:p>${run("before ")}${pic("r1")}${run("after")}${pic("r2")}</w:p><w:p>${pic("r1")}</w:p>`));
  assert.deepEqual(blocks.map((b) => b.t), ["p", "img", "img", "img"]);
  assert.equal(text(blocks[0]), "before after");
  assert.deepEqual(blocks.slice(1).map((b) => b.alt), ["r1", "r2", "r1"]);
  assert.notEqual(blocks[1].src, blocks[2].src);
});

test("docx: a picture no browser can draw leaves a line saying so, and one in a table is kept", () => {
  assert.equal(text(fromDocx(wordFile(`<w:p>${pic("r3")}</w:p>`)).blocks[0]), "[image: r3]");
  assert.deepEqual(fromDocx(wordFile(`<w:tbl><w:tr><w:tc><w:p>${run("cell")}${pic("r1")}</w:p></w:tc></w:tr></w:tbl>`)).blocks.map((b) => b.t), ["table", "img"]);
});

test("docx: content controls are read wherever they wrap: paragraphs, rows, cells, runs", () => {
  const sdt = (x) => `<w:sdt><w:sdtPr/><w:sdtContent>${x}</w:sdtContent></w:sdt>`;
  const { blocks } = fromDocx(wordFile(sdt(`<w:p>${sdt(run("inside"))}</w:p>`) + `<w:tbl>${sdt(`<w:tr>${sdt(`<w:tc>${sdt(`<w:p>${run("cell")}</w:p>`)}</w:tc>`)}</w:tr>`)}</w:tbl>`));
  assert.equal(text(blocks[0]), "inside");
  assert.equal(blocks[1].rows[0][0][0].text, "cell");
});

test("docx: Word's list styles are lists, by name or by the list the style carries", () => {
  const { blocks } = fromDocx(wordFile(styled("ListBullet", "a") + styled("ListBullet2", "b") + styled("ListNumber", "c") + styled("Aufzhlung", "d") + styled("Kid", "e"), {
    "word/styles.xml": '<w:styles><w:style w:styleId="Aufzhlung"><w:name w:val="List Bullet"/></w:style><w:style w:styleId="Base"><w:name w:val="x"/><w:pPr><w:numPr><w:numId w:val="9"/></w:numPr></w:pPr></w:style><w:style w:styleId="Kid"><w:name w:val="y"/><w:basedOn w:val="Base"/></w:style></w:styles>',
    "word/numbering.xml": '<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="9"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  }));
  assert.deepEqual(blocks.map((b) => [b.t, b.ordered, b.items.map((i) => `${i.level}${text(i)}`).join()]), [["list", false, "0a,1b"], ["list", true, "0c"], ["list", false, "0d"], ["list", true, "0e"]]);
});

test("docx: numId 0 takes a paragraph out of its style's list; a translated heading is still one", () => {
  const { blocks } = fromDocx(wordFile(styled("ListBullet", "a", '<w:numPr><w:numId w:val="0"/></w:numPr>') + styled("berschrift2", "b"), { "word/styles.xml": '<w:styles><w:style w:styleId="berschrift2"><w:name w:val="heading 2"/></w:style></w:styles>' }));
  assert.equal(blocks[0].t, "p");
  assert.deepEqual([blocks[1].t, blocks[1].level], ["h", 2]);
});

test("docx: a page break inside a paragraph keeps its side of the words", () => {
  const br = '<w:r><w:br w:type="page"/></w:r>';
  assert.deepEqual(fromDocx(wordFile(`<w:p>${br}${run("next")}</w:p><w:p>${run("last")}${br}</w:p><w:p>${br}</w:p>`)).blocks.map((b) => b.t), ["pagebreak", "p", "p", "pagebreak", "pagebreak"]);
});

test("docx: each numbered list starts at 1 and stays a list of its own", () => {
  const li = (t) => ({ t: "list", ordered: true, items: [{ runs: [{ text: t }], level: 0 }] });
  const doc = { title: "t", blocks: [li("a"), { t: "p", runs: [{ text: "between" }] }, li("b"), li("c")] };
  const out = toDocx(doc);
  const ids = [...part(out, "word/document.xml").matchAll(/<w:numId w:val="(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 3);
  for (const id of ids) assert.match(part(out, "word/numbering.xml"), new RegExp(`<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>`));
  assert.deepEqual(fromDocx(asMap(out), "t"), doc);
});

test("odt: heading alignment survives", () => {
  const doc = { title: "t", blocks: ["center", "right", "justify"].map((align, i) => ({ t: "h", level: i + 1, runs: [{ text: "H" }], align })) };
  assert.deepEqual(fromOdt(asMap(toOdt(doc)), "t"), doc);
});

test("odt: LibreOffice's own style names resolve through their parents", () => {
  const p = (name, parent, props = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${props}/></style:style>`;
  const { blocks } = fromOdt(new Map([
    ["content.xml", `<office:document-content><office:automatic-styles>${p("P1", "Standard", 'fo:text-align="center"')}${p("P2", "Quotations")}${p("P3", "Standard", 'fo:break-before="page"')}<text:list-style style:name="L1"><text:list-level-style-number text:level="1"/></text:list-style></office:automatic-styles><office:body><office:text><text:section><text:p text:style-name="P1">mid<draw:frame svg:width="1in" svg:height="1in"><draw:image xlink:href="Pictures/a.gif"/></draw:frame></text:p></text:section><text:p text:style-name="P2">q</text:p><text:p text:style-name="P3">n</text:p><text:list text:style-name="L1"><text:list-item><text:p>one</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`],
    ["Pictures/a.gif", new Uint8Array([1])],
  ]));
  assert.deepEqual(blocks.map((b) => b.t), ["p", "img", "quote", "pagebreak", "p", "list"]);
  assert.equal(blocks[0].align, "center");
  assert.match(blocks[1].src, /^data:image\/gif;/);
  assert.equal(blocks[5].ordered, true);
});
