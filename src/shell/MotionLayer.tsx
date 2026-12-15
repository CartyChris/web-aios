"use client";

import { lazy, Suspense, useEffect } from "react";
import { useWM } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { preloadApp } from "@/kernel/registry";
import { bus } from "@/kernel/bus";
import { notePress, farewell, hop, celebrate } from "./motion";

// After the desktop is up: the calendar rules behind it are not needed to show one.
const RingLayer = lazy(() => import("./RingLayer").then((m) => ({ default: m.RingLayer })));

/** Watches the window list and animates what changed, so every route to it (mouse, keys,
 *  palette, an agent) moves the same way. Also warms up app code before it is needed:
 *  under the pointer at once, the dock's apps when the browser is idle. Renders nothing. */
export function MotionLayer() {
  useEffect(() => {
    const off = useWM.subscribe((s, prev) => {
      if (s.windows === prev.windows) return;
      const now = new Map(s.windows.map((w) => [w.id, w]));
      const before = new Set(prev.windows.map((w) => w.id));
      const gone = prev.windows.filter((w) => w.state !== "minimized" && (w.pinned || w.workspace === prev.activeWorkspace) && (!now.has(w.id) || now.get(w.id)?.state === "minimized"));
      // Clearing the whole desktop is one act: a few stand-ins say it, thirty would stutter.
      for (const w of gone.slice(-6)) farewell(w, w.appId, now.has(w.id));
      for (const w of s.windows) if (!before.has(w.id)) hop(w.appId);
    });
    const onDown = (e: PointerEvent) => notePress(e.clientX, e.clientY);
    const onOver = (e: PointerEvent) => {
      const id = (e.target as Element | null)?.closest?.<HTMLElement>("[data-app-id]")?.dataset.appId;
      if (id) preloadApp(id);
    };
    const offParty = bus.on("celebrate", (p) => { const o = (p ?? {}) as { x?: number; y?: number }; celebrate(o.x, o.y); });
    const offSecret = bus.on("notify", (n) => { if (/Secret found/.test(`${(n as { title?: string }).title ?? ""} ${(n as { body?: string }).body ?? ""}`)) celebrate(); });
    window.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerover", onOver, { passive: true });
    const warm = () => { for (const id of useSettings.getState().dockApps) preloadApp(id); };
    const ric = window.requestIdleCallback ? window.requestIdleCallback(warm, { timeout: 4000 }) : window.setTimeout(warm, 1500);
    return () => {
      off(); offParty(); offSecret();
      window.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerover", onOver);
      if (window.cancelIdleCallback) window.cancelIdleCallback(ric); else clearTimeout(ric);
    };
  }, []);
  return <Suspense fallback={null}><RingLayer /></Suspense>;
}
