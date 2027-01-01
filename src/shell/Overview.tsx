"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWM, workArea, MAX_WORKSPACES } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { arrange, neighbour, type Slot } from "@/lib/overview";
import { cn } from "@/lib/cn";
import { useViewport } from "@/lib/useViewport";
import { Icon } from "./icons";
import { motionOn } from "./motion";

/* Every window on this desktop at once, live, and every desktop in a strip above them.

   The windows are the real ones: this only gives their frames a transform, so nothing is drawn
   twice, a video keeps playing and no app knows. Above each lies a button that takes the clicks. */

const STRIP = 118;
const EASE = "transform 260ms cubic-bezier(.2,.85,.25,1)";
const frameOf = (id: string) => document.querySelector<HTMLElement>(`[data-window-id="${CSS.escape(id)}"]`);

export function Overview({ onClose }: { onClose: () => void }) {
  const wm = useWM();
  const vp = useViewport();
  const dockHidden = useSettings((s) => s.dockPosition !== "bottom");
  const root = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);

  const here = useMemo(() => wm.windows.filter((w) => w.pinned || w.workspace === wm.activeWorkspace), [wm.windows, wm.activeWorkspace]);
  const shown = useMemo(() => here.filter((w) => w.state !== "minimized"), [here]);
  const away = here.filter((w) => w.state === "minimized");
  const slots = useMemo(() => {
    // Read again when the screen changes size; `vp` is what says so.
    const a = workArea(), foot = (dockHidden ? 20 : 4) + (away.length ? 46 : 0);
    return vp.w ? arrange(shown.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })), { x: a.x + 16, y: a.y + STRIP, w: a.w - 32, h: a.h - STRIP - foot }) : [];
  }, [shown, away.length, vp, dockHidden]);

  // Move the frames. They go back when the overview closes, or when one is no longer part of it.
  useLayoutEffect(() => {
    const quick = motionOn();
    for (const s of slots) {
      const el = frameOf(s.id), w = shown.find((x) => x.id === s.id);
      if (!el || !w) continue;
      el.style.transition = quick ? EASE : "none";
      el.style.transformOrigin = "0 0";
      el.style.transform = `translate(${s.x - w.x}px, ${s.y - w.y}px) scale(${s.scale})`;
    }
  }, [slots, shown]);
  useEffect(() => () => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-window-id]")) {
      el.style.transform = "";
      // The frame's own transition is on opacity only: put that back once it has landed.
      setTimeout(() => { if (!el.style.transform) { el.style.transition = "opacity var(--os-dur-2) var(--os-ease-out)"; el.style.transformOrigin = ""; } }, 280);
    }
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (!first.current) return;
    first.current = false;
    // One after the other: a list of selectors finds whichever comes first on the page, which is the strip.
    for (const s of [`[data-slot="${CSS.escape(useWM.getState().focused ?? "")}"]`, "[data-slot]", "[data-desktop][aria-current]"]) {
      const el = root.current?.querySelector<HTMLElement>(s);
      if (el) { el.focus(); break; }
    }
  }, [slots]);

  const pick = (id: string) => { wm.restore(id); onClose(); };
  const onKey = (e: React.KeyboardEvent) => {
    const at = (document.activeElement as HTMLElement | null)?.dataset.slot;
    const go = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" }[e.key] as "left" | undefined;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (go && at) {
      const next = neighbour(slots, at, go);
      if (next) { e.preventDefault(); root.current?.querySelector<HTMLElement>(`[data-slot="${CSS.escape(next)}"]`)?.focus(); }
      else if (go === ("up" as string)) { e.preventDefault(); root.current?.querySelector<HTMLElement>("[data-desktop][aria-current]")?.focus(); }
    } else if (e.key === "ArrowDown" && !at) { e.preventDefault(); root.current?.querySelector<HTMLElement>("[data-slot]")?.focus(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && at) { e.preventDefault(); const next = neighbour(slots, at, "right") ?? neighbour(slots, at, "left"); wm.close(at); if (next) root.current?.querySelector<HTMLElement>(`[data-slot="${CSS.escape(next)}"]`)?.focus(); }
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= wm.workspaces) { e.preventDefault(); wm.setWorkspace(Number(e.key)); }
  };
  const drop = (n: number) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes("application/x-aios-window")) { e.preventDefault(); setOver(n); } },
    onDragLeave: () => setOver((o) => (o === n ? null : o)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData("application/x-aios-window"); if (id) wm.sendToWorkspace(id, n); },
  });

  return (
    <div ref={root} role="dialog" aria-modal="true" aria-label="All windows" onKeyDown={onKey} tabIndex={-1} data-overview>
      <div className="overview-scrim" onClick={onClose} />
      {/* The strip and the buttons lie over the windows, which lie over the scrim. */}
      <div className="overview-strip" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {Array.from({ length: wm.workspaces }, (_, i) => i + 1).map((n) => (
          <Desktop key={n} n={n} over={over === n} {...drop(n)} onPick={() => { if (n === wm.activeWorkspace) onClose(); else wm.setWorkspace(n); }} />
        ))}
        {wm.workspaces < MAX_WORKSPACES && (
          <button className="overview-add" onClick={() => wm.setWorkspaceCount(wm.workspaces + 1)} aria-label="Add a desktop" title="Add a desktop"><Icon name="plus" size={16} /></button>
        )}
      </div>

      {slots.map((s) => <WindowSlot key={s.id} slot={s} title={shown.find((w) => w.id === s.id)?.title ?? ""} icon={shown.find((w) => w.id === s.id)?.icon ?? "app"} focused={s.id === wm.focused} onPick={() => pick(s.id)} onCloseWindow={() => wm.close(s.id)} />)}

      {!shown.length && (
        <div className="overview-none">
          <Icon name="layout" size={26} style={{ color: "var(--accent-ink)" }} />
          <div className="mt-2 text-[14px] font-medium">No windows on desktop {wm.activeWorkspace}</div>
          <div className="mt-1 text-[12.5px] text-[var(--os-muted)]">{away.length ? "The minimized ones are below." : "Open an app from the dock, or pick another desktop above."}</div>
        </div>
      )}
      {away.length > 0 && (
        <div className="overview-away" style={{ bottom: dockHidden ? "calc(12px + var(--sa-b))" : "calc(var(--dock-size) + 30px + var(--sa-b))" }}>
          {away.map((w) => <button key={w.id} className="os-btn !py-1.5 text-[12px]" onClick={() => pick(w.id)}><Icon name={w.icon} size={13} /> <span className="max-w-40 truncate">{w.title}</span></button>)}
        </div>
      )}
    </div>
  );
}

