/* Calendar, alarms and timers: which day, which moment. PURE: "now" always arrives as an
   argument. Repeats are in recur.ts and calendar files in ics.ts. */

import type { Occurrence } from "./recur";
export * from "./recur";
export * from "./ics";

export const dayKey = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
export const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

/** Midnight, `n` days on. Not plusDays: where clocks change at midnight that day starts at 1:00, and the hour would stick. */
export const dayAt = (d: Date, n = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** The six weeks a month is drawn in. `first` is the first day of the week: 0 Sunday, 1 Monday. */
export function monthGrid(year: number, month: number, first = 0): Date[] {
  const lead = (new Date(year, month, 1).getDay() - first + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

/** Side-by-side columns for overlapping events in a day view. */
export function columns(list: readonly Occurrence[]): Array<{ o: Occurrence; col: number; of: number }> {
  const out: Array<{ o: Occurrence; col: number; of: number }> = [];
  let group: Array<{ o: Occurrence; col: number; of: number }> = [], until = -Infinity, ends: number[] = [];
  const close = () => { for (const g of group) g.of = ends.length; group = []; ends = []; };
  for (const o of [...list].sort((a, b) => a.start - b.start)) {
    if (o.start >= until) close();
    let col = ends.findIndex((e) => e <= o.start);
    if (col < 0) col = ends.length;
    ends[col] = Math.max(o.end, o.start + 1); until = Math.max(...ends);
    const g = { o, col, of: 1 }; group.push(g); out.push(g);
  }
  close();
  return out;
}

/* ── Alarms ───────────────────────────────────────────────────────────────── */

export interface Alarm { id: string; h: number; m: number; /** Days of the week it rings, 0 Sunday. Empty rings once. */ days: number[]; label: string; on: boolean }
/** The next moment this alarm rings, strictly after `now`. */
export function nextRing(a: Alarm, now: number): number | null {
  if (!a.on) return null;
  const d = new Date(now);
  for (let i = 0; i < 8; i++) {
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, a.h, a.m);
    if (t.getTime() > now && (!a.days.length || a.days.includes(t.getDay()))) return t.getTime();
  }
  return null;
}
export function spell(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
}
