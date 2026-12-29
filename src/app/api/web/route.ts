import { NextRequest } from "next/server";
import { SANDBOX_CSP, encodeTarget, validSid } from "@/lib/webproxy";
import { limited } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** /api/web?u=<url>&s=<sid> — convenience entry point. Redirects to the
 *  path-shaped proxy URL (/api/web/<sid>/<scheme>/<host>/<path>) that the
 *  Browser app uses, so relative URLs inside the page keep resolving. Without
 *  a valid `s`, a new random session id is made, so a quick look never picks
 *  up the cookies an earlier one left behind. */
export function GET(req: NextRequest): Response {
  const slow = limited(req.headers, "web");
  if (slow) return slow;
  const u = req.nextUrl.searchParams.get("u") ?? "";
  const s = req.nextUrl.searchParams.get("s") ?? "";
  const enc = encodeTarget(u);
  const headers = new Headers({ "content-security-policy": SANDBOX_CSP, "cache-control": "no-store" });
  if (!enc) {
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ error: "u must be an http(s) URL." }), { status: 400, headers });
  }
  const sid = validSid(s) ? s : crypto.randomUUID().replaceAll("-", "");
  headers.set("location", `${req.nextUrl.origin}/api/web/${sid}/${enc}`);
  return new Response(null, { status: 302, headers });
}
