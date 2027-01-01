"use client";

import { useCallback, useEffect, useState } from "react";
import { useWM, MAX_WORKSPACES } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { getApp } from "@/kernel/registry";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";
import { LAYOUTS } from "@/lib/zones";
import { describeScene } from "@/lib/scenes";
import { useScenes, handoffUrl } from "@/kernel/scenes";
import { bus } from "@/kernel/bus";
import { EGGS, useEggs } from "@/lib/easter";
import { ModelPicker } from "./model-picker-part";
import { AiosChat } from "./aios-chat-part";
import { QuickSettings, TodayPanel } from "./lazy-parts";
import { useJobs, isActive } from "@/kernel/jobs";
import { JobRow, NotificationRow, Spinner } from "./LiveToasts";
import { useLinux } from "@/kernel/linux";

export function TopBar({ onLauncher, onPalette }: { onLauncher: () => void; onPalette: () => void }) {
  const wm = useWM();
  const { topBarVisible, topBarItems, ai, funMode, dnd } = useSettings();
  const [clockTaps, setClockTaps] = useState(0);
  const [picker, setPicker] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [openMenu, setOpenMenu] = useState<"notifications" | "workspaces" | "layouts" | "quick" | "today" | null>(null);
  const [online, setOnline] = useState(true);
  const closeMenu = useCallback(() => setOpenMenu(null), []);
  const jobs = useJobs((s) => s.jobs);
  const clearFinished = useJobs((s) => s.clearFinished);
  const linuxOn = useLinux((s) => s.status === "on");

  useEffect(() => {
    // The clock shows minutes, so it wakes on the minute, not every second.
    let t = 0;
    const tick = () => { setNow(new Date()); t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20); };
    t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    const up = () => setOnline(navigator.onLine);
    up();
    window.addEventListener("online", up);
    window.addEventListener("offline", up);
    return () => { clearTimeout(t); window.removeEventListener("online", up); window.removeEventListener("offline", up); };
  }, []);

  useEffect(() => bus.on("shell:quick-settings", () => setOpenMenu((m) => (m === "quick" ? null : "quick"))), []);

  if (!topBarVisible) return null;

  const focusedWin = wm.windows.find((w) => w.id === wm.focused);
  const focusedApp = focusedWin ? getApp(focusedWin.appId) : null;
  const unread = wm.notifications.filter((n) => !n.read).length;
  const activeJobs = jobs.filter(isActive).length;
  const blocked = jobs.filter((j) => j.status === "blocked" || j.status === "timeout").length;
  const has = (k: string) => topBarItems.includes(k);

  return (
    // Padded below the status bar and clear of a landscape notch: iOS does not
    // deliver taps that land under the status bar (measured on the iOS 27
    // simulator), so a bar drawn there could only be used sideways.
    <div
      className="glass no-select fixed left-0 right-0 top-0 z-[9500] flex items-center gap-1 text-[12px]"
      style={{ borderRadius: 0, borderLeft: 0, borderRight: 0, borderTop: 0, height: "var(--os-top)", paddingTop: "var(--sa-t)", paddingLeft: "max(8px, var(--sa-l))", paddingRight: "max(8px, var(--sa-r))" }}
      data-topbar
    >
      <button onClick={onLauncher} className="os-btn !px-2 !py-1 font-semibold" title="Open launcher">
        <Icon name="launcher" size={13} /> <span className="ml-1 hidden sm:inline">Web-AIOS</span>
      </button>

      {focusedApp && (
        <span className="ml-1 hidden items-center gap-1.5 truncate font-medium sm:flex">
          <Icon name={focusedApp.icon} size={13} />
          {focusedWin?.title}
        </span>
      )}

      <div className="flex-1" />

      {has("spotlight") && (
        <button onClick={onPalette} className="os-btn !py-1 text-[var(--muted)]" title="Command palette (⌘K)">
          <Icon name="search" size={13} /> <span className="ml-1 hidden md:inline">Search</span>
          <kbd className="os-kbd ml-2 hidden md:inline-flex">⌘K</kbd>
        </button>
      )}

      <AiosChat />

      {has("workspaces") && (
        <div className="relative">
          <button onClick={() => setOpenMenu(openMenu === "workspaces" ? null : "workspaces")} className="os-btn !py-1" title="Workspaces">
            <Icon name="workspaces" size={12} /> {wm.activeWorkspace}/{wm.workspaces}
          </button>
          {openMenu === "workspaces" && (
            <Menu onClose={() => setOpenMenu(null)}>
              <div className="os-label mb-1.5">Workspace</div>
              <div className="mb-2 grid grid-cols-3 gap-1.5">
                {Array.from({ length: wm.workspaces }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    onClick={() => { wm.setWorkspace(n); setOpenMenu(null); }}
                    className={cn("os-btn !px-2 !py-3 text-center", wm.activeWorkspace === n && "!border-[var(--accent)]")}
                  >
                    <div className="text-base">{n}</div>
                    <div className="text-[11px] text-[var(--muted)]">
                      {wm.windows.filter((w) => w.workspace === n).length} win
                    </div>
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5">
                <button className="os-btn flex-1 !py-1 text-[11px]" disabled={wm.workspaces >= MAX_WORKSPACES} onClick={() => wm.setWorkspaceCount(wm.workspaces + 1)}>+ Add</button>
                <button className="os-btn flex-1 !py-1 text-[11px]" disabled={wm.workspaces <= 1} onClick={() => wm.setWorkspaceCount(wm.workspaces - 1)}>− Remove</button>
              </div>
              <button className="os-btn mt-2 w-full !py-1 text-[11px]" onClick={() => { setOpenMenu(null); bus.emit("shell:overview"); }}>All windows and desktops</button>
              <div className="mt-2 flex gap-1.5">
                <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => { wm.tileAll(); setOpenMenu(null); }}>Tile</button>
                <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => { wm.cascadeAll(); setOpenMenu(null); }}>Cascade</button>
              </div>
            </Menu>
          )}
        </div>
      )}

      {/* Layouts and scenes. Rendered unconditionally rather than behind
          has("layouts"): topBarItems is persisted, so gating it would leave the
          control invisible for anyone who used the OS before it existed. */}
      <LayoutMenu open={openMenu === "layouts"} onOpen={() => setOpenMenu(openMenu === "layouts" ? null : "layouts")} onClose={() => setOpenMenu(null)} />

      {has("ai") && (
        // On every width: it used to be hidden below 1024px, so on a phone the
        // main model could not be changed from the top bar at all.
        <button
          className="os-chip inline-flex hover:!border-[var(--accent)]"
          title={`${ai.provider} · ${ai.model} — click to change`}
          aria-label={`Main model: ${ai.model}. Change`}
          onClick={() => setPicker(true)}
          data-topbar-model
        >
          <Icon name="spark" size={11} />
          <span className="max-w-14 truncate sm:max-w-32 lg:max-w-44">{ai.model}</span>
          {ai.webAccess && <Icon name="network" size={9} style={{ opacity: 0.65 }} />}
        </button>
      )}
      {picker && <ModelPicker onClose={() => setPicker(false)} />}

      {linuxOn && (
        <button className="os-chip inline-flex hover:!border-[var(--accent)]" onClick={() => bus.emit("app:open", { appId: "linux" })} title="Linux is running in this tab" aria-label="Linux is running. Open it" data-topbar-linux>
          <Icon name="linux" size={12} /><span className="hidden sm:inline">Linux</span>
        </button>
      )}

      {has("net") && (
        // On a phone-width bar only "offline" is worth the room (globals.css).
        <span className={cn("os-chip", !online && "!border-[var(--danger)] !bg-[var(--danger)]/15")} title={online ? "Online" : "Offline"} data-narrow-hide={online || undefined}>
          <Icon name="network" size={11} /> {online ? "online" : "offline"}
        </span>
      )}

      {has("notifications") && (
        <div className="relative">
          <button onClick={() => { setOpenMenu(openMenu === "notifications" ? null : "notifications"); wm.markAllRead(); }} className={cn("os-btn relative !py-1", dnd && "opacity-60")} title={dnd ? "Notifications (do not disturb is on)" : "Notifications"}>
            {activeJobs > 0 ? <Spinner size={13} /> : <Icon name="bell" size={13} />}
            {unread + blocked > 0 && (
              <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-[var(--danger)] px-1 text-[11px] font-bold text-black">
                {unread + blocked}
              </span>
            )}
          </button>
          {openMenu === "notifications" && (
            <Menu onClose={() => setOpenMenu(null)} wide>
              <div className="mb-2 flex items-center justify-between">
                <div className="os-label">Notifications</div>
                <div className="flex gap-1.5">
                  <button className="os-btn !px-2 !py-0.5 text-[11px]" aria-pressed={dnd} onClick={() => useSettings.getState().set("dnd", !dnd)} title="New ones wait here without popping up. A question that needs your answer still shows.">{dnd ? "Quiet: on" : "Quiet"}</button>
                  <button className="os-btn !px-2 !py-0.5 text-[11px]" onClick={() => wm.clearNotifications()}>Clear all</button>
                </div>
              </div>
              <div className="max-h-80 space-y-1.5 overflow-y-auto">
                {jobs.length > 0 && (
                  <>
                    <div className="flex items-center justify-between pt-0.5">
                      <div className="os-label">Activity</div>
                      {jobs.some((j) => !isActive(j)) && <button className="os-btn !px-2 !py-0.5 text-[11px]" onClick={() => clearFinished()}>Clear finished</button>}
                    </div>
                    {jobs.map((j) => <JobRow key={j.id} job={j} onNavigate={() => setOpenMenu(null)} />)}
                    <div className="os-label pt-1">Recent</div>
                  </>
                )}
                {wm.notifications.length === 0 && jobs.length === 0 && <div className="py-6 text-center text-[var(--muted)]">Nothing here yet.</div>}
                {wm.notifications.map((n) => (
                  <NotificationRow key={n.id} n={n} onNavigate={() => setOpenMenu(null)} onDismiss={() => wm.dismiss(n.id)} />
                ))}
              </div>
            </Menu>
          )}
        </div>
      )}

      {/* Like the layout menu, not behind topBarItems: the saved list is older than this button. */}
      <div className="relative" data-narrow-hide>
        <button onClick={() => setOpenMenu(openMenu === "quick" ? null : "quick")} className="os-btn !py-1" title="Quick settings" aria-label="Quick settings" aria-expanded={openMenu === "quick"}>
          <Icon name="tune" size={13} />
        </button>
        {openMenu === "quick" && <Menu onClose={closeMenu} wide><QuickSettings onClose={closeMenu} /></Menu>}
      </div>

      {has("clock") && (
       <div className="relative" data-narrow-hide>
        <button
          className="whitespace-nowrap rounded px-1.5 py-0.5 font-medium tabular-nums hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]"
          title={`${now.toDateString()}. Show today`}
          aria-expanded={openMenu === "today"}
          onClick={() => {
            setOpenMenu(openMenu === "today" ? null : "today");
            // The clock is a button that does not announce itself. Seven taps
            // is a secret; the eighth is just a clock again.
            const n = clockTaps + 1;
            setClockTaps(n);
            if (n === 7 && funMode && useEggs.getState().find("clock")) {
              const egg = EGGS.find((e) => e.id === "clock");
              bus.emit("notify", { title: `Secret found: ${egg?.name}`, body: `Up since this tab loaded — ${Math.round(performance.now() / 1000)} seconds and counting.`, kind: "success" });
            }
          }}
        >
          {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </button>
        {openMenu === "today" && <Menu onClose={closeMenu} wide><TodayPanel onClose={closeMenu} /></Menu>}
       </div>
      )}
    </div>
  );
}

