/* YouTube as a native view inside the Browser app.

   A rewriting proxy cannot play YouTube (it is a single-page app that builds its player from
   scripts a sandbox refuses), so the Browser shows its own view: a search box, a results grid,
   and a watch page that uses YouTube's official embedded player. This module is the pure half:
   what an address means, how the data is read out of YouTube's pages, and what the client
   accepts back from /api/yt. The route (src/app/api/yt/route.ts) fetches; the view
   (src/apps/browser/YouTubeView.tsx) draws.

   PURE: strings in, values out. No DOM, no clock, no `@/`. Page data is hostile text: ids are
   checked against a fixed shape before they reach an iframe or an image, and every string is
   capped. */

import { embeddedJson } from "./webread";

export const VIDEO_ID = /^[\w-]{11}$/;
const LIST_ID = /^[\w-]{10,64}$/;
const CHANNEL_PATH = /^(@[\w.\-%]{1,80}|channel\/UC[\w-]{20,24}|c\/[\w.\-%]{1,80}|user\/[\w.\-%]{1,80})$/;

export type YtTarget =
  | { kind: "home" }
  | { kind: "search"; q: string }
  | { kind: "watch"; id: string; start: number }
  | { kind: "channel"; path: string }
  | { kind: "playlist"; list: string };

export const cleanQuery = (q: string): string => q.replace(/\s+/g, " ").trim().slice(0, 200);
export const validVideoId = (id: string): boolean => VIDEO_ID.test(id);
export const validListId = (id: string): boolean => LIST_ID.test(id);
export const validChannelPath = (p: string): boolean => CHANNEL_PATH.test(p);

/** What a typed or linked address means to the native view, or null when it is not one it shows
 *  (then the Browser falls back to its ordinary modes). */
export function parseYoutubeUrl(raw: string): YtTarget | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, "");
  const start = Number.parseInt(u.searchParams.get("t") ?? u.searchParams.get("start") ?? "", 10);
  const at = Number.isFinite(start) && start > 0 && start < 86400 ? start : 0;
  if (host === "youtu.be") {
    const id = u.pathname.slice(1, 12);
    return validVideoId(id) ? { kind: "watch", id, start: at } : null;
  }
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
  const p = u.pathname.replace(/\/+$/, "");
  if (p === "" || p === "/feed/trending" || p === "/feed/explore" || p === "/feed/subscriptions") return { kind: "home" };
  if (p === "/results") {
    const q = cleanQuery(u.searchParams.get("search_query") ?? u.searchParams.get("q") ?? "");
    return q ? { kind: "search", q } : { kind: "home" };
  }
  if (p === "/watch") {
    const id = u.searchParams.get("v") ?? "";
    return validVideoId(id) ? { kind: "watch", id, start: at } : null;
  }
  const direct = /^\/(shorts|embed|live|v|e)\/([\w-]{11})(?:[/?]|$)/.exec(p + "/");
  if (direct) return { kind: "watch", id: direct[2], start: at };
  if (p === "/playlist") {
    const list = u.searchParams.get("list") ?? "";
    return validListId(list) ? { kind: "playlist", list } : null;
  }
  const ch = /^\/(@[\w.\-%]{1,80}|channel\/UC[\w-]{20,24}|c\/[\w.\-%]{1,80}|user\/[\w.\-%]{1,80})(?:\/(?:videos|featured|streams|shorts|live|playlists|about|community))?$/.exec(p);
  if (ch) return { kind: "channel", path: ch[1] };
  return null;
}

/** The canonical address of a target: what the tab's history and the address bar hold. */
export function youtubeUrlFor(t: YtTarget): string {
  switch (t.kind) {
    case "home": return "https://www.youtube.com/";
    case "search": return `https://www.youtube.com/results?search_query=${encodeURIComponent(t.q).replace(/%20/g, "+")}`;
    case "watch": return `https://www.youtube.com/watch?v=${t.id}${t.start > 0 ? `&t=${t.start}s` : ""}`;
    case "channel": return `https://www.youtube.com/${t.path}`;
    case "playlist": return `https://www.youtube.com/playlist?list=${t.list}`;
  }
}

export const watchUrl = (id: string): string => youtubeUrlFor({ kind: "watch", id, start: 0 });
export const searchUrlFor = (q: string): string => youtubeUrlFor({ kind: "search", q: cleanQuery(q) });

/** YouTube's thumbnail for a video id (a fixed host and path shape, so safe to put in an <img>). */
export const thumbUrl = (id: string): string => `https://i.ytimg.com/vi/${validVideoId(id) ? id : "invalid"}/mqdefault.jpg`;

