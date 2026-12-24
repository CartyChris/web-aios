/* Saves that do not cost a frame.

   zustand's persist writes on every `set`: serialise the whole slice, then a synchronous
   localStorage write. Measured 2026-12-15: 122 writes for one 120-step window drag. Here a
   write is remembered (state is immutable, so the reference is enough) and done once things
   go quiet, when the page is hidden, or before it unloads. A read sees the pending value.

   PURE: the backend, the timer and the error sink are passed in; kernel/storage.ts binds
   them to the browser. */

export interface Backend { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
export interface Batcher {
  getItem(k: string): unknown;
  setItem(k: string, v: unknown): void;
  removeItem(k: string): void;
  /** Write everything pending now. Returns the keys whose last write failed, so a caller
   *  can tell "saved" from "only in memory". */
  flush(): string[];
  /** Forget everything pending (a factory reset must not be undone by a late save). */
  drop(): void;
  /** Run `fn` without it scheduling a save: the change it makes is what was just read. */
  quietly(fn: () => void): void;
  pending(): number;
}

export interface BatcherOptions {
  /** Last look before a write. undefined: write the value as given. null: write nothing.
   *  Otherwise write `value`, and call `done` with the stored string if that succeeded. */
  reconcile?: (key: string, value: unknown) => { value: unknown; done: (raw: string) => void } | null | undefined;
  /** True while a delayed save cannot be trusted to happen (a hidden tab): write at once. */
  urgent?: () => boolean;
}

export function createBatcher(
  backend: () => Backend,
  schedule: (fn: () => void) => () => void,
  onError: (key: string, e: unknown) => void,
  { reconcile, urgent }: BatcherOptions = {},
): Batcher {
  const waiting = new Map<string, unknown>();
  // A failed write is not retried, so remember it until a later write of that key succeeds.
  const failed = new Set<string>();
  let cancel: (() => void) | null = null;
  let quiet = false;
  const flush = () => {
    cancel?.(); cancel = null;
    // Taken out first: a failing write must not be retried forever by later saves.
    const batch = [...waiting]; waiting.clear();
    for (const [k, v] of batch) {
      try {
        const r = reconcile?.(k, v);
        if (r === null) continue;
        const raw = JSON.stringify(r ? r.value : v);
        backend().setItem(k, raw);
        failed.delete(k);
        r?.done(raw);
      } catch (e) { failed.add(k); onError(k, e); }
    }
    return [...failed];
  };
  return {
    getItem(k) {
      if (waiting.has(k)) return waiting.get(k);
      const raw = backend().getItem(k);
      if (raw === null) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    setItem(k, v) {
      if (quiet) return;
      waiting.set(k, v);
      if (urgent?.()) { flush(); return; }
      // Throttled, not debounced: something that never goes quiet still gets saved.
      cancel ??= schedule(flush);
    },
    removeItem(k) { waiting.delete(k); failed.delete(k); backend().removeItem(k); },
    flush,
    drop() { cancel?.(); cancel = null; waiting.clear(); failed.clear(); },
    quietly(fn) { quiet = true; try { fn(); } finally { quiet = false; } },
    pending: () => waiting.size,
  };
}
