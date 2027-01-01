"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWM } from "@/kernel/wm";
import { useSettings, resolveTokens, resolveTheme } from "@/kernel/settings";
import { getApp } from "@/kernel/registry";
import { useHydrated } from "@/lib/useHydrated";
import { bus } from "@/kernel/bus";
import { ContextMenuHost } from "./ContextMenu";
import { LiveToasts } from "./LiveToasts";
import { useGlobalContextMenu } from "./useGlobalContextMenu";
import { LAYOUTS, type Rect } from "@/lib/zones";
import { WindowFrame } from "./Window";
import { Dock, NARROW_DOCK } from "./Dock";
import { TopBar } from "./TopBar";
import { WidgetLayer } from "./Widgets";
import { Wallpaper } from "./Wallpaper";
import { MobileShell } from "./MobileShell";
import { useViewport } from "@/lib/useViewport";
import { chooseShell, offerPhoneView } from "@/lib/shell-mode";
import { cn } from "@/lib/cn";
import { Icon } from "./icons";
import { CustomizeLayer } from "./CustomizeLayer";
import { DesktopIcons } from "./DesktopIcons";
import { EGGS, useEggs, watchSequences } from "@/lib/easter";
import { installAiosApi } from "@/lib/aios-api";
import { startLate } from "@/lib/late-start";
import { instrumentVfs } from "@/kernel/vfs-signals";
import { installSpanRecorder } from "@/kernel/spans";
import { installActivityRecorder } from "@/kernel/activity";
import { receiveHandoff } from "@/kernel/scenes";
import { installRewind } from "@/kernel/rewind";
import { startWebMcp } from "./webmcp-start";
import { chordMatches } from "@/lib/keyhelp";
import { installViewportFit } from "@/kernel/viewport";
import { installBridgePairing } from "@/kernel/bridge";
import { installOperatorLink } from "@/kernel/operator-link";
import { ScreenFitNotice } from "./ScreenFitNotice";
import { MotionLayer } from "./MotionLayer";
// Parts the first screen does not need load apart from it (see lazy-parts.tsx).
import { Launcher, CommandPalette, ShortcutSheet, PetLayer, Overview, SwitcherHud, SnapRest, PinPicker, preloadShellParts } from "./lazy-parts";

