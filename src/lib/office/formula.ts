/* ────────────────────────────────────────────────────────────────────────────
   Spreadsheet formulas: parse, evaluate, and shift for fill/copy.

   The Calc app's engine. A workbook is a list of sheets, each a map from "A1"
   to what the person typed. Anything starting with "=" is a formula; the rest
   is a literal (number, percentage, TRUE/FALSE, or text).

   Semantics follow Excel/LibreOffice where it matters for trust:
   - operator precedence: comparison < & < + - < * / < ^ < unary minus < %
   - errors are values that propagate (#DIV/0!, #VALUE!, #REF!, #NAME?, #N/A,
     #NUM!), and a formula that depends on itself is #CYCLE! rather than a
     stack overflow;
   - aggregates over a RANGE skip text and blanks, as SUM(A1:A9) does;
   - IF, IFERROR, IFS, CHOOSE, AND, OR evaluate lazily, so an error in the
     branch not taken does not poison the result.

   How it stays fast and safe on a big sheet: every cell is worked out once, in
   dependency order, with a stack of its own (not JavaScript's, which a
   5,000-row running balance overflows); a range is a view on the values, never
   a copy; and the second lookup in the same range builds an index of it.

   PURE. The clock for TODAY/NOW is a parameter.
   ──────────────────────────────────────────────────────────────────────────── */

import { dateToSerial, serialToDate, msToSerial, formatNumber, formatWithPattern, parseIsoDate, roundAt, isDateFormat } from "./numfmt";

export { dateToSerial, formatNumber, formatWithPattern } from "./numfmt";

export type ErrCode = "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#N/A" | "#NUM!" | "#CYCLE!" | "#ERROR!";
export interface FErr { error: ErrCode; detail?: string }
export type Scalar = number | string | boolean | null | FErr;

export interface Sheet { name: string; cells: Record<string, string> }
export interface Workbook { sheets: Sheet[] }

export const isErr = (v: unknown): v is FErr => typeof v === "object" && v !== null && "error" in v;
const err = (error: ErrCode, detail?: string): FErr => (detail ? { error, detail } : { error });

/* ── addresses ───────────────────────────────────────────────────────────── */

export function colToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function indexToCol(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export const addr = (c: number, r: number): string => `${indexToCol(c)}${r + 1}`;

export function parseAddr(a: string): { c: number; r: number; absC: boolean; absR: boolean } | null {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})$/.exec(a.trim());
  if (!m) return null;
  const r = Number(m[4]) - 1;
  if (r < 0) return null;
  return { c: colToIndex(m[2]), r, absC: m[1] === "$", absR: m[3] === "$" };
}

/* ── tokens ──────────────────────────────────────────────────────────────── */

type Tok =
  | { t: "num"; v: number; s: number; e: number }
  | { t: "str"; v: string; s: number; e: number }
  | { t: "bool"; v: boolean; s: number; e: number }
  | { t: "ref"; sheet?: string; ref: string; s: number; e: number }
  /** Whole columns or rows: A:C, $1:$2. */
  | { t: "lines"; axis: "col" | "row"; sheet?: string; a: string; b: string; ref: string; s: number; e: number }
  | { t: "ident"; v: string; s: number; e: number }
  | { t: "op"; v: string; s: number; e: number }
  | { t: "err"; v: ErrCode; s: number; e: number }
  | { t: "(" | ")" | "," | ":"; s: number; e: number };

const SHEET = "(?:('(?:[^']|'')+'|[\\p{L}_][\\p{L}\\p{N}_.]*)!)?";
const REF_RE = new RegExp(`^${SHEET}(\\$?[A-Za-z]{1,3}\\$?[0-9]{1,7})(?![\\p{L}\\p{N}_(])`, "u");
const LINES_RE = new RegExp(`^${SHEET}(?:(\\$?[A-Za-z]{1,3}):(\\$?[A-Za-z]{1,3})|(\\$?[0-9]{1,7}):(\\$?[0-9]{1,7}))(?![\\p{L}\\p{N}_.(])`, "u");
const unquote = (s: string | undefined) => (s === undefined ? undefined : s.startsWith("'") ? s.slice(1, -1).replace(/''/g, "'") : s);
const ERRS: ErrCode[] = ["#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#N/A", "#NUM!", "#CYCLE!", "#ERROR!"];

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    const s = i;
    if (ch === '"') {
      let v = "";
      i++;
      while (i < src.length) {
        if (src[i] === '"') { if (src[i + 1] === '"') { v += '"'; i += 2; continue; } break; }
        v += src[i++];
      }
      if (src[i] !== '"') throw new SyntaxError("Unclosed text in quotes.");
      i++;
      out.push({ t: "str", v, s, e: i });
      continue;
    }
    if (ch === "#") {
      const e = ERRS.find((x) => src.startsWith(x, i));
      if (!e) throw new SyntaxError(`Unknown error value at ${i + 1}.`);
      i += e.length;
      out.push({ t: "err", v: e, s, e: i });
      continue;
    }
    const lines = LINES_RE.exec(src.slice(i));
    if (lines && lines[4] !== "0" && lines[5] !== "0") {
      i += lines[0].length;
      const col = lines[2] !== undefined, a = (lines[2] ?? lines[4]).toUpperCase(), b = (lines[3] ?? lines[5]).toUpperCase();
      out.push({ t: "lines", axis: col ? "col" : "row", sheet: unquote(lines[1]), a, b, ref: `${a}:${b}`, s, e: i });
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    // Digits followed by a letter are not a number.
    if (num && !/^[A-Za-z]/.test(src.slice(i + num[0].length))) {
      i += num[0].length;
      out.push({ t: "num", v: Number(num[0]), s, e: i });
      continue;
    }
    const ref = REF_RE.exec(src.slice(i));
    if (ref) {
      i += ref[0].length;
      out.push({ t: "ref", sheet: unquote(ref[1]), ref: ref[2].toUpperCase(), s, e: i });
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      // Newer functions carry a prefix inside Excel's own files.
      const up = id[0].toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, "");
      if (up === "TRUE" || up === "FALSE") out.push({ t: "bool", v: up === "TRUE", s, e: i });
      else out.push({ t: "ident", v: up, s, e: i });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") { i += 2; out.push({ t: "op", v: two, s, e: i }); continue; }
    if ("+-*/^&=<>%".includes(ch)) { i++; out.push({ t: "op", v: ch, s, e: i }); continue; }
    if (ch === "(" || ch === ")" || ch === ":") { i++; out.push({ t: ch, s, e: i }); continue; }
    if (ch === "," || ch === ";") { i++; out.push({ t: ",", s, e: i }); continue; }
    throw new SyntaxError(`Unexpected "${ch}" at ${i + 1}.`);
  }
  return out;
}

/* ── syntax tree ─────────────────────────────────────────────────────────── */

export type Node =
  | { k: "num"; v: number }
  /** `omitted` marks an argument left out, as in XLOOKUP(a,b,c,,-1). */
  | { k: "str"; v: string; omitted?: true }
  | { k: "bool"; v: boolean }
  | { k: "err"; v: ErrCode }
  | { k: "ref"; sheet?: string; c: number; r: number }
  /** An end of Infinity is a whole column or row. */
  | { k: "range"; sheet?: string; c1: number; r1: number; c2: number; r2: number }
  | { k: "un"; op: string; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "pct"; a: Node }
  | { k: "call"; name: string; args: Node[] };

