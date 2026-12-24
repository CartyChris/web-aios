"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";

/** What was typed into a part's waiting shell, for the part to start with. Keys pressed on a
 *  slow link between Cmd+K and the palette's code arriving were dropped. */
export const typeAhead = { text: "" };

/** A piece of the shell that is not needed to draw the first screen (a panel that opens on a
 *  key press, a pet that is switched off by default) split into its own file, so the first
 *  screen does not wait for its bytes.
 *
 *  Same idea as lazyApp: not Suspense. React holds a Suspense reveal back for 300 ms, and a
 *  panel that was preloaded must be in the same commit that asks for it. A part that has
 *  loaded renders at once; one that has not renders `Waiting` (nothing, by default) until its
 *  code arrives. `preload` fetches it ahead of need (after the first screen, when the browser
 *  is idle). */
export type LazyPart<P> = ((props: P) => ReactNode) & { preload: () => Promise<void> };

export function lazyPart<P extends object>(load: () => Promise<{ default: ComponentType<P> }>, Waiting?: ComponentType<P>): LazyPart<P> {
  let Loaded: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const preload = () => (pending ??= load().then(
    (m) => { Loaded = m.default; },
    // A failed download must be retryable, not remembered.
    (e) => { pending = null; throw e; },
  ));
  function Part(props: P) {
    const [Body, setBody] = useState<ComponentType<P> | null>(() => Loaded);
    useEffect(() => {
      if (Body) return;
      let on = true;
      preload().then(() => { if (on) setBody(() => Loaded); }, () => { /* offline: the next mount asks again */ });
      return () => { on = false; };
    }, [Body]);
    return Body ? <Body {...props} /> : Waiting ? <Waiting {...props} /> : null;
  }
  return Object.assign(Part, { preload });
}