function WindowSlot({ slot, title, icon, focused, onPick, onCloseWindow }: { slot: Slot; title: string; icon: string; focused: boolean; onPick: () => void; onCloseWindow: () => void }) {
  return (
    <div className="overview-slot" data-focused={focused || undefined} style={{ left: slot.x, top: slot.y, width: slot.w, height: slot.h }}>
      <button
        className="overview-pick" data-slot={slot.id} aria-label={`Go to ${title}`} onClick={onPick} draggable
        onDragStart={(e) => { e.dataTransfer.setData("application/x-aios-window", slot.id); e.dataTransfer.effectAllowed = "move"; }}
      />
      <button className="overview-close" onClick={onCloseWindow} aria-label={`Close ${title}`} title="Close" tabIndex={-1}><Icon name="close" size={11} /></button>
      <div className="overview-name" aria-hidden><Icon name={icon} size={13} /><span className="truncate">{title}</span></div>
    </div>
  );
}

/** One desktop as a small map of its windows. */
function Desktop({ n, over, onPick, ...drop }: { n: number; over: boolean; onPick: () => void } & Pick<React.HTMLAttributes<HTMLButtonElement>, "onDragOver" | "onDragLeave" | "onDrop">) {
  const windows = useWM((s) => s.windows), active = useWM((s) => s.activeWorkspace === n);
  const mine = windows.filter((w) => w.workspace === n && w.state !== "minimized").sort((a, b) => a.z - b.z);
  const a = workArea(), W = 132, k = W / a.w, H = Math.min(78, Math.round(a.h * k));
  return (
    <button className={cn("overview-desktop", over && "overview-over")} data-desktop={n} aria-current={active || undefined} onClick={onPick} {...drop} aria-label={`Desktop ${n}, ${mine.length} window${mine.length === 1 ? "" : "s"}`}>
      <span className="overview-map" style={{ width: W, height: H }}>
        {mine.map((w) => (
          <span key={w.id} style={{ left: (w.x - a.x) * k, top: (w.y - a.y) * k, width: Math.max(8, w.w * k), height: Math.max(6, Math.min(w.h, a.h) * k) }}><Icon name={w.icon} size={12} /></span>
        ))}
      </span>
      <span>Desktop {n}</span>
    </button>
  );
}
