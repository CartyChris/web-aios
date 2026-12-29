/* ────────────────────────────────────────────────────────────────────────────
   Number formats and dates: how a value looks, as opposed to what it is.

   A date in a spreadsheet is a count of days since 1899-12-30, and a number
   format is what makes 46385 read as a date. The patterns are the ones .xlsx
   files carry ("#,##0.00", "yyyy-mm-dd", "0%;[Red]-0%"), so an imported
   format is kept as it was written and only read here.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);
const MAX_SERIAL = 2_958_466; // the day after 9999-12-31

export const dateToSerial = (y: number, m: number, d: number): number => Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY);
/** The moment a serial stands for, read with the getUTC* methods. */
export const serialToDate = (n: number): Date => new Date(EPOCH + Math.round(n * DAY));
export const msToSerial = (ms: number): number => (ms - EPOCH) / DAY;

const two = (n: number) => String(n).padStart(2, "0");

/** "2026-12-29", "2026-12-29 10:30[:05]" or "10:30[:05]" as a serial, or null for anything else. */
export function parseIsoDate(s: string): number | null {
  const m = /^(?:(\d{4})-(\d{2})-(\d{2})(?:[T ](?=\d)|$))?(?:(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m || (m[1] === undefined && m[4] === undefined)) return null;
  let day = 0;
  if (m[1] !== undefined) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const at = new Date(Date.UTC(y, mo - 1, d));
    day = dateToSerial(y, mo, d);
    // 2026-02-30 is not a date. Before March 1900 programs disagree on the count, so it stays text.
    if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d || day < 61) return null;
    if (m[4] === undefined) return day;
  }
  const h = Number(m[4]), mi = Number(m[5]), se = Number(m[6] ?? 0);
  if (h > 23 || mi > 59 || se > 59) return null;
  return day + (h * 3600 + mi * 60 + se) / 86_400;
}

/** The text parseIsoDate reads back as this same moment, or null when no such text exists. */
export function serialToIso(n: number): string | null {
  if (!(n >= 0 && n < MAX_SERIAL) || (n >= 1 && n < 61)) return null;
  const secs = Math.round(n * 86_400);
  const d = new Date(EPOCH + secs * 1000);
  const time = secs % 86_400 ? `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}${secs % 60 ? `:${two(d.getUTCSeconds())}` : ""}` : "";
  const iso = secs < 86_400 ? time || "00:00" : `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}${time ? ` ${time}` : ""}`;
  const back = parseIsoDate(iso);
  return back !== null && Math.abs(back - n) < 1e-9 ? iso : null;
}

/** Display a number the way a spreadsheet does: no float noise. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

/** Round at a decimal place on the 15 digits a person sees, so 2.675 is a half and 2.1 * 10 is 21.
 *  `f` gets a number that is never negative. */
export function roundAt(x: number, digits: number, f: (x: number) => number): number {
  const d = Math.trunc(digits);
  if (d > 300) return x;
  if (d < -300) return 0;
  const p = 10 ** Math.abs(d);
  const s = d >= 0 ? Math.abs(x) * p : Math.abs(x) / p;
  // Past 15 digits there is no fraction left to round.
  if (!Number.isFinite(s) || (d >= 0 && s >= 1e15)) return x;
  const r = f(s >= 1e15 ? s : Number(s.toPrecision(15)));
  return Math.sign(x) * (d >= 0 ? r / p : r * p) || 0;
}

/* ── patterns ────────────────────────────────────────────────────────────── */

export type FmtTok =
  | { t: "lit"; v: string }
  /** A currency sign written as one: [$EUR-407]. */
  | { t: "cur"; v: string }
  /** yyyy, m, dd, hh, ss ...; `min` marks an m that means minutes. */
  | { t: "date"; v: string; min?: boolean }
  | { t: "elapsed"; v: string }
  | { t: "ampm" }
  | { t: "dig"; v: "0" | "#" | "?" }
  | { t: "point" | "comma" | "pct" | "at" }
  | { t: "exp"; v: string };

export interface Pattern { kind: "general" | "date" | "number" | "text"; sections: FmtTok[][] }

function splitSections(pat: string): string[] {
  const out = [""];
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    let part = c;
    if (c === "\\" || c === "_" || c === "*") part = pat.slice(i, i + 2);
    else if (c === '"') { const e = pat.indexOf('"', i + 1); part = pat.slice(i, e < 0 ? pat.length : e + 1); }
    else if (c === "[") { const e = pat.indexOf("]", i + 1); part = pat.slice(i, e < 0 ? pat.length : e + 1); }
    else if (c === ";") { out.push(""); continue; }
    out[out.length - 1] += part;
    i += part.length - 1;
  }
  return out;
}

