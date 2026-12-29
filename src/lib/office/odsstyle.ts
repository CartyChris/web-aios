/* ────────────────────────────────────────────────────────────────────────────
   Cell styles and number formats in OpenDocument spreadsheets, both ways.

   OpenDocument does not store "#,##0.00" as text: each number format is a
   small XML style that spells out its parts. Those are built from, and turned
   back into, the patterns the rest of Sheets uses.

   A pattern with a section for negatives becomes two styles, the first of
   them for zero and above. A section for zero itself is not written.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import { escapeXml, all, kids, child, attr, textOf, local, type XNode } from "./xml";
import type { CellFormat } from "./files";
import { readPattern, type FmtTok } from "./numfmt";

export const SHEET_NS = `xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"`;

/* ── number formats ──────────────────────────────────────────────────────── */

const text = (s: string) => (s ? `<number:text>${escapeXml(s)}</number:text>` : "");

function datePart(t: Extract<FmtTok, { t: "date" }>): string {
  const long = (yes: boolean) => (yes ? ` number:style="long"` : "");
  const n = t.v.length;
  switch (t.v[0]) {
    case "y": return `<number:year${long(n > 2)}/>`;
    case "m": return t.min ? `<number:minutes${long(n > 1)}/>` : n > 2 ? `<number:month number:textual="true"${long(n > 3)}/>` : `<number:month${long(n > 1)}/>`;
    case "d": return n > 2 ? `<number:day-of-week${long(n > 3)}/>` : `<number:day${long(n > 1)}/>`;
    case "h": return `<number:hours${long(n > 1)}/>`;
    default: { const [s, frac] = t.v.split("."); return `<number:seconds${long(s.length > 1)}${frac ? ` number:decimal-places="${frac.length}"` : ""}/>`; }
  }
}

/** A pattern as an OpenDocument data style, or null when a plain number says the same. */
export function odsDataStyle(nf: string, name: string): string | null {
  const p = readPattern(nf), toks = p.sections[0];
  if (p.kind === "general") return null;
  const id = `style:name="${name}"`;
  if (p.kind === "text") return `<number:text-style ${id}><number:text-content/></number:text-style>`;
  if (p.kind === "date") {
    const elapsed = toks.some((t) => t.t === "elapsed");
    const body = toks.map((t) => (t.t === "date" ? datePart(t) : t.t === "elapsed" ? `<number:${t.v[0] === "h" ? "hours" : t.v[0] === "m" ? "minutes" : "seconds"}${t.v.length > 1 ? ` number:style="long"` : ""}/>` : t.t === "ampm" ? "<number:am-pm/>" : t.t === "lit" || t.t === "cur" ? text(t.v) : "")).join("");
    const time = elapsed || !toks.some((t) => t.t === "date" && !t.min && /^[ymd]/.test(t.v));
    return time ? `<number:time-style ${id}${elapsed ? ` number:truncate-on-overflow="false"` : ""}>${body}</number:time-style>` : `<number:date-style ${id}>${body}</number:date-style>`;
  }
  const own = numberSection(toks, id);
  const below = own && p.sections[1]?.length ? numberSection(p.sections[1], id, `<style:map style:condition="value()&gt;=0" style:apply-style-name="${name}P0"/>`) : null;
  return below ? numberSection(toks, `style:name="${name}P0" style:volatile="true"`) + below : own;
}

function numberSection(toks: FmtTok[], id: string, map = ""): string | null {
  const first = toks.findIndex((t) => t.t === "dig");
  if (first < 0) return null;
  let last = first;
  toks.forEach((t, i) => { if (t.t === "dig" || t.t === "exp" || (t.t === "comma" && i === last + 1)) last = i; });
  const run = toks.slice(first, last + 1), point = run.findIndex((t) => t.t === "point");
  const digs = (a: FmtTok[], v?: string) => a.filter((t) => t.t === "dig" && (!v || t.v === v)).length;
  const int = point < 0 ? run : run.slice(0, point), dec = point < 0 ? [] : run.slice(point + 1);
  let scale = 0;
  while (int[int.length - 1 - scale]?.t === "comma") scale++;
  const exp = run.find((t) => t.t === "exp") as { v: string } | undefined;
  const attrs = `number:decimal-places="${digs(dec)}" number:min-decimal-places="${digs(dec, "0")}" number:min-integer-digits="${digs(int, "0")}"${int.slice(0, int.length - scale).some((t) => t.t === "comma") ? ` number:grouping="true"` : ""}${scale ? ` number:display-factor="${1000 ** scale}"` : ""}`;
  const number = exp ? `<number:scientific-number ${attrs} number:min-exponent-digits="${exp.v.length - 2}"/>` : `<number:number ${attrs}/>`;
  let money = false;
  const around = (part: FmtTok[]) => part.map((t) => {
    if (t.t === "pct") return text("%");
    if (t.t !== "lit" && t.t !== "cur") return "";
    const m = t.t === "cur" ? [t.v, "", t.v, ""] : /^(.*?)([$€£¥₹])(.*)$/s.exec(t.v);
    if (!m || money) return text(t.v);
    money = true;
    return `${text(m[1])}<number:currency-symbol>${escapeXml(m[2])}</number:currency-symbol>${text(m[3])}`;
  }).join("");
  const body = around(toks.slice(0, first)) + number + around(toks.slice(last + 1));
  const kind = toks.some((t) => t.t === "pct") ? "percentage" : money ? "currency" : "number";
  return `<number:${kind}-style ${id}>${body}${map}</number:${kind}-style>`;
}

