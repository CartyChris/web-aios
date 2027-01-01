"use client";

import { useSettings, resolveTheme } from "@/kernel/settings";
import { findTheme } from "@/kernel/customthemes";
import { bus } from "@/kernel/bus";
import { Icon } from "./icons";

const ACCENTS = ["#67e8f9", "#60a5fa", "#a78bfa", "#f472b6", "#fb7185", "#f59e0b", "#4ade80", "#2dd4bf"];

/** Light when it is dark and the other way round, going back to the theme of that kind used last. */
export function toggleScheme() {
  const s = useSettings.getState(), now = resolveTheme(s);
  const want = now.dark ? s.lightTheme : s.darkTheme;
  s.patch(now.dark ? { darkTheme: s.themeId, followSystemTheme: false } : { lightTheme: s.themeId, followSystemTheme: false });
  s.applyTheme(findTheme(want) ? want : now.dark ? "paper" : "aurora");
}

/** The switches people reach for, one press away. Everything here is also in Settings or Personalize. */
export function QuickSettings({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  const dark = resolveTheme(s).dark;
  const go = (appId: string, args?: Record<string, unknown>) => { bus.emit("app:open", { appId, args }); onClose(); };
  const tiles: Array<{ id: string; icon: string; label: string; on: boolean; run: () => void; note?: string }> = [
    { id: "dark", icon: "half", label: "Dark", on: dark, run: toggleScheme },
    { id: "auto", icon: "monitor", label: "Match device", on: s.followSystemTheme, run: () => s.patch({ followSystemTheme: !s.followSystemTheme, ...(s.followSystemTheme ? {} : { customize: { ...s.customize, autoTheme: { ...s.customize.autoTheme, on: false } } }) }) },
    { id: "dnd", icon: "bell", label: "Do not disturb", on: s.dnd, run: () => s.set("dnd", !s.dnd) },
    { id: "web", icon: "network", label: "AI web access", on: s.ai.webAccess, run: () => s.setAI("webAccess", !s.ai.webAccess) },
    { id: "motion", icon: "sparkles", label: "Animations", on: s.motion, run: () => s.set("motion", !s.motion) },
    { id: "widgets", icon: "widgets", label: "Widgets", on: s.showWidgets, run: () => s.set("showWidgets", !s.showWidgets) },
    { id: "icons", icon: "grid", label: "Desktop icons", on: s.showDesktopIcons, run: () => s.set("showDesktopIcons", !s.showDesktopIcons) },
    { id: "autohide", icon: "chevronDown", label: "Hide the dock", on: s.dockAutohide, run: () => s.set("dockAutohide", !s.dockAutohide) },
  ];
  return (
    <div data-quick-settings>
      <div className="grid grid-cols-2 gap-1.5">
        {tiles.map((t) => (
          <button key={t.id} className="quick-tile" aria-pressed={t.on} onClick={t.run}>
            <span className="quick-dot"><Icon name={t.icon} size={14} /></span><span className="min-w-0 flex-1 truncate">{t.label}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-2.5">
        <Range label="Interface size" value={s.uiScale} min={0.75} max={1.6} step={0.05} show={`${Math.round(s.uiScale * 100)}%`} set={(v) => s.set("uiScale", v)} />
        <Range label="Wallpaper dim" value={s.wallpaperDim} min={0} max={0.85} step={0.05} show={`${Math.round(s.wallpaperDim * 100)}%`} set={(v) => s.set("wallpaperDim", v)} />
      </div>
      <div className="mt-3 flex items-center gap-1.5" role="group" aria-label="Accent colour">
        <button className="quick-accent" aria-pressed={s.accent === null} aria-label="The theme's own accent" title="The theme's own" onClick={() => s.set("accent", null)}><Icon name="half" size={12} /></button>
        {ACCENTS.map((c) => <button key={c} className="quick-accent" style={{ background: c }} aria-pressed={s.accent === c} aria-label={`Accent ${c}`} onClick={() => s.set("accent", c)} />)}
      </div>
      <div className="mt-3 flex gap-1.5">
        <button className="os-btn flex-1 !py-1 text-[11.5px]" onClick={() => go("personalize")}><Icon name="personalize" size={12} /> Personalize</button>
        <button className="os-btn flex-1 !py-1 text-[11.5px]" onClick={() => go("settings")}><Icon name="settings" size={12} /> Settings</button>
      </div>
    </div>
  );
}

function Range({ label, show, set, ...r }: { label: string; show: string; set: (v: number) => void; value: number; min: number; max: number; step: number }) {
  return (
    <label className="block text-[11.5px]">
      <span className="flex"><span className="flex-1 text-[var(--os-muted)]">{label}</span><span className="tabular-nums">{show}</span></span>
      <input type="range" className="mt-1 w-full" {...r} onChange={(e) => set(Number(e.target.value))} aria-label={label} />
    </label>
  );
}
