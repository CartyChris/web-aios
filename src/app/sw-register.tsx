"use client";

import { useEffect } from "react";

/** Registers the service worker so the desktop installs as a PWA and opens
 *  offline. Registration is deferred to load so it never competes with the
 *  first paint. */
export function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    const register = () => {
      // Both come from next.config.ts. The address changes with the build, which is what makes the
      // browser install the new worker and drop the old one's files.
      navigator.serviceWorker.register(`/sw.js?v=${process.env.NEXT_PUBLIC_BUILD}&e=${process.env.NEXT_PUBLIC_ENGINES}`).then((reg) => {
        const worker = reg.installing ?? reg.waiting ?? reg.active;
        // Files loaded before the worker took over never passed through it, so it is told of them.
        const tell = () => {
          if (worker?.state !== "activated") return;
          const loaded = performance.getEntriesByType("resource").map((r) => new URL(r.name)).filter((u) => u.origin === location.origin);
          worker.postMessage({ keep: loaded.map((u) => u.pathname + u.search) });
        };
        tell();
        worker?.addEventListener("statechange", tell);
      }).catch((e) => console.warn("[sw] registration failed:", e));
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }, []);
  return null;
}
