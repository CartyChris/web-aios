/** The HTML walkers give the answers the old lazy regexes gave, and stay linear on a page built
 *  to make those regexes rescan (they took seconds to minutes on a few hundred KB). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canLoadRoutes, loadRoute, upstream } from "./route-harness.mjs";
import { dropTags, htmlToProse, pageTitle } from "../.test-build/html-scan.js";
import { extractLinks, htmlToText, metaContent, pageFacts } from "../.test-build/webread.js";
import { rewriteCss, rewriteHtml, rewriteSrcset } from "../.test-build/webproxy.js";

const PIECES = ["<p>", "</p>", "text ", "<a href=\"/x\">", "<a href='/y?q=a>b'>", "<a name=n>", "</a>", "<script>", "</script>", "<style>", "</STYLE>", "<!--", "-->", "<h1>", "</h1>", "<h2 class=x>", "</h2>",
  "<title>", "</title>", "<head>", "</head>", "<svg>", "</svg>", "<br/>", "<>", "< ", "> ", "&amp;", "\n", "<meta name=\"description\" content=\"d\">", "<div data-x=\"1\">", "<a ", "<noscript>", "</noscript>"];
let seed = 7;
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const sample = () => Array.from({ length: 3 + random(30) }, () => PIECES[random(PIECES.length)]).join("");

test("the same text and tags as the regexes they replace", () => {
  for (let i = 0; i < 3000; i++) {
    const s = sample();
    assert.equal(dropTags(s, " "), s.replace(/<[^>]+>/g, " "), s);
    assert.equal(pageTitle(s), /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? "", s);
    const prose = s.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ").replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>/gi, "\n").replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    assert.equal(htmlToProse(s), prose, s);
    const text = s.replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article|br|header|footer|nav|ul|ol|table|blockquote|pre)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&").replace(/[ \t\f\v]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    assert.equal(htmlToText(s), text, s);
    const links = [...s.matchAll(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => ({ href: new URL(m[1] ?? m[2], "https://a.test/").href, text: m[3].replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim() }))
      .filter((l, at, all) => l.text && all.findIndex((o) => o.text && o.href === l.href) === at);
    assert.deepEqual(extractLinks(s, "https://a.test/").map((l) => ({ href: l.href, text: l.text })), links, s);
  }
  assert.equal(metaContent('<meta content="hi" property="og:title">', "og:title"), "hi");
  assert.deepEqual(pageFacts("<h1>One</h1><h2>Two</h2>", "https://a.test/").headings, ["One", "Two"]);
});

const P = "http://os.test/api/web/abcdefgh";
const linear = (name, run) => {
  const from = performance.now();
  run();
  const ms = performance.now() - from;
  assert.ok(ms < 2500, `${name} took ${Math.round(ms)} ms`);
};
const fill = (unit, kb = 300) => unit.repeat(Math.ceil((kb * 1024) / unit.length));

test("Web mode rewriting is linear on unclosed and repeated constructs", () => {
  for (const unit of ["<a ", "<!--", "<script>", "<title ", "<html ", "<base ", '<a x="', "<a '", "<a <!--", "</script  ", "<script></script "]) {
    linear(`rewriteHtml ${unit}`, () => rewriteHtml(fill(unit), "https://a.test/", P, ""));
  }
  linear("a long attribute name", () => rewriteHtml(`<a ${fill("a")}>`, "https://a.test/", P, ""));
  linear("meta refresh", () => rewriteHtml(`<meta http-equiv=refresh content="0;url=a${fill(" ")}b">`, "https://a.test/", P, ""));
  linear("url(", () => rewriteCss(fill("url("), "https://a.test/", P));
  linear("url( spaces", () => rewriteCss(`url(${fill(" ")}`, "https://a.test/", P));
  linear("url(a spaces", () => rewriteCss(`url(a${fill(" ")}`, "https://a.test/", P));
  linear("srcset", () => rewriteSrcset(`${fill("a")}\nb`, "https://a.test/", P));
});

test("reading a page for an agent is linear on the same pages", () => {
  for (const unit of ["<", "<a ", "<meta ", "<script>", "<head>", "<!--", "<title>", "<h1>", "<h2 ", '<a href="x">', '<a href="', "<title "]) {
    linear(`pageFacts ${unit}`, () => pageFacts(fill(unit), "https://a.test/"));
    linear(`htmlToProse ${unit}`, () => { htmlToProse(fill(unit)); pageTitle(fill(unit)); });
  }
});

test("Web mode still rewrites what a browser would read, around the new limits", () => {
  const rw = (html) => rewriteHtml(html, "https://a.test/", P, "");
  assert.ok(rw('<a data-n=1<2 href="/x">').includes(`href="${P}/https/a.test/x"`), "a bare < that opens nothing");
  assert.ok(rw('<a title="<b>" href="/x">').includes(`href="${P}/https/a.test/x"`), "a tag in a quoted value");
  assert.ok(rw('<!--><a href="/x">').includes(`href="${P}/https/a.test/x"`), "the empty comment closes itself");
  assert.equal(rw('<!-- <a href="/x">'), '<!-- <a href="/x">', "an unclosed comment runs to the end");
  for (const [open, close] of [["<SCRIPT>", "</SCRIPT >"], ["<script>", "</SCRIPT>"], ["<script>", "</script\n>"], ["<script>", '</script data-x="1">'], ["<Title>", "</title>"]]) {
    const out = rw(`${open}var a="<a href=/x>"${close}<a href="/y">`);
    assert.ok(out.includes('var a="<a href=/x>"'), `${open}${close} body untouched`);
    assert.ok(out.includes(`href="${P}/https/a.test/y"`), `${open}${close} the page goes on after it`);
  }
  assert.equal(rw('<script>var a="<a href=/x>"'), '<script>var a="<a href=/x>"', "nothing is added to an unclosed script");
  assert.equal(rewriteCss('a{b:url( "a(1).png" )}', "https://a.test/", P), `a{b:url("${P}/https/a.test/a(1).png")}`);
  assert.equal(rewriteCss("a{b:url(x.png) url( 'y.png' ) url()}", "https://a.test/", P), `a{b:url(${P}/https/a.test/x.png) url('${P}/https/a.test/y.png') url()}`);
});

test("/api/proxy answers a page of unclosed scripts and tags quickly", { skip: !canLoadRoutes }, async () => {
  const up = await upstream((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end(fill(q.url === "/a" ? "<script>" : "<title ")); });
  try {
    const { GET } = await loadRoute("proxy");
    const { NextRequest } = await import("next/server.js");
    for (const path of ["/a", "/b"]) {
      const from = performance.now();
      assert.equal((await GET(new NextRequest(`http://os.test/api/proxy?url=${encodeURIComponent(up.base("slow.test") + path)}`))).status, 200);
      const ms = performance.now() - from;
      assert.ok(ms < 2500, `${path} took ${Math.round(ms)} ms`);
    }
  } finally { up.close(); }
});
