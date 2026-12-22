/** Run `fn` once the browser has nothing better to do, and never later than `timeout` ms
 *  (a busy page would otherwise postpone it for ever). Safari has no requestIdleCallback, so
 *  there it is a plain timer. Returns a function that cancels it, for an effect's cleanup. */
export function whenIdle(fn: () => void, timeout = 2500): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(fn, { timeout });
    return () => w.cancelIdleCallback?.(id);
  }
  const t = setTimeout(fn, 300);
  return () => clearTimeout(t);
}
