/**
 * What an agent sees when it reads the web (lib/webread.ts): page facts, the three search engines,
 * the on-topic check and the fall-through between engines, YouTube, and the official APIs behind
 * Stack Overflow and npm. Every fixture in tests/fixtures/web is a trimmed copy of a real response
 * (captured 2026-12-21), so a change in what a site sends shows up as a change here, not in a chat.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as W from "../.test-build/webread.js";

const fx = (name) => readFileSync(new URL(`./fixtures/web/${name}`, import.meta.url), "utf8");
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

/* ── page text ───────────────────────────────────────────────────────────── */

test("entities decode once, numeric and named, and an unknown one is left alone", () => {
  assert.equal(W.decodeEntities("a &amp; b &lt;c&gt; &#39;d&#39; &#x41; &nbsp;e &bogus;"), "a & b <c> 'd' A  e &bogus;");
  assert.equal(W.decodeEntities("&amp;lt;"), "&lt;", "decoding must not run twice");
  assert.equal(W.decodeEntities("&#0; &#1114112;"), " ", "code points outside Unicode are dropped");
});

const PAGE = `<!doctype html><html><head><title> Hello &amp; welcome </title>
<meta property="og:description" content="A short summary"><meta content="Example Site" property="og:site_name">
<script>var secret = "do not show";</script><style>p{color:red}</style></head>
<body><nav>menu</nav><h1>Main heading</h1><p>First paragraph.</p><h2>Second <b>heading</b></h2>
<p>Text with a <a href="/docs/intro?x=1#top">docs link</a> and <a href="https://other.test/a">other</a>,
<a href="mailto:a@b.co">mail</a>, <a href="javascript:void(0)">js</a>, <a href="/docs/intro?x=1#again">dup</a>.</p></body></html>`;

test("a page gives its title, summary, headings, text and links, without scripts or styles", () => {
  const f = W.pageFacts(PAGE, "https://example.test/start");
  assert.equal(f.title, "Hello & welcome");
  assert.equal(f.description, "A short summary");
  assert.equal(f.siteName, "Example Site");
  assert.deepEqual(f.headings, ["Main heading", "Second heading"]);
  assert.ok(f.text.includes("First paragraph.") && !f.text.includes("do not show") && !f.text.includes("color:red"));
  assert.deepEqual(f.links, [
    { text: "docs link", href: "https://example.test/docs/intro?x=1" },
    { text: "other", href: "https://other.test/a" },
  ], "mailto, javascript and a repeated address are dropped, relative links made absolute");
  const out = W.formatPage("https://example.test/start", f, 20, true);
  assert.ok(out.startsWith("URL: https://example.test/start\nTitle: Hello & welcome\nSite: Example Site\nSummary: A short summary"));
  assert.ok(out.includes("more characters; ask for a larger maxChars]") && out.includes("- docs link -> https://example.test/docs/intro?x=1"));
  assert.ok(!W.formatPage("https://example.test/", f, 5000, false).includes("Links (text -> url):"));
});

test("a script-built shell is thin and a real page is not", () => {
  assert.equal(W.isThinPage(W.pageFacts("<html><body><div id=root></div><script>x</script></body></html>", "https://a.test/")), true);
  assert.equal(W.isThinPage(W.pageFacts(PAGE + "x".repeat(400), "https://example.test/")), false);
});

/* ── search engines ─────────────────────────────────────────────────────── */

