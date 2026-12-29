/* ────────────────────────────────────────────────────────────────────────────
   Base: small tables and a SQL subset over them.

   LibreOffice Base is a front end to a database; in a browser OS the useful
   core is typed tables you can fill in, and questions you can ask of them.
   Questions are SQL -- which an AI can write from plain English and a person
   can read and correct -- parsed and run here, never passed to eval, and
   limited to SELECT (a query cannot change a table).

   Supported:
     SELECT [DISTINCT] * | t.* | expr [AS name], ...
     FROM table [name] | (SELECT ...) name
       [[INNER] JOIN | LEFT JOIN source ON cond] [CROSS JOIN source | , source]
     [WHERE cond AND/OR/NOT cond, with = != <> < > <= >= LIKE IS [NOT] NULL
        BETWEEN, IN (values or SELECT ...)]
     [GROUP BY expr|name|n] [HAVING cond]
     [UNION [ALL] SELECT ...]
     [ORDER BY expr|name|n [ASC|DESC], ...] [LIMIT n [OFFSET m]]
     COUNT/SUM/AVG/MIN/MAX([DISTINCT] expr), COUNT(*), CASE WHEN ... END, ||,
     and the functions listed in sqlfns.ts
   The parser is sqlparse.ts, the engine sqlrun.ts.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

export type ColType = "text" | "number" | "date" | "bool";
export interface Column { name: string; type: ColType }
export type Cell = string | number | boolean | null;
export interface Table { name: string; columns: Column[]; rows: Cell[][] }
/** `total` is there when only the first of that many rows are in `rows`. */
export interface QueryResult { columns: string[]; rows: Cell[][]; total?: number }

export { runQuery } from "./sqlrun";
export { parseSql, type Query } from "./sqlparse";

export function coerce(v: unknown, type: ColType): Cell {
  if (v === null || v === undefined || v === "") return null;
  if (type === "number") { const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, "").trim() || NaN); return Number.isFinite(n) ? n : null; }
  if (type === "bool") return v === true || /^(true|yes|1|y)$/i.test(String(v));
  if (type === "date") { const s = String(v).trim(); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; }
  return String(v);
}

export const NUMBER = /^-?(\d+|\d{1,3}(,\d{3})+|(?=\.\d))(\.\d+)?(e[+-]?\d+)?$/i;

/** Does this written number come back the same from a double? */
export function fitsNumber(v: string): boolean {
  const s = v.trim().replace(/,/g, ""), n = Number(s);
  if (!Number.isFinite(n)) return false;
  const digits = s.replace(/e.*$/i, "").replace(/[-.]/g, "").replace(/^0+/, "");
  return digits.length <= 15 || Number.isSafeInteger(n) || String(n) === s;
}

/** A calendar date written YYYY-MM-DD. The date field cannot show 2026-02-30, so that is not one. */
export function isDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return !!m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
}

/** The type a column's values fit without losing anything; `why` when they look like a narrower type but would. */
export function inferColumn(values: string[]): { type: ColType; why?: string } {
  const vs = values.map((v) => v.trim()).filter((v) => v !== "");
  if (!vs.length) return { type: "text" };
  if (vs.every((v) => NUMBER.test(v))) {
    if (vs.some((v) => /^-?0\d/.test(v))) return { type: "text", why: "leading zeros" };
    if (!vs.every(fitsNumber)) return { type: "text", why: "numbers too long to store exactly" };
    return { type: "number" };
  }
  if (vs.every((v) => /^\d{4}-\d{2}-\d{2}(?!\d)/.test(v))) {
    if (vs.every(isDate)) return { type: "date" };
    return { type: "text", why: vs.some((v) => /^.{10}[T ]\d/.test(v)) ? "dates with a time" : "some are not plain dates" };
  }
  if (vs.every((v) => /^(true|false|yes|no)$/i.test(v))) return { type: "bool" };
  return { type: "text" };
}

export const inferType = (values: string[]): ColType => inferColumn(values).type;

/** A schema description for an AI writing SQL. */
export function schemaText(tables: Table[]): string {
  return tables.map((t) => `${t.name}(${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}) -- ${t.rows.length} rows`).join("\n");
}
