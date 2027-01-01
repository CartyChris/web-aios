"use client";

import { THREE_WALLPAPERS, CURSOR_FX, WINDOW_ANIMS, ICON_SHAPES, UI_SOUNDS, CUSTOMIZE_DEFAULTS } from "@/lib/customize";
import { WallpaperThemeButton } from "@/shell/WallpaperThemeButton";
import { useCallback, useMemo, useRef, useState } from "react";
import { useCustomize, useSettings, resolveTokens } from "@/kernel/settings";
import { WALLPAPERS, FONT_STACKS, pairedTheme } from "@/kernel/themes";
import { useCustomThemes, allThemes } from "@/kernel/customthemes";
import { SPECIES, PET_FAMILIES, PERSONALITIES, PET_MODES, VOICES, getSpecies, useCustomPets } from "@/kernel/pets";
import { petPrompt, parsePetSpec } from "@/lib/petgen";
import { ask } from "@/lib/useAI";
import { ModelOverride, overrideOpts, type ModelChoice } from "@/shell/ModelOverride";
import { PROFILES } from "@/kernel/profiles";
import { APPS, getApp } from "@/kernel/registry";
import { WIDGET_KINDS } from "@/shell/Widgets";
import { bus } from "@/kernel/bus";
import type { AppProps } from "@/kernel/types";
import { download } from "@/lib/format";
import { Tabs, Slider, Toggle, Field, ErrorNote } from "./_ui";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";
import { PetSprite } from "@/shell/pets";
import { WidgetBuilder } from "./WidgetBuilder";
import { useAsked } from "./_asked";
import { exportTheme, importTheme } from "@/lib/theme-io";
import type { Theme } from "@/kernel/themes";

/* ────────────────────────────────────────────────────────────────────────────
   Personalize — the customization surface.

   Everything visible in the OS is a token or a layout field, and every one of
   them is editable here. The Tokens tab is the escape hatch: if a preset is
   almost right, edit the raw custom property rather than waiting for someone to
   ship an option for it.
   ──────────────────────────────────────────────────────────────────────────── */