/** Letters are date parts only in a date pattern, so "0 days" keeps its word. */
function isDateSection(sec: string): boolean {
  if (/\[(h+|m+|s+)\]/i.test(sec)) return true;
  const bare = sec.replace(/"[^"]*"?|\\.|_.|\*.|\[[^\]]*\]/g, "").replace(/s\.0+/gi, "s").replace(/AM\/PM|A\/P/gi, "h");
  return /[ymdhs]/i.test(bare) && !/[0#?]/.test(bare);
}

function tokens(sec: string, date: boolean): FmtTok[] {
  const out: FmtTok[] = [];
  const lit = (v: string) => { const l = out[out.length - 1]; if (l?.t === "lit") l.v += v; else if (v) out.push({ t: "lit", v }); };
  let i = 0;
  while (i < sec.length) {
    const rest = sec.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^"([^"]*)"?/.exec(rest))) lit(m[1]);
    else if ((m = /^\\(.)/s.exec(rest))) lit(m[1]);
    else if ((m = /^_./s.exec(rest))) lit(" "); // room for a character that is not shown
    else if ((m = /^\*./s.exec(rest))) { /* "fill the width with this": there is no width here */ }
    else if ((m = /^\[(h+|m+|s+)\]/i.exec(rest))) out.push({ t: "elapsed", v: m[1].toLowerCase() });
    else if ((m = /^\[\$([^\]-]*)[^\]]*\]/.exec(rest))) { if (m[1]) out.push({ t: "cur", v: m[1] }); }
    else if ((m = /^\[[^\]]*\]?/.exec(rest))) { /* a colour or a condition */ }
    else if (date && (m = /^(AM\/PM|A\/P)/i.exec(rest))) out.push({ t: "ampm" });
    else if (date && (m = /^(y+|m+|d+|h+|s+(\.0+)?)/i.exec(rest))) out.push({ t: "date", v: m[0].toLowerCase() });
    else if (!date && (m = /^E[+-]0+/i.exec(rest))) out.push({ t: "exp", v: m[0] });
    else if (!date && (m = /^[0#?]/.exec(rest))) out.push({ t: "dig", v: m[0] as "0" });
    else if (!date && (m = /^[.,%]/.exec(rest))) out.push({ t: m[0] === "." ? "point" : m[0] === "," ? "comma" : "pct" });
    else if ((m = /^@/.exec(rest))) out.push({ t: "at" });
    else { m = /^./su.exec(rest)!; lit(m[0]); }
    i += m[0].length;
  }
  // An m next to hours or seconds is minutes, not months.
  const parts = out.filter((t): t is Extract<FmtTok, { t: "date" | "elapsed" }> => t.t === "date" || t.t === "elapsed");
  parts.forEach((t, k) => {
    if (t.t === "date" && /^m{1,2}$/.test(t.v) && (parts[k - 1]?.v.startsWith("h") || parts[k + 1]?.v.startsWith("s"))) t.min = true;
  });
  return out;
}

const cache = new Map<string, Pattern>();

export function readPattern(pat: string): Pattern {
  const hit = cache.get(pat);
  if (hit) return hit;
  const secs = splitSections(pat);
  let kind: Pattern["kind"];
  if (!pat.trim() || /^(\[[^\]]*\])*general$/i.test(secs[0].trim())) kind = "general";
  else if (isDateSection(secs[0])) kind = "date";
  else if (secs[0].trim() === "@") kind = "text";
  else kind = "number";
  const p: Pattern = { kind, sections: secs.map((s) => tokens(s, kind === "date")) };
  if (cache.size > 500) cache.clear();
  cache.set(pat, p);
  return p;
}

export const isDateFormat = (pat: string): boolean => readPattern(pat).kind === "date";
/** A length of time such as [h]:mm, which can pass 24 hours and so is not a clock time. */
export const isElapsedFormat = (pat: string): boolean => readPattern(pat).sections[0].some((t) => t.t === "elapsed");
export const isPercentFormat = (pat: string): boolean => { const p = readPattern(pat); return p.kind === "number" && p.sections[0].some((t) => t.t === "pct"); };