/** The official embedded player. `origin` lets the page hear the player's errors (enablejsapi). */
export function embedUrl(id: string, opts: { start?: number; origin?: string; autoplay?: boolean } = {}): string {
  if (!validVideoId(id)) return "";
  const q = ["playsinline=1", "rel=0", "enablejsapi=1"];
  if (opts.autoplay !== false) q.push("autoplay=1");
  if (opts.start && opts.start > 0) q.push(`start=${Math.floor(opts.start)}`);
  if (opts.origin && /^https?:\/\/[\w.:-]{1,100}$/.test(opts.origin)) q.push(`origin=${encodeURIComponent(opts.origin)}`);
  return `https://www.youtube-nocookie.com/embed/${id}?${q.join("&")}`;
}

/** Starter topics on the home view: YouTube gives an anonymous visitor no feed, so a few searches stand in. */
export const STARTER_TOPICS: ReadonlyArray<{ label: string; q: string }> = [
  { label: "Music", q: "music mix" }, { label: "Lofi radio", q: "lofi hip hop radio" }, { label: "Live news", q: "live news" },
  { label: "Gaming", q: "gaming highlights" }, { label: "Science", q: "science explained" }, { label: "Cooking", q: "easy dinner recipes" },
  { label: "Tech reviews", q: "tech review" }, { label: "Workouts", q: "home workout" }, { label: "Learn to code", q: "learn programming" },
  { label: "Nature", q: "nature documentary" }, { label: "Sports", q: "sports highlights" }, { label: "Comedy", q: "stand up comedy" },
];

/* ── numbers for people ─────────────────────────────────────────────────── */

export function lengthLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

/** "1234567" -> "1,234,567 views"; "444K" -> "444K views"; "516,768 views" is left alone. */
export function viewsLabel(raw: string): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) return `${Number(s).toLocaleString("en-US")} views`;
  if (/view|watching/i.test(s)) return s;
  return /^[\d.,]+\s?[KMB]?$/i.test(s) ? `${s} views` : s;
}

/* ── reading YouTube's page data ────────────────────────────────────────── */

export interface YtVideo { id: string; title: string; channel: string; length: string; views: string; published: string }

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const text = (v: unknown): string => {
  const r = rec(v);
  if (typeof r.simpleText === "string") return r.simpleText;
  if (typeof r.content === "string") return r.content;
  return arr(r.runs).map((x) => str(rec(x).text)).join("");
};
const cap = (s: string, n: number): string => s.replace(/\s+/g, " ").trim().slice(0, n);

const TIME_TEXT = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$|^LIVE$/i;
const AGO = /\bago$|^streamed|^premiered|^live$|watching/i;

/** The older renderers: videoRenderer (results), compactVideoRenderer, gridVideoRenderer, playlistVideoRenderer. */
function fromRenderer(r: Record<string, unknown>): YtVideo {
  let length = text(r.lengthText);
  if (!length) {
    for (const o of arr(r.thumbnailOverlays)) {
      const t = text(rec(rec(o).thumbnailOverlayTimeStatusRenderer).text);
      if (t) { length = t; break; }
    }
  }
  const views = cap(text(r.viewCountText) || text(r.shortViewCountText), 40);
  return {
    id: str(r.videoId),
    title: cap(text(r.title), 200),
    channel: cap(text(r.ownerText) || text(r.longBylineText) || text(r.shortBylineText), 100),
    length: cap(length || (/watching/i.test(views) ? "LIVE" : ""), 12),
    views,
    published: cap(text(r.publishedTimeText), 40),
  };
}

/** The newer lockupViewModel (watch-page suggestions, channel videos). Views read "444K" with no unit. */
function fromLockup(l: Record<string, unknown>): YtVideo | null {
  const type = str(l.contentType);
  if (type && !/VIDEO/.test(type)) return null; // playlists, mixes, channels
  const meta = rec(rec(l.metadata).lockupMetadataViewModel);
  const title = cap(text(meta.title), 200);
  let id = str(l.contentId);
  if (!VIDEO_ID.test(id)) {
    const m = /\/vi\/([\w-]{11})\//.exec(JSON.stringify(rec(l.contentImage)).slice(0, 6000));
    id = m ? m[1] : "";
  }
  const cells = arr(rec(rec(meta.metadata).contentMetadataViewModel).metadataRows).map((r) => arr(rec(r).metadataParts).map(rec));
  // A channel's own list puts a bare count ("10M") first, marked only by a play icon.
  const played = cells.flat().find((p) => str(rec(p.leadingIcon).name).startsWith("PLAY"));
  const rows = cells.map((r) => r.map((p) => cap(text(p.text), 60)).filter(Boolean));
  const first = rows[0] ?? [];
  const parts = rows.flat();
  const published = parts.find((p) => /\bago$|^streamed|^premiered/i.test(p)) ?? "";
  const views = parts.find((p) => /view|watching/i.test(p)) ?? (cap(text(played?.text), 40) || undefined) ?? parts.find((p, i) => i > 0 && !AGO.test(p) && /^[\d.,]+\s?[KMB]?$/i.test(p)) ?? "";
  const channel = first.length && !/view|watching|\bago$/i.test(first[0]) && !/^[\d.,]+\s?[KMB]?$/i.test(first[0]) ? first[0] : "";
  let length = "";
  for (const o of arr(rec(rec(rec(l.contentImage).thumbnailViewModel)).overlays)) {
    for (const b of arr(rec(rec(o).thumbnailBottomOverlayViewModel).badges)) {
      const t = str(rec(rec(b).thumbnailBadgeViewModel).text);
      if (TIME_TEXT.test(t)) { length = t; break; }
    }
    if (length) break;
  }
  return { id, title, channel: cap(channel, 100), length: length || (/watching/i.test(views) ? "LIVE" : ""), views, published };
}

