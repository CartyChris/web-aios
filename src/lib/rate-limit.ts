/* How many requests one address may make to a group of routes each minute.

   No `@/`, no I/O. Counts live in this server instance's memory, so they are approximate: Vercel
   may run several instances, and each keeps its own.
   ponytail: per-instance counts; a Vercel Firewall rule is the exact version. */

const WINDOW_MS = 60_000;
let windowStart = 0;
const counts = new Map<string, number>();

interface HeaderBag { get(name: string): string | null }

/** The caller's address. Vercel overwrites x-forwarded-for, so a caller cannot choose it there.
 *  One IPv6 customer holds a whole /64, so only its first four groups count. */
export function callerOf(headers: HeaderBag): string {
  const ip = (headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  // "::" stands for as many zero groups as are missing.
  const [head, tail] = ip.split("::").map((h) => (h ? h.split(":") : []));
  return [...head, ...(tail ? Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0") : []), ...(tail ?? [])].slice(0, 4).join(":");
}

/** Seconds to wait when this caller is over `perMinute` for `group`, or 0 to let it through. */
export function overLimit(caller: string, group: string, perMinute: number, now: number): number {
  if (now - windowStart >= WINDOW_MS || now < windowStart) { windowStart = now; counts.clear(); }
  const key = `${group} ${caller}`;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  return n > perMinute ? Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000)) : 0;
}

/** Requests a minute. One web page can need hundreds of files; an AI call can cost money. */
const LIMITS = { web: 600, read: 240, ai: 120 } as const;

export const LIMIT_MESSAGE = "Too many requests from this address. Wait a minute and try again.";

/** Seconds to wait, or 0. Only the public deployment is limited; a copy on your own machine is not. */
export function mustWait(headers: HeaderBag, group: keyof typeof LIMITS): number {
  return process.env.VERCEL ? overLimit(callerOf(headers), group, LIMITS[group], Date.now()) : 0;
}

/** The 429 to answer with, or null to carry on. */
export function limited(headers: HeaderBag, group: keyof typeof LIMITS): Response | null {
  const wait = mustWait(headers, group);
  return wait ? Response.json({ error: LIMIT_MESSAGE }, { status: 429, headers: { "retry-after": String(wait), "cache-control": "no-store" } }) : null;
}
