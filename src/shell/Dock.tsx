"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWM } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { getApp } from "@/kernel/registry";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";
import { JobMark } from "./JobMark";
import { useViewport } from "@/lib/useViewport";
import { useJobs } from "@/kernel/jobs";
import { badges, type Badge } from "@/lib/job-badges";
import { DockPeek } from "./lazy-parts";
import type { PeekAt } from "./DockPeek";

/** Below this width the minimized-windows tray is folded into the dock:
 *  drawn separately above it, it read as a second, smaller dock on phones. */
export const NARROW_DOCK = 768;

/** The dock is data, not markup: it renders whatever ids are in
 *  `settings.dockApps`, in that order, and supports drag-to-reorder in place. */
export function Dock({ onLauncher }: { onLauncher: () => void }) {
  const wm = useWM();
  const { dockApps, dockPosition, dockMagnify, dockAutohide, dockLabels, reorderDock, motion } = useSettings();
  const [peek, setPeek] = useState(false);
  const dragIndex = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const vp = useViewport();
  const narrow = vp.w < NARROW_DOCK;
  const jobs = useJobs((s) => s.jobs), marks = badges(jobs);

  // The windows of an app, listed when the mouse rests on its icon.
  const [list, setList] = useState<PeekAt | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stay = useCallback(() => clearTimeout(timer.current), []);
  const closeList = useCallback(() => { clearTimeout(timer.current); setList(null); }, []);
  const leaveList = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(() => setList(null), 220); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (dockPosition === "hidden") return null;
  /** Worth a list: more than the one window you can already see. */
  const many = (id: string) => {
    const of = wm.windows.filter((w) => w.appId === id);
    return of.length > 1 || of.some((w) => w.state === "minimized" || (!w.pinned && w.workspace !== wm.activeWorkspace));
  };
  const listFor = (id: string, name: string, el: HTMLElement, keys?: boolean) => {
    const r = el.getBoundingClientRect(), bar = barRef.current?.getBoundingClientRect() ?? r, side = dockPosition;
    const mid = Math.min(Math.max(r.x + r.width / 2, 155), vp.w - 155);
    setList({ appId: id, name, side, keys, x: side === "left" ? bar.right + 8 : side === "right" ? bar.left - 8 : mid, y: side === "bottom" ? bar.top - 8 : side === "top" ? bar.bottom + 8 : r.y + r.height / 2 });
  };
  const minimized = narrow ? wm.windows.filter((w) => w.state === "minimized" && (w.pinned || w.workspace === wm.activeWorkspace)) : [];

  const vertical = dockPosition === "left" || dockPosition === "right";
  // "Running" means running HERE. Counting every workspace put a solid dot
  // under an app you cannot see, and made the hollow "open elsewhere" marker
  // below unreachable — a guard that excludes exactly the case it exists for.
  const running = new Set(
    wm.windows.filter((w) => w.pinned || w.workspace === wm.activeWorkspace).map((w) => w.appId),
  );
  // Something that waits for an answer is worth showing the dock for.
  const hiddenAway = dockAutohide && !peek && ![...marks.values()].some((b) => b.needs);

  // Magnification follows the pointer itself, not "which icon is hovered", and is written
  // straight to the elements: a re-render of the dock per pointer move is what made it steppy.
  const swell = (e: React.PointerEvent | null) => {
    const bar = barRef.current;
    if (!bar) return;
    const on = e && e.pointerType === "mouse" && dockMagnify && motion;
    const icons = [...bar.querySelectorAll<HTMLElement>("button[data-app-id]")];
    const at = on ? (vertical ? e.clientY : e.clientX) : 0;
    const box = bar.getBoundingClientRect();
    const scales = icons.map((el) => {
      if (!on) return 1;
      // offsetLeft/Top ignore the transform, so the icons do not chase their own growth.
      const mid = vertical ? box.top + el.offsetTop + el.offsetHeight / 2 : box.left + el.offsetLeft - bar.scrollLeft + el.offsetWidth / 2;
      return 1 + 0.5 * Math.exp(-(((at - mid) / (el.offsetWidth * 1.15)) ** 2));
    });
    // Neighbours make room: each icon moves by half the growth around it.
    const grow = scales.map((k, i) => (k - 1) * (icons[i]?.offsetWidth ?? 0));
    const total = grow.reduce((a, b) => a + b, 0);
    let before = 0;
    icons.forEach((el, i) => {
      const shift = on ? before + grow[i] / 2 - total / 2 : 0;
      before += grow[i];
      el.style.transform = on ? `translate${vertical ? "Y" : "X"}(${shift.toFixed(1)}px) scale(${scales[i].toFixed(3)})` : "";
    });
  };

  return (
    <div
      onMouseEnter={() => setPeek(true)}
      onMouseLeave={() => setPeek(false)}
      className={cn(
        "fixed z-[9000] flex items-end justify-center",
        dockPosition === "bottom" && "bottom-0 left-0 right-0",
        dockPosition === "top" && "left-0 right-0 pt-2 items-start",
        dockPosition === "left" && "left-0 top-0 bottom-0 items-center",
        dockPosition === "right" && "right-0 top-0 bottom-0 items-center justify-end",
      )}
      style={{
        // Clear of the home indicator, the status bar and a landscape notch.
        ...(dockPosition === "bottom" && { paddingBottom: "max(8px, var(--sa-b))" }),
        ...(dockPosition === "top" && { top: "var(--os-top)" }),
        ...(dockPosition === "left" && { paddingLeft: "max(8px, var(--sa-l))" }),
        ...(dockPosition === "right" && { paddingRight: "max(8px, var(--sa-r))" }),
        transform: hiddenAway
          ? dockPosition === "bottom" ? "translateY(calc(100% - 6px))"
          : dockPosition === "top" ? "translateY(calc(-100% + 6px))"
          : dockPosition === "left" ? "translateX(calc(-100% + 6px))"
          : "translateX(calc(100% - 6px))"
          : "none",
        transition: motion ? "transform var(--os-dur-3) var(--os-ease-out)" : "none",
      }}
    >
      <div
        className={cn("glass no-select flex gap-1.5 p-1.5", vertical ? "flex-col" : "flex-row", "items-center", narrow && !vertical && "max-w-[calc(100vw-16px)] overflow-x-auto")}
        style={{ borderRadius: "calc(var(--radius) * 1.2)" }}
        ref={barRef}
        onPointerMove={swell}
        onPointerLeave={() => swell(null)}
        data-dock
      >
        <DockButton
          label="Launcher"
          icon="launcher"
          active={false}
          running={false}
          showLabel={dockLabels}
          vertical={vertical}
          onClick={onLauncher}
        />
        <div className={cn("bg-[var(--border)]", vertical ? "h-px w-6" : "h-6 w-px")} />
        {dockApps.map((id, i) => {
          const app = getApp(id);
          if (!app) return null;
          return (
            <DockButton
              key={id}
              label={app.name}
              icon={app.icon}
              accent={app.accent}
              running={running.has(id)}
              badge={marks.get(id)}
              active={wm.windows.some((w) => w.appId === id && w.id === wm.focused)}
              // A dot per workspace this app is open on, so "it is running,
              // just not here" is visible rather than puzzling.
              elsewhere={wm.windows.some(
                (w) => w.appId === id && !w.pinned && w.workspace !== wm.activeWorkspace,
              )}
              showLabel={dockLabels}
              vertical={vertical}
              data-app-id={id}
              onPointerEnter={(e) => {
                if (e.pointerType !== "mouse" || e.buttons) return;
                clearTimeout(timer.current);
                const el = e.currentTarget, wait = list ? 60 : 380;
                timer.current = setTimeout(() => (many(id) ? listFor(id, app.name, el) : setList(null)), wait);
              }}
              onPointerLeave={leaveList}
              onKeyDown={(e) => { if (e.key === (dockPosition === "top" ? "ArrowDown" : "ArrowUp") && many(id)) { e.preventDefault(); listFor(id, app.name, e.currentTarget, true); } }}
              draggable
              onDragStart={() => { dragIndex.current = i; closeList(); }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex.current !== null && dragIndex.current !== i) reorderDock(dragIndex.current, i);
                dragIndex.current = null;
              }}
              onClick={() => {
                closeList();
                // Only windows you can actually SEE from here. Filtering on
                // appId alone restored a window sitting on another workspace,
                // so the tile lit up and nothing appeared — the same mistake
                // `singleton` used to make in wm.open.
                const open = wm.windows.filter(
                  (w) => w.appId === id && (w.pinned || w.workspace === wm.activeWorkspace),
                );
                if (!open.length) {
                  wm.open(id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton });
                } else if (open.some((w) => w.id === wm.focused && w.state !== "minimized")) {
                  // Clicking the focused app's dock tile hides it, like macOS.
                  open.forEach((w) => wm.minimize(w.id));
                } else {
                  wm.restore(open[0].id);
                }
              }}
              onAuxClick={(e) => {
                // Middle-click opens an extra instance of a non-singleton app.
                if (e.button === 1 && !app.singleton) {
                  e.preventDefault();
                  wm.open(id, { title: app.name, icon: app.icon, size: app.defaultSize });
                }
              }}
            />
          );
        })}
        {minimized.length > 0 && (
          <>
            <div className={cn("bg-[var(--border)]", vertical ? "h-px w-6" : "h-6 w-px")} />
            {minimized.map((w) => (
              <DockButton
                key={w.id}
                label={`Restore ${w.title}`}
                icon={w.icon}
                running
                active={false}
                showLabel={dockLabels}
                vertical={vertical}
                onClick={() => wm.restore(w.id)}
                data-dock-minimized={w.id}
              />
            ))}
          </>
        )}
      </div>
      {list && <DockPeek at={list} onClose={closeList} onStay={stay} onLeave={leaveList} />}
    </div>
  );
}

