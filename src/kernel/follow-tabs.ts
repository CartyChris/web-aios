/** Keeps a saved store in step with the same store in other open tabs. The rules are in
 *  lib/follow-tabs.ts. One call, right after the store is made. */
import { follow, type Followed, type FollowOptions } from "@/lib/follow-tabs";
// Also guards every write on the page against an erase in another tab.
import { batchedStorage, reconcileSaves } from "./storage";

export function followTabs<S extends object>(store: Followed<S>, options: FollowOptions<S> = {}) {
  // No persist: the server, or a browser with storage blocked.
  if (typeof window === "undefined" || !store.persist) return;
  const { name, storage } = store.persist.getOptions();
  const pull = follow(store, options, {
    read: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
    newId: () => Math.random().toString(36).slice(2, 10),
    ...(storage === batchedStorage() ? { beforeWrite: reconcileSaves } : {}),
  });
  window.addEventListener("storage", (e) => { if (e.key === name && e.newValue !== null) pull(); });
  // A page back from the back/forward cache or a freeze may have missed events.
  window.addEventListener("pageshow", () => pull());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });
}
