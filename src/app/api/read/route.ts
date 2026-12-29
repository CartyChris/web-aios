import { NextRequest } from "next/server";
import { assertPublic } from "@/lib/public-url";
import { pinnedFetch } from "@/lib/server-guard";
import { readCapped } from "@/lib/read-capped";
import { followPublic } from "@/lib/ssrf";
import {
  SEARCH_ENGINES, adapterPlan, formatSearchRun, formatVideo, formatVideoHits, parseTimedText,
  parseYoutubeResults, parseYoutubeWatch, pickCaption, innertubePlayer, readFetched, routeAdapter, runSearch, videoFromPlayer,
} from "@/lib/webread";
import { youtubeListPlan, youtubeUnplayable } from "@/lib/youtube-read";
import { mediaEmbedFor } from "@/lib/media-embed";
import { limited } from "@/lib/rate-limit";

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

/** The documented public APIs (Stack Exchange, npm) are asked as what we are, with no cookie. */
const API_HEADERS = { "user-agent": "Web-AIOS/1.0 (agent web tools; +https://web-aios.vercel.app)", accept: "application/json, text/markdown;q=0.9, */*;q=0.5" };

/** A page, with the SSRF gate on every hop (ssrf.ts followPublic). `headers` defaults to a browser-like
 *  request; the official APIs below get an honest one. */
async function get(target: string, headers: Record<string, string> = HEADERS): Promise<{ finalUrl: string; status: number; type: string; body: string }> {
  const { res, finalUrl } = await followPublic(target, {
    assert: assertPublic,
    fetchOne: async (url) => {
      const hop = await pinnedFetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (hop.status >= 300 && hop.status < 400) await hop.body?.cancel().catch(() => {});
      return hop;
    },
  });
  const buf = await readCapped(res.body, MAX_BYTES);
  if (!buf) throw new Error("That page is larger than 4 MB.");
  return { finalUrl, status: res.status, type: res.headers.get("content-type") ?? "", body: new TextDecoder().decode(buf) };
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
  if (!v) {
    const page = (await get(`https://www.youtube.com/watch?v=${id}`)).body;
    v = parseYoutubeWatch(page);
    const no = v ? null : youtubeUnplayable(id, page);
    if (no) return { text: no, title: "", thin: true };
  }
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

/** Sites that answer a server with a bot check but publish an official API: Stack Exchange and npm.
 *  Null when the URL is not one of them or the API did not answer, so the page is read the usual way. */
async function viaAdapter(target: string, maxChars: number) {
  const ad = routeAdapter(target);
  if (!ad) return null;
  const plan = adapterPlan(ad);
  const got = await Promise.all(plan.requests.map(async (r) => {
    try { const x = await get(r.url, API_HEADERS); return [r.key, x.status === 200 ? x.body : undefined] as const; } catch { return [r.key, undefined] as const; }
  }));
  const out = plan.finish(Object.fromEntries(got), maxChars);
  return out ? { text: out.text, title: out.title, thin: false, source: plan.id } : null;
}

export async function GET(req: NextRequest) {
  const slow = limited(req.headers, "read");
  if (slow) return slow;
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
      const { run, tried } = await runSearch(q, SEARCH_ENGINES, async (e) => { const r = await get(e.url(q)); return { status: r.status, body: r.body }; });
      if (run) return json({ text: formatSearchRun(q, run), engine: run.engine, count: run.hits.length, ...(run.weak ? { weak: true } : {}) });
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
    const list = youtubeListPlan(target);
    if (list) return json({ ...list.finish(await get(list.url), maxChars) });
    const viaApi = await viaAdapter(target, maxChars);
    if (viaApi) return json(viaApi);
    return json({ ...readFetched(await get(target), maxChars, p.get("links") !== "0") });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Could not read that page.", thin: true }, 400);
  }
}
