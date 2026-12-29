/* ────────────────────────────────────────────────────────────────────────────
   Base: SQL text to a query tree. What is supported is listed in basedb.ts.

   Words that came with joins, UNION and CASE (left, end, on, ...) are only
   special where they can be nothing else, so a column called "end" still
   works without quotes.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import type { Cell } from "./basedb";
import { FUNCTIONS } from "./sqlfns";

/** An error that says where in the query it is. `more` follows the place. */
export function sqlError(sql: string, at: number, message: string, more = ""): Error {
  const before = sql.slice(0, at).split("\n");
  return new Error(`${message} (line ${before.length}, column ${before[before.length - 1].length + 1}).${more && ` ${more}`}`);
}

/* ── lexing ──────────────────────────────────────────────────────────────── */

type T = { k: "id" | "num" | "str" | "op" | "kw"; v: string; at: number; quoted?: true };
const KW = new Set(["SELECT", "DISTINCT", "FROM", "WHERE", "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC", "LIMIT", "OFFSET", "AND", "OR", "NOT", "LIKE", "IN", "IS", "NULL", "BETWEEN", "AS", "TRUE", "FALSE"]);

function lex(sql: string): T[] {
  const out: T[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i], at = i;
    if (/\s/.test(c)) { i++; continue; }
    if (sql.startsWith("--", i)) { while (i < sql.length && sql[i] !== "\n") i++; continue; }
    if (c === "'") {
      let v = ""; i++;
      while (i < sql.length) { if (sql[i] === "'") { if (sql[i + 1] === "'") { v += "'"; i += 2; continue; } break; } v += sql[i++]; }
      if (sql[i] !== "'") throw sqlError(sql, at, "Unclosed text in quotes");
      i++; out.push({ k: "str", v, at }); continue;
    }
    if (c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      const e = sql.indexOf(close, i + 1);
      if (e < 0) throw sqlError(sql, at, "Unclosed quoted name");
      out.push({ k: "id", v: sql.slice(i + 1, e), at, quoted: true }); i = e + 1; continue;
    }
    const n = /^\d+(\.\d+)?/.exec(sql.slice(i, i + 400));
    if (n) { out.push({ k: "num", v: n[0], at }); i += n[0].length; continue; }
    const id = /^[A-Za-z_][\w]*/.exec(sql.slice(i, i + 400));
    if (id) { const up = id[0].toUpperCase(); out.push(KW.has(up) ? { k: "kw", v: up, at } : { k: "id", v: id[0], at }); i += id[0].length; continue; }
    const op = /^(<=|>=|<>|!=|\|\||[=<>*,().+\-/;])/.exec(sql.slice(i, i + 2));
    if (op) { out.push({ k: "op", v: op[0], at }); i += op[0].length; continue; }
    throw sqlError(sql, at, `Unexpected "${c}"`);
  }
  while (out.length && out[out.length - 1].v === ";" && out[out.length - 1].k === "op") out.pop();
  return out;
}

/* ── the tree ────────────────────────────────────────────────────────────── */

export type Expr =
  | { e: "col"; name: string; table?: string; at: number; quoted?: true }
  | { e: "lit"; v: Cell; at?: number }
  | { e: "star"; table?: string; at: number }
  | { e: "agg"; fn: string; arg: Expr | "*"; distinct: boolean; at: number }
  | { e: "bin"; op: string; a: Expr; b: Expr }
  | { e: "not"; a: Expr }
  | { e: "neg"; a: Expr }
  | { e: "like"; a: Expr; pat: Expr; not: boolean }
  | { e: "in"; a: Expr; list: Expr[]; query?: Query; not: boolean; at: number }
  | { e: "isnull"; a: Expr; not: boolean }
  | { e: "between"; a: Expr; lo: Expr; hi: Expr; not: boolean }
  | { e: "case"; on?: Expr; whens: Array<[Expr, Expr]>; other?: Expr }
  | { e: "fn"; fn: string; args: Expr[] };

/** The same expression with `f` applied to each part (not into a subquery, which has its own names). */
export function mapParts(x: Expr, f: (e: Expr) => Expr): Expr {
  switch (x.e) {
    case "agg": return x.arg === "*" ? x : { ...x, arg: f(x.arg) };
    case "bin": return { ...x, a: f(x.a), b: f(x.b) };
    case "not": case "neg": case "isnull": return { ...x, a: f(x.a) };
    case "like": return { ...x, a: f(x.a), pat: f(x.pat) };
    case "in": return { ...x, a: f(x.a), list: x.list.map(f) };
    case "between": return { ...x, a: f(x.a), lo: f(x.lo), hi: f(x.hi) };
    case "case": return { ...x, on: x.on && f(x.on), whens: x.whens.map(([w, t]) => [f(w), f(t)]), other: x.other && f(x.other) };
    case "fn": return { ...x, args: x.args.map(f) };
    default: return x;
  }
}

export interface Source {
  join: "cross" | "inner" | "left";
  /** A table's name, or a query in brackets. */
  table: string | Query;
  as: string;
  on?: Expr;
  at: number;
}

