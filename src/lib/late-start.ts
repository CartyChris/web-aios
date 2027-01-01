"use client";

import { bus } from "@/kernel/bus";
import { whenIdle } from "@/kernel/idle";

/** Starts late-stores.ts once the first screen is up. What happens on the bus until then is kept and
 *  handed over, so a trigger on an event or a file misses nothing. */
export function startLate(): () => void {
  let earlier: Array<{ event?: string; payload?: unknown }> = [];
  let stop = () => {}, gone = false;
  const off = bus.on("*", (p) => { if (earlier.length < 500) earlier.push(p as (typeof earlier)[number]); });
  const load = (again: number) => {
    import("./late-stores").then((m) => {
      if (gone) return;
      off();
      stop = m.startLateParts(earlier);
      earlier = [];
    }, () => { if (!gone && again) setTimeout(() => load(again - 1), 5000); });
  };
  const cancel = whenIdle(() => load(3), 1200);
  return () => { gone = true; cancel(); off(); stop(); };
}
