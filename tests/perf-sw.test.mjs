/* The service worker, run in a sandbox with fake caches and a fake network.
 *
 * These pin what must never change for the installed iPhone app: a deploy reaches it (the network answer
 * beats the cached shell), it still opens offline, nothing under /api/ is ever answered from a cache, and
 * the big engine under /wllama/ is cache-first. SW_FILE=<path> runs the same checks against another copy.
 * The branch agent-perf-sw holds a worker that also asks for navigation preload, with its own extra checks.
 */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const file = process.env.SW_FILE ?? new URL("../public/sw.js", import.meta.url);
const source = readFileSync(file, "utf8");
const ORIGIN = "https://app.test";

function boot({ network = async () => new Response("net", { status: 200 }), preload = false } = {}) {
  const handlers = {}, store = new Map(), calls = { fetch: [], preloadEnabled: 0, claimed: 0 };
  const open = (n) => { if (!store.has(n)) store.set(n, new Map()); const m = store.get(n); return { put: async (k, v) => { m.set(typeof k === "string" ? ORIGIN + k : k.url, v); }, addAll: async () => {} }; };
  const caches = {
    open: async (n) => open(n),
    keys: async () => [...store.keys()],
    delete: async (n) => store.delete(n),
    match: async (k) => { const u = typeof k === "string" ? ORIGIN + k : k.url; for (const m of store.values()) if (m.has(u)) return m.get(u).clone(); return undefined; },
  };
  const self = {
    location: { origin: ORIGIN },
    registration: preload ? { navigationPreload: { enable: async () => { calls.preloadEnabled++; } } } : {},
    clients: { claim: async () => { calls.claimed++; } },
    skipWaiting: async () => {},
    addEventListener: (t, f) => { handlers[t] = f; },
  };
  const fetch = async (r) => { calls.fetch.push(r.url); return network(r); };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response });
  const event = (url, { mode = "no-cors", method = "GET", preloadResponse } = {}) => {
    const e = { request: { url: ORIGIN + url, method, mode }, preloadResponse, waits: [], answer: undefined, respondWith(p) { this.answer = p; }, waitUntil(p) { this.waits.push(p); } };
    handlers.fetch(e); return e;
  };
  const settle = async (e) => { const r = await e.answer; await Promise.all(e.waits); return r; };
  return { handlers, store, calls, event, settle, caches };
}
const text = async (r) => r.text();

test("activation drops caches of other versions and takes control", async () => {
  const sw = boot({ preload: true });
  sw.store.set("webaios-v0-assets", new Map()); sw.store.set("webaios-v1-assets", new Map());
  const waits = []; await new Promise((ok) => { sw.handlers.activate({ waitUntil: (p) => { waits.push(p); ok(); } }); }); await Promise.all(waits);
  assert.equal(sw.calls.claimed, 1);
  assert.deepEqual([...sw.store.keys()], ["webaios-v1-assets"], "caches of other versions are deleted, this version's are kept");
});

test("activation still works in a browser with no navigation preload (Safari older than 15.4)", async () => {
  const sw = boot({ preload: false });
  const waits = []; sw.handlers.activate({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits);
  assert.equal(sw.calls.claimed, 1);
});

test("a navigation is answered by the network, which beats the cached shell (a deploy reaches the app)", async () => {
  const sw = boot({ network: async () => new Response("new deploy") });
  await (await sw.caches.open("webaios-v1-shell")).put("/", new Response("old deploy"));
  const e = sw.event("/", { mode: "navigate", preloadResponse: Promise.resolve(undefined) });
  assert.equal(await text(await sw.settle(e)), "new deploy");
  assert.equal(await text(await sw.caches.match("/")), "new deploy", "and it becomes the cached shell for next time offline");
});

test("offline: the cached shell opens; with nothing cached the answer is a plain 503", async () => {
  const down = async () => { throw new TypeError("network down"); };
  const a = boot({ network: down }); await (await a.caches.open("webaios-v1-shell")).put("/", new Response("shell"));
  assert.equal(await text(await a.settle(a.event("/", { mode: "navigate" }))), "shell");
  const b = boot({ network: down }); const r = await b.settle(b.event("/", { mode: "navigate" }));
  assert.equal(r.status, 503);
});

test("an error page or another page never replaces the offline copy of the desktop", async () => {
  for (const [url, status] of [["/", 500], ["/", 404], ["/vm", 200], ["/nope", 404]]) {
    const sw = boot({ network: async () => new Response("not the desktop", { status }) });
    await (await sw.caches.open("webaios-v1-shell")).put("/", new Response("shell"));
    const r = await sw.settle(sw.event(url, { mode: "navigate" }));
    assert.equal(r.status, status, "the person still sees what the server said");
    await new Promise((ok) => setTimeout(ok, 5));
    assert.equal(await text(await sw.caches.match("/")), "shell", `${url} ${status}`);
  }
});

test("nothing under /api/, no other origin and no POST is ever answered by the worker", () => {
  const sw = boot();
  for (const [url, method] of [["/api/chat", "GET"], ["/api/proxy?u=x", "GET"], ["/", "POST"]]) assert.equal(sw.event(url, { method }).answer, undefined, `${method} ${url}`);
  const e = { request: { url: "https://other.test/x.js", method: "GET", mode: "no-cors" }, respondWith() { assert.fail("cross-origin was intercepted"); }, waitUntil() {} };
  sw.handlers.fetch(e);
});

test("static assets: the cached copy answers at once and the network refreshes it behind (unchanged)", async () => {
  const sw = boot({ network: async () => new Response("fresh") });
  await (await sw.caches.open("webaios-v1-assets")).put("/_next/static/chunks/a.js", new Response("cached"));
  const e = sw.event("/_next/static/chunks/a.js");
  assert.equal(await text(await e.answer), "cached");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sw.calls.fetch, [ORIGIN + "/_next/static/chunks/a.js"]);
  assert.equal(await text(await sw.caches.match("/_next/static/chunks/a.js")), "fresh");
});

test("the big model engine under /wllama/ is cache-first and fetched once (unchanged)", async () => {
  const sw = boot({ network: async () => new Response("engine") });
  assert.equal(await text(await sw.event("/wllama/a.wasm").answer), "engine");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await text(await sw.event("/wllama/a.wasm").answer), "engine");
  assert.equal(sw.calls.fetch.length, 1);
});
