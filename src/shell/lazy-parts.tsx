"use client";

import type { ComponentProps } from "react";
import { lazyPart } from "@/kernel/lazypart";
import { whenIdle } from "@/kernel/idle";
import { useSettings } from "@/kernel/settings";
// Types only: a type import is not a load, so these name the props without pulling the files in.
import type { CommandPalette as CommandPaletteFn } from "./CommandPalette";
import type { Launcher as LauncherFn } from "./Launcher";
import type { ShortcutSheet as ShortcutSheetFn } from "./ShortcutSheet";

/* Parts of the shell that the first screen does not need. Each used to be imported by
   Desktop.tsx and MobileShell.tsx, so its bytes were part of what a phone downloads
   before anything can be tapped. tests/perf-startup.test.mjs keeps them out. */

const Palette = lazyPart<ComponentProps<typeof CommandPaletteFn>>(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));
const LauncherPart = lazyPart<ComponentProps<typeof LauncherFn>>(() => import("./Launcher").then((m) => ({ default: m.Launcher })));
const Sheet = lazyPart<ComponentProps<typeof ShortcutSheetFn>>(() => import("./ShortcutSheet").then((m) => ({ default: m.ShortcutSheet })));
const Pets = lazyPart<object>(() => import("./pets").then((m) => ({ default: m.PetLayer })));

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
  const t = setTimeout(() => { stop = whenIdle(() => { for (const p of [Palette, LauncherPart, Sheet]) void p.preload().catch(() => {}); }); }, PRELOAD_DELAY_MS);
  return () => { clearTimeout(t); stop(); };
}