export function Desktop() {
  const hydrated = useHydrated();
  const vp = useViewport();
  const wm = useWM.getState();
  const windows = useWM((s) => s.windows);
  const activeWorkspace = useWM((s) => s.activeWorkspace);
  const settings = useSettings();
  const [launcher, setLauncher] = useState(false);
  const [palette, setPalette] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [overview, setOverview] = useState(false);
  const closeOverview = useCallback(() => setOverview(false), []);
  /** How often the window.cycle keys were pressed in a row; 0 while they are not. */
  const [cycling, setCycling] = useState(0);
  const endCycling = useCallback(() => setCycling(0), []);
  const [rest, setRest] = useState<{ windowId: string; free: Rect } | null>(null);
  const closeRest = useCallback(() => setRest(null), []);
  // One document-level listener owns every right-click in the OS.
  useGlobalContextMenu();
  const funMode = settings.funMode;

  // ── Token application ─────────────────────────────────────────────────────
  // Every appearance setting lands on <html> as a custom property. This is the
  // single place styling is applied; nothing else writes inline colours.
  // A LAYOUT effect: the wallpapers below read these properties in their own effects,
  // and a child's effect runs before its parent's. With a plain effect the wallpaper
  // painted the previous theme's colours, and the dark defaults after every reload.
  useLayoutEffect(() => {
    if (!hydrated) return;
    const root = document.documentElement;
    const tokens = resolveTokens(settings);
    for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
    root.dataset.motion = settings.motion ? "1" : "0";
    // From the theme's own flag, so every light theme (and a generated or profile
    // one) gets light native controls and the readable status text colours.
    const scheme = resolveTheme(settings).dark ? "dark" : "light";
    root.style.colorScheme = scheme;
    root.dataset.scheme = scheme;
  }, [hydrated, settings]);

  // ── Light or dark as the device is set ────────────────────────────────────
  const { followSystemTheme, themeId } = settings;
  const followed = useRef(false);
  useEffect(() => {
    if (!hydrated || !followSystemTheme) { followed.current = false; return; }
    const q = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const s = useSettings.getState();
      if (resolveTheme(s).dark !== q.matches) s.applyTheme(q.matches ? s.darkTheme : s.lightTheme);
    };
    // Already following, and the theme is now of the other kind: somebody chose it.
    if (followed.current && resolveTheme(useSettings.getState()).dark !== q.matches) { useSettings.getState().set("followSystemTheme", false); return; }
    apply();
    followed.current = true;
    const change = () => { followed.current = false; apply(); followed.current = true; };
    q.addEventListener("change", change);
    return () => q.removeEventListener("change", change);
  }, [hydrated, followSystemTheme, themeId]);

  // ── External control surface ──────────────────────────────────────────────
  // Installed as early as the shell mounts so automation, the console and the
  // harness all have the same way in. See lib/aios-api.ts for why this exists.
  useEffect(() => {
    installViewportFit();
    installBridgePairing();
    installOperatorLink();
    installAiosApi();
    // The span ring is the OS's, not Observatory's. A trace lost by closing a
    // window is exactly the trace you wanted afterwards.
    const stopSpans = installSpanRecorder(bus);
    // What the user deliberately does, kept in this browser, feeding For You.
    const stopActivity = installActivityRecorder();
    // Web-AIOS as tools for the browser's own agent, where WebMCP exists.
    const stopWebMcp = startWebMcp();
    // The VFS does not publish its writes, so a file trigger would otherwise
    // never receive a signal. Wrapping the store once at boot is what puts
    // them on the bus.
    instrumentVfs();
    const stopTriggers = startLate();
    const stopPreload = preloadShellParts();
    return () => { stopSpans(); stopActivity(); stopTriggers(); stopWebMcp(); stopPreload(); };
  }, []);

  // ── Handoff ───────────────────────────────────────────────────────────────
  // Opened from a "hand off this desktop" link? Offer what it carries. Waits
  // for hydration so the offer is not raced by the persisted window list.
  useEffect(() => {
    if (!hydrated) return;
    receiveHandoff();
    // Snapshots start only after hydration, so the first one is the user's
    // real state and not the empty defaults.
    return installRewind();
  }, [hydrated]);

  // ── Startup apps ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!hydrated) return;
    const fresh = useWM.getState().windows.length === 0;
    if (!fresh) return;
    for (const id of settings.startupApps) {
      const app = getApp(id);
      if (app) wm.open(id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton });
    }
    // Intentionally boot-only: re-running on every settings change would
    // re-open apps the user just closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // ── Keybindings ───────────────────────────────────────────────────────────
  // Pure and tested in lib/keyhelp.ts; window.cycle lets an extra Shift
  // through, so Shift reverses the cycle.
  const matches = useCallback((e: KeyboardEvent, binding: string, allowShift = false) => chordMatches(e, binding, allowShift), []);

  useEffect(() => {
    if (!hydrated) return;
    const onKey = (e: KeyboardEvent) => {
      const kb = settings.keybinds;
      const { focused, workspaces, activeWorkspace } = useWM.getState();
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement)?.tagName) || (e.target as HTMLElement)?.isContentEditable;

      // The palette and launcher must work even from inside a text field —
      // that is the whole point of a global command surface.
      if (matches(e, kb["palette.open"])) { e.preventDefault(); setPalette((v) => !v); setLauncher(false); return; }
      if (matches(e, kb["launcher.open"])) { e.preventDefault(); setLauncher((v) => !v); setPalette(false); return; }
      if (kb["find.open"] && matches(e, kb["find.open"])) { e.preventDefault(); bus.emit("app:open", { appId: "find", args: {} }); bus.emit("shell:show-app", { appId: "find" }); return; }
      // The code editor has Ctrl+/ for a comment, as every editor does. What it took is not taken again.
      if (kb["shell.shortcuts"] && !e.defaultPrevented && matches(e, kb["shell.shortcuts"])) { e.preventDefault(); setSheet((v) => !v); return; }
      // Looking at the windows writes nothing, so these work from a text field too: Calculator opens with the
      // cursor in one. A key with no modifier is still a letter there.
      if (!typing || e.ctrlKey || e.metaKey || e.altKey) {
        if (kb["window.overview"] && matches(e, kb["window.overview"])) { e.preventDefault(); setOverview((v) => !v); return; }
        if (kb["shell.quickSettings"] && matches(e, kb["shell.quickSettings"])) { e.preventDefault(); bus.emit("shell:quick-settings"); return; }
      }
      if (typing) return;
      // "?" is the web's convention for "show the shortcuts" (GitHub, Gmail).
      // Only outside text fields, and only when no window has claimed it:
      // Settings opens its own copy on "?".
      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.defaultPrevented) { e.preventDefault(); setSheet(true); return; }

      const act: Array<[string, () => void]> = [
        ["window.close", () => focused && wm.close(focused)],
        ["window.maximize", () => focused && wm.toggleMaximize(focused)],
        ["window.minimize", () => focused && wm.minimize(focused)],
        ["window.cycle", () => { wm.cycle(e.shiftKey ? -1 : 1); setCycling((n) => n + 1); }],
        ["window.snapLeft", () => focused && wm.snap(focused, "left")],
        ["window.snapRight", () => focused && wm.snap(focused, "right")],
        ["window.tile", () => wm.tileAll()],
        ["workspace.next", () => wm.setWorkspace(Math.min(workspaces, activeWorkspace + 1))],
        ["workspace.prev", () => wm.setWorkspace(Math.max(1, activeWorkspace - 1))],
        ["shell.settings", () => wm.open("settings", { title: "Settings", icon: "settings", singleton: true, size: { w: 960, h: 680 } })],
        ["shell.showDesktop", () => wm.minimizeAll()],
      ];
      for (const [id, run] of act) {
        if (kb[id] && matches(e, kb[id], id === "window.cycle")) { e.preventDefault(); run(); return; }
      }

      // ⌘/Ctrl + Alt + 1..7 applies a tiling layout.
      //
      // Checked BEFORE the workspace shortcut below, and matched on e.code
      // rather than e.key, for two separate reasons. Order: the workspace rule
      // is `(metaKey || ctrlKey) && digit`, which Ctrl+Alt+1 also satisfies, so
      // testing it first would swallow every layout binding and change desktop
      // instead. Code: holding Alt on macOS rewrites e.key, so Alt+1 arrives as
      // "\u00a1" and a /^[1-9]$/ test never fires.
      if ((e.metaKey || e.ctrlKey) && e.altKey) {
        const m = /^Digit([1-9])$/.exec(e.code);
        const layout = m ? LAYOUTS[Number(m[1]) - 1] : undefined;
        if (layout) { e.preventDefault(); wm.applyLayout(layout.id); return; }
      }

      // ⌘1..9 jumps straight to a workspace.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && /^[1-9]$/.test(e.key)) {
        const n = Number(e.key);
        if (n <= workspaces) { e.preventDefault(); wm.setWorkspace(n); }
      }
      if (e.key === "Escape") { setLauncher(false); setPalette(false); setSheet(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hydrated, settings.keybinds, wm, matches]);

  // ── Easter eggs ───────────────────────────────────────────────────────────
  // One listener for every sequence-based secret, gated on funMode — an OS
  // that starts cycling colours mid-demo because someone typed the wrong word
  // is not charming.
  //
  // Settings are read through getState() rather than closed over. Depending on
  // the settings object re-subscribes this listener on every change, and the
  // partial key sequence lives inside the subscription — so party mode, which
  // writes an accent every 120ms, silently made every other sequence
  // impossible to finish.
  useEffect(() => {
    if (!hydrated || !funMode) return;
    return watchSequences((id) => {
      const egg = EGGS.find((e) => e.id === id);
      if (egg && useEggs.getState().find(id)) {
        bus.emit("notify", { title: `Secret found: ${egg.name}`, body: egg.reveal, kind: "success" });
      }
      runEgg(id, useSettings.getState());
    });
  }, [hydrated, funMode]);

  // The void: clear every icon off the desktop and something notices.
  useEffect(() => {
    if (!hydrated || !funMode) return;
    if (settings.desktopItems.length === 0 && useEggs.getState().find("void")) {
      bus.emit("notify", { title: "Secret found: The void", body: "Nothing left but the wallpaper. Restful, isn't it.", kind: "info" });
    }
  }, [hydrated, funMode, settings.desktopItems.length]);

  // ── Cross-app messaging ───────────────────────────────────────────────────
  useEffect(() => {
    const offOpen = bus.on("app:open", (p) => {
      const { appId, args } = (p ?? {}) as { appId?: string; args?: Record<string, unknown> };
      const app = appId ? getApp(appId) : null;
      if (app) wm.open(app.id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton, args });
    });
    const offNotify = bus.on("notify", (p) => {
      const n = (p ?? {}) as { title?: string; body?: string; kind?: "info" | "success" | "warn" | "error"; appId?: string; target?: { appId: string; args?: Record<string, unknown>; windowId?: string }; jobId?: string };
      if (n.title) wm.notify({ title: n.title, body: n.body, kind: n.kind ?? "info", appId: n.appId, target: n.target, jobId: n.jobId });
    });
    const offSheet = bus.on("shortcuts:open", () => setSheet(true));
    const offAll = bus.on("shell:overview", () => setOverview((v) => !v));
    const offRest = bus.on("shell:snap-rest", (p) => setRest(p as { windowId: string; free: Rect }));
    return () => { offOpen(); offNotify(); offSheet(); offAll(); offRest(); };
  }, [wm]);

  const visible = useMemo(
    () => windows.filter((w) => w.pinned || w.workspace === activeWorkspace),
    [windows, activeWorkspace],
  );

  if (!hydrated) {
    return (
      <div className="grid h-screen w-screen place-items-center bg-[var(--bg)] text-[var(--muted)]">
        <div className="flex items-center gap-3">
          <span className="inline-block h-5 w-5 rounded-full border-2 border-[var(--accent)] border-t-transparent" style={{ animation: "os-spin 700ms linear infinite" }} />
          Starting Web-AIOS…
        </div>
      </div>
    );
  }

  // Below tablet width the floating-window metaphor stops working, so the shell
  // swaps to the phone paradigm. Same kernel, same apps — different presentation.
  //
  // The rule lives in lib/shell-mode.ts: width alone kept a phone turned on its
  // side (still under 768px wide) in the phone view forever, so "auto" gives a
  // sideways phone the full desktop, and the Phone & Screen setting can force
  // either shell.
  if (chooseShell(settings.phoneMode, vp) === "mobile") return <MobileShell />;

  return (
    <div
      className={cn("os-root overflow-hidden", !settings.motion && "motion-off")}
    >
      <Wallpaper />
      <WidgetLayer />

      <DesktopIcons topInset={settings.topBarVisible ? 40 + vp.safeTop : vp.safeTop} />

      {visible.map((w) => <WindowFrame key={w.id} win={w} />)}

      <PetLayer />
      <CustomizeLayer />
      <MotionLayer />
      <ScreenFitNotice top="calc(var(--os-top) + 8px)" />

      <TopBar onLauncher={() => setLauncher((v) => !v)} onPalette={() => setPalette((v) => !v)} />
      <Dock onLauncher={() => setLauncher((v) => !v)} />
      {launcher && <Launcher onClose={() => setLauncher(false)} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      {overview && <Overview onClose={closeOverview} />}
      {cycling > 0 && <SwitcherHud press={cycling} onDone={endCycling} />}
      {rest && <SnapRest windowId={rest.windowId} free={rest.free} onClose={closeRest} />}
      {sheet && <ShortcutSheet global onClose={() => setSheet(false)} />}

      <ContextMenuHost />
      <LiveToasts />
      <PinPicker />

      {/* Minimized windows live in a tray so nothing can be lost. */}
      <MinimizedTray />

      {/* A phone forced into the desktop needs a way back that does not
          depend on finding the setting inside a window. */}
      {offerPhoneView(settings.phoneMode, vp) && (
        <button
          onClick={() => settings.set("phoneMode", vp.landscape ? "phone" : "auto")}
          className="os-btn fixed z-[9500] !px-2 !py-1 text-[11px]"
          style={{ right: "max(env(safe-area-inset-right, 0px), 10px)", bottom: "calc(max(env(safe-area-inset-bottom, 0px), 10px) + 80px)" /* clear of the dock */ }}
          aria-label="Switch to phone view"
          title="Switch to phone view"
        >
          <Icon name="home" size={12} className="mr-1" />Phone view
        </button>
      )}
    </div>
  );
}