const OLD_KEYS = ["videoRenderer", "compactVideoRenderer", "gridVideoRenderer", "playlistVideoRenderer"] as const;

/** Every video found in a parsed ytInitialData, in page order, de-duplicated, capped. Shorts and ads are skipped. */
export function videosFromData(data: unknown, max = 24, skipId = ""): YtVideo[] {
  const out: YtVideo[] = [];
  const seen = new Set<string>(skipId ? [skipId] : []);
  const add = (v: YtVideo | null) => {
    if (!v || !VIDEO_ID.test(v.id) || !v.title || seen.has(v.id)) return;
    seen.add(v.id);
    out.push(v);
  };
  const walk = (n: unknown, depth: number): void => {
    if (out.length >= max || depth > 18 || !n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x, depth + 1); return; }
    const o = n as Record<string, unknown>;
    for (const k of OLD_KEYS) if (o[k] && typeof o[k] === "object") add(fromRenderer(rec(o[k])));
    if (o.lockupViewModel && typeof o.lockupViewModel === "object") add(fromLockup(rec(o.lockupViewModel)));
    for (const k of Object.keys(o)) {
      if ((OLD_KEYS as readonly string[]).includes(k) || k === "lockupViewModel") continue;
      walk(o[k], depth + 1);
    }
  };
  walk(data, 0);
  return out;
}

export const videosFromHtml = (html: string, max = 24, skipId = ""): YtVideo[] => videosFromData(embeddedJson(html, "ytInitialData"), max, skipId);

const AVATAR_HOST = /^https:\/\/[\w.-]+\.(?:ggpht|googleusercontent)\.com\//;

export interface YtChannelHead { title: string; description: string; avatar: string; id: string }

export function channelHeadFromData(data: unknown): YtChannelHead {
  const m = rec(rec(rec(data).metadata).channelMetadataRenderer);
  const avatar = str(rec(arr(rec(m.avatar).thumbnails)[0]).url);
  return { title: cap(str(m.title), 120), description: str(m.description).replace(/\r/g, "").trim().slice(0, 1200), avatar: AVATAR_HOST.test(avatar) ? avatar : "", id: str(m.externalId) };
}

export function playlistTitleFromData(data: unknown): string {
  return cap(str(rec(rec(rec(data).metadata).playlistMetadataRenderer).title), 160);
}

/* ── can it play here? ──────────────────────────────────────────────────── */

export interface Playability { ok: boolean; embeddable: boolean | null; status: string; reason: string }

/** The player response's own verdict (status OK, playableInEmbed). */
export function playabilityOf(playerResponse: unknown): Playability {
  const p = rec(rec(playerResponse).playabilityStatus);
  const reason = str(p.reason) || text(rec(rec(p.errorScreen).playerErrorMessageRenderer).reason);
  return { ok: str(p.status) === "OK", embeddable: typeof p.playableInEmbed === "boolean" ? p.playableInEmbed : null, status: str(p.status), reason: cap(reason, 200) };
}

export type EmbedProblem = "" | "no-embed" | "gone" | "unavailable";
export interface EmbedVerdict { embeddable: boolean | null; problem: EmbedProblem; message: string }

/** oEmbed answers 200 for a video that may be embedded, 401 when the owner turned embedding off,
 *  404 for private or removed ones. Combined with the player response's own flags. */
export function decideEmbed(oembedStatus: number, play: Playability | null): EmbedVerdict {
  if (oembedStatus === 401 || oembedStatus === 403) return { embeddable: false, problem: "no-embed", message: "The owner of this video does not allow it to play outside YouTube." };
  if (oembedStatus === 404) return { embeddable: false, problem: "gone", message: "This video is private, removed or does not exist." };
  if (play && !play.ok && play.status && play.status !== "OK") {
    const gone = /UNPLAYABLE|ERROR|LOGIN_REQUIRED|AGE|CONTENT_CHECK/.test(play.status);
    return { embeddable: false, problem: gone ? "unavailable" : "gone", message: play.reason || "YouTube says this video cannot be played here." };
  }
  if (play?.embeddable === false) return { embeddable: false, problem: "no-embed", message: "The owner of this video does not allow it to play outside YouTube." };
  if (oembedStatus === 200 || play?.embeddable === true) return { embeddable: true, problem: "", message: "" };
  return { embeddable: null, problem: "", message: "" };
}