/** Letters, and dots and commas inside a number, need quotes to mean themselves. */
const quoted = (s: string, date = false) => (s === "%" || (date ? /^[ ()\/:,.+-]*$/ : /^[ $€£¥₹()\/:+-]*$/).test(s) ? s : `"${s.replace(/"/g, "")}"`);

/** An empty currency symbol means the one of the document's country. */
const symbolFor = (country: string) => (country === "GB" ? "£" : country === "IN" ? "₹" : /^(JP|CN)$/.test(country) ? "¥" : /^(AT|BE|DE|ES|FI|FR|GR|IE|IT|NL|PT)$/.test(country) ? "€" : "$");

/** An OpenDocument data style as a pattern; undefined for a plain number. */
function patternOf(node: XNode, byName: Map<string, XNode>, country: string): string | undefined {
  const kind = local(node.name);
  // The looks for positive, negative and zero can be styles of their own that this one points at.
  const when = (cond: RegExp) => {
    const m = kids(node, "map").find((k) => cond.test(attr(k, "condition") ?? "")), to = m && byName.get(attr(m, "apply-style-name") ?? "");
    return to && to !== node ? patternOf(to, new Map(), country) : undefined;
  };
  const above = when(/^value\(\)>=?0$/);
  if (above) {
    const below = when(/^value\(\)<0$/) ?? (kind === "text-style" ? undefined : patternOf(node, new Map(), country)), zero = below && when(/^value\(\)=0$/);
    return [above, below, zero].filter(Boolean).join(";");
  }
  if (kind === "text-style") return "@";
  const open = attr(node, "truncate-on-overflow") === "false";
  let opened = false;
  const long = (k: XNode) => attr(k, "style") === "long";
  const out = kids(node).map((k) => {
    switch (local(k.name)) {
      case "text": case "fill-character": return local(k.name) === "text" ? quoted(textOf(k), kind === "date-style" || kind === "time-style") : "";
      case "currency-symbol": return quoted(textOf(k) || symbolFor(attr(k, "country") ?? country));
      case "year": return long(k) ? "yyyy" : "yy";
      case "month": return attr(k, "textual") === "true" ? (long(k) ? "mmmm" : "mmm") : long(k) ? "mm" : "m";
      case "day": return long(k) ? "dd" : "d";
      case "day-of-week": return long(k) ? "dddd" : "ddd";
      case "hours": case "minutes": case "seconds": {
        const c = local(k.name)[0], places = Number(attr(k, "decimal-places") ?? 0);
        const part = (long(k) ? c + c : c) + (places > 0 ? `.${"0".repeat(Math.min(places, 3))}` : "");
        if (open && !opened) { opened = true; return `[${part}]`; }
        return part;
      }
      case "am-pm": return "AM/PM";
      case "number": case "scientific-number": {
        const places = Math.min(20, Number(attr(k, "decimal-places") ?? 0) || 0), least = Math.min(places, Number(attr(k, "min-decimal-places") ?? places));
        const ints = Math.min(20, Number(attr(k, "min-integer-digits") ?? 1) || 0);
        const whole = attr(k, "grouping") === "true" ? `#,##${"0".repeat(Math.max(1, ints))}` : "0".repeat(ints) || "#";
        const scale = Math.round(Math.log10(Number(attr(k, "display-factor") ?? 1) || 1) / 3);
        return `${whole}${",".repeat(Math.max(0, Math.min(3, scale)))}${places ? `.${"0".repeat(least)}${"#".repeat(places - least)}` : ""}${local(k.name) === "number" ? "" : `E+${"0".repeat(Math.min(5, Number(attr(k, "min-exponent-digits") ?? 2) || 2))}`}`;
      }
      default: return "";
    }
  }).join("");
  // General is written as a number style with no decimal count.
  const only = kids(node, "number")[0];
  if (kind === "number-style" && only && kids(node).filter((k) => local(k.name) !== "map").length === 1 && attr(only, "decimal-places") === undefined && attr(only, "grouping") !== "true" && Number(attr(only, "min-integer-digits") ?? 1) <= 1) return undefined;
  return out || undefined;
}

/* ── cells ───────────────────────────────────────────────────────────────── */

