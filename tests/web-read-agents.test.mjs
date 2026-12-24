/* What web_read hands an agent, run through the real route and the real kernel tool: the two files
   are transpiled here with the network, the resolver and the bridge stubbed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const build = new URL("../.test-build/", import.meta.url);
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;

async function load(source, name, stubs) {
  const out = ts.transpileModule(readFileSync(new URL(`../${source}`, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const code = out.replace(/from "((?:@\/|\.\/)[^"]+)"/g, (_m, spec) => `from "${stubs[spec] ?? new URL(`${spec.replace("@/lib/", "")}.js`, build).href}"`);
  const file = new URL(name, build);
  writeFileSync(file, code);
  return import(file.href);
}

const route = await load("src/app/api/read/route.ts", "route-read.mjs", {
  "@/lib/public-url": stub("export const assertPublic = async (u) => new URL(u);"),
  "@/lib/server-guard": stub("export const pinnedFetch = (url) => globalThis.__site(String(url));"),
});
const kernel = await load("src/kernel/webtools.ts", "kernel-webtools.mjs", {
  "./bridge": stub("export const bridgeFetch = (path, init) => globalThis.__computer(JSON.parse(init.body)); export const useBridge = { getState: () => ({ token: globalThis.__token }) };"),
  "./wm": stub("export const useWM = {};"),
  "./bus": stub("export const bus = {};"),
});

const page = (body, status = 200, type = "text/html; charset=utf-8") => new Response(body, { status, headers: { "content-type": type } });
/** `site` answers this server, `computer` answers the bridge (null: Bridge not connected). */
function world(site, computer = null) {
  const asked = { site: [], computer: [] };
  globalThis.__site = async (url) => { asked.site.push(url); return site(url); };
  globalThis.__token = computer ? "token" : "";
  globalThis.__computer = async ({ url }) => {
    asked.computer.push(url);
    const r = await computer(url);
    return new Response(await r.text(), { status: r.status, headers: { "content-type": r.headers.get("content-type"), "x-upstream-status": String(r.status) } });
  };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("/api/read?")) return route.GET({ nextUrl: new URL(url, "http://os.test") });
    return page("{}", 500, "application/json");
  };
  return asked;
}

const FOOTER = '<div><a href="/about/">About</a> <a href="/press/">Press</a> <a href="/copyright/">Copyright</a> <a href="/contact/">Contact us</a> <a href="/creators/">Creators</a> <a href="/ads/">Advertise</a></div>';
const yt = (data) => `<html><head><title>Veritasium - YouTube</title></head><body><script>var ytInitialData = ${JSON.stringify(data)};</script>${FOOTER}</body></html>`;
const lockup = (id, title) => ({ lockupViewModel: { contentId: id, contentType: "LOCKUP_CONTENT_TYPE_VIDEO", metadata: { lockupMetadataViewModel: { title: { content: title } } } } });
const CHANNEL = yt({ metadata: { channelMetadataRenderer: { title: "Veritasium", description: "An element of truth." } }, contents: [lockup("A_5xGnBny0k", "Stealth is weirder than you think"), lockup("WbM7GP7QoEM", "Are Rogue Waves Real?")] });
const RESULTS = yt({ contents: [{ videoRenderer: { videoId: "jfKfPfyJRdk", title: { runs: [{ text: "lofi hip hop radio" }] }, ownerText: { runs: [{ text: "Lofi Girl" }] } } }] });
const PLAYLIST = yt({ metadata: { playlistMetadataRenderer: { title: "Neural networks" } }, contents: [{ playlistVideoRenderer: { videoId: "aircAruvnKk", title: { runs: [{ text: "But what is a neural network?" }] } } }] });
const HOME = yt({ contents: [] });

