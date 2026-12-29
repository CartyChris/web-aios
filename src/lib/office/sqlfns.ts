/* ────────────────────────────────────────────────────────────────────────────
   Base: comparing values, and the functions a query can call.

   Text compares without regard to case, as LIKE does, but nothing else is
   folded: '01234' is not '1234' and 'e' is not an accented 'e'. A number and
   text compare as numbers only when the text is written the way that number
   would be, so a postcode never equals a number by accident.

   PURE. Today's date is passed in.
   ──────────────────────────────────────────────────────────────────────────── */

import type { Cell } from "./basedb";

const collator = new Intl.Collator(undefined, { sensitivity: "accent" });
const fold = (s: string) => s.normalize("NFC").toLowerCase();
const cmpText = (a: string, b: string) => { const x = fold(a), y = fold(b); return x === y ? 0 : collator.compare(x, y) || (x < y ? -1 : 1); };
/** The number text stands for when it is written plainly (no leading zeros, few enough digits), else null. */
const plainNumber = (s: string) => (s.length <= 16 && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(s) ? Number(s) : /^(true|false)$/i.test(s) ? Number(s.toLowerCase() === "true") : null);

/** Compare two values, neither null: negative, 0 or positive. */
export function compare(a: Cell, b: Cell): number {
  if (typeof a === "string" && typeof b === "string") return cmpText(a, b);
  const x = typeof a === "string" ? plainNumber(a) : Number(a), y = typeof b === "string" ? plainNumber(b) : Number(b);
  // Text that is no number sorts after every number.
  return x === null ? 1 : y === null ? -1 : x - y;
}

/** Equal values always share a key; a shared key still has to be compared. */
export function bucket(v: Cell): string {
  const n = typeof v === "string" ? plainNumber(v) : Number(v);
  return n === null ? `t${fold(v as string)}` : `n${n}`;
}

const rank = (v: Cell) => (v === null ? 0 : typeof v === "boolean" ? 1 : typeof v === "number" ? 2 : 3);
/** For sorting, MIN and MAX: like with like, so mixed columns still have one order. Nulls first. */
export const order = (a: Cell, b: Cell) => rank(a) - rank(b) || (a === null || b === null ? 0 : compare(a, b));

/** true, false, or null for "unknown". */
export const truth = (v: Cell): boolean | null => (v === null ? null : v !== false && v !== 0 && v !== "");

/* ── functions ───────────────────────────────────────────────────────────── */

const DAY = 86_400_000;
/** Midnight on a date, or NaN for anything that is not one (2026-02-30 included). */
const ms = (v: Cell) => { const s = String(v).slice(0, 10), t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(s) : NaN; return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t : NaN; };
const iso = (t: number) => (Number.isFinite(t) && t >= Date.UTC(0) && t < Date.UTC(10_000, 0) ? new Date(t).toISOString().slice(0, 10) : null);
const finite = (n: number): Cell => (Number.isFinite(n) ? n : null);
/** A number from the date; null when the value is not a date. */
const part = (v: Cell, f: (d: Date) => number): Cell => finite(f(new Date(ms(v))));
const numeric = (f: (...n: number[]) => number) => (a: Cell[]): Cell => (a.every((v) => typeof v === "number") ? finite(f(...(a as number[]))) : null);
const text = (f: (s: string, ...rest: Cell[]) => Cell) => (a: Cell[]): Cell => f(String(a[0]), ...a.slice(1));

function substr(s: string, start: Cell, len: Cell = null): string {
  const n = Math.trunc(Number(start));
  const from = n > 0 ? n - 1 : n < 0 ? Math.max(0, s.length + n) : 0;
  return s.slice(from, len === null ? undefined : from + Math.max(0, Number(len)));
}

function addMonths(v: Cell, n: number): Cell {
  const d = new Date(ms(v));
  // The last day of a shorter month: 31 January plus one month is 28 February.
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate();
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last)));
}