function LayoutMenu({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const wm = useWM();
  const scenes = useScenes((s) => s.scenes);
  const [name, setName] = useState("");

  const liveCount = wm.windows.filter((w) => (w.workspace === wm.activeWorkspace || w.pinned) && w.state !== "minimized").length;

  return (
    <div className="relative">
      <button onClick={onOpen} className="os-btn !py-1" title="Layouts and scenes" aria-label="Layouts and scenes">
        <Icon name="layout" size={12} />
      </button>
      {open && (
        <Menu onClose={onClose}>
          <div className="os-label mb-1.5">Arrange {liveCount} window{liveCount === 1 ? "" : "s"}</div>
          <div className="mb-2 grid grid-cols-2 gap-1.5">
            {LAYOUTS.map((l) => (
              <button
                key={l.id} title={l.hint}
                onClick={() => { wm.applyLayout(l.id); onClose(); }}
                className={cn("os-btn !px-2 !py-1 text-left text-[11px]", wm.lastLayout === l.id && "!border-[var(--accent)]")}
              >
                {l.name}
              </button>
            ))}
          </div>

          <div className="os-label mb-1.5">Scenes</div>
          <div className="mb-1.5 flex gap-1">
            <input
              className="os-input min-w-0 flex-1 !py-1 text-[11px]" value={name} placeholder="Name this arrangement"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !name.trim()) return;
                useScenes.getState().save(name);
                setName("");
              }}
            />
            <button
              className="os-btn !py-1 text-[11px]" disabled={!name.trim()}
              onClick={() => { useScenes.getState().save(name); setName(""); }}
            >Save</button>
          </div>
          <HandoffRow />
          {scenes.length === 0
            ? <p className="text-[11px] text-[var(--muted)]">Save what is open now, on every desktop, and come back to it later.</p>
            : scenes.slice(0, 8).map((sc) => (
              <div key={sc.id} className="mb-1 flex items-center gap-1">
                <button
                  className="os-btn min-w-0 flex-1 !py-1 text-left text-[11px]"
                  title={`${describeScene(sc)} — restores in place of what is open`}
                  onClick={() => { useScenes.getState().restore(sc.id, { replace: true }); onClose(); }}
                >
                  <span className="block truncate">{sc.name}</span>
                  <span className="block truncate text-[11px] text-[var(--muted)]">{describeScene(sc)}</span>
                </button>
                <button className="os-btn !px-1.5 !py-1" title={`Delete "${sc.name}"`} aria-label={`Delete ${sc.name}`}
                  onClick={() => useScenes.getState().remove(sc.id)}>
                  <Icon name="close" size={10} />
                </button>
              </div>
            ))}
        </Menu>
      )}
    </div>
  );
}

