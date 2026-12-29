"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSettings, type DesktopItem } from "@/kernel/settings";
import { useWM } from "@/kernel/wm";
import { useVFS } from "@/kernel/vfs";
import { getApp } from "@/kernel/registry";
import { useUserApps } from "@/kernel/userapps";
import { bus } from "@/kernel/bus";
import { openFile } from "@/kernel/openfile";
import { registerContextTarget, useCtxMenu, type TargetContext } from "@/kernel/ctxmenu";
import { Icon } from "./icons";
import { cn } from "@/lib/cn";
import { textStyleAt } from "@/lib/contrast";
import { desktopOwnsKey, iconToward } from "@/lib/desktop-keys";
import { kindAt } from "@/lib/vfsops";
import { useBackdropLuminance } from "./useBackdropLuminance";
import { useViewport } from "@/lib/useViewport";

/* ────────────────────────────────────────────────────────────────────────────
   The desktop surface: marquee selection and free-positioned icons.

   This is the interaction everyone has muscle memory for from macOS and
   Windows, and the details are what make it feel right rather than
   approximately right:

   - A drag that starts on empty desktop draws a rubber band; a drag that
     starts on an icon moves icons. The same pointerdown cannot mean both, so
     the target decides.
   - Activation is decided here, in pointerup, rather than by an onClick or
     onDoubleClick handler. It has to be: capturing the pointer on the surface
     (which the drag needs) makes the browser retarget the compatibility mouse
     events to the surface, so an icon's own click and dblclick handlers never
     fire at all. Measured, not assumed — a real double-click on an icon
     logged `click@SURFACE, click@SURFACE, dblclick@SURFACE` and opened
     nothing. Owning the gesture also gets touch right for free.
   - Dragging an icon that is already part of a selection moves the whole
     selection. Dragging an unselected icon selects it first, discarding the
     old selection — which is what every desktop does and what people expect.
   - Nothing commits until pointerup. During the drag we translate visually, so
     moving twelve icons is one state write instead of one per frame.
   - Shift or Cmd/Ctrl adds to the selection instead of replacing it.
   - The keyboard has two ways in. Tab reaches one icon, and from there arrows walk
     from icon to icon and Shift with an arrow moves the icon itself. After a press
     with a mouse or finger, arrows nudge what is selected, as they always have.
   ──────────────────────────────────────────────────────────────────────────── */

const GRID = 92;
const ICON_W = 84;
const ICON_H = 88;
/** Past this, the gesture was a drag and not a click. Generous enough to
 *  forgive a shaky finger on a phone, tight enough not to swallow a real drag. */
const TAP_SLOP = 6;
/** Two taps inside this window count as a double-click. */
const DOUBLE_MS = 420;

interface Rect { x: number; y: number; w: number; h: number }

