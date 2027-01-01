"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { APPS } from "@/kernel/registry";
import { useWM } from "@/kernel/wm";
import { bus } from "@/kernel/bus";
import { goTo } from "@/kernel/jobs";
import { openFile } from "@/kernel/openfile";
import { findFiles, isLoose, rankCommands } from "@/lib/palette-search";
import { KIND_LABELS, type Excerpt, type Hit } from "@/lib/search-all";
import { resolveTheme, useSettings } from "@/kernel/settings";
import { chooseShell } from "@/lib/shell-mode";
import { chordKeys } from "@/lib/keyhelp";
import { useViewport } from "@/lib/useViewport";
import { toggleScheme } from "./QuickSettings";
import { isMacLike } from "./ShortcutSheet";
import { useVFS } from "@/kernel/vfs";
import { WALLPAPERS } from "@/kernel/themes";
import { useCustomThemes, allThemes } from "@/kernel/customthemes";
import { useScenes } from "@/kernel/scenes";
import { LAYOUTS } from "@/lib/zones";
import { SNAP_ZONES } from "@/lib/shellnav";
import { describeScene } from "@/lib/scenes";
import { cn } from "@/lib/cn";
import { Icon } from "./icons";
import { Marked } from "./Marked";
import { turnOnLinux, turnOffLinux } from "@/kernel/linux";
import { typeAhead } from "@/kernel/lazypart";

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  /** Optional glyph from the icon set, shown at the head of the row. */
  icon?: string;
  run: () => void;
}
/** `line`: for a match inside something saved, the words around it. */
interface Row extends Command { line?: Excerpt }

/** How many matches inside saved things are listed. Find shows the rest. */
const EVERYWHERE = 6;

/** One palette over apps, windows, settings, themes and the filesystem.
 *  Ranking is a simple subsequence match with a bonus for prefix hits — good
 *  enough that "dkl" finds "Dock position: left" without a fuzzy library. */