const BIN: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };

export function parseFormula(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];

  function expr(minPrec: number): Node {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== "op" || !(t.v in BIN)) break;
      const prec = BIN[t.v];
      if (prec < minPrec) break;
      next();
      // Every operator is left-associative, ^ included: spreadsheets give
      // 2^3^2 = 64, not the 512 of written maths, and people check against them.
      const right = expr(prec + 1);
      left = { k: "bin", op: t.v, a: left, b: right };
    }
    return left;
  }

  function unary(): Node {
    const t = peek();
    if (t && t.t === "op" && (t.v === "-" || t.v === "+")) {
      next();
      const a = unary();
      return t.v === "-" ? { k: "un", op: "-", a } : a;
    }
    // Unary minus binds tighter than ^ here (=-2^2 is 4), as in Excel and LibreOffice.
    let n = primary();
    while (peek()?.t === "op" && (peek() as { v: string }).v === "%") { next(); n = { k: "pct", a: n }; }
    return n;
  }

  function primary(): Node {
    const t = next();
    if (!t) throw new SyntaxError("The formula ends too early.");
    switch (t.t) {
      case "num": return { k: "num", v: t.v };
      case "str": return { k: "str", v: t.v };
      case "bool":
        // LibreOffice and Excel write the constant as a call: TRUE().
        if (peek()?.t === "(") { next(); if (next()?.t !== ")") throw new SyntaxError("TRUE and FALSE take no arguments."); }
        return { k: "bool", v: t.v };
      case "err": return { k: "err", v: t.v };
      case "(": {
        const e = expr(1);
        if (next()?.t !== ")") throw new SyntaxError("Missing a closing bracket.");
        return e;
      }
      case "ref": {
        const a = parseAddr(t.ref)!;
        if (peek()?.t === ":") {
          next();
          const u = next();
          if (!u || u.t !== "ref") throw new SyntaxError("A range needs a cell after the colon.");
          const b = parseAddr(u.ref)!;
          return { k: "range", sheet: t.sheet, c1: Math.min(a.c, b.c), r1: Math.min(a.r, b.r), c2: Math.max(a.c, b.c), r2: Math.max(a.r, b.r) };
        }
        return { k: "ref", sheet: t.sheet, c: a.c, r: a.r };
      }
      case "lines": {
        const at = (x: string) => { const v = x.replace("$", ""); return t.axis === "col" ? colToIndex(v) : Number(v) - 1; };
        const lo = Math.min(at(t.a), at(t.b)), hi = Math.max(at(t.a), at(t.b));
        return t.axis === "col" ? { k: "range", sheet: t.sheet, c1: lo, r1: 0, c2: hi, r2: Infinity } : { k: "range", sheet: t.sheet, c1: 0, r1: lo, c2: Infinity, r2: hi };
      }
      case "ident": {
        if (peek()?.t !== "(") throw new SyntaxError(`"${t.v}" is not a function call or a cell.`);
        next();
        const args: Node[] = [];
        if (peek()?.t === ")") { next(); return { k: "call", name: t.v, args }; }
        for (;;) {
          // An empty argument (e.g. IF(A1,,2)) is a blank.
          if (peek()?.t === "," || peek()?.t === ")") args.push({ k: "str", v: "", omitted: true });
          else args.push(expr(1));
          const sep = next();
          if (!sep) throw new SyntaxError(`Missing a closing bracket for ${t.v}.`);
          if (sep.t === ")") break;
          if (sep.t !== ",") throw new SyntaxError(`Expected , or ) in ${t.v}.`);
        }
        return { k: "call", name: t.v, args };
      }
      default:
        throw new SyntaxError("Unexpected symbol in the formula.");
    }
  }

  const tree = expr(1);
  if (p < toks.length) throw new SyntaxError("Unexpected text after the end of the formula.");
  return tree;
}

/* ── fill / copy ─────────────────────────────────────────────────────────── */

/** Rewrite a formula token by token: `f` gives the new text for a token, or null to leave it.
 *  Text in quotes is never touched. A formula that cannot be read comes back as it was. */
export function rewriteTokens(src: string, f: (t: Tok, all: Tok[], i: number, body: string) => string | null): string {
  if (!src.startsWith("=")) return src;
  const body = src.slice(1);
  let toks: Tok[];
  try { toks = tokenize(body); } catch { return src; }
  let out = "", last = 0;
  toks.forEach((t, i) => {
    const text = f(t, toks, i, body);
    if (text === null) return;
    out += body.slice(last, t.s) + text;
    last = t.e;
  });
  return `=${out}${body.slice(last)}`;
}

/** Move one end of a whole-column or whole-row reference ("$C", "7"); null when it leaves the sheet. */
export function moveLine(x: string, axis: "col" | "row", to: (i: number) => number): string | null {
  const v = x.replace("$", "");
  const i = to(axis === "col" ? colToIndex(v) : Number(v) - 1);
  return i < 0 ? null : `${x.startsWith("$") ? "$" : ""}${axis === "col" ? indexToCol(i) : i + 1}`;
}

/** Shift the relative references in a formula by (dr, dc), as fill and paste
 *  do. `$` parts stay put; a reference pushed off the sheet becomes #REF!. */
export function shiftFormula(src: string, dr: number, dc: number): string {
  return rewriteTokens(src, (t, _all, _i, body) => {
    if (t.t !== "ref" && t.t !== "lines") return null;
    const sheetPart = body.slice(t.s, t.e - t.ref.length);
    if (t.t === "lines") {
      const by = t.axis === "col" ? dc : dr;
      const [a, b] = [t.a, t.b].map((x) => moveLine(x, t.axis, (i) => (x.startsWith("$") ? i : i + by)));
      return a === null || b === null ? "#REF!" : `${sheetPart}${a}:${b}`;
    }
    const a = parseAddr(t.ref)!;
    const c = a.absC ? a.c : a.c + dc;
    const r = a.absR ? a.r : a.r + dr;
    return c < 0 || r < 0 ? "#REF!" : `${sheetPart}${a.absC ? "$" : ""}${indexToCol(c)}${a.absR ? "$" : ""}${r + 1}`;
  });
}

/* ── values ──────────────────────────────────────────────────────────────── */

/** Stands in the place of a formula's value until it is worked out; never handed to a formula. */
const PENDING: FErr = { error: "#CYCLE!" };

/** A view on a block of cells: nothing is copied. `h` and `w` stop at the last used cell, so a
 *  whole column costs what is in it; `H` and `W` are the size as written, blanks included. */
interface Range { range: true; h: number; w: number; H: number; W: number; key: string; at(i: number, j: number): Scalar; /** The first column's values and where the range starts in it. */ col: Scalar[]; top: number }
type Val = Scalar | Range;
const isRange = (v: Val): v is Range => typeof v === "object" && v !== null && "range" in v;

