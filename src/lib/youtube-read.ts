/* What an agent reads at a YouTube address that is not one video: results, a channel, a playlist
   or the home page. Read as an ordinary page these are script-built shells whose only words are
   the footer, which came back as if it were the content. The videos are in the page's
   ytInitialData, so they are read from there (the parsers the Browser's own YouTube view uses).

   PURE: strings in, values out. No DOM, no clock, no `@/`. Used by /api/read and, through the
   person's computer, by kernel/webtools.ts. */

import { embeddedJson, formatVideoHits, parseYoutubeResults, statusLine, type Fetched, type PageAnswer } from "./webread";
import {
  channelHeadFromData, parseYoutubeUrl, playabilityOf, playlistTitleFromData, videosFromData, viewsLabel, watchUrl, youtubeUrlFor, type YtVideo,
} from "./youtube";

export interface ListPlan {
  /** The address to fetch: always on www.youtube.com, built from the validated parts of the one asked for. */
  url: string;
  finish(page: Fetched, maxChars: number, who?: string): PageAnswer;
}

const lines = (videos: YtVideo[]): string[] => videos.map((v, i) => {
  const facts = [v.views ? viewsLabel(v.views) : "", v.published].filter(Boolean).join(", ");
  return `${i + 1}. ${v.title}${v.channel ? ` - ${v.channel}` : ""}${v.length ? ` (${v.length})` : ""}${facts ? `, ${facts}` : ""}\n   ${watchUrl(v.id)}`;
});

/** How to read a YouTube list address, or null when it is not one (a video, or not YouTube). */
export function youtubeListPlan(target: string): ListPlan | null {
  const t = parseYoutubeUrl(target);
  if (!t || t.kind === "watch") return null;
  const tab = t.kind === "channel" && /\/streams\/?(?:[?#]|$)/.test(target) ? "streams" : "videos";
  const url = t.kind === "channel" ? `${youtubeUrlFor(t)}/${tab}` : youtubeUrlFor(t);
  return {
    url,
    finish(page, maxChars, who) {
      const answer = (title: string, body: string[], found: boolean): PageAnswer => {
        const lead = page.status >= 400 ? statusLine(page.status, false, who) : "";
        const text = [...(lead ? [lead, ""] : []), `URL: ${youtubeUrlFor(t)}`, ...body].join("\n");
        return { text: text.slice(0, maxChars), title, thin: !found || page.status >= 400, status: page.status };
      };
      const none = "No videos could be read from this YouTube page. Use web_search with site \"youtube\" to find videos, or web_open to show the page.";
      const data = embeddedJson(page.body, "ytInitialData");
      if (t.kind === "home") {
        const videos = videosFromData(data, 24);
        return answer("YouTube", videos.length ? ["", "Videos (read one with web_read):", ...lines(videos)] : ["YouTube shows no videos on this page to a visitor who is not signed in. Use web_search with site \"youtube\", or read a channel, playlist or video address."], videos.length > 0);
      }
      if (t.kind === "search") {
        const hits = parseYoutubeResults(page.body);
        return answer(`${t.q} - YouTube`, [hits.length ? formatVideoHits(t.q, hits) : none], hits.length > 0);
      }
      if (t.kind === "playlist") {
        const name = playlistTitleFromData(data);
        const videos = videosFromData(data, 48);
        return answer(name, [...(name ? [`YouTube playlist: ${name}`] : []), "", ...(videos.length ? ["Videos (read one with web_read):", ...lines(videos)] : [none])], videos.length > 0);
      }
      const head = channelHeadFromData(data);
      const videos = videosFromData(data, 24);
      return answer(head.title, [
        ...(head.title ? [`YouTube channel: ${head.title}`] : []),
        ...(head.description ? ["", "Description:", head.description] : []),
        "", ...(videos.length ? [`Latest ${tab === "streams" ? "streams" : "videos"} (read one with web_read):`, ...lines(videos)] : [none]),
      ], videos.length > 0);
    },
  };
}

/** Why a watch page gave no video, in YouTube's own words, or null when it gave no verdict. */
export function youtubeUnplayable(id: string, watchPage: string): string | null {
  const p = playabilityOf(embeddedJson(watchPage, "ytInitialPlayerResponse"));
  if (!p.status || p.status === "OK") return null;
  return `URL: ${watchUrl(id)}\nYouTube did not return this video: ${p.reason || p.status}. It may be private or removed, or YouTube may be refusing this request.`;
}
