/* Rules for the server routes that relay somebody else's bytes, or spend a key.

   PURE: header values in, a verdict or header values out. No `@/`, no I/O.

   Every /api route shares the OS's own origin, and the OS's saved API keys live in that origin's
   localStorage. So a relayed body must never be able to run there, and another website must never
   be able to make a visitor's browser call a route that relays or pays. */

/** A relayed document gets no scripts and an opaque origin, whatever it says it is. */
export const INERT_CSP = "sandbox; default-src 'none'";

/** Types that cannot run anything when opened directly. SVG, XML and HTML are deliberately absent. */
export const INERT_TYPES: readonly string[] = [
  "application/json", "text/plain",
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon",
];

const essence = (type: string | null | undefined): string => (type ?? "").split(";")[0].trim().toLowerCase();

/** The content type to answer with: the upstream one when it is on the list, else plain text.
 *  It is rebuilt rather than copied, because a browser reads "text/plain, text/html" as HTML. */
export function relayedType(upstream: string | null | undefined, allowed: readonly string[] = INERT_TYPES): string {
  const t = essence(upstream);
  if (!allowed.includes(t)) return "text/plain; charset=utf-8";
  const charset = /;\s*charset\s*=\s*"?([\w-]{1,40})"?\s*(?:;|$)/i.exec(upstream ?? "")?.[1];
  return charset ? `${t}; charset=${charset}` : t;
}

interface HeaderBag { get(name: string): string | null }

/** True when a browser says this request came from a page of this same site. Sec-Fetch-Site is
 *  set by the browser and no page can change it; Origin is the fallback for browsers without it,
 *  judged against the Host the request was sent to (or the one a proxy in front forwarded). A
 *  request with neither is not a page of ours. */
export function isSameOrigin(headers: HeaderBag): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = headers.get("origin");
  if (!origin || origin === "null") return false;
  let host: string;
  try { host = new URL(origin).host; } catch { return false; }
  return host === headers.get("host") || host === headers.get("x-forwarded-host");
}

/** Why a POST must be refused, or null when the OS's own page sent it as JSON. Requiring
 *  application/json means another website would need a preflight, which these routes never
 *  answer; a form post or a no-cors fetch can only send text or form types. */
export function refusePost(headers: HeaderBag): { status: 403 | 415; error: string } | null {
  if (!isSameOrigin(headers)) return { status: 403, error: "This endpoint only answers requests from this site." };
  if (essence(headers.get("content-type")) !== "application/json") return { status: 415, error: "Send application/json." };
  return null;
}