export function odsStyles() {
  const data = new Map<string, string>(), cells = new Map<string, string>(), cols = new Map<number, string>();
  let dataXml = "", cellXml = "", colXml = "";
  const dataName = (nf: string | undefined) => {
    if (!nf) return "";
    if (!data.has(nf)) {
      const name = `N${data.size + 100}`, xml = odsDataStyle(nf, name);
      data.set(nf, xml ? name : "");
      dataXml += xml ?? "";
    }
    return data.get(nf)!;
  };
  return {
    cell(f: CellFormat | undefined, nf: string | undefined): string | undefined {
      const num = dataName(nf);
      if (!num && !f?.b && !f?.i && !f?.align && !f?.bg && !f?.color) return undefined;
      const props = [
        f?.bg && `<style:table-cell-properties fo:background-color="${f.bg}"/>`,
        f?.align && `<style:paragraph-properties fo:text-align="${{ left: "start", center: "center", right: "end" }[f.align]}"/>`,
        (f?.b || f?.i || f?.color) && `<style:text-properties${f.b ? ` fo:font-weight="bold"` : ""}${f.i ? ` fo:font-style="italic"` : ""}${f.color ? ` fo:color="${f.color}"` : ""}/>`,
      ].filter(Boolean).join("");
      const key = num + props;
      if (!cells.has(key)) {
        cells.set(key, `ce${cells.size + 1}`);
        cellXml += `<style:style style:name="${cells.get(key)}" style:family="table-cell" style:parent-style-name="Default"${num ? ` style:data-style-name="${num}"` : ""}>${props}</style:style>`;
      }
      return cells.get(key);
    },
    /** A column style for a width in screen pixels, 96 to the inch. */
    column(px: number): string {
      if (!cols.has(px)) {
        cols.set(px, `co${cols.size + 1}`);
        colXml += `<style:style style:name="${cols.get(px)}" style:family="table-column"><style:table-column-properties style:column-width="${(px / 96).toFixed(4)}in"/></style:style>`;
      }
      return cols.get(px)!;
    },
    xml: () => `<office:automatic-styles>${dataXml}${colXml}${cellXml}</office:automatic-styles>`,
  };
}

const PX: Record<string, number> = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, px: 1 };

/** Look a style up by name: its cell format, or its column width in pixels. */
export function readOdsStyles(roots: XNode[]): { cell(name: string | undefined): CellFormat; width(name: string | undefined): number | undefined } {
  const styles = new Map<string, XNode>(), data = new Map<string, XNode>();
  for (const root of roots) for (const k of all(root, "automatic-styles").concat(all(root, "styles")).flatMap((n) => kids(n))) {
    const name = attr(k, "name");
    if (!name) continue;
    if (local(k.name) === "style") { const id = `${attr(k, "family")}/${name}`; if (!styles.has(id)) styles.set(id, k); }
    else if (/-style$/.test(local(k.name)) && !data.has(name)) data.set(name, k);
  }
  const base = roots.flatMap((n) => all(n, "default-style")).find((n) => attr(n, "family") === "table-cell"), type = base && child(base, "text-properties");
  const country = (type && attr(type, "country")) ?? "US";
  const done = new Map<string, CellFormat>();
  const cell = (name: string | undefined, depth = 0): CellFormat => {
    if (!name) return {};
    const hit = done.get(name);
    if (hit) return hit;
    const n = styles.get(`table-cell/${name}`);
    if (!n || depth > 20) return {};
    // A style starts from its parent and changes some of it.
    const f: CellFormat = { ...cell(attr(n, "parent-style-name"), depth + 1) };
    const own = attr(n, "data-style-name"), ds = own ? data.get(own) : undefined;
    if (ds) { const nf = patternOf(ds, data, country); if (nf) f.nf = nf; else delete f.nf; }
    const props = (k: string, a: string) => { const p = child(n, k); return p && attr(p, a); };
    const color = (v: string | undefined) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined);
    const bg = props("table-cell-properties", "background-color");
    if (bg) { if (color(bg)) f.bg = color(bg); else delete f.bg; }
    const weight = props("text-properties", "font-weight"), slant = props("text-properties", "font-style"), c = props("text-properties", "color");
    if (weight) { if (weight === "bold" || Number(weight) >= 600) f.b = true; else delete f.b; }
    if (slant) { if (slant === "italic" || slant === "oblique") f.i = true; else delete f.i; }
    if (c) { if (color(c) && color(c) !== "#000000") f.color = color(c); else delete f.color; }
    const al = props("paragraph-properties", "text-align");
    if (al) { const to = { start: "left", left: "left", center: "center", end: "right", right: "right" }[al] as CellFormat["align"]; if (to) f.align = to; else delete f.align; }
    done.set(name, f);
    return f;
  };
  return {
    cell: (name) => cell(name),
    width(name) {
      const n = name ? styles.get(`table-column/${name}`) : undefined, p = n && child(n, "table-column-properties");
      const m = /^([\d.]+)(in|cm|mm|pt|px)$/.exec((p && attr(p, "column-width")) ?? "");
      return m ? Math.round(Number(m[1]) * PX[m[2]]) : undefined;
    },
  };
}