/* ── applying one ────────────────────────────────────────────────────────── */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function formatDate(n: number, toks: FmtTok[]): string {
  if (n < 0 || n >= MAX_SERIAL) return formatNumber(n);
  const d = serialToDate(n);
  const ms = Math.round(n * DAY);
  const half = toks.some((t) => t.t === "ampm");
  return toks.map((t) => {
    if (t.t === "lit" || t.t === "cur") return t.v;
    if (t.t === "ampm") return d.getUTCHours() < 12 ? "AM" : "PM";
    if (t.t === "elapsed") return String(Math.floor(ms / (t.v[0] === "h" ? 3_600_000 : t.v[0] === "m" ? 60_000 : 1000))).padStart(t.v.length, "0");
    if (t.t !== "date") return "";
    const v = t.v;
    const pad = (x: number) => (v.length > 1 ? two(x) : String(x));
    switch (v[0]) {
      case "y": return v.length > 2 ? String(d.getUTCFullYear()) : two(d.getUTCFullYear() % 100);
      case "m": {
        if (t.min) return pad(d.getUTCMinutes());
        const name = MONTHS[d.getUTCMonth()];
        return v.length === 5 ? name[0] : v.length > 3 ? name : v.length === 3 ? name.slice(0, 3) : pad(d.getUTCMonth() + 1);
      }
      case "d": { const name = DAYS[d.getUTCDay()]; return v.length > 3 ? name : v.length === 3 ? name.slice(0, 3) : pad(d.getUTCDate()); }
      case "h": return pad(half ? d.getUTCHours() % 12 || 12 : d.getUTCHours());
      default: {
        const [whole, frac] = v.split(".");
        const s = whole.length > 1 ? two(d.getUTCSeconds()) : String(d.getUTCSeconds());
        return frac ? `${s}.${String(d.getUTCMilliseconds()).padStart(3, "0").padEnd(frac.length, "0").slice(0, frac.length)}` : s;
      }
    }
  }).join("");
}

function formatDigits(x: number, toks: FmtTok[]): { text: string; zero: boolean } | null {
  const digits = toks.map((t, i) => (t.t === "dig" ? i : -1)).filter((i) => i >= 0);
  const lit = (t: FmtTok) => (t.t === "lit" || t.t === "cur" ? t.v : t.t === "pct" ? "%" : "");
  if (!digits.length) return { text: toks.map(lit).join(""), zero: x === 0 };
  if (toks.some((t) => t.t === "lit" && t.v.includes("/") && toks.some((u) => u.t === "dig" && u.v === "?"))) return null; // fractions
  const pointAt = toks.findIndex((t) => t.t === "point");
  const lastInt = pointAt < 0 ? digits[digits.length - 1] : digits.filter((i) => i < pointAt).pop() ?? -1;
  let v = x * 100 ** toks.filter((t) => t.t === "pct").length;
  // A comma after the last digit divides by a thousand; one between digits groups them.
  let group = false;
  toks.forEach((t, i) => { if (t.t !== "comma") return; if (i > digits[digits.length - 1] || (i > lastInt && i < pointAt)) v /= 1000; else if (i > digits[0]) group = true; });
  const dec = pointAt < 0 ? [] : digits.filter((i) => i > pointAt);
  const places = Math.min(dec.length, 30);
  const exp = toks.find((t) => t.t === "exp");
  let e = 0;
  if (exp && v) { e = Math.floor(Math.log10(v)); if (roundAt(v / 10 ** e, places, Math.round) >= 10) e++; v /= 10 ** e; }
  v = roundAt(v, places, Math.round);
  if (v >= 1e21) return null;
  const [int, frac = ""] = v.toFixed(places).split(".");
  const intToks = digits.filter((i) => pointAt < 0 || i < pointAt);
  let left = int === "0" ? "" : int;
  const put = new Map<number, string>();
  let placed = 0;
  const add = (s: string, ch: string) => { const o = group && placed && placed % 3 === 0 ? `${ch},${s}` : ch + s; placed++; return o; };
  // Fill from the right; the leftmost place takes whatever is left over.
  for (let k = intToks.length - 1; k >= 0; k--) {
    const t = toks[intToks[k]] as { v: string };
    let s = "";
    const take = () => { const ch = left.slice(-1); left = left.slice(0, -1); return ch; };
    if (left) s = add(s, take());
    else if (t.v === "0") s = add(s, "0");
    else if (t.v === "?") s = " ";
    if (k === 0) while (left) s = add(s, take());
    put.set(intToks[k], s);
  }
  let keep = places;
  while (keep > 0 && frac[keep - 1] === "0" && (toks[dec[keep - 1]] as { v: string }).v !== "0") keep--;
  dec.forEach((i, k) => put.set(i, k < keep ? frac[k] : ""));
  const text = toks.map((t, i) => {
    if (t.t === "dig") return put.get(i) ?? "";
    if (t.t === "point") return `${intToks.length || int === "0" ? "" : int}${keep ? "." : ""}`;
    if (t.t === "exp") return `E${e < 0 ? "-" : t.v[1] === "+" ? "+" : ""}${String(Math.abs(e)).padStart(t.v.length - 2, "0")}`;
    return lit(t);
  }).join("");
  return { text, zero: v === 0 };
}

