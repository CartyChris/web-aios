/* What a model writes, drawn. The renderer before this one knew no tables, no nested lists and no
   colours, so most answers of any length arrived as a wall of pipes and dashes. */
import test from "node:test";
import assert from "node:assert/strict";
import { mdBlocks, mdToHtml, toggleTask } from "../.test-build/markdown.js";
import { highlightHtml, languageForPath, languageOf, tokenize } from "../.test-build/highlight.js";

const has = (md, ...parts) => { const html = mdToHtml(md); for (const p of parts) assert.ok(html.includes(p), `${JSON.stringify(md)}\n gave ${html}\n without ${p}`); return html; };
const not = (md, ...parts) => { const html = mdToHtml(md); for (const p of parts) assert.ok(!html.includes(p), `${JSON.stringify(md)}\n gave ${html}\n with ${p}`); };

test("headings, paragraphs, line breaks and rules", () => {
  assert.equal(mdToHtml("# One\n\ntext\nmore\n\n---\n\n###### Six ##"), "<h1>One</h1>\n<p>text<br>more</p>\n<hr>\n<h6>Six</h6>");
  has("A line\n# Heading right after", "<p>A line</p>", "<h1>Heading right after</h1>");
  not("#hashtag", "<h1>");
});

test("bold, italic, both, struck and code; and what only looks like them", () => {
  has("**b** *i* ***both*** ~~gone~~ `x < y` __b2__ _i2_", "<strong>b</strong>", "<em>i</em>", "<strong><em>both</em></strong>", "<del>gone</del>", "<code>x &lt; y</code>", "<strong>b2</strong>", "<em>i2</em>");
  has("**a *b* c**", "<strong>a <em>b</em> c</strong>");
  not("2 * 3 * 4 and snake_case_name and __init__.py", "<em>", "<strong>");
  has("`**not bold**`", "<code>**not bold**</code>");
  has("\\*literal\\*", "*literal*"); not("\\*literal\\*", "<em>");
  has("``a ` b``", "<code>a ` b</code>");
});

test("a table, its alignment, a pipe inside a cell, and one still arriving", () => {
  const html = has("| Name | N |\n|:--|--:|\n| a \\| b | `x|y` |\n| **c** |", "<table><thead><tr><th>Name</th>", '<th style="text-align:right">N</th>', "<td>a | b</td>", "<code>x|y</code>", "<strong>c</strong>");
  assert.equal(html.match(/<td/g).length, 4, "a short row is filled");
  has("| A | B |\n|---|---|", "<th>A</th>", "<th>B</th>");
  not("a | b", "<table>");
  has("before\n| A | B |\n|---|---|\n| 1 | 2 |\nafter", "<p>before</p>", "<td>1</td>", "<p>after</p>");
});

test("lists: nested, numbered from where they start, with paragraphs and code inside", () => {
  assert.equal(mdToHtml("- a\n  - b\n    - c\n- d"), "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>");
  assert.equal(mdToHtml("3. x\n4. y"), '<ol start="3"><li>x</li><li>y</li></ol>');
  has("1. Install:\n   ```sh\n   npm i\n   ```\n2. Run", "<ol><li>Install:<pre", "npm i", "</pre></li><li>Run</li></ol>");
  assert.equal(mdToHtml("- a\n\n- b"), "<ul><li><p>a</p></li><li><p>b</p></li></ul>");
  has("text\n- a\n- b", "<p>text</p>", "<ul><li>a</li>");
  not("It was in\n1984. A good year.", "<ol");
  assert.equal(mdToHtml("* a\n* b\n\nafter").endsWith("<p>after</p>"), true);
  assert.equal(mdToHtml("1. a\n\n2. b").match(/<ol/g).length, 1, "one list, not two");
});

