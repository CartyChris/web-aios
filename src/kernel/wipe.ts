/** One tab's "Erase all local data" stops the others. The rules are in lib/wipe-guard.ts.
 *  Import this from any page that saves: it guards writes from the moment it loads. */
import { createWipeGuard, WIPE_KEY } from "@/lib/wipe-guard";

function start() {
  const guard = createWipeGuard({
    storage: Storage.prototype,
    local: window.localStorage,
    idb: typeof IDBFactory === "undefined" ? undefined : IDBFactory.prototype,
    reload: () => location.reload(),
    later: (fn, ms) => { setTimeout(fn, ms); },
  });
  window.addEventListener("storage", (e) => { if (e.key === WIPE_KEY) guard.check(); });
  window.addEventListener("pageshow", () => guard.check());
  document.addEventListener("visibilitychange", () => guard.check());
  return guard;
}

// Blocked storage throws on the first read; then there is nothing saved to erase either.
let guard: ReturnType<typeof start> | null = null;
if (typeof window !== "undefined") { try { guard = start(); } catch { /* storage is blocked */ } }

/** Clear this browser's data with every other tab held off. Reload afterwards. */
export const eraseEverywhere = (clear: () => Promise<void>) => (guard ? guard.erase(String(Date.now()), clear) : clear());