test("a YouTube channel, results and playlist address come back as their videos, not the footer", async () => {
  const asked = world((url) => page(url.includes("/results") ? RESULTS : url.includes("/playlist") ? PLAYLIST : CHANNEL));
  const channel = await kernel.webRead("https://www.youtube.com/@veritasium");
  assert.match(channel, /YouTube channel: Veritasium/);
  assert.match(channel, /Stealth is weirder than you think\n\s+https:\/\/www\.youtube\.com\/watch\?v=A_5xGnBny0k/);
  assert.doesNotMatch(channel, /Advertise/);
  assert.equal(asked.site.at(-1), "https://www.youtube.com/@veritasium/videos");
  assert.match(await kernel.webRead("https://m.youtube.com/results?search_query=lofi"), /lofi hip hop radio - Lofi Girl[\s\S]*watch\?v=jfKfPfyJRdk/);
  assert.match(await kernel.webRead("https://www.youtube.com/playlist?list=PLZHQObOWTQDNU6R1_67000Dx"), /YouTube playlist: Neural networks[\s\S]*watch\?v=aircAruvnKk/);
});

test("a YouTube page with nothing to list says so, is marked thin and is retried on the person's computer", async () => {
  world(() => page(HOME));
  const home = await (await route.GET({ nextUrl: new URL("http://os.test/api/read?url=https://www.youtube.com/") })).json();
  assert.equal(home.thin, true);
  assert.match(home.text, /shows no videos/);
  assert.doesNotMatch(home.text, /Advertise/);
  const asked = world(() => page(HOME), () => page(CHANNEL));
  assert.match(await kernel.webRead("https://www.youtube.com/@veritasium"), /Are Rogue Waves Real\?/);
  assert.deepEqual(asked.computer, ["https://www.youtube.com/@veritasium/videos"]);
});

test("a video YouTube will not return is said to be that, not read as a page of footer links", async () => {
  const gone = `<html><head><title> - YouTube</title></head><body><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"ERROR","reason":"This video is unavailable"}};</script>${FOOTER}</body></html>`;
  world(() => page(gone));
  const out = await kernel.webRead("https://www.youtube.com/watch?v=aaaaaaaaaaa");
  assert.match(out, /did not return this video: This video is unavailable/);
  assert.doesNotMatch(out, /Advertise|builds itself with scripts/);
});

const menu = (n, word) => Array.from({ length: n }, (_, i) => `<li><a href="/${word}/${i}">${word} link number ${i}</a></li>`).join("");
const infobox = `<table class="infobox" data-mw='{"parts":[{"template":{"wt":"a -> b ${"x".repeat(3000)}"}}]}'><tr><td>Born 1912</td></tr></table>`;
const WIKI = `<html><head><title>Alan Turing - Wikipedia</title></head><body><header><nav><ul>${menu(80, "menu")}</ul></nav></header>
<main><header><h1>Alan Turing</h1><ul>${menu(200, "language")}</ul></header><div id="mw-content-text"><div><div>${infobox}</div>
<p>Alan Turing was an <a href="/wiki/English">English</a> mathematician and logician.</p>${"<p>He worked at Bletchley Park.</p>".repeat(300)}</div></div></main>
<footer><a href="/privacy">Privacy policy</a></footer></body></html>`;

test("a Wikipedia article's lead sentence is within the 6000 characters the ReAct Harness reads", async () => {
  world(() => page(WIKI));
  const out = await kernel.webRead("https://en.wikipedia.org/wiki/Alan_Turing", { maxChars: 6000 });
  const at = out.indexOf("mathematician and logician");
  assert.ok(at > 0 && at < 6000, `lead at ${at}`);
  assert.doesNotMatch(out, /template|language link number 3\b[\s\S]*Links/);
  assert.match(out, /Links \(text -> url\):\n- English -> https:\/\/en\.wikipedia\.org\/wiki\/English/);
});

test("menus and footers are left out of the text, an article keeps its own header, and nav links still follow", async () => {
  const site = `<html><head><title>Post</title></head><body><nav>${menu(8, "nav")}</nav><article><header><h1>The headline</h1>By a person</header>
<p>${"The body of the post. ".repeat(40)}</p><a href="/next">Next post</a></article><aside>Sponsored words</aside><footer>Footer words</footer></body></html>`;
  world(() => page(site));
  const out = await kernel.webRead("https://blog.test/post");
  const text = out.slice(out.indexOf("Text:"), out.indexOf("Links ("));
  assert.match(text, /The headline\s*By a person/);
  assert.doesNotMatch(text, /nav link number|Sponsored words|Footer words/);
  assert.match(out, /- Next post -> https:\/\/blog\.test\/next\n- nav link number 0 ->/);
});

