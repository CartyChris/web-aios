/* Is the page in the frame showing anything? The pure half of the Browser's blank, blocked and
   bot-checked page panel.

   A proxied page is measured by the shim the proxy injects (src/lib/webproxy.ts): it reports the
   amount of text, the images and links, the first words, and the HTTP status the proxy saw, by
   postMessage. This module validates that message (the page is hostile: every field is clamped
   and typed), decides from it whether the person is looking at a working page, a blank one, an
   error page or a bot check, and picks what auto mode should try instead.

   PURE: no DOM, no clock (the age is passed in), no `@/`. */

export interface ShimMeasure { text: number; imgs: number; links: number; /** iframes, videos, canvases, embeds */ media: number; snippet: string }
export interface ShimReport { url: string; title: string; measure: ShimMeasure | null; status: number }

/** Below this much text and few images, after BLANK_AFTER_MS, a page counts as blank. */
export const MIN_TEXT = 40;
export const MIN_IMAGES = 2;
export const BLANK_AFTER_MS = 7000;
/** A frame that has not reported at all by now is not running the shim (a download, a script that died). */
export const SILENT_AFTER_MS = 12000;
/** A readable text version has at least this many characters. */
export const READABLE_TEXT = 300;

const num = (v: unknown, max = 1e9): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0);

/** The shim's postMessage, validated. Null when it is not one. `m` and `st` may be absent (an older shim). */
export function readShimReport(data: unknown): ShimReport | null {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== "object" || d.type !== "aios-web" || typeof d.url !== "string" || !/^https?:\/\//i.test(d.url)) return null;
  const m = d.m as Record<string, unknown> | null | undefined;
  const measure: ShimMeasure | null = m && typeof m === "object"
    ? { text: num(m.t), imgs: num(m.i, 100000), links: num(m.l, 100000), media: num(m.f, 100000), snippet: typeof m.s === "string" ? m.s.replace(/\s+/g, " ").trim().slice(0, 200) : "" }
    : null;
  return { url: d.url.slice(0, 4000), title: typeof d.title === "string" ? d.title.slice(0, 300) : "", measure, status: num(d.st, 999) };
}

/** Words a bot check or a block page uses, in a title or in the first lines of a page. */
export const BOT_PATTERN = new RegExp([
  "just a moment", "attention required", "access denied", "are you a (?:robot|human)", "captcha", "verify (?:that )?you(?:'re| are) (?:a )?human",
  "unusual traffic", "request blocked", "pardon our interruption", "blocked by network security", "max(?:imum)? challenge attempts",
  "checking your browser", "security check", "press (?:&|and) hold", "enable javascript and cookies", "automated queries", "bot detection", "access to this page has been denied",
].join("|"), "i");

/** A page whose own words say it needs scripts a proxy cannot run (x.com answers a plain fetch with only this). */
export const NEEDS_JS = /(?:enable|turn on|activate) javascript|javascript (?:is|has been|was) (?:not available|disabled|turned off|required)|requires? javascript|javascript (?:is )?required|you need to enable javascript/i;

const ERROR_TITLE = /^(?:error\s*)?[45]\d\d\b|\bnot found\b|\bforbidden\b|service unavailable|bad gateway|too many requests|proxy error/i;

export type ProblemKind = "bot-check" | "blank" | "error";
export interface Problem { kind: ProblemKind; headline: string; detail: string }
export type Assessment = { state: "loading" } | { state: "ok" } | { state: "problem"; problem: Problem };

export function problemFor(kind: ProblemKind, extra = ""): Problem {
  if (kind === "bot-check") return { kind, headline: "This site asked for a human check", detail: `The site took this server for a robot${extra ? ` (${extra})` : ""}. No proxy can pass that check, and none should try.` };
  if (kind === "error") return { kind, headline: "The site answered with an error", detail: extra ? `It said: ${extra}.` : "It sent an error page instead of the page." };
  return { kind, headline: "This page did not show anything", detail: extra || "It stayed blank, which usually means the site needs a real browser to build its page." };
}

export interface AssessInput {
  title: string;
  measure: ShimMeasure | null;
  status: number;
  /** Milliseconds since this navigation began. */
  ageMs: number;
  /** Has the shim reported at all? */
  reported: boolean;
}

export function assessPage(i: AssessInput): Assessment {
  if (!i.reported) return i.ageMs >= SILENT_AFTER_MS ? { state: "problem", problem: problemFor("blank", "The page never reported back, so it may not be a web page the frame can show.") } : { state: "loading" };
  const m = i.measure;
  if (!m) return { state: "ok" };
  if (BOT_PATTERN.test(i.title) || (m.text < 1500 && BOT_PATTERN.test(m.snippet))) return { state: "problem", problem: problemFor("bot-check", m.snippet.slice(0, 60) || i.title.slice(0, 60)) };
  if (i.status >= 400 && m.text < 800) {
    const bot = i.status === 403 || i.status === 429 || i.status === 503;
    return { state: "problem", problem: bot ? problemFor("bot-check", `HTTP ${i.status}`) : problemFor("error", `HTTP ${i.status}`) };
  }
  if (m.text < 1500 && NEEDS_JS.test(m.snippet)) return { state: "problem", problem: problemFor("blank", "The page says it needs JavaScript that this proxy cannot run, so only a real browser can show it.") };
  if (m.text < 800 && ERROR_TITLE.test(i.title)) return { state: "problem", problem: problemFor("error", i.title.slice(0, 80)) };
  if (m.text < MIN_TEXT && m.imgs < MIN_IMAGES && m.media === 0) return i.ageMs >= BLANK_AFTER_MS ? { state: "problem", problem: problemFor("blank") } : { state: "loading" };
  return { state: "ok" };
}

/** Is this fetched text a page worth showing in Reader instead? */
export function looksReadable(text: string, title = ""): boolean {
  const t = text.trim();
  return t.length >= READABLE_TEXT && !BOT_PATTERN.test(title) && !(t.length < 1500 && (BOT_PATTERN.test(t.slice(0, 400)) || NEEDS_JS.test(t.slice(0, 800))));
}

export type Fallback = "computer" | "reader" | "panel";

/** What auto mode tries when a page did not show, free options only (cloud costs money, so it is only ever offered).
 *  The person's own computer when connected; else the text version when it reads; else the panel. */
export function chooseFallback(o: { bridgeOnline: boolean; readerText: string | null; readerTitle?: string }): Fallback {
  if (o.bridgeOnline) return "computer";
  if (o.readerText !== null && looksReadable(o.readerText, o.readerTitle ?? "")) return "reader";
  return "panel";
}