/** What the embedded player reports with onError: 2 bad id, 5 player fault, 100 gone, 101 and 150 not allowed in embeds, 153 no referrer. */
export function embedErrorMessage(code: number): string {
  if (code === 101 || code === 150) return "The owner of this video does not allow it to play outside YouTube.";
  if (code === 100) return "This video is private, removed or does not exist.";
  if (code === 153) return "YouTube's player refused to start here (it needs the page address, and the browser withheld it).";
  return "YouTube's player could not play this video here.";
}

/* ── transcript ─────────────────────────────────────────────────────────── */

export interface YtCue { t: number; text: string }

/** webread's parseTimedText output ("[1:23] words" per line) as cues the view can seek with. */
export function cuesFromTranscript(transcript: string, max = 4000): YtCue[] {
  const out: YtCue[] = [];
  for (const line of transcript.split("\n")) {
    const m = /^\[(?:(\d+):)?(\d+):(\d{2})\] (.+)$/.exec(line);
    if (!m) continue;
    out.push({ t: Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), text: m[4].slice(0, 300) });
    if (out.length >= max) break;
  }
  return out;
}

/* ── what the client accepts back from /api/yt ──────────────────────────── */

export interface YtWatch {
  id: string; title: string; channel: string; channelPath: string; views: string; seconds: number; description: string;
  embeddable: boolean | null; embedProblem: EmbedProblem; embedMessage: string; cues: YtCue[]; transcriptWhy: string; related: YtVideo[];
}
export type YtResult =
  | { kind: "search"; q: string; videos: YtVideo[] }
  | { kind: "watch"; watch: YtWatch }
  | { kind: "channel"; path: string; title: string; description: string; avatar: string; videos: YtVideo[] }
  | { kind: "playlist"; list: string; title: string; videos: YtVideo[] };

const MAX_LIST = 48;

function readVideos(v: unknown): YtVideo[] {
  const out: YtVideo[] = [];
  for (const x of arr(v).slice(0, MAX_LIST)) {
    const r = rec(x);
    const id = str(r.id);
    if (!VIDEO_ID.test(id)) continue;
    out.push({ id, title: cap(str(r.title), 200), channel: cap(str(r.channel), 100), length: cap(str(r.length), 12), views: cap(str(r.views), 40), published: cap(str(r.published), 40) });
  }
  return out;
}

/** Validate a /api/yt answer. Null when it is not one: the view then shows the error panel. */
export function readYtResult(json: unknown): YtResult | null {
  const j = rec(json);
  const kind = str(j.kind);
  if (kind === "search") return { kind, q: cleanQuery(str(j.q)), videos: readVideos(j.videos) };
  if (kind === "playlist") return { kind, list: validListId(str(j.list)) ? str(j.list) : "", title: cap(str(j.title), 160), videos: readVideos(j.videos) };
  if (kind === "channel") {
    const avatar = str(j.avatar);
    return { kind, path: validChannelPath(str(j.path)) ? str(j.path) : "", title: cap(str(j.title), 120), description: str(j.description).slice(0, 1200), avatar: AVATAR_HOST.test(avatar) ? avatar : "", videos: readVideos(j.videos) };
  }
  if (kind === "watch") {
    const w = rec(j.watch);
    const id = str(w.id);
    if (!VIDEO_ID.test(id)) return null;
    const problem = (["", "no-embed", "gone", "unavailable"] as const).find((p) => p === str(w.embedProblem)) ?? "";
    const cues: YtCue[] = [];
    for (const c of arr(w.cues).slice(0, 4000)) {
      const r = rec(c);
      if (typeof r.t === "number" && Number.isFinite(r.t) && typeof r.text === "string") cues.push({ t: Math.max(0, Math.floor(r.t)), text: r.text.slice(0, 300) });
    }
    const path = str(w.channelPath);
    return {
      kind,
      watch: {
        id, title: cap(str(w.title), 200), channel: cap(str(w.channel), 100), channelPath: validChannelPath(path) ? path : "", views: cap(str(w.views), 40),
        seconds: typeof w.seconds === "number" && Number.isFinite(w.seconds) ? Math.max(0, Math.floor(w.seconds)) : 0,
        description: str(w.description).slice(0, 3000), embeddable: typeof w.embeddable === "boolean" ? w.embeddable : null, embedProblem: problem,
        embedMessage: cap(str(w.embedMessage), 200), cues, transcriptWhy: cap(str(w.transcriptWhy), 200), related: readVideos(w.related),
      },
    };
  }
  return null;
}