export function literal(raw: string): Scalar {
  // A leading apostrophe marks text, as in every spreadsheet: '007 is the text 007.
  if (raw.startsWith("'")) return raw.slice(1);
  const s = raw.trim();
  if (s === "") return null;
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) { const n = Number(s); return Number.isFinite(n) ? n : raw; }
  if (/^[+-]?(\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  if (/^\d{1,4}[-:]\d/.test(s)) return parseIsoDate(s) ?? raw;
  const up = s.toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  return raw;
}

const isDateText = (s: string) => parseIsoDate(s.trim()) !== null;

/** What to keep in a cell so that it holds exactly this text, never a number, date or formula. */
export function textRaw(text: string): string {
  return text === "" ? "" : text.startsWith("=") || literal(text) !== text ? `'${text}` : text;
}

/** The pattern a typed value brings with it, for a cell nobody has formatted. */
export function literalPattern(raw: string): string | undefined {
  if (raw.startsWith("'") || raw.startsWith("=")) return undefined;
  const s = raw.trim();
  const pct = /^[+-]?\d*\.?(\d*)%$/.exec(s);
  if (pct && typeof literal(raw) === "number") { const d = s.includes(".") ? Math.min(pct[1].length, 10) : 0; return d ? `0.${"0".repeat(d)}%` : "0%"; }
  if (!/^\d{1,4}[-:]\d/.test(s) || parseIsoDate(s) === null) return undefined;
  const m = /^(\d{4}-\d\d-\d\d)?[T ]?(\d{1,2}):?(?:\d\d)?(:\d\d)?$/.exec(s);
  if (/^\d{4}-\d\d-\d\d$/.test(s)) return "yyyy-mm-dd";
  const time = `${m?.[1] || m?.[2]?.startsWith("0") ? "hh" : "h"}:mm${m?.[3] ? ":ss" : ""}`;
  return m?.[1] ? `yyyy-mm-dd ${time}` : time;
}

function toNum(v: Scalar): number | FErr {
  if (isErr(v)) return v;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === null || v === "") return 0;
  const l = literal(v);
  return typeof l === "number" ? l : err("#VALUE!", `"${v}" is not a number`);
}

function toStr(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatNumber(v);
  if (isErr(v)) return v.error;
  return v;
}

function toBool(v: Scalar): boolean | FErr {
  if (isErr(v)) return v;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === null || v === "") return false;
  const u = v.toUpperCase();
  if (u === "TRUE") return true;
  if (u === "FALSE") return false;
  return err("#VALUE!");
}

export function displayValue(v: Scalar): string {
  return isErr(v) ? v.error : toStr(v);
}

/** Text as lookups and = compare it: case does not count, nor how an accent is encoded. */
function fold(s: string): string {
  const l = s.toLowerCase();
  return /[^\0-\x7f]/.test(l) ? l.normalize("NFC") : l;
}

function compare(a: Scalar, b: Scalar): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  // Blank compares as 0 against numbers and "" against text.
  const rank = (x: Scalar) => (typeof x === "number" || x === null ? 0 : typeof x === "string" ? 1 : 2);
  const an = a === null && typeof b === "string" ? "" : a;
  const bn = b === null && typeof a === "string" ? "" : b;
  const ra = rank(an), rb = rank(bn);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return (Number(an ?? 0)) - (Number(bn ?? 0));
  if (ra === 1) return String(an).toLowerCase().localeCompare(String(bn).toLowerCase());
  return Number(an) - Number(bn);
}

/** Visit every value of the arguments; `f` returns true to stop. Blanks past the used area are not visited. */
function each(vals: Val[], f: (v: Scalar, fromRange: boolean) => boolean | void): void {
  for (const v of vals) {
    if (!isRange(v)) { if (f(v, false)) return; continue; }
    if (v.w === 1) { // the common case, read straight from the column
      for (let i = 0; i < v.h; i++) { const x = v.col[v.top + i]; if (f(x === PENDING ? v.at(i, 0) : x ?? null, true)) return; }
      continue;
    }
    for (let i = 0; i < v.h; i++) for (let j = 0; j < v.w; j++) if (f(v.at(i, j), true)) return;
  }
}

/** Numbers for an aggregate: from ranges, only real numbers; direct arguments are coerced. */
function numbers(vals: Val[], f: (n: number) => void): void {
  each(vals, (v, fromRange) => {
    if (typeof v === "number") { f(v); return; }
    if (isErr(v)) throw v;
    if (!fromRange) f(need(toNum(v)));
  });
}

function numberList(vals: Val[]): number[] {
  const out: number[] = [];
  numbers(vals, (n) => { out.push(n); });
  return out;
}

/* ── criteria (SUMIF, COUNTIF, AVERAGEIF) ────────────────────────────────── */

interface Criterion {
  test(v: Scalar): boolean;
  /** For "equal to this": the values that match, so an index can answer. */
  equals?: Scalar[];
}

const wildcard = (s: string) => {
  let re = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    // ~* and ~? are the characters themselves.
    if (c === "~" && /[*?~]/.test(s[i + 1] ?? "")) re += `\\${s[++i]}`;
    else re += c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "isu");
};

function readCriterion(crit: Scalar): Criterion {
  if (typeof crit === "number" || typeof crit === "boolean") return { test: (v) => v === crit, equals: [crit] };
  const c = crit === null ? "" : isErr(crit) ? crit.error : crit;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c)!;
  const op = m[1] ?? "=";
  const rhsRaw = m[2];
  const rhs = literal(rhsRaw);
  const key = fold(rhsRaw);
  if (typeof rhs === "number") {
    // "007" also finds the text 007, or a column of codes could never be counted.
    const same = (v: Scalar) => v === rhs || (typeof v === "string" && fold(v) === key);
    if (op === "=") return { test: same, equals: [rhs, rhsRaw] };
    if (op === "<>") return { test: (v) => !same(v) };
    // A date kept as text is compared with a date, as it was when every typed date was text.
    const date = isDateText(rhsRaw);
    return { test: (x) => { const v = date && typeof x === "string" && isDateText(x) ? literal(x) : x; return typeof v === "number" && (op === "<" ? v < rhs : op === ">" ? v > rhs : op === "<=" ? v <= rhs : v >= rhs); } };
  }
  if (op === "=" || op === "<>") {
    const re = /[*?~]/.test(rhsRaw) ? wildcard(rhsRaw) : null;
    const hit = rhsRaw === "" ? (v: Scalar) => v === null || v === ""
      : re ? (v: Scalar) => re.test(toStr(v))
      : typeof rhs === "boolean" ? (v: Scalar) => v === rhs || (typeof v === "string" && fold(v) === key)
      : (v: Scalar) => v !== null && fold(toStr(v)) === key;
    if (op === "<>") return { test: (v) => !hit(v) };
    return rhsRaw === "" || re || typeof rhs !== "string" ? { test: hit } : { test: hit, equals: [rhsRaw] };
  }
  const low = rhsRaw.toLowerCase();
  return { test: (v) => { const d = toStr(v).toLowerCase().localeCompare(low); return op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0; } };
}

export const matchesCriterion = (value: Scalar, crit: Scalar): boolean => readCriterion(crit).test(value);

/* ── evaluation ──────────────────────────────────────────────────────────── */

export interface EvalOptions {
  /** ms since the epoch, for TODAY() and NOW(). */
  now?: number;
  /** Date.getTimezoneOffset() convention, for TODAY(). */
  tzOffsetMin?: number;
  /** The formats people chose, so a formula on a date cell shows as its date does. */
  formats?: Record<string, Record<string, { nf?: string }>>;
}

