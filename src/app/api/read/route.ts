import { NextRequest } from "next/server";
import { assertPublic } from "@/lib/public-url";
import {
  SEARCH_ENGINES, formatHits, formatPage, formatVideo, formatVideoHits, isThinPage, pageFacts, parseTimedText,
  parseYoutubeResults, parseYoutubeWatch, pickCaption, innertubePlayer, videoFromPlayer,
} from "@/lib/webread";
import { mediaEmbedFor } from "@/lib/media-embed";

// Node runtime: the SSRF gate resolves DNS, and the edge has no resolver.
export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

/** What an agent reads: /api/read?kind=page|search|video. The answer is text ready to hand to a
 *  model, plus `thin` when the page was a script-built shell the caller should retry through a
 *  real browser (the bridge). Every hop of every fetch goes through the same SSRF gate as /api/proxy. */

const MAX_BYTES = 4 * 1024 * 1024;
const UA = "Mozilla/5.0 (compatible; Web-AIOS/1.0)";
/** A consent cookie so a European data centre is not answered with a cookie wall. Says nothing about the user. */
const HEADERS = { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "accept-language": "en-US,en;q=0.9", cookie: "CONSENT=YES+1; SOCS=CAI" };

async function get(target: string): Promise<{ finalUrl: string; status: number; type: string; body: string }> {
  let current = target;
  for (let hop = 0; hop <= 4; hop++) {
    const url = await assertPublic(current);
    const res = await fetch(url, { redirect: "manual", headers: HEADERS, signal: AbortSignal.timeout(15000) });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect without a location.");
      current = new URL(loc, url).toString();
      continue;
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) throw new Error("That page is larger than 4 MB.");
    return { finalUrl: current, status: res.status, type: res.headers.get("content-type") ?? "", body: new TextDecoder().decode(buf) };
  }
  throw new Error("Too many redirects.");
}

const json = (o: Record<string, unknown>, status = 200) => Response.json(o, { status, headers: { "cache-control": "no-store" } });

async function video(id: string, maxChars: number) {
  // The Innertube API first (its caption files are readable), the watch page as the fallback.
  let v = null as ReturnType<typeof videoFromPlayer>;
  try {
    const t = innertubePlayer(id);
    const res = await fetch(t.url, { method: "POST", headers: t.headers, body: t.body, signal: AbortSignal.timeout(12000) });
    if (res.ok) v = videoFromPlayer(await res.json());
  } catch { /* fall back to the page */ }
  if (!v) v = parseYoutubeWatch((await get(`https://www.youtube.com/watch?v=${id}`)).body);
  if (!v) return null;
  const track = pickCaption(v.captions);
  let transcript = "", why = v.captions.length ? "the caption file could not be read" : "this video has no captions";
  if (track) {
    try {
      transcript = parseTimedText((await get(track.url)).body, maxChars);
      if (!transcript) why = "YouTube returned an empty caption file to this server; connect your computer in Bridge and try again";
    } catch { /* leave the reason */ }
  }
  return { text: formatVideo(v, transcript, why), title: v.title, thin: false };
}

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const kind = p.get("kind") ?? "page";
  const maxChars = Math.min(60_000, Math.max(500, Number(p.get("max")) || 12_000));
  try {
    if (kind === "search") {
      const q = (p.get("q") ?? "").trim().slice(0, 300);
      if (!q) return json({ error: "q is required." }, 400);
      if (p.get("site") === "youtube") {
        const r = await get(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
        return json({ text: formatVideoHits(q, parseYoutubeResults(r.body)), engine: "youtube" });
      }
      const tried: string[] = [];
      for (const e of SEARCH_ENGINES) {
        try {
          const r = await get(e.url(q));
          const hits = r.status === 200 ? e.parse(r.body) : [];
          if (hits.length) return json({ text: formatHits(q, e.id, hits.slice(0, 10)), engine: e.id, count: hits.length });
          tried.push(`${e.id}: no results (status ${r.status})`);
        } catch (err) { tried.push(`${e.id}: ${err instanceof Error ? err.message : "failed"}`); }
      }
      return json({ text: "", error: `Every search engine refused this server. ${tried.join("; ")}. Connect your computer in Bridge and search there.`, thin: true });
    }

    const target = (p.get("url") ?? "").trim();
    if (!target) return json({ error: "url is required." }, 400);
    if (mediaEmbedFor(target)?.provider === "youtube") {
      const watch = new URL(target);
      const id = watch.hostname.includes("youtu.be") ? watch.pathname.slice(1, 12) : watch.searchParams.get("v") ?? /\/(?:shorts|embed|live|v)\/([\w-]{11})/.exec(watch.pathname)?.[1] ?? "";
      if (id) {
        const v = await video(id, maxChars);
        if (v) return json(v);
      }
    }
    const r = await get(target);
    if (!/html|xml|text/i.test(r.type) && r.type) return json({ text: `URL: ${r.finalUrl}\nType: ${r.type}\n(Not a text page; ${r.body.length} bytes.)`, title: "", thin: false });
    const f = pageFacts(r.body, r.finalUrl);
    return json({ text: formatPage(r.finalUrl, f, maxChars, p.get("links") !== "0"), title: f.title, status: r.status, thin: isThinPage(f) || r.status >= 400, links: f.links.length });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Could not read that page.", thin: true }, 400);
  }
}
