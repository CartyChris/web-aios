"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useWM, workArea } from "@/kernel/wm";
import { placeSets, type Place } from "@/lib/overview";
import type { Rect } from "@/lib/zones";
import { Icon } from "./icons";
import { offerRest } from "./snap-rest";

/** Small pictures of where a window can go, under the button that maximizes it. */
export function SnapMenu({ windowId, at, onClose }: { windowId: string; at: { x: number; y: number }; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Rect | null>(null);
  const area = workArea(), sets = placeSets(area);
  const W = 74, H = Math.round((W * area.h) / area.w);

  useEffect(() => {
    const away = (e: PointerEvent) => { if (!(e.target instanceof Node && ref.current?.contains(e.target))) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key); };
  }, [onClose]);

  const go = (p: Place) => { onClose(); useWM.getState().place(windowId, p.rect); offerRest(windowId, p.rect); };
  const width = sets.length * (W + 10) + 14;
  return createPortal(
    <>
      {preview && <div className="snap-preview" style={{ left: preview.x, top: preview.y, width: preview.w, height: preview.h }} />}
      <div ref={ref} className="snap-menu glass" role="menu" aria-label="Snap this window" data-snap-menu style={{ left: Math.max(8, Math.min(at.x - width / 2, window.innerWidth - width - 8)), top: at.y }} onMouseLeave={onClose}>
        {sets.map((s) => (
          <div key={s.id} className="snap-set" style={{ width: W, height: H }}>
            {s.places.map((p) => (
              <button
                key={p.id} role="menuitem" aria-label={p.name} title={p.name} onClick={() => go(p)}
                onPointerEnter={() => setPreview(p.rect)} onFocus={() => setPreview(p.rect)} onPointerLeave={() => setPreview(null)}
                style={{ left: `${((p.rect.x - area.x) / area.w) * 100}%`, top: `${((p.rect.y - area.y) / area.h) * 100}%`, width: `${(p.rect.w / area.w) * 100}%`, height: `${(p.rect.h / area.h) * 100}%` }}
              ><i /></button>
            ))}
          </div>
        ))}
      </div>
    </>,
    document.body,
  );
}

/* ── the other half ───────────────────────────────────────────────────────── */

/** The other windows, offered for the free space beside a window that was just snapped. */
export function SnapRest({ windowId, free, onClose }: { windowId: string; free: Rect; onClose: () => void }) {
  const windows = useWM((s) => s.windows), active = useWM((s) => s.activeWorkspace);
  const ref = useRef<HTMLDivElement>(null);
  const others = windows.filter((w) => w.id !== windowId && (w.pinned || w.workspace === active)).sort((a, b) => b.z - a.z).slice(0, 8);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!(e.target instanceof Node && ref.current?.contains(e.target))) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key); };
  }, [onClose]);
  if (!others.length) return null;
  return (
    <div className="snap-rest" style={{ left: free.x, top: free.y, width: free.w, height: free.h }} role="dialog" aria-label="Fill the other side" data-snap-rest>
      <div ref={ref} className="snap-rest-list">
        {others.map((w) => (
          <button key={w.id} className="snap-rest-item glass" onClick={() => { useWM.getState().restore(w.id); useWM.getState().place(w.id, free); onClose(); }}>
            <Icon name={w.icon} size={22} style={{ color: "var(--accent-ink)" }} /><span className="truncate">{w.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