type Fn = (args: Node[], ev: (n: Node | undefined) => Val, ctx: Ctx) => Val;
interface Ctx { now: number; tz: number; lines: Map<string, LineIndex | null> }

/** A value, or the error it holds thrown to the function call around it. */
function need<T>(v: T | FErr): T {
  if (isErr(v)) throw v;
  return v as T;
}

const scal = (v: Val): Scalar => (isRange(v) ? v.at(0, 0) : v);
type Ev = (n: Node | undefined) => Val;
const N = (ev: Ev, n: Node | undefined, missing?: number): number => (n === undefined && missing !== undefined ? missing : need(toNum(scal(ev(n)))));
const S = (ev: Ev, n: Node | undefined): string => toStr(need(scal(ev(n))));
const B = (ev: Ev, n: Node | undefined, missing?: boolean): boolean => (n === undefined && missing !== undefined ? missing : need(toBool(scal(ev(n)))));
/** A range argument; one cell on its own is a range of one. */
const R = (ev: Ev, n: Node | undefined): Range => {
  const v = ev(n?.k === "ref" ? { k: "range", sheet: n.sheet, c1: n.c, r1: n.r, c2: n.c, r2: n.r } : n);
  need(v as Scalar);
  if (!isRange(v)) throw err("#VALUE!", "a range was expected");
  return v;
};

const num1 = (f: (x: number) => number): Fn => (args, ev) => {
  if (args.length !== 1) return err("#VALUE!", "needs 1 argument");
  const v = ev(args[0]);
  if (isRange(v)) return err("#VALUE!");
  return f(need(toNum(v)));
};

function variance(vals: Val[]): number {
  const n = numberList(vals);
  if (n.length < 2) throw err("#DIV/0!");
  const mu = n.reduce((x, y) => x + y, 0) / n.length;
  return n.reduce((s, x) => s + (x - mu) ** 2, 0) / (n.length - 1);
}

function nth(a: Node[], ev: Ev, order: (x: number, y: number) => number): Scalar {
  const s = numberList([ev(a[0])]).sort(order), k = N(ev, a[1]);
  return k >= 1 && k <= s.length ? s[Math.floor(k) - 1] : err("#NUM!");
}