/** What each secret actually does.
 *
 *  Every one is reversible and none of them destroys anything: "gravity"
 *  rearranges icons you can put back with Tidy, and the two visual ones wear
 *  off or toggle. A prank that costs the user work is not a prank. */
function runEgg(id: string, settings: ReturnType<typeof useSettings.getState>) {
  if (id === "konami") {
    settings.set("petVisible", true);
    if (settings.pet === "none") settings.set("pet", "dragon");
    settings.set("petDetail", "expressive");
    return;
  }
  if (id === "matrix") {
    const prev = { wallpaper: settings.wallpaper, theme: settings.themeId };
    settings.applyTheme("matrix");
    settings.set("wallpaper", "grid");
    // Twenty seconds is long enough to enjoy and short enough that nobody has
    // to work out how to undo it.
    setTimeout(() => { settings.applyTheme(prev.theme); settings.set("wallpaper", prev.wallpaper); }, 20000);
    return;
  }
  if (id === "party") {
    const root = document.documentElement;
    if (root.dataset.party === "1") { delete root.dataset.party; settings.set("accent", null); return; }
    root.dataset.party = "1";
    let hue = 0;
    const tick = () => {
      if (root.dataset.party !== "1") return;
      hue = (hue + 7) % 360;
      settings.set("accent", `hsl(${hue} 85% 62%)`);
      setTimeout(tick, 120);
    };
    tick();
    return;
  }
  if (id === "gravity") {
    // Drop every icon to the floor, keeping its column.
    const floor = window.innerHeight - 200;
    settings.moveDesktopItems(
      settings.desktopItems.map((d, i) => ({ id: d.id, x: d.x, y: floor - (i % 3) * 4 })),
    );
  }
}

function MinimizedTray() {
  const wm = useWM();
  const dockPosition = useSettings((s) => s.dockPosition);
  const vp = useViewport();
  const mins = wm.windows.filter((w) => w.state === "minimized" && (w.pinned || w.workspace === wm.activeWorkspace));
  // On narrow screens the dock shows these itself (Dock.tsx, NARROW_DOCK).
  if (!mins.length || vp.w < NARROW_DOCK) return null;
  return (
    <div
      className="glass fixed z-[8900] flex max-w-[70vw] gap-1.5 overflow-x-auto p-1.5"
      style={{
        borderRadius: "var(--radius)",
        left: "50%",
        transform: "translateX(-50%)",
        bottom: dockPosition === "bottom" ? "calc(var(--dock-size) + 14px + max(8px, var(--sa-b)))" : "max(12px, var(--sa-b))",
      }}
    >
      {mins.map((w) => (
        <button key={w.id} onClick={() => wm.restore(w.id)} className="os-btn !py-1 text-[11px]" title={`Restore ${w.title}`}>
          <Icon name={w.icon} size={12} className="mr-1" />
          <span className="max-w-28 truncate">{w.title}</span>
        </button>
      ))}
    </div>
  );
}

