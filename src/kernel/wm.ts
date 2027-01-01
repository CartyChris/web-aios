"use client";

import { appHeight, safeArea } from "./viewport";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { batchedStorage } from "./storage";
import { resolveOpen } from "@/lib/window-open";
import { tile, zoneRect } from "@/lib/zones";
import type { Notification, WindowInstance, WindowState } from "./types";

/** Where a window lands when dropped against an edge or driven by a keybinding. */
export type SnapZone = "left" | "right" | "top" | "bottom" | "tl" | "tr" | "bl" | "br" | "center" | "max";

export interface WMState {
  windows: WindowInstance[];
  workspaces: number;
  activeWorkspace: number;
  focused: string | null;
  topZ: number;
  notifications: Notification[];
  /** Serialized so a reload lands you back where you were. */
  bootedAt: number;

  open: (appId: string, opts?: OpenOptions) => string;
  close: (id: string) => void;
  closeApp: (appId: string) => void;
  focus: (id: string) => void;
  move: (id: string, x: number, y: number) => void;
  resize: (id: string, w: number, h: number, x?: number, y?: number) => void;
  setState: (id: string, state: WindowState) => void;
  toggleMaximize: (id: string) => void;
  minimize: (id: string) => void;
  restore: (id: string) => void;
  snap: (id: string, zone: SnapZone) => void;
  /** Like snap, for any part of the screen. Its old size comes back when it is dragged off or restored. */
  place: (id: string, rect: { x: number; y: number; w: number; h: number }) => void;
  rename: (id: string, title: string) => void;
  setArgs: (id: string, args: Record<string, unknown>) => void;
  sendToWorkspace: (id: string, workspace: number) => void;
  togglePin: (id: string) => void;
  setWorkspace: (n: number) => void;
  setWorkspaceCount: (n: number) => void;
  cycle: (dir: 1 | -1) => void;
  /** Arrange every live window on this workspace under a named layout
   *  from src/lib/zones.ts. Front window first, so "main + stack" gives the
   *  large pane to whatever you were just using. */
  applyLayout: (layoutId: string) => void;
  /** The layout last applied, so it can be re-run after opening a window. */
  lastLayout: string;
  tileAll: () => void;
  cascadeAll: () => void;
  minimizeAll: () => void;
  closeAll: () => void;

  notify: (n: Omit<Notification, "id" | "ts">) => void;
  dismiss: (id: string) => void;
  markAllRead: () => void;
  clearNotifications: () => void;
}

export interface OpenOptions {
  title?: string;
  icon?: string;
  args?: Record<string, unknown>;
  size?: { w: number; h: number };
  at?: { x: number; y: number };
  /** Focus an existing instance on THIS workspace instead of spawning a
   *  second one beside it. Other workspaces get their own copy. */
  singleton?: boolean;
  /** Open another window even for a singleton app. */
  forceNew?: boolean;
  workspace?: number;
}

export const MAX_WORKSPACES = 9;

const uid = () => `w_${Math.random().toString(36).slice(2, 10)}`;

/** Usable desktop area, excluding the top bar and the dock. */
/** The usable desktop: viewport minus the top bar and the dock strip. One
 *  definition, exported, so layouts and scenes cannot drift from each other. */
export function workArea(): { x: number; y: number; w: number; h: number } {
  const v = viewport();
  return { x: v.left, y: v.top, w: v.w - v.left - v.right, h: v.h - v.top - v.bottom };
}

/** The top bar is 40px below the status bar, and the dock sits 8px above the
 *  bottom edge or on the home indicator's inset, whichever is taller (the
 *  same sums the CSS does with --sa-*). In landscape an iPhone's notch side
 *  has an inset too, and windows keep out of it. */
function viewport() {
  if (typeof window === "undefined") return { w: 1440, h: 900, top: 40, bottom: 76, left: 0, right: 0 };
  const sa = safeArea();
  return { w: window.innerWidth, h: appHeight(), top: 40 + sa.top, bottom: 68 + Math.max(8, sa.bottom), left: sa.left, right: sa.right };
}

