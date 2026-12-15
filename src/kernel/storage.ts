/** Batched localStorage for the stores that change many times a second (windows,
 *  settings). The rules are in lib/batched-storage.ts. */
import type { PersistStorage } from "zustand/middleware";
import { createBatcher } from "@/lib/batched-storage";
import { bus } from "./bus";

const DELAY = 250;
let warned = 0;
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
);

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => batcher.flush());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") batcher.flush(); });
}

export const batchedStorage = <T,>(): PersistStorage<T> => batcher as unknown as PersistStorage<T>;
export const flushStorage = () => batcher.flush();
export const dropPendingSaves = () => batcher.drop();