interface DockButtonProps extends React.HTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: string;
  accent?: string;
  running: boolean;
  active: boolean;
  /** Open on another workspace, not this one. */
  elsewhere?: boolean;
  badge?: Badge;
  showLabel: boolean;
  vertical: boolean;
  draggable?: boolean;
}

function DockButton({ label, icon, accent, running, active, elsewhere, badge, showLabel, vertical, ...rest }: DockButtonProps) {
  return (
    <button
      {...rest}
      title={label}
      aria-label={badge?.needs ? `${label}, ${badge.needs} waiting for you` : badge?.busy ? `${label}, working` : label}
      className="group relative grid shrink-0 place-items-center rounded-[var(--os-icon-radius,calc(var(--radius)*0.8))] transition-transform active:brightness-125"
      style={{
        width: "var(--dock-size)",
        height: "var(--dock-size)",
        transformOrigin: vertical ? "left center" : "bottom center",
        background: active
          ? `color-mix(in srgb, ${accent ?? "var(--accent)"} 26%, transparent)`
          : "color-mix(in srgb, var(--panel-solid) 60%, transparent)",
        border: `1px solid ${active ? (accent ?? "var(--accent)") : "var(--border)"}`,
        // Short enough to feel attached to the hand, long enough to ease in and out.
        transitionDuration: "var(--os-dur-1)",
      }}
    >
      <Icon name={icon} size={24} style={{ width: "calc(var(--dock-size) * 0.46)", height: "calc(var(--dock-size) * 0.46)" }} />
      <JobMark badge={badge} />
      {showLabel && <span className="mt-0.5 max-w-full truncate px-1 text-[11px] text-[var(--muted)]">{label}</span>}
      {running && (
        <span
          className="absolute rounded-full"
          style={{
            background: accent ?? "var(--accent)",
            ...(vertical ? { left: 2, top: "50%", width: 3, height: 12, marginTop: -6 } : { bottom: 2, left: "50%", width: 12, height: 3, marginLeft: -6 }),
          }}
        />
      )}
      {/* A hollow marker for "running, but on another desktop". Without it,
          clicking the tile opens a second copy for no visible reason. */}
      {!running && elsewhere && (
        <span
          className="absolute rounded-full"
          style={{
            border: `1px solid ${accent ?? "var(--accent)"}`,
            ...(vertical ? { left: 2, top: "50%", width: 3, height: 8, marginTop: -4 } : { bottom: 2, left: "50%", width: 8, height: 3, marginLeft: -4 }),
          }}
        />
      )}
      {!showLabel && (
        <span
          className={cn(
            "pointer-events-none absolute whitespace-nowrap rounded-md bg-[var(--panel-solid)] px-2 py-1 text-[11px] opacity-0 shadow-lg transition-opacity group-hover:opacity-100",
            vertical ? "left-full ml-2" : "bottom-full mb-2",
          )}
          style={{ border: "1px solid var(--border)" }}
        >
          {label}
        </span>
      )}
    </button>
  );
}