/** Mounted only while open, so query and selection start fresh each time. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const wm = useWM();
  const settings = useSettings();
  const vfs = useVFS();
  // Starts with whatever was typed while this file was still downloading.
  const [q, setQ] = useState(() => typeAhead.text);
  /** The row picked by hand. By id, because matches from inside files arrive late and move the rows. */
  const [picked, setPicked] = useState<string | null>(null);
  /** Enter was pressed for this query while the only matches so far were scattered letters. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [inside, setInside] = useState<{ q: string; hits: Hit[] } | null>(null);

  // The search over what is saved loads and runs after a pause in typing, so it never holds up
  // the commands. An answer that arrives for an earlier query is dropped.
  useEffect(() => {
    if (q.trim().length < 2) return;
    let on = true;
    const t = setTimeout(() => {
      import("@/kernel/search").then((m) => m.searchAll(q, { limit: EVERYWHERE + 4 })).then(
        // Matches for some of the words would drown a command such as "dock left".
        (r) => { if (on) setInside({ q, hits: r.partial ? [] : r.hits }); },
        () => { if (on) setInside({ q, hits: [] }); },
      );
    }, 150);
    return () => { on = false; clearTimeout(t); };
  }, [q]);

  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  // See Personalize: allThemes() reads the custom-theme store through
  // getState(), so the subscription has to be explicit.
  const generatedThemes = useCustomThemes((s) => s.themes);
  const scenes = useScenes((s) => s.scenes);
  const phone = chooseShell(settings.phoneMode, useViewport()) === "mobile";
  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [];

    for (const app of APPS) {
      out.push({
        id: `open:${app.id}`,
        label: `Open ${app.name}`,
        hint: app.description,
        group: "Apps",
        icon: app.icon,
        run: () => {
          wm.open(app.id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton });
          // The phone shows one app at a time and has to be told to leave its home screen.
          bus.emit("shell:show-app", { appId: app.id });
        },
      });
    }

    for (const w of wm.windows) {
      out.push({
        id: `focus:${w.id}`,
        label: `Go to ${w.title}`,
        hint: `Workspace ${w.workspace}`,
        group: "Windows",
        icon: w.icon,
        run: () => goTo({ appId: w.appId, windowId: w.id }),
      });
    }

    for (const t of allThemes(generatedThemes)) {
      out.push({ id: `theme:${t.id}`, label: `Theme: ${t.name}`, hint: t.dark ? "dark" : "light", group: "Appearance", icon: "personalize", run: () => settings.applyTheme(t.id) });
    }
    for (const wp of WALLPAPERS) {
      out.push({ id: `wall:${wp.id}`, label: `Wallpaper: ${wp.name}`, group: "Appearance", icon: "wallpaper", run: () => settings.set("wallpaper", wp.id) });
    }
    for (const pos of ["bottom", "left", "right", "top", "hidden"] as const) {
      out.push({ id: `dock:${pos}`, label: `Dock position: ${pos}`, group: "Appearance", icon: "layout", run: () => settings.set("dockPosition", pos) });
    }

    // Linux in this tab, and the person's own computer through the bridge.
    out.push(
      { id: "linux:on", label: "Turn on Linux", hint: "a real Linux kernel in this tab", group: "System", icon: "linux", run: () => { void turnOnLinux(); bus.emit("app:open", { appId: "linux" }); } },
      { id: "linux:off", label: "Turn off Linux", group: "System", icon: "power", run: () => void turnOffLinux() },
      { id: "bridge:connect", label: "Connect my computer (Bridge)", hint: "terminals, local models, no CORS", group: "System", icon: "bridge", run: () => bus.emit("app:open", { appId: "bridge" }) },
      ...[["claude", "Claude Code"], ["codex", "Codex"], ["kimi", "Kimi Code"], ["gemini", "Gemini CLI"], ["shell", "a shell on my computer"]].map(([id, name]) => ({
        id: `console:${id}`, label: `Start ${name}`, hint: "Agent Console, on your computer", group: "Agents", icon: "terminal",
        run: () => bus.emit("app:open", { appId: "console", args: { start: id } }),
      })),
    );

    // Snap the window that has focus: the zones that drag-to-snap and the
    // window.snapLeft and window.snapRight keys already use, for anyone who
    // has no keyboard shortcut handy (a tablet) or has not learned them.
    const target = wm.focused;
    out.push(
      ...(target
        ? SNAP_ZONES.map(({ zone, label }) => ({
            id: `snap:${zone}`,
            label: `Snap window: ${label}`,
            hint: "the focused window",
            group: "Window",
            icon: "layout",
            run: () => wm.snap(target, zone),
          }))
        : []),
      ...LAYOUTS.map((l) => ({
        id: `layout:${l.id}`,
        label: `Layout: ${l.name}`,
        hint: l.hint,
        group: "Window",
        icon: "layout",
        run: () => wm.applyLayout(l.id),
      })),
      ...scenes.map((sc) => ({
        id: `scene:${sc.id}`,
        label: `Scene: ${sc.name}`,
        hint: describeScene(sc),
        group: "Scenes",
        icon: "backup",
        run: () => useScenes.getState().restore(sc.id, { replace: true }),
      })),
      {
        id: "scene.save",
        label: "Save this arrangement as a scene",
        hint: "Every window on every desktop, restorable later",
        group: "Scenes",
        icon: "save",
        run: () => useScenes.getState().save(`Scene ${new Date().toLocaleString()}`),
      },
      { id: "sys.shortcuts", label: "Show keyboard shortcuts", hint: "? anywhere, or the cheat-sheet binding", group: "System", icon: "keyboard", run: () => bus.emit("shortcuts:open") },
      { id: "set.scheme", label: resolveTheme(settings).dark ? "Switch to light" : "Switch to dark", hint: "Goes back to the theme of that kind you used last", group: "Appearance", icon: "half", run: toggleScheme },
      { id: "set.dnd", label: `Do not disturb: turn ${settings.dnd ? "off" : "on"}`, hint: "Notices wait in the bell", group: "System", icon: "bell", run: () => settings.set("dnd", !settings.dnd) },
      // The phone has its own app switcher, and no top bar to open these from.
      ...(phone ? [] : [
        { id: "wm.overview", label: "All windows and desktops", hint: chordKeys(settings.keybinds["window.overview"] ?? "", isMacLike()).join(" ") || undefined, group: "Window", icon: "layout", run: () => bus.emit("shell:overview") },
        { id: "sys.quick", label: "Quick settings", group: "System", icon: "settings", run: () => bus.emit("shell:quick-settings") },
      ]),
      { id: "wm.tile", label: "Tile all windows", group: "Window", run: () => wm.tileAll() },
      { id: "wm.cascade", label: "Cascade all windows", group: "Window", run: () => wm.cascadeAll() },
      { id: "wm.minAll", label: "Show desktop (minimize all)", group: "Window", run: () => wm.minimizeAll() },
      { id: "wm.closeAll", label: "Close all windows on this workspace", group: "Window", run: () => wm.closeAll() },
      { id: "set.motion", label: `Animations: turn ${settings.motion ? "off" : "on"}`, group: "Appearance", run: () => settings.set("motion", !settings.motion) },
      { id: "set.glassUp", label: "Increase glass blur", group: "Appearance", run: () => settings.set("glass", Math.min(40, settings.glass + 4)) },
      { id: "set.glassDown", label: "Decrease glass blur", group: "Appearance", run: () => settings.set("glass", Math.max(0, settings.glass - 4)) },
      { id: "set.scaleUp", label: "Increase UI scale", group: "Appearance", run: () => settings.set("uiScale", Math.min(1.6, +(settings.uiScale + 0.1).toFixed(2))) },
      { id: "set.scaleDown", label: "Decrease UI scale", group: "Appearance", run: () => settings.set("uiScale", Math.max(0.75, +(settings.uiScale - 0.1).toFixed(2))) },
      { id: "set.reset", label: "Reset all personalization", hint: "Asks first. Keeps AI settings and keys", group: "System", run: () => {
        if (confirm("Reset the look, desktop icons, widgets and shortcuts to how they came? Your AI settings and keys, files and chats are kept.")) settings.reset();
      } },
      {
        id: "sys.export",
        label: "Download full backup",
        hint: "Files, chats, tasks, apps and settings, without keys",
        group: "System",
        icon: "download",
        run: () => { void import("@/kernel/backup").then((m) => m.downloadBackup()).catch(() => bus.emit("notify", { title: "No backup was made", body: "Check the connection and try again.", kind: "error" })); },
      },
    );

    for (let i = 1; i <= wm.workspaces; i++) {
      out.push({ id: `ws:${i}`, label: `Switch to workspace ${i}`, group: "Workspaces", icon: "workspaces", run: () => wm.setWorkspace(i) });
    }

    if (q.trim().length > 1) {
      for (const f of findFiles(Object.values(vfs.nodes), q, 8, false)) {
        out.push({ id: `file:${f.path}`, label: `Open ${f.name}`, hint: f.path, group: "Files", icon: "file", run: () => openFile(f.path) });
      }
    }

    return out;
  }, [wm, settings, vfs, q, generatedThemes, scenes, phone]);

  const searching = q.trim().length > 1 && inside?.q !== q;
  const results = useMemo<Row[]>(() => {
    const named = new Set(commands.map((c) => c.id));
    const hits = inside?.q === q ? inside.hits.filter((h) => !named.has(h.doc.id)).slice(0, EVERYWHERE) : [];
    const ranked = rankCommands<Row>([
      ...commands,
      ...hits.map((h) => ({
        id: `in:${h.doc.id}`, label: h.doc.title, line: h.snippet, hint: [KIND_LABELS[h.doc.kind].one, h.doc.where].filter(Boolean).join(" · "), group: "Everywhere", icon: KIND_LABELS[h.doc.kind].icon,
        run: () => { void import("@/kernel/search").then((m) => m.openFound(h.doc)).catch(() => bus.emit("notify", { title: "It could not be opened", body: "Check the connection and try again.", kind: "error" })); },
      })),
    ], q);
    if (hits.length) ranked.splice(ranked.findIndex((r) => r.line !== undefined) + hits.length, 0, { id: "find.all", label: "See all results in Find", group: "Everywhere", icon: "search", run: () => goTo({ appId: "find", args: { q } }) });
    return ranked;
  }, [commands, q, inside]);
  const sel = Math.max(0, results.findIndex((r) => r.id === picked));

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  // Enter that came before the search had answered: run what is on top now.
  useEffect(() => {
    if (waiting === null || waiting !== q || searching) return;
    if (results[0]) { results[0].run(); onClose(); }
  }, [waiting, q, searching, results, onClose]);

  const exec = (c: Command | undefined) => {
    if (!c) return;
    c.run();
    onClose();
  };
  const move = (to: number) => { setPicked(results[Math.max(0, Math.min(to, results.length - 1))]?.id ?? null); setWaiting(null); };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="os-scrim fixed inset-0 z-[9700] flex justify-center px-4"
      style={{ paddingTop: "max(12vh, calc(var(--sa-t) + 16px))" }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="glass h-fit w-full max-w-2xl overflow-hidden" style={{ borderRadius: "var(--radius)", boxShadow: "var(--os-elev-3)" }}>
        <input
          ref={inputRef}
          autoFocus
          value={q}
          // Selection resets with the query here rather than in an effect:
          // the two always change together, so they belong in one handler.
          onChange={(e) => { setQ(e.target.value); setPicked(null); setWaiting(null); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") return onClose();
            if (e.key === "ArrowDown") { e.preventDefault(); move(sel + 1); }
            if (e.key === "ArrowUp") { e.preventDefault(); move(sel - 1); }
            if (e.key === "Enter") { e.preventDefault(); if (searching && picked === null && results.slice(0, 1).every((c) => isLoose(c, q))) setWaiting(q); else exec(results[sel]); }
          }}
          placeholder="Type a command, app, theme or file…"
          aria-label="Search commands, apps, themes and files"
          className="w-full bg-transparent px-4 py-3.5 text-[15px] outline-none"
          style={{ borderBottom: "1px solid var(--border)" }}
        />
        <div ref={listRef} role="listbox" aria-label="Results" className="max-h-[52vh] overflow-y-auto p-1.5">
          {results.map((c, i) => {
            const newGroup = i === 0 || results[i - 1].group !== c.group;
            return (
              <div key={c.id}>
                {newGroup && <div className="os-label px-2.5 pb-1 pt-2">{c.group}</div>}
                <button
                  data-i={i}
                  role="option"
                  aria-selected={i === sel}
                  onMouseMove={() => setPicked(c.id)}
                  onClick={() => exec(c)}
                  className={cn(
                    "os-menu-item flex w-full items-center gap-3 rounded-[calc(var(--radius)*0.6)] px-2.5 py-2 text-left",
                    i === sel && "bg-[var(--accent)]/16 ring-1 ring-[var(--accent)]/45",
                  )}
                >
                  {c.icon && <Icon name={c.icon} size={13} className="shrink-0 text-[var(--muted)]" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{c.label}</span>
                    {c.line !== undefined && <span className="block truncate text-[11px] text-[var(--muted)]"><Marked of={c.line} /></span>}
                  </span>
                  {c.hint && <span className="max-w-[45%] truncate text-[11px] text-[var(--muted)]">{c.hint}</span>}
                  {i === sel && <kbd className="os-kbd">↵</kbd>}
                </button>
              </div>
            );
          })}
          {results.length === 0 && (
            <div className="os-empty" role="status">
              <Icon name="search" size={22} />
              <div className="os-empty-title">{searching ? "Looking through what is saved…" : `No matches for “${q.trim()}”`}</div>
              <div>Try an app name, a setting such as “theme” or “dock”, or words from anything saved here.</div>
              <button className="os-btn min-h-8 !py-1 text-[11px]" onClick={() => { setQ(""); setPicked(null); setWaiting(null); inputRef.current?.focus(); }}>Clear search</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
