/* ────────────────────────────────────────────────────────────────────────────
   Is this page on its way out?

   When a page is reloaded or closed, the browser breaks off its requests while
   its JavaScript still runs. A run that was only cut off would then be saved as
   failed, and could not be resumed. So a broken request waits here first: if
   the page goes, nothing after the wait runs and what is on disk stays as it
   was. If it stays (the person cancelled, or the event came from a mail link or
   a download), the failure is reported a little later.
   ──────────────────────────────────────────────────────────────────────────── */

export const LEAVING_MS = 2500;

export interface LeavingClock { now: () => number; sleep: (ms: number) => Promise<void> }

/** Only listens: a beforeunload handler that did more could bring up the browser's own question. */
export function watchLeaving(target: Pick<EventTarget, "addEventListener"> | undefined, clock: LeavingClock): () => Promise<void> {
  let until = -Infinity;
  const note = () => { until = clock.now() + LEAVING_MS; };
  for (const type of ["beforeunload", "pagehide"]) target?.addEventListener(type, note, { passive: true });
  return async () => {
    // Again after each wait: pagehide can follow beforeunload by some time.
    for (let left = until - clock.now(); left > 0; left = until - clock.now()) await clock.sleep(left);
  };
}

/** Resolves at once, unless the page began to leave within the last LEAVING_MS. */
export const holdIfLeaving = watchLeaving(typeof window === "undefined" ? undefined : window, {
  now: () => performance.now(),
  sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
});

/** A request or its answer that broke off, as opposed to an error somebody answered with.
 *  Browsers use TypeError ("Failed to fetch", "network error") or, when they leave, AbortError. */
export function brokeOff(e: unknown): boolean {
  const err = e as { name?: unknown; cause?: { name?: unknown } } | null | undefined;
  return [err?.name, err?.cause?.name].some((n) => n === "TypeError" || n === "AbortError" || n === "NetworkError");
}