const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function DesktopIcons({ topInset }: { topInset: number }) {
  const settings = useSettings();
  const wm = useWM();
  const vfs = useVFS();
  const userApps = useUserApps((s) => s.apps);

  const [selected, setSelected] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [drag, setDrag] = useState<{ dx: number; dy: number; ids: string[] } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  /* Icons contribute to the one OS context menu instead of opening their own.
     Registered once on the surface rather than per icon: the builder reads
     which icon was hit from the event target, so adding an icon costs nothing
     and there is no per-icon listener to leak. */
  const marqueeStart = useRef<{ x: number; y: number } | null>(null);
  // The press that is in flight: which icon, where it started, and whether it
  // has since travelled far enough to be a drag rather than a tap.
  const press = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const lastTap = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  // Live pixel offset during a drag, so we can translate without writing state.
  const [dragDelta, setDragDelta] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });

  /** The icon Tab stops at, and whether it was the keyboard that brought focus there. */
  const [stop, setStop] = useState<string | null>(null);
  const walking = useRef(false);

  const items = settings.desktopItems;
  // An icon label sits directly on the wallpaper, so its colour cannot come
  // from a theme token — the theme has no idea what is painted behind it.
  const backdrop = useBackdropLuminance();
  const viewport = useViewport();

  /** Resolve an item to something renderable, whatever kind it is. */
  const resolve = useCallback(
    (item: DesktopItem): { label: string; icon: string; accent?: string; open: () => void } | null => {
      if (item.kind === "app") {
        const app = getApp(item.ref);
        if (!app) return null;
        return {
          label: item.label ?? app.name,
          icon: app.icon,
          accent: app.accent,
          open: () => wm.open(app.id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton }),
        };
      }
      if (item.kind === "userapp") {
        const ua = userApps.find((a) => a.id === item.ref);
        if (!ua) return null;
        return {
          label: item.label ?? ua.name,
          accent: "var(--accent2)",
          icon: ua.icon || (ua.kind === "project" ? "layers" : "app"),
          // AI Studio hosts the runtime, so an app you built opens in its sandbox.
          open: () => bus.emit("app:open", { appId: "studio", args: { runUserApp: ua.id } }),
        };
      }
      const kind = kindAt(vfs.nodes, item.ref);
      if (!kind) return null;
      return {
        label: item.label ?? (item.ref.split("/").filter(Boolean).pop() || "Files"),
        icon: kind === "dir" ? "folder" : "file",
        accent: "var(--muted)",
        open: () => openFile(item.ref),
      };
    },
    [wm, vfs, userApps],
  );

  // An item whose target no longer exists (app uninstalled, file deleted) is
  // shown as a dead icon rather than silently vanishing, so the user can
  // choose to remove it: a file put back from the trash gets its icon back.
  const resolved = useMemo(
    () => items.map((item) => ({ item, view: resolve(item) })),
    [items, resolve],
  );

  /** Open items by desktop id. What opened is in front now, so the icons let go of the
   *  keyboard: arrows and Delete must not go on moving and removing them behind it. */
  const activate = useCallback(
    (ids: string[]) => {
      const found = resolved.filter((r) => r.view && ids.includes(r.item.id));
      for (const r of found) r.view?.open();
      if (!found.length) return;
      setSelected([]);
      const on = document.activeElement;
      if (on instanceof HTMLElement && surfaceRef.current?.contains(on)) on.blur();
    },
    [resolved],
  );

  /* Re-registered whenever the selection or the resolved list changes. That is
     a WeakMap.set, so it costs nothing, and it keeps the builder reading live
     values without a ref -- mutating a ref during render is an error here. */
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    return registerContextTarget(el, ({ target }: TargetContext) => {
      const hit = (target.closest("[data-desktop-icon]") as HTMLElement | null)?.dataset.desktopIcon;
      const dead = resolved.filter((r) => !r.view).map((r) => r.item.id);
      const clean = dead.length
        ? [{ id: "clean", label: dead.length > 1 ? `Remove ${dead.length} icons that open nothing` : "Remove the icon that opens nothing", icon: "ban",
            run: () => { useSettings.getState().removeDesktopItems(dead); setSelected([]); } }]
        : [];
      if (!hit) return clean.length ? { id: "icons", entries: clean } : null;
      // Right-clicking outside the current selection selects that icon first,
      // which is what every file manager does and what makes "Open 3 items"
      // mean what it says.
      const ids = selected.includes(hit) ? selected : [hit];
      if (!selected.includes(hit)) setSelected([hit]);
      const count = ids.length;
      return {
        id: "icons",
        entries: [
          { id: "open", label: count > 1 ? `Open ${count} items` : "Open", icon: "app",
            run: () => activate(ids) },
          { id: "rename", label: "Rename", icon: "name", disabled: count > 1, run: () => setRenaming(hit) },
          { id: "remove", label: count > 1 ? `Remove ${count} from desktop` : "Remove from desktop", icon: "trash", danger: true,
            run: () => { useSettings.getState().removeDesktopItems(ids); setSelected([]); } },
          ...clean,
          { id: "tidy", label: "Tidy up", icon: "grid", run: () => useSettings.getState().tidyDesktop() },
        ],
      };
    });
  }, [selected, resolved, activate]);

  /* ── Marquee ─────────────────────────────────────────────────────────── */
  /**
   * Is this press on bare desktop?
   *
   * It has to be asked of the whole document rather than of one element,
   * because the widget layer sits ABOVE the icon surface and every widget card
   * is pointer-events-auto so its own controls work. The card therefore
   * consumed the press, and a rubber-band drag started anywhere near the
   * default desktop's clock silently did nothing — measured: no pointerdown
   * ever reached the surface.
   *
   * A widget's empty background reads as desktop, which is what it looks like.
   * Its drag handle, its close button and anything interactive inside it do
   * not. Everything outside the surface and the widgets — dock, top bar,
   * windows, menus — fails the last check and is left alone.
   */
  const isBareDesktopPress = useCallback((target: HTMLElement): boolean => {
    if (target.closest("[data-desktop-icon]")) return false;
    if (target.closest("[data-widget-handle]")) return false;
    if (target.closest("button, a, input, select, textarea, iframe, [contenteditable='true']")) return false;
    return Boolean(target.closest("[data-desktop-surface]") || target.closest("[data-widget-card]"));
  }, []);

  const onSurfacePointerDown = useCallback(
    (e: React.PointerEvent) => {
      // Only a drag starting on bare desktop draws a band.
      if ((e.target as HTMLElement).closest("[data-desktop-icon]")) return;
      if (e.button !== 0) return;
      const host = surfaceRef.current;
      if (!host) return;
      const box = host.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      marqueeStart.current = { x, y };
      setMarquee({ x, y, w: 0, h: 0 });
      useCtxMenu.getState().hide();
      if (!e.shiftKey && !e.metaKey && !e.ctrlKey) setSelected([]);
      host.setPointerCapture(e.pointerId);
    },
    [],
  );

  const onSurfacePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const host = surfaceRef.current;

      if (drag && host) {
        const box = host.getBoundingClientRect();
        const dx = e.clientX - box.left - drag.dx;
        const dy = e.clientY - box.top - drag.dy;
        if (press.current && Math.abs(dx) + Math.abs(dy) > TAP_SLOP) press.current.moved = true;
        setDragDelta({ dx, dy });
        return;
      }

      const start = marqueeStart.current;
      if (!start || !host) return;
      const box = host.getBoundingClientRect();
      const cx = e.clientX - box.left;
      const cy = e.clientY - box.top;
      const rect: Rect = {
        x: Math.min(start.x, cx),
        y: Math.min(start.y, cy),
        w: Math.abs(cx - start.x),
        h: Math.abs(cy - start.y),
      };
      setMarquee(rect);

      const hits = resolved
        .filter(({ item }) => intersects(rect, { x: item.x, y: item.y, w: ICON_W, h: ICON_H }))
        .map(({ item }) => item.id);
      // Additive when a modifier is held, so you can lasso in two passes.
      setSelected((prev) => (e.shiftKey || e.metaKey || e.ctrlKey ? [...new Set([...prev, ...hits])] : hits));
    },
    [drag, resolved],
  );

  const commitDrag = useCallback(() => {
    if (!drag) return;
    const { dx, dy } = dragDelta;
    if (dx !== 0 || dy !== 0) {
      const moving = drag.ids.map((id) => items.find((d) => d.id === id)!).filter(Boolean);
      const maxX = (surfaceRef.current?.clientWidth ?? 1200) - ICON_W;
      // Leave room for the dock so an icon cannot be dragged underneath it.
      const maxY = (surfaceRef.current?.clientHeight ?? 800) - ICON_H - 76;

      // Clamp the DELTA against the whole selection's bounding box, not each
      // icon on its own. Clamping individually lets the leading icon stop at
      // the edge while the rest keep going, which quietly destroys the
      // arrangement the user had built.
      const minIx = Math.min(...moving.map((i) => i.x));
      const maxIx = Math.max(...moving.map((i) => i.x));
      const minIy = Math.min(...moving.map((i) => i.y));
      const maxIy = Math.max(...moving.map((i) => i.y));
      const cdx = Math.max(-minIx, Math.min(maxX - maxIx, dx));
      const cdy = Math.max(-minIy, Math.min(maxY - maxIy, dy));

      const snap = (n: number) => (settings.snapIconsToGrid ? Math.round(n / GRID) * GRID : n);
      settings.moveDesktopItems(
        moving.map((it) => ({ id: it.id, x: Math.max(0, snap(it.x + cdx)), y: Math.max(0, snap(it.y + cdy)) })),
      );
    }
    setDrag(null);
    setDragDelta({ dx: 0, dy: 0 });
  }, [drag, dragDelta, items, settings]);

  /**
   * The colour this label should paint itself, from the pixels beneath it.
   *
   * A selected icon keeps the theme's own text colour: it has an accent-tinted
   * plate behind it, so the wallpaper is no longer what it sits on.
   */
  const labelStyle = useCallback(
    (x: number, y: number) => {
      // Geometry from props and the viewport store, never from surfaceRef:
      // reading a ref during render is an eslint error here, and for a real
      // reason — the value it returns is whatever the last commit left behind.
      // The surface is `inset-x-0 bottom-0` under `top: topInset`, so its size
      // is already known without measuring it.
      const w = viewport.w || 1;
      const h = Math.max(1, viewport.h - topInset);
      // The grid spans the whole viewport; the surface starts below the top
      // bar, so that offset comes back in or every label reads the wallpaper
      // slightly above itself.
      return textStyleAt(
        backdrop,
        (x + ICON_W / 2) / w,
        (y + topInset + ICON_H / 2) / (h + topInset),
        settings.wallpaperDim,
      );
    },
    [backdrop, settings.wallpaperDim, viewport.w, viewport.h, topInset],
  );

  const onSurfacePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (drag) commitDrag();

      // Was this a tap on an icon rather than a drag? If so it activates,
      // because nothing else in this component will ever hear about it.
      const p = press.current;
      press.current = null;
      if (p && !p.moved && !renaming) {
        const now = Date.now();
        const isSecond = lastTap.current.id === p.id && now - lastTap.current.at < DOUBLE_MS;
        lastTap.current = { id: p.id, at: now };
        if (settings.iconActivation === "single" || isSecond) {
          if (isSecond) lastTap.current = { id: "", at: 0 }; // a triple-click is not two opens
          activate([p.id]);
        }
      }

      marqueeStart.current = null;
      setMarquee(null);
      try { surfaceRef.current?.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    },
    [drag, commitDrag, renaming, settings.iconActivation, activate],
  );

  /* ── Icon pointer handling ───────────────────────────────────────────── */
  const onIconPointerDown = useCallback(
    (e: React.PointerEvent, id: string) => {
      if (e.button === 2) return; // right-click opens the menu instead
      e.stopPropagation();
      useCtxMenu.getState().hide();

      const additive = e.shiftKey || e.metaKey || e.ctrlKey;
      walking.current = false;
      setStop(id);
      // A modifier click is a selection gesture, never an activation.
      press.current = additive ? null : { id, x: e.clientX, y: e.clientY, moved: false };
      let ids: string[];
      if (additive) {
        ids = selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id];
        setSelected(ids);
        return; // a modifier click toggles; it does not start a drag
      }
      // Dragging something already selected moves the whole selection.
      ids = selected.includes(id) ? selected : [id];
      setSelected(ids);

      const host = surfaceRef.current;
      if (!host) return;
      const box = host.getBoundingClientRect();
      setDrag({ dx: e.clientX - box.left, dy: e.clientY - box.top, ids });
      setDragDelta({ dx: 0, dy: 0 });
      host.setPointerCapture(e.pointerId);
    },
    [selected],
  );

  /* ── Keyboard ────────────────────────────────────────────────────────── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (renaming || !desktopOwnsKey(e.target as HTMLElement | null)) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && settings.showDesktopIcons) {
        // Only claim select-all when the desktop is what you are looking at.
        if (wm.windows.some((w) => w.state !== "minimized" && (w.pinned || w.workspace === wm.activeWorkspace))) return;
        e.preventDefault();
        setSelected(items.map((i) => i.id));
        return;
      }
      const here = walking.current && e.target instanceof Element ? e.target.closest<HTMLElement>("[data-desktop-icon]")?.dataset.desktopIcon : undefined;
      if (here && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === " ") {
          e.preventDefault();
          setSelected((s) => (s.includes(here) ? s.filter((x) => x !== here) : [...s, here]));
          return;
        }
        if (e.key === "Enter" && !selected.length) { e.preventDefault(); activate([here]); return; }
        if (e.key.startsWith("Arrow") && !e.shiftKey) {
          e.preventDefault();
          const to = iconToward(items, here, e.key);
          if (!to) return;
          surfaceRef.current?.querySelector<HTMLElement>(`[data-desktop-icon="${CSS.escape(to)}"]`)?.focus({ preventScroll: true });
          setSelected([to]);
          return;
        }
      }
      if (!selected.length) return;

      if (e.key === "Escape") { setSelected([]); return; }
      if (e.key === "Enter") {
        e.preventDefault();
        activate(selected);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        settings.removeDesktopItems(selected);
        setSelected([]);
        return;
      }
      const nudge: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      };
      const d = nudge[e.key];
      if (d) {
        e.preventDefault();
        const step = e.shiftKey ? GRID : 8;
        settings.moveDesktopItems(
          selected.map((id) => {
            const it = items.find((x) => x.id === id)!;
            return { id, x: Math.max(0, it.x + d[0] * step), y: Math.max(0, it.y + d[1] * step) };
          }),
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, items, activate, settings, renaming, wm.windows, wm.activeWorkspace]);

  /* A press that lands on a widget's background still starts a marquee. The
     surface cannot hear it — the widget is a sibling above it, so nothing
     bubbles down — so the document is asked instead, in the capture phase,
     before the widget can act on it. */
  useEffect(() => {
    if (!settings.showDesktopIcons) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      // A press in a window, the dock or the top bar ends the selection. A menu's does
      // not: its items act on what is selected.
      if (!target.closest("[data-desktop-surface], [role=menu]") && !isBareDesktopPress(target)) {
        setSelected((s) => (s.length ? [] : s));
        return;
      }
      if (e.button !== 0) return;
      const host = surfaceRef.current;
      if (!host) return;
      // The surface handles its own presses; this is only for the layers above it.
      if (!target.closest("[data-widget-card]")) return;
      if (!isBareDesktopPress(target)) return;

      const box = host.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      marqueeStart.current = { x, y };
      setMarquee({ x, y, w: 0, h: 0 });
      useCtxMenu.getState().hide();
      if (!e.shiftKey && !e.metaKey && !e.ctrlKey) setSelected([]);
      try { host.setPointerCapture(e.pointerId); } catch { /* a stale pointer id is not worth throwing over */ }
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [settings.showDesktopIcons, isBareDesktopPress]);

  if (!settings.showDesktopIcons) return null;

  const tabStop = items.some((i) => i.id === stop) ? stop : items[0]?.id;
  return (
    <div
      ref={surfaceRef}
      onPointerDown={onSurfacePointerDown}
      onPointerMove={onSurfacePointerMove}
      onPointerUp={onSurfacePointerUp}
      onPointerCancel={onSurfacePointerUp}
      data-desktop-surface
      {...(items.length ? { role: "listbox", "aria-label": "Desktop icons", "aria-multiselectable": true } : {})}
      className="absolute inset-x-0 bottom-0 z-[1]"
      style={{ top: topInset }}
    >
      {resolved.map(({ item, view }) => {
        const isSel = selected.includes(item.id);
        const moving = drag?.ids.includes(item.id);
        return (
          <div
            key={item.id}
            data-app-id={item.kind === "app" ? item.ref : undefined}
            data-desktop-icon={item.id}
            role="option"
            aria-selected={isSel}
            tabIndex={item.id === tabStop ? 0 : -1}
            onFocus={(e) => {
              if (e.target !== e.currentTarget) return;
              setStop(item.id);
              // A press focuses the icon too, and has already said what it selects.
              walking.current = e.currentTarget.matches(":focus-visible");
              if (walking.current) setSelected((s) => (s.includes(item.id) ? s : [item.id]));
            }}
            onPointerDown={(e) => onIconPointerDown(e, item.id)}
            className={cn(
              "no-select absolute flex cursor-default flex-col items-center gap-1 rounded-lg p-1.5 text-center",
              isSel ? "bg-[var(--accent)]/25 ring-1 ring-[var(--accent)]" : "hover:bg-white/10",
              moving && "opacity-80",
            )}
            style={{
              left: item.x,
              top: item.y,
              width: ICON_W,
              transform: moving ? `translate(${dragDelta.dx}px, ${dragDelta.dy}px)` : undefined,
              zIndex: moving ? 5 : 2,
              fontSize: `calc(1em * ${settings.iconSize})`,
            }}
            title={view ? `${view.label} — ${settings.iconActivation === "single" ? "click" : "double-click"} to open` : "This item's target no longer exists"}
          >
            <Icon
              name={view?.icon ?? "ban"}
              size={26 * settings.iconSize}
              style={{ color: view ? view.accent ?? "var(--accent)" : "var(--os-danger)" }}
            />
            {renaming === item.id ? (
              <input
                autoFocus
                aria-label="Icon name"
                defaultValue={view?.label ?? item.ref}
                onPointerDown={(e) => e.stopPropagation()}
                onBlur={(e) => { settings.renameDesktopItem(item.id, e.target.value.trim()); setRenaming(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
                className="w-full rounded bg-[var(--panel-solid)] px-1 text-center text-[11px] outline-none ring-1 ring-[var(--accent)]"
              />
            ) : (
              <span
                className="w-full break-words text-[11px] leading-tight"
                style={selected.includes(item.id) ? undefined : labelStyle(item.x, item.y)}
              >
                {view?.label ?? item.ref}
              </span>
            )}
          </div>
        );
      })}

      {/* Rubber band. Rendered above icons so the outline stays visible over them. */}
      {marquee && (marquee.w > 2 || marquee.h > 2) && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-[4] rounded-[3px]"
          style={{
            left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h,
            border: "1px solid var(--accent)",
            background: "color-mix(in srgb, var(--accent) 18%, transparent)",
          }}
        />
      )}

      {selected.length > 1 && !marquee && (
        <div
          aria-hidden
          className="glass pointer-events-none absolute left-1/2 z-[6] -translate-x-1/2 px-2.5 py-1 text-[11px]"
          style={{ bottom: 92, borderRadius: 99 }}
        >
          {selected.length} selected — drag to move them together
        </div>
      )}

    </div>
  );
}