export default function Personalize({ win, args }: AppProps) {
  const s = useSettings();
  const custom = useCustomize();
  const [tab, setTab] = useState("profiles");
  // "New AI widget..." on the desktop asks for its tab, and used to land on OS Profiles.
  useAsked({ win, args }, useCallback((t: string, make: unknown) => {
    setTab(t);
    if (make) requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-window-id="${win.id}"] [data-widget-prompt], .app-surface [data-widget-prompt]`)?.focus()));
  }, [win.id]), "tab", "newWidget");
  const [error, setError] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const themeFileRef = useRef<HTMLInputElement>(null);
  /** The theme under the pointer (or keyboard focus): the preview card below
   *  renders in its tokens before anything is applied. */
  const [previewTheme, setPreviewTheme] = useState<Theme | null>(null);

  // The catalogues grew past the point where scrolling is a way to find
  // anything: 50 palettes and 97 creatures.
  const [themeQuery, setThemeQuery] = useState("");
  const [themeKind, setThemeKind] = useState<"all" | "dark" | "light">("all");
  const [petQuery, setPetQuery] = useState("");

  // Subscribed, not just read: allThemes() reaches into the custom-theme store
  // with getState(), which does not re-render on its own. A theme a system
  // update just generated would otherwise not appear until this app remounted.
  const generatedThemes = useCustomThemes((s) => s.themes);
  const visibleThemes = useMemo(() => {
    const q = themeQuery.trim().toLowerCase();
    return allThemes(generatedThemes).filter((t) => {
      if (themeKind === "dark" && !t.dark) return false;
      if (themeKind === "light" && t.dark) return false;
      return !q || t.name.toLowerCase().includes(q) || t.id.includes(q);
    });
  }, [themeQuery, themeKind, generatedThemes]);

  const visibleSpecies = useMemo(() => {
    const q = petQuery.trim().toLowerCase();
    if (!q) return SPECIES;
    // Blurb and family included, so "cosmic", "sleepy" and "spiky" all work
    // as searches rather than only exact names.
    return SPECIES.filter((x) => `${x.name} ${x.id} ${x.family} ${x.blurb}`.toLowerCase().includes(q));
  }, [petQuery]);

  const importProfile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const text = await file.text();
      const res = s.importProfile(text);
      if (res.ok) bus.emit("notify", { title: "Profile imported", kind: "success" });
      else setError(res.error ?? "Import failed.");
    },
    [s],
  );

  /** The palette as it is right now, overrides included, as a theme file. */
  const exportCurrentTheme = () => {
    const base = allThemes(generatedThemes).find((t) => t.id === s.themeId);
    const tokens = resolveTokens(s);
    const tweaked = !!(s.accent || s.accent2 || Object.keys(s.customVars ?? {}).length);
    const name = `${base?.name ?? "Theme"}${tweaked ? " (tuned)" : ""}`;
    const text = exportTheme({ id: `${base?.id ?? "theme"}${tweaked ? "-tuned" : ""}`, name, dark: base?.dark ?? true, vars: tokens });
    download(`${name.replace(/[^\w -]/g, "").trim().replace(/\s+/g, "-") || "theme"}.theme.json`, text, "application/json");
  };

  const importThemeFile = async (file: File | undefined) => {
    if (!file) return;
    const r = importTheme(await file.text(), allThemes(generatedThemes).map((t) => t.id));
    if (!r.ok) { setError(`${file.name}: ${r.error}`); return; }
    useCustomThemes.getState().add(r.theme);
    s.applyTheme(r.theme.id);
    bus.emit("notify", { title: `Theme "${r.theme.name}" imported and applied`, body: r.renamed ? `Saved as "${r.theme.id}" because that id was taken.` : undefined, kind: "success" });
  };

  return (
    <div className="flex h-full flex-col">
      <Tabs
        tabs={[
          { id: "profiles", label: "OS Profiles", icon: "monitor" },
          { id: "theme", label: "Theme", icon: "personalize" },
          { id: "wallpaper", label: "Wallpaper", icon: "wallpaper" },
          { id: "layout", label: "Layout", icon: "layout" },
          { id: "effects", label: "Effects", icon: "sparkles" },
          { id: "personality", label: "Personality", icon: "pet" },
          { id: "widgets", label: "Widgets", icon: "widgets" },
          { id: "tokens", label: "Tokens", icon: "tokens" },
          { id: "backup", label: "Backup", icon: "backup" },
        ]}
        active={tab}
        onChange={setTab}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <ErrorNote error={error} onDismiss={() => setError(null)} />

        {/* ── OS PROFILES ── */}
        {tab === "profiles" && (
          <>
            <p className="mb-3 max-w-2xl text-[12px] leading-relaxed text-[var(--muted)]">
              A profile changes what the machine <em>is</em> — palette, window chrome, dock position, corner radius,
              wallpaper and glass, all at once. Picking one is a starting point, not a lock: everything it sets stays
              editable on the other tabs.
            </p>
            <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
              {PROFILES.map((p) => (
                <button
                  key={p.id}
                  onClick={() => { s.applyProfile(p.id); bus.emit("notify", { title: `${p.name} applied`, kind: "success" }); }}
                  className={cn("os-card group text-left transition hover:-translate-y-0.5", s.profileId === p.id && "!border-[var(--accent)] ring-1 ring-[var(--accent)]")}
                >
                  <div className="mb-2 h-16 w-full rounded-[calc(var(--radius)*0.6)] border border-[var(--border)]" style={{ background: p.swatch }} />
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{p.name}</span>
                    {s.profileId === p.id && <span className="os-chip !text-[9px]">active</span>}
                  </div>
                  <div className="mt-0.5 truncate text-[10.5px] text-[var(--muted)]">{p.lineage}</div>
                  <div className="mt-1 flex flex-wrap gap-1 text-[9.5px] text-[var(--muted)]">
                    <span className="os-chip !px-1.5 !py-0 !text-[9px]">{p.shell.titlebarStyle ?? "mac"}</span>
                    <span className="os-chip !px-1.5 !py-0 !text-[9px]">dock {p.shell.dockPosition ?? "bottom"}</span>
                    <span className="os-chip !px-1.5 !py-0 !text-[9px]">r{p.shell.radius ?? 14}</span>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {/* ── THEME ── */}
        {tab === "theme" && (
          <div className="grid gap-5 lg:grid-cols-2">
            <div>
              <div className="mb-3"><WallpaperThemeButton /></div>
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                <button className="os-btn !py-1 text-[11px]" onClick={exportCurrentTheme} title="Download the current palette, overrides included, as a .theme.json file">
                  <Icon name="download" size={11} className="mr-1" />Export theme
                </button>
                <button className="os-btn !py-1 text-[11px]" onClick={() => themeFileRef.current?.click()} title="Checked for complete tokens and readable contrast before it is applied">
                  <Icon name="folder" size={11} className="mr-1" />Import theme…
                </button>
                <input ref={themeFileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { void importThemeFile(e.target.files?.[0]); e.target.value = ""; }} />
              </div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="os-label !mb-0">Palette</span>
                <input
                  className="os-input !w-40 !py-1 text-[11px]"
                  placeholder={`Filter ${allThemes(generatedThemes).length} themes`}
                  value={themeQuery}
                  onChange={(e) => setThemeQuery(e.target.value)}
                />
                {(["all", "dark", "light"] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => setThemeKind(k)}
                    className={cn("os-chip !px-1.5 !py-0 !text-[10px]", themeKind === k && "!border-[var(--accent)] !text-[var(--accent-ink)]")}
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div className="mb-5 grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))" }} onMouseLeave={() => setPreviewTheme(null)}>
                {visibleThemes.length === 0 && (
                  <p className="text-[11px] text-[var(--muted)]">Nothing matches that filter.</p>
                )}
                {visibleThemes.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => s.applyTheme(t.id)}
                    onMouseEnter={() => setPreviewTheme(t)}
                    onFocus={() => setPreviewTheme(t)}
                    onBlur={() => setPreviewTheme(null)}
                    className={cn("os-card !p-2 text-left", s.themeId === t.id && "!border-[var(--accent)]")}
                  >
                    <div className="mb-1.5 flex h-8 overflow-hidden rounded border border-[var(--border)]">
                      {["--bg", "--panel-solid", "--accent", "--accent2"].map((k) => (
                        <div key={k} className="flex-1" style={{ background: t.vars[k] }} />
                      ))}
                    </div>
                    <div className="truncate text-[11.5px]">{t.name}</div>
                    <div className="text-[9.5px] text-[var(--muted)]">{t.dark ? "dark" : "light"}</div>
                  </button>
                ))}
              </div>

              <div className="os-label mb-2">Accent overrides</div>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-[12px]">
                  <input type="color" value={s.accent ?? cssVar("--accent")} onChange={(e) => s.set("accent", e.target.value)} className="h-8 w-12 cursor-pointer rounded border border-[var(--border)] bg-transparent" />
                  Primary
                </label>
                <label className="flex items-center gap-2 text-[12px]">
                  <input type="color" value={s.accent2 ?? cssVar("--accent2")} onChange={(e) => s.set("accent2", e.target.value)} className="h-8 w-12 cursor-pointer rounded border border-[var(--border)] bg-transparent" />
                  Secondary
                </label>
                {(s.accent || s.accent2) && (
                  <button className="os-btn !py-1 text-[11px]" onClick={() => { s.set("accent", null); s.set("accent2", null); }}>Reset to theme</button>
                )}
              </div>

              <div className="os-label mb-2">Typography</div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Interface font">
                  <select value={s.fontId} onChange={(e) => s.set("fontId", e.target.value)} className="os-input !py-1 text-[12px]">
                    {FONT_STACKS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </Field>
                <Field label="Monospace font">
                  <select value={s.monoFontId} onChange={(e) => s.set("monoFontId", e.target.value)} className="os-input !py-1 text-[12px]">
                    {FONT_STACKS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </Field>
              </div>
            </div>

            <div>
              <div className="os-label mb-2">Geometry &amp; feel</div>
              <Slider label="Corner radius" value={s.radius} min={0} max={30} onChange={(v) => s.set("radius", v)} format={(v) => `${v}px`} />
              <Slider label="Glass blur" value={s.glass} min={0} max={44} onChange={(v) => s.set("glass", v)} format={(v) => (v === 0 ? "off" : `${v}px`)} />
              <Slider label="UI scale" value={s.uiScale} min={0.75} max={1.6} step={0.05} onChange={(v) => s.set("uiScale", v)} format={(v) => `${Math.round(v * 100)}%`} />
              <Slider label="Density" value={s.density} min={0.7} max={1.5} step={0.05} onChange={(v) => s.set("density", v)} format={(v) => (v < 0.9 ? "compact" : v > 1.15 ? "roomy" : "normal")} />
              <Slider label="Unfocused window opacity" value={s.windowOpacity} min={0.3} max={1} step={0.05} onChange={(v) => s.set("windowOpacity", v)} format={(v) => `${Math.round(v * 100)}%`} />

              <div className="mt-4">
                <Toggle label="Animations" checked={s.motion} onChange={(v) => s.set("motion", v)} hint="Turning this off disables every transition and the animated wallpaper." />
              </div>

              <div
                className="os-card mt-4"
                // The hovered theme's own tokens, scoped to this card: every
                // var() inside it resolves against them, so this is exactly
                // what applying would paint.
                style={previewTheme ? ({ ...previewTheme.vars, background: "var(--panel-solid)", color: "var(--text)", borderColor: "var(--border)" } as React.CSSProperties) : undefined}
                aria-live="polite"
              >
                <div className="os-label mb-2">Live preview{previewTheme ? `: ${previewTheme.name}` : ""}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <button className="os-btn" data-variant="primary">Primary</button>
                  <button className="os-btn">Secondary</button>
                  <span className="os-chip">Chip</span>
                  <input className="os-input !w-28 !py-1" placeholder="Input" readOnly />
                </div>
                <div className="mt-2 text-[12px]">Body text in the interface font.</div>
                <div className="font-[family-name:var(--font-mono)] text-[11.5px] text-[var(--muted)]">monospace 0O1lI</div>
              </div>
            </div>
          </div>
        )}

        {/* ── WALLPAPER ── */}
        {tab === "wallpaper" && (
          <div className="max-w-2xl">
            <div className="os-label mb-2">Style</div>
            <div className="mb-4 grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}>
              {WALLPAPERS.map((w) => (
                <button
                  key={w.id}
                  onClick={() => s.set("wallpaper", w.id)}
                  className={cn("os-btn !py-2 text-[11.5px]", s.wallpaper === w.id && "!border-[var(--accent)] !bg-[var(--accent)]/16")}
                >
                  {w.name}
                </button>
              ))}
            </div>

            {(() => {
              // Shader wallpapers name the palette they were designed against.
              // Offered, never forced: every theme still works on every wallpaper.
              const pairId = pairedTheme(s.wallpaper);
              const pair = pairId ? allThemes(generatedThemes).find((t) => t.id === pairId) : undefined;
              if (!pair) return null;
              const active = s.themeId === pair.id;
              return (
                <div className="os-card mb-4 flex flex-wrap items-center gap-2 !p-2.5">
                  <div className="flex h-5 w-16 overflow-hidden rounded" aria-hidden>
                    {(["--bg", "--bg2", "--accent", "--accent2"] as const).map((v) => <div key={v} className="flex-1" style={{ background: pair.vars[v] }} />)}
                  </div>
                  <span className="text-[11px] text-[var(--muted)]">Designed for the {pair.name} theme.</span>
                  <button
                    className="os-btn ml-auto !py-1 text-[11px]"
                    data-variant={active ? undefined : "primary"}
                    disabled={active}
                    aria-label={active ? `${pair.name} theme is active` : `Use the ${pair.name} theme`}
                    onClick={() => s.applyTheme(pair.id)}
                  >
                    {active ? "Theme applied" : `Use ${pair.name}`}
                  </button>
                </div>
              );
            })()}

            {s.wallpaper === "image" && (
              <div className="mb-4">
                <label className="os-btn inline-block !py-1 text-[11px]">
                  Choose image…
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 3 * 1024 * 1024) { setError("Pick an image under 3 MB — it is stored in this browser."); return; }
                      const reader = new FileReader();
                      reader.onload = () => s.set("wallpaperImage", String(reader.result));
                      reader.readAsDataURL(f);
                    }}
                  />
                </label>
                {s.wallpaperImage && (
                  <button className="os-btn ml-1.5 !py-1 text-[11px]" onClick={() => s.set("wallpaperImage", null)}>Clear</button>
                )}
              </div>
            )}

            {s.wallpaper === "threeui" && (() => {
              const tw = custom.threeWallpaper;
              const def = THREE_WALLPAPERS.find((w) => w.id === tw.id) ?? THREE_WALLPAPERS[0];
              const setTw = (patch: Partial<typeof tw>) => s.set("customize", { ...custom, threeWallpaper: { ...tw, ...patch } });
              return (
                <div className="os-card mb-4 !p-2.5" data-threeui-picker>
                  <div className="mb-1.5 text-[12px] font-medium">ThreeUI live wallpaper</div>
                  <div className="mb-2 grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}>
                    {THREE_WALLPAPERS.map((w) => (
                      <button key={w.id} className={cn("os-btn !py-1.5 text-[11px]", tw.id === w.id && "!border-[var(--accent)] !bg-[var(--accent)]/16")} aria-pressed={tw.id === w.id} onClick={() => setTw({ id: w.id })}>{w.name}</button>
                    ))}
                  </div>
                  {def.speed && <Slider label="Speed" value={tw.speed} min={0.1} max={3} step={0.1} onChange={(v) => setTw({ speed: v })} format={(v) => `${v.toFixed(1)}x`} />}
                  {def.hue && <Slider label="Hue shift" value={tw.hue} min={-180} max={180} step={5} onChange={(v) => setTw({ hue: v })} format={(v) => `${v} deg`} />}
                  <p className="mt-1 text-[10.5px] text-[var(--muted)]">From ThreeUI by Meng To (MIT). Each one downloads only when chosen; if WebGL is unavailable the theme gradient shows instead.</p>
                </div>
              );
            })()}

            <Slider label="Blur" value={s.wallpaperBlur} min={0} max={40} onChange={(v) => s.set("wallpaperBlur", v)} format={(v) => (v ? `${v}px` : "none")} />
            <Slider label="Dim" value={s.wallpaperDim} min={0} max={0.85} step={0.05} onChange={(v) => s.set("wallpaperDim", v)} format={(v) => `${Math.round(v * 100)}%`} />
            <Toggle label="Animate wallpaper" checked={s.wallpaperAnimate} onChange={(v) => s.set("wallpaperAnimate", v)} hint="Static wallpapers cost nothing per frame." />

          </div>
        )}

        {/* ── EFFECTS (lib/customize.ts, drawn by shell/CustomizeLayer.tsx) ── */}
        {tab === "effects" && (() => {
          const c = custom;
          const setC = (patch: Partial<typeof c>) => s.set("customize", { ...c, ...patch });
          const pick = <T extends string>(label: string, value: T, all: readonly T[], on: (v: T) => void, names?: Record<string, string>) => (
            <div className="mb-3">
              <div className="os-label mb-1">{label}</div>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
                {all.map((v) => <button key={v} role="radio" aria-checked={value === v} className={cn("os-btn !py-1 text-[11px]", value === v && "!border-[var(--accent)] !bg-[var(--accent)]/16")} onClick={() => on(v)}>{names?.[v] ?? v[0].toUpperCase() + v.slice(1)}</button>)}
              </div>
            </div>
          );
          const themes = allThemes(generatedThemes);
          return (
            <div className="max-w-2xl" data-personalize-effects>
              <div className="os-card mb-3 !p-2.5">
                <div className="mb-1.5 text-[12px] font-medium">Screen</div>
                <Slider label="Film grain" value={c.screenFx.grain} min={0} max={1} step={0.05} onChange={(v) => setC({ screenFx: { ...c.screenFx, grain: v } })} format={(v) => (v ? `${Math.round(v * 100)}%` : "off")} />
                <Slider label="Vignette" value={c.screenFx.vignette} min={0} max={1} step={0.05} onChange={(v) => setC({ screenFx: { ...c.screenFx, vignette: v } })} format={(v) => (v ? `${Math.round(v * 100)}%` : "off")} />
                <Toggle label="CRT scanlines" checked={c.screenFx.scanlines} onChange={(v) => setC({ screenFx: { ...c.screenFx, scanlines: v } })} />
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-[var(--muted)]">Colour tint</span>
                  {[null, "#ff9f43", "#54a0ff", "#ff6b9d", "#1dd1a1", "#a55eea"].map((t) => <button key={t ?? "none"} className={cn("h-5 w-5 rounded-full border", c.screenFx.tint === t ? "border-[var(--accent)]" : "border-white/25")} style={{ background: t ?? "transparent" }} aria-label={t ? `Tint ${t}` : "No tint"} onClick={() => setC({ screenFx: { ...c.screenFx, tint: t } })} />)}
                </div>
              </div>
              {pick("Cursor effect", c.cursorFx, CURSOR_FX, (v) => setC({ cursorFx: v }), { off: "Off", glow: "Glow", trail: "Trail", spotlight: "Spotlight" })}
              {pick("Window animation", c.windowAnim, WINDOW_ANIMS, (v) => setC({ windowAnim: v }))}
              {pick("Icon shape", c.iconShape, ICON_SHAPES, (v) => setC({ iconShape: v }))}
              {pick("Interface sounds", c.uiSounds, UI_SOUNDS, (v) => setC({ uiSounds: v }))}
              {c.uiSounds !== "off" && <Slider label="Sound volume" value={c.uiVolume} min={0} max={1} step={0.05} onChange={(v) => setC({ uiVolume: v })} format={(v) => `${Math.round(v * 100)}%`} />}
              <div className="os-card mt-3 !p-2.5">
                <Toggle label="Match the device" checked={s.followSystemTheme} onChange={(v) => { s.set("followSystemTheme", v); if (v) setC({ autoTheme: { ...c.autoTheme, on: false } }); }} hint="Light when this device is light, dark when it is dark." />
                <Toggle label="Switch theme for day and night" checked={c.autoTheme.on} onChange={(v) => setC({ autoTheme: { ...c.autoTheme, on: v, ...(v && c.autoTheme.day === c.autoTheme.night ? { day: s.themeId } : {}) } })} hint="Checked every minute, using this device's clock." />
                {c.autoTheme.on && (
                  <div className="mt-2 grid gap-1.5 text-[11.5px] sm:grid-cols-2">
                    <label className="flex items-center gap-1.5">Day theme <select className="os-input !w-auto !py-0.5" value={c.autoTheme.day} onChange={(e) => setC({ autoTheme: { ...c.autoTheme, day: e.target.value } })}>{themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                    <label className="flex items-center gap-1.5">from <select className="os-input !w-auto !py-0.5" value={c.autoTheme.dayStart} onChange={(e) => setC({ autoTheme: { ...c.autoTheme, dayStart: Number(e.target.value) } })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
                    <label className="flex items-center gap-1.5">Night theme <select className="os-input !w-auto !py-0.5" value={c.autoTheme.night} onChange={(e) => setC({ autoTheme: { ...c.autoTheme, night: e.target.value } })}>{themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                    <label className="flex items-center gap-1.5">from <select className="os-input !w-auto !py-0.5" value={c.autoTheme.nightStart} onChange={(e) => setC({ autoTheme: { ...c.autoTheme, nightStart: Number(e.target.value) } })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
                  </div>
                )}
              </div>
              <button className="os-btn mt-3 !py-1 text-[11px]" onClick={() => s.set("customize", { ...CUSTOMIZE_DEFAULTS, threeWallpaper: c.threeWallpaper })}>Reset effects</button>
            </div>
          );
        })()}

        {/* ── LAYOUT ── */}
        {tab === "layout" && (
          <div className="grid max-w-4xl gap-5 lg:grid-cols-2">
            <div>
              <div className="os-label mb-2">Dock</div>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {(["bottom", "left", "right", "top", "hidden"] as const).map((p) => (
                  <button key={p} onClick={() => s.set("dockPosition", p)} className={cn("os-btn !py-1 text-[11px]", s.dockPosition === p && "!border-[var(--accent)] !bg-[var(--accent)]/16")}>{p}</button>
                ))}
              </div>
              <Toggle label="Magnify on hover" checked={s.dockMagnify} onChange={(v) => s.set("dockMagnify", v)} />
              <Toggle label="Auto-hide" checked={s.dockAutohide} onChange={(v) => s.set("dockAutohide", v)} />
              <Toggle label="Show labels" checked={s.dockLabels} onChange={(v) => s.set("dockLabels", v)} />

              <div className="os-label mb-1.5 mt-4">Dock apps ({s.dockApps.length})</div>
              <div className="mb-3 space-y-1">
                {s.dockApps.map((id, i) => {
                  const app = getApp(id);
                  return (
                    <div key={id} className="flex items-center gap-2 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] px-2 py-1">
                      <Icon name={app?.icon ?? "app"} size={14} style={{ color: app?.accent ?? "var(--accent)" }} />
                      <span className="min-w-0 flex-1 truncate text-[12px]">{app?.name ?? id}</span>
                      <button className="os-btn !px-1.5 !py-0 text-[10px]" disabled={i === 0} onClick={() => s.reorderDock(i, i - 1)}><Icon name="arrowUp" size={10} /></button>
                      <button className="os-btn !px-1.5 !py-0 text-[10px]" disabled={i === s.dockApps.length - 1} onClick={() => s.reorderDock(i, i + 1)}><Icon name="arrowDown" size={10} /></button>
                      <button className="os-btn !px-1.5 !py-0 text-[10px]" onClick={() => s.toggleDockApp(id)}><Icon name="close" size={11} /></button>
                    </div>
                  );
                })}
              </div>
              <details>
                <summary className="cursor-pointer text-[11.5px] text-[var(--muted)]">Add an app to the dock</summary>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {APPS.filter((a) => !s.dockApps.includes(a.id)).map((a) => (
                    <button key={a.id} className="os-btn !py-0.5 text-[10.5px]" onClick={() => s.toggleDockApp(a.id)}><Icon name={a.icon} size={10} className="mr-1" />{a.name}</button>
                  ))}
                </div>
              </details>
            </div>

            <div>
              <div className="os-label mb-2">Windows</div>
              <Field label="Titlebar style">
                <div className="flex gap-1.5">
                  {(["mac", "windows", "minimal"] as const).map((t) => (
                    <button key={t} onClick={() => s.set("titlebarStyle", t)} className={cn("os-btn !py-1 text-[11px]", s.titlebarStyle === t && "!border-[var(--accent)] !bg-[var(--accent)]/16")}>{t}</button>
                  ))}
                </div>
              </Field>
              <div className="mt-3">
                <Field label="Window chrome">
                  <div className="flex gap-1.5">
                    {(["glass", "solid", "outline"] as const).map((t) => (
                      <button key={t} onClick={() => s.set("windowChrome", t)} className={cn("os-btn !py-1 text-[11px]", s.windowChrome === t && "!border-[var(--accent)] !bg-[var(--accent)]/16")}>{t}</button>
                    ))}
                  </div>
                </Field>
              </div>
              <div className="mt-3">
                <Toggle label="Edge snapping" checked={s.snapEnabled} onChange={(v) => s.set("snapEnabled", v)} hint="Drag a window to a screen edge to tile it." />
                <Toggle label="Offer the other half" checked={s.snapAssist} onChange={(v) => s.set("snapAssist", v)} hint="After a window is snapped, the others are offered for the space beside it." />
                <Toggle label="Focus follows mouse" checked={s.focusFollowsMouse} onChange={(v) => s.set("focusFollowsMouse", v)} />
                <Toggle label="Top bar" checked={s.topBarVisible} onChange={(v) => s.set("topBarVisible", v)} />
                <Toggle label="Desktop icons" checked={s.showDesktopIcons} onChange={(v) => s.set("showDesktopIcons", v)} />
                <Toggle label="Widgets" checked={s.showWidgets} onChange={(v) => s.set("showWidgets", v)} />
              </div>

              <div className="os-label mb-1.5 mt-4">Open at startup</div>
              <div className="flex flex-wrap gap-1">
                {APPS.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => s.set("startupApps", s.startupApps.includes(a.id) ? s.startupApps.filter((x) => x !== a.id) : [...s.startupApps, a.id])}
                    className={cn("os-btn !py-0.5 text-[10.5px]", s.startupApps.includes(a.id) && "!border-[var(--accent)] !bg-[var(--accent)]/16")}
                  >
                    <Icon name={a.icon} size={10} className="mr-1" />{a.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ── PERSONALITY ── */}
        {tab === "personality" && (
          <div className="grid max-w-5xl gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div>
              <div className="os-label mb-1.5">Desktop pet</div>
              <p className="mb-3 max-w-xl text-[12px] leading-relaxed text-[var(--muted)]">
                Click it on the desktop and whichever model you have configured answers in one sentence,
                in the voice you pick below — capped at 60 tokens, so patting the cat costs a fraction of a cent.
                With no key, no network, or a model that errors, it falls back to its own lines instead of going quiet.
              </p>

              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => { s.set("pet", "none"); s.set("petVisible", false); }}
                  className={cn("os-btn !py-1 text-[11px]", !s.petVisible && "!border-[var(--accent)] !bg-[var(--accent)]/16")}
                >
                  No pet
                </button>
                <input
                  className="os-input !w-40 !py-1 text-[11px]"
                  placeholder={`Search ${SPECIES.length} creatures`}
                  value={petQuery}
                  onChange={(e) => setPetQuery(e.target.value)}
                />
                <span className="text-[11px] text-[var(--muted)]">
                  {petQuery.trim() ? `${visibleSpecies.length} of ${SPECIES.length}` : `${SPECIES.length} creatures`}
                </span>
              </div>

              <PetMaker />

              {visibleSpecies.length === 0 && (
                <p className="mb-4 text-[11px] text-[var(--muted)]">Nothing matches that. Try a family name, or part of a description.</p>
              )}
              {PET_FAMILIES.filter((fam) => visibleSpecies.some((x) => x.family === fam.id)).map((fam) => (
                <div key={fam.id} className="mb-4">
                  <div className="os-label mb-1.5">{fam.label}</div>
                  <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))" }}>
                    {visibleSpecies.filter((x) => x.family === fam.id).map((x) => (
                      <button
                        key={x.id}
                        onClick={() => { s.set("pet", x.id); s.set("petVisible", true); }}
                        className={cn("os-card !p-1.5 text-center", s.pet === x.id && s.petVisible && "!border-[var(--accent)] ring-1 ring-[var(--accent)]")}
                        title={x.blurb}
                      >
                        <div className="flex justify-center" style={{ color: "var(--accent-ink)" }}>
                          <PetSprite species={x} detail={s.petDetail as "basic" | "detailed" | "expressive"} size={52} />
                        </div>
                        <div className="truncate text-[10.5px]">{x.name}</div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="lg:sticky lg:top-0 lg:self-start">
              {s.petVisible && getSpecies(s.pet) && (
                <div className="os-card mb-3 text-center">
                  <div className="mb-1 flex justify-center" style={{ color: "var(--accent-ink)" }}>
                    <PetSprite species={getSpecies(s.pet)!} detail={s.petDetail as "basic" | "detailed" | "expressive"} size={110} mood="happy" />
                  </div>
                  <div className="text-[13px] font-medium">{s.petName || getSpecies(s.pet)!.name}</div>
                  <div className="text-[11px] text-[var(--muted)]">{getSpecies(s.pet)!.blurb}</div>
                </div>
              )}

              <Field label="Name it">
                <input
                  value={s.petName}
                  onChange={(e) => s.set("petName", e.target.value.slice(0, 24))}
                  placeholder={getSpecies(s.pet)?.name ?? "Pet"}
                  className="os-input !py-1 text-[12px]"
                />
              </Field>

              <div className="os-label mb-1.5 mt-3">Detail</div>
              <div className="mb-3 flex gap-1.5">
                {(["basic", "detailed", "expressive"] as const).map((d) => (
                  <button key={d} onClick={() => s.set("petDetail", d)} className={cn("os-btn !py-1 text-[11px]", s.petDetail === d && "!border-[var(--accent)] !bg-[var(--accent)]/16")}>{d}</button>
                ))}
              </div>
              <div className="mb-3 text-[10.5px] leading-relaxed text-[var(--muted)]">
                Basic is a flat outline that takes the theme accent — it is the right look on CRT and Amiga profiles.
                Expressive adds blinking, breathing and a swaying tail.
              </div>

              <div className="os-label mb-1.5">Behaviour</div>
              <div className="mb-3 flex gap-1.5">
                {(["still", "wander", "follow"] as const).map((m) => (
                  <button key={m} onClick={() => s.set("petMotion", m)} className={cn("os-btn !py-1 text-[11px]", s.petMotion === m && "!border-[var(--accent)] !bg-[var(--accent)]/16")}>{m}</button>
                ))}
              </div>

              <Slider label="Size" value={s.petScale} min={0.6} max={2.2} step={0.1} onChange={(v) => s.set("petScale", v)} format={(v) => `${Math.round(v * 100)}%`} />

              {/* WHAT it talks about, then HOW it sounds. Two axes, because a
                  deadpan friend and a feral friend are different pets and the
                  old single list could not express either. */}
              <div className="os-label mb-1.5 mt-2">What it talks about</div>
              <div className="mb-3 grid gap-1" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))" }}>
                {PET_MODES.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => s.set("petMode", m.id)}
                    title={m.blurb}
                    className={cn(
                      "rounded-[calc(var(--radius)*0.5)] border px-2 py-1 text-left",
                      s.petMode === m.id ? "border-[var(--accent)] bg-[var(--accent)]/12" : "border-[var(--border)]",
                    )}
                  >
                    <div className="truncate text-[11.5px]">{m.name}</div>
                    <div className="truncate text-[9.5px] text-[var(--muted)]">{m.blurb}</div>
                  </button>
                ))}
              </div>
              <p className="mb-3 text-[10.5px] leading-snug text-[var(--muted)]">
                Most of these never mention your computer. Friend checks in on you; Inspiration hands you something to
                chase. Each carries written lines too, so the pet still says something with no key and no network.
              </p>

              <div className="os-label mb-1.5 mt-2">How it sounds</div>
              <div className="mb-3 grid gap-1" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))" }}>
                {PERSONALITIES.map((pp) => (
                  <button
                    key={pp.id}
                    onClick={() => s.set("petPersonality", pp.id)}
                    title={pp.blurb}
                    className={cn(
                      "rounded-[calc(var(--radius)*0.5)] border px-2 py-1 text-left",
                      s.petPersonality === pp.id ? "border-[var(--accent)] bg-[var(--accent)]/12" : "border-[var(--border)]",
                    )}
                  >
                    <div className="truncate text-[11.5px]">{pp.name}</div>
                    <div className="truncate text-[9.5px] text-[var(--muted)]">{pp.blurb}</div>
                  </button>
                ))}
              </div>
              <p className="mb-3 text-[10.5px] leading-snug text-[var(--muted)]">
                {PET_MODES.length} subjects times {PERSONALITIES.length} voices — {PET_MODES.length * PERSONALITIES.length} combinations.
              </p>

              <Toggle label="Let the pet use your model" checked={s.petTalks} onChange={(v) => s.set("petTalks", v)} hint="Off means it only uses its own written lines — free, offline, and still in character." />
              <Toggle
                label="The pet's personality steers the whole OS"
                checked={s.assistantSteering === "pet"}
                onChange={(v) => s.set("assistantSteering", v ? "pet" : "voice")}
                hint="Every AI answer in the OS — Chat, the Swarm, AI Studio — takes this voice instead of the assistant voice under Settings. It replaces that voice rather than mixing with it: two tone instructions in one prompt average into neither."
              />

              <div className="my-4 h-px bg-[var(--border)]" />

              <div className="os-label mb-1.5">Assistant voice</div>
              <p className="mb-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
                Prepended to the system prompt in every app that talks to a model. Separate from the pet on purpose —
                wanting a gremlin on your wallpaper is not wanting one in your code review.
              </p>
              <select value={s.voice} onChange={(e) => s.set("voice", e.target.value)} className="os-input mb-1.5 !py-1 text-[12px]">
                {VOICES.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
              <div className="mb-3 text-[10.5px] italic leading-relaxed text-[var(--muted)]">
                {VOICES.find((v) => v.id === s.voice)?.line}
              </div>

              <Field label="About you" hint="Appended to every system prompt. Your role, your stack, how you like answers.">
                <textarea
                  value={s.aboutMe}
                  onChange={(e) => s.set("aboutMe", e.target.value.slice(0, 1200))}
                  rows={4}
                  placeholder="e.g. I write TypeScript and Rust. Skip the preamble and show me the code."
                  className="os-input resize-y !py-1 text-[12px]"
                />
              </Field>

              <div className="mt-3">
                <Toggle label="Fun mode" checked={s.funMode} onChange={(v) => s.set("funMode", v)} hint="Easter eggs, secret key sequences and the hidden arcade entries." />
                <Toggle label="Greet me on boot" checked={s.greeting} onChange={(v) => s.set("greeting", v)} />
              </div>
            </div>
          </div>
        )}

        {/* ── WIDGETS ── */}
        {tab === "widgets" && (
          <div className="max-w-3xl">
            <WidgetBuilder />
            <div className="my-5 h-px bg-[var(--border)]" />
            <p className="mb-3 text-[12px] text-[var(--muted)]">Widgets sit on the desktop behind your windows and can be dragged anywhere.</p>
            <div className="mb-4 flex flex-wrap gap-1.5">
              {WIDGET_KINDS.map((k) => (
                <button key={k.id} className="os-btn !py-1 text-[11px]" onClick={() => s.addWidget(k.id, "w" in k ? { w: k.w, h: k.h } : undefined)}><Icon name={k.icon} size={12} /> {k.name}</button>
              ))}
            </div>
            <div className="os-label mb-1.5">Placed ({s.widgets.length})</div>
            {s.widgets.length === 0 && <div className="text-[12px] text-[var(--muted)]">None placed.</div>}
            <div className="space-y-1">
              {s.widgets.map((w) => (
                <div key={w.id} className="flex items-center gap-2 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] px-2 py-1.5">
                  <Icon name={WIDGET_KINDS.find((k) => k.id === w.kind)?.icon ?? "widgets"} size={14} />
                  <span className="flex-1 text-[12px]">{WIDGET_KINDS.find((k) => k.id === w.kind)?.name ?? w.kind}</span>
                  <span className="text-[10px] text-[var(--muted)]">{Math.round(w.x)}, {Math.round(w.y)}</span>
                  <button className="os-btn !px-2 !py-0 text-[10px]" onClick={() => s.removeWidget(w.id)}><Icon name="close" size={11} /></button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── TOKENS ── */}
        {tab === "tokens" && (
          <div className="max-w-3xl">
            <p className="mb-3 text-[12px] leading-relaxed text-[var(--muted)]">
              Every colour and measurement in the OS resolves to one of these CSS custom properties. Edit one and the
              change is instant and total — there is no second styling system underneath. Overrides survive theme
              tweaks but are cleared when you switch profile or preset theme.
            </p>
            <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))" }}>
              {Object.entries(resolveTokens(s)).map(([name, value]) => {
                const overridden = name in s.customVars;
                const isColor = /^(#|rgb|hsl|color-mix)/.test(value.trim());
                return (
                  <div key={name} className={cn("flex items-center gap-2 rounded-[calc(var(--radius)*0.5)] border px-2 py-1.5", overridden ? "border-[var(--accent)]" : "border-[var(--border)]")}>
                    {isColor && <span className="h-5 w-5 shrink-0 rounded border border-[var(--border)]" style={{ background: value }} />}
                    <code className="shrink-0 text-[10.5px] text-[var(--muted)]">{name}</code>
                    <input
                      value={value}
                      onChange={(e) => s.setVar(name, e.target.value)}
                      className="min-w-0 flex-1 bg-transparent font-[family-name:var(--font-mono)] text-[10.5px] outline-none"
                    />
                    {overridden && <button className="shrink-0 text-[10px] opacity-60 hover:opacity-100" title="Reset to theme value" onClick={() => s.clearVar(name)}><Icon name="backup" size={11} /></button>}
                  </div>
                );
              })}
            </div>
            {Object.keys(s.customVars).length > 0 && (
              <button className="os-btn mt-3 !py-1 text-[11px]" onClick={() => Object.keys(s.customVars).forEach(s.clearVar)}>
                Clear all {Object.keys(s.customVars).length} overrides
              </button>
            )}
          </div>
        )}

        {/* ── BACKUP ── */}
        {tab === "backup" && (
          <div className="max-w-xl">
            <div className="os-card mb-3">
              <div className="mb-1.5 font-medium text-[13px]">Export your setup</div>
              <p className="mb-2 text-[12px] text-[var(--muted)]">
                Everything on these tabs, as JSON. API keys are deliberately stripped, so a profile is safe to share.
              </p>
              <div className="flex gap-1.5">
                <button className="os-btn !py-1 text-[11px]" onClick={() => download(`web-aios-profile-${Date.now()}.json`, s.exportProfile(), "application/json")}>Download profile</button>
                <button className="os-btn !py-1 text-[11px]" onClick={() => navigator.clipboard.writeText(s.exportProfile())}>Copy JSON</button>
              </div>
            </div>

            <div className="os-card mb-3">
              <div className="mb-1.5 font-medium text-[13px]">Import a profile</div>
              <p className="mb-2 text-[12px] text-[var(--muted)]">Your stored keys are never overwritten by an import.</p>
              <button className="os-btn !py-1 text-[11px]" onClick={() => importRef.current?.click()}>Choose file…</button>
              <input ref={importRef} type="file" accept="application/json" hidden onChange={(e) => { importProfile(e.target.files?.[0]); e.target.value = ""; }} />
            </div>

            <div className="os-card" style={{ borderColor: "var(--danger)" }}>
              <div className="mb-1.5 font-medium text-[13px]">Reset personalization</div>
              <p className="mb-2 text-[12px] text-[var(--muted)]">Restores factory defaults. Your files, chats, AI settings and keys are kept.</p>
              <button className="os-btn !py-1 text-[11px]" onClick={() => { s.reset(); bus.emit("notify", { title: "Personalization reset", kind: "info" }); }}>Reset to defaults</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function cssVar(name: string): string {
  if (typeof window === "undefined") return "#67e8f9";
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  // <input type="color"> only accepts #rrggbb, so anything else needs a stand-in.
  return /^#[0-9a-f]{6}$/i.test(v) ? v : "#67e8f9";
}

/* A pet a model designs. The model only fills in the description the renderer
   already knows how to draw, and parsePetSpec refuses any part it does not —
   so a generated pet can never be an invisible one. */
function PetMaker() {
  const custom = useCustomPets((c) => c.pets);
  const [desc, setDesc] = useState("");
  const [choice, setChoice] = useState<ModelChoice>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const res = await ask({
        system: "You design small desktop pets as JSON. You return JSON only.",
        messages: [{ role: "user", content: petPrompt(desc) }],
        persona: false, maxTokens: 700, temperature: 0.9, ...overrideOpts(choice),
      });
      const r = parsePetSpec(res.text, `ai_${Date.now().toString(36)}`);
      if (!r.ok) throw new Error(r.reason);
      useCustomPets.getState().add(r.species);
      const st = useSettings.getState();
      st.set("pet", r.species.id);
      st.set("petVisible", true);
      setDesc("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not make that pet.");
    } finally { setBusy(false); }
  };

  return (
    <div className="os-card mb-4 !p-2.5">
      <div className="os-label mb-1.5">Create a pet with AI</div>
      <textarea className="os-input mb-1.5 w-full resize-none text-[12px]" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)}
        placeholder="e.g. a tiny storm cloud that crackles when it is happy" />
      <div className="flex flex-wrap items-center gap-1.5">
        <button className="os-btn !py-1 text-[11px]" data-variant="primary" disabled={busy || desc.trim().length < 3} onClick={() => void create()}>
          <Icon name="wand" size={12} /> {busy ? "Designing…" : "Create"}
        </button>
        <ModelOverride id="petmaker" value={choice} onChange={setChoice} />
      </div>
      {err && <p className="mt-1.5 text-[11px] text-[var(--os-danger)]">{err}</p>}
      {custom.length > 0 && (
        <>
          <div className="os-label mb-1 mt-2.5">Made by you ({custom.length})</div>
          <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))" }}>
            {custom.map((x) => (
              <div key={x.id} className="os-card relative !p-1.5 text-center" title={x.blurb}>
                <button className="w-full" onClick={() => { useSettings.getState().set("pet", x.id); useSettings.getState().set("petVisible", true); }}>
                  <div className="flex justify-center" style={{ color: "var(--accent-ink)" }}><PetSprite species={x} detail="expressive" size={52} /></div>
                  <div className="truncate text-[10.5px]">{x.name}</div>
                </button>
                <button className="absolute right-1 top-1 opacity-50 hover:opacity-100" aria-label={`Delete ${x.name}`} title="Delete"
                  onClick={() => {
                    useCustomPets.getState().remove(x.id);
                    /* Deleting the pet that is currently ON the desktop leaves
                       settings.pet pointing at an id nothing resolves. PetLayer
                       guards that with `!sp` and renders null, so the companion
                       just disappears while petVisible stays true and no species
                       reads as selected anywhere -- looking like a crash rather
                       than a deletion. Fall back to a built-in. */
                    const st = useSettings.getState();
                    if (st.pet === x.id) st.set("pet", SPECIES[0].id);
                  }}><Icon name="close" size={10} /></button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