/** A number through a pattern. A pattern this cannot read gives the plain number, never a wrong one. */
export function formatWithPattern(n: number, pat: string): string {
  if (!Number.isFinite(n)) return formatNumber(n);
  const p = readPattern(pat);
  if (p.kind === "general" || p.kind === "text") return formatNumber(n);
  if (p.kind === "date") return formatDate(n, p.sections[0]);
  const own = n < 0 && p.sections.length > 1 ? 1 : n === 0 && p.sections.length > 2 ? 2 : 0;
  const out = formatDigits(Math.abs(n), p.sections[own]);
  if (!out) return formatNumber(n);
  return n < 0 && own === 0 && !out.zero ? `-${out.text}` : out.text;
}

/* ── what a person types ─────────────────────────────────────────────────── */

export type DateOrder = "mdy" | "dmy" | "ymd";

/** The order a locale writes its dates in, from Intl's parts ("month", "literal", "day", ...). */
export function orderFromParts(types: string[]): DateOrder {
  const s = types.map((t) => (t === "month" ? "m" : t === "day" ? "d" : t === "year" ? "y" : "")).join("");
  return s === "dmy" || s === "ymd" ? s : "mdy";
}

/** A date typed the way the person's locale writes it, as the ISO text the cell keeps and a
 *  pattern that shows it as typed. Null for anything that is not plainly a full date. */
export function parseTypedDate(s: string, order: DateOrder): { iso: string; nf: string } | null {
  const text = s.trim();
  const iso = (y: string, m: number, d: number) => {
    const year = y.length > 2 ? Number(y) : Number(y) + (Number(y) < 30 ? 2000 : 1900);
    const out = `${String(year).padStart(4, "0")}-${two(m)}-${two(d)}`;
    return parseIsoDate(out) === null ? null : out;
  };
  let m = /^(\d{1,4})([/.-])(\d{1,2})\2(\d{1,4})$/.exec(text);
  if (m) {
    const [, a, sep, b, c] = m;
    const o: DateOrder = a.length === 4 ? "ymd" : order;
    // 1.2.26 is as likely a version number, so dots need a four-digit year and a locale that uses them.
    const [y, mo, d] = o === "ymd" ? [a, b, c] : o === "dmy" ? [c, b, a] : [c, a, b];
    if ((y.length !== 2 && y.length !== 4) || mo.length > 2 || d.length > 2) return null;
    if (sep === "." && (o === "mdy" || y.length === 2)) return null;
    const out = iso(y, Number(mo), Number(d));
    if (!out) return null;
    const show = { y: "yyyy", m: mo.length > 1 && mo[0] === "0" ? "mm" : "m", d: d.length > 1 && d[0] === "0" ? "dd" : "d" };
    return { iso: out, nf: [...o].map((k) => show[k as "y"]).join(sep) };
  }
  const month = (w: string) => { const l = w.toLowerCase(); return l.length < 3 ? 0 : MONTHS.findIndex((x) => x.toLowerCase() === l || x.slice(0, 3).toLowerCase() === l) + 1; };
  m = /^(\d{1,2}) ([A-Za-z]+)\.? (\d{4})$/.exec(text);
  if (m && month(m[2])) { const out = iso(m[3], month(m[2]), Number(m[1])); return out ? { iso: out, nf: "d mmm yyyy" } : null; }
  m = /^([A-Za-z]+)\.? (\d{1,2}),? (\d{4})$/.exec(text);
  if (m && month(m[1])) { const out = iso(m[3], month(m[1]), Number(m[2])); return out ? { iso: out, nf: "mmm d, yyyy" } : null; }
  return null;
}