function strftime(format: string, v: Cell): Cell {
  const d = iso(ms(v));
  if (d === null) return null;
  const by: Record<string, string> = { Y: d.slice(0, 4), m: d.slice(5, 7), d: d.slice(8, 10), F: d, "%": "%" };
  return format.replace(/%([YmdF%])/g, (_, c: string) => by[c]);
}

interface Fn { min: number; max: number; run: (args: Cell[], today: string | null) => Cell; /** Called even when an argument is null. */ nulls?: true }
const fn = (min: number, max: number, run: Fn["run"], nulls?: true): Fn => ({ min, max, run, nulls });

const upper = fn(1, 1, text((s) => s.toUpperCase())), lower = fn(1, 1, text((s) => s.toLowerCase()));
const length = fn(1, 1, text((s) => s.length)), sub = fn(2, 3, text(substr));
const ceil = fn(1, 1, numeric(Math.ceil)), day = fn(1, 1, ([v]) => part(v, (d) => d.getUTCDate()));

export const FUNCTIONS = new Map<string, Fn>(Object.entries({
  UPPER: upper, LOWER: lower, LENGTH: length, LEN: length, SUBSTR: sub, SUBSTRING: sub,
  TRIM: fn(1, 1, text((s) => s.trim())), LTRIM: fn(1, 1, text((s) => s.trimStart())), RTRIM: fn(1, 1, text((s) => s.trimEnd())),
  LEFT: fn(2, 2, text((s, n) => s.slice(0, Math.max(0, Number(n))))),
  RIGHT: fn(2, 2, text((s, n) => (Number(n) > 0 ? s.slice(-Number(n)) : ""))),
  REPLACE: fn(3, 3, text((s, a, b) => (a === "" ? s : s.split(String(a)).join(String(b))))),
  INSTR: fn(2, 2, text((s, find) => s.indexOf(String(find)) + 1)),
  CONCAT: fn(1, 99, (a) => a.map((v) => v ?? "").join(""), true),
  ROUND: fn(1, 2, numeric((n, d = 0) => Math.round(n * 10 ** d) / 10 ** d)), ABS: fn(1, 1, numeric(Math.abs)),
  FLOOR: fn(1, 1, numeric(Math.floor)), CEIL: ceil, CEILING: ceil,
  MOD: fn(2, 2, numeric((a, b) => a % b)), POWER: fn(2, 2, numeric((a, b) => a ** b)), SQRT: fn(1, 1, numeric(Math.sqrt)),
  COALESCE: fn(1, 99, (a) => a.find((v) => v !== null) ?? null, true), IFNULL: fn(2, 2, (a) => a[0] ?? a[1], true),
  NULLIF: fn(2, 2, ([a, b]) => (a !== null && b !== null && compare(a, b) === 0 ? null : a), true),
  // A year or month alone ("2026", "2026-03") still counts, as it did before the others existed.
  YEAR: fn(1, 1, ([v]) => (typeof v === "string" && /^\d{4}/.test(v) ? Number(v.slice(0, 4)) : null)),
  MONTH: fn(1, 1, ([v]) => (typeof v === "string" && /^\d{4}-\d{2}/.test(v) ? Number(v.slice(5, 7)) : null)),
  DAY: day, QUARTER: fn(1, 1, ([v]) => part(v, (d) => Math.floor(d.getUTCMonth() / 3) + 1)),
  WEEKDAY: fn(1, 1, ([v]) => part(v, (d) => (d.getUTCDay() + 6) % 7 + 1)),
  DATE: fn(1, 1, ([v]) => iso(ms(v))), TODAY: fn(0, 0, (_, today) => today),
  DATEDIFF: fn(2, 2, ([a, b]) => finite((ms(a) - ms(b)) / DAY)),
  ADD_DAYS: fn(2, 2, ([d, n]) => iso(ms(d) + Math.trunc(Number(n)) * DAY)), ADD_MONTHS: fn(2, 2, ([d, n]) => addMonths(d, Math.trunc(Number(n)))),
  STRFTIME: fn(2, 2, text(strftime)),
}));

export const callFunction = (f: Fn, args: Cell[], today: string | null): Cell => (!f.nulls && args.includes(null) ? null : f.run(args, today));
