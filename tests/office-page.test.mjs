/* Writer's page setup: stored, printed, and carried by .docx and .odt. */
import test from "node:test";
import assert from "node:assert/strict";
import { toDocx, fromDocx, toOdt, fromOdt, toHtml } from "../.test-build/office/doc.js";
import { parsePage, pageSize, headerParts, pageCss, DEFAULT_PAGE } from "../.test-build/office/page.js";
import { parseDoc } from "../.test-build/office/files.js";
import { wellFormed } from "./office-doc.test.mjs";

const asMap = (entries) => new Map(entries.map((e) => [e.path, e.content]));
const blocks = [{ t: "p", runs: [{ text: "Body" }] }];
const page = { paper: "a4", landscape: true, margins: { top: 1.25, right: 0.75, bottom: 0.5, left: 1 }, header: "Plan <A> & B", footer: "Page {page} of {pages}" };
const part = (entries, path) => entries.find((e) => e.path === path)?.content;

test("a stored setup is checked, and documents without one load without one", () => {
  assert.equal("page" in parseDoc({ title: "t", blocks }), false);
  assert.deepEqual(parseDoc({ title: "t", blocks, page }).page, page);
  assert.deepEqual(parsePage({ paper: "constructor", landscape: 1, margins: { top: "2", right: -1, bottom: 99, left: NaN }, header: "a\n  b", footer: 5 }),
    { paper: "letter", landscape: false, margins: { top: 1, right: 0, bottom: 3, left: 1 }, header: "a b", footer: "" });
  for (const bad of [null, "a4", [], undefined]) assert.equal(parsePage(bad), undefined);
});

test("the page turns, and fields are cut out of the text around them", () => {
  assert.deepEqual(pageSize(page), [11.693, 8.268]);
  assert.deepEqual(headerParts(page.footer), [{ text: "Page " }, { field: "page" }, { text: " of " }, { field: "pages" }]);
  assert.deepEqual(headerParts("{pager} {}"), [{ text: "{pager} {}" }]);
});

test("docx: paper, margins, header and footer go out as Word stores them", () => {
  const out = toDocx({ title: "t", blocks, page });
  for (const e of out) assert.equal(wellFormed(e.content), null, e.path);
  assert.match(part(out, "word/document.xml"), /<w:sectPr><w:headerReference w:type="default" r:id="rIdheader"\/><w:footerReference w:type="default" r:id="rIdfooter"\/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/><w:pgMar w:top="1800" w:right="1080" w:bottom="720" w:left="1440"/);
  assert.match(part(out, "word/footer1.xml"), /<w:fldSimple w:instr=" PAGE ">.*<w:fldSimple w:instr=" NUMPAGES ">/);
  assert.match(part(out, "word/_rels/document.xml.rels"), /Id="rIdheader"[^>]*Target="header1.xml"/);
  assert.match(part(out, "[Content_Types].xml"), /PartName="\/word\/footer1.xml"[^>]*footer\+xml/);
  assert.equal(part(toDocx({ title: "t", blocks }), "word/header1.xml"), undefined);
});

test("docx and odt: the setup round-trips, header or not", () => {
  for (const p of [page, { ...page, header: "", landscape: false }, { ...DEFAULT_PAGE, paper: "legal" }, { ...DEFAULT_PAGE, margins: { top: 0, right: 0, bottom: 0.3, left: 0 }, footer: "x" }]) {
    const doc = { title: "t", blocks, page: p };
    assert.deepEqual(fromDocx(asMap(toDocx(doc)), "t"), doc);
    assert.deepEqual(fromOdt(asMap(toOdt(doc)), "t"), doc);
  }
});

test("odt: the text starts where the margin says, with the header inside it", () => {
  const styles = part(toOdt({ title: "t", blocks, page }), "styles.xml");
  assert.equal(wellFormed(styles), null);
  assert.match(styles, /fo:page-width="11.693in" fo:page-height="8.268in" style:print-orientation="landscape" fo:margin-top="0.75in"/);
  assert.match(styles, /<style:header-style><style:header-footer-properties fo:min-height="0.5in"/);
  assert.match(styles, /<style:master-page style:name="Standard" style:page-layout-name="Page1"><style:header>.*<text:page-number.*<text:page-count/);
});

test("docx: Word's long-form fields, an inherited header, and a paper size Writer lacks", () => {
  const fld = (instr) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ${instr} \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>12</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const got = fromDocx(new Map([
    ["word/document.xml", `<w:document><w:body><w:p><w:pPr><w:sectPr><w:headerReference w:type="first" r:id="h0"/><w:headerReference w:type="default" r:id="h1"/></w:sectPr></w:pPr></w:p><w:sectPr><w:pgSz w:w="8391" w:h="11906"/><w:pgMar w:top="-1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`],
    ["word/_rels/document.xml.rels", '<Relationships><Relationship Id="h0" Target="header1.xml"/><Relationship Id="h1" Target="header2.xml"/></Relationships>'],
    ["word/header1.xml", "<w:hdr><w:p><w:r><w:t>First only</w:t></w:r></w:p></w:hdr>"],
    ["word/header2.xml", `<w:hdr><w:p><w:r><w:t>Report by</w:t><w:tab/></w:r>${fld("AUTHOR")}<w:r><w:t>, </w:t></w:r>${fld("PAGE")}/${fld("NUMPAGES")}</w:p></w:hdr>`],
  ])).page;
  assert.equal(got.header, "Report by 12, {page}{pages}");
  assert.equal(got.paper, "letter");
  assert.equal(got.margins.top, 1);
});

test("print: the page rule states size, margins and counters, and header text cannot leave it", () => {
  const css = pageCss(page);
  assert.match(css, /size:11\.693in 8\.268in;margin:1\.25in 0\.75in 0\.5in 1in/);
  assert.match(css, /@bottom-center\{[^}]*content:"Page " counter\(page\) " of " counter\(pages\)\}/);
  const evil = toHtml({ title: "t", blocks, page: { ...page, header: '"}</style><script>alert(1)</script>\\' } }, { standalone: true });
  assert.ok(!evil.includes("<script>"));
  assert.equal(evil.match(/<\/style>/g).length, 1);
  assert.ok(!toHtml({ title: "t", blocks }, { standalone: true }).includes("@page"), "a document never set up prints on the printer's own paper");
});
