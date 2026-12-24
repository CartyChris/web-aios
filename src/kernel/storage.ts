/** Batched localStorage for the stores that change many times a second (windows,
 *  settings). The rules are in lib/batched-storage.ts. */
import type { PersistStorage } from "zustand/middleware";
import { createBatcher, type BatcherOptions } from "@/lib/batched-storage";
import { bus } from "./bus";
// Guards every write on the page against an erase in another tab.
import "./wipe";

const DELAY = 250;
let warned = 0;
type Reconcile = NonNullable<BatcherOptions["reconcile"]>;
const reconcilers = new Map<string, Reconcile>();
const batcher = createBatcher(
  () => window.localStorage,
  (fn) => { const t = setTimeout(fn, DELAY); return () => clearTimeout(t); },
  () => {
    // Full storage used to fail without a word. Say it, at most once a minute.
    const now = performance.now();
    if (warned && now - warned < 60_000) return;
    warned = now;
    bus.emit("notify", { title: "Storage is full", body: "Your latest change is on screen but could not be saved. Free some space in Settings, Storage.", kind: "error" });
  },
  {
    reconcile: (k, v) => reconcilers.get(k)?.(k, v),
    // A hidden tab's timers are slowed and it may be killed without warning.
    urgent: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  },
);

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => batcher.flush());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") batcher.flush(); });
}

export const batchedStorage = <T,>(): PersistStorage<T> => batcher as unknown as PersistStorage<T>;
/** Have `fn` look at a key just before each write of it (the file system merges other tabs' files). */
export const reconcileSaves = (key: string, fn: Reconcile) => { reconcilers.set(key, fn); };
export const applyWithoutSaving = (fn: () => void) => batcher.quietly(fn);
export const flushStorage = () => batcher.flush();
export const dropPendingSaves = () => batcher.drop();