test("task boxes are counted, and ticking one changes only its line", () => {
  const md = "# T\n- [ ] one\n- [x] two\n  - [ ] inner\n```\n- [ ] not a box\n```\n> - [ ] quoted";
  has(md, 'data-task="0" disabled', 'data-task="1" checked disabled', 'data-task="2" disabled', 'data-task="3" disabled');
  not(md, 'data-task="4"');
  const at = (n) => toggleTask(md, n).split("\n").findIndex((l, i) => l !== md.split("\n")[i]);
  assert.deepEqual([at(0), at(1), at(2), at(3)], [1, 2, 3, 7]);
  assert.ok(toggleTask(md, 1).includes("- [ ] two"));
  assert.equal(toggleTask(md, 9), md);
});

test("quotes and callouts", () => {
  has("> a\n> **b**\n\nc", "<blockquote><p>a<br><strong>b</strong></p></blockquote>", "<p>c</p>");
  has("> [!WARNING]\n> Hot", 'data-kind="warning"', "Warning</div>", "<p>Hot</p>");
});

test("links keep only safe addresses; a picture is a link, never loaded", () => {
  has("[site](https://a.b/c_(d) \"t\") and https://x.y/z_1, ok (see https://q.r/s).", 'href="https://a.b/c_(d)"', 'href="https://x.y/z_1"', 'href="https://q.r/s"', "</a>, ok", "</a>).");
  has("![chart](https://a.b/c.png)", 'href="https://a.b/c.png"', "chart (picture)"); not("![chart](https://a.b/c.png)", "<img");
  not("[x](javascript:alert(1)) [y](data:text/html,1) <javascript:alert(1)>", "href");
  has("[**bold**](https://a.b)", "<strong>bold</strong></a>");
  has("<mailto:a@b.c>", 'href="mailto:a@b.c"', ">a@b.c</a>");
});

