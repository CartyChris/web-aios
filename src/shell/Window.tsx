"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWM, snapGeometry, type SnapZone } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { workArea } from "@/kernel/wm";
import { zoneAt } from "@/lib/zones";
import { getApp } from "@/kernel/registry";
import { AppBoundary } from "@/kernel/lazyapp";
import { windowOrigin, glide } from "./motion";
import type { AppManifest, WindowInstance } from "@/kernel/types";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
type Edge = (typeof EDGES)[number];

/** The app inside the frame. Moving, resizing or focusing a window changes its record, and
 *  no app reads its own geometry, so none of that re-renders the app. */
const AppBody = memo(function AppBody({ app, win }: { app: AppManifest; win: WindowInstance }) {
  const Body = app.component;
  return <AppBoundary name={app.name}><Body win={win} args={win.args} /></AppBoundary>;
}, (a, b) => a.app === b.app && a.win.id === b.win.id && a.win.args === b.win.args && a.win.title === b.win.title && a.win.workspace === b.win.workspace && a.win.pinned === b.win.pinned);

export const WindowFrame = memo(function WindowFrame({ win }: { win: WindowInstance }) {
  // Actions never change, so they are read once; only what is drawn is subscribed to.
  const wm = useWM.getState();
  const focused = useWM((s) => s.focused === win.id);
  const titlebarStyle = useSettings((s) => s.titlebarStyle);
  const chrome = useSettings((s) => s.windowChrome);
  const app = getApp(win.appId);
  const [snapHint, setSnapHint] = useState<SnapZone | null>(null);
  /** A live drag: grab offset, the position React last drew (b), and where it is now. */
  const dragRef = useRef<{ dx: number; dy: number; bx: number; by: number; x: number; y: number } | null>(null);
  /** Set when a gesture already put the window where the store now says it is. */
  const settled = useRef(false);
  // A press on a MAXIMIZED title bar, not yet a drag. It becomes one only once
  // the pointer travels, so a plain click or double-click still behaves.
  const pendingRestore = useRef<{ x: number; y: number; ratio: number; offsetY: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  const minW = app?.minSize?.w ?? 360;
  const minH = app?.minSize?.h ?? 220;

  /** Pointer-events drag. Using setPointerCapture means the drag survives the
   *  cursor leaving the titlebar — and crucially, crossing an iframe, which is
   *  where naive mousemove window managers lose the pointer. */
  const onTitlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
      if (win.state === "maximized") {
        // Remember where along the bar it was grabbed, so the restored window
        // lands under the cursor at the same relative spot — what macOS and
        // Windows do, and why the gesture feels like pulling the window off.
        wm.focus(win.id);
        pendingRestore.current = {
          x: e.clientX,
          y: e.clientY,
          ratio: Math.min(1, Math.max(0, (e.clientX - win.x) / Math.max(1, win.w))),
          offsetY: e.clientY - win.y,
        };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
      wm.focus(win.id);
      dragRef.current = { dx: e.clientX - win.x, dy: e.clientY - win.y, bx: win.x, by: win.y, x: win.x, y: win.y };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [win.id, win.x, win.y, win.w, win.state, wm],
  );

  const onTitlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const p = pendingRestore.current;
      if (p) {
        // A few pixels of slop, or every click on a maximized bar would
        // un-maximize it.
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
        pendingRestore.current = null;
        // Must match the fallback toggleMaximize restores to, or the cursor
        // math uses a width the window will not actually have.
        const restoredW = win.restore?.w ?? 900;
        const x = Math.round(e.clientX - p.ratio * restoredW);
        const y = Math.max(workArea().y, e.clientY - p.offsetY);
        settled.current = true;
        wm.toggleMaximize(win.id);
        wm.move(win.id, x, y);
        dragRef.current = { dx: e.clientX - x, dy: e.clientY - y, bx: x, by: y, x, y };
        return;
      }
      const d = dragRef.current;
      if (!d) return;
      const x = e.clientX - d.dx;
      const y = Math.max(useSettings.getState().topBarVisible ? workArea().y : 0, e.clientY - d.dy);
      d.x = x; d.y = y;
      // The compositor moves the window; the store hears about it once, on release. Going
      // through the store re-rendered the desktop and saved the layout on every move.
      if (frameRef.current) frameRef.current.style.transform = `translate3d(${x - d.bx}px, ${y - d.by}px, 0)`;

      if (!useSettings.getState().snapEnabled) return;
      // One implementation of "which zone is this pointer asking for", shared
      // with the layout engine and covered by its tests, instead of a second
      // copy of the same if-chain living here. It also adds the bottom half,
      // which the inline version never offered although wm.snap accepts it.
      const hit = zoneAt(e.clientX, e.clientY, workArea());
      setSnapHint((hit?.zone ?? null) as SnapZone | null);
    },
    [win.id, win.restore?.w, wm],
  );

  const onTitlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      pendingRestore.current = null;
      const d = dragRef.current;
      dragRef.current = null;
      if (d && (d.x !== d.bx || d.y !== d.by)) {
        if (frameRef.current) frameRef.current.style.transform = "";
        settled.current = !snapHint;
        wm.move(win.id, d.x, d.y);
        if (snapHint) wm.snap(win.id, snapHint);
      }
      setSnapHint(null);
      try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* already released */ }
    },
    [snapHint, win.id, wm],
  );

  /** Resize from any of the eight edges/corners. North and west handles move
   *  the origin as well as the size, which is what makes them feel native. */
  const startResize = useCallback(
    (edge: Edge) => (e: React.PointerEvent) => {
      e.stopPropagation();
      wm.focus(win.id);
      const start = { mx: e.clientX, my: e.clientY, x: win.x, y: win.y, w: win.w, h: win.h };
      let now = { x: win.x, y: win.y, w: win.w, h: win.h };
      const frame = frameRef.current;
      const target = e.currentTarget as HTMLElement;
      target.setPointerCapture(e.pointerId);

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - start.mx;
        const dy = ev.clientY - start.my;
        let { x, y, w, h } = start;
        if (edge.includes("e")) w = Math.max(minW, start.w + dx);
        if (edge.includes("s")) h = Math.max(minH, start.h + dy);
        if (edge.includes("w")) { w = Math.max(minW, start.w - dx); x = start.x + (start.w - w); }
        if (edge.includes("n")) { h = Math.max(minH, start.h - dy); y = start.y + (start.h - h); }
        now = { x, y, w, h };
        if (frame) Object.assign(frame.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
      };
      const onUp = () => {
        target.removeEventListener("pointermove", onMove);
        target.removeEventListener("pointerup", onUp);
        target.removeEventListener("pointercancel", onUp);
        settled.current = true;
        wm.resize(win.id, now.w, now.h, now.x, now.y);
      };
      target.addEventListener("pointermove", onMove);
      target.addEventListener("pointerup", onUp);
      target.addEventListener("pointercancel", onUp);
    },
    [win.id, win.x, win.y, win.w, win.h, wm, minW, minH],
  );

  // Maximized windows must track viewport changes, otherwise rotating a tablet
  // or opening devtools leaves a window sized for a screen that no longer exists.
  useEffect(() => {
    if (win.state !== "maximized") return;
    const onResize = () => {
      const g = snapGeometry("max");
      wm.resize(win.id, g.w, g.h, g.x, g.y);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [win.state, win.id, wm]);

  // Snapping, maximizing, tiling: glide from the old place instead of jumping. A window the
  // hand already moved is where it should be, so it does not glide.
  const last = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const hidden = win.state === "minimized" || !app;
  useLayoutEffect(() => {
    const el = frameRef.current;
    const to = { x: win.x, y: win.y, w: win.w, h: win.h };
    if (!el || hidden) { last.current = null; return; }
    const from = last.current;
    last.current = to;
    if (!from) { const o = windowOrigin(to); if (o) el.style.transformOrigin = o; return; }
    if (settled.current) { settled.current = false; return; }
    if (from.x !== to.x || from.y !== to.y || from.w !== to.w || from.h !== to.h) glide(el, from, to);
  }, [win.x, win.y, win.w, win.h, hidden]);

  if (hidden || !app) return null;

  const mac = titlebarStyle === "mac";
  const minimal = titlebarStyle === "minimal";

  return (
    <>
      {snapHint && (
        <div
          className="pointer-events-none fixed z-[9998] rounded-[var(--radius)] border-2 border-[var(--accent)]"
          style={{ ...snapGeometry(snapHint), background: "color-mix(in srgb, var(--accent) 14%, transparent)" }}
        />
      )}
      <div
        ref={frameRef}
        role="dialog"
        aria-label={win.title}
        // Read by the global context menu to build this window's commands.
        data-window-id={win.id}
        onPointerDown={() => wm.focus(win.id)}
        onMouseEnter={() => useSettings.getState().focusFollowsMouse && wm.focus(win.id)}
        className={cn(
          "os-window-enter absolute",
          chrome === "glass" && "glass",
          chrome === "solid" && "border border-[var(--border)] bg-[var(--panel-solid)]",
          chrome === "outline" && "border-2 border-[var(--accent)]/40 bg-[var(--bg)]",
          focused ? "shadow-[0_24px_70px_-12px_rgba(0,0,0,0.75)]" : "shadow-[0_10px_30px_-14px_rgba(0,0,0,0.6)]",
        )}
        style={{
          left: win.x,
          top: win.y,
          width: win.w,
          height: win.h,
          zIndex: win.z,
          borderRadius: win.state === "maximized" ? 0 : "var(--radius)",
          opacity: focused ? 1 : `calc(0.55 + 0.45 * var(--window-opacity))`,
          transition: "opacity 160ms ease, box-shadow 160ms ease",
        }}
      >
        {/* Clipped here, not on the frame: the frame used to clip its own resize handles, so
            the outermost pixel of a window edge could not be grabbed. */}
        <div className="flex h-full flex-col overflow-hidden rounded-[inherit]">
        {/* ── Titlebar ── */}
        <div
          onPointerDown={onTitlePointerDown}
          onPointerMove={onTitlePointerMove}
          onPointerUp={onTitlePointerUp}
          onPointerCancel={onTitlePointerUp}
          onDoubleClick={() => wm.toggleMaximize(win.id)}
          className={cn(
            "no-select flex shrink-0 items-center gap-2 px-2.5",
            "border-b border-[var(--border)]",
            "cursor-grab active:cursor-grabbing",
            minimal && "opacity-80 hover:opacity-100",
          )}
          style={{
            height: minimal ? 30 : "var(--titlebar)",
            background: focused ? "color-mix(in srgb, var(--accent) 7%, transparent)" : "transparent",
          }}
        >
          {mac && (
            <div className="flex items-center gap-[7px] pr-1" data-no-drag>
              <TrafficLight color="#ff5f57" title="Close" onClick={() => wm.close(win.id)} glyph="close" />
              <TrafficLight color="#febc2e" title="Minimize" onClick={() => wm.minimize(win.id)} glyph="minimize" />
              <TrafficLight color="#28c840" title="Maximize" onClick={() => wm.toggleMaximize(win.id)} glyph="maximize" />
            </div>
          )}
          <Icon name={win.icon} size={14} className="opacity-90" />
          <span className="truncate text-[13px] font-medium">{win.title}</span>
          {win.pinned && <span className="os-chip text-[10px]">pinned</span>}
          <div className="flex-1" />
          {!mac && (
            <div className="flex items-center" data-no-drag>
              <ChromeBtn title="Minimize" onClick={() => wm.minimize(win.id)}><Icon name="minimize" size={11} /></ChromeBtn>
              <ChromeBtn title="Maximize" onClick={() => wm.toggleMaximize(win.id)}><Icon name="maximize" size={11} /></ChromeBtn>
              <ChromeBtn title="Close" onClick={() => wm.close(win.id)} danger><Icon name="close" size={11} /></ChromeBtn>
            </div>
          )}
        </div>

        {/* ── App surface ──
            Each app renders inside its own scroll container so a scrolling app
            can never scroll the desktop underneath it. */}
        <div className="app-surface relative min-h-0 flex-1 overflow-hidden">
          <AppBody app={app} win={win} />
        </div>
        </div>

        {/* ── Resize handles ── */}
        {win.state === "normal" &&
          EDGES.map((edge) => (
            <div
              key={edge}
              onPointerDown={startResize(edge)}
              className="absolute"
              style={{
                cursor: `${edge}-resize`,
                ...(edge === "n" ? { top: -3, left: 10, right: 10, height: 7 } : {}),
                ...(edge === "s" ? { bottom: -3, left: 10, right: 10, height: 7 } : {}),
                ...(edge === "w" ? { left: -3, top: 10, bottom: 10, width: 7 } : {}),
                ...(edge === "e" ? { right: -3, top: 10, bottom: 10, width: 7 } : {}),
                ...(edge === "nw" ? { left: -4, top: -4, width: 14, height: 14 } : {}),
                ...(edge === "ne" ? { right: -4, top: -4, width: 14, height: 14 } : {}),
                ...(edge === "sw" ? { left: -4, bottom: -4, width: 14, height: 14 } : {}),
                ...(edge === "se" ? { right: -4, bottom: -4, width: 14, height: 14 } : {}),
              }}
            />
          ))}
      </div>
    </>
  );
});

function TrafficLight({ color, title, onClick, glyph }: { color: string; title: string; onClick: () => void; glyph: string }) {
  return (
    <button
      title={title}
      aria-label={title}
      onClick={onClick}
      className="group grid h-[12px] w-[12px] place-items-center rounded-full"
      style={{ background: color }}
    >
      <span className="leading-none text-black/60 opacity-0 transition group-hover:opacity-100">
        <Icon name={glyph} size={8} strokeWidth={2.6} />
      </span>
    </button>
  );
}

function ChromeBtn({ children, onClick, title, danger }: { children: React.ReactNode; onClick: () => void; title: string; danger?: boolean }) {
  return (
    <button
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "grid h-[26px] w-[34px] place-items-center rounded text-[11px] transition",
        danger ? "hover:bg-[var(--danger)] hover:text-black" : "hover:bg-white/10",
      )}
    >
      {children}
    </button>
  );
}
