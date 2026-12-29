/* Web-AIOS service worker.
 *
 * Strategy is deliberately conservative:
 *  - Navigations: network-first with a cached shell fallback, so a deploy is
 *    picked up immediately but the app still opens on a plane.
 *  - Static assets: stale-while-revalidate — instant, and refreshed in the
 *    background.
 *  - The big engines (/wllama/, /linux/): cache-first, in a cache of their own that outlives a
 *    deploy and goes when the engines themselves change.
 *  - API calls: never cached. A cached AI response or a cached proxy fetch
 *    would be actively wrong.
 */
/* The page registers this file as /sw.js?v=<build>&e=<engines> (next.config.ts makes both), so a
 * deploy is a new worker with caches of its own. */
const param = (name) => new RegExp(`[?&]${name}=([\\w.-]{1,64})`).exec(self.location.search || "")?.[1] ?? "v1";
const VERSION = `webaios-${param("v")}`;
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const ENGINES = `webaios-engines-${param("e")}`;
const PRECACHE = ["/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"];
const BUILT = "/_next/static/";

/** Keep files of this build that are not kept yet. A name with a hash in it always means the same
 *  file, so one the last build kept is copied over. One that fails is left for the next visit. */
const keep = async (paths) => {
  const c = await caches.open(ASSETS);
  await Promise.all(paths.map(async (p) => {
    if (await c.match(p)) return;
    const res = (await caches.match(p)) ?? (await fetch(p).catch(() => null));
    if (res?.ok) await c.put(p, res);
  }));
};
/** The desktop and every script, style and font it names: the page loaded those before there was
 *  a worker to see them go by. */
const keepDesktop = async () => {
  const res = await fetch("/", { cache: "no-cache" });
  if (!res.ok) throw new Error(`/ answered ${res.status}`);
  const c = await caches.open(SHELL);
  await c.put("/", res.clone());
  await keep([...new Set((await res.text()).match(/\/_next\/static\/[\w./~%@()[\]-]+(?:\?[\w=.-]+)?/g) ?? [])]);
};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(keepDesktop).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL, ASSETS, ENGINES].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never serve a stale model response or a stale proxied page.
  if (url.pathname.startsWith("/api/")) return;

  // Tens of megabytes that rarely change: serve them from cache, fetch once.
  if (url.pathname.startsWith("/wllama/") || url.pathname.startsWith("/linux/")) {
    event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(ENGINES).then((c) => c.put(request, copy)); }
      return res;
    })));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          // Only the desktop itself may become the offline copy: an error page or /vm would open instead of it.
          if (res.ok && url.pathname === "/") {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/").then((r) => r ?? new Response("Offline", { status: 503 }))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(ASSETS).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => cached ?? Response.error());
      return cached ?? network;
    }),
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "skipWaiting") self.skipWaiting();
  // What the page had loaded before this worker took over: parts the HTML does not name.
  if (Array.isArray(e.data?.keep)) e.waitUntil(keep(e.data.keep.filter((p) => typeof p === "string" && p.startsWith(BUILT)).slice(0, 500)));
});
