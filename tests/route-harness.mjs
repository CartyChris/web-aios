/** Runs the real route handlers under node --test. `@/lib/x` resolves to the compiled
 *  .test-build/x.js (the route file itself is type-stripped by Node), and `*.test` host names
 *  are wired to a local server so no request leaves the machine. */
import { register, createRequire, syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";

const root = new URL("../", import.meta.url).href;
const hooks = `
export async function resolve(spec, ctx, next) {
  if (spec === "next/server") return next("next/server.js", ctx);
  if (spec.startsWith("@/lib/")) return next(${JSON.stringify(root)} + ".test-build/" + spec.slice(6) + ".js", ctx);
  const found = await next(spec, ctx);
  return found.url.endsWith(".ts") ? { ...found, format: "module-typescript" } : found;
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const require = createRequire(import.meta.url);
const dns = require("node:dns");
const http = require("node:http");

/** Node 20 cannot load a .ts route; the route tests are skipped there. */
export const canLoadRoutes = Boolean(process.features.typescript);

export const loadRoute = (path) => import(`${root}src/app/api/${path}/route.ts`);

export const PUBLIC_IP = "93.184.215.14";

/** Start a local server that stands in for any `*.test` host.
 *  - `rebind.test` is the attack: the check's lookup says public, the socket's lookup says
 *    loopback, and nothing else is changed.
 *  - every other `*.test` name is a public host as far as the check goes, and its connection
 *    is carried to the local server whatever lookup the caller pinned. */
export async function upstream(handler) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  const real = { p: dns.promises.lookup, c: dns.lookup, r: http.request };
  const loop = (opts, cb) => (opts?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4));
  dns.promises.lookup = async (h, o) => {
    if (!String(h).endsWith(".test")) return real.p(h, o);
    const list = [{ address: PUBLIC_IP, family: 4 }];
    return o?.all ? list : list[0];
  };
  dns.lookup = (h, o, cb) => {
    if (typeof o === "function") { cb = o; o = {}; }
    if (!String(h).endsWith(".test")) return real.c(h, o, cb);
    return loop(o, cb);
  };
  http.request = (url, opts, cb) => {
    const host = new URL(String(url)).hostname;
    if (host.endsWith(".test") && host !== "rebind.test") opts = { ...opts, agent: false, lookup: (_h, o, done) => loop(o, done) };
    return real.r(url, opts, cb);
  };
  syncBuiltinESMExports();
  return {
    base: (host) => `http://${host}:${port}`,
    close() {
      dns.promises.lookup = real.p; dns.lookup = real.c; http.request = real.r;
      syncBuiltinESMExports();
      server.closeAllConnections?.();
      server.close();
    },
  };
}
