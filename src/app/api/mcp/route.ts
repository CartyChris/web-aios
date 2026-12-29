import { NextRequest } from "next/server";
import { assertPublic } from "@/lib/public-url";
import { pinnedFetch } from "@/lib/server-guard";
import { readCapped } from "@/lib/read-capped";
import { INERT_CSP, refusePost, relayedType } from "@/lib/relay-guard";
import { limited } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 120;

/* ────────────────────────────────────────────────────────────────────────────
   MCP relay for public servers.

   A browser cannot POST to most MCP servers directly: they are written for
   agents, not pages, so they set no CORS headers and the request never leaves.
   This forwards one JSON-RPC message on the client's behalf.

   It applies the same SSRF rule as /api/proxy, and for the same reason: a
   relay that will fetch any URL a caller names is a hole straight into the
   deployment's private network and cloud metadata. A *localhost* MCP server —
   Godot, Unity, Blender — is therefore refused here by design, and the client
   calls those directly from the browser instead, where localhost means the
   user's own machine rather than ours.
   ──────────────────────────────────────────────────────────────────────────── */

const ALLOWED_HEADERS = new Set([
  "content-type", "accept", "authorization", "mcp-session-id", "mcp-protocol-version", "last-event-id",
]);

const MAX_REPLY_BYTES = 4 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const slow = limited(req.headers, "read");
  if (slow) return slow;
  const refused = refusePost(req.headers);
  if (refused) return json({ error: refused.error }, refused.status);
  let body: { url?: string; headers?: Record<string, string>; body?: string };
  try { body = await req.json(); } catch { return json({ error: "Malformed JSON body." }, 400); }

  const raw = body.url?.trim();
  if (!raw) return json({ error: "url is required." }, 400);

  let target: URL;
  try { target = new URL(raw); } catch { return json({ error: "That is not a valid URL." }, 400); }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return json({ error: "Only http and https are relayed." }, 400);
  }

  // Judge the resolved address, not the hostname — a name can resolve wherever
  // its owner likes, including 127.0.0.1.
  try {
    await assertPublic(target.href);
  } catch (e) {
    if (e instanceof Error && /could not resolve/i.test(e.message)) return json({ error: `Could not resolve ${target.hostname}.` }, 400);
    return json(
      { error: "That address is private to the server. A localhost MCP server is reached directly from your browser instead — turn the relay off for it." },
      403,
    );
  }

  const headers = new Headers();
  for (const [k, v] of Object.entries(body.headers ?? {})) {
    if (ALLOWED_HEADERS.has(k.toLowerCase())) headers.set(k, v);
  }
  headers.set("content-type", "application/json");

  let upstream: Response;
  try {
    upstream = await pinnedFetch(target, {
      method: "POST",
      headers,
      body: body.body ?? "{}",
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "The MCP server could not be reached." }, 502);
  }

  // A redirect would escape the check above, so none is followed or passed on.
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => {});
    return json({ error: "The MCP server answered with a redirect, which is not followed." }, 502);
  }
  // A cut-off JSON or event stream is worse than none, so past the cap the answer is an error.
  let bytes: Uint8Array<ArrayBuffer> | null;
  try { bytes = await readCapped(upstream.body, MAX_REPLY_BYTES); } catch (e) {
    return json({ error: e instanceof Error ? e.message : "The MCP server's reply broke off." }, 502);
  }
  if (!bytes) return json({ error: "The MCP server's reply is larger than 4 MB." }, 502);
  const text = new TextDecoder().decode(bytes);
  // Only the two types an MCP server speaks are passed through, and neither may run anything.
  const out = new Headers({
    "content-type": relayedType(upstream.headers.get("content-type") ?? "application/json", ["application/json", "text/event-stream"]),
    "content-security-policy": INERT_CSP,
    "x-content-type-options": "nosniff",
  });
  // The session id is how every later call is routed, so it must survive the hop.
  const session = upstream.headers.get("mcp-session-id");
  if (session) out.set("mcp-session-id", session);
  return new Response(text, { status: upstream.status, headers: out });
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}
