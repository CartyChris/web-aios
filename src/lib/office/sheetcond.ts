/* ────────────────────────────────────────────────────────────────────────────
   Conditional formatting: colours that follow the values.

   Three rules people use every day: a number above, below or between limits;
   text that contains something; and a colour scale from the lowest number of a
   range to the highest. The first rule that matches a cell wins, as in Excel.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { displayValue, parseAddr, type Scalar } from "./formula";
import { moveSpan, type Rect } from "./sheetops";

export interface Look { bg?: string; color?: string }
export type CondRule = Rect & (
  | { kind: "gt" | "lt"; a: number; bg: string; color?: string }
  | { kind: "between"; a: number; b: number; bg: string; color?: string }
  | { kind: "text"; text: string; bg: string; color?: string }
  | { kind: "scale"; lo: string; mid?: string; hi: string }
);

export const MAX_RULES = 100;
const HEX = /^#[0-9a-f]{6}$/i;
const hex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Rules read back from a file: anything malformed is dropped. */
export function parseRules(v: unknown): CondRule[] {
  const out: CondRule[] = [];
  for (const r of (Array.isArray(v) ? v : []).slice(0, MAX_RULES) as Array<Record<string, unknown> | null>) {
    if (!r || typeof r !== "object") continue;
    const { c1, r1, c2, r2 } = r;
    if (![c1, r1, c2, r2].every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 10_000_000)) continue;
    const at = { c1, r1, c2, r2 } as Rect;
    if (at.c1 > at.c2 || at.r1 > at.r2) continue;
    if (r.kind === "scale") { if (hex(r.lo) && hex(r.hi)) out.push({ ...at, kind: "scale", lo: r.lo, hi: r.hi, ...(hex(r.mid) ? { mid: r.mid } : {}) }); continue; }
    if (!hex(r.bg)) continue;
    const look = { bg: r.bg, ...(hex(r.color) ? { color: r.color } : {}) };
    if ((r.kind === "gt" || r.kind === "lt") && finite(r.a)) out.push({ ...at, kind: r.kind, a: r.a, ...look });
    else if (r.kind === "between" && finite(r.a) && finite(r.b)) out.push({ ...at, kind: "between", a: Math.min(r.a, r.b), b: Math.max(r.a, r.b), ...look });
    else if (r.kind === "text" && typeof r.text === "string" && r.text) out.push({ ...at, kind: "text", text: r.text.slice(0, 200), ...look });
  }
  return out;
}

export function mixHex(a: string, b: string, t: number): string {
  const at = (s: string, i: number) => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}

const inside = (q: Rect, c: number, r: number) => c >= q.c1 && c <= q.c2 && r >= q.r1 && r <= q.r2;

/** The look the rules give a cell, or undefined. The ends of each scale are found once, here. */
export function condLook(rules: CondRule[], vals: Record<string, Scalar>): (c: number, r: number, v: Scalar | undefined) => Look | undefined {
  const ends = new Map<CondRule, [number, number]>();
  const scales = rules.filter((q) => q.kind === "scale");
  if (scales.length) for (const a of Object.keys(vals)) {
    const v = vals[a], p = typeof v === "number" ? parseAddr(a) : null;
    if (!p || typeof v !== "number") continue;
    for (const q of scales) {
      if (!inside(q, p.c, p.r)) continue;
      const e = ends.get(q);
      if (!e) ends.set(q, [v, v]);
      else { if (v < e[0]) e[0] = v; if (v > e[1]) e[1] = v; }
    }
  }
  return (c, r, v) => {
    if (v === undefined || v === null) return undefined;
    for (const q of rules) {
      if (!inside(q, c, r)) continue;
      if (q.kind === "text") { if (displayValue(v).toLowerCase().includes(q.text.toLowerCase())) return { bg: q.bg, color: q.color }; continue; }
      if (typeof v !== "number") continue;
      if (q.kind === "scale") {
        const [lo, hi] = ends.get(q)!, t = hi > lo ? (v - lo) / (hi - lo) : 0;
        return { bg: q.mid ? (t < 0.5 ? mixHex(q.lo, q.mid, t * 2) : mixHex(q.mid, q.hi, t * 2 - 1)) : mixHex(q.lo, q.hi, t) };
      }
      if (q.kind === "between" ? v >= q.a && v <= q.b : q.kind === "gt" ? v > q.a : v < q.a) return { bg: q.bg, color: q.color };
    }
    return undefined;
  };
}

/** Move the rules along with inserted (count > 0) or deleted rows or columns; a rule whose cells are all gone goes too. */
export function shiftRules(rules: CondRule[], axis: "row" | "col", at: number, count: number): CondRule[] {
  return rules.flatMap((q) => {
    const m = axis === "row" ? moveSpan(q.r1, q.r2, at, count) : moveSpan(q.c1, q.c2, at, count);
    return !m ? [] : [axis === "row" ? { ...q, r1: m[0], r2: m[1] } : { ...q, c1: m[0], c2: m[1] }];
  });
}
