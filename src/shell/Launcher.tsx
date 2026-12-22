"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { APPS, CATEGORY_LABELS } from "@/kernel/registry";
import { useWM } from "@/kernel/wm";
import { useSettings } from "@/kernel/settings";
import { bus } from "@/kernel/bus";
import { registerContextTarget, type TargetContext } from "@/kernel/ctxmenu";
import { cn } from "@/lib/cn";
import { isGridKey, moveGridIndex, rankApps } from "@/lib/shellnav";
import { Icon } from "@/shell/icons";

/** Mounted only while open (see Desktop), so its state is fresh on every
 *  invocation and no reset effect is needed. */
export function Launcher({ onClose }: { onClose: () => void }) {
  const wm = useWM();
  const settings = useSettings();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    // rAF, not a bare focus(): the input is not laid out until after paint.
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  // Best match first (name prefix, then word prefix, then contains), so the
  // Enter below opens what the person meant rather than the first in the list.
  const results = useMemo(
    () => rankApps(APPS.filter((a) => cat === "all" || a.category === cat), q),
    [q, cat],
  );

  /** Arrow keys move focus over the grid; the number of columns is whatever
   *  the browser laid out, read from the cards that share the first row. */
  const onGridKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
    if (!isGridKey(e.key)) return;
    const cards = Array.from(gridRef.current?.querySelectorAll<HTMLElement>("button[data-app-id]") ?? []);
    const at = cards.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    const wrap = cards.findIndex((c) => c.offsetTop !== cards[0].offsetTop);
    const next = moveGridIndex(at, e.key, wrap === -1 ? cards.length : wrap, cards.length);
    if (next < 0) { inputRef.current?.focus(); return; }
    cards[next].focus();
    cards[next].scrollIntoView({ block: "nearest" });
  };

  /** Drop it in the first free grid slot rather than on top of something. */
  const pin = useCallback((id: string, name: string) => {
    const taken = new Set(settings.desktopItems.map((d) => `${d.x},${d.y}`));
    const COL = 92;
    const ROW = 100;
    let x = 24;
    let y = 56;
    // Walk columns, then rows. A pin that lands under an existing icon looks
    // like nothing happened, which is the complaint this whole affordance
    // exists to answer.
    outer: for (let col = 0; col < 12; col++) {
      for (let row = 0; row < 8; row++) {
        const cx = 24 + col * COL;
        const cy = 56 + row * ROW;
        if (!taken.has(`${cx},${cy}`)) { x = cx; y = cy; break outer; }
      }
    }
    settings.addDesktopItem({ kind: "app", ref: id, x, y });
    bus.emit("notify", { title: `Pinned "${name}" to the desktop`, kind: "success" });
  }, [settings]);

  const launch = useCallback((id: string) => {
    const app = APPS.find((a) => a.id === id);
    if (!app) return;
    wm.open(id, { title: app.name, icon: app.icon, size: app.defaultSize, singleton: app.singleton });
    onClose();
  }, [wm, onClose]);

  /* Pinning used to be an undiscoverable right-click that silently pinned and
     told nobody. It is a named menu item now, on the same gesture. */
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    return registerContextTarget(el, ({ target }: TargetContext) => {
      const id = (target.closest("[data-app-id]") as HTMLElement | null)?.dataset.appId;
      const app = APPS.find((a) => a.id === id);
      if (!app) return null;
      return {
        id: "launcher",
        entries: [
          { id: "open", label: `Open ${app.name}`, icon: app.icon, run: () => launch(app.id) },
          { id: "pin", label: "Pin to the desktop", icon: "pin", run: () => pin(app.id, app.name) },
        ],
      };
    });
  }, [launch, pin]);

  const cats = ["all", ...Array.from(new Set(APPS.map((a) => a.category)))];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Launcher"
      className="os-scrim fixed inset-0 z-[9600] flex flex-col items-center px-4"
      style={{ paddingTop: "calc(64px + var(--sa-t))", paddingBottom: "var(--sa-b)" }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && results[0]) launch(results[0].id);
          if (e.key === "ArrowDown") {
            const first = gridRef.current?.querySelector<HTMLElement>("button[data-app-id]");
            if (first) { e.preventDefault(); first.focus(); }
          }
        }}
        placeholder="Search apps…"
        className="os-input mb-3 max-w-lg text-center text-base"
        style={{ maxWidth: 520 }}
      />

      <div className="mb-5 flex flex-wrap justify-center gap-1.5">
        {cats.map((c) => (
          <button
            key={c}
            onClick={() => setCat(c)}
            className={cn("os-btn min-h-8 !py-1 text-[11px]", cat === c && "!border-[var(--accent)] !bg-[var(--accent)]/15")}
            aria-pressed={cat === c}
          >
            {c === "all" ? "All" : CATEGORY_LABELS[c] ?? c}
          </button>
        ))}
      </div>

      <div ref={gridRef} onKeyDown={onGridKey} className="grid w-full max-w-5xl gap-3 overflow-y-auto pb-16" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        {results.map((app, i) => (
          <button
            key={app.id}
            data-app-id={app.id}
            onClick={() => launch(app.id)}
            title={`${app.description}\n\nRight-click for more`}
            className="os-card group relative flex flex-col items-center gap-2 text-center transition-transform hover:-translate-y-1"
            style={{ animation: "os-fade-up var(--os-dur-3) var(--os-ease-out) both", animationDelay: `${Math.min(i * 5, 90)}ms` }}
          >
            <span
              role="button"
              tabIndex={-1}
              aria-label={`Pin ${app.name} to the desktop`}
              title={`Pin ${app.name} to the desktop`}
              onClick={(e) => { e.stopPropagation(); pin(app.id, app.name); }}
              className="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full border border-[var(--border)] bg-[var(--panel-solid)] opacity-0 transition-opacity group-hover:opacity-100 hover:!border-[var(--accent)] pointer-coarse:hidden"
            >
              <Icon name="pin" size={11} />
            </span>
            <div
              className="grid h-14 w-14 place-items-center rounded-[calc(var(--radius)*0.9)]"
              style={{ background: `color-mix(in srgb, ${app.accent ?? "var(--accent)"} 22%, transparent)`, border: `1px solid ${app.accent ?? "var(--accent)"}`, color: app.accent ?? "var(--accent)" }}
            >
              <Icon name={app.icon} size={26} />
            </div>
            <div className="text-[13px] font-medium">{app.name}</div>
            <div className="line-clamp-2 text-[11px] leading-snug text-[var(--muted)] [overflow-wrap:anywhere]">{app.description}</div>
          </button>
        ))}
        {results.length === 0 && (
          <div className="os-empty col-span-full" role="status">
            <Icon name="search" size={22} />
            <div className="os-empty-title">No apps match “{q}”</div>
            <div>Try fewer letters or another category. The command palette also finds settings and files.</div>
            <button className="os-btn min-h-8 !py-1 text-[11px]" onClick={() => { setQ(""); setCat("all"); inputRef.current?.focus(); }}>Show all apps</button>
          </div>
        )}
      </div>
    </div>
  );
}
