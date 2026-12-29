/* The service worker, run in a sandbox with fake caches and a fake network.
 *
 * These pin what must never change for the installed iPhone app: a deploy reaches it (the network answer
 * beats the cached shell), it still opens offline, nothing under /api/ is ever answered from a cache, and
 * the big engines under /wllama/ and /linux/ are cache-first. SW_FILE=<path> runs the same checks against another copy.
 * The branch agent-perf-sw holds a worker that also asks for navigation preload, with its own extra checks.
 */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const file = process.env.SW_FILE ?? new URL("../public/sw.js", import.meta.url);
const source = readFileSync(file, "utf8");
const ORIGIN = "https://app.test";

function boot({ network = async () => new Response("net", { status: 200 }), preload = false, search, store = new Map(), code = source } = {}) {
  const handlers = {}, calls = { fetch: [], preloadEnabled: 0, claimed: 0 };
  const open = (n) => { if (!store.has(n)) store.set(n, new Map()); const m = store.get(n); return { put: async (k, v) => { m.set(typeof k === "string" ? ORIGIN + k : k.url, v); }, match: async (k) => m.get(ORIGIN + k)?.clone(), addAll: async () => {} }; };
  const caches = {
    open: async (n) => open(n),
    keys: async () => [...store.keys()],
    delete: async (n) => store.delete(n),
    match: async (k) => { const u = typeof k === "string" ? ORIGIN + k : k.url; for (const m of store.values()) if (m.has(u)) return m.get(u).clone(); return undefined; },
  };
  const self = {
    location: { origin: ORIGIN, search },
    registration: preload ? { navigationPreload: { enable: async () => { calls.preloadEnabled++; } } } : {},
    clients: { claim: async () => { calls.claimed++; } },
    skipWaiting: async () => {},
    addEventListener: (t, f) => { handlers[t] = f; },
  };
  const fetch = async (r) => { const url = typeof r === "string" ? ORIGIN + r : r.url; calls.fetch.push(url); return network({ url }); };
  vm.runInNewContext(code, { self, caches, fetch, URL, Response });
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

/* ── Builds. `site` is what the network serves; `visit` is one visit of the page to one build. ── */
const page = (...files) => `<html><link href="/_next/static/css/a.css"/><script src="${files[0]}" async=""></script><script>self.__next_f.push([1,"[\\"${files.slice(1).join('\\",\\"')}\\"]"])</script></html>`;
const C = "/_next/static/chunks/";
async function visit(build, engines, site, store, loaded = []) {
  let up = true;
  const sw = boot({ search: `?v=${build}&e=${engines}`, store, network: async ({ url }) => { if (!up) throw new TypeError("offline"); const body = site[url.slice(ORIGIN.length)]; return body ? new Response(body) : new Response("", { status: 404 }); } });
  const fire = async (type, more = {}) => { const waits = []; sw.handlers[type]({ waitUntil: (p) => waits.push(p), ...more }); await Promise.all(waits); };
  await fire("install"); await fire("activate"); await fire("message", { data: { keep: loaded } });
  const get = async (url, mode) => { const r = await sw.settle(sw.event(url, { mode })); await new Promise((ok) => setTimeout(ok, 5)); return r.type === "error" ? null : r.text(); };
  return { ...sw, get, offline: () => { up = false; }, kept: () => [...store.values()].flatMap((m) => [...m.keys()]).map((u) => u.slice(ORIGIN.length)) };
}
const A = { "/": page(`${C}main-1.js`, `${C}desk-1.js?dpl=x`, `${C}same.js`), "/_next/static/css/a.css": "css", [`${C}main-1.js`]: "main 1", [`${C}desk-1.js?dpl=x`]: "desk 1", [`${C}same.js`]: "same", [`${C}late-1.js`]: "late 1", "/wllama/main/wllama.wasm": "engine 1", "/linux/unkernel.wasm": "kernel 1" };
const B = { "/": page(`${C}main-2.js`, `${C}same.js`), "/_next/static/css/a.css": "css", [`${C}main-2.js`]: "main 2", "/wllama/main/wllama.wasm": "engine 2", "/linux/unkernel.wasm": "kernel 2" };

test("after one visit the desktop opens offline with every script and style it names or had loaded", async () => {
  const sw = await visit("aaa", "e1", A, new Map(), [`${C}late-1.js`, "/api/read?u=x", "https://other.test/_next/static/x.js", 7]);
  sw.offline();
  assert.equal(await sw.get("/", "navigate"), A["/"]);
  for (const f of ["/_next/static/css/a.css", `${C}main-1.js`, `${C}desk-1.js?dpl=x`, `${C}same.js`, `${C}late-1.js`]) assert.equal(await sw.get(f), A[f], f);
  assert.ok(!sw.kept().some((u) => u.includes("api") || u.includes("other.test")));
});

test("the next build takes the old one's files away, keeps what both use, and opens offline itself", async () => {
  const store = new Map([["webaios-v1-assets", new Map([[ORIGIN + "/wllama/main/wllama.wasm", new Response("from the old worker")]])]]);
  await visit("aa", "e1", A, store);
  const sw = await visit("aab", "e1", B, store); // no chunk "same.js" on the network any more
  assert.deepEqual([...store.keys()].sort(), ["webaios-aab-assets", "webaios-aab-shell"]);
  assert.ok(!sw.kept().some((u) => /-1\.js/.test(u)), sw.kept().join(" "));
  sw.offline();
  assert.equal(await sw.get("/", "navigate"), B["/"]);
  assert.equal(await sw.get(`${C}main-2.js`), "main 2");
  assert.equal(await sw.get(`${C}same.js`), "same");
});

test("the engines outlive a deploy, and go when an engine changes", async () => {
  const store = new Map(), files = ["/wllama/main/wllama.wasm", "/linux/unkernel.wasm"];
  const first = await visit("aaa", "e1", A, store);
  for (const f of files) assert.equal(await first.get(f), A[f]);
  const deploy = await visit("bbb", "e1", B, store);
  const before = deploy.calls.fetch.length;
  for (const f of files) assert.equal(await deploy.get(f), A[f]);
  assert.equal(deploy.calls.fetch.length, before, "nothing is downloaded again");
  const upgrade = await visit("ccc", "e2", B, store);
  for (const f of files) assert.equal(await upgrade.get(f), B[f]);
});

test("a desktop that cannot be read at install leaves the old worker in charge", async () => {
  await assert.rejects(visit("aaa", "e1", {}, new Map()), /answered 404/);
});

test("a browser with the worker of 2026-12-29 and full caches gets the new site at once, and nothing of the old one stays", async () => {
  const code = readFileSync(new URL("./fixtures/live-2026-12-29/sw.js.txt", import.meta.url), "utf8"), store = new Map(), late = () => new Promise((ok) => setTimeout(ok, 5));
  let site = A;
  const was = boot({ code, store, network: async ({ url }) => { const body = site[url.slice(ORIGIN.length)]; return body ? new Response(body) : new Response("", { status: 404 }); } });
  const ask = async (sw, url, mode) => { const t = await text(await sw.settle(sw.event(url, { mode }))); await late(); return t; };
  await ask(was, "/", "navigate");
  for (const f of Object.keys(A).slice(1)) await ask(was, f);
  assert.deepEqual([...store.keys()].sort(), ["webaios-v1-assets", "webaios-v1-shell"]);
  // The deploy. The old worker still answers the first load.
  site = B;
  assert.equal(await ask(was, "/", "navigate"), B["/"], "the new page, not the kept one");
  for (const f of [`${C}main-2.js`, `${C}same.js`, "/_next/static/css/a.css"]) assert.equal(await ask(was, f), A[f] ?? B[f], f);
  // That page registers the new worker, which takes the old one's place.
  const now = await visit("bbb", "e1", B, store, [`${C}main-2.js`]);
  assert.deepEqual([...store.keys()].sort(), ["webaios-bbb-assets", "webaios-bbb-shell"]);
  assert.equal(now.calls.claimed, 1);
  assert.ok(!now.kept().some((u) => /-1\.js/.test(u)), now.kept().join(" "));
  now.offline();
  assert.equal(await now.get("/", "navigate"), B["/"]);
  assert.equal(await now.get(`${C}main-2.js`), "main 2");
});

test("the page registers the worker under this build's and these engines' names", () => {
  assert.match(readFileSync(new URL("../src/app/sw-register.tsx", import.meta.url), "utf8"), /`\/sw\.js\?v=\$\{process\.env\.NEXT_PUBLIC_BUILD\}&e=\$\{process\.env\.NEXT_PUBLIC_ENGINES\}`/);
});