function clampToViewport(win: WindowInstance): WindowInstance {
  const v = viewport();
  const w = Math.min(win.w, Math.max(320, v.w - 16));
  const h = Math.min(win.h, Math.max(240, v.h - v.top - v.bottom - 8));
  // Keep at least a strip of titlebar reachable so a window can never be
  // dragged somewhere the user cannot grab it again.
  const x = Math.min(Math.max(win.x, -(w - 120)), v.w - 120);
  const y = Math.min(Math.max(win.y, v.top), v.h - 60);
  return { ...win, w, h, x, y };
}

/** A minimized window remembers whether it was maximized. */
type Minimizable = WindowInstance & { minimizedFrom?: WindowState };

const minimized = (w: Minimizable): Minimizable =>
  w.state === "minimized" ? w : { ...w, state: "minimized", minimizedFrom: w.state };
const unminimized = (w: Minimizable): Minimizable =>
  w.state === "minimized" ? { ...w, state: w.minimizedFrom ?? "normal", minimizedFrom: undefined } : w;

/** A saved window, on a screen that may have changed size since. */
function refit(w: Minimizable, workspaces: number): WindowInstance {
  // An older version could save a window on desktop 0, which cannot be shown.
  const win = { ...w, workspace: Math.max(1, Math.min(workspaces, w.workspace)) };
  const full = w.state === "maximized" || (w.state === "minimized" && w.minimizedFrom === "maximized");
  // Full size means this screen's full size; clamping would leave a gap at its edges.
  return full ? { ...win, ...snapGeometry("max") } : clampToViewport(win);
}

type Focusable = Pick<WMState, "windows" | "activeWorkspace" | "focused">;

/** The same change, with focus moved off a window it hides to the top one still
 *  in view. The window keys act on whatever is focused, seen or not. */
function refocus(s: Focusable, change: Partial<Focusable>): Partial<Focusable> {
  const { windows, activeWorkspace, focused } = { ...s, ...change };
  const seen = windows.filter((w) => (w.workspace === activeWorkspace || w.pinned) && w.state !== "minimized");
  if (seen.some((w) => w.id === focused)) return change;
  return { ...change, focused: seen.sort((a, b) => b.z - a.z)[0]?.id ?? null };
}

/** Cascade new windows so a burst of launches doesn't stack into one pile. */
function cascadeOffset(count: number) {
  const step = 28;
  const ring = count % 8;
  return { dx: ring * step, dy: ring * step };
}

/** Where a window goes when it is snapped to `zone`.
 *
 *  One geometry for the whole OS: this delegates to zoneRect in
 *  src/lib/zones.ts, the same function drag-to-snap and the layout engine use.
 *  It used to be a second hand-written table here that halved with
 *  Math.floor while zoneRect used Math.round, so on an odd-width screen a half
 *  snapped by dragging and a half snapped from the keyboard or a menu landed a
 *  pixel apart. Now there is one tested implementation. */
export function snapGeometry(zone: SnapZone) {
  return zoneRect(zone, workArea());
}

