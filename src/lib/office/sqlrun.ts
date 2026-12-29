/* ────────────────────────────────────────────────────────────────────────────
   Base: running a query tree over tables in memory.

   Each expression is turned once into a function over a row, so a wrong name
   is reported even when a table is empty. Conditions have three outcomes, as
   in every SQL database: a comparison with an empty value is "unknown" (null
   here), NOT unknown is still unknown, and WHERE keeps only what is true.

   A join is matched through an index on its equalities, then checked against
   the whole condition, so 5,000 rows by 5,000 do not mean 25 million tests.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import type { Cell, QueryResult, Table } from "./basedb";
import { FUNCTIONS, bucket, callFunction, compare, order, truth } from "./sqlfns";
import { mapParts, parseSql, sqlError, type Expr, type Query, type Source } from "./sqlparse";

type Row = Cell[];
/** `group` is the rows a total is taken over; without one, the row itself. */
type Run = (row: Row, group?: Row[]) => Cell;
/** The tables a name can come from; `at` is where each one's columns start in a joined row. */
type Scope = Array<{ as: string; cols: string[]; at: number }>;
interface Ctx { tables: Table[]; sql: string; today: string | null }

/** Past these a join would freeze the tab: row pairs tested, and rows kept. */
const MAX_PAIRS = 5_000_000, MAX_JOINED = 500_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const and3 = (a: boolean | null, b: boolean | null) => (a === false || b === false ? false : a === null || b === null ? null : true);
const equal = (a: Cell, b: Cell) => (a === null || b === null ? null : compare(a, b) === 0);
const flip = (v: boolean | null, not: boolean) => (v === null ? null : v !== not);

function parts(e: Expr): Expr[] { const out: Expr[] = []; mapParts(e, (x) => { out.push(x); return x; }); return out; }
const firstTotal = (e: Expr): Extract<Expr, { e: "agg" }> | undefined => { if (e.e === "agg") return e; for (const x of parts(e)) { const f = firstTotal(x); if (f) return f; } return undefined; };
const conjuncts = (e: Expr | undefined): Expr[] => (!e ? [] : e.e === "bin" && e.op === "AND" ? [...conjuncts(e.a), ...conjuncts(e.b)] : [e]);

/** Every place in a joined row that a column's name fits. */
function places(scope: Scope, e: Extract<Expr, { e: "col" }>): number[] {
  return scope.flatMap((s) => {
    if (e.table !== undefined && !same(s.as, e.table)) return [];
    const i = s.cols.map((c) => c.toLowerCase()).lastIndexOf(e.name.toLowerCase());
    return i < 0 ? [] : [s.at + i];
  });
}

function place(ctx: Ctx, scope: Scope, e: Extract<Expr, { e: "col" }>): number {
  const at = places(scope, e);
  if (at.length === 1) return at[0];
  const names = scope.map((s) => s.as);
  if (at.length) throw sqlError(ctx.sql, e.at, `"${e.name}" is in more than one table`, `Write ${scope.filter((s) => s.cols.some((c) => same(c, e.name))).map((s) => `${s.as}.${e.name}`).join(" or ")}.`);
  const from = e.table === undefined ? undefined : scope.find((s) => same(s.as, e.table!));
  if (e.table !== undefined && !from) throw sqlError(ctx.sql, e.at, `No table "${e.table}" in this query`, `Tables: ${names.join(", ")}.`);
  const seen = from ? [from] : scope;
  const list = seen.length === 1 ? seen[0].cols : seen.flatMap((s) => s.cols.map((c) => `${s.as}.${c}`));
  throw sqlError(ctx.sql, e.at, `No column "${e.name}" in ${seen.map((s) => s.as).join(" or ")}`, `Columns: ${list.join(", ")}.${e.quoted ? ` For text, use single quotes: '${e.name}'.` : ""}`);
}

/* ── expressions ─────────────────────────────────────────────────────────── */

