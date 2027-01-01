/* ────────────────────────────────────────────────────────────────────────────
   Overview — every window on this desktop at once, and the places a window can
   be snapped to.

   PURE. Rectangles in, rectangles out.
   ──────────────────────────────────────────────────────────────────────────── */

import { edges, type Rect } from "./zones";
import type { Box } from "./snap";

export interface Slot extends Rect { id: string; /** How much smaller than the real window. */ scale: number }

/** Where each window goes in the overview: rows, as large as all of them allow, each window keeping
 *  its shape, and near where it was so the eye can follow it. Never larger than it really is. */
export function arrange(boxes: readonly Box[], area: Rect, gap = 28, label = 26): Slot[] {
  if (!boxes.length) return [];
  // Top to bottom first, then left to right inside a row, by where the windows are now.
  const byRow = [...boxes].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  let best: Slot[] = [], bestScale = -1;
  for (let rows = 1; rows <= boxes.length; rows++) {
    const at = edges(0, byRow.length, rows);
    const lines = Array.from({ length: rows }, (_, r) => byRow.slice(at[r], at[r + 1]).sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2)));
    if (lines.some((l) => !l.length)) continue;
    const room = (area.h - gap * (rows + 1)) / rows - label;
    if (room < 24) break;
    // Every window in a line gets the line's height, or less when it is wider than its share.
    const lineScale = lines.map((l) => {
      const tallest = Math.max(...l.map((b) => b.h)), wide = l.reduce((n, b) => n + b.w, 0);
      return Math.min(1, room / tallest, (area.w - gap * (l.length + 1)) / wide);
    });
    const scale = Math.min(...lineScale);
    if (scale <= bestScale) continue;
    bestScale = scale;
    const heights = lines.map((l, r) => Math.max(...l.map((b) => b.h)) * lineScale[r] + label);
    let y = area.y + (area.h - heights.reduce((a, b) => a + b, 0) - gap * (rows - 1)) / 2;
    best = lines.flatMap((l, r) => {
      const k = lineScale[r], width = l.reduce((n, b) => n + b.w * k, 0) + gap * (l.length - 1);
      let x = area.x + (area.w - width) / 2;
      const lineH = heights[r] - label;
      const out = l.map((b) => {
        const s: Slot = { id: b.id, x: Math.round(x), y: Math.round(y + (lineH - b.h * k) / 2), w: Math.round(b.w * k), h: Math.round(b.h * k), scale: k };
        x += b.w * k + gap;
        return s;
      });
      y += heights[r] + gap;
      return out;
    });
  }
  return best;
}

/** The slot an arrow key goes to from `from`: the nearest one in that direction, or null. */
export function neighbour(slots: readonly Slot[], from: string, key: "left" | "right" | "up" | "down"): string | null {
  const me = slots.find((s) => s.id === from);
  if (!me) return slots[0]?.id ?? null;
  const c = (s: Rect) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });
  const a = c(me);
  let best: string | null = null, near = Infinity;
  for (const s of slots) {
    if (s.id === from) continue;
    const b = c(s), dx = b.x - a.x, dy = b.y - a.y;
    const along = key === "left" ? -dx : key === "right" ? dx : key === "up" ? -dy : dy;
    const across = Math.abs(key === "left" || key === "right" ? dy : dx);
    if (along <= 4) continue;
    const d = along + across * 2.2;
    if (d < near) { near = d; best = s.id; }
  }
  return best;
}

/* ── places a window can be snapped to ────────────────────────────────────── */

export interface Place { id: string; name: string; rect: Rect }
export interface PlaceSet { id: string; name: string; places: Place[] }

/** A part of the work area in twelfths, so halves, thirds and quarters meet exactly. */
function part(area: Rect, x0: number, x1: number, y0 = 0, y1 = 12): Rect {
  const ex = edges(area.x, area.w, 12), ey = edges(area.y, area.h, 12);
  return { x: ex[x0], y: ey[y0], w: ex[x1] - ex[x0], h: ey[y1] - ey[y0] };
}

/** What the maximize button offers. Thirds only where a third is wide enough to work in. */
export function placeSets(area: Rect): PlaceSet[] {
  const p = (id: string, name: string, ...r: [number, number, number?, number?]): Place => ({ id, name, rect: part(area, ...r) });
  return [
    { id: "halves", name: "Halves", places: [p("left", "Left half", 0, 6), p("right", "Right half", 6, 12)] },
    { id: "wide", name: "Two thirds", places: [p("left-wide", "Left two thirds", 0, 8), p("right-third", "Right third", 8, 12)] },
    ...(area.w / 3 >= 360 ? [{ id: "thirds", name: "Thirds", places: [p("first", "Left third", 0, 4), p("second", "Middle third", 4, 8), p("third", "Right third", 8, 12)] }] : []),
    { id: "quarters", name: "Quarters", places: [p("tl", "Top left", 0, 6, 0, 6), p("tr", "Top right", 6, 12, 0, 6), p("bl", "Bottom left", 0, 6, 6, 12), p("br", "Bottom right", 6, 12, 6, 12)] },
  ];
}
