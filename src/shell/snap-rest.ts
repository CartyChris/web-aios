"use client";

import { bus } from "@/kernel/bus";
import { useSettings } from "@/kernel/settings";
import { useWM, workArea } from "@/kernel/wm";
import { remainder } from "@/lib/snap";
import type { Rect } from "@/lib/zones";

/** After a window was put against a side by hand: offer the other windows for the space beside it
 *  (SnapRest in SnapMenu.tsx). */
export function offerRest(windowId: string, rect: Rect) {
  const { windows, activeWorkspace } = useWM.getState();
  const free = remainder(workArea(), rect);
  const others = windows.some((w) => w.id !== windowId && (w.pinned || w.workspace === activeWorkspace));
  if (free && others && useSettings.getState().snapAssist) bus.emit("shell:snap-rest", { windowId, free });
}