test("Bing result blocks parse, and its tracking links are unwrapped to the real address", () => {
  const hits = W.parseBing(fx("bing-shop.html"));
  assert.equal(hits.length, 10);
  assert.deepEqual([hits[0].title, hits[0].url], ["Best Buy | Official Online Store | Shop Now & Save", "https://www.bestbuy.com/"]);
  assert.equal(hits[2].url, "https://www.merriam-webster.com/dictionary/best");
  assert.ok(hits.every((h) => /^https?:\/\//.test(h.url) && !h.url.includes("bing.com/ck/")), "every address is the destination");
  assert.ok(hits[0].snippet.startsWith("Shop Best Buy for electronics"));
  const wrapped = "https://www.bing.com/ck/a?!&&p=x&u=a1" + Buffer.from("https://example.test/a?b=1").toString("base64url") + "&ntb=1";
  assert.equal(W.unwrapBing(wrapped), "https://example.test/a?b=1");
  assert.equal(W.unwrapBing("https://www.bing.com/ck/a?u=notbase64"), "https://www.bing.com/ck/a?u=notbase64");
});

test("DuckDuckGo lite result blocks parse, its redirect links are unwrapped, and a challenge page has no results", () => {
  const hits = W.parseDdgLite(fx("ddg-lite.html"));
  assert.equal(hits.length, 10);
  assert.deepEqual([hits[0].title, hits[0].url], ["Best Local LLMs 2026: Qwen3.8-27B, Gemma 4, Phi-4-mini", "https://www.promptquorum.com/local-llms/best-local-llms-2026"]);
  assert.ok(hits[0].snippet.startsWith("Best local LLMs 2026 ranked"));
  assert.equal(W.unwrapDdg("//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.test%2Fx%3Fy%3D1&rut=zz"), "https://a.test/x?y=1");
  assert.equal(W.parseDdgLite(fx("ddg-challenge.html")).length, 0, "the bot-check page must not parse as results");
  assert.ok(fx("ddg-challenge.html").includes("bots use DuckDuckGo too"));
  const ad = `<a rel="nofollow" href="//duckduckgo.com/y.js?ad_domain=shop.test&u3=1" class='result-link'>Buy now</a><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freal.test%2F" class='result-link'>Real</a>`;
  assert.deepEqual(W.parseDdgLite(ad).map((h) => h.url), ["https://real.test/"], "an ad is not a result");
});

test("Wikipedia's search API parses into titled, linkable hits", () => {
  const hits = W.parseWikipediaSearch(fx("wikipedia-search.json"));
  assert.equal(hits.length, 5);
  assert.deepEqual([hits[0].title, hits[0].url], ["Transformer (deep learning)", "https://en.wikipedia.org/wiki/Transformer_(deep_learning)"]);
  assert.ok(!/[<>]/.test(hits[0].snippet), "the searchmatch spans are gone");
  assert.deepEqual(W.parseWikipediaSearch("not json"), []);
});

test("the engines are tried DuckDuckGo, Bing, Wikipedia, and each builds an encoded address", () => {
  assert.deepEqual(W.SEARCH_ENGINES.map((e) => e.id), ["duckduckgo", "bing", "wikipedia"]);
  const q = "c++ & rust?";
  for (const e of W.SEARCH_ENGINES) assert.ok(e.url(q).includes(encodeURIComponent(q)), e.id);
});

/* ── is the list about the question? ───────────────────────────────────── */

test("the words that carry a query: no stop words, no best/top/free, no repeats", () => {
  assert.deepEqual(W.queryTerms("best small local llm 2026"), ["small", "local", "llm", "2026"]);
  assert.deepEqual(W.queryTerms("How do I fix error 0x80070005 in Windows Update?"), ["fix", "error", "0x80070005", "windows", "update"]);
  assert.deepEqual(W.queryTerms("the best of the top"), []);
  assert.deepEqual(W.queryTerms("Rust rust RUST"), ["rust"]);
});

test("a language written without spaces cannot be judged word by word, so it is left unjudged", () => {
  assert.deepEqual(W.queryTerms("\u6a5f\u68b0\u5b66\u7fd2 \u5165\u9580"), []);
  assert.deepEqual(W.queryTerms("rust \u6559\u7a0b"), ["rust"]);
  const unrelated = [{ title: "unrelated", url: "https://b.test/", snippet: "" }];
  assert.equal(W.judgeHits("\u6a5f\u68b0\u5b66\u7fd2 \u5165\u9580", unrelated).ok, true, "nothing to judge, so the first engine's answer stands and no false warning is printed");
});

test("the shop-page answer scores 0.075 and the on-topic one 0.8: that gap is the whole check", () => {
  const q = "best small local llm 2026";
  const shop = W.judgeHits(q, W.parseBing(fx("bing-shop.html")));
  const good = W.judgeHits(q, W.parseDdgLite(fx("ddg-lite.html")));
  assert.equal(round(shop.score), 0.075);
  assert.deepEqual(shop.missing, ["small", "local", "llm"]);
  assert.equal(shop.ok, false);
  assert.equal(round(good.score), 0.8);
  assert.deepEqual(good.missing, []);
  assert.equal(good.ok, true);
  assert.equal(W.MIN_RELEVANCE, 0.3);
  assert.equal(round(W.judgeHits("sourdough starter recipe", W.parseBing(fx("bing-sourdough.html"))).score), 0.933);
});

test("a plural matches its singular, a query with nothing to judge passes, an empty list does not", () => {
  const hit = (t) => [{ title: t, url: "https://a.test/", snippet: "" }];
  assert.equal(W.judgeHits("llm", hit("The best LLMs of the year")).ok, true);
  assert.equal(W.judgeHits("the best of", hit("anything")).ok, true);
  assert.equal(W.judgeHits("rust", []).ok, false);
  assert.equal(W.judgeHits("rust", hit("Rust (programming language)")).score, 1);
  assert.equal(W.judgeHits("rust", hit("Trust and distrust")).score, 0, "whole words only: trust is not rust");
});

/* ── falling through between engines ───────────────────────────────────── */

const bodies = { duckduckgo: fx("ddg-lite.html"), bing: fx("bing-shop.html"), wikipedia: JSON.stringify({ query: { search: [] } }) };
const Q = "best small local llm 2026";
const fetcher = (over = {}) => {
  const calls = [];
  const fn = async (e) => {
    calls.push(e.id);
    const o = over[e.id];
    if (o instanceof Error) throw o;
    return o ?? { status: 200, body: bodies[e.id] };
  };
  fn.calls = calls;
  return fn;
};

test("the first engine's answer is used, and the others are never asked", async () => {
  const f = fetcher();
  const { run } = await W.runSearch(Q, W.SEARCH_ENGINES, f);
  assert.equal(run.engine, "duckduckgo");
  assert.equal(run.weak, false);
  assert.deepEqual(run.notes, []);
  assert.deepEqual(f.calls, ["duckduckgo"]);
  const text = W.formatSearchRun(Q, run);
  assert.ok(text.startsWith(`Results for "${Q}" (duckduckgo). Read one with web_read.\n1. Best Local LLMs 2026`));
  assert.ok(!text.includes("Note:"));
});

test("the shop-page case: Bing's off-topic results are skipped and DuckDuckGo's are used, and the answer says so", async () => {
  const bingFirst = [W.SEARCH_ENGINES[1], W.SEARCH_ENGINES[0], W.SEARCH_ENGINES[2]];
  const f = fetcher();
  const { run } = await W.runSearch(Q, bingFirst, f);
  assert.deepEqual(f.calls, ["bing", "duckduckgo"]);
  assert.equal(run.engine, "duckduckgo");
  assert.equal(run.weak, false);
  assert.deepEqual(run.notes, ['bing: results did not mention "small", "local", "llm"']);
  const text = W.formatSearchRun(Q, run);
  assert.ok(text.includes('(duckduckgo)') && text.includes('Note: bing: results did not mention "small", "local", "llm".'));
});

test("a challenge page (202) or a refusal counts as no answer, and the next engine is asked", async () => {
  const f = fetcher({ duckduckgo: { status: 202, body: fx("ddg-challenge.html") } });
  const { run } = await W.runSearch("sourdough starter recipe", W.SEARCH_ENGINES, async (e) => (e.id === "bing" ? { status: 200, body: fx("bing-sourdough.html") } : f(e)));
  assert.equal(run.engine, "bing");
  assert.deepEqual(run.notes, ["duckduckgo: no results (status 202)"]);
  const g = fetcher({ duckduckgo: new Error("The operation was aborted due to timeout") });
  const second = await W.runSearch(Q, W.SEARCH_ENGINES, g);
  assert.ok(second.tried[0].startsWith("duckduckgo: The operation was aborted"));
  assert.deepEqual([second.run.engine, second.run.weak], ["bing", true], "Bing's shop pages are all there is, so they are marked weak");
});

test("when no engine matches, the closest list is returned and marked weak, with a plain warning", async () => {
  const f = fetcher({ duckduckgo: { status: 202, body: fx("ddg-challenge.html") } });
  const { run, tried } = await W.runSearch(Q, W.SEARCH_ENGINES, f);
  assert.equal(run.engine, "bing");
  assert.equal(run.weak, true);
  assert.deepEqual(run.missing, ["small", "local", "llm"]);
  assert.equal(tried.length, 3);
  const text = W.formatSearchRun(Q, run, ", through your computer");
  assert.ok(text.startsWith(`Results for "${Q}" (bing, through your computer).`));
  assert.ok(text.includes('none of the engines gave results that match "small" or "local" or "llm"'));
});

test("when every engine refuses there is no run, and the reasons are kept", async () => {
  const { run, tried } = await W.runSearch(Q, W.SEARCH_ENGINES, async (e) => { throw new Error(`${e.id} down`); });
  assert.equal(run, null);
  assert.deepEqual(tried, ["duckduckgo: duckduckgo down", "bing: bing down", "wikipedia: wikipedia down"]);
});

/* ── YouTube ────────────────────────────────────────────────────────────── */

test("a watch page gives the video, and its player response agrees with the Innertube answer", () => {
  const v = W.parseYoutubeWatch(fx("youtube-watch.html"));
  assert.deepEqual([v.id, v.title, v.channel, v.seconds], ["jNQXAC9IVRw", "Me at the zoo", "jawed", 19]);
  assert.deepEqual(v.captions.map((c) => [c.lang, c.auto]), [["en", false], ["de", false]]);
  const player = W.videoFromPlayer(JSON.parse(fx("youtube-player.json")));
  assert.deepEqual([player.id, player.title, player.seconds], [v.id, v.title, v.seconds]);
  assert.equal(W.videoFromPlayer({}), null);
  assert.equal(W.parseYoutubeWatch("<html>no player here</html>"), null);
});

test("only caption files on youtube.com are accepted, and English by a person is preferred", () => {
  const evil = { videoDetails: { videoId: "x" }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: "https://evil.test/c", languageCode: "en" }, { baseUrl: "https://www.youtube.com/api/timedtext?v=x", languageCode: "fr" }] } } };
  assert.deepEqual(W.videoFromPlayer(evil).captions.map((c) => c.lang), ["fr"]);
  const t = (lang, auto) => ({ url: `u-${lang}${auto ? "-auto" : ""}`, lang, auto });
  assert.equal(W.pickCaption([t("de", false), t("en", true), t("en", false)]).url, "u-en");
  assert.equal(W.pickCaption([t("de", false), t("en", true)]).url, "u-en-auto");
  assert.equal(W.pickCaption([t("fr", true), t("de", false)]).url, "u-de");
  assert.equal(W.pickCaption([]), null);
});

