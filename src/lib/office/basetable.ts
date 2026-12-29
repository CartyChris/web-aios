/* ────────────────────────────────────────────────────────────────────────────
   Base: making and changing whole tables -- from a CSV file, from a query's
   result, and when a column changes type.

   The rule is that nothing a person brings in is altered without being told.
   A postcode 01234, a 20-digit id and a time of day all look like a number or
   a date and all lose something as one, so such a column stays text and the
   caller gets the reason to show.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { coerce, inferColumn, type Table } from "./basedb";

/** What parseBase (files.ts) keeps when a file is opened again; more would be lost then. */
export const MAX_ROWS = 100_000, MAX_COLUMNS = 64, MAX_TABLES = 100, MAX_NAME = 60;

/** A name SQL can use, not yet in `taken` (names differ by more than case). Adds it to `taken`. */
export function uniqueName(want: string, taken: Set<string>, fallback: string): string {
  const base = (want.trim().replace(/[^A-Za-z0-9_]/g, "_") || fallback).slice(0, MAX_NAME);
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, MAX_NAME - 1 - String(n).length)}_${n}`;
  taken.add(name.toLowerCase());
  return name;
}

const takenBy = (tables: Table[]) => new Set(tables.map((t) => t.name.toLowerCase()));
const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** A table from a CSV grid whose first row is the header, and a sentence or two on what was done. */
export function tableFromGrid(grid: string[][], fileName: string, tables: Table[]): { table: Table; summary: string } {
  const body = grid.slice(1).filter((r) => r.some((x) => x.trim()));
  const width = grid.reduce((n, r) => Math.max(n, r.length), 0);
  const taken = new Set<string>();
  const kept: string[] = [];
  const columns = Array.from({ length: Math.min(width, MAX_COLUMNS) }, (_, j) => {
    const name = uniqueName(grid[0]?.[j] ?? "", taken, `col${j + 1}`);
    const { type, why } = inferColumn(body.map((r) => r[j] ?? ""));
    if (why) kept.push(`${name} (${why})`);
    return { name, type };
  });
  const table: Table = {
    name: uniqueName(fileName.replace(/\.[^.]+$/, "").toLowerCase(), takenBy(tables), "imported"),
    columns,
    rows: body.slice(0, MAX_ROWS).map((r) => columns.map((c, j) => coerce(r[j] ?? "", c.type))),
  };
  let summary = `Imported ${count(table.rows.length, "row")} into ${table.name}.`;
  if (kept.length) summary += ` Kept as text so nothing is lost: ${kept.join(", ")}.`;
  if (body.length > MAX_ROWS) summary += ` ${count(body.length - MAX_ROWS, "more row")} did not fit.`;
  if (width > MAX_COLUMNS) summary += ` ${count(width - MAX_COLUMNS, "more column")} did not fit.`;
  return { table, summary };
}
