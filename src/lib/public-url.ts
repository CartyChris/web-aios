import { lookup } from "node:dns/promises";
import { assertPublicWith, BLOCKED_HOSTS } from "./ssrf";

/* Server-only. The one SSRF gate shared by every route that fetches a URL a
   user typed: /api/proxy (reader text, raw bytes, framing check), /api/web
   (the rewriting proxy behind the Browser's Web mode) and /api/read (what agents read).
   The rules themselves are pure and live in ./ssrf (tested there with a fake resolver);
   this file only supplies the real DNS lookup.

   The address is judged after DNS resolution, not by hostname, because a
   hostname can resolve to anything; callers that follow redirects must call
   this again on every hop (followPublic does). */

export { BLOCKED_HOSTS };

export const assertPublic = (rawUrl: string): Promise<URL> =>
  assertPublicWith(rawUrl, async (host) => (await lookup(host, { all: true })).map((a) => a.address));