test("brace matching reads the embedded JSON even when strings hold braces and quotes", () => {
  const html = `<script>var ytInitialData = {"a":"}{ \\" }","b":{"c":[1,2,{"d":3}]}};var other = {"x":1};</script>`;
  assert.deepEqual(W.embeddedJson(html, "ytInitialData"), { a: '}{ " }', b: { c: [1, 2, { d: 3 }] } });
  assert.equal(W.embeddedJson(html, "missing"), null);
  assert.equal(W.embeddedJson('var ytInitialData = {"a":', "ytInitialData"), null);
});

const TRANSCRIPT = "[0:01] All right, so here we are, in front of the elephants\n[0:05] the cool thing about these guys is that they have really...\n[0:07] really really long trunks\n[0:12] and that's cool\n[0:14] (baaaaaaaaaaahhh!!)\n[0:16] and that's pretty much all there is to say";

test("the three caption formats (srv3, classic XML, json3) give the same transcript, one timed line per cue", () => {
  assert.equal(W.parseTimedText(fx("timedtext-srv3.xml")), TRANSCRIPT);
  assert.equal(W.parseTimedText(fx("timedtext-classic.xml")), TRANSCRIPT);
  assert.equal(W.parseTimedText(fx("timedtext-json3.json")), TRANSCRIPT);
  assert.equal(W.parseTimedText(fx("timedtext-srv3.xml"), 40).length, 40, "maxChars cuts the transcript");
  assert.equal(W.parseTimedText(""), "");
  assert.equal(W.parseTimedText("{not json"), "");
  assert.equal(W.parseTimedText('<p t="3500">a &amp;amp; b</p>'), "[0:03] a & b", "entities in a caption are decoded once, not twice into text");
});

