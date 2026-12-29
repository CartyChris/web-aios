import { NextRequest } from "next/server";
import { embeddedJson, innertubePlayer, parseTimedText, pickCaption, videoFromPlayer } from "@/lib/webread";
import {
  channelHeadFromData, cleanQuery, cuesFromTranscript, decideEmbed, playabilityOf, playlistTitleFromData, validChannelPath,
  validListId, validVideoId, videosFromData, videosFromHtml, type YtResult, type YtVideo,
} from "@/lib/youtube";
import { limited } from "@/lib/rate-limit";

// Node runtime, like /api/read: it talks to YouTube from the server so the browser needs no CORS.
export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

/** The Browser's native YouTube view: /api/yt?kind=search|watch|channel|playlist, answered as JSON.
 *
 *  Every address fetched here is built from a validated id, query or channel path on
 *  www.youtube.com, never from a URL the caller sends, so this is not a general fetcher; a
 *  redirect that leaves youtube.com is refused. The parsing is pure and tested
 *  (src/lib/youtube.ts, which reuses the parsers in src/lib/webread.ts). */

const BASE = "https://www.youtube.com";
/** A consent cookie so a European data centre is not answered with a cookie wall. Says nothing about the user. */
const HEADERS = { "user-agent": "Mozilla/5.0 (compatible; Web-AIOS/1.0)", accept: "text/html,application/json;q=0.9,*/*;q=0.8", "accept-language": "en-US,en;q=0.9", cookie: "CONSENT=YES+1; SOCS=CAI" };
const MAX_CUES = 2500;

const json = (o: unknown, status = 200) => Response.json(o, { status, headers: { "cache-control": status === 200 ? "private, max-age=120" : "no-store" } });

async function fetchYt(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12000), ...init });
  const host = new URL(res.url || url).hostname;
  if (host !== "www.youtube.com" && !host.endsWith(".youtube.com")) throw new Error("YouTube sent the request somewhere else, so it was not followed.");
  return res;
}
const page = async (path: string): Promise<string> => {
  const res = await fetchYt(`${BASE}${path}`);
  if (!res.ok) throw new Error(`YouTube answered ${res.status}.`);
  return res.text();
};

async function playerResponse(id: string): Promise<unknown> {
  try {
    const t = innertubePlayer(id);
    const res = await fetchYt(t.url, { method: "POST", headers: t.headers, body: t.body });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}
async function oembed(id: string): Promise<{ status: number; title: string; author: string }> {
  try {
    const res = await fetchYt(`${BASE}/oembed?url=${encodeURIComponent(`${BASE}/watch?v=${id}`)}&format=json`);
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return { status: res.status, title: "", author: "" }; }
    const j = (await res.json()) as { title?: unknown; author_name?: unknown };
    return { status: 200, title: typeof j.title === "string" ? j.title : "", author: typeof j.author_name === "string" ? j.author_name : "" };
  } catch { return { status: 0, title: "", author: "" }; }
}

async function watch(id: string): Promise<YtResult> {
  const [player, embed, html] = await Promise.all([playerResponse(id), oembed(id), page(`/watch?v=${id}`).catch(() => "")]);
  const pr = player ?? (html ? embeddedJson(html, "ytInitialPlayerResponse") : null);
  const v = videoFromPlayer(pr);
  const verdict = decideEmbed(embed.status, pr ? playabilityOf(pr) : null);
  const title = v?.title || embed.title;
  if (!title) throw new Error(embed.status === 404 ? "That video is private, removed or does not exist." : "YouTube did not return that video.");

  let cues: ReturnType<typeof cuesFromTranscript> = [];
  let transcriptWhy = v?.captions.length ? "the caption file could not be read" : "this video has no captions";
  const track = v ? pickCaption(v.captions) : null;
  if (track) {
    try {
      const res = await fetchYt(track.url);
      cues = cuesFromTranscript(parseTimedText(await res.text(), 120_000), MAX_CUES);
      if (!cues.length) transcriptWhy = "YouTube returned an empty caption file to this server";
    } catch { /* keep the reason */ }
  }

  let related: YtVideo[] = html ? videosFromHtml(html, 18, id) : [];
  if (!related.length) {
    try { related = videosFromHtml(await page(`/results?search_query=${encodeURIComponent(title.slice(0, 80))}`), 18, id); } catch { /* none */ }
  }
  const channelId = String(((pr as { videoDetails?: { channelId?: unknown } } | null)?.videoDetails?.channelId) ?? "");
  const channelPath = /^UC[\w-]{20,24}$/.test(channelId) ? `channel/${channelId}` : "";
  return {
    kind: "watch",
    watch: {
      id, title, channel: v?.channel || embed.author, channelPath: validChannelPath(channelPath) ? channelPath : "", views: v?.views ?? "", seconds: v?.seconds ?? 0,
      description: v?.description ?? "", embeddable: verdict.embeddable, embedProblem: verdict.problem, embedMessage: verdict.message, cues,
      transcriptWhy: cues.length ? "" : transcriptWhy, related,
    },
  };
}

export async function GET(req: NextRequest) {
  const slow = limited(req.headers, "read");
  if (slow) return slow;
  const p = req.nextUrl.searchParams;
  const kind = p.get("kind") ?? "";
  try {
    if (kind === "search") {
      const q = cleanQuery(p.get("q") ?? "");
      if (!q) return json({ error: "q is required." }, 400);
      const videos = videosFromHtml(await page(`/results?search_query=${encodeURIComponent(q)}`), 24);
      return json({ kind, q, videos } satisfies YtResult);
    }
    if (kind === "watch") {
      const id = p.get("id") ?? "";
      if (!validVideoId(id)) return json({ error: "id must be an 11 character video id." }, 400);
      return json(await watch(id));
    }
    if (kind === "channel") {
      const path = p.get("path") ?? "";
      if (!validChannelPath(path)) return json({ error: "That is not a channel address." }, 400);
      const data = embeddedJson(await page(`/${path}/videos`), "ytInitialData");
      const head = channelHeadFromData(data);
      const videos = videosFromData(data, 24).map((v) => (v.channel ? v : { ...v, channel: head.title }));
      return json({ kind, path, title: head.title || path, description: head.description, avatar: head.avatar, videos } satisfies YtResult);
    }
    if (kind === "playlist") {
      const list = p.get("list") ?? "";
      if (!validListId(list)) return json({ error: "That is not a playlist id." }, 400);
      const html = await page(`/playlist?list=${encodeURIComponent(list)}`);
      return json({ kind, list, title: playlistTitleFromData(embeddedJson(html, "ytInitialData")), videos: videosFromHtml(html, 48) } satisfies YtResult);
    }
    return json({ error: "kind must be search, watch, channel or playlist." }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Could not reach YouTube." }, 502);
  }
}
