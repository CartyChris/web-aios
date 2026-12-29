/* ────────────────────────────────────────────────────────────────────────────
   Between the grid on screen and the workbook: what a typed text becomes, how
   a value is written, and which rows and columns are worth drawing.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { addr, displayValue, literal, textRaw, type Scalar } from "./formula";
import { formatWithPattern, isDateFormat, parseTypedDate, readPattern, type DateOrder } from "./numfmt";
import type { CellFormat } from "./files";

/** What a cell keeps when `text` is typed into it, and the format that comes with it, if any.
 *  A date typed the local way is kept as ISO, so the file means the same day everywhere. */
export function typedCell(text: string, order: DateOrder, nf: string | undefined): { raw: string; nf?: string } {
  if (text === "" || text.startsWith("=") || text.startsWith("'")) return { raw: text };
  if (nf && readPattern(nf).kind === "text") return { raw: textRaw(text) };
  if (typeof literal(text) !== "string") return { raw: text };
  const d = parseTypedDate(text, order);
  return !d ? { raw: text } : nf && isDateFormat(nf) ? { raw: d.iso } : { raw: d.iso, nf: d.nf };
}

/** A value as the grid shows it. */
export function shownText(v: Scalar | undefined, nf: string | undefined): string {
  return typeof v === "number" && nf ? formatWithPattern(v, nf) : displayValue(v ?? null);
}

/** A value for the clipboard, a CSV file or a model: dates as dates, other numbers in full. */
export function plainText(v: Scalar | undefined, nf: string | undefined): string {
  return shownText(v, nf && isDateFormat(nf) ? nf : undefined);
}

/** Give a pasted block the formats it had where it was copied. */
export function pasteFormats(formats: Record<string, CellFormat>, block: Array<Array<CellFormat | undefined>>, at: { c: number; r: number }): Record<string, CellFormat> {
  const next = { ...formats };
  block.forEach((row, i) => row.forEach((f, j) => { const a = addr(at.c + j, at.r + i); if (f) next[a] = f; else delete next[a]; }));
  return next;
}

/** How many of the frozen rows or columns to hold in place: never so many that the rest cannot be seen. */
export function heldCount(wanted: number, size: (i: number) => number, room: number): number {
  let used = 0, n = 0;
  while (n < wanted && used + size(n) <= room * 0.6) used += size(n++);
  return n;
}

/** The columns to draw: those in view, and one more on each side. `left[c]` is where column c starts. */
export function columnsInView(left: number[], held: number, scrollLeft: number, width: number): [number, number] {
  const count = left.length - 1, from = left[held] + scrollLeft, to = scrollLeft + width;
  const at = (x: number) => { let lo = held, hi = count; while (lo < hi) { const m = (lo + hi) >> 1; if (left[m + 1] > x) hi = m; else lo = m + 1; } return lo; };
  return [Math.max(held, at(from) - 1), Math.min(count - 1, at(to) + 1)];
}
