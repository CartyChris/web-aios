import { lookup } from "node:dns/promises";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { pipeline, Readable, type Transform } from "node:stream";
import { constants as zlib, createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isPrivateAddress } from "./ssrf";

/* Server-only. The chat and model-list relays accept a user-supplied base URL
   (a custom endpoint, a proxy), and fetch it from the deployment. Without a
   check, that is a request the deployment makes on anyone's behalf to any
   address it can reach, including its own metadata endpoint and localhost.
   The provider's built-in URL is trusted; anything else must be http(s) and
   resolve to a public address. Local providers are called from the browser,
   never through here, so this refuses nothing legitimate. */
export async function checkBaseUrl(candidate: string | undefined | null, builtin: string): Promise<string | null> {
  const raw = candidate?.trim();
  if (!raw || raw.replace(/\/+$/, "") === builtin.replace(/\/+$/, "")) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return "That base URL is not a valid URL."; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "Only http and https base URLs are relayed.";
  try {
    const { address } = await lookup(u.hostname);
    if (isPrivateAddress(address)) return "That base URL is private to the server. Local endpoints are called from your browser, not relayed.";
  } catch {
    return `Could not resolve ${u.hostname}.`;
  }
  return null;
}

/** The deployment's own key may only travel to the provider's built-in URL.
 *  A caller who picks the base URL must bring their own key: otherwise one
 *  anonymous request with baseUrl=https://attacker.example sends the env key
 *  there (confirmed by the review, reproduced against the real route). */
export function deploymentKeyAllowed(candidate: string | undefined | null, builtin: string): boolean {
  const raw = candidate?.trim();
  return !raw || raw.replace(/\/+$/, "") === builtin.replace(/\/+$/, "");
}

/** fetch() for caller-chosen URLs, pinned at connect time.
 *
 *  checkBaseUrl (or assertPublic) resolves the host and judges the address, but fetch then
 *  resolves it again, so a host with a zero TTL can answer "public" to the check and
 *  "127.0.0.1" to the connection (DNS rebinding). Here the check IS the connection's own
 *  lookup: every address the socket may use is judged, and a private one fails the request.
 *  Redirects are not followed (http never does); the caller sees the 3xx.
 *
 *  It otherwise does what fetch did for these callers: several Set-Cookie headers stay
 *  separate, string and binary bodies are sent with their length, and a compressed reply is
 *  decoded as it streams (with Content-Encoding and Content-Length removed).
 *
 *  `refuses` is the address rule; only tests pass another one, to reach a local server. */
export function pinnedFetch(input: string | URL, init: RequestInit = {}, refuses: (address: string) => boolean = isPrivateAddress): Promise<Response> {
  const u = new URL(String(input));
  if (u.protocol !== "https:" && u.protocol !== "http:") return Promise.reject(new Error("Only http and https are relayed."));
  // An IP literal is never looked up, so it is judged here.
  const literal = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) && refuses(literal)) return Promise.reject(new Error(`Refused: ${literal} is a private address.`));
  if (init.signal?.aborted) return Promise.reject(aborted(init.signal));

  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
  headers.accept ??= "*/*";
  headers["user-agent"] ??= "node";
  // A byte range of a compressed stream cannot be decoded, so a range is asked for as it is.
  headers["accept-encoding"] = headers.range ? "identity" : "gzip, br";
  const body = bytesOf(init.body);
  if (body) headers["content-length"] = String(body.byteLength);
  else if (method === "POST" || method === "PUT" || method === "PATCH") headers["content-length"] = "0";

  const secure = u.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  const repeatable = method === "GET" || method === "HEAD";

  const attempt = (retry: boolean): Promise<Response> => new Promise((resolve, reject) => {
    // Sockets are pooled only among requests made here, so every reused one passed the lookup
    // below. A request that must not be sent twice gets a fresh connection.
    let answered = false;
    const req = send(u, {
      method,
      headers,
      agent: repeatable ? (secure ? pooledHttps : pooledHttp) : false,
      lookup: (host: string, opts: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
        dnsLookup(host, { all: true }, (err, list) => {
          if (err) return cb(err, [], 4);
          const bad = list.find((a) => refuses(a.address));
          if (bad) return cb(new Error(`Refused: ${host} resolved to a private address (${bad.address}).`), [], 4);
          if (opts?.all) cb(null, list);
          else cb(null, list[0].address, list[0].family);
        });
      },
    }, (res) => {
      answered = true;
      // A throw here would be uncaught (status 999, a header with a bad byte), so it rejects instead.
      try {
        resolve(toResponse(res, method));
      } catch {
        res.destroy();
        reject(new Error(`The server sent a reply that cannot be relayed (status ${res.statusCode}).`));
      }
    });
    const onAbort = () => req.destroy(aborted(init.signal as AbortSignal));
    init.signal?.addEventListener("abort", onAbort, { once: true });
    req.on("upgrade", (_res, socket) => { socket.destroy(); reject(new Error("The server asked to switch protocols.")); });
    req.on("error", (e: NodeJS.ErrnoException) => {
      // The server may close an idle pooled connection just as it is reused.
      if (retry && !answered && repeatable && req.reusedSocket && e.code === "ECONNRESET") resolve(attempt(false));
      else reject(e);
    });
    if (body) req.write(body);
    req.end();
  });
  return attempt(true);
}

const pooledHttp = new HttpAgent({ keepAlive: true });
const pooledHttps = new HttpsAgent({ keepAlive: true });

const aborted = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : Object.assign(new Error("Aborted"), { name: "AbortError" });

function bytesOf(body: RequestInit["body"]): Buffer | null {
  if (body === undefined || body === null) return null;
  if (typeof body === "string" || body instanceof URLSearchParams) return Buffer.from(String(body));
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError("pinnedFetch sends only text and binary bodies.");
}

/** A decoder for one Content-Encoding token, tolerant of a cut-off stream as fetch is. */
function decoderFor(encoding: string): Transform | null {
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip({ flush: zlib.Z_SYNC_FLUSH, finishFlush: zlib.Z_SYNC_FLUSH });
  if (encoding === "deflate") return createInflate({ flush: zlib.Z_SYNC_FLUSH, finishFlush: zlib.Z_SYNC_FLUSH });
  if (encoding === "br") return createBrotliDecompress({ flush: zlib.BROTLI_OPERATION_FLUSH, finishFlush: zlib.BROTLI_OPERATION_FLUSH });
  return null;
}

function toResponse(res: IncomingMessage, method: string): Response {
  const status = res.statusCode ?? 0;
  const h = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (Array.isArray(v)) for (const one of v) h.append(k, one);
    else if (v !== undefined) h.set(k, v);
  }
  const encodings = (h.get("content-encoding") ?? "").toLowerCase().split(",").map((e) => e.trim()).filter((e) => e && e !== "identity");
  // Unknown or stacked past reason: handed on as it came, header and all.
  const decoders = encodings.length <= 3 && status !== 206 ? encodings.reverse().map(decoderFor) : [];
  const decode = decoders.length > 0 && decoders.every(Boolean);
  if (decode) { h.delete("content-encoding"); h.delete("content-length"); }
  if (method === "HEAD" || status === 204 || status === 205 || status === 304) {
    const empty = new Response(null, { status, statusText: res.statusMessage, headers: h });
    res.resume();
    return empty;
  }
  const stream = decode ? (decoders as Transform[]).reduce<Readable>((from, to) => pipeline(from, to, () => {}), res) : res;
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { status, statusText: res.statusMessage, headers: h });
}