test("nothing in the source becomes markup", () => {
  for (const evil of ["<img src=x onerror=alert(1)>", "[a\"onmouseover=alert(1) x](https://a.b/\"onclick=alert(1))", "```\"><script>alert(1)</script>\n<b>\n```", "| <b> | \"x |\n|---|---|\n| <i onclick=1> | y |", "- <script>1</script>", "# <svg onload=1>", "\uE0000\uE001<b>", "$$\\text{<script>}$$"]) {
    const html = mdToHtml(evil), tags = [...html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)];
    for (const [, tag, attrs] of tags) {
      assert.ok(!/^(script|img|svg|b|i|iframe)$/i.test(tag), `${evil} -> ${html}`);
      assert.ok(!/\son\w+=/i.test(attrs.replace(/"[^"]*"/g, '""')), `${evil} -> ${html}`);
    }
  }
});

test("code: the language's colours, the text untouched, a fence that has not ended", () => {
  const html = has("```ts\nconst a = \"<b>\"; // note\n```", 'data-lang="ts"', '<span class="tk-k">const</span>', "&lt;b&gt;", '<span class="tk-c">// note</span>');
  assert.equal(html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'), 'const a = "<b>"; // note');
  has("Here:\n```python\nprint(1)", 'data-lang="python"', ">print</span>");
  has("````md\n```js\n1\n```\n````", "```js");
  has("~~~\na\n~~~\nb", "<p>b</p>");
});

test("formulas between $$ and \\( \\), and money left alone", () => {
  has("$$\n\\frac{a}{b}\n$$", "os-math", "<mfrac>");
  has("So \\(x^2\\) grows", "<math", "<msup>");
  not("It costs $5 and $10", "<math");
  has("$$ unfinished", "<p>$$ unfinished</p>");
});

test("blocks before the last stay the same while an answer grows", () => {
  const full = "# A\n\nfirst\n\n- one\n- two\n\n```js\nlet a\n```\n\nlast words here";
  let before = [];
  for (let n = 1; n <= full.length; n++) {
    const now = mdBlocks(full.slice(0, n));
    assert.deepEqual(now.slice(0, Math.max(0, before.length - 1)), before.slice(0, -1), `after ${JSON.stringify(full.slice(0, n).slice(-12))}`);
    before = now;
  }
});

/** A small generator with a seed, so a failure can be repeated. */
const random = (seed) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const PIECES = ["**", "*", "_", "`", "```", "\n", "\n\n", "- ", "1. ", "> ", "|", "|---|", "[", "](", ")", "https://a.b", "<", ">", "&", '"', "'", "/*", "*/", "//", "#", "$$", "\\(", "\\)", "\\", "a", "word ", "  ", "\t", "{", "}", "=", "<script>", "</script>", "<style>", ":", ";", "0x1f", "1e5", "é", "- [ ] ", "---", "~~", "/", "@x", "--flag"];

test("random text: the highlighter gives back exactly what it was given, in every language", () => {
  const next = random(7), langs = ["js", "py", "sh", "sql", "css", "json", "yaml", "diff", "md", "c", "java", "go", "rust", "html"];
  for (let i = 0; i < 1400; i++) {
    const src = Array.from({ length: 30 }, () => PIECES[Math.floor(next() * PIECES.length)]).join("");
    const lang = langs[i % langs.length];
    assert.equal(tokenize(src, lang).map((t) => t.text).join(""), src, `${lang}: ${JSON.stringify(src)}`);
  }
});

test("random text: the renderer never throws and never lets a tag through", () => {
  const next = random(11), ok = /^(p|br|h[1-6]|hr|ul|ol|li|strong|em|del|code|pre|span|a|blockquote|div|table|thead|tbody|tr|th|td|input|math|m[a-z]+|semantics|annotation)$/;
  for (let i = 0; i < 2000; i++) {
    const src = Array.from({ length: 40 }, () => PIECES[Math.floor(next() * PIECES.length)]).join("");
    for (const [, tag] of mdToHtml(src).matchAll(/<\/?([a-z0-9]+)/gi)) assert.ok(ok.test(tag), `${tag} from ${JSON.stringify(src)}`);
  }
});

test("long and hostile text takes no longer than its length", () => {
  const n = 60_000;
  for (const [what, src] of Object.entries({
    stars: "*".repeat(n), "bold starts": "**a ".repeat(n / 4), brackets: "[".repeat(n), "link starts": "[a](".repeat(n / 4), ticks: "` ``".repeat(n / 4), quotes: ">".repeat(n), dashes: "- ".repeat(n / 2), pipes: "|".repeat(n), underscores: "_a ".repeat(n / 3), spaces: " ".repeat(n), lines: "a\n".repeat(n / 2), "table rows": `|a|b|\n|-|-|\n${"|1|2|\n".repeat(n / 6)}`, parens: "\\(".repeat(n / 2), addresses: "https://a.b/) ".repeat(n / 14),
  })) {
    const t = performance.now(); mdToHtml(src);
    assert.ok(performance.now() - t < 1500, `${what}: ${Math.round(performance.now() - t)} ms`);
  }
  for (const lang of ["js", "css", "yaml", "md", "html", "py", "rust"]) for (const src of ["(/[".repeat(n / 3), "a ".repeat(n / 2), " ".repeat(n), "[".repeat(n), "<a ".repeat(n / 3), "<script></script>".repeat(n / 17), "'".repeat(n), "a:b ".repeat(n / 4), "#".repeat(n), "\n".repeat(n)]) {
    const t = performance.now(); highlightHtml(src, lang);
    assert.ok(performance.now() - t < 1500, `${lang} ${JSON.stringify(src.slice(0, 6))}: ${Math.round(performance.now() - t)} ms`);
  }
});

test("languages by fence and by file name", () => {
  assert.deepEqual([languageOf("TypeScript"), languageOf("c++"), languageOf("zsh"), languageOf("klingon"), languageOf("constructor")], ["js", "c", "sh", null, null]);
  assert.deepEqual(["/a/b.tsx", "/x/Dockerfile", "/n.md", "/readme", "/s.html"].map(languageForPath), ["js", "sh", "md", null, "html"]);
  const html = highlightHtml('<p class="a">x</p><script>const a = 1</script><style>.a{color:red}</style>', "html");
  for (const part of ['tk-k">&lt;p</span>', 'tk-t">class</span>', 'tk-k">const</span>', 'tk-f">.a</span>']) assert.ok(html.includes(part), `${part} in ${html}`);
});