test("a video is formatted with its facts and the transcript, or says why there is none", () => {
  const v = W.parseYoutubeWatch(fx("youtube-watch.html"));
  const text = W.formatVideo(v, TRANSCRIPT, "");
  assert.ok(text.startsWith("YouTube video jNQXAC9IVRw\nTitle: Me at the zoo\nChannel: jawed\nLength: 0:19\nViews: 452,036,245\n"));
  assert.ok(text.endsWith(`Transcript:\n${TRANSCRIPT}`));
  assert.ok(W.formatVideo(v, "", "this video has no captions").endsWith("Transcript: not available (this video has no captions)."));
  const p = W.innertubePlayer("jNQXAC9IVRw");
  assert.equal(p.url, "https://www.youtube.com/youtubei/v1/player?prettyPrint=false");
  assert.equal(JSON.parse(p.body).videoId, "jNQXAC9IVRw");
  assert.equal(JSON.parse(p.body).context.client.clientName, "ANDROID");
});

test("a results page gives video hits, cut to what was found", () => {
  const hits = W.parseYoutubeResults(fx("youtube-results.html"));
  assert.deepEqual(hits.map((h) => h.id), ["jNQXAC9IVRw", "ydEMNzksm2M", "5EurHP1DCJg"]);
  assert.deepEqual([hits[0].title, hits[0].channel, hits[0].length, hits[0].views], ["Me at the zoo", "jawed", "0:19", "452,036,245 views"]);
  const text = W.formatVideoHits("me at the zoo", hits);
  assert.ok(text.startsWith('YouTube results for "me at the zoo". Read one with web_read.\n1. Me at the zoo - jawed (0:19), 452,036,245 views\n   https://www.youtube.com/watch?v=jNQXAC9IVRw'));
  assert.equal(W.parseYoutubeResults("<html></html>").length, 0);
  assert.equal(W.formatVideoHits("q", []), 'No YouTube results for "q".');
});