const FUNCS: Record<string, Fn> = {
  SUM: (a, ev) => { let s = 0; numbers(a.map(ev), (n) => { s += n; }); return s; },
  PRODUCT: (a, ev) => { let s = 1; numbers(a.map(ev), (n) => { s *= n; }); return s; },
  AVERAGE: (a, ev) => { let s = 0, k = 0; numbers(a.map(ev), (n) => { s += n; k++; }); return k ? s / k : err("#DIV/0!"); },
  MIN: (a, ev) => { let m = Infinity; numbers(a.map(ev), (n) => { if (n < m) m = n; }); return m === Infinity ? 0 : m; },
  MAX: (a, ev) => { let m = -Infinity; numbers(a.map(ev), (n) => { if (n > m) m = n; }); return m === -Infinity ? 0 : m; },
  MEDIAN: (a, ev) => {
    const s = numberList(a.map(ev)).sort((x, y) => x - y), m = s.length >> 1;
    if (!s.length) return err("#NUM!");
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  },
  STDEV: (a, ev) => Math.sqrt(variance(a.map(ev))),
  VAR: (a, ev) => variance(a.map(ev)),
  COUNT: (a, ev) => { let k = 0; each(a.map(ev), (v, fromRange) => { if (typeof v === "number" || (!fromRange && typeof toNum(v) === "number" && v !== null && v !== "" && !(typeof v === "string" && isDateText(v)))) k++; }); return k; },
  COUNTA: (a, ev) => { let k = 0; each(a.map(ev), (v) => { if (v !== null && v !== "") k++; }); return k; },
  COUNTBLANK: (a, ev) => { let k = 0; const vs = a.map(ev); each(vs, (v) => { if (v === null || v === "") k++; }); for (const v of vs) if (isRange(v)) k += v.H * v.W - v.h * v.w; return k; },
  LARGE: (a, ev) => nth(a, ev, (x, y) => y - x),
  SMALL: (a, ev) => nth(a, ev, (x, y) => x - y),
  SUMPRODUCT: (a, ev) => {
    const rs = a.map((x) => R(ev, x));
    if (!rs.length) return err("#VALUE!");
    if (rs.some((r) => r.H !== rs[0].H || r.W !== rs[0].W)) return err("#VALUE!", "ranges must be the same size");
    // A blank anywhere makes the product 0, so the shortest used area is enough.
    const h = Math.min(...rs.map((r) => r.h)), w = Math.min(...rs.map((r) => r.w));
    let s = 0;
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) { let p = 1; for (const r of rs) { const v = need(r.at(i, j)); p *= typeof v === "number" ? v : 0; } s += p; }
    return s;
  },

  ABS: num1(Math.abs),
  SQRT: num1((x) => (x < 0 ? NaN : Math.sqrt(x))),
  INT: num1(Math.floor),
  EXP: num1(Math.exp),
  LN: num1((x) => (x <= 0 ? NaN : Math.log(x))),
  LOG10: num1((x) => (x <= 0 ? NaN : Math.log10(x))),
  SIGN: num1(Math.sign),
  PI: () => Math.PI,
  POWER: (a, ev) => N(ev, a[0]) ** N(ev, a[1]),
  MOD: (a, ev) => { const x = N(ev, a[0]), y = N(ev, a[1]); return y === 0 ? err("#DIV/0!") : x - y * Math.floor(x / y); },
  ROUND: (a, ev) => roundAt(N(ev, a[0]), N(ev, a[1], 0), Math.round),
  ROUNDUP: (a, ev) => roundAt(N(ev, a[0]), N(ev, a[1], 0), Math.ceil),
  ROUNDDOWN: (a, ev) => roundAt(N(ev, a[0]), N(ev, a[1], 0), Math.floor),

  IF: (a, ev) => (B(ev, a[0]) ? (a[1] ? ev(a[1]) : true) : a[2] ? ev(a[2]) : false),
  IFS: (a, ev) => {
    for (let i = 0; i + 1 < a.length; i += 2) if (B(ev, a[i])) return ev(a[i + 1]);
    return err("#N/A", "no condition was true");
  },
  IFERROR: (a, ev) => { const v = ev(a[0]); return isErr(scal(v)) ? ev(a[1]) : v; },
  IFNA: (a, ev) => { const v = ev(a[0]); const s = scal(v); return isErr(s) && s.error === "#N/A" ? ev(a[1]) : v; },
  AND: (a, ev) => { let all = true; for (const x of a) { each([ev(x)], (v, fromRange) => { if (v !== null && !(fromRange && typeof v === "string") && !need(toBool(v))) all = false; return !all; }); if (!all) break; } return all; },
  OR: (a, ev) => { let any = false; for (const x of a) { each([ev(x)], (v, fromRange) => { if (v !== null && !(fromRange && typeof v === "string") && need(toBool(v))) any = true; return any; }); if (any) break; } return any; },
  NOT: (a, ev) => !B(ev, a[0]),
  CHOOSE: (a, ev) => { const k = Math.floor(N(ev, a[0])); return k >= 1 && k < a.length ? ev(a[k]) : err("#VALUE!"); },
  ISBLANK: (a, ev) => { const v = scal(ev(a[0])); return v === null; },
  ISNUMBER: (a, ev) => typeof scal(ev(a[0])) === "number",
  ISTEXT: (a, ev) => typeof scal(ev(a[0])) === "string",
  ISERROR: (a, ev) => isErr(scal(ev(a[0]))),

  CONCAT: (a, ev) => { let s = ""; each(a.map(ev), (v) => { s += toStr(need(v)); }); return s; },
  CONCATENATE: (a, ev, ctx) => FUNCS.CONCAT(a, ev, ctx),
  TEXTJOIN: (a, ev) => {
    const sep = S(ev, a[0]), skip = B(ev, a[1]);
    const parts: string[] = [];
    each(a.slice(2).map(ev), (v) => { need(v); if (!(skip && (v === null || v === ""))) parts.push(toStr(v)); });
    return parts.join(sep);
  },
  LEN: (a, ev) => S(ev, a[0]).length,
  UPPER: (a, ev) => S(ev, a[0]).toUpperCase(),
  LOWER: (a, ev) => S(ev, a[0]).toLowerCase(),
  PROPER: (a, ev) => S(ev, a[0]).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase()),
  TRIM: (a, ev) => S(ev, a[0]).trim().replace(/ {2,}/g, " "),
  LEFT: (a, ev) => S(ev, a[0]).slice(0, Math.max(0, N(ev, a[1], 1))),
  RIGHT: (a, ev) => { const s = S(ev, a[0]), n = Math.floor(N(ev, a[1], 1)); return n <= 0 ? "" : s.slice(-n); },
  MID: (a, ev) => { const s = S(ev, a[0]), st = Math.floor(N(ev, a[1])), n = N(ev, a[2]); return st < 1 || n < 0 ? err("#VALUE!") : s.slice(st - 1, st - 1 + Math.floor(n)); },
  FIND: (a, ev) => { const needle = S(ev, a[0]), hay = S(ev, a[1]), st = N(ev, a[2], 1); const i = st < 1 ? -1 : hay.indexOf(needle, st - 1); return i < 0 ? err("#VALUE!", "not found") : i + 1; },
  SEARCH: (a, ev) => { const needle = S(ev, a[0]).toLowerCase(), hay = S(ev, a[1]).toLowerCase(), st = N(ev, a[2], 1); const i = st < 1 ? -1 : hay.indexOf(needle, st - 1); return i < 0 ? err("#VALUE!", "not found") : i + 1; },
  SUBSTITUTE: (a, ev) => {
    const s = S(ev, a[0]), from = S(ev, a[1]), to = S(ev, a[2]);
    if (!from) return s;
    const parts = s.split(from);
    if (!a[3]) return parts.join(to);
    const k = Math.floor(N(ev, a[3]));
    if (k < 1) return err("#VALUE!");
    return k < parts.length ? `${parts.slice(0, k).join(from)}${to}${parts.slice(k).join(from)}` : s;
  },
  REPT: (a, ev) => { const s = S(ev, a[0]), n = N(ev, a[1]); return n < 0 || n * s.length > 32767 ? err("#VALUE!") : s.repeat(Math.floor(n)); },
  VALUE: (a, ev) => N(ev, a[0]),
  TEXT: (a, ev) => { const v = need(scal(ev(a[0]))), pat = S(ev, a[1]), n = toNum(v); return isErr(n) ? toStr(v) : formatWithPattern(n, pat); },

  SUMIF: (a, ev, ctx) => { const by = R(ev, a[0]); return condAgg("sum", a[2] ? R(ev, a[2]) : by, [[by, need(scal(ev(a[1])))]], ctx, true); },
  COUNTIF: (a, ev, ctx) => condAgg("count", null, [[R(ev, a[0]), need(scal(ev(a[1])))]], ctx),
  AVERAGEIF: (a, ev, ctx) => { const by = R(ev, a[0]); return condAgg("avg", a[2] ? R(ev, a[2]) : by, [[by, need(scal(ev(a[1])))]], ctx, true); },
  SUMIFS: (a, ev, ctx) => condAgg("sum", R(ev, a[0]), pairs(a.slice(1), ev), ctx),
  COUNTIFS: (a, ev, ctx) => condAgg("count", null, pairs(a, ev), ctx),
  AVERAGEIFS: (a, ev, ctx) => condAgg("avg", R(ev, a[0]), pairs(a.slice(1), ev), ctx),
  MAXIFS: (a, ev, ctx) => condAgg("max", R(ev, a[0]), pairs(a.slice(1), ev), ctx),
  MINIFS: (a, ev, ctx) => condAgg("min", R(ev, a[0]), pairs(a.slice(1), ev), ctx),

  VLOOKUP: (a, ev, ctx) => {
    const key = need(scal(ev(a[0]))), tbl = R(ev, a[1]), col = Math.floor(N(ev, a[2])), approx = B(ev, a[3], true);
    if (col < 1 || col > tbl.W) return err("#REF!");
    const i = lookupIndex(tbl, true, key, approx ? 1 : 0, ctx);
    return i < 0 ? err("#N/A") : tbl.at(i, col - 1);
  },
  HLOOKUP: (a, ev, ctx) => {
    const key = need(scal(ev(a[0]))), tbl = R(ev, a[1]), row = Math.floor(N(ev, a[2])), approx = B(ev, a[3], true);
    if (row < 1 || row > tbl.H) return err("#REF!");
    const i = lookupIndex(tbl, false, key, approx ? 1 : 0, ctx);
    return i < 0 ? err("#N/A") : tbl.at(row - 1, i);
  },
  MATCH: (a, ev, ctx) => {
    const key = need(scal(ev(a[0]))), rng = R(ev, a[1]), type = N(ev, a[2], 1);
    const i = lookupIndex(rng, rng.H > 1, key, type, ctx);
    return i < 0 ? err("#N/A") : i + 1;
  },
  INDEX: (a, ev) => {
    const rng = R(ev, a[0]);
    const first = Math.floor(N(ev, a[1]));
    // A single row given one index means a column index.
    const [r, c] = rng.H === 1 && !a[2] ? [1, first] : [first, Math.floor(N(ev, a[2], 1))];
    return r >= 1 && r <= rng.H && c >= 1 && c <= rng.W ? rng.at(r - 1, c - 1) : err("#REF!");
  },
  XLOOKUP: (a, ev, ctx) => {
    const key = need(scal(ev(a[0]))), look = R(ev, a[1]), ret = R(ev, a[2]);
    const mode = N(ev, a[4], 0), vertical = look.H > 1;
    const i = mode === 0 && N(ev, a[5], 1) >= 0 ? exactIndex(look, vertical, key, ctx) : scanLine(look, vertical, key, mode, N(ev, a[5], 1) < 0);
    if (i < 0) return a[3] && !(a[3].k === "str" && a[3].omitted) ? ev(a[3]) : err("#N/A");
    if (i >= (vertical ? ret.H : ret.W)) return err("#REF!");
    return vertical ? ret.at(i, 0) : ret.at(0, i);
  },

  TODAY: (_a, _ev, ctx) => Math.floor(msToSerial(ctx.now - ctx.tz * 60_000)),
  NOW: (_a, _ev, ctx) => msToSerial(ctx.now - ctx.tz * 60_000),
  DATE: (a, ev) => dateToSerial(Math.floor(N(ev, a[0])), Math.floor(N(ev, a[1])), Math.floor(N(ev, a[2]))),
  EDATE: (a, ev) => {
    const d = serialToDate(Math.floor(N(ev, a[0]))), m = d.getUTCMonth() + 1 + Math.trunc(N(ev, a[1])), y = d.getUTCFullYear();
    // The 31st moved to a shorter month is that month's last day.
    return Math.min(dateToSerial(y, m, d.getUTCDate()), dateToSerial(y, m + 1, 0));
  },
  YEAR: (a, ev) => serialToDate(N(ev, a[0])).getUTCFullYear(),
  MONTH: (a, ev) => serialToDate(N(ev, a[0])).getUTCMonth() + 1,
  DAY: (a, ev) => serialToDate(N(ev, a[0])).getUTCDate(),
  WEEKDAY: (a, ev) => {
    const d = serialToDate(N(ev, a[0])).getUTCDay(), type = Math.floor(N(ev, a[1], 1));
    if (type === 1) return d + 1;
    if (type === 3) return (d + 6) % 7;
    // 2 and 11 to 17 name the day that counts as 1.
    const first = type === 2 ? 1 : type >= 11 && type <= 17 ? (type - 10) % 7 : -1;
    return first < 0 ? err("#NUM!") : ((d - first + 7) % 7) + 1;
  },
};

