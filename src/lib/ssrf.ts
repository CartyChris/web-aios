import { isIP } from "node:net";

/* The address rules behind every route that fetches a URL a person or an agent chose
   (/api/proxy, /api/web, /api/read, the MCP relay). PURE: no DNS, no network, no clock.
   The DNS lookup and the fetch are injected (see assertPublicWith and followPublic), which is
   what lets the tests drive the whole gate, redirects included, with a fake resolver. */

type V4 = readonly [number, number, number, number];

const privateV4 = ([a, b, c]: readonly number[]): boolean => {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;            // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;  // carrier-grade NAT
  if (a === 192 && b === 0 && c === 0) return true;   // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true;                           // multicast / reserved
  return false;
};

/** Eight 16-bit groups, or null. Handles "::" and a dotted IPv4 tail (::ffff:1.2.3.4). */
function parseV6(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0];
  const dot = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (dot) {
    const q = dot.slice(2).map(Number);
    if (q.some((n) => n > 255)) return null;
    s = `${dot[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return out.length === 8 && !out.some(Number.isNaN) ? out : null;
}

function privateV6(g: number[]): boolean {
  const v4 = (hi: number, lo: number) => privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true;      // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true;                              // unique-local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true;                              // multicast
  // An IPv4 address wrapped in IPv6 is judged as that IPv4 address. The hex form
  // (::ffff:7f00:1, which is what a URL parser turns ::ffff:127.0.0.1 into) is the same
  // address, so both spellings must be unwrapped or one of them is a bypass of every rule above.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4(g[6], g[7]);  // IPv4-mapped
  if (g.slice(0, 6).every((x) => x === 0)) return v4(g[6], g[7]);                    // IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]); // NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;          // NAT64 for local use, 64:ff9b:1::/48
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true; // IPv4-translated ::ffff:0:0:0/96
  if (g[0] === 0x2002) return v4(g[1], g[2]);                               // 6to4 carries an IPv4 address
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true;       // Teredo (opaque), documentation
  return false;
}

/** True when an address must not be reachable through the proxy.
 *
 *  Split out of the route handler so it can be tested directly: this is the
 *  single check standing between a public deployment and a request to the
 *  cloud metadata endpoint, and it should fail loudly if anyone loosens it.
 *
 *  Anything unparseable returns true: the guard fails closed. */
export function isPrivateAddress(ip: string): boolean {
  if (!ip) return true;
  const kind = isIP(ip);
  if (kind === 6) {
    const g = parseV6(ip);
    return g ? privateV6(g) : true;
  }
  if (kind !== 4) return true; // not an address we can reason about
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  return privateV4(p as unknown as V4);
}

/* ── The URL gate ─────────────────────────────────────────────────────── */

export const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal", "metadata.goog", "instance-data"]);

export type UrlVerdict = { ok: true; url: URL; host: string; literal: boolean } | { ok: false; reason: string };

/** Everything that can be decided from the text of a URL alone. new URL() has already turned
 *  decimal (2130706433), hex (0x7f000001), octal (0177.0.0.1) and short (127.1) spellings into
 *  dotted quads, and [::ffff:127.0.0.1] into [::ffff:7f00:1], so they reach isPrivateAddress
 *  in their one canonical form. */
export function judgeUrl(rawUrl: string): UrlVerdict {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: "Not a valid URL." }; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "Only http and https are allowed." };
  if (url.username || url.password) return { ok: false, reason: "Addresses with a user name or password are not allowed." };
  // A trailing dot is the same host ("localhost." resolves like "localhost").
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    return { ok: false, reason: "That host is not reachable through the proxy." };
  }
  const literal = isIP(host) !== 0;
  if (literal && isPrivateAddress(host)) return { ok: false, reason: "That address range is not reachable through the proxy." };
  return { ok: true, url, host, literal };
}

/** Why a set of resolved addresses is not acceptable, or null when every one is public. */
export function judgeAddresses(addrs: readonly string[]): string | null {
  if (!addrs.length) return "Could not resolve that host.";
  if (addrs.some((a) => isPrivateAddress(a))) return "That host resolves to a private address.";
  return null;
}

/** The whole gate with the resolver injected: judge the text, then judge every address the name
 *  resolves to. A hostname can resolve to anything, so the name alone proves nothing. */
export async function assertPublicWith(rawUrl: string, resolve: (host: string) => Promise<string[]>): Promise<URL> {
  const v = judgeUrl(rawUrl);
  if (!v.ok) throw new Error(v.reason);
  if (v.literal) return v.url;
  let addrs: string[];
  try { addrs = await resolve(v.host); } catch { throw new Error("Could not resolve that host."); }
  const bad = judgeAddresses(addrs);
  if (bad) throw new Error(bad);
  return v.url;
}

export interface HopResponse { status: number; headers: { get(name: string): string | null } }

/** Fetch with the gate on EVERY hop. Redirects are followed by hand, so a public page that
 *  redirects to 169.254.169.254 or localhost is refused at the hop that names it. */
export async function followPublic<R extends HopResponse>(
  target: string,
  deps: { assert: (url: string) => Promise<URL>; fetchOne: (url: URL) => Promise<R>; maxRedirects?: number },
): Promise<{ res: R; finalUrl: string }> {
  let current = target;
  for (let hop = 0; hop <= (deps.maxRedirects ?? 4); hop++) {
    const url = await deps.assert(current);
    const res = await deps.fetchOne(url);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect without a location.");
      current = new URL(loc, url).toString();
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error("Too many redirects.");
}