/** `noTotals` says why COUNT, SUM and the like cannot be used here, when they cannot. */
function compile(ctx: Ctx, scope: Scope, e: Expr, noTotals = ""): Run {
  const sub = (x: Expr) => compile(ctx, scope, x, noTotals);
  switch (e.e) {
    case "lit": return () => e.v;
    case "star": throw sqlError(ctx.sql, e.at, "* is only allowed on its own or in COUNT(*)");
    case "col": { const i = place(ctx, scope, e); return (row) => row[i] ?? null; }
    case "neg": { const a = sub(e.a); return (r, g) => { const v = a(r, g); return typeof v === "number" ? -v : null; }; }
    case "not": { const a = sub(e.a); return (r, g) => flip(truth(a(r, g)), true); }
    case "agg": return total(ctx, scope, e, noTotals);
    case "fn": { const f = FUNCTIONS.get(e.fn)!, args = e.args.map(sub); return (r, g) => callFunction(f, args.map((a) => a(r, g)), ctx.today); }
    case "case": {
      const on = e.on && sub(e.on), whens = e.whens.map(([w, t]) => [sub(w), sub(t)] as const), other = e.other && sub(e.other);
      return (r, g) => {
        const v = on ? on(r, g) : null;
        for (const [w, then] of whens) if (on ? equal(v, w(r, g)) : truth(w(r, g))) return then(r, g);
        return other ? other(r, g) : null;
      };
    }
    case "like": {
      const a = sub(e.a), pat = sub(e.pat);
      let last = "", re = /^$/;
      return (r, g) => {
        const v = a(r, g), p = pat(r, g);
        if (v === null || p === null) return null;
        if (String(p) !== last) { last = String(p); re = new RegExp(`^${last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "is"); }
        return re.test(String(v)) !== e.not;
      };
    }
    case "in": return e.query ? inQuery(ctx, sub(e.a), e.query, e.not, e.at) : inList(sub(e.a), e.list.map(sub), e.not);
    case "isnull": { const a = sub(e.a); return (r, g) => (a(r, g) === null) !== e.not; }
    case "between": {
      const a = sub(e.a), lo = sub(e.lo), hi = sub(e.hi);
      return (r, g) => {
        const v = a(r, g), l = lo(r, g), h = hi(r, g);
        if (v === null) return null;
        return flip(and3(l === null ? null : compare(v, l) >= 0, h === null ? null : compare(v, h) <= 0), e.not);
      };
    }
    case "bin": return binary(e.op, sub(e.a), sub(e.b));
  }
}

function binary(op: string, a: Run, b: Run): Run {
  if (op === "AND") return (r, g) => { const x = truth(a(r, g)); return x === false ? false : and3(x, truth(b(r, g))); };
  if (op === "OR") return (r, g) => { const x = truth(a(r, g)); if (x) return true; const y = truth(b(r, g)); return y ? true : x === null || y === null ? null : false; };
  return (r, g) => {
    const x = a(r, g), y = b(r, g);
    if (x === null || y === null) return null;
    if (op === "||") return String(x) + String(y);
    if (op === "+" || op === "-" || op === "*" || op === "/") {
      if (typeof x !== "number" || typeof y !== "number") return null;
      return op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : y === 0 ? null : x / y;
    }
    const d = compare(x, y);
    return op === "=" ? d === 0 : op === "<>" ? d !== 0 : op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0;
  };
}

function inList(a: Run, list: Run[], not: boolean): Run {
  return (r, g) => {
    const v = a(r, g);
    let hit: boolean | null = false;
    for (const x of list) { const d = equal(v, x(r, g)); if (d) return !not; if (d === null) hit = null; }
    return flip(hit, not);
  };
}

function inQuery(ctx: Ctx, a: Run, q: Query, not: boolean, at: number): Run {
  const { columns, rows } = runTree(ctx, q);
  if (columns.length !== 1) throw sqlError(ctx.sql, at, `The query after IN must give one column, not ${columns.length}`);
  const index = new Map<string, Cell[]>();
  let unknown = false;
  for (const [v] of rows) { if (v === null) { unknown = true; continue; } const k = bucket(v); const had = index.get(k); if (had) had.push(v); else index.set(k, [v]); }
  return (r, g) => {
    const v = a(r, g);
    if (!rows.length) return not;
    if (v === null) return null;
    return index.get(bucket(v))?.some((x) => compare(x, v) === 0) ? !not : unknown ? null : not;
  };
}

function total(ctx: Ctx, scope: Scope, e: Extract<Expr, { e: "agg" }>, noTotals: string): Run {
  if (noTotals) throw sqlError(ctx.sql, e.at, `${e.fn} cannot be used ${noTotals}`);
  if (e.arg === "*") return (r, g) => (g ?? [r]).length;
  const arg = compile(ctx, scope, e.arg, "inside another total");
  return (r, g) => {
    let vals = (g ?? [r]).map((x) => arg(x)).filter((v) => v !== null);
    if (e.distinct) vals = [...new Set(vals)];
    if (e.fn === "COUNT") return vals.length;
    if (e.fn === "MIN") return vals.length ? vals.reduce((a, b) => (order(a, b) <= 0 ? a : b)) : null;
    if (e.fn === "MAX") return vals.length ? vals.reduce((a, b) => (order(a, b) >= 0 ? a : b)) : null;
    const nums = vals.filter((v): v is number => typeof v === "number");
    if (!nums.length) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    return e.fn === "SUM" ? sum : sum / nums.length;
  };
}

/* ── FROM and JOIN ───────────────────────────────────────────────────────── */

function load(ctx: Ctx, s: Source): { cols: string[]; rows: Row[] } {
  if (typeof s.table !== "string") { const r = runTree(ctx, s.table); return { cols: r.columns, rows: r.rows }; }
  const name = s.table;
  const t = ctx.tables.find((x) => same(x.name, name));
  if (!t) throw sqlError(ctx.sql, s.at, `No table named "${name}"`, `Tables: ${ctx.tables.map((x) => x.name).join(", ") || "none"}.`);
  // A joined row is addressed by position, so every row has to be full width.
  return { cols: t.columns.map((c) => c.name), rows: t.rows.map((r) => (r.length === t.columns.length ? r : t.columns.map((_, i) => r[i] ?? null))) };
}

function joined(ctx: Ctx, q: Query): { scope: Scope; rows: Row[] } {
  const loaded = q.sources.map((s) => load(ctx, s));
  const scope: Scope = [];
  let width = 0;
  q.sources.forEach((s, i) => {
    if (scope.some((x) => same(x.as, s.as))) throw sqlError(ctx.sql, s.at, `${s.as} is in this query twice`, `Give each its own short name, for example FROM ${s.as} a JOIN ${s.as} b.`);
    scope.push({ as: s.as, cols: loaded[i].cols, at: width });
    width += loaded[i].cols.length;
  });
  let rows = loaded[0].rows, pairs = 0;
  for (let k = 1; k < loaded.length; k++) {
    const s = q.sources[k], right = loaded[k].rows, start = scope[k].at, end = start + loaded[k].cols.length;
    const here = scope.slice(0, k + 1);
    const on = s.on && compile(ctx, here, s.on, "in ON");
    // WHERE's equalities may pick the pairs too: a row that fails one is dropped later anyway.
    // Not for a LEFT JOIN, where finding no match has a meaning of its own.
    const keys = [...conjuncts(s.on).map((e) => ({ e, scope: here })), ...(s.join === "left" ? [] : conjuncts(q.where).map((e) => ({ e, scope })))].flatMap(({ e, scope: from }) => {
      if (e.e !== "bin" || e.op !== "=" || firstTotal(e)) return [];
      const side = (x: Expr) => { const at = columnsOf(from, x); return !at?.length ? "" : at.every((i) => i < start) ? "l" : at.every((i) => i >= start && i < end) ? "r" : ""; };
      const [a, b] = side(e.a) === "r" ? [e.b, e.a] : [e.a, e.b];
      return side(a) === "l" && side(b) === "r" ? [[compile(ctx, from, a), compile(ctx, from, b)]] : [];
    });
    const keyOf = (row: Row, which: 0 | 1): string | null => { let key = ""; for (const pair of keys) { const v = pair[which](row); if (v === null) return null; key += `${bucket(v)}\u0001`; } return key; };
    const index = new Map<string, Row[]>();
    if (keys.length) {
      const pad: Row = Array(start).fill(null);
      for (const r of right) { const key = keyOf(pad.concat(r), 1); if (key === null) continue; const had = index.get(key); if (had) had.push(r); else index.set(key, [r]); }
    }
    const none: Row = Array(end - start).fill(null);
    const out: Row[] = [];
    for (const l of rows) {
      let matched = false;
      for (const r of keys.length ? index.get(keyOf(l, 0) ?? "") ?? [] : right) {
        if (++pairs > MAX_PAIRS) tooMany(ctx, s);
        const row = l.concat(r);
        if (on && !truth(on(row))) continue;
        matched = true;
        out.push(row);
      }
      if (!matched && s.join === "left") out.push(l.concat(none));
      if (out.length > MAX_JOINED) tooMany(ctx, s);
    }
    rows = out;
  }
  return { scope, rows };
}

function tooMany(ctx: Ctx, s: Source): never {
  throw sqlError(ctx.sql, s.at, `Joining ${s.as} makes too many rows`, "Match the tables on an equal column, for example ON a.id = b.id.");
}

/** Where an expression's columns are, or null if a name is unknown or unclear. */
function columnsOf(scope: Scope, e: Expr): number[] | null {
  if (e.e === "col") { const at = places(scope, e); return at.length === 1 ? at : null; }
  const out: number[] = [];
  for (const x of parts(e)) { const at = columnsOf(scope, x); if (!at) return null; out.push(...at); }
  return out;
}

/* ── SELECT ──────────────────────────────────────────────────────────────── */

/** An output row and the values it sorts by. */
interface Out { cells: Row; keys: Row }

const position = (e: Expr) => (e.e === "lit" && typeof e.v === "number" && e.at !== undefined ? { n: e.v, at: e.at } : null);

/** What SELECT gives. `at` is set for a column that * brought in, which may share its name with another. */
interface Output { expr: Expr; name: string; table?: string; at?: number }

function outputs(ctx: Ctx, q: Query, scope: Scope): Output[] {
  const out = q.select.flatMap(({ expr, as, named }): Output[] => {
    if (expr.e !== "star") return [{ expr, name: as, table: !named && expr.e === "col" ? expr.table : undefined }];
    const from = expr.table === undefined ? scope : scope.filter((s) => same(s.as, expr.table!));
    if (!from.length) throw sqlError(ctx.sql, expr.at, `No table "${expr.table}" in this query`, `Tables: ${scope.map((s) => s.as).join(", ")}.`);
    return from.flatMap((s) => s.cols.map((c, i) => ({ expr: { e: "col", name: c, table: s.as, at: expr.at }, name: c, table: s.as, at: s.at + i })));
  });
  // Two tables' "id" side by side: say whose each one is.
  const seen = new Map<string, number>();
  for (const o of out) seen.set(o.name.toLowerCase(), (seen.get(o.name.toLowerCase()) ?? 0) + 1);
  return out.map((o) => (o.table !== undefined && scope.length > 1 && seen.get(o.name.toLowerCase())! > 1 ? { ...o, name: `${o.table}.${o.name}` } : o));
}

/** The output column a GROUP BY or ORDER BY number stands for. */
function byPosition(ctx: Ctx, what: string, p: { n: number; at: number }, width: number): number {
  if (!Number.isInteger(p.n) || p.n < 1 || p.n > width) throw sqlError(ctx.sql, p.at, `${what} ${p.n} is not one of the ${width} columns`);
  return p.n - 1;
}

function runSelect(ctx: Ctx, q: Query, orderBy: Query["orderBy"]): { columns: string[]; out: Out[] } {
  const src = joined(ctx, q), scope = src.scope;
  const outs = outputs(ctx, q, scope);
  const columns = outs.map((o) => o.name);
  const named = (name: string) => q.select.find((s) => s.named && same(s.as, name))?.expr;
  /** Put the expression in place of each name given with AS, unless `keep` says the name is a column here. */
  const spell = (e: Expr, keep: (c: Extract<Expr, { e: "col" }>) => boolean): Expr => (e.e === "col" ? (e.table === undefined && !keep(e) && named(e.name)) || e : mapParts(e, (x) => spell(x, keep)));
  const isColumn = (c: Extract<Expr, { e: "col" }>) => places(scope, c).length > 0;

  const groupBy = q.groupBy.map((g) => {
    const p = position(g);
    const e = p ? outs[byPosition(ctx, "GROUP BY", p, outs.length)].expr : spell(g, isColumn);
    if (p && firstTotal(e)) throw sqlError(ctx.sql, p.at, `GROUP BY ${p.n} is a total, which cannot be grouped by`);
    return e;
  });
  // "HAVING n > 1" means the n in SELECT, even when a column that is not grouped by has that name.
  const having = q.having && spell(q.having, (c) => isColumn(c) && q.groupBy.some((g) => g.e === "col" && same(g.name, c.name)));
  const sorts = orderBy.map(({ expr }) => {
    const p = position(expr);
    if (p) return byPosition(ctx, "ORDER BY", p, outs.length);
    const i = expr.e === "col" && expr.table === undefined ? columns.findIndex((c) => same(c, expr.name)) : -1;
    return i >= 0 ? i : spell(expr, isColumn);
  });

  const where = q.where && compile(ctx, scope, q.where, "in WHERE; use HAVING after GROUP BY");
  const rows = where ? src.rows.filter((r) => truth(where(r))) : src.rows;
  const cells = outs.map(({ expr, at }): Run => (at === undefined ? compile(ctx, scope, expr) : (r) => r[at] ?? null));
  const keys = sorts.map((s) => (typeof s === "number" ? s : compile(ctx, scope, s)));
  const emit = (r: Row, g?: Row[]): Out => { const c = cells.map((f) => f(r, g)); return { cells: c, keys: keys.map((k) => (typeof k === "number" ? c[k] : k(r, g))) }; };

  let out: Out[];
  if (groupBy.length || having || outs.some((o) => firstTotal(o.expr)) || sorts.some((s) => typeof s !== "number" && firstTotal(s))) {
    const by = groupBy.map((g) => compile(ctx, scope, g, "in GROUP BY"));
    const keep = having && compile(ctx, scope, having);
    const groups = new Map<string, Row[]>();
    for (const r of rows) { const key = JSON.stringify(by.map((f) => f(r))); const had = groups.get(key); if (had) had.push(r); else groups.set(key, [r]); }
    if (!groups.size && !by.length) groups.set("[]", []);
    out = [...groups.values()].filter((g) => !keep || truth(keep(g[0] ?? [], g))).map((g) => emit(g[0] ?? [], g));
  } else out = rows.map((r) => emit(r));
  return { columns, out: q.distinct ? unique(out) : out };
}

function unique(out: Out[]): Out[] {
  const seen = new Set<string>();
  return out.filter((o) => { const k = JSON.stringify(o.cells); if (seen.has(k)) return false; seen.add(k); return true; });
}

function runTree(ctx: Ctx, q: Query): QueryResult {
  const first = runSelect(ctx, q, q.unions.length ? [] : q.orderBy), columns = first.columns;
  let out = first.out;
  for (const u of q.unions) {
    const next = runSelect(ctx, u.query, []);
    if (next.columns.length !== columns.length) throw sqlError(ctx.sql, u.at, `Both sides of UNION need the same number of columns, not ${columns.length} and ${next.columns.length}`);
    out = out.concat(next.out);
    if (!u.all) out = unique(out);
  }
  if (q.unions.length && q.orderBy.length) {
    const scope: Scope = [{ as: "the result", cols: columns, at: 0 }];
    const keys = q.orderBy.map(({ expr }) => { const p = position(expr); if (!p) return compile(ctx, scope, expr, "in ORDER BY after UNION"); const i = byPosition(ctx, "ORDER BY", p, columns.length); return (r: Row) => r[i]; });
    out = out.map(({ cells }) => ({ cells, keys: keys.map((k) => k(cells)) }));
  }
  if (q.orderBy.length) {
    out.sort((x, y) => {
      for (let i = 0; i < q.orderBy.length; i++) { const d = order(x.keys[i], y.keys[i]); if (d) return q.orderBy[i].desc ? -d : d; }
      return 0;
    });
  }
  const start = q.offset ?? 0;
  return { columns, rows: out.slice(start, q.limit === undefined ? undefined : start + q.limit).map((o) => o.cells) };
}

/** Run a query. `today` (YYYY-MM-DD) is what TODAY() gives. `total` is set when more than `maxRows` rows were found. */
export function runQuery(tables: Table[], sql: string, maxRows = 10_000, today: string | null = null): QueryResult {
  const r = runTree({ tables, sql, today }, parseSql(sql));
  return r.rows.length > maxRows ? { columns: r.columns, rows: r.rows.slice(0, maxRows), total: r.rows.length } : r;
}