export const FUNCTION_NAMES = Object.keys(FUNCS).sort();

function pairs(a: Node[], ev: Ev): Array<[Range, Scalar]> {
  if (!a.length || a.length % 2) throw err("#VALUE!", "each range needs a condition");
  const out: Array<[Range, Scalar]> = [];
  for (let i = 0; i < a.length; i += 2) out.push([R(ev, a[i]), need(scal(ev(a[i + 1])))]);
  return out;
}

function condAgg(mode: "sum" | "count" | "avg" | "max" | "min", of: Range | null, conds: Array<[Range, Scalar]>, ctx: Ctx, stretch = false): Scalar {
  const { H, W } = conds[0][0];
  // SUMIF and AVERAGEIF take only the corner of their third argument; the *IFS functions insist.
  if (conds.some(([r]) => r.H !== H || r.W !== W) || (of && !stretch && (of.H !== H || of.W !== W))) return err("#VALUE!", "ranges must be the same size");
  let tests = conds.map(([r, c]) => ({ r, c: readCriterion(c) }));
  let sum = 0, n = 0, hits = 0, best = mode === "max" ? -Infinity : Infinity;
  const take = (i: number, j: number) => {
    for (const t of tests) if (!t.c.test(t.r.at(i, j))) return;
    hits++;
    if (!of) return;
    const v = need(of.at(i, j));
    if (typeof v !== "number") return;
    n++;
    sum += v;
    if (mode === "max" ? v > best : v < best) best = v;
  };
  // "Equal to" on one column: ask its index, then test only those rows.
  let rows: number[] | null = null;
  if (W === 1) for (const t of tests) {
    const found = t.c.equals && lineIndex(t.r, true, ctx);
    if (!found) continue;
    rows = t.c.equals!.flatMap((k) => found.get(keyOf(k)) ?? []);
    if (t.c.equals!.length > 1) rows.sort((x, y) => x - y);
    tests = tests.filter((x) => x !== t);
    break;
  }
  if (rows) for (const i of rows) take(i, 0);
  else {
    const all = of ? [of, ...conds.map(([r]) => r)] : conds.map(([r]) => r);
    const h = Math.min(H, Math.max(...all.map((r) => r.h))), w = Math.min(W, Math.max(...all.map((r) => r.w)));
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) take(i, j);
    // Beyond the used area everything is blank, which "" and <>x still match.
    if (tests.every((t) => t.c.test(null))) hits += H * W - h * w;
  }
  if (mode === "count") return hits;
  if (mode === "sum") return sum;
  if (mode === "avg") return n ? sum / n : err("#DIV/0!");
  return n ? best : 0;
}

/* ── lookups ─────────────────────────────────────────────────────────────── */

/** Where each value sits in the first column (or row) of a range. */
type LineIndex = Map<Scalar, number[]>;
const keyOf = (v: Scalar): Scalar => (typeof v === "string" ? fold(v) : v);

/** The index of a line, from the second time it is asked for: most ranges in a sheet are read
 *  once (a running COUNTIF has a new one on every row), and for those a scan is cheaper. */
function lineIndex(rng: Range, vertical: boolean, ctx: Ctx): LineIndex | null {
  const id = `${vertical ? "v" : "h"}${rng.key}`;
  const hit = ctx.lines.get(id);
  if (hit) return hit;
  if (hit === undefined) { ctx.lines.set(id, null); return null; }
  const index: LineIndex = new Map();
  const n = vertical ? rng.h : rng.w;
  for (let i = 0; i < n; i++) {
    const v = vertical ? rng.at(i, 0) : rng.at(0, i);
    if (v === null || isErr(v)) continue;
    const k = keyOf(v), at = index.get(k);
    if (at) at.push(i); else index.set(k, [i]);
  }
  ctx.lines.set(id, index);
  return index;
}

function exactIndex(rng: Range, vertical: boolean, key: Scalar, ctx: Ctx): number {
  const want = key === null ? 0 : keyOf(key);
  const index = lineIndex(rng, vertical, ctx);
  if (index) return index.get(want)?.[0] ?? -1;
  const n = vertical ? rng.h : rng.w;
  if (typeof want !== "string") { for (let i = 0; i < n; i++) if ((vertical ? rng.at(i, 0) : rng.at(0, i)) === want) return i; return -1; }
  for (let i = 0; i < n; i++) { const v = vertical ? rng.at(i, 0) : rng.at(0, i); if (typeof v === "string" && fold(v) === want) return i; }
  return -1;
}

/** 0 = exact (wildcards allowed for text), 1 = largest <= key (sorted ascending), -1 = smallest >= key (sorted descending). */
function lookupIndex(rng: Range, vertical: boolean, key: Scalar, type: number, ctx: Ctx): number {
  const n = vertical ? rng.h : rng.w;
  const at = (i: number) => (vertical ? rng.at(i, 0) : rng.at(0, i));
  if (type === 0) {
    if (typeof key !== "string" || !/[*?~]/.test(key)) return exactIndex(rng, vertical, key, ctx);
    const re = wildcard(key);
    for (let i = 0; i < n; i++) { const v = at(i); if (typeof v === "string" && re.test(v)) return i; }
    return -1;
  }
  const want = key === null ? 0 : key;
  const kind = typeof want;
  // Halve the range, stepping over blanks and other kinds of value (a header above numbers).
  const wanted = (i: number) => typeof at(i) === kind;
  let lo = 0, hi = n - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    let m = mid;
    while (m <= hi && !wanted(m)) m++;
    if (m > hi) { hi = mid - 1; continue; }
    const d = compare(at(m), want);
    if (type > 0 ? d <= 0 : d >= 0) { best = m; lo = m + 1; } else hi = mid - 1;
  }
  return best;
}