/** "Hand off this desktop": a link that reopens what is open now on another
 *  device. On a phone the share sheet is the natural carrier; elsewhere the
 *  link is copied and shown so it can go by any route. */
function HandoffRow() {
  const [link, setLink] = useState<{ url: string; windows: number; dropped: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const count = useWM((s) => s.windows.length);
  const make = async () => {
    const h = handoffUrl();
    setLink(h);
    setCopied(false);
    const nav = navigator as Navigator & { share?: (d: { title?: string; url?: string }) => Promise<void> };
    try {
      if (nav.share && matchMedia("(pointer: coarse)").matches) { await nav.share({ title: "My Web-AIOS desktop", url: h.url }); return; }
      await navigator.clipboard.writeText(h.url);
      setCopied(true);
    } catch { /* The link is on screen either way. */ }
  };
  return (
    <div className="mb-2 border-b border-[var(--border)] pb-2">
      <button className="os-btn w-full !py-1 text-[11px]" onClick={() => void make()} disabled={count === 0}
        title="A link that opens these same apps, in this layout, on your phone or any other browser">
        <Icon name="link" size={11} className="mr-1" />Hand off this desktop
      </button>
      {link && (
        <div className="mt-1.5 text-[11px] text-[var(--muted)]">
          {copied ? "Link copied. " : ""}Open it on the other device: {link.windows} window{link.windows === 1 ? "" : "s"}{link.dropped ? ` (${link.dropped} left out to keep the link short)` : ""}. It asks before opening anything.
          <input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} className="os-input mt-1 !py-0.5 font-mono text-[11px]" aria-label="Handoff link" />
        </div>
      )}
    </div>
  );
}

function Menu({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-menu]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    // Deferred so the click that opened the menu does not immediately close it.
    const t = setTimeout(() => window.addEventListener("click", onClick), 0);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); clearTimeout(t); };
  }, [onClose]);
  return (
    <div
      data-menu
      className="glass absolute right-0 top-full mt-1.5 p-2.5 shadow-2xl"
      style={{ borderRadius: "var(--radius)", width: wide ? 340 : 260 }}
    >
      {children}
    </div>
  );
}
