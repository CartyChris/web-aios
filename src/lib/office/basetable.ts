/* ────────────────────────────────────────────────────────────────────────────
   Base: making and changing whole tables -- from a CSV file, from a query's
   result, and when a column changes type.

   The rule is that nothing a person brings in is altered without being told.
   A postcode 01234, a 20-digit id and a time of day all look like a number or
   a date and all lose something as one, so such a column stays text and the
   caller gets the reason to show.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import type { Panel } from "../aios-agent";
import { coerce, fitsNumber, inferColumn, isDate, NUMBER, type Cell, type ColType, type QueryResult, type Table } from "./basedb";
import { textRaw } from "./formula";
import { gridToCells } from "./sheetio";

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

/* ── changing a column's type ────────────────────────────────────────────── */

/** A value as another type; null when it has no meaning there. */
function convert(v: Cell, type: ColType): Cell {
  if (v === null) return null;
  const s = String(v).trim();
  if (type === "bool") return /^(true|yes|1|y)$/i.test(s) ? true : /^(false|no|0|n)$/i.test(s) ? false : null;
  if (type === "number") return typeof v === "boolean" ? Number(v) : s.includes(",") && !NUMBER.test(s) ? null : coerce(v, type);
  if (type === "date") { const d = coerce(s, type); return typeof d === "string" && isDate(d) ? d : null; }
  return String(v);
}

const losesDetail = (v: Cell, type: ColType) => typeof v === "string" && (type === "number" ? /^-?0\d/.test(v.trim()) || !fitsNumber(v) : type === "date" && v.trim().length > 10);
const PLURAL: Record<ColType, string> = { text: "text", number: "numbers", date: "dates", bool: "yes or no values" };
const quote = (v: Cell) => `"${String(v).slice(0, 40)}"`;

/** The table with one column's type changed, and what that costs: "" when every value comes through whole. */
export function convertColumn(table: Table, j: number, type: ColType): { table: Table; warning: string } {
  let gone = 0, cut = 0, goneEg: Cell = null, cutEg: [Cell, Cell] = [null, null];
  const rows = table.rows.map((r) => r.map((v, k) => {
    if (k !== j || v === null) return v;
    const next = convert(v, type);
    if (next === null) { if (!gone++) goneEg = v; } else if (losesDetail(v, type) && !cut++) cutEg = [v, next];
    return next;
  }));
  const name = table.columns[j].name, all = table.rows.filter((r) => r[j] !== null).length;
  const says: string[] = [];
  if (gone) says.push(`${gone.toLocaleString("en-US")} of ${count(all, "value")} in ${name} will not convert to ${PLURAL[type]} and will be emptied, for example ${quote(goneEg)}.`);
  if (cut) says.push(`${count(cut, "value")} in ${name} will be shortened, for example ${quote(cutEg[0])} to ${quote(cutEg[1])}.`);
  return { table: { ...table, columns: table.columns.map((c, k) => (k === j ? { ...c, type } : c)), rows }, warning: says.join(" ") };
}

/* ── a query's result ────────────────────────────────────────────────────── */

/** The result as a table of its own. Types come from the values, so text that looks like a number stays text. */
export function tableFromResult(result: QueryResult, name: string, tables: Table[]): Table {
  if (result.columns.length > MAX_COLUMNS) throw new Error(`A table holds up to ${MAX_COLUMNS} columns and this result has ${result.columns.length}. Choose fewer in SELECT.`);
  if (tables.length >= MAX_TABLES) throw new Error(`A database holds up to ${MAX_TABLES} tables. Delete one first.`);
  const taken = new Set<string>();
  const columns = result.columns.map((c, j) => {
    const vals = result.rows.map((r) => r[j]).filter((v) => v !== null);
    const all = (f: (v: Cell) => boolean) => vals.length > 0 && vals.every(f);
    const type: ColType = all((v) => typeof v === "number") ? "number" : all((v) => typeof v === "boolean") ? "bool" : all((v) => typeof v === "string" && isDate(v)) ? "date" : "text";
    // "SUM(amount)" becomes SUM_amount.
    return { name: uniqueName(/\W/.test(c) ? c.replace(/\W+/g, "_").replace(/^_|_$/g, "") : c, taken, `col${j + 1}`), type };
  });
  return {
    name: uniqueName(name, takenBy(tables), "result"),
    columns,
    rows: result.rows.slice(0, MAX_ROWS).map((r) => r.map((v, j) => (columns[j].type === "text" ? convert(v, "text") : v))),
  };
}

const MAX_BARS = 24, MAX_POINTS = 200, MAX_SERIES = 3;

/** A query's result as the cells of a sheet. A text such as 01234 stays text; a day is typed as one. */
export function cellsFromResult(res: QueryResult): Record<string, string> {
  return gridToCells([
    res.columns.map(textRaw),
    ...res.rows.map((r) => r.map((v) => (v === null ? "" : typeof v === "string" && !/^\d{4}-\d\d-\d\d$/.test(v) ? textRaw(v) : String(v)))),
  ]);
}

/** A chart of the result: its number columns against its first other column (or its first, when all are numbers). */
export function chartFromResult(result: QueryResult, kind: "bar" | "line"): { panel: Extract<Panel, { type: "chart" }>; note: string } | { error: string } {
  const numbers = result.columns.map((_, j) => j).filter((j) => result.rows.some((r) => r[j] !== null) && result.rows.every((r) => r[j] === null || typeof r[j] === "number"));
  const other = result.columns.findIndex((_, j) => !numbers.includes(j));
  const by = other >= 0 ? other : numbers.length > 1 ? 0 : -1;
  const all = numbers.filter((j) => j !== by), values = all.slice(0, MAX_SERIES);
  if (!values.length) return { error: "A chart needs a column of numbers in the result." };
  const most = kind === "bar" ? MAX_BARS : MAX_POINTS;
  const rows = result.rows.slice(0, most);
  const label = (v: Cell) => { const s = v === null ? "(empty)" : String(v); return s.length > 14 ? `${s.slice(0, 13)}…` : s; };
  const notes: string[] = [];
  if (result.rows.length > most) notes.push(`Showing the first ${most} of ${count(result.total ?? result.rows.length, "row")}.`);
  if (all.length > MAX_SERIES) notes.push(`Showing the first ${MAX_SERIES} of ${all.length} number columns.`);
  return {
    panel: {
      type: "chart", kind, unit: "",
      title: `${values.map((j) => result.columns[j]).join(", ")}${by < 0 ? "" : ` by ${result.columns[by]}`}`,
      labels: rows.map((r, i) => (by < 0 ? String(i + 1) : label(r[by]))),
      series: values.map((j) => ({ name: result.columns[j], values: rows.map((r) => r[j] as number | null) })),
    },
    note: notes.join(" "),
  };
}
