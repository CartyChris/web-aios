/* Windows beside each other: what a snapped one leaves free, and which ones share its edge. PURE. */

import type { Rect } from "./zones";

export interface Box extends Rect { id: string }

/** What is left of the work area beside a window snapped against one of its sides, when that is a
 *  place another window could fill: one free rectangle of at least a quarter of the width. */
export function remainder(area: Rect, r: Rect, slack = 3): Rect | null {
  const full = (a: number, b: number) => Math.abs(a - b) <= slack;
  const tall = full(r.y, area.y) && full(r.h, area.h), wide = full(r.x, area.x) && full(r.w, area.w);
  if (tall && !wide) {
    const right = area.x + area.w - (r.x + r.w), left = r.x - area.x;
    if (full(left, 0) && right >= area.w / 4) return { x: r.x + r.w, y: area.y, w: right, h: area.h };
    if (full(right, 0) && left >= area.w / 4) return { x: area.x, y: area.y, w: left, h: area.h };
  }
  if (wide && !tall) {
    const below = area.y + area.h - (r.y + r.h), above = r.y - area.y;
    if (full(above, 0) && below >= area.h / 4) return { x: area.x, y: r.y + r.h, w: area.w, h: below };
    if (full(below, 0) && above >= area.h / 4) return { x: area.x, y: area.y, w: area.w, h: above };
  }
  return null;
}

/** Windows that share the edge being dragged, and so move with it. `edge` is the side of `me` that
 *  is pulled. Only ones that were laid out against it: close, and beside it for most of their length. */
export function sharing(me: Box, others: readonly Box[], edge: "n" | "s" | "e" | "w", slack = 18): string[] {
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);
  return others.filter((o) => {
    if (o.id === me.id) return false;
    const side = edge === "e" || edge === "w";
    const gap = edge === "e" ? o.x - (me.x + me.w) : edge === "w" ? me.x - (o.x + o.w) : edge === "s" ? o.y - (me.y + me.h) : me.y - (o.y + o.h);
    if (gap < -3 || gap > slack) return false;
    const along = side ? overlap(me.y, me.y + me.h, o.y, o.y + o.h) : overlap(me.x, me.x + me.w, o.x, o.x + o.w);
    return along >= 0.6 * Math.min(side ? me.h : me.w, side ? o.h : o.w);
  }).map((o) => o.id);
}
