"use client";

/** The windows of one app, above its icon in the dock: on any desktop, minimized or not. Opens when
 *  the mouse rests on an app with more than the one window in view, or with the arrow key. */

import { useEffect, useRef } from "react";
import { useWM } from "@/kernel/wm";
import { goTo } from "@/kernel/jobs";
import { Icon } from "./icons";

export interface PeekAt { appId: string; name: string; /** The middle of the icon, and the edge the list grows from. */ x: number; y: number; side: "top" | "bottom" | "left" | "right"; /** Opened with the keyboard: take the cursor. */ keys?: boolean }

export function DockPeek({ at, onClose, onStay, onLeave }: { at: PeekAt; onClose: () => void; onStay: () => void; onLeave: () => void }) {
  const all = useWM((s) => s.windows), here = useWM((s) => s.activeWorkspace), box = useRef<HTMLDivElement>(null);
  const windows = all.filter((w) => w.appId === at.appId);
  useEffect(() => {
    if (at.keys) box.current?.querySelector<HTMLElement>("button")?.focus();
  }, [at]);
  useEffect(() => { if (!windows.length) onClose(); }, [windows.length, onClose]);
  const step = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); document.querySelector<HTMLElement>(`[data-dock] [data-app-id="${at.appId}"]`)?.focus(); return; }
    const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-go]") ?? [])], i = rows.findIndex((r) => r.parentElement?.contains(document.activeElement));
    rows[(i + d + rows.length) % rows.length]?.focus();
  };
  const move = { bottom: "translate(-50%, -100%)", top: "translate(-50%, 0)", left: "translate(0, -50%)", right: "translate(-100%, -50%)" }[at.side];
  return (
    <div ref={box} role="group" aria-label={`Windows of ${at.name}`} className="dock-peek fixed z-10" style={{ left: at.x, top: at.y, transform: move }} onPointerEnter={onStay} onPointerLeave={onLeave} onKeyDown={step}>
      {windows.map((w) => {
        const note = w.state === "minimized" ? "minimized" : !w.pinned && w.workspace !== here ? `desktop ${w.workspace}` : "";
        return (
          <div key={w.id} className="dock-peek-row">
            <button data-go onClick={() => { goTo({ appId: w.appId, windowId: w.id }); onClose(); }}>
              <Icon name={w.icon} size={13} className="shrink-0" />
              <span className="truncate">{w.title}</span>
              {note && <span className="ml-auto shrink-0 pl-2 text-[11px] text-[var(--muted)]">{note}</span>}
            </button>
            <button className="dock-peek-close" aria-label={`Close ${w.title}`} onClick={() => useWM.getState().close(w.id)}><Icon name="close" size={11} /></button>
          </div>
        );
      })}
    </div>
  );
}
