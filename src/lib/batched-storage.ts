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
  /** Write everything pending now. */
  flush(): void;
  /** Forget everything pending (a factory reset must not be undone by a late save). */
  drop(): void;
  pending(): number;
}

export function createBatcher(
  backend: () => Backend,
  schedule: (fn: () => void) => () => void,
  onError: (key: string, e: unknown) => void,
): Batcher {
  const waiting = new Map<string, unknown>();
  let cancel: (() => void) | null = null;
  const flush = () => {
    cancel?.(); cancel = null;
    // Taken out first: a failing write must not be retried forever by later saves.
    const batch = [...waiting]; waiting.clear();
    for (const [k, v] of batch) {
      try { backend().setItem(k, JSON.stringify(v)); } catch (e) { onError(k, e); }
    }
  };
  return {
    getItem(k) {
      if (waiting.has(k)) return waiting.get(k);
      const raw = backend().getItem(k);
      if (raw === null) return null;
      try { return JSON.parse(raw); } catch { return null; }
    },
    setItem(k, v) {
      waiting.set(k, v);
      // Throttled, not debounced: something that never goes quiet still gets saved.
      cancel ??= schedule(flush);
    },
    removeItem(k) { waiting.delete(k); backend().removeItem(k); },
    flush,
    drop() { cancel?.(); cancel = null; waiting.clear(); },
    pending: () => waiting.size,
  };
}
