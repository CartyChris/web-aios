/* The order web_read tries things in, and what it says when none of them gave the content.

   This server first (free, no key); when that is refused or gives a script-built shell, the
   person's own computer through the bridge, which has a home address. The transports are handed
   in (kernel/webtools.ts), so this runs in Node against stubs.

   PURE: no DOM, no clock, no `@/`. */

import { mediaEmbedFor } from "./media-embed";
import { readFetched, type Fetched } from "./webread";
import { youtubeListPlan } from "./youtube-read";

/** What /api/read answers. `weak` belongs to searches (see runSearch). */
export interface ReadAnswer { text?: string; error?: string; thin?: boolean; weak?: boolean; status?: number }

export interface ReadDeps {
  server(params: Record<string, string>): Promise<ReadAnswer>;
  bridgeUp(): boolean;
  /** The address as the person's computer got it. Throws when the computer could not ask. */
  computer(url: string): Promise<Fetched>;
  /** A YouTube video with its transcript through the person's computer, or null. */
  video(id: string, maxChars: number): Promise<string | null>;
}

const THROUGH = "your computer";

export async function readWeb(target: string, opts: { maxChars: number; links: boolean }, deps: ReadDeps): Promise<string> {
  const { maxChars, links } = opts;
  const a = await deps.server({ kind: "page", url: target, max: String(maxChars), links: links ? "1" : "0" });
  if (a.text && !a.thin) return a.text;
  const status = a.status ?? 0;
  const gone = status === 404 || status === 410;
  const failed = a.text || `Could not read ${target}: ${a.error ?? "refused"}.`;
  if (!deps.bridgeUp()) {
    if (!a.text) return `${failed} Connecting your computer in Bridge often fixes this.`;
    if (gone) return `${failed}\n\n(Check the address, or find the page with web_search.)`;
    // A YouTube list or video that came back empty has already said what happened.
    const youtube = !!youtubeListPlan(target) || mediaEmbedFor(target)?.provider === "youtube";
    if (youtube && status < 400) return `${failed}\n\n(Connect your computer in Bridge to try from your own address, or use web_open to look at it.)`;
    if (status >= 400 || /^Bot check/.test(a.text)) return `${failed}\n\n(Connect your computer in Bridge: a home address is often let through. Or use web_open to look at it.)`;
    return `${failed}\n\n(This page builds itself with scripts, so little text was available. Connect your computer in Bridge for a fuller read, or use web_open to look at it.)`;
  }
  let why: string;
  try {
    const yt = mediaEmbedFor(target)?.provider === "youtube" ? /(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/.exec(target)?.[1] : undefined;
    if (yt) { const t = await deps.video(yt, maxChars); if (t) return t; }
    const list = youtubeListPlan(target);
    const got = await deps.computer(list?.url ?? target);
    const r = list ? list.finish(got, maxChars, THROUGH) : readFetched(got, maxChars, links, THROUGH);
    // Nothing at all from the server: what the computer got is the answer, warts and all.
    if (!r.thin || !a.text) return r.text;
    why = got.status >= 400 ? `it got HTTP ${got.status}` : "it did not get the content either";
  } catch (e) { why = e instanceof Error ? e.message : String(e); }
  return `${failed}\n\n(Your computer was also tried: ${why.replace(/\.$/, "")}. ${gone ? "Check the address, or find the page with web_search." : "Use web_open to look at it, or open it in the Browser's cloud mode."})`;
}
