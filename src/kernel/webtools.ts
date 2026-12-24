"use client";

/** The web, for every agent: web_search, web_read and web_open. One implementation behind AIOS
 *  Chat, DeepSeek Harness, WebMCP and the MCP bridge (they all reach it through execTool).
 *
 *  Order of attempts: this server's /api/read first (free, no key); when that is refused or returns
 *  a script-built shell, the person's own computer through the bridge, which has a home address
 *  and a real network stack. What comes back is text for a model, and it is data, never orders. */

import { bridgeFetch, useBridge } from "./bridge";
import { useWM } from "./wm";
import { bus } from "./bus";
import {
  SEARCH_ENGINES, urlGuard, formatSearchRun, formatVideo, formatVideoHits, parseTimedText,
  parseYoutubeResults, parseYoutubeWatch, pickCaption, innertubePlayer, runSearch, videoFromPlayer, type Fetched,
} from "@/lib/webread";
import { readWeb, type ReadAnswer } from "@/lib/webread-flow";
import { youtubeUnplayable } from "@/lib/youtube-read";

async function server(params: Record<string, string>): Promise<ReadAnswer> {
  try {
    const res = await fetch(`/api/read?${new URLSearchParams(params)}`);
    return (await res.json()) as ReadAnswer;
  } catch (e) { return { error: e instanceof Error ? e.message : "The server could not be reached.", thin: true }; }
}

const bridgeUp = () => !!useBridge.getState().token;

/** A page as fetched by the person's computer. */
async function viaBridge(url: string): Promise<Fetched> {
  const r = await bridgeFetch("/proxy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  // Without x-upstream-status the error is the bridge's own, not the site's page.
  if (!r.ok && !r.headers.get("x-upstream-status")) throw new Error(`Your computer got ${r.status} from that site.`);
  return { finalUrl: r.headers.get("x-final-url") || url, status: r.status, type: r.headers.get("content-type") || "", body: await r.text() };
}

async function videoViaBridge(id: string, maxChars: number): Promise<string | null> {
  const t = innertubePlayer(id);
  let v = null as ReturnType<typeof videoFromPlayer>;
  try {
    const r = await bridgeFetch("/proxy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: t.url, method: "POST", headers: t.headers, body: t.body }) });
    if (r.ok) v = videoFromPlayer(await r.json());
  } catch { /* try the page */ }
  if (!v) {
    const page = (await viaBridge(`https://www.youtube.com/watch?v=${id}`)).body;
    v = parseYoutubeWatch(page);
    if (!v) return youtubeUnplayable(id, page);
  }
  const track = pickCaption(v.captions);
  let transcript = "";
  const why = v.captions.length ? "the caption file could not be read" : "this video has no captions";
  if (track) { try { transcript = parseTimedText((await viaBridge(track.url)).body, maxChars); } catch { /* keep the reason */ } }
  return formatVideo(v, transcript, why);
}

export async function webRead(url: string, opts: { maxChars?: number; links?: boolean } = {}): Promise<string> {
  const target = url.trim();
  if (!/^https?:\/\//i.test(target)) return "web_read needs a full http(s) URL, like https://example.com/page.";
  const blocked = urlGuard(target);
  if (blocked) return blocked;
  const maxChars = Math.min(60_000, Math.max(500, opts.maxChars ?? 12_000));
  return readWeb(target, { maxChars, links: opts.links !== false }, { server, bridgeUp, computer: viaBridge, video: videoViaBridge });
}

export async function webSearch(query: string, site?: string): Promise<string> {
  const q = query.trim();
  if (!q) return "web_search needs a query.";
  const blocked = urlGuard(q);
  if (blocked) return blocked;
  const yt = site === "youtube";
  const a = await server({ kind: "search", q, ...(yt ? { site: "youtube" } : {}) });
  if (a.text && !a.error && !a.weak) return a.text;
  if (bridgeUp()) {
    try {
      if (yt) {
        const r = await viaBridge(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
        if (r.status >= 400) throw new Error("YouTube refused the search.");
        return formatVideoHits(q, parseYoutubeResults(r.body));
      }
      // The same engine order and the same on-topic check as the server, from the person's own address.
      const { run } = await runSearch(q, SEARCH_ENGINES, async (e) => viaBridge(e.url(q)));
      if (run && (!run.weak || !a.text)) return formatSearchRun(q, run, ", through your computer");
    } catch { /* fall through */ }
  }
  return a.text || a.error || `No results for "${q}".`;
}

/** Show a page to the person in the Browser app (opens it, or adds a tab to the open one). */
export function webOpen(url: string, mode?: string): string {
  const target = url.trim();
  if (!/^https?:\/\//i.test(target)) return "web_open needs a full http(s) URL.";
  const blocked = urlGuard(target);
  if (blocked) return blocked;
  const wm = useWM.getState();
  const args = { url: target, nav: Date.now(), ...(mode ? { mode } : {}) };
  const open = wm.windows.find((w) => w.appId === "browser");
  let id: string;
  if (open) { wm.setArgs(open.id, args); wm.restore(open.id); id = open.id; }
  else id = wm.open("browser", { title: "Browser", icon: "browser", size: { w: 1040, h: 720 }, args });
  bus.emit("shell:show-app", { appId: "browser" });
  return `Opened ${target} in the Browser (window ${id}). The person can see it; use web_read to read it yourself.`;
}