/* ── what a model is allowed to send out ───────────────────────────────── */

test("urlGuard refuses credential-shaped strings, in a URL or in a query, and over-long paths", () => {
  const key = "That address contains something that looks like a key or token, so it was not sent. Never put secrets in a URL.";
  for (const bad of [
    "https://x.test/?k=sk-proj-abcdefghij1234567890XYZ",
    "https://x.test/p?token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "https://x.test/?g=AIzaSyA1234567890abcdefghijklmnopqrstuv",
    "https://x.test/?j=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz",
    "my key is sk-abcdefghijklmnopqrst12345",
  ]) assert.equal(W.urlGuard(bad), key, bad);
  assert.ok(W.urlGuard("https://x.test/" + "a".repeat(700))?.includes("over 600 characters"));
  assert.ok(W.urlGuard("https://x.test/p?" + "d=1&".repeat(200))?.includes("over 600 characters"));
  assert.equal(W.urlGuard("https://x.test/" + "a".repeat(599)), null, "exactly 600 characters of path (the slash counts) is still fine");
  assert.ok(W.urlGuard("https://x.test/" + "a".repeat(600)) !== null, "601 is not");
});

test("urlGuard lets ordinary addresses and queries through", () => {
  for (const ok of ["https://en.wikipedia.org/wiki/Transformer_(deep_learning)", "https://x.test/search?q=best+small+local+llm+2026&page=2", "best small local llm 2026", "how to fix error 0x80070005"]) {
    assert.equal(W.urlGuard(ok), null, ok);
  }
});

