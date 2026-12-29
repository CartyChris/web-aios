/* ────────────────────────────────────────────────────────────────────────────
   The page side of the bridge: reading a pairing link, and sending local-model
   traffic through the bridge instead of straight at localhost.

   The bridge prints a link like
     https://web-aios.vercel.app/#bridge=http%3A%2F%2F127.0.0.1%3A8787&token=<hex>
   The token rides in the #fragment, which browsers never send to a server. This
   page reads it once, keeps it, and removes it from the address bar.

   Local models (Ollama on 11434, LM Studio on 1234) refuse a web page that is not
   on their CORS allowlist. Through the bridge they are on the person's own machine
   again, so a request to the default local URL is rewritten to the bridge's
   /ollama or /lmstudio passthrough. A base URL the person changed is left alone.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

export interface Pairing { base: string; token: string }

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** Only a bridge on this machine: http on 127.0.0.1 / localhost / [::1], any port. */
export function normaliseBridgeBase(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.includes("://") ? raw : `http://${raw}`); } catch { return null; }
  if (u.protocol !== "http:") return null;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return null;
  if (u.pathname !== "/" || u.search || u.hash || u.username || u.password) return null;
  return `http://${u.hostname}${u.port ? `:${u.port}` : ""}`;
}

/** Reads `#bridge=...&token=...` (in either order). Anything else is not a pairing. */
export function parsePairingHash(hash: string): Pairing | null {
  const h = hash.replace(/^#/, "");
  if (!h.includes("bridge=") || !h.includes("token=")) return null;
  const q = new URLSearchParams(h);
  const base = normaliseBridgeBase(q.get("bridge") ?? "");
  const token = q.get("token") ?? "";
  if (!base || !TOKEN_RE.test(token)) return null;
  return { base, token };
}

/** What a pairing link does to the pairing already saved. Any website can link here with one, so
 *  a saved pairing is only replaced by a bridge that has answered to the new token ("check"),
 *  and one at another address is most likely another computer, so the person decides ("ask").
 *  A restarted bridge comes back at the same address with a new token and needs no question. */
export function pairingStep(saved: Pairing, next: Pairing): "pair" | "check" | "ask" {
  if (!saved.base || !saved.token || (saved.base === next.base && saved.token === next.token)) return "pair";
  return saved.base === next.base ? "check" : "ask";
}

/** The hash with the pairing removed, so a reload or a shared link does not carry the token. */
export function stripPairing(hash: string): string {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  q.delete("bridge"); q.delete("token");
  const rest = q.toString();
  return rest ? `#${rest}` : "";
}

const LOCAL_ROUTES: Record<string, { port: string; prefix: string }> = {
  ollama: { port: "11434", prefix: "/ollama" },
  lmstudio: { port: "1234", prefix: "/lmstudio" },
};

/** Whether this provider's base URL is the stock local one the bridge can stand in for. */
export function bridgeRouteFor(providerId: string, baseUrl: string): string | null {
  const r = LOCAL_ROUTES[providerId];
  if (!r) return null;
  let u: URL;
  try { u = new URL(baseUrl); } catch { return null; }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) || u.port !== r.port) return null;
  return r.prefix;
}

/** http://localhost:11434/v1/chat/completions -> http://127.0.0.1:8787/ollama/v1/chat/completions */
export function rewriteThroughBridge(url: string, bridgeBase: string, prefix: string): string {
  const u = new URL(url);
  return `${bridgeBase.replace(/\/+$/, "")}${prefix}${u.pathname}${u.search}`;
}