test("an HTTP error leads the answer, and Bridge is suggested only when it is not connected", async () => {
  const notFound = () => page("<title>Page not found</title><p>This is not the web page you are looking for.</p>", 404);
  world(notFound);
  const gone = await kernel.webRead("https://github.test/nope");
  assert.match(gone, /^HTTP 404 Not Found/);
  assert.doesNotMatch(gone, /builds itself with scripts|Bridge/);
  const blocked = () => page("<title>Just a moment...</title><p>Checking your browser</p>", 403);
  world(blocked);
  const refused = await kernel.webRead("https://apnews.test/");
  assert.match(refused, /^HTTP 403 Forbidden: the site refused this server \(bot check\)/);
  assert.match(refused, /Connect your computer in Bridge/);
  assert.doesNotMatch(refused, /builds itself with scripts/);
  const asked = world(blocked, blocked);
  const both = await kernel.webRead("https://apnews.test/");
  assert.equal(asked.computer.length, 1);
  assert.match(both, /^HTTP 403/);
  assert.match(both, /Your computer was also tried: it got HTTP 403/);
  assert.doesNotMatch(both, /Connect your computer/);
  world(() => page("<title>App</title><div id=root></div>"), () => { throw new Error("The bridge is not answering."); });
  const shell = await kernel.webRead("https://app.test/");
  assert.match(shell, /Your computer was also tried: The bridge is not answering\./);
  assert.doesNotMatch(shell, /Connect your computer/);
  world(() => page("<title>App</title><div id=root></div>"));
  assert.match(await kernel.webRead("https://app.test/"), /builds itself with scripts/);
  world(blocked, () => page(`<title>News</title><main><p>${"Real news from home. ".repeat(40)}</p></main>`));
  const home = await kernel.webRead("https://apnews.test/");
  assert.match(home, /Real news from home/);
  assert.doesNotMatch(home, /HTTP 403/);
});

test("JSON and other plain data come back as they are and clipped, and a PDF says it cannot be read", async () => {
  const body = JSON.stringify({ full_name: "vercel/next.js", note: "<b>kept</b>", pad: "y".repeat(2000) });
  for (const type of ["application/json; charset=utf-8", "application/vnd.api+json", "application/yaml", "text/csv", "application/toml", "text/javascript"]) {
    world(() => page(body, 200, type));
    const out = await kernel.webRead("https://api.test/repo", { maxChars: 600 });
    assert.ok(out.includes('"note":"<b>kept</b>"'), type);
    assert.match(out, /more characters; ask for a larger maxChars/);
    assert.ok(out.length < 800, type);
  }
  world(() => page("%PDF-1.5 \u0000 stream", 200, "application/pdf"));
  assert.match(await kernel.webRead("https://arxiv.test/pdf/1706.03762"), /PDF file, which web_read cannot read[\s\S]*\/abs\//);
  // The same through the person's computer.
  world(() => page("blocked", 403), () => page(body, 200, "application/json"));
  assert.ok((await kernel.webRead("https://api.test/repo")).includes('"full_name":"vercel/next.js"'));
});

test("reading a page of unclosed tags stays linear", async () => {
  const { pageFacts } = await import("../.test-build/webread.js");
  for (const unit of ["<nav ", "<nav>", "<header><article>", "<main ", "<article ", "id=mw-content-text ", " data-a='", "<footer></nav>"]) {
    const t = Date.now();
    pageFacts(unit.repeat(Math.ceil(400_000 / unit.length)), "https://a.test/");
    assert.ok(Date.now() - t < 5000, `${unit}: ${Date.now() - t} ms`);
  }
});
