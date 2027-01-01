"use client";

import { useEffect, useMemo } from "react";
import { useWM } from "@/kernel/wm";
import { getApp } from "@/kernel/registry";
import { Icon, tint } from "./icons";

/** What the window.cycle keys are going through. The focus has already moved when this shows: it
 *  only says where to. It goes when the modifier is let go of, or after a moment without a press. */
export function SwitcherHud({ press, onDone }: { press: number; onDone: () => void }) {
  const windows = useWM((s) => s.windows), active = useWM((s) => s.activeWorkspace), focused = useWM((s) => s.focused);
  const live = useMemo(() => windows.filter((w) => (w.workspace === active || w.pinned) && w.state !== "minimized").sort((a, b) => a.createdAt - b.createdAt), [windows, active]);

  useEffect(() => {
    const t = setTimeout(onDone, 1400);
    const up = (e: KeyboardEvent) => { if (e.key === "Meta" || e.key === "Control") onDone(); };
    window.addEventListener("keyup", up);
    return () => { clearTimeout(t); window.removeEventListener("keyup", up); };
  }, [press, onDone]);

  if (live.length < 2) return null;
  return (
    <div className="switcher-hud glass" role="status" aria-label={`Window: ${live.find((w) => w.id === focused)?.title ?? ""}`}>
      {live.map((w) => (
        <div key={w.id} className="switcher-item" data-on={w.id === focused || undefined}>
          <span style={{ color: tint(getApp(w.appId)?.accent) }}><Icon name={w.icon} size={26} /></span>
          <span className="truncate">{w.title}</span>
        </div>
      ))}
    </div>
  );
}