/** XLOOKUP's other modes: -1 and 1 take the nearest below or above when nothing is equal, 2 reads wildcards. */
function scanLine(rng: Range, vertical: boolean, key: Scalar, mode: number, fromEnd: boolean): number {
  const n = vertical ? rng.h : rng.w, want = key === null ? 0 : key;
  const re = mode === 2 && typeof want === "string" ? wildcard(want) : null;
  let near = -1, nearV: Scalar = null;
  for (let k = 0; k < n; k++) {
    const i = fromEnd ? n - 1 - k : k, v = vertical ? rng.at(i, 0) : rng.at(0, i);
    if (typeof v !== typeof want) continue;
    if (re) { if (re.test(v as string)) return i; continue; }
    const d = compare(v, want);
    if (d === 0) return i;
    if ((mode === -1 && d < 0 && (near < 0 || compare(v, nearV) > 0)) || (mode === 1 && d > 0 && (near < 0 || compare(v, nearV) < 0))) { near = i; nearV = v; }
  }
  return near;
}

/* ── the engine ──────────────────────────────────────────────────────────── */

export interface Evaluated {
  /** Sheet name -> address -> value, for every non-empty cell. */
  values: Record<string, Record<string, Scalar>>;
  /** Sheet name -> address -> the pattern a value brings with it: typed dates and percentages,
   *  TODAY(), and sums on dates. A format the person chose comes before it. */
  patterns: Record<string, Record<string, string>>;
}

interface Tab {
  id: number;
  sheet: Sheet;
  /** Values by column, then row. A formula not worked out yet holds PENDING. */
  cols: Scalar[][];
  /** The rows of each column that hold formulas, ascending. */
  formulas: number[][];
  h: number;
  w: number;
  used: Array<{ a: string; c: number; r: number }>;
  patterns: Record<string, string>;
}
interface Spot { t: Tab; c: number; r: number }

/** Thrown when a value is needed that has not been worked out. Not an Error: a stack trace would cost more than the cell. */
class Need { constructor(readonly at: Spot) {} }

const TOO_LONG = "This formula is too long to work out.";
const MAX_H = 1_048_576, MAX_W = 18_278;

