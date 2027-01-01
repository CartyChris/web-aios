"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { lazyPart, typeAhead } from "@/kernel/lazypart";
import { whenIdle } from "@/kernel/idle";
import { useSettings } from "@/kernel/settings";
import { bus } from "@/kernel/bus";
import { preloadAiosChat } from "./aios-chat-part";
import { ModelPicker } from "./model-picker-part";
// Types only: a type import is not a load, so these name the props without pulling the files in.
import type { CommandPalette as CommandPaletteFn } from "./CommandPalette";
import type { Launcher as LauncherFn } from "./Launcher";
import type { ShortcutSheet as ShortcutSheetFn } from "./ShortcutSheet";
import type { Overview as OverviewFn } from "./Overview";
import type { SwitcherHud as SwitcherHudFn } from "./SwitcherHud";
import type { SnapRest as SnapRestFn } from "./SnapMenu";
import type { QuickSettings as QuickSettingsFn } from "./QuickSettings";
import type { DockPeek as DockPeekFn } from "./DockPeek";
import type { PinPicker as PinPickerFn } from "./PinPicker";
import type { TodayPanel as TodayPanelFn } from "./today";

/* Parts of the shell that the first screen does not need. Each used to be imported by
   Desktop.tsx and MobileShell.tsx, so its bytes were part of what a phone downloads
   before anything can be tapped. tests/perf-startup.test.mjs keeps them out. */

/** The palette's frame with a focused box, shown while its code is still downloading. What is
 *  typed here is what the palette opens with. */
function PaletteWaiting({ onClose }: ComponentProps<typeof CommandPaletteFn>) {
  // Cleared on the way out. The palette reads it while rendering, which is before this runs.
  useEffect(() => () => { typeAhead.text = ""; }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label="Command palette" aria-busy="true" className="os-scrim fixed inset-0 z-[9700] flex justify-center px-4" style={{ paddingTop: "max(12vh, calc(var(--sa-t) + 16px))" }} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass h-fit w-full max-w-2xl overflow-hidden" style={{ borderRadius: "var(--radius)", boxShadow: "var(--os-elev-3)" }}>
        <input
          autoFocus
          onChange={(e) => { typeAhead.text = e.target.value; }}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
          /* Not the palette's own placeholder: tests/perf-startup finds the palette by it. */
          placeholder="Type to search…"
          aria-label="Search commands, apps, themes and files"
          className="w-full bg-transparent px-4 py-3.5 text-[15px] outline-none"
        />
      </div>
    </div>
  );
}

const Palette = lazyPart<ComponentProps<typeof CommandPaletteFn>>(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })), PaletteWaiting);
const LauncherPart = lazyPart<ComponentProps<typeof LauncherFn>>(() => import("./Launcher").then((m) => ({ default: m.Launcher })));
const Sheet = lazyPart<ComponentProps<typeof ShortcutSheetFn>>(() => import("./ShortcutSheet").then((m) => ({ default: m.ShortcutSheet })));
const Pets = lazyPart<object>(() => import("./pets").then((m) => ({ default: m.PetLayer })));

export const Overview = lazyPart<ComponentProps<typeof OverviewFn>>(() => import("./Overview").then((m) => ({ default: m.Overview })));
export const SwitcherHud = lazyPart<ComponentProps<typeof SwitcherHudFn>>(() => import("./SwitcherHud").then((m) => ({ default: m.SwitcherHud })));
export const SnapRest = lazyPart<ComponentProps<typeof SnapRestFn>>(() => import("./SnapMenu").then((m) => ({ default: m.SnapRest })));
export const QuickSettings = lazyPart<ComponentProps<typeof QuickSettingsFn>>(() => import("./QuickSettings").then((m) => ({ default: m.QuickSettings })));
export const TodayPanel = lazyPart<ComponentProps<typeof TodayPanelFn>>(() => import("./today").then((m) => ({ default: m.TodayPanel })));

export const DockPeek = lazyPart<ComponentProps<typeof DockPeekFn>>(() => import("./DockPeek").then((m) => ({ default: m.DockPeek })));
export const PhoneToday = lazyPart<object>(() => import("./today").then((m) => ({ default: m.PhoneToday })));

const Pin = lazyPart<ComponentProps<typeof PinPickerFn>>(() => import("./PinPicker").then((m) => ({ default: m.PinPicker })));
/** Fetched the first time it is asked for. That first request is handed to it; it hears later ones itself. */
export function PinPicker() {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => bus.on("desktop:pin-picker", (p) => { const at = (p ?? {}) as { x?: number; y?: number }; setStart((s) => s ?? { x: at.x ?? 80, y: at.y ?? 80 }); }), []);
  return start ? <Pin start={start} /> : null;
}

export const CommandPalette = Palette;
export const Launcher = LauncherPart;
export const ShortcutSheet = Sheet;

/** The pet is off unless the person switched it on, and a pet that is off draws nothing and
 *  runs nothing, so its 50 KB is not fetched at all until then. */
export function PetLayer() {
  const on = useSettings((s) => s.petVisible);
  return on ? <Pets /> : null;
}

/** Fetch what a key press will need, so the first Cmd+K does not wait for the network. Not at once:
 *  measured on a phone-sized profile, doing it the moment the shell was up put 4 more long tasks
 *  in the way of the first taps and shared the slow link with whatever app was being opened.
 *  A few seconds in, the person is using the desktop and the browser has nothing else to do. */
export const PRELOAD_DELAY_MS = 4000;
export function preloadShellParts(): () => void {
  let stop = () => {};
  const t = setTimeout(() => { stop = whenIdle(() => { for (const p of [Palette.preload, LauncherPart.preload, Sheet.preload, ModelPicker.preload, Overview.preload, SwitcherHud.preload, DockPeek.preload, QuickSettings.preload, TodayPanel.preload, preloadAiosChat]) void p().catch(() => {}); }); }, PRELOAD_DELAY_MS);
  return () => { clearTimeout(t); stop(); };
}