export const useWM = create<WMState>()(
  persist(
    (set, get) => ({
      windows: [],
      lastLayout: "grid",
      workspaces: 4,
      activeWorkspace: 1,
      focused: null,
      topZ: 10,
      notifications: [],
      bootedAt: Date.now(),

      open: (appId, opts = {}) => {
        const s = get();
        // Singleton is per WORKSPACE, not per OS. See lib/window-open.ts: the
        // old rule matched on appId alone, so opening an app from workspace 3
        // while it sat on workspace 1 teleported you there instead of opening
        // it where you were. Four desktops, three of which could never hold it.
        const decision = resolveOpen({
          appId,
          windows: s.windows,
          activeWorkspace: s.activeWorkspace,
          singleton: opts.singleton,
          forceNew: opts.forceNew,
        });
        if (decision.action === "focus") {
          set({
            focused: decision.windowId,
            topZ: s.topZ + 1,
            windows: s.windows.map((w) =>
              w.id === decision.windowId
                ? { ...unminimized(w), z: s.topZ + 1, args: opts.args ?? w.args }
                : w,
            ),
          });
          return decision.windowId;
        }
        const v = viewport();
        const size = opts.size ?? { w: 880, h: 600 };
        const { dx, dy } = cascadeOffset(s.windows.length);
        const base = {
          x: opts.at?.x ?? Math.max(12, Math.floor((v.w - size.w) / 2) - 90 + dx),
          y: opts.at?.y ?? Math.max(v.top + 8, Math.floor((v.h - size.h) / 2) - 40 + dy),
        };
        const id = uid();
        const win = clampToViewport({
          id,
          appId,
          title: opts.title ?? appId,
          icon: opts.icon ?? "▣",
          x: base.x,
          y: base.y,
          w: size.w,
          h: size.h,
          z: s.topZ + 1,
          state: "normal",
          workspace: opts.workspace ?? s.activeWorkspace,
          args: opts.args,
          createdAt: Date.now(),
        });
        set({ windows: [...s.windows, win], focused: id, topZ: s.topZ + 1 });
        return id;
      },

      close: (id) =>
        set((s) => {
          const rest = { windows: s.windows.filter((w) => w.id !== id) };
          return s.focused === id ? refocus(s, rest) : rest;
        }),

      closeApp: (appId) => set((s) => ({ windows: s.windows.filter((w) => w.appId !== appId) })),

      focus: (id) =>
        set((s) => {
          if (s.focused === id && s.windows.find((w) => w.id === id)?.z === s.topZ) return s;
          const z = s.topZ + 1;
          return {
            focused: id,
            topZ: z,
            windows: s.windows.map((w) => (w.id === id ? { ...unminimized(w), z } : w)),
          };
        }),

      move: (id, x, y) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, x, y } : w)) })),

      resize: (id, w, h, x, y) =>
        set((s) => ({
          windows: s.windows.map((win) =>
            win.id === id ? { ...win, w, h, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) } : win,
          ),
        })),

      setState: (id, state) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, state } : w)) })),

      toggleMaximize: (id) =>
        set((s) => ({
          windows: s.windows.map((w) => {
            if (w.id !== id) return w;
            // Already full size underneath: its old size is in `restore`, so keep that.
            if (w.state === "minimized" && (w as Minimizable).minimizedFrom === "maximized") return unminimized(w);
            if (w.state === "maximized") {
              const r = w.restore ?? { x: 80, y: 60, w: 900, h: 620 };
              return { ...w, state: "normal", ...r, restore: undefined };
            }
            const g = snapGeometry("max");
            return { ...w, state: "maximized", restore: { x: w.x, y: w.y, w: w.w, h: w.h }, ...g };
          }),
        })),

      minimize: (id) =>
        set((s) => {
          const change = { windows: s.windows.map((w) => (w.id === id ? minimized(w) : w)) };
          return s.focused === id ? refocus(s, change) : change;
        }),

      restore: (id) => {
        get().focus(id);
        set((s) => ({ windows: s.windows.map((w) => (w.id === id ? unminimized(w) : w)) }));
      },

      snap: (id, zone) =>
        set((s) => {
          const g = snapGeometry(zone);
          return {
            windows: s.windows.map((w) =>
              w.id === id
                ? { ...w, ...g, state: zone === "max" ? "maximized" : "normal", restore: w.restore ?? { x: w.x, y: w.y, w: w.w, h: w.h } }
                : w,
            ),
          };
        }),

      place: (id, { x, y, w, h }) =>
        set((s) => ({
          windows: s.windows.map((win) => (win.id === id ? { ...unminimized(win), x, y, w, h, state: "normal", restore: win.restore ?? { x: win.x, y: win.y, w: win.w, h: win.h } } : win)),
        })),

      rename: (id, title) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, title } : w)) })),

      setArgs: (id, args) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, args: { ...w.args, ...args } } : w)) })),

      sendToWorkspace: (id, workspace) =>
        set((s) => {
          const change = { windows: s.windows.map((w) => (w.id === id ? { ...w, workspace } : w)) };
          return s.focused === id ? refocus(s, change) : change;
        }),

      togglePin: (id) =>
        set((s) => {
          const change = { windows: s.windows.map((w) => (w.id === id ? { ...w, pinned: !w.pinned } : w)) };
          return s.focused === id ? refocus(s, change) : change;
        }),

      setWorkspace: (n) => set((s) => refocus(s, { activeWorkspace: n })),

      setWorkspaceCount: (count) =>
        set((s) => {
          const n = Math.max(1, Math.min(MAX_WORKSPACES, count));
          return {
            workspaces: n,
            ...refocus(s, {
              activeWorkspace: Math.min(s.activeWorkspace, n),
              // Windows stranded past the new count come back to the last workspace
              // rather than becoming unreachable.
              windows: s.windows.map((w) => (w.workspace > n ? { ...w, workspace: n } : w)),
            }),
          };
        }),

      cycle: (dir) => {
        const s = get();
        const live = s.windows
          .filter((w) => (w.workspace === s.activeWorkspace || w.pinned) && w.state !== "minimized")
          .sort((a, b) => a.createdAt - b.createdAt);
        if (!live.length) return;
        const i = live.findIndex((w) => w.id === s.focused);
        const next = live[(i + dir + live.length) % live.length];
        get().focus(next.id);
      },

      applyLayout: (layoutId) => {
        const s = get();
        // Front first: z descending. "Main + stack" is only useful if the pane
        // you get is the window you were actually looking at.
        const live = s.windows
          .filter((w) => (w.workspace === s.activeWorkspace || w.pinned) && w.state !== "minimized")
          .sort((a, b) => b.z - a.z);
        if (!live.length) return;
        const rects = tile(layoutId, live.length, workArea(), { gap: 8 });
        // A Map, not findIndex inside the map: the old code was quadratic in
        // the window count, and this runs on every layout keystroke.
        const placed = new Map<string, { x: number; y: number; w: number; h: number }>();
        for (let i = 0; i < live.length; i++) placed.set(live[i].id, rects[i]);

        set({
          lastLayout: layoutId,
          windows: s.windows.map((w) => {
            const r = placed.get(w.id);
            return r
              ? { ...w, ...r, state: "normal" as WindowState, restore: w.restore ?? { x: w.x, y: w.y, w: w.w, h: w.h } }
              : w;
          }),
        });
      },

      // Kept as named commands; both now go through the tested geometry, which
      // also fixes the seam the old floor(v.w / cols) left down the right edge.
      tileAll: () => get().applyLayout("grid"),
      cascadeAll: () => get().applyLayout("cascade"),

      minimizeAll: () =>
        set((s) => ({
          windows: s.windows.map((w) => (w.workspace === s.activeWorkspace || w.pinned ? minimized(w) : w)),
          focused: null,
        })),

      closeAll: () => set((s) => ({ windows: s.windows.filter((w) => w.workspace !== s.activeWorkspace && !w.pinned), focused: null })),

      notify: (n) =>
        set((s) => ({
          notifications: [{ ...n, id: uid(), ts: Date.now() }, ...s.notifications].slice(0, 80),
        })),

      dismiss: (id) => set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) })),
      markAllRead: () => set((s) => ({ notifications: s.notifications.map((n) => ({ ...n, read: true })) })),
      clearNotifications: () => set({ notifications: [] }),
    }),
    {
      name: "webaios.wm.v1",
      storage: batchedStorage(),
      // Notifications are ephemeral; window layout is the thing worth restoring.
      partialize: (s) => ({
        windows: s.windows,
        workspaces: s.workspaces,
        activeWorkspace: s.activeWorkspace,
        topZ: s.topZ,
        focused: s.focused,
      }),
      onRehydrateStorage: () => (state) => {
        // A restored layout from a larger monitor must be pulled back on screen.
        if (state) state.windows = state.windows.map((w) => refit(w, state.workspaces));
      },
    },
  ),
);