function engine(wb: Workbook, opts: EvalOptions) {
  const ctx: Ctx = { now: opts.now ?? 0, tz: opts.tzOffsetMin ?? 0, lines: new Map() };
  const tabs: Tab[] = wb.sheets.map((sheet, id) => {
    const t: Tab = { id, sheet, cols: [], formulas: [], h: 0, w: 0, used: [], patterns: {} };
    for (const a of Object.keys(sheet.cells)) {
      const p = parseAddr(a);
      if (!p || sheet.cells[a] === "" || addr(p.c, p.r) !== a) continue;
      t.used.push({ a, c: p.c, r: p.r });
      if (p.r >= t.h) t.h = p.r + 1;
      if (p.c >= t.w) t.w = p.c + 1;
    }
    for (const { a, c, r } of t.used) {
      const raw = sheet.cells[a], formula = raw.startsWith("=");
      (t.cols[c] ??= [])[r] = formula ? PENDING : literal(raw);
      if (formula) (t.formulas[c] ??= []).push(r);
      else { const nf = literalPattern(raw); if (nf) t.patterns[a] = nf; }
    }
    for (const rows of t.formulas) rows?.sort((x, y) => x - y);
    return t;
  });
  const byName = new Map(tabs.map((t) => [t.sheet.name.toLowerCase(), t]));
  const tabOf = (name: string | undefined, home: Tab) => (name === undefined ? home : byName.get(name.toLowerCase()));

  const trees = new Map<string, Node | FErr>();
  const treeOf = (raw: string): Node | FErr => {
    let tree = trees.get(raw);
    if (!tree) {
      try { tree = parseFormula(raw.slice(1)); } catch (e) { tree = err("#ERROR!", e instanceof RangeError ? TOO_LONG : (e as Error).message); }
      trees.set(raw, tree);
    }
    return tree;
  };
  const idOf = (t: Tab, c: number, r: number) => (t.id * MAX_W + c) * MAX_H * 10 + r;

  function read(t: Tab, c: number, r: number): Scalar {
    const v = t.cols[c]?.[r];
    if (v === PENDING) throw new Need({ t, c, r });
    return v === undefined ? null : v;
  }

  function view(t: Tab, n: { c1: number; r1: number; c2: number; r2: number }): Range {
    const H = Math.min(n.r2, MAX_H - 1) - n.r1 + 1, W = Math.min(n.c2, MAX_W - 1) - n.c1 + 1;
    return {
      range: true, H, W, h: Math.max(0, Math.min(H, t.h - n.r1)), w: Math.max(0, Math.min(W, t.w - n.c1)),
      key: `${t.id},${n.c1},${n.r1},${n.c2},${n.r2}`,
      at: (i, j) => read(t, n.c1 + j, n.r1 + i),
      col: t.cols[n.c1] ?? [], top: n.r1,
    };
  }

  function evalNode(n: Node | undefined, home: Tab): Val {
    if (!n) return err("#VALUE!", "an argument is missing");
    switch (n.k) {
      case "num": return n.v;
      case "str": return n.v;
      case "bool": return n.v;
      case "err": return err(n.v);
      case "ref":
      case "range": {
        const t = tabOf(n.sheet, home);
        if (!t) return err("#REF!", `no sheet named ${n.sheet}`);
        return n.k === "ref" ? read(t, n.c, n.r) : view(t, n);
      }
      case "un": {
        const x = toNum(scal(evalNode(n.a, home)));
        return isErr(x) ? x : -x;
      }
      case "pct": {
        const x = toNum(scal(evalNode(n.a, home)));
        return isErr(x) ? x : x / 100;
      }
      case "bin": {
        const a = scal(evalNode(n.a, home));
        const b = scal(evalNode(n.b, home));
        if (isErr(a)) return a;
        if (isErr(b)) return b;
        if (n.op === "&") return toStr(a) + toStr(b);
        if (BIN[n.op] === 1) {
          const d = compare(a, b);
          return n.op === "=" ? d === 0 : n.op === "<>" ? d !== 0 : n.op === "<" ? d < 0 : n.op === ">" ? d > 0 : n.op === "<=" ? d <= 0 : d >= 0;
        }
        const x = toNum(a), y = toNum(b);
        if (isErr(x)) return x;
        if (isErr(y)) return y;
        switch (n.op) {
          case "+": return x + y;
          case "-": return x - y;
          case "*": return x * y;
          case "/": return y === 0 ? err("#DIV/0!") : x / y;
          case "^": return x ** y;
        }
        return err("#VALUE!");
      }
      case "call": {
        const f = FUNCS[n.name];
        if (!f) return err("#NAME?", `unknown function ${n.name}`);
        try {
          const v = f(n.args, (x) => evalNode(x, home), ctx);
          return typeof v === "number" && !Number.isFinite(v) ? err("#NUM!") : v;
        } catch (e) {
          if (isErr(e)) return e;
          throw e;
        }
      }
    }
  }

  /** One formula's value. Throws only Need. */
  function run(tree: Node | FErr, home: Tab): Scalar {
    if (isErr(tree)) return tree;
    try {
      const out = evalNode(tree, home);
      const v = isRange(out) ? (out.H === 1 && out.W === 1 ? out.at(0, 0) : err("#VALUE!", "a range where one value was expected")) : out;
      return typeof v === "number" && !Number.isFinite(v) ? err("#NUM!") : v;
    } catch (e) {
      if (e instanceof Need) throw e;
      // Thousands of nested brackets or terms run out of stack; that is this cell's error, not the window's.
      return err("#ERROR!", TOO_LONG);
    }
  }

  /** The formulas a tree reads that still wait, one at a time. A range is walked only once per workbook. */
  const walked = new Set<string>();
  function* waiting(tree: Node | FErr, home: Tab): Generator<Spot> {
    const todo: Node[] = isErr(tree) ? [] : [tree as Node];
    while (todo.length) {
      const n = todo.pop()!;
      if (n.k === "un" || n.k === "pct") todo.push(n.a);
      else if (n.k === "bin") todo.push(n.b, n.a);
      else if (n.k === "call") for (let i = n.args.length - 1; i >= 0; i--) todo.push(n.args[i]);
      else if (n.k === "ref" || n.k === "range") {
        const t = tabOf(n.sheet, home);
        if (!t) continue;
        if (n.k === "ref") { if (t.cols[n.c]?.[n.r] === PENDING) yield { t, c: n.c, r: n.r }; continue; }
        const key = `${t.id},${n.c1},${n.r1},${n.c2},${n.r2}`;
        if (walked.has(key)) continue;
        walked.add(key);
        for (let c = n.c1; c <= Math.min(n.c2, t.w - 1); c++) {
          const rows = t.formulas[c];
          if (!rows) continue;
          let lo = 0, hi = rows.length;
          while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m] < n.r1) lo = m + 1; else hi = m; }
          for (; lo < rows.length && rows[lo] <= n.r2; lo++) if (t.cols[c][rows[lo]] === PENDING) yield { t, c, r: rows[lo] };
        }
      }
    }
  }

  function store({ t, c, r }: Spot, v: Scalar) {
    t.cols[c][r] = v;
    const a = addr(c, r);
    if (typeof v !== "number") return;
    const tree = treeOf(t.sheet.cells[a]);
    const nf = isErr(tree) ? undefined : naturalDate(tree as Node, t);
    if (nf) t.patterns[a] = nf;
  }

  /** The date pattern a formula's result should show in, or undefined for an ordinary number. */
  function naturalDate(n: Node | undefined, home: Tab, depth = 0): string | undefined {
    if (!n || depth > 20) return undefined;
    if (n.k === "ref" || n.k === "range") {
      const t = tabOf(n.sheet, home);
      if (!t) return undefined;
      const a = n.k === "ref" ? addr(n.c, n.r) : addr(n.c1, n.r1);
      const nf = opts.formats?.[t.sheet.name]?.[a]?.nf ?? t.patterns[a];
      return nf && isDateFormat(nf) ? nf : undefined;
    }
    if (n.k === "bin" && (n.op === "+" || n.op === "-")) {
      // A date plus days is a date; a date minus a date is a number of days.
      const a = naturalDate(n.a, home, depth + 1), b = naturalDate(n.b, home, depth + 1);
      return a && b ? (n.op === "+" ? a : undefined) : n.op === "+" ? a ?? b : a;
    }
    if (n.k !== "call") return undefined;
    if (n.name === "TODAY" || n.name === "DATE" || n.name === "EDATE") return "yyyy-mm-dd";
    if (n.name === "NOW") return "yyyy-mm-dd hh:mm";
    if (/^(MIN|MAX)(IFS)?$/.test(n.name)) return naturalDate(n.args[0], home, depth + 1);
    if (n.name === "IF") return naturalDate(n.args[1], home, depth + 1) ?? naturalDate(n.args[2], home, depth + 1);
    return n.name === "IFERROR" ? naturalDate(n.args[0], home, depth + 1) : undefined;
  }

  /** Work out one cell whose references are ready. The few that are not (only a real or a
   *  possible circle leaves any) are fetched as the formula asks for them, so a circle through
   *  the branch an IF does not take is no circle. */
  function compute(at: Spot) {
    const chain = [at];
    const on = new Map([[idOf(at.t, at.c, at.r), 0]]);
    while (chain.length) {
      const top = chain[chain.length - 1];
      try {
        store(top, run(treeOf(top.t.sheet.cells[addr(top.c, top.r)]), top.t));
      } catch (e) {
        if (!(e instanceof Need)) throw e;
        const id = idOf(e.at.t, e.at.c, e.at.r), from = on.get(id);
        if (from === undefined) { on.set(id, chain.length); chain.push(e.at); continue; }
        for (const s of chain.splice(from)) {
          on.delete(idOf(s.t, s.c, s.r));
          s.t.cols[s.c][s.r] = err("#CYCLE!", `${s.t.sheet.name}!${addr(s.c, s.r)} depends on itself`);
        }
        continue;
      }
      chain.pop();
      on.delete(idOf(top.t, top.c, top.r));
    }
  }

  function settle(start: Spot) {
    const treeAt = (s: Spot) => treeOf(s.t.sheet.cells[addr(s.c, s.r)]);
    const stack = [{ at: start, deps: waiting(treeAt(start), start.t) }];
    const entered = new Set([idOf(start.t, start.c, start.r)]);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const dep = top.deps.next();
      if (dep.done) {
        stack.pop();
        if (top.at.t.cols[top.at.c][top.at.r] === PENDING) compute(top.at);
        continue;
      }
      const id = idOf(dep.value.t, dep.value.c, dep.value.r);
      if (entered.has(id)) continue;
      entered.add(id);
      stack.push({ at: dep.value, deps: waiting(treeAt(dep.value), dep.value.t) });
    }
  }

  return {
    all(): Evaluated {
      const values: Evaluated["values"] = {}, patterns: Evaluated["patterns"] = {};
      for (const t of tabs) for (const { c, r } of t.used) if (t.cols[c][r] === PENDING) settle({ t, c, r });
      for (const t of tabs) {
        const out: Record<string, Scalar> = {};
        for (const { a, c, r } of t.used) out[a] = t.cols[c][r];
        values[t.sheet.name] = out;
        patterns[t.sheet.name] = t.patterns;
      }
      return { values, patterns };
    },
    one(formula: string, sheetName: string): Scalar {
      const home = byName.get(sheetName.toLowerCase());
      if (!home) return null;
      if (!formula.startsWith("=")) return literal(formula);
      const tree = treeOf(formula);
      for (const s of waiting(tree, home)) settle(s);
      for (;;) {
        try { return run(tree, home); } catch (e) { if (!(e instanceof Need)) throw e; settle(e.at); }
      }
    },
  };
}

export function evaluateWorkbook(wb: Workbook, opts: EvalOptions = {}): Evaluated {
  return engine(wb, opts).all();
}

/** One formula against a workbook, for a formula bar preview or an AI check. */
export function evaluateOne(wb: Workbook, sheetName: string, formula: string, opts: EvalOptions = {}): Scalar {
  return engine(wb, opts).one(formula, sheetName);
}