/* ── official APIs: Stack Exchange and npm ─────────────────────────────── */

test("which addresses go to an official API, and which do not", () => {
  assert.deepEqual(W.routeAdapter("https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array"), { id: "stackexchange", host: "stackoverflow.com", site: "stackoverflow", questionId: 11227809 });
  assert.equal(W.routeAdapter("https://www.stackoverflow.com/q/5?x=1").questionId, 5);
  assert.deepEqual(W.routeAdapter("https://math.stackexchange.com/questions/1/slug"), { id: "stackexchange", host: "math.stackexchange.com", site: "math.stackexchange.com", questionId: 1 });
  assert.equal(W.routeAdapter("https://superuser.com/questions/42")?.site, "superuser.com");
  assert.deepEqual(W.routeAdapter("https://www.npmjs.com/package/react"), { id: "npm", name: "react", version: "latest" });
  assert.deepEqual(W.routeAdapter("https://www.npmjs.com/package/@types/node/v/22.1.0"), { id: "npm", name: "@types/node", version: "22.1.0" });
  for (const no of ["https://stackoverflow.com/users/1/x", "https://stackoverflow.com/", "https://stackoverflow.com/questions/tagged/js", "https://www.npmjs.com/", "https://www.npmjs.com/search?q=x", "https://evil.test/questions/5", "https://stackoverflow.com.evil.test/questions/5", "ftp://stackoverflow.com/questions/5", "not a url"]) {
    assert.equal(W.routeAdapter(no), null, no);
  }
});