export interface Query {
  distinct: boolean;
  /** `named` when the person gave the name with AS. */
  select: Array<{ expr: Expr; as: string; named: boolean }>;
  /** The first source's name; `sources` has them all. */
  from: string;
  sources: Source[];
  where?: Expr;
  groupBy: Expr[];
  having?: Expr;
  unions: Array<{ all: boolean; query: Query; at: number }>;
  /** Of the whole result, unions included. A bare number is a column's position. */
  orderBy: Array<{ expr: Expr; desc: boolean }>;
  limit?: number;
  offset?: number;
}

/* ── parsing ─────────────────────────────────────────────────────────────── */

const AGGS = new Set(["COUNT", "SUM", "AVG", "MIN", "MAX"]);
/** Words that follow a table and so cannot be its short name unless quoted. */
const AFTER_TABLE = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "ON", "USING", "UNION", "EXCEPT", "INTERSECT"]);
const WANTED: Record<string, string> = { id: "a name", num: "a number" };

export function parseSql(sql: string): Query {
  const t = lex(sql);
  let p = 0;
  const peek = (o = 0): T | undefined => t[p + o];
  const fail = (message: string, more = "", at = peek()?.at ?? sql.length): never => { throw sqlError(sql, at, message, more); };
  const found = () => (peek() ? `found "${peek()!.v}"` : "but the query ends");
  const is = (k: T["k"], v?: string, o = 0) => { const x = peek(o); return x?.k === k && (v === undefined || (x.v.toUpperCase() === v && !x.quoted)); };
  const take = (k: T["k"], v?: string, more = ""): T => { if (!is(k, v)) fail(`Expected ${v ?? WANTED[k] ?? k}, ${found()}`, more); return t[p++]; };
  const opt = (k: T["k"], v?: string) => (is(k, v) ? t[p++] : null);

  function primary(): Expr {
    if (is("op", "(") && is("kw", "SELECT", 1)) fail("A query in brackets can only follow FROM, JOIN or IN");
    if (opt("op", "(")) { const e = or(); take("op", ")"); return e; }
    if (opt("op", "-")) return { e: "neg", a: primary() };
    const at = peek()?.at ?? sql.length;
    if (is("num")) return { e: "lit", v: Number(t[p++].v), at };
    if (is("str")) return { e: "lit", v: t[p++].v };
    if (opt("kw", "NULL")) return { e: "lit", v: null };
    if (opt("kw", "TRUE")) return { e: "lit", v: true };
    if (opt("kw", "FALSE")) return { e: "lit", v: false };
    if (opt("op", "*")) return { e: "star", at };
    if (is("id", "CASE") && peek(1) && (peek(1)!.k === "op" ? is("op", "(", 1) : peek(1)!.k !== "kw" || /^(NOT|NULL|TRUE|FALSE)$/.test(peek(1)!.v))) return caseOf();
    if (is("id")) {
      const { v: name, quoted } = t[p++];
      const up = name.toUpperCase();
      if (opt("op", "(")) return call(name, up, at);
      if (opt("op", ".")) return opt("op", "*") ? { e: "star", table: name, at } : { e: "col", table: name, name: take("id").v, at };
      if (up === "CURRENT_DATE" && !quoted) return { e: "fn", fn: "TODAY", args: [] };
      return { e: "col", name, at, quoted };
    }
    return fail(peek() ? `Unexpected "${peek()!.v}"` : "The query ends too early");
  }
  function call(name: string, up: string, at: number): Expr {
    if (AGGS.has(up)) {
      const distinct = !!opt("kw", "DISTINCT");
      const arg: Expr | "*" = up === "COUNT" && !distinct && opt("op", "*") ? "*" : or();
      take("op", ")");
      return { e: "agg", fn: up, arg, distinct, at };
    }
    const f = FUNCTIONS.get(up);
    if (!f) return fail(`Unknown function ${name}`, "", at);
    const args: Expr[] = [];
    if (!is("op", ")")) { do args.push(or()); while (opt("op", ",")); }
    take("op", ")");
    if (args.length < f.min || args.length > f.max) fail(`${up} takes ${f.min === f.max ? f.min : f.max === 99 ? `at least ${f.min}` : `${f.min} to ${f.max}`} value${f.max === 1 ? "" : "s"}, not ${args.length}`, "", at);
    return { e: "fn", fn: up, args };
  }
  function caseOf(): Expr {
    p++;
    const on = is("id", "WHEN") ? undefined : or();
    const whens: Array<[Expr, Expr]> = [];
    do { take("id", "WHEN"); const w = or(); take("id", "THEN"); whens.push([w, or()]); } while (is("id", "WHEN"));
    const other = opt("id", "ELSE") ? or() : undefined;
    take("id", "END");
    return { e: "case", on, whens, other };
  }
  function mul(): Expr { let a = primary(); while (is("op", "*") || is("op", "/")) { const op = t[p++].v; a = { e: "bin", op, a, b: primary() }; } return a; }
  function add(): Expr { let a = mul(); while (is("op", "+") || is("op", "-") || is("op", "||")) { const op = t[p++].v; a = { e: "bin", op, a, b: mul() }; } return a; }
  function cmp(): Expr {
    const a = add();
    const not = !!opt("kw", "NOT");
    if (opt("kw", "LIKE")) return { e: "like", a, pat: add(), not };
    if (is("kw", "IN")) {
      const at = t[p++].at;
      take("op", "(");
      const list: Expr[] = [];
      const query = is("kw", "SELECT") ? statement() : undefined;
      if (!query) { do list.push(add()); while (opt("op", ",")); }
      take("op", ")");
      return { e: "in", a, list, query, not, at };
    }
    if (opt("kw", "BETWEEN")) { const lo = add(); take("kw", "AND"); return { e: "between", a, lo, hi: add(), not }; }
    if (not) fail("NOT must be followed by LIKE, IN or BETWEEN here");
    if (opt("kw", "IS")) { const n = !!opt("kw", "NOT"); take("kw", "NULL"); return { e: "isnull", a, not: n }; }
    for (const op of ["=", "!=", "<>", "<=", ">=", "<", ">"]) if (opt("op", op)) return { e: "bin", op: op === "!=" ? "<>" : op, a, b: add() };
    return a;
  }
  function not(): Expr { return opt("kw", "NOT") ? { e: "not", a: not() } : cmp(); }
  function and(): Expr { let a = not(); while (opt("kw", "AND")) a = { e: "bin", op: "AND", a, b: not() }; return a; }
  function or(): Expr { let a = and(); while (opt("kw", "OR")) a = { e: "bin", op: "OR", a, b: and() }; return a; }

  function source(join: Source["join"]): Source {
    const at = peek()?.at ?? sql.length;
    let table: string | Query;
    if (opt("op", "(")) { table = statement(); take("op", ")"); } else table = take("id").v;
    const short = opt("kw", "AS") ? take("id").v : is("id") && (peek()!.quoted || !AFTER_TABLE.has(peek()!.v.toUpperCase())) ? t[p++].v : "";
    return { join, table, as: short || (typeof table === "string" ? table : "query"), at };
  }
  function sources(): Source[] {
    const out = [source("cross")];
    for (;;) {
      if (opt("op", ",")) { out.push(source("cross")); continue; }
      if (is("id", "RIGHT") || is("id", "FULL") || is("id", "NATURAL")) fail(`${peek()!.v.toUpperCase()} JOIN is not supported`, "Use JOIN, LEFT JOIN or CROSS JOIN.");
      if (opt("id", "CROSS")) { take("id", "JOIN"); out.push(source("cross")); continue; }
      const left = !!opt("id", "LEFT");
      if (left) opt("id", "OUTER");
      if (!left && !is("id", "INNER") && !is("id", "JOIN")) return out;
      if (!left) opt("id", "INNER");
      take("id", "JOIN");
      const s = source(left ? "left" : "inner");
      take("id", "ON", "Say how the tables match, for example ON a.id = b.id.");
      out.push({ ...s, on: or() });
    }
  }
  function select(): Query {
    take("kw", "SELECT", "Queries only read; change rows in the table itself.");
    const distinct = !!opt("kw", "DISTINCT");
    const items: Query["select"] = [];
    do {
      const expr = or();
      const as = opt("kw", "AS") ? take("id").v : is("id") ? t[p++].v : "";
      items.push({ expr, as: as || label(expr), named: !!as });
    } while (opt("op", ","));
    take("kw", "FROM");
    const from = sources();
    const q: Query = { distinct, select: items, from: from[0].as, sources: from, groupBy: [], unions: [], orderBy: [] };
    if (opt("kw", "WHERE")) q.where = or();
    if (opt("kw", "GROUP")) { take("kw", "BY"); do q.groupBy.push(add()); while (opt("op", ",")); }
    if (opt("kw", "HAVING")) q.having = or();
    return q;
  }
  function statement(): Query {
    const q = select();
    while (is("id", "UNION")) { const at = t[p++].at; q.unions.push({ at, all: !!opt("id", "ALL"), query: select() }); }
    if (opt("kw", "ORDER")) {
      take("kw", "BY");
      do {
        const expr = add();
        const desc = !!opt("kw", "DESC");
        if (!desc) opt("kw", "ASC");
        q.orderBy.push({ expr, desc });
      } while (opt("op", ","));
    }
    if (opt("kw", "LIMIT")) { q.limit = Number(take("num").v); if (opt("kw", "OFFSET")) q.offset = Number(take("num").v); }
    return q;
  }

  const q = statement();
  if (p < t.length) fail(`Unexpected "${t[p].v}" after the end of the query`);
  return q;
}

function label(e: Expr): string {
  switch (e.e) {
    case "col": return e.name;
    case "star": return "*";
    case "agg": return `${e.fn}(${e.distinct ? "DISTINCT " : ""}${e.arg === "*" ? "*" : label(e.arg)})`;
    case "lit": return String(e.v);
    case "fn": return `${e.fn}(${e.args.map(label).join(", ")})`;
    default: return "expr";
  }
}