test("a Stack Overflow question is asked of the API, then read as the question plus its best answers", () => {
  const plan = W.adapterPlan(W.routeAdapter("https://stackoverflow.com/questions/11227809/x"));
  assert.deepEqual(plan.requests.map((r) => r.url), [
    "https://api.stackexchange.com/2.3/questions/11227809?site=stackoverflow&filter=withbody",
    "https://api.stackexchange.com/2.3/questions/11227809/answers?site=stackoverflow&filter=withbody&order=desc&sort=votes&pagesize=5",
  ]);
  const out = plan.finish({ question: fx("se-question.json"), answers: fx("se-answers.json") }, 8000);
  assert.equal(out.title, "Why is conditional processing of a sorted array faster than of an unsorted array?");
  const t = out.text;
  assert.ok(t.startsWith("Stack Exchange question 11227809 on stackoverflow.com: Why is conditional processing"));
  assert.ok(t.includes("Tags: java, c++, performance, cpu-architecture, branch-prediction"));
  assert.ok(t.includes("Asked by GManNickG on 2012-06-27. Score 27549, 25 answers, answered, 2,082,077 views."));
  assert.ok(t.includes("licensed CC BY-SA 4.0; credit the authors and link the question."));
  assert.ok(t.includes("\n```\n#include <algorithm>"), "a code block becomes a fence, and its angle brackets survive");
  assert.ok(/\nAnswer 1 \(accepted, score \d+/.test(t), "the accepted answer comes first");
  assert.ok(!/<(p|pre|code|a|strong)\b/.test(t), "no markup is left");
  assert.ok(t.length <= 8000 + 400, "the text stays near maxChars");
  assert.ok(plan.finish({ question: fx("se-question.json") }, 8000).text.includes("Question:"), "the question alone is still an answer");
  assert.equal(plan.finish({ question: JSON.stringify({ items: [] }) }, 8000), null, "a deleted question is not an answer");
  assert.equal(plan.finish({ question: "<html>blocked</html>" }, 8000), null);
  assert.equal(plan.finish({}, 8000), null);
  const small = plan.finish({ question: fx("se-question.json"), answers: fx("se-answers.json") }, 1500).text;
  assert.ok(small.length < 3500 && small.includes("cut at"), "a small budget cuts each answer and says so");
});

test("an npm package is asked of the registry, the downloads API and the file CDN, then read as one page", () => {
  const plan = W.adapterPlan(W.routeAdapter("https://www.npmjs.com/package/left-pad"));
  assert.deepEqual(plan.requests.map((r) => [r.key, r.url, !!r.optional]), [
    ["meta", "https://registry.npmjs.org/left-pad/latest", false],
    ["downloads", "https://api.npmjs.org/downloads/point/last-week/left-pad", true],
    ["readme", "https://cdn.jsdelivr.net/npm/left-pad@latest/README.md", true],
  ]);
  const scoped = W.adapterPlan(W.routeAdapter("https://www.npmjs.com/package/@types/node/v/22.1.0")).requests.map((r) => r.url);
  assert.deepEqual(scoped, ["https://registry.npmjs.org/@types%2fnode/22.1.0", "https://api.npmjs.org/downloads/point/last-week/@types%2fnode", "https://cdn.jsdelivr.net/npm/@types/node@22.1.0/README.md"]);
  const out = plan.finish({ meta: fx("npm-leftpad-latest.json"), readme: fx("npm-readme.md"), downloads: JSON.stringify({ downloads: 1234567, package: "left-pad" }) }, 4000);
  assert.equal(out.title, "left-pad 1.3.0");
  assert.ok(out.text.startsWith("npm package left-pad\nVersion: 1.3.0\n"));
  assert.ok(out.text.includes("Description: String left pad") && out.text.includes("License: WTFPL"));
  assert.ok(out.text.includes("Repository: https://github.com/stevemao/left-pad") && !out.text.includes("git+"));
  assert.ok(out.text.includes("Weekly downloads: 1,234,567") && out.text.includes("Dependencies: none"));
  assert.ok(out.text.includes("README (version 1.3.0):\n## left-pad"));
  const noReadme = plan.finish({ meta: fx("npm-leftpad-latest.json") }, 4000).text;
  assert.ok(noReadme.includes("README: not available") && !noReadme.includes("Weekly downloads"));
  assert.equal(plan.finish({ meta: "{}" }, 4000), null);
  assert.equal(plan.finish({ readme: "x" }, 4000), null);
  const react = W.adapterPlan(W.routeAdapter("https://www.npmjs.com/package/react")).finish({ meta: fx("npm-react-latest.json") }, 2000);
  assert.ok(react.text.includes("npm package react") && react.text.includes("Unpacked size: 174 kB"));
});

test("page HTML keeps code fences, links, lists and image words, and never decodes code twice", () => {
  const html = `<p>Use <code>a &lt; b</code> and see <a href="https://x.test/doc?a=1&amp;b=2">the docs</a> or <a href="/relative">rel</a>.</p>
<pre class="s-code-block"><code class="hljs">if (a &lt; b &amp;&amp; c) {\n  &lt;div&gt;\n}</code></pre>
<ul><li>one</li><li>two <b>bold</b></li></ul><blockquote>quoted</blockquote><img src="p.png" alt="a diagram"><p>https://bare.test/ <a href="https://bare.test/">https://bare.test/</a></p>`;
  const t = W.richHtmlToText(html);
  assert.ok(t.includes("Use `a < b` and see the docs (https://x.test/doc?a=1&b=2) or rel."));
  assert.ok(t.includes("```\nif (a < b && c) {\n  <div>\n}\n```"), "the fence keeps its line breaks and its brackets");
  assert.ok(t.includes("\n- one\n- two bold"));
  assert.ok(t.includes("> quoted") && t.includes("[image: a diagram]"));
  assert.ok(!t.includes("bare.test/ (https"), "a link whose text is its address is not repeated");
  assert.equal(W.richHtmlToText("a\u0000b"), "ab");
});
